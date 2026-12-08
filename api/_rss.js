export const RSS_FEEDS = {
  music: [
    { source: "DARKSIDE.ru", url: "http://www.darkside.ru/news/rss/" },
    { source: "Google Новости · русская тяжёлая сцена", url: "https://news.google.com/rss/search?q=%28%22heavy+metal%22+OR+%22death+metal%22+OR+%22black+metal%22+OR+metalcore+OR+thrash+OR+%D0%BC%D0%B5%D1%82%D0%B0%D0%BB-%D0%B3%D1%80%D1%83%D0%BF%D0%BF%D0%B0+OR+%22%D1%82%D1%8F%D0%B6%D1%91%D0%BB%D0%B0%D1%8F+%D0%BC%D1%83%D0%B7%D1%8B%D0%BA%D0%B0%22%29+%28album+OR+release+OR+concert+OR+tour+OR+%D0%B0%D0%BB%D1%8C%D0%B1%D0%BE%D0%BC+OR+%D1%80%D0%B5%D0%BB%D0%B8%D0%B7+OR+%D0%BA%D0%BE%D0%BD%D1%86%D0%B5%D1%80%D1%82+OR+%D0%B3%D1%80%D1%83%D0%BF%D0%BF%D0%B0%29+when%3A7d&hl=ru&gl=RU&ceid=RU%3Aru" }
  ],
  cinema: [
    { source: "Кинопоиск", url: "https://www.kinopoisk.ru/news.rss" },
    { source: "Google Новости · кино", url: "https://news.google.com/rss/search?q=%D0%BA%D0%B8%D0%BD%D0%BE+%D0%BF%D1%80%D0%B5%D0%BC%D1%8C%D0%B5%D1%80%D0%B0+OR+%D1%82%D1%80%D0%B5%D0%B9%D0%BB%D0%B5%D1%80+OR+%D1%84%D0%B5%D1%81%D1%82%D0%B8%D0%B2%D0%B0%D0%BB+when%3A7d&hl=ru&gl=RU&ceid=RU%3Aru" }
  ],
  news: [
    { source: "BBC News Русская служба", url: "https://feeds.bbci.co.uk/russian/rss.xml" },
    { source: "Лента.ру", url: "https://lenta.ru/rss" },
    { source: "РИА Новости", url: "https://ria.ru/export/rss2/archive/index.xml" }
  ]
};

function decodeXml(value) {
  return String(value || "")
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1")
    .replace(/&#x([0-9a-f]+);/gi, (_, code) => String.fromCodePoint(parseInt(code, 16)))
    .replace(/&#([0-9]+);/g, (_, code) => String.fromCodePoint(parseInt(code, 10)))
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&quot;/gi, '"')
    .replace(/&apos;|&#39;/gi, "'");
}

function tagValue(block, names) {
  for (const name of names) {
    const escaped = name.replace(":", "\\:");
    const match = block.match(new RegExp("<" + escaped + "(?:\\s[^>]*)?>([\\s\\S]*?)</" + escaped + "\\s*>", "i"));
    if (match) return decodeXml(match[1]);
  }
  return "";
}

function plainText(value) {
  return decodeXml(value)
    .replace(/<script\b[\s\S]*?<\/script>/gi, " ")
    .replace(/<style\b[\s\S]*?<\/style>/gi, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function entryLink(block) {
  const atom = block.match(/<link\b[^>]*href=["']([^"']+)["'][^>]*\/?>/i);
  if (atom) return decodeXml(atom[1]).trim();
  return tagValue(block, ["link", "guid"]).trim();
}

function normalizeTitle(value) {
  return plainText(value).toLocaleLowerCase("ru")
    .replace(/\s+[—–-]\s+[^—–-]{2,60}$/u, "")
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim()
    .slice(0, 100);
}

export function parseRssXml(xml, source = "Источник", options = {}) {
  const now = Number(options.now ?? Date.now());
  const maxAgeHours = Number(options.maxAgeHours ?? 168);
  const maxFutureHours = Number(options.maxFutureHours ?? 6);
  const blocks = [...String(xml || "").matchAll(/<(?:item|entry)\b[^>]*>[\s\S]*?<\/(?:item|entry)\s*>/gi)].map(match => match[0]);
  const output = [];

  for (const block of blocks) {
    const title = plainText(tagValue(block, ["title"]));
    const link = entryLink(block);
    const rawDate = tagValue(block, ["pubDate", "published", "updated", "dc:date", "date"]);
    const timestamp = rawDate ? Date.parse(rawDate) : NaN;
    if (!title || !Number.isFinite(timestamp)) continue;
    const age = now - timestamp;
    if (age > maxAgeHours * 60 * 60 * 1000 || age < -maxFutureHours * 60 * 60 * 1000) continue;
    if (!/^https?:\/\//i.test(link)) continue;

    const description = plainText(tagValue(block, ["description", "summary", "content:encoded", "content"]));
    const sourceTag = plainText(tagValue(block, ["source"]));
    output.push({
      title: title.slice(0, 180),
      snippet: description.slice(0, 300),
      link: link.slice(0, 500),
      date: new Date(timestamp).toISOString(),
      source: (sourceTag || source).slice(0, 80),
      key: normalizeTitle(title)
    });
  }
  return output;
}

async function fetchFeed(feed, timeoutMs, options) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), Math.max(150, timeoutMs));
  try {
    const response = await fetch(feed.url, {
      headers: { "User-Agent": "AliceDigest/1.0 (+RSS reader)" },
      signal: controller.signal
    });
    if (!response.ok) {
      console.warn("RSS source returned HTTP", response.status, feed.source);
      return [];
    }
    const xml = await response.text();
    return parseRssXml(xml, feed.source, options);
  } catch (error) {
    console.warn("RSS source unavailable:", feed.source, error?.name || "Error");
    return [];
  } finally {
    clearTimeout(timer);
  }
}

export async function fetchDigestCategory(category, options = {}) {
  const feeds = RSS_FEEDS[category] || [];
  const timeoutMs = Number(options.timeoutMs ?? 1400);
  const feedResults = await Promise.all(feeds.map(feed => fetchFeed(feed, timeoutMs, options)));
  const seen = new Set();
  return feedResults.flat()
    .sort((a, b) => Date.parse(b.date) - Date.parse(a.date))
    .filter(item => {
      const key = item.key || normalizeTitle(item.title);
      if (!key || seen.has(key)) return false;
      seen.add(key);
      return true;
    })
    .slice(0, Number(options.limit ?? 8));
}

export async function fetchDigestCategories(options = {}, categories = Object.keys(RSS_FEEDS)) {
  const pairs = await Promise.all(categories.map(async category => [
    category,
    await fetchDigestCategory(category, options)
  ]));
  const labels = { music: "Тяжёлая музыка", cinema: "Кино", news: "Главные новости" };
  return Object.fromEntries(pairs.map(([category, items]) => [labels[category] || category, items]));
}
