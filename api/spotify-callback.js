import { get, put } from "@vercel/blob";

const html = (title, message) => `<!doctype html><html lang="ru"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${title}</title><body style="font:16px system-ui;max-width:620px;margin:12vh auto;padding:24px;line-height:1.55"><h2>${title}</h2><p>${message}</p><p>Можешь закрыть эту страницу и вернуться в Telegram.</p></body></html>`;

async function notifyTelegram(chatId, text) {
  const token = process.env.TELEGRAM_BOT_TOKEN;
  if (!token || !chatId) return;
  await fetch("https://api.telegram.org/bot" + token + "/sendMessage", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ chat_id: chatId, text, disable_web_page_preview: true })
  });
}

export default async function handler(req, res) {
  if (req.method !== "GET") return res.status(405).send("Method not allowed");
  const { code, state, error } = req.query || {};
  if (error) return res.status(400).send(html("Spotify не подключён", "Ты отменил предоставление доступа или Spotify вернул ошибку: " + String(error)));
  if (!code || !state || !/^[a-f0-9]{48}$/.test(String(state))) {
    return res.status(400).send(html("Не удалось подключить Spotify", "В запросе авторизации отсутствуют необходимые параметры."));
  }
  const clientId = process.env.SPOTIFY_CLIENT_ID;
  const clientSecret = process.env.SPOTIFY_CLIENT_SECRET;
  const redirectUri = process.env.SPOTIFY_REDIRECT_URI;
  if (!clientId || !clientSecret || !redirectUri || !process.env.BLOB_READ_WRITE_TOKEN) {
    return res.status(503).send(html("Настройка не завершена", "Не заданы серверные параметры Spotify. Вернись в Telegram и сообщи об этом."));
  }
  let chatId = "";
  try {
    const stateBlob = await get("spotify-oauth/state-" + state + ".json", { access: "private", useCache: false });
    if (!stateBlob) throw new Error("state_missing");
    const stateData = JSON.parse(await new Response(stateBlob.stream).text());
    chatId = String(stateData.chatId || "");
    if (!chatId || Date.now() - Number(stateData.createdAt) > 10 * 60 * 1000) throw new Error("state_expired");

    const tokenResponse = await fetch("https://accounts.spotify.com/api/token", {
      method: "POST",
      headers: {
        "Content-Type": "application/x-www-form-urlencoded",
        "Authorization": "Basic " + Buffer.from(clientId + ":" + clientSecret).toString("base64")
      },
      body: new URLSearchParams({ grant_type: "authorization_code", code: String(code), redirect_uri: redirectUri })
    });
    const tokens = await tokenResponse.json();
    if (!tokenResponse.ok || !tokens.access_token || !tokens.refresh_token) throw new Error("token_exchange_failed");

    const profileResponse = await fetch("https://api.spotify.com/v1/me", {
      headers: { Authorization: "Bearer " + tokens.access_token }
    });
    const profile = await profileResponse.json();
    if (!profileResponse.ok || !profile.id) throw new Error("profile_fetch_failed");

    await put("spotify/users/" + chatId + ".json", JSON.stringify({
      accessToken: tokens.access_token,
      refreshToken: tokens.refresh_token,
      expiresAt: Date.now() + Number(tokens.expires_in || 3600) * 1000,
      authorizedAt: Date.now(),
      scopes: String(tokens.scope || ""),
      spotifyUserId: profile.id,
      displayName: profile.display_name || "Spotify user"
    }), {
      access: "private", addRandomSuffix: false, allowOverwrite: true,
      contentType: "application/json"
    });
    await notifyTelegram(chatId, "Spotify подключён: " + (profile.display_name || profile.id) + ". Теперь можно запросить музыкальный профиль и персональные рекомендации. Напиши «Мой музыкальный профиль».");
    return res.status(200).setHeader("Content-Type", "text/html; charset=utf-8").send(
      html("Spotify подключён", "Аккаунт " + String(profile.display_name || "Spotify") + " успешно связан с Telegram-ботом.")
    );
  } catch (err) {
    console.error("Spotify callback failed:", err?.message || "unknown");
    if (chatId) await notifyTelegram(chatId, "Не удалось завершить подключение Spotify. Проверь настройки приложения и попробуй снова командой «Подключить Spotify».");
    return res.status(400).setHeader("Content-Type", "text/html; charset=utf-8").send(
      html("Не удалось подключить Spotify", "Проверь настройки приложения и попробуй повторить подключение из Telegram.")
    );
  }
}
