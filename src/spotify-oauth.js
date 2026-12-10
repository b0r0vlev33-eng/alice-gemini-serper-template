const AUTH = "https://accounts.spotify.com";
const SCOPES = [
  "user-read-playback-state", "user-modify-playback-state",
  "user-read-currently-playing", "playlist-read-private",
  "playlist-read-collaborative", "user-library-read",
  "user-read-private", "user-top-read", "user-read-recently-played"
].join(" ");

function requiredEnv(name, env) {
  const value = env?.[name];
  if (!value) throw new Error("Missing " + name);
  return value;
}

function toHex(bytes) {
  return Array.from(new Uint8Array(bytes), byte => byte.toString(16).padStart(2, "0")).join("");
}

async function signState(state, secret) {
  const key = await crypto.subtle.importKey(
    "raw", new TextEncoder().encode(secret),
    { name: "HMAC", hash: "SHA-256" }, false, ["sign"]
  );
  return toHex(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(state)));
}

function safeEqual(left, right) {
  const a = new TextEncoder().encode(String(left));
  const b = new TextEncoder().encode(String(right));
  if (a.length !== b.length) return false;
  let difference = 0;
  for (let i = 0; i < a.length; i++) difference |= a[i] ^ b[i];
  return difference === 0;
}

function base64Encode(value) {
  const bytes = new TextEncoder().encode(String(value));
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary);
}

function htmlPage(title, body) {
  return `<!doctype html><html lang="ru"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${title}</title><body style="font:16px system-ui;max-width:680px;margin:40px auto;padding:0 18px;line-height:1.55"><h2>${title}</h2>${body}</body></html>`;
}

function escapeHtml(value) {
  return String(value ?? "").replace(/[&<>"']/g, char => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"
  })[char]);
}

function readCookie(request, name) {
  const raw = request.headers.get("cookie") || "";
  const item = raw.split(";").map(value => value.trim()).find(value => value.startsWith(name + "="));
  if (!item) return "";
  try { return decodeURIComponent(item.slice(name.length + 1)); } catch { return ""; }
}

export async function handleSpotifyLogin(request, env = {}) {
  if (request.method !== "GET") return new Response("Method not allowed", { status: 405 });
  try {
    const clientId = requiredEnv("SPOTIFY_CLIENT_ID", env);
    const redirectUri = requiredEnv("SPOTIFY_REDIRECT_URI", env);
    const clientSecret = requiredEnv("SPOTIFY_CLIENT_SECRET", env);
    const bytes = crypto.getRandomValues(new Uint8Array(24));
    const state = toHex(bytes);
    const signedState = state + "." + await signState(state, clientSecret);
    const params = new URLSearchParams({
      response_type: "code", client_id: clientId, scope: SCOPES,
      redirect_uri: redirectUri, state
    });
    return new Response(null, {
      status: 302,
      headers: {
        Location: AUTH + "/authorize?" + params.toString(),
        "Set-Cookie": "spotify_oauth_state=" + encodeURIComponent(signedState) + "; HttpOnly; Secure; SameSite=Lax; Path=/api/spotify; Max-Age=600",
        "Cache-Control": "no-store"
      }
    });
  } catch (error) {
    return new Response(htmlPage("Spotify пока не настроен", "<p>Не настроены параметры OAuth в Cloudflare Worker: " + String(error.message || "configuration error") + ".</p>"), {
      status: 503, headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" }
    });
  }
}

export async function handleSpotifyCallback(request, env = {}) {
  if (request.method !== "GET") return new Response("Method not allowed", { status: 405 });
  const url = new URL(request.url);
  const code = String(url.searchParams.get("code") || "");
  const state = String(url.searchParams.get("state") || "");
  const cookie = readCookie(request, "spotify_oauth_state");
  const [cookieState, signature] = cookie.split(".");
  const clearCookie = "spotify_oauth_state=; HttpOnly; Secure; SameSite=Lax; Path=/api/spotify; Max-Age=0";
  try {
    const clientId = requiredEnv("SPOTIFY_CLIENT_ID", env);
    const clientSecret = requiredEnv("SPOTIFY_CLIENT_SECRET", env);
    const redirectUri = requiredEnv("SPOTIFY_REDIRECT_URI", env);
    if (!code || !state || !cookieState || !signature ||
        !safeEqual(state, cookieState) || !safeEqual(signature, await signState(cookieState, clientSecret))) {
      return new Response(htmlPage("Не удалось подтвердить вход", "<p>Ссылка авторизации устарела или проверка безопасности не прошла. Запусти подключение заново.</p>"), {
        status: 400, headers: { "Content-Type": "text/html; charset=utf-8", "Set-Cookie": clearCookie, "Cache-Control": "no-store" }
      });
    }

    const response = await fetch(AUTH + "/api/token", {
      method: "POST",
      headers: {
        Authorization: "Basic " + base64Encode(clientId + ":" + clientSecret),
        "Content-Type": "application/x-www-form-urlencoded"
      },
      body: new URLSearchParams({ grant_type: "authorization_code", code, redirect_uri: redirectUri })
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok || !data.refresh_token) {
      const errorCode = escapeHtml(data.error || (response.ok ? "missing_refresh_token" : "unknown_error"));
      const errorDescription = escapeHtml(data.error_description || (response.ok ? "Spotify returned HTTP 200 without a refresh_token." : "Spotify returned no error description."));
      const redirectShown = escapeHtml(redirectUri);
      const body = "<p>Spotify не выдал refresh token.</p>" +
        "<p><b>HTTP:</b> " + response.status + "<br><b>Код:</b> <code>" + errorCode + "</code><br><b>Описание:</b> " + errorDescription + "</p>" +
        "<p><b>Redirect URI, который использует Worker:</b><br><code>" + redirectShown + "</code></p>" +
        "<p>Не отправляй сюда коды авторизации, Client Secret или токены. По коду ошибки можно определить, что именно исправить.</p>";
      return new Response(htmlPage("Spotify не подключён", body), {
        status: 502, headers: { "Content-Type": "text/html; charset=utf-8", "Set-Cookie": clearCookie, "Cache-Control": "no-store" }
      });
    }

    const token = String(data.refresh_token).replace(/[&<>"]/g, "");
    const body = "<p>Аккаунт Spotify авторизован. Скопируй токен и сохрани его именно в Cloudflare: Workers & Pages → personal-assistant → Settings → Variables and Secrets → Add → Secret. Имя секрета: <code>SPOTIFY_REFRESH_TOKEN</code>.</p>" +
      '<textarea readonly style="box-sizing:border-box;width:100%;height:100px">' + token + "</textarea>" +
      "<p>Не отправляй токен в чат и никому его не показывай. После сохранения секрета нажми Save. Повторно развёртывать Worker не нужно — затем проверь рекомендации в Telegram.</p>";
    return new Response(htmlPage("Spotify подключён", body), {
      status: 200,
      headers: { "Content-Type": "text/html; charset=utf-8", "Set-Cookie": clearCookie, "Cache-Control": "no-store" }
    });
  } catch (error) {
    return new Response(htmlPage("Ошибка подключения", "<p>Не удалось завершить подключение. Проверь настройки Cloudflare Worker и попробуй снова.</p>"), {
      status: 503, headers: { "Content-Type": "text/html; charset=utf-8", "Set-Cookie": clearCookie, "Cache-Control": "no-store" }
    });
  }
}
