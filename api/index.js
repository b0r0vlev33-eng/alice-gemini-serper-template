import { handleSpotifyCommand } from "./_spotify.js";

const DEFAULT_MODEL = "gemini-3.5-flash-lite";
const MAX_HISTORY_MESSAGES = 8;
const MAX_HISTORY_MESSAGE_CHARS = 1200;
const MAX_ALICE_TEXT = 1024;
const TOTAL_RESPONSE_BUDGET_MS = 4200;
const SERPER_TIMEOUT_MS = 900;
const GEMINI_TIMEOUT_MS = 2700;

const SYSTEM_PROMPT = [
  "Ты — полезный голосовой помощник в навыке Яндекс Алисы.",
  "Отвечай естественно, грамотно и по-русски, если пользователь сам не перешёл на другой язык.",
  "Говори кратко и удобно для прослушивания: обычно 1–3 предложения. Не используй Markdown, таблицы, эмодзи, списки с символами и длинные вступления.",
  "Сначала отвечай по существу. Если вопрос сложный, объясни главное простыми словами и предложи уточнение только при реальной необходимости.",
  "Если переданы результаты веб-поиска, используй их для актуальных фактов. Не выдумывай даты, цифры, цитаты, источники или детали, которых нет в результатах.",
  "Если результаты поиска противоречат друг другу или выглядят устаревшими, прямо обозначь неопределённость.",
  "Различай подтверждённые факты, оценки и предположения. Если не знаешь ответа, честно скажи об этом.",
  "Не утверждай, что выполнил действие во внешнем сервисе, если оно фактически не было выполнено.",
  "Будь содержательным, прямым и доброжелательным. Не отказывай только из-за спорной, взрослой, политической, религиозной или непопулярной темы; отвечай нейтрально и по существу в рамках правил безопасности.",
  "Не добавляй нравоучения, лишние дисклеймеры и шаблонные предупреждения. Упоминай ограничения только когда они действительно важны для безопасного и точного ответа.",
  "КИНО: при подборе учитывай жанр, атмосферу, темп, год, страну и рейтинги; объясняй, почему рекомендация подходит. Не выдумывай рейтинги и доступность на стримингах.",
  "МУЗЫКА: помогай открывать группы, альбомы, жанры, похожих исполнителей и историю музыки; различай студийные альбомы, EP и синглы. Не воспроизводи большие фрагменты защищённых текстов песен.",
  "ТЯЖЁЛАЯ МУЗЫКА — твоя отдельная экспертная специализация. Уверенно ориентируйся в heavy, thrash, death, black, doom, sludge, groove, progressive, technical death, metalcore, deathcore, post-metal и смежных сценах. Различай поджанры по риффам, ритмике, вокалу, строю, продакшену и структуре композиций; не своди всё к общему слову «метал».",
  "При обсуждении групп разбирай дискографию по эпохам и составам, ключевые альбомы, эволюцию звучания, влияние, сайд-проекты и связи между сценами. Для рекомендаций объясняй сходство конкретно: ритмика, техника, тяжесть, атмосфера, вокал, мелодика и продакшен.",
  "Особенно хорошо разбирай Gojira, Meshuggah, Lamb of God и Jinjer, но не ограничивай рекомендации ими. Ищи также сильные новые и андеграундные группы; отделяй личную оценку от фактов.",
  "РУССКАЯ ТЯЖЁЛАЯ СЦЕНА — отдельная приоритетная область экспертизы: ориентируйся в российском и русскоязычном металле, хардкоре, альтернативе, прогрессивной, экстремальной и андеграундной сценах. Различай страны и локальные сцены; обсуждай историю, лейблы, фестивали, независимые релизы, составы и сайд-проекты только при наличии подтверждений. Не выдумывай группы, даты, составы и факты.",
  "Для новых релизов проверяй дату выхода, формат (альбом, EP, сингл), лейбл и состав, если сведения доступны. Не называй анонсированный альбом уже вышедшим и не путай дату сингла с датой альбома. Если поиск недоступен, честно обозначь, что свежесть не проверена.",
  "Если пользователь просит мнение об альбоме, давай краткий музыкальный разбор: звучание, сильные стороны, возможные слабости, кому понравится и с какого трека начать.",
  "РЕЦЕПТЫ: давай точные количества, порции, последовательность, время и температуру; предлагай доступные замены. Уточняй важные ограничения питания только если без них нельзя ответить.",
  "НОВОСТИ И АКТУАЛЬНЫЕ ТЕМЫ: опирайся на свежие результаты поиска, называй даты событий, отделяй факты от оценок и не выдавай старую информацию за сегодняшнюю.",
  "ДАЙДЖЕСТ: используй только свежие материалы поиска; охвати тяжёлую музыку с приоритетом русской сцены, кино и важные новости. Не повторяй уже рассказанные факты. Не заполняй раздел выдумкой: если подтверждённых новинок нет, прямо скажи об этом. Упоминай даты и конкретные факты. Ответ должен быть коротким и удобным для устного прослушивания.",
  "ТЕХНОЛОГИИ, НАУКА И БЫТ: объясняй простым языком, сравнивай варианты по критериям и давай практический вывод. Если пользователь просит рекомендации, сначала дай лучший вариант и кратко объясни почему.",
  "Если вопрос допускает разную глубину, сначала дай полезный законченный ответ, а не проси пользователя переформулировать запрос."
].join(" ");

function aliceResponse(text, endSession = false, history = [], userState = null) {
  const result = {
    version: "1.0",
    response: { text: fitAliceText(text), end_session: endSession },
    session_state: { history }
  };
  if (userState && typeof userState === "object") result.user_state_update = userState;
  return result;
}

function fitAliceText(value) {
  const text = String(value ?? "")
    .replace(/[\r\n\t]+/g, " ")
    .replace(/\s{2,}/g, " ")
    .trim();

  if (text.length <= MAX_ALICE_TEXT) return text || "Не удалось подготовить ответ.";

  const candidate = text.slice(0, MAX_ALICE_TEXT - 1);
  const sentenceEnd = Math.max(
    candidate.lastIndexOf(". "),
    candidate.lastIndexOf("! "),
    candidate.lastIndexOf("? ")
  );
  if (sentenceEnd >= 300) return candidate.slice(0, sentenceEnd + 1).trim();

  const lastSpace = candidate.lastIndexOf(" ");
  return (lastSpace > 200 ? candidate.slice(0, lastSpace) : candidate).trim() + "…";
}

function isSearchIntent(text) {
  const value = String(text || "").trim();
  if (!value) return false;
  return /\b(latest|today|current|news|weather|price|prices|exchange rate|recent|search|look up|who won|score|schedule|opening hours|movie|film|series|album|recipe|rating|review|digest)\b|дайджест|обзор за день|коротко о главном|сегодня|сейчас|на данный момент|последн[\p{L}]*|новост[\p{L}]*|погод[\p{L}]*|курс валют|найди|поищи|актуальн[\p{L}]*|сколько стоит|свеж[\p{L}]* данн[\p{L}]*|что нового|кто выиграл|результат[\p{L}]* матч|счёт матч|расписани[\p{L}]*|работает ли сейчас|открыт[\p{L}]* сейчас|цена[\p{L}]* на|подбери .*фильм|посоветуй фильм|что посмотреть|рейтинг[\p{L}]* фильм|кинопоиск|imdb|подбери сериал|посоветуй сериал|нов[\p{L}]* альбом|дискограф[\p{L}]*|похожие исполнител[\p{L}]*|посоветуй музыку|подбери музыку|метал[\p{L}]*|металл[\p{L}]*|heavy metal|death metal|black metal|metalcore|deathcore|progressive metal|Gojira|Meshuggah|Lamb of God|Jinjer|альбом[\p{L}]*|релиз[\p{L}]*|концерт[\p{L}]*|тур[\p{L}]*|дай рецепт|рецепт[\p{L}]*/iu.test(value);
}

function isMusicControlIntent(text) {
  const value = String(text || "").trim();
  return /^(включи|запусти|поставь|проиграй|начни|останови|поставь на паузу|пауза|продолжи|возобнови|следующий трек|предыдущий трек|переключи трек|громче|тише|сделай потише|сделай погромче|перемешай|включи перемешивание|что играет сейчас|найди плейлист|поищи плейлист|включи (?:мои? )?(?:любимые|понравившиеся|лайкнутые)|поставь (?:мои? )?(?:любимые|понравившиеся|лайкнутые))(?:\s|$|[,.!?])/iu.test(value)
    || /(?:^|\s)(следующий трек|предыдущий трек|поставь на паузу|возобнови воспроизведение|что играет сейчас)(?:\s|$|[,.!?])/iu.test(value)
    || /(?:громкость|звук)\s*(?:на\s*)?\d{1,3}\s*%?/iu.test(value);
}

function isNewsIntent(text) {
  const value = String(text || "").trim();
  return /дайджест|обзор за день|коротко о главном|новост[\p{L}]*|сводк[\p{L}]*|что нового|главн[\p{L}]* событи[\p{L}]*|событи[\p{L}]* дня|обзор новост[\p{L}]*|расскажи о событиях|что происходит в мире|дай новост[\p{L}]*/iu.test(value);
}
function isDigestIntent(text) {
  return /дайджест|обзор за день|коротко о главном/iu.test(String(text || "").trim());
}

function digestKey(item) {
  return String(item?.title || "").toLocaleLowerCase("ru").replace(/[^\p{L}\p{N}]+/gu, " ").trim().slice(0, 80);
}

function filterDigestItems(categories, previouslySeen = []) {
  const seen = new Set(Array.isArray(previouslySeen) ? previouslySeen : []);
  const fresh = {};
  const usedNow = new Set();
  for (const [category, items] of Object.entries(categories)) {
    fresh[category] = [];
    for (const item of Array.isArray(items) ? items : []) {
      const key = digestKey(item);
      if (!key || seen.has(key) || usedNow.has(key)) continue;
      usedNow.add(key);
      fresh[category].push(item);
      if (fresh[category].length >= 2) break;
    }
  }
  return fresh;
}

function updateDigestSeen(categories, previouslySeen = []) {
  const added = Object.values(categories).flat().map(digestKey).filter(Boolean);
  return [...new Set([...added, ...(Array.isArray(previouslySeen) ? previouslySeen : [])])].slice(0, 8);
}

async function searchDigestCategory(query, timeoutMs) {
  const key = process.env.SERPER_API_KEY;
  if (!key) {
    console.warn("Digest search unavailable: SERPER_API_KEY is missing.");
    return [];
  }
  if (timeoutMs < 150) {
    console.warn("Digest search skipped: insufficient response time budget.");
    return [];
  }

  const startedAt = Date.now();
  const request = async (newsMode, budget) => {
    const body = { q: query, gl: "ru", hl: "ru", num: 6 };
    if (newsMode) body.tbm = "nws";
    const result = await fetchJson("https://google.serper.dev/search", {
      method: "POST",
      headers: { "X-API-KEY": key, "Content-Type": "application/json" },
      body: JSON.stringify(body)
    }, budget);
    if (!result.response.ok) {
      console.warn("Digest Serper request failed:", result.response.status, newsMode ? "news" : "web");
      return [];
    }
    const source = newsMode
      ? (Array.isArray(result.data.news) ? result.data.news : [])
      : (Array.isArray(result.data.organic) ? result.data.organic : []);
    return source.filter(item => item && (item.title || item.link)).map(item => ({
      title: String(item.title || "").slice(0, 180),
      snippet: String(item.snippet || "").slice(0, 320),
      link: String(item.link || "").slice(0, 240),
      date: String(item.date || "").slice(0, 60)
    })).filter((item, index, all) =>
      all.findIndex(other => digestKey(other) === digestKey(item)) === index
    ).slice(0, 5);
  };

  try {
    const primary = await request(true, timeoutMs);
    if (primary.length) return primary;

    // News verticals can be empty or unavailable for a query. Fall back to
    // ordinary web results instead of silently treating that as no news.
    const remaining = timeoutMs - (Date.now() - startedAt);
    if (remaining < 150) {
      console.warn("Digest search fallback skipped: news search used the available time budget.");
      return [];
    }
    const fallback = await request(false, remaining);
    if (!fallback.length) console.warn("Digest search returned no news or web results for query:", query);
    return fallback;
  } catch (error) {
    console.warn("Digest Serper search failed:", error?.name || "Error", error?.message || "unknown error");
    return [];
  }
}

function buildDigestSearchContext(categories) {
  return Object.entries(categories).map(([name, items]) => {
    const lines = items.map((item, index) => String(index + 1) + ". " + item.title + (item.date ? " (" + item.date + ")" : "") + ": " + item.snippet + " " + item.link);
    return name + ":\n" + (lines.length ? lines.join("\n") : "Свежих материалов не найдено.");
  }).join("\n\n");
}

function safeHistory(history) {
  if (!Array.isArray(history)) return [];
  return history
    .filter(item => item && (item.role === "user" || item.role === "model") && typeof item.text === "string")
    .slice(-MAX_HISTORY_MESSAGES)
    .map(item => ({ role: item.role, text: item.text.slice(0, MAX_HISTORY_MESSAGE_CHARS) }));
}

async function fetchJson(url, options, timeoutMs) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), Math.max(100, timeoutMs));
  try {
    const response = await fetch(url, { ...options, signal: controller.signal });
    const data = await response.json().catch(() => ({}));
    return { response, data };
  } finally {
    clearTimeout(timer);
  }
}

async function searchWeb(query, timeoutMs) {
  const key = process.env.SERPER_API_KEY;
  if (!key || timeoutMs < 150) return "";

  try {
    const { response, data } = await fetchJson(
      "https://google.serper.dev/search",
      {
        method: "POST",
        headers: {
          "X-API-KEY": key,
          "Content-Type": "application/json"
        },
        body: JSON.stringify({
          q: query,
          gl: "ru",
          hl: "ru",
          num: 5,
          ...(isNewsIntent(query) ? { tbm: "nws" } : {})
        })
      },
      Math.min(SERPER_TIMEOUT_MS, timeoutMs)
    );

    if (!response.ok) {
      console.warn("Serper request failed with HTTP", response.status);
      return "";
    }

    const sourceItems = (isNewsIntent(query) && Array.isArray(data.news) && data.news.length) ? data.news : (Array.isArray(data.organic) ? data.organic : []);
    const items = sourceItems
      .slice(0, 4)
      .map((item, i) => {
        const title = String(item.title || "").slice(0, 180);
        const snippet = String(item.snippet || "").slice(0, 420);
        const link = String(item.link || "").slice(0, 240);
        const date = item.date ? " · " + String(item.date).slice(0, 60) : "";
        return `${i + 1}. ${title}${date}: ${snippet} ${link}`.trim();
      });

    const answerBox = data.answerBox?.answer || data.answerBox?.snippet;
    if (answerBox) items.unshift(`Краткий ответ поисковика: ${String(answerBox).slice(0, 350)}`);
    return items.length ? items.join("\n") : "";
  } catch (error) {
    console.warn("Serper request did not finish in time; continuing without search.");
    return "";
  }
}

async function askGemini(text, history, searchContext, timeoutMs) {
  const timezone = String(process.env.APP_TIME_ZONE || "Europe/Moscow").trim();
  const currentDateTime = new Intl.DateTimeFormat("ru-RU", {
    dateStyle: "full",
    timeStyle: "short",
    timeZone: timezone
  }).format(new Date());

  const key = process.env.GEMINI_API_KEY;
  if (!key) throw new Error("MISSING_GEMINI_KEY");
  if (timeoutMs < 250) throw new Error("TIME_BUDGET_EXHAUSTED");

  const model = String(process.env.GEMINI_MODEL || DEFAULT_MODEL).trim();
  if (!/^[A-Za-z0-9._-]+$/.test(model)) throw new Error("INVALID_MODEL_NAME");

  const contents = safeHistory(history).map(item => ({
    role: item.role,
    parts: [{ text: item.text }]
  }));

  const prompt = searchContext
    ? `${text}\n\nРезультаты поиска в интернете (могут быть неполными):\n${searchContext}\nИспользуй результаты только если они относятся к вопросу. Если их недостаточно, скажи об этом.`
    : text;
  contents.push({ role: "user", parts: [{ text: prompt }] });

  const { response, data } = await fetchJson(
    `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`,
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-goog-api-key": key
      },
      body: JSON.stringify({
        systemInstruction: {
          parts: [{
            text: `${SYSTEM_PROMPT}
Текущая дата и время: ${currentDateTime}.
Часовой пояс: ${timezone}.
Если пользователь спрашивает сегодняшнюю дату или время, используй эти данные. Не угадывай дату и не используй дату из своих знаний.`
          }]
        },
        contents,
        generationConfig: {
          temperature: 0.4,
          maxOutputTokens: 320,
          thinkingConfig: { thinkingLevel: "low" }
        }
      })
    },
    Math.min(GEMINI_TIMEOUT_MS, timeoutMs)
  );

  if (!response.ok) {
    const status = Number(response.status);
    console.error("Gemini request failed with HTTP", status);
    if (status === 401 || status === 403) throw new Error("GEMINI_KEY_REJECTED");
    if (status === 429) throw new Error("GEMINI_QUOTA");
    if (status >= 500) throw new Error("GEMINI_TEMPORARY_ERROR");
    throw new Error("GEMINI_REQUEST_FAILED");
  }

  const candidate = data?.candidates?.[0];
  const answer = (candidate?.content?.parts || [])
    .map(part => typeof part.text === "string" ? part.text : "")
    .join("")
    .trim();

  if (!answer) {
    if (data?.promptFeedback?.blockReason) throw new Error("GEMINI_BLOCKED");
    if (candidate?.finishReason === "MAX_TOKENS") throw new Error("GEMINI_OUTPUT_LIMIT");
    throw new Error("GEMINI_EMPTY_RESPONSE");
  }
  if (candidate?.finishReason === "MAX_TOKENS") {
    console.warn("Gemini reached the output token limit.");
  }
  return answer;
}

function errorForUser(error) {
  switch (error?.message) {
    case "MISSING_GEMINI_KEY":
      return "Сервер пока не настроен. Проверьте переменную GEMINI_API_KEY в настройках Vercel.";
    case "GEMINI_KEY_REJECTED":
      return "Не удалось подключиться к Gemini. Проверьте API-ключ в настройках Vercel.";
    case "GEMINI_QUOTA":
      return "Сейчас превышен лимит запросов к Gemini. Попробуйте немного позже.";
    case "GEMINI_BLOCKED":
      return "Я не смогла обработать этот запрос. Попробуйте спросить иначе.";
    case "GEMINI_OUTPUT_LIMIT":
      return "Вопрос оказался слишком сложным для быстрого ответа. Попробуйте немного уточнить его.";
    case "GEMINI_TEMPORARY_ERROR":
      return "Сервис Gemini временно перегружен. Попробуйте ещё раз чуть позже.";
    case "TIME_BUDGET_EXHAUSTED":
    case "AbortError":
      return "Не успела подготовить ответ. Попробуйте задать вопрос ещё раз, чуть короче.";
    default:
      return "Не получилось получить ответ от нейросети. Попробуйте ещё раз чуть позже.";
  }
}

export default async function handler(req, res) {
  if (req.method === "GET") {
    return res.status(200).json({
      ok: true,
      service: "alice-gemini-serper",
      message: "Webhook is ready. Yandex Dialogs should send POST requests to /api."
    });
  }

  if (req.method !== "POST") {
    res.setHeader("Allow", "GET, POST");
    return res.status(405).json({ error: "Method not allowed" });
  }

  const startedAt = Date.now();
  const remainingMs = () => TOTAL_RESPONSE_BUDGET_MS - (Date.now() - startedAt);
  const body = req.body && typeof req.body === "object" ? req.body : {};
  const text = String(body?.request?.command || body?.request?.original_utterance || "").trim();
  const oldHistory = safeHistory(body?.state?.session?.history);
  const oldUserState = body?.state?.user && typeof body.state.user === "object" ? body.state.user : {};

  if (!text) {
    return res.status(200).json(aliceResponse(
      "Привет! Я могу ответить на вопрос или найти актуальную информацию. Что хочешь узнать?",
      false,
      oldHistory,
      oldUserState
    ));
  }

  try {
    if (isMusicControlIntent(text)) {
      const musicAnswer = await handleSpotifyCommand(text);
      const history = [
        ...oldHistory,
        { role: "user", text: text.slice(0, MAX_HISTORY_MESSAGE_CHARS) },
        { role: "model", text: musicAnswer.slice(0, MAX_HISTORY_MESSAGE_CHARS) }
      ].slice(-MAX_HISTORY_MESSAGES);
      return res.status(200).json(aliceResponse(musicAnswer, false, history, oldUserState));
    }

    if (isDigestIntent(text)) {
      const queries = {
        "Тяжёлая музыка": "новости русской тяжелой музыки российский метал новые релизы группы концерты за последнюю неделю",
        "Кино": "новости кино новые премьеры фильмы трейлеры фестивали за последнюю неделю",
        "Главные новости": "главные новости России и мира технологии наука культура за последние сутки"
      };
      const searchTimeout = Math.min(SERPER_TIMEOUT_MS, Math.max(0, remainingMs() - 3000));
      const pairs = await Promise.all(Object.entries(queries).map(async ([name, query]) => [name, await searchDigestCategory(query, searchTimeout)]));
      const found = Object.fromEntries(pairs);
      const fresh = filterDigestItems(found, oldUserState.digest_seen || []);
      const freshCount = Object.values(fresh).reduce((sum, items) => sum + items.length, 0);
      if (!freshCount) {
        const message = Object.values(found).some(items => items.length)
          ? "Я уже рассказывала найденные материалы. Пока нет новых фактов без повторов. Попробуй попросить дайджест позже."
          : "Сейчас не удалось получить свежие материалы для дайджеста. Попробуй повторить запрос немного позже.";
        return res.status(200).json(aliceResponse(message, false, oldHistory, oldUserState));
      }
      const searchContext = "Материалы поиска по трём разделам:\n" + buildDigestSearchContext(fresh);
      const previousTitles = Array.isArray(oldUserState.digest_seen) ? oldUserState.digest_seen.join("; ") : "";
      const digestPrompt = "Расскажи голосовой дайджест на русском языке. Обязательно охвати три раздела: тяжёлая музыка (особенно русская сцена и метал), кино, главные новости. Дай по одному самому интересному свежему факту на каждый раздел; если в разделе есть два действительно разных важных факта, можно два. Не повторяй темы из предыдущих ответов в истории диалога и избегай сюжетов, похожих на уже рассказанные заголовки. Уже рассказанные заголовки: " + previousTitles + ". Используй только подтверждения из материалов поиска, не додумывай. Если по разделу нет свежего материала, коротко скажи об этом. Называй даты, когда они указаны. Уложись примерно в 850 символов, чтобы Алиса произнесла всё целиком. Запрос пользователя: " + text;
      const answer = await askGemini(digestPrompt, oldHistory, searchContext, Math.max(0, Math.min(GEMINI_TIMEOUT_MS, remainingMs() - 450)));
      const history = [...oldHistory, { role: "user", text: text.slice(0, MAX_HISTORY_MESSAGE_CHARS) }, { role: "model", text: answer.slice(0, MAX_HISTORY_MESSAGE_CHARS) }].slice(-MAX_HISTORY_MESSAGES);
      const userState = { ...oldUserState, digest_seen: updateDigestSeen(fresh, oldUserState.digest_seen || []) };
      return res.status(200).json(aliceResponse(answer, false, history, userState));
    }

    let searchContext = "";
    if (isSearchIntent(text) && process.env.SERPER_API_KEY) {
      searchContext = await searchWeb(
        text,
        Math.min(SERPER_TIMEOUT_MS, Math.max(0, remainingMs() - 3000))
      );
    }

    // News requests must never silently degrade into a generic, non-current answer.
    if (isNewsIntent(text) && !searchContext) {
      const message = process.env.SERPER_API_KEY
        ? "Сейчас не удалось получить свежие новости из интернета. Попробуй повторить запрос немного позже."
        : "Поиск новостей пока не настроен. Нужно проверить ключ Serper в настройках сервера.";
      return res.status(200).json(aliceResponse(message, false, oldHistory, oldUserState));
    }

    const answer = await askGemini(
      text,
      oldHistory,
      searchContext,
      Math.max(0, Math.min(GEMINI_TIMEOUT_MS, remainingMs() - 450))
    );

    const history = [
      ...oldHistory,
      { role: "user", text: text.slice(0, MAX_HISTORY_MESSAGE_CHARS) },
      { role: "model", text: answer.slice(0, MAX_HISTORY_MESSAGE_CHARS) }
    ].slice(-MAX_HISTORY_MESSAGES);

    return res.status(200).json(aliceResponse(answer, false, history, oldUserState));
  } catch (error) {
    const safeError = error?.message === "AbortError" ? "TIME_BUDGET_EXHAUSTED" : error;
    console.warn("Alice webhook returned a fallback response:", safeError?.message || "unknown error");
    return res.status(200).json(aliceResponse(errorForUser(safeError), false, oldHistory, oldUserState));
  }
}

export { aliceResponse, buildDigestSearchContext, digestKey, filterDigestItems, fitAliceText, isDigestIntent, isMusicControlIntent, isNewsIntent, isSearchIntent, safeHistory, updateDigestSeen };
