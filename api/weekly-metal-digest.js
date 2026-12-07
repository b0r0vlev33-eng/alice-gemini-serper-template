const REQUEST_TIMEOUT_MS = 3500;
const MAX_RESULTS = 7;

function escapeHtml(value) {
  return String(value ?? "").replace(/[&<>"]/g, char => ({
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    '"': "&quot;"
  })[char]);
}

async function fetchJson(url, options, timeoutMs) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetch(url, { ...options, signal: controller.signal });
    const data = await response.json().catch(() => ({}));
    return { response, data };
  } finally {
    clearTimeout(timer);
  }
}

function getMoscowDate() {
  return new Intl.DateTimeFormat("ru-RU", {
    day: "numeric",
    month: "long",
    year: "numeric",
    timeZone: "Europe/Moscow"
  }).format(new Date());
}

function buildDigest(items) {
  const heading = `<b>METAL RELEASE RADAR</b> · ${escapeHtml(getMoscowDate())}\nСвежие публикации о новых метал-релизах за последние 7 дней. Анонсы и обзоры не означают, что альбом уже вышел.\n`;
  if (!items.length) {
    return heading + "\nЗа последнюю неделю поиск не нашёл достаточно релевантных публикаций. Следующий обзор придёт в пятницу.";
  }

  const blocks = items.slice(0, MAX_RESULTS).map((item, index) => {
    const title = escapeHtml(item.title || "Без заголовка");
    const snippet = escapeHtml(String(item.snippet || "").slice(0, 360));
    const link = String(item.link || "");
    const safeLink = /^https:\/\//i.test(link) ? link : "";
    const date = item.date ? ` · ${escapeHtml(item.date)}` : "";
    return `${index + 1}. <b>${title}</b>${date}\n${snippet}\n${safeLink ? `<a href="${escapeHtml(safeLink)}">Источник</a>` : ""}`;
  });
  return (heading + "\n" + blocks.join("\n\n")).slice(0, 3900);
}

export default async function handler(req, res) {
  if (req.method !== "GET" && req.method !== "POST") {
    res.setHeader("Allow", "GET, POST");
    return res.status(405).json({ ok: false, error: "Method not allowed" });
  }

  const expectedSecret = process.env.CRON_SECRET;
  if (!expectedSecret) {
    return res.status(503).json({ ok: false, error: "CRON_SECRET is not configured" });
  }
  const authorization = req.headers?.authorization || "";
  if (authorization !== `Bearer ${expectedSecret}`) {
    return res.status(401).json({ ok: false, error: "Unauthorized" });
  }

  const botToken = process.env.TELEGRAM_BOT_TOKEN;
  const chatId = process.env.TELEGRAM_CHAT_ID;
  const serperKey = process.env.SERPER_API_KEY;
  if (!botToken || !chatId || !serperKey) {
    return res.status(503).json({
      ok: false,
      error: "Missing TELEGRAM_BOT_TOKEN, TELEGRAM_CHAT_ID or SERPER_API_KEY"
    });
  }

  try {
    const search = await fetchJson(
      "https://google.serper.dev/search",
      {
        method: "POST",
        headers: {
          "X-API-KEY": serperKey,
          "Content-Type": "application/json"
        },
        body: JSON.stringify({
          q: "new metal album releases EP heavy metal progressive metal death metal metalcore this week Gojira Meshuggah Lamb of God Jinjer",
          gl: "us",
          hl: "en",
          num: 10,
          tbm: "nws",
          tbs: "qdr:w"
        })
      },
      REQUEST_TIMEOUT_MS
    );

    if (!search.response.ok) {
      console.error("Weekly metal digest search failed:", search.response.status);
      return res.status(502).json({ ok: false, error: "Search provider failed" });
    }

    const news = Array.isArray(search.data.news) ? search.data.news : [];
    const items = news
      .filter(item => item && (item.title || item.link))
      .filter((item, index, all) => all.findIndex(other => other.link === item.link) === index)
      .slice(0, MAX_RESULTS);

    const message = buildDigest(items);
    const telegram = await fetchJson(
      `https://api.telegram.org/bot${botToken}/sendMessage`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          chat_id: chatId,
          text: message,
          parse_mode: "HTML",
          disable_web_page_preview: true
        })
      },
      REQUEST_TIMEOUT_MS
    );

    if (!telegram.response.ok || telegram.data?.ok !== true) {
      console.error("Telegram send failed:", telegram.data?.description || telegram.response.status);
      return res.status(502).json({ ok: false, error: "Telegram delivery failed" });
    }

    return res.status(200).json({ ok: true, sent: true, items: items.length });
  } catch (error) {
    console.error("Weekly metal digest failed:", error?.name || "unknown");
    return res.status(500).json({ ok: false, error: "Digest generation failed" });
  }
}

export { buildDigest, escapeHtml };
