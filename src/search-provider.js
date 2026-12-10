const SERPER_ENDPOINT = "https://google.serper.dev/search";
const BING_ENDPOINT = "https://www.bing.com/search";

function decodeXml(value) {
  return String(value || "")
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#x([0-9a-f]+);/gi, (_, code) => String.fromCodePoint(parseInt(code, 16)))
    .replace(/&#(\d+);/g, (_, code) => String.fromCodePoint(parseInt(code, 10)));
}

function xmlTag(block, tag) {
  const opening = "<" + tag + ">";
  const closing = "</" + tag + ">";
  const lower = String(block || "").toLowerCase();
  const start = lower.indexOf(opening.toLowerCase());
  if (start < 0) return "";
  const contentStart = start + opening.length;
  const end = lower.indexOf(closing.toLowerCase(), contentStart);
  if (end < 0) return "";
  return decodeXml(String(block).slice(contentStart, end)).replace(/<[^>]*>/g, " ").replace(/\s+/g, " ").trim();
}

function unwrapBingLink(value) {
  const raw = String(value || "").trim();
  try {
    const url = new URL(raw);
    if (!/(^|\.)bing\.com$/i.test(url.hostname)) return raw;
    const encoded = url.searchParams.get("u");
    if (!encoded) return raw;
    if (encoded.startsWith("a1")) {
      let base64 = encoded.slice(2).replace(/-/g, "+").replace(/_/g, "/");
      while (base64.length % 4) base64 += "=";
      try {
        const binary = atob(base64);
        const bytes = Uint8Array.from(binary, char => char.charCodeAt(0));
        const decoded = new TextDecoder().decode(bytes);
        if (/^https?:\/\//i.test(decoded)) return decoded;
      } catch {}
    }
    const decoded = decodeURIComponent(encoded);
    return /^https?:\/\//i.test(decoded) ? decoded : raw;
  } catch {
    return raw;
  }
}

export function parseBingRss(xml, limit = 10) {
  const source = String(xml || "");
  if (!/<(?:rss|feed)\b/i.test(source)) throw new Error("Bing search returned an unexpected response format");
  const items = [...source.matchAll(/<item\b[^>]*>([\s\S]*?)<\/item>/gi)].map(match => {
    const block = match[1];
    return {
      title: xmlTag(block, "title"),
      link: unwrapBingLink(xmlTag(block, "link")),
      snippet: xmlTag(block, "description"),
      date: xmlTag(block, "pubDate")
    };
  }).filter(item => item.title && /^https?:\/\//i.test(item.link));
  return items.slice(0, Math.max(1, Math.min(20, Number(limit) || 10)));
}

async function fetchBingRss(query, options = {}) {
  const gl = String(options.gl || "ru").toLowerCase();
  const hl = String(options.hl || "ru").toLowerCase();
  const url = new URL(BING_ENDPOINT);
  url.searchParams.set("q", String(query || "").slice(0, 400));
  url.searchParams.set("format", "rss");
  url.searchParams.set("mkt", hl + "-" + gl.toUpperCase());
  url.searchParams.set("count", String(Math.max(1, Math.min(20, Number(options.num) || 10))));
  const timeoutMs = Math.max(500, Math.min(8000, Number(options.timeoutMs) || 6000));
  const response = await fetch(url.toString(), {
    headers: {
      "Accept": "application/rss+xml, application/xml, text/xml;q=0.9, */*;q=0.8",
      "Accept-Language": hl + "-" + gl.toUpperCase() + "," + hl + ";q=0.9",
      "User-Agent": "Mozilla/5.0 (compatible; PersonalAssistant/1.0; +https://www.bing.com/)"
    },
    signal: AbortSignal.timeout(timeoutMs)
  });
  if (!response.ok) throw new Error("Bing RSS search returned HTTP " + response.status);
  const organic = parseBingRss(await response.text(), options.num);
  if (!organic.length) throw new Error("Bing RSS search returned no results");
  return { organic, provider: "bing_rss" };
}

export async function searchWebResults(query, apiKey = "", options = {}) {
  const timeoutMs = Math.max(500, Math.min(8000, Number(options.timeoutMs) || 6500));
  const forceBing = options.forceBing === true;
  let serperError = "";
  if (apiKey && !forceBing) {
    try {
      const response = await fetch(SERPER_ENDPOINT, {
        method: "POST",
        headers: { "X-API-KEY": apiKey, "Content-Type": "application/json" },
        body: JSON.stringify({
          q: String(query || "").slice(0, 400),
          gl: String(options.gl || "ru"),
          hl: String(options.hl || "ru"),
          num: Math.max(1, Math.min(20, Number(options.num) || 10))
        }),
        signal: AbortSignal.timeout(timeoutMs)
      });
      const data = await response.json().catch(() => ({}));
      if (response.ok) return { ...data, provider: "serper" };
      const detail = String(data?.message || data?.error?.message || data?.error || "").slice(0, 110);
      serperError = "Serper HTTP " + response.status + (detail ? ": " + detail : "");
    } catch (error) {
      serperError = String(error?.message || error?.name || "Serper unavailable").slice(0, 140);
    }
  }
  try {
    const fallback = await fetchBingRss(query, options);
    return { ...fallback, ...(serperError ? { providerError: serperError } : {}) };
  } catch (fallbackError) {
    if (serperError) {
      throw new Error(serperError + "; Bing fallback failed: " + String(fallbackError?.message || fallbackError).slice(0, 120));
    }
    throw fallbackError;
  }
}
