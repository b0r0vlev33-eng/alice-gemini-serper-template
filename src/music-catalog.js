import { getJson, putJson } from "./d1-store.js";

const CATALOG_KEY = "music-catalog/snapshot.json";
const ALT_WALL_GENRES = [
  "Alternative Metal", "Nu Metal", "Melodic Metalcore", "Metalcore",
  "Deathcore", "Melodic Death Metal", "Progressive Metalcore",
  "Post-Hardcore", "Mainstream Post-Hardcore", "Melodic Black Metal",
  "Black Metal", "Death Metal", "Progressive Metal", "Groove Metal",
  "Industrial Metal", "Folk Metal", "Hardcore", "Alternative Rock",
  "Heavy Metal", "Power Metal", "Symphonic Metal", "Thrash Metal",
  "Doom Metal", "Speed Metal", "Gothic Metal", "Sludge Metal",
  "Technical Death Metal", "Progressive Death Metal", "Math Metal",
  "Melodic Hardcore", "Folk Rock", "Post-Metal", "Modern Metal",
  "Hard Rock", "Punk Rock", "Grunge", "Post-Grunge", "Emocore",
  "Screamo", "Emo Violence", "Nintendocore", "Chaotic Hardcore",
  "Crossover", "Technical Deathcore", "Progressive Deathcore",
  "Moshable Metalcore", "Moshcore", "Trancecore", "Thrashcore (Fastcore)",
  "Powerviolence", "Beatdown Hardcore", "Noisecore", "Horror Punk",
  "Ska Punk", "Pop Punk", "Crust", "Grindcore", "Mathcore",
  "Goregrind", "Deathgrind", "Post-Punk", "Gothic Rock", "Noise Rock",
  "Math Rock", "Deathrock", "New Wave", "Progressive Rock", "Art Rock",
  "Visual Kei", "Psychedelic Rock", "Post-Rock", "Stoner Rock",
  "Rap Rock", "Rapcore", "Industrial Rock", "Shoegaze", "Britpop",
  "Indie Rock", "Darkwave", "Dark Ambient", "Neofolk", "EBM"
];

const SEED_ARTISTS = [
  ["Stigmata", ["Melodic Metalcore"]],
  ["Rashamba", ["Melodic Metalcore"]],
  ["NeoNate", ["Melodic Metalcore"]],
  ["My Autumn", ["Melodic Metalcore", "Deathcore"]],
  ["Scotch", ["Melodic Metalcore", "Mainstream Post-Hardcore"]],
  ["Kambodge", ["Melodic Metalcore", "Melodic Hardcore"]],
  ["Sumatra", ["Melodic Death Metal", "Progressive Deathcore"]],
  ["Inexist", ["Melodic Death Metal", "Modern Metal"]],
  ["Illidiance", ["Melodic Black Metal", "Electronic", "Industrial Metal"]],
  ["Second To Sun", ["Melodic Black Metal", "Black Metal"]],
  ["Eutonazia Kordax", ["Melodic Black Metal", "Symphonic Black Metal"]],
  ["Tvangeste", ["Melodic Black Metal", "Symphonic Black Metal"]],
  ["Absenth", ["Melodic Death Metal"]],
  ["Arcanum Sanctum", ["Melodic Death Metal"]],
  ["Sunless Rise", ["Melodic Death Metal"]],
  ["Skyglow", ["Progressive Death Metal"]],
  ["God Syndrome", ["Melodic Death Metal"]],
  ["Disdained Grace", ["Melodic Death Metal"]],
  ["Stielas Storhett", ["Black Metal"]],
  ["Alkonost", ["Folk Metal"]],
  ["Akado", ["Nu Metal", "Visual Kei"]],
  ["Tracktor Bowling", ["Alternative Rock", "Nu Metal"]],
  ["Evil Not Alone", ["Alternative Metal", "Nu Metal", "Rapcore"]],
  ["Психея", ["Alternative Metal", "Experimental"]],
  ["Таймсквер", ["Alternative Metal"]],
  ["Ауткаст", ["Alternative Metal"]],
  ["Ease of Disgust", ["Deathcore"]],
  ["Vector of Underground", ["Death Metal", "Experimental"]],
  ["Totem", ["Melodic Metalcore"]],
  ["Molecul", ["Nu Metal", "Electronic"]],
  ["AMATORY", ["Alternative Metal", "Modern Metal"]]
];


const ROSTOV_ARCHIVE_NAMES = [
  "Coda", "Decayed Core", "Detonator", "Dizel", "Dr Rock & The Jive", "Eterna",
  "Excrementum", "Fomalhaut", "Frezy Grant", "Funeral", "Funeral Speech",
  "Habidoo Band", "M-cult", "No Past", "Post Scriptum", "Pride", "Psycho Family",
  "RAW LAW", "Sacrificed", "Sunchariot", "Абвиотура", "Адмирал Бен Боу",
  "Апогей", "Бардо", "Бежин луг", "Вечный Двигатель", "Дао",
  "Движущиеся Тротуары", "День и Вечер", "Зевс", "Ключи", "Коллекция Снов",
  "Корова на траве", "Легион", "Люди Красного Дерева", "Младший Живой",
  "Музей Восковых Фигур", "Одним Махом", "Пекин Роу-Роу", "Посторонним В.",
  "Светофор", "Спутник Восток", "Старуха Изергиль", "Третий Крест",
  "Фруктовый Кефир", "Хаджигирей", "Чебоза", "Черепахи", "Элен", "Ярополк"
];
const ROSTOV_CURRENT_ARTISTS = [
  { name: "Зелёный Горошек", genres: ["Russian Rock"], sources: ["Rock-on-Don community report", "BirHof concert archive"], urls: ["https://m.fishki.net/5025504-rok-nad-donom.html", "https://beerhof.ru/poster/"], status: "reported-current" },
  { name: "Ядрица", genres: ["Folk Rock"], sources: ["Rock-on-Don community report", "Rostovchanka", "DON24"], urls: ["https://m.fishki.net/5025504-rok-nad-donom.html", "https://rostovchanka-media.ru/dosug-i-kultura/konczertyi/", "https://don24.ru/rubric/afisha/chto-poslushat-v-rostove-kolumbiyskiy-death-metal-elektronnyy-hip-hop-i-old-skul.html"], status: "reported-current" },
  { name: "Deviltears", genres: ["Melodic Metal"], sources: ["Rostovchanka"], urls: ["https://rostovchanka-media.ru/dosug-i-kultura/konczertyi/deviltears"], status: "last-reported-2019" },
  { name: "Ink.Visitor", genres: ["Alternative Rock"], sources: ["Rostovchanka"], urls: ["https://rostovchanka-media.ru/dosug-i-kultura/konczertyi/"], status: "reported-in-regional-press" },
  { name: "Оранжевый Свет", genres: ["Russian Rock"], sources: ["Rostovchanka"], urls: ["https://rostovchanka-media.ru/dosug-i-kultura/konczertyi/"], status: "reported-in-regional-press" },
  { name: "Морок", genres: ["Dark Folk Rock"], sources: ["Afisha festival listing"], urls: ["https://festivals.afisha.ru/festival/folk-rok-festival-zhyolud-6051367/"], status: "reported-current-2026" },
  { name: "Альгиз", genres: ["Folk"], sources: ["Afisha festival listing"], urls: ["https://festivals.afisha.ru/festival/folk-rok-festival-zhyolud-6051367/"], status: "reported-current-2026" },
  { name: "ROTTING FOLIAGE", genres: ["Black Metal"], sources: ["More Hate Productions"], urls: ["https://www.morehate.com/bands?id=345"], status: "reported-formed-2022" },
  { name: "Чёрная Жемчужина", genres: ["Rock"], sources: ["DON24"], urls: ["https://don24.ru/rubric/afisha/chto-poslushat-v-rostove-kolumbiyskiy-death-metal-elektronnyy-hip-hop-i-old-skul.html"], status: "historical-report" },
  ...["Поляриs", "Йошкин КотЪ", "Джон Нэш", "Нет Неба", "8БИТ"].map(name => ({
    name, genres: [], sources: ["Rock-on-Don community report"], urls: ["https://m.fishki.net/5025504-rok-nad-donom.html"], status: "reported-current"
  })),
  ...["Sacra", "Electric Chinas", "Fire'n'Roll"].map(name => ({
    name, genres: [], sources: ["BerievRockFest 2015"], urls: ["https://mytaganrog.com/yanews/080915/v-taganroge-vo-vtoroy-raz-proydyot-rok-festival-berievrockfest"], status: "historical-report"
  }))
];

const normalize = value => String(value || "")
  .replace(/&#(\d+);/g, (_, code) => String.fromCodePoint(Number(code)))
  .replace(/&#x([\da-f]+);/gi, (_, code) => String.fromCodePoint(parseInt(code, 16)))
  .replace(/&amp;/g, "&").replace(/&nbsp;/gi, " ")
  .replace(/&apos;|&#0*39;/gi, "'").replace(/&quot;/gi, '"')
  .replace(/<[^>]*>/g, " ").replace(/\s+/g, " ").trim();

export function describeFetchError(error) {
  const name = String(error?.name || "Error");
  const message = String(error?.message || "").replace(/\s+/g, " ").trim().slice(0, 100);
  return message ? name + ":" + message : name;
}
function fetchWithTimeout(url, timeoutMs = 7000, extraHeaders = {}) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  return fetch(url, {
    headers: {
      "user-agent": "PersonalAssistantMusicCatalog/1.0 (+catalog refresh)",
      ...extraHeaders
    },
    signal: controller.signal
  }).finally(() => clearTimeout(timer));
}

const DARKSIDE_REQUEST_HEADERS = {
  "user-agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/131.0.0.0 Safari/537.36",
  "accept": "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
  "accept-language": "ru-RU,ru;q=0.9,en;q=0.8",
  "referer": "https://www.darkside.ru/"
};

export async function mapInBatches(items, batchSize, mapper) {
  const values = Array.isArray(items) ? items : [];
  const size = Math.max(1, Math.min(values.length || 1, Number(batchSize) || 1));
  const results = [];
  for (let offset = 0; offset < values.length; offset += size) {
    const batch = await Promise.all(values.slice(offset, offset + size).map(mapper));
    results.push(...batch);
  }
  return results;
}

export function selectImudbGenreBatch(genres, dayNumber = Math.floor(Date.now() / 86400000), batchSize = 3) {
  const available = Array.isArray(genres) ? genres : [];
  if (!available.length) return [];
  const size = Math.max(1, Math.min(available.length, Number(batchSize) || 3));
  const day = Math.max(0, Math.floor(Number(dayNumber) || 0));
  const start = (day * size) % available.length;
  return Array.from({ length: Math.min(size, available.length) }, (_, index) =>
    available[(start + index) % available.length]
  );
}

export function selectAltwallGenreBatch(discoveredGenres, dayNumber = Math.floor(Date.now() / 86400000), batchSize = 24) {
  const available = (discoveredGenres || []).filter(item => ALT_WALL_GENRES.some(name =>
    name.toLocaleLowerCase("en") === String(item.name || "").toLocaleLowerCase("en")
  ));
  if (!available.length) return [];
  const size = Math.max(1, Math.min(available.length, Number(batchSize) || 24));
  const start = (Math.max(0, Math.floor(Number(dayNumber) || 0) * size)) % available.length;
  return Array.from({ length: Math.min(size, available.length) }, (_, index) =>
    available[(start + index) % available.length]
  );
}

export function parseAltwallGenreIndex(html) {
  const genres = new Map();
  const pattern = /<a\b[^>]*href=["'][^"']*genres\.php\?show=(\d+)[^"']*["'][^>]*>([\s\S]*?)<\/a>/gi;
  for (const match of String(html || "").matchAll(pattern)) {
    const name = normalize(match[2]);
    const id = String(match[1]);
    if (name && name.length < 80 && !genres.has(id)) genres.set(id, { id, name });
  }
  return [...genres.values()];
}

export function parseAltwallGenreArtists(html, genreName, genreUrl = "") {
  const artists = new Map();
  const pattern = /<a\b[^>]*href=["'][^"']*(?:groups|group)\.php\?show=([^"'&]+)[^"']*["'][^>]*>([\s\S]*?)<\/a>/gi;
  for (const match of String(html || "").matchAll(pattern)) {
    const name = normalize(match[2]);
    if (!name || name.length > 100 || /^(?:читать|далее|поиск|группы)$/i.test(name)) continue;
    const key = name.toLocaleLowerCase("ru");
    const current = artists.get(key) || { name, genres: [], sources: [], urls: [] };
    if (!current.genres.includes(genreName)) current.genres.push(genreName);
    if (!current.sources.includes("Altwall")) current.sources.push("Altwall");
    if (genreUrl && !current.urls.includes(genreUrl)) current.urls.push(genreUrl);
    artists.set(key, current);
  }
  return [...artists.values()];
}



export function parseMetalUndergroundRussianBands(html) {
  const entries = new Map();
  const pattern = /<a\b[^>]*href=["']([^"']*\/bands\/details\.cfm\?[^"']*bandid=[^"']*)["'][^>]*>([\s\S]*?)<\/a>/gi;
  for (const match of String(html || "").matchAll(pattern)) {
    const name = normalize(match[2]);
    if (!name || name.length < 2 || name.length > 100) continue;
    if (/^(?:band|home|login|join now|news|reviews|interviews)$/i.test(name)) continue;
    const rowStart = String(html || "").lastIndexOf("<tr", match.index);
    const rowEndIndex = String(html || "").indexOf("</tr>", match.index);
    const row = rowStart >= 0 && rowEndIndex >= 0
      ? String(html || "").slice(rowStart, rowEndIndex)
      : match[0];
    const cells = [...row.matchAll(/<td\b[^>]*>([\s\S]*?)<\/td>/gi)].map(cell => normalize(cell[1]));
    const formedYearMatch = String(cells[1] || "").match(/\b((?:19|20)\d{2})\b/);
    const statusText = String(cells[3] || "").toLocaleLowerCase("en");
    const status = statusText.includes("active")
      ? "reported-active"
      : statusText.includes("disbanded") || statusText.includes("split")
        ? "reported-disbanded"
        : "reported-unknown";
    const href = match[1].startsWith("http")
      ? match[1]
      : "https://www.metalunderground.com" + match[1];
    const key = name.toLocaleLowerCase("ru").replace(/ё/g, "е");
    entries.set(key, {
      name,
      genres: [],
      sources: ["Metal Underground"],
      urls: [href],
      country: "Россия",
      city: cells[2] || "",
      formedYear: formedYearMatch ? Number(formedYearMatch[1]) : null,
      status,
      artistType: "group"
    });
  }
  return [...entries.values()];
}


export function parseTheMetalNetRussianBands(html) {
  const entries = new Map();
  const pattern = /<a\b[^>]*href=["']([^"']*\/band\/[^"']*)["'][^>]*>([\s\S]*?)<\/a>/gi;
  for (const match of String(html || "").matchAll(pattern)) {
    const rawHref = match[1].split("?")[0].replace(/\/+$/, "");
    const pathOnly = rawHref.replace(/^https?:\/\/[^/]+/i, "");
    const segments = pathOnly.split("/").filter(Boolean);
    if (segments.length !== 2 || segments[0] !== "band") continue;
    const name = normalize(match[2]);
    if (!name || name.length < 2 || name.length > 100) continue;
    if (/^(?:band|bands|image|coming soon)$/i.test(name)) continue;
    const tailStart = match.index + match[0].length;
    const nextBandIndex = String(html || "").indexOf("/band/", tailStart);
    const tailEnd = nextBandIndex >= 0 ? nextBandIndex : Math.min(String(html || "").length, tailStart + 700);
    const tail = String(html || "").slice(tailStart, tailEnd);
    const genres = [...tail.matchAll(/<a\b[^>]*href=["'][^"']*\/genre\/[^"']*["'][^>]*>([\s\S]*?)<\/a>/gi)]
      .map(item => normalize(item[1])).filter(Boolean);
    const tailText = normalize(tail);
    const cityYearMatch = tailText.match(/([A-Za-zА-ЯЁё][A-Za-zА-ЯЁё .'-]{1,60}),\s*((?:19|20)\d{2})\b/);
    const yearOnlyMatch = tailText.match(/\b((?:19|20)\d{2})\b/);
    const key = name.toLocaleLowerCase("ru").replace(/ё/g, "е");
    const href = match[1].startsWith("http") ? match[1] : "https://themetalnet.com" + match[1];
    const current = entries.get(key) || {
      name, genres: [], sources: ["TheMetalNet"], urls: [],
      country: "Россия",
      artistType: "group",
      city: cityYearMatch ? cityYearMatch[1].trim() : "",
      formedYear: cityYearMatch ? Number(cityYearMatch[2]) : (yearOnlyMatch ? Number(yearOnlyMatch[1]) : null)
    };
    for (const genre of genres) if (!current.genres.includes(genre)) current.genres.push(genre);
    if (!current.urls.includes(href)) current.urls.push(href);
    entries.set(key, current);
  }
  return [...entries.values()];
}


export function parseImudbRussianGenreBands(html, genreName, genrePageUrl = "") {
  const entries = new Map();
  const pattern = /<a\b[^>]*href=["']([^"']*\/artist\/[^"']*)["'][^>]*>([\s\S]*?)<\/a>/gi;
  for (const match of String(html || "").matchAll(pattern)) {
    const rawHtml = match[2];
    const rawLabel = normalize(rawHtml);
    const heading = rawHtml.match(/<(?:strong|b|h[1-6])\b[^>]*>([\s\S]*?)<\/(?:strong|b|h[1-6])>/i);
    const slug = match[1].split("?")[0].split("/").filter(Boolean).pop() || "";
    const markers = /\s+(?:Group\s*·|Person\s*·|Russian\b|Progressive\b|Cyber\b|Melodic\b|Heavy\b|Brutal\b|Symphonic\b|Folk\b|Black\b|Doom\b|Thrash\b|Power\b|Alternative\b|Industrial\b|Metalcore\b|Death\s+Metal\b)/i;
    const marker = rawLabel.match(markers);
    const inferredName = marker ? rawLabel.slice(0, marker.index).trim() : rawLabel;
    const name = normalize(heading ? heading[1] : (inferredName || slug.replace(/-/g, " ")));
    if (!name || name.length < 2 || name.length > 100) continue;
    if (/^(?:artist|artists|search|explore|genres)$/i.test(name)) continue;
    const href = match[1].startsWith("http") ? match[1] : "https://imudb.co" + match[1];
    const formedYearMatch = rawLabel.match(/\b((?:19|20)\d{2})\b/);
    const key = name.toLocaleLowerCase("ru").replace(/ё/g, "е");
    const current = entries.get(key) || {
      name, genres: [], sources: ["IMUDB"], urls: [], country: "Россия",
      artistType: /Person\s*·\s*RU/i.test(rawLabel) ? "person" : (/Group\s*·\s*RU|\bband\b/i.test(rawLabel) ? "group" : "")
    };
    if (genreName && !current.genres.includes(genreName)) current.genres.push(genreName);
    if (!current.urls.includes(href)) current.urls.push(href);
    if (genrePageUrl && !current.urls.includes(genrePageUrl)) current.urls.push(genrePageUrl);
    if (!current.formedYear && formedYearMatch) current.formedYear = Number(formedYearMatch[1]);
    entries.set(key, current);
  }
  return [...entries.values()];
}

const STRAH_GENRES = {
  Death: "Death Metal", Black: "Black Metal", Heavy: "Heavy Metal",
  Thrash: "Thrash Metal", Doom: "Doom Metal", Gothic: "Gothic Metal",
  Power: "Power Metal", Prog: "Progressive Metal", Folk: "Folk Metal",
  Industrial: "Industrial Metal"
};

export function parseStrahRostovBands(html) {
  const entries = new Map();
  const pattern = /<a\b[^>]*href=["']([^"']*\/artist\/[^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi;
  for (const match of String(html || "").matchAll(pattern)) {
    const rawLabel = normalize(match[2]);
    const genreMatch = rawLabel.match(/·\s*([A-Za-z]+)\s+[\d.]+$/);
    const yearMatch = rawLabel.match(/\b((?:19|20)\d{2})\b/);
    const name = normalize(rawLabel.replace(/\s+\d{4}\s*·.*$/, "").replace(/\s*·\s*[A-Za-z]+\s+[\d.]+$/, ""));
    if (!name || name.length < 2 || name.length > 100) continue;
    const genres = genreMatch && STRAH_GENRES[genreMatch[1]] ? [STRAH_GENRES[genreMatch[1]]] : [];
    const href = match[1].startsWith("http") ? match[1] : "https://strahmusic.com" + match[1];
    const key = name.toLocaleLowerCase("ru").replace(/ё/g, "е");
    entries.set(key, {
      name, genres, sources: ["Strah"], urls: [href, "https://strahmusic.com/city/ru/rostov-on-don/"],
      country: "Россия", city: "Ростов-на-Дону",
      formedYear: yearMatch ? Number(yearMatch[1]) : null,
      status: "catalogued", artistType: "group"
    });
  }
  return [...entries.values()];
}

export function parseImudbRostovBands(html, placePageUrl = "https://imudb.co/place/rostov-on-don/") {
  const entries = new Map();
  const pattern = /<a\b[^>]*href=["']([^"']*\/artist\/[^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi;
  for (const match of String(html || "").matchAll(pattern)) {
    const rawHtml = match[2];
    const rawLabel = normalize(rawHtml);
    const heading = rawHtml.match(/<(?:strong|b|h[1-6])\b[^>]*>([\s\S]*?)<\/(?:strong|b|h[1-6])>/i);
    const isGroup = /\bgroup\b|\bband\b|\bduo\b|\bchoir\b|\bproject\b/i.test(rawLabel) || /\b(?:death|black|heavy|folk|brutal)\s+(?:black\s+)?metal\b|post-?punk/i.test(rawLabel);
    if (!isGroup) continue;
    const markers = /\s+(?:Group\s*·|Russian\s+(?:[a-z-]+\s+)?(?:band|metal)|Post-punk\s+from\s+Russia|Black\s+Metal|Death\s+Metal|Brutal\s+Death|Folk\s+Metal|Heavy\s+Metal|Trance\s+duo|Choir\s*·)/i;
    const marker = rawLabel.match(markers);
    const inferredName = marker ? rawLabel.slice(0, marker.index).trim() : rawLabel;
    const name = normalize(heading ? heading[1] : inferredName);
    if (!name || name.length < 2 || name.length > 100) continue;
    const genres = [];
    const genreRules = [
      [/death\s*\/\s*black\s+metal|black\s*\/\s*death\s+metal/i, "Blackened Death Metal"],
      [/brutal\s+death\s+metal/i, "Brutal Death Metal"],
      [/death\s+metal/i, "Death Metal"],
      [/black\s+metal/i, "Black Metal"],
      [/folk\s+black\s+metal/i, "Folk Black Metal"],
      [/folk\s+metal/i, "Folk Metal"],
      [/heavy\s+metal/i, "Heavy Metal"],
      [/post-?punk/i, "Post-Punk"],
      [/trance/i, "Trance"]
    ];
    for (const [patternGenre, label] of genreRules) {
      if (!patternGenre.test(rawLabel) || genres.includes(label)) continue;
      if (label === "Death Metal" && genres.some(item => item.includes("Death Metal"))) continue;
      if (label === "Black Metal" && genres.some(item => item.includes("Black Metal"))) continue;
      if (label === "Folk Metal" && genres.some(item => item.includes("Folk Metal"))) continue;
      genres.push(label);
    }
    const href = match[1].startsWith("http") ? match[1] : "https://imudb.co" + match[1];
    const yearMatch = rawLabel.match(/\b((?:19|20)\d{2})\b/);
    const key = name.toLocaleLowerCase("ru").replace(/ё/g, "е");
    entries.set(key, {
      name, genres, sources: ["IMUDB"], urls: [href, placePageUrl],
      country: "Россия", city: "Ростов-на-Дону",
      formedYear: yearMatch ? Number(yearMatch[1]) : null,
      status: "catalogued", artistType: "group"
    });
  }
  return [...entries.values()];
}

export function parseMoreHateBands(html) {
  const entries = new Map();
  const pattern = /<a\b[^>]*href=["'](?:\.\/)?bands\.php\?id=(\d+)["'][^>]*>([\s\S]*?)<\/a>/gi;
  for (const match of String(html || "").matchAll(pattern)) {
    const name = normalize(match[2]).replace(/\s+/g, " ").trim();
    if (!name || name.length < 2 || name.length > 100) continue;
    const key = name.toLocaleLowerCase("ru").replace(/ё/g, "е");
    const href = "https://www.morehate.com/bands.php?id=" + match[1];
    const current = entries.get(key) || {
      name,
      genres: [],
      sources: ["More Hate Productions"],
      urls: [],
      status: "catalogued",
      artistType: "group"
    };
    if (!current.urls.includes(href)) current.urls.push(href);
    entries.set(key, current);
  }
  return [...entries.values()];
}
export function parseRostovRockGroups(html) {
  const groups = new Map();
  const pattern = /<a\b[^>]*href=["'][^"']*\/groups\/([^"'/?#]+)[^"']*["'][^>]*>([\s\S]*?)<\/a>/gi;
  for (const match of String(html || "").matchAll(pattern)) {
    const name = normalize(match[2]);
    if (!name || name.length > 100 || name.length < 2) continue;
    groups.set(name.toLocaleLowerCase("ru"), name);
  }
  return [...groups.values()];
}

const DARKSIDE_LETTERS = "ABCDEFGHIJKLMNOPQRSTUVWXYZ".split("");

export function selectDarksideLetterBatch(dayNumber = Math.floor(Date.now() / 86400000), batchSize = 2) {
  const size = Math.max(1, Math.min(DARKSIDE_LETTERS.length, Number(batchSize) || 2));
  const day = Number.isFinite(Number(dayNumber)) ? Math.floor(Number(dayNumber)) : Math.floor(Date.now() / 86400000);
  const start = ((day * size) % DARKSIDE_LETTERS.length + DARKSIDE_LETTERS.length) % DARKSIDE_LETTERS.length;
  return Array.from({ length: size }, (_, index) => DARKSIDE_LETTERS[(start + index) % DARKSIDE_LETTERS.length]);
}

export function parseDarksideBandEntries(html) {
  const entries = new Map();
  const pattern = /<a\b[^>]*href=["']([^"']*(?:\/bands?\/|band\.(?:php|phtml)|bands\.php)[^"']*)["'][^>]*>([\s\S]*?)<\/a>/gi;
  for (const match of String(html || "").matchAll(pattern)) {
    const raw = normalize(match[2]);
    const afterAnchor = String(html || "").slice(match.index, match.index + 900);
    const rowEnd = afterAnchor.search(/<\/(?:tr|li)>/i);
    const rowContext = rowEnd >= 0 ? afterAnchor.slice(0, rowEnd) : afterAnchor.slice(0, 240);
    const countryMatch = raw.match(/\[\s*(Россия|Russia)\s*\]$/i) ||
      rowContext.match(/(?:Россия|Russia)/i);
    const country = countryMatch ? "Россия" : "";
    const name = raw.replace(/\s*\[\s*(?:Россия|Russia)\s*\]$/i, "").trim();
    if (!name || name.length > 100 || name.length < 2) continue;
    if (/^(?:следующая|предыдущая|поиск|все группы|группы)$/i.test(name)) continue;
    const href = match[1];
    const url = href.startsWith("http") ? href : "https://www.darkside.ru" + href;
    const key = name.toLocaleLowerCase("ru").replace(/ё/g, "е");
    const current = entries.get(key) || { name, country, url };
    if (!current.country && country) current.country = country;
    if (!current.url && url) current.url = url;
    entries.set(key, current);
  }
  return [...entries.values()];
}

export function parseDarksideBandNames(html) {
  return parseDarksideBandEntries(html).map(item => item.name);
}

function mergeArtists(...collections) {
  const map = new Map();
  for (const artist of collections.flat()) {
    const rawName = normalize(artist?.name);
    const countryFromName = rawName.match(/\[\s*(Россия|Russia)\s*\]$/i) ? "Россия" : "";
    const name = rawName.replace(/\s*\[\s*(?:Россия|Russia)\s*\]$/i, "").trim();
    if (!name) continue;
    const key = name.toLocaleLowerCase("ru").replace(/ё/g, "е");
    const current = map.get(key) || { name, genres: [], sources: [], urls: [], status: artist.status || "", country: artist.country || countryFromName, city: artist.city || "", formedYear: artist.formedYear || null, artistType: artist.artistType || "" };
    for (const genre of artist.genres || []) if (genre && !current.genres.includes(genre)) current.genres.push(genre);
    for (const source of artist.sources || []) if (source && source !== "MusicBrainz" && !current.sources.includes(source)) current.sources.push(source);
    for (const url of artist.urls || []) if (url && !current.urls.includes(url)) current.urls.push(url);
    if (artist.status && !current.status) current.status = artist.status;
    if ((artist.country || countryFromName) && !current.country) current.country = artist.country || countryFromName;
    if (artist.city && !current.city) current.city = artist.city;
    if (artist.formedYear && !current.formedYear) current.formedYear = artist.formedYear;
    if (artist.artistType && !current.artistType) current.artistType = artist.artistType;
    map.set(key, current);
  }
  return [...map.values()];
}

export function getSeedMusicCatalog() {
  return mergeArtists(
    SEED_ARTISTS.map(([name, genres]) => ({ name, genres, sources: ["Altwall"], urls: ["https://altwall.net/genres.php"] })),
    ROSTOV_ARCHIVE_NAMES.map(name => ({ name, genres: [], sources: ["RostovRock Archive"], urls: ["https://www.rostovrock.ru/groups"], status: "historical", country: "Россия", city: "Ростов-на-Дону", artistType: "group" })),
    ROSTOV_CURRENT_ARTISTS.map(artist => ({ ...artist, country: "Россия", city: "Ростов-на-Дону", artistType: "group" }))
  );
}

function musicCatalogArtistKey(item) {
  return normalize(item?.name).toLocaleLowerCase("ru").replace(/ё/g, "е");
}

function musicCatalogArtistRetentionScore(item) {
  const country = String(item?.country || "").trim().toLocaleLowerCase("ru");
  const isRussian = country === "россия" || country === "russia";
  const isRostov = normalizeMusicCatalogCity(item?.city) === normalizeMusicCatalogCity("Ростов");
  const genreCount = Array.isArray(item?.genres) ? item.genres.length : 0;
  const sourceCount = Array.isArray(item?.sources) ? item.sources.length : 0;
  const currentStatus = item?.status === "reported-current-2026" ? 200 : 0;
  return (isRostov ? 100000 : 0) +
    (isRussian ? 10000 : 0) +
    Math.min(5, genreCount) * 1000 +
    Math.min(5, sourceCount) * 100 +
    currentStatus;
}

export function selectMusicCatalogSnapshotArtists(mergedArtists, currentArtists = [], limit = 6000) {
  const currentKeys = new Set(currentArtists.map(musicCatalogArtistKey).filter(Boolean));
  return [...(mergedArtists || [])]
    .map((artist, index) => ({
      artist,
      index,
      key: musicCatalogArtistKey(artist),
      score: musicCatalogArtistRetentionScore(artist)
    }))
    .sort((a, b) =>
      b.score - a.score ||
      Number(currentKeys.has(b.key)) - Number(currentKeys.has(a.key)) ||
      a.index - b.index
    )
    .slice(0, Math.max(1, Math.min(10000, Number(limit) || 6000)))
    .map(item => item.artist);
}

export async function refreshMusicCatalog(db, options = {}) {
  const timeoutMs = Math.max(1500, Math.min(10000, Number(options.timeoutMs) || 9000));
  const previous = await getJson(db, CATALOG_KEY, { artists: [], genres: [] }).catch(() => ({ artists: [], genres: [] }));
  const diagnostics = { attempted: [], succeeded: [], failed: [] };
  let artists = getSeedMusicCatalog();
  let genres = [];

  try {
    diagnostics.attempted.push("Altwall");
    const response = await fetchWithTimeout("https://altwall.net/genres.php", timeoutMs);
    if (!response.ok) throw new Error("HTTP " + response.status);
    const html = await response.text();
    const discoveredGenres = parseAltwallGenreIndex(html);
    genres = discoveredGenres;
    diagnostics.succeeded.push("Altwall:genres");
    // Rotate through the expanded genre tree in bounded daily batches.
    // The catalog snapshot merges each batch, keeping Cloudflare's subrequest
    // budget safe while all relevant genres are refreshed over several days.
    const selected = selectAltwallGenreBatch(discoveredGenres, Math.floor(Date.now() / 86400000), 24);
    const pages = [];
    // Read every configured metal/alternative subgenre, but cap concurrency
    // so the public catalog is not hit with a burst of simultaneous requests.
    for (let offset = 0; offset < selected.length; offset += 6) {
      const batch = await Promise.all(selected.slice(offset, offset + 6).map(async genre => {
        try {
          const page = await fetchWithTimeout("https://altwall.net/genres.php?show=" + encodeURIComponent(genre.id), timeoutMs);
          if (!page.ok) throw new Error("HTTP " + page.status);
          return parseAltwallGenreArtists(await page.text(), genre.name, "https://altwall.net/genres.php?show=" + encodeURIComponent(genre.id));
        } catch (error) {
          diagnostics.failed.push("Altwall:" + genre.name + ":" + describeFetchError(error));
          return [];
        }
      }));
      pages.push(...batch);
    }
    artists = mergeArtists(artists, ...pages);
    if (pages.some(page => page.length)) diagnostics.succeeded.push("Altwall:artists");
  } catch (error) {
    diagnostics.failed.push("Altwall:" + describeFetchError(error));
  }

  try {
    diagnostics.attempted.push("RostovRock");
    const response = await fetchWithTimeout("https://www.rostovrock.ru/groups", Math.max(timeoutMs, 15000));
    if (!response.ok) throw new Error("HTTP " + response.status);
    const names = parseRostovRockGroups(await response.text());
    if (!names.length) throw new Error("No group records parsed");
    artists = mergeArtists(artists, names.map(name => ({
      name, genres: [], sources: ["RostovRock Archive"],
      urls: ["https://www.rostovrock.ru/groups"], status: "historical",
      country: "Россия", city: "Ростов-на-Дону", artistType: "group"
    })));
    diagnostics.succeeded.push("RostovRock:" + names.length);
  } catch (error) {
    diagnostics.failed.push("RostovRock:" + describeFetchError(error));
  }

  try {
    diagnostics.attempted.push("Strah");
    const response = await fetchWithTimeout("https://strahmusic.com/city/ru/rostov-on-don/", timeoutMs);
    if (!response.ok) throw new Error("HTTP " + response.status);
    const bands = parseStrahRostovBands(await response.text());
    artists = mergeArtists(artists, bands);
    if (bands.length) diagnostics.succeeded.push("Strah:" + bands.length);
    else diagnostics.failed.push("Strah:NoBandRecordsParsed");
  } catch (error) {
    diagnostics.failed.push("Strah:" + describeFetchError(error));
  }

  if (!options.skipImudb) {
    try {
      diagnostics.attempted.push("IMUDB-Rostov");
      const response = await fetchWithTimeout("https://imudb.co/place/rostov-on-don/", timeoutMs);
      if (!response.ok) throw new Error("HTTP " + response.status);
      const bands = parseImudbRostovBands(await response.text());
      artists = mergeArtists(artists, bands);
      if (bands.length) diagnostics.succeeded.push("IMUDB-Rostov:" + bands.length);
      else diagnostics.failed.push("IMUDB-Rostov:NoBandRecordsParsed");
    } catch (error) {
      diagnostics.failed.push("IMUDB-Rostov:" + describeFetchError(error));
    }
  
  }

  try {
    diagnostics.attempted.push("MetalUnderground");
    const pages = await Promise.all([1, 2, 3].map(async pageNumber => {
      try {
        const response = await fetchWithTimeout(
          "https://www.metalunderground.com/bands/country/Russia/page/" + pageNumber + "/",
          timeoutMs
        );
        if (!response.ok) throw new Error("HTTP " + response.status);
        return parseMetalUndergroundRussianBands(await response.text());
      } catch (error) {
        diagnostics.failed.push("MetalUnderground:p" + pageNumber + ":" + describeFetchError(error));
        return [];
      }
    }));
    const bands = pages.flat();
    artists = mergeArtists(artists, bands);
    if (bands.length) diagnostics.succeeded.push("MetalUnderground:" + bands.length);
  } catch (error) {
    diagnostics.failed.push("MetalUnderground:" + describeFetchError(error));
  }

  try {
    diagnostics.attempted.push("TheMetalNet");
    const response = await fetchWithTimeout("https://themetalnet.com/country/ru", timeoutMs);
    if (!response.ok) throw new Error("HTTP " + response.status);
    const bands = parseTheMetalNetRussianBands(await response.text());
    artists = mergeArtists(artists, bands);
    if (bands.length) diagnostics.succeeded.push("TheMetalNet:" + bands.length);
    else diagnostics.failed.push("TheMetalNet:NoBandRecordsParsed");
  } catch (error) {
    diagnostics.failed.push("TheMetalNet:" + describeFetchError(error));
  }

  const imudbGenres = [
    ["melodic-death-metal", "Melodic Death Metal"],
    ["death-metal", "Death Metal"],
    ["black-metal", "Black Metal"],
    ["doom-metal", "Doom Metal"],
    ["heavy-metal", "Heavy Metal"],
    ["metalcore", "Metalcore"],
    ["atmospheric-black-metal", "Atmospheric Black Metal"],
    ["gothic-metal", "Gothic Metal"],
    ["folk-metal", "Folk Metal"],
    ["thrash-metal", "Thrash Metal"]
  ];
  if (!options.skipImudb) {
    try {
      diagnostics.attempted.push("IMUDB");
      const selectedImudbGenres = selectImudbGenreBatch(imudbGenres, Math.floor(Date.now() / 86400000), 1);
      const pages = await mapInBatches(selectedImudbGenres, 1, async ([slug, genreName]) => {
        try {
          const url = "https://imudb.co/genre/" + slug + "/russia/";
          const response = await fetchWithTimeout(url, timeoutMs);
          if (!response.ok) throw new Error("HTTP " + response.status);
          return parseImudbRussianGenreBands(await response.text(), genreName, url);
        } catch (error) {
          diagnostics.failed.push("IMUDB:" + slug + ":" + describeFetchError(error));
          return [];
        }
      });
      const bands = pages.flat();
      artists = mergeArtists(artists, bands);
      if (bands.length) diagnostics.succeeded.push("IMUDB:" + bands.length);
    } catch (error) {
      diagnostics.failed.push("IMUDB:" + describeFetchError(error));
    }
  
  }

  try {
    diagnostics.attempted.push("MoreHate");
    const url = "https://www.morehate.com/bands?id=345";
    const response = await fetchWithTimeout(url, Math.max(timeoutMs, 12000));
    if (!response.ok) throw new Error("HTTP " + response.status);
    const bands = parseMoreHateBands(await response.text());
    if (!bands.length) throw new Error("No band records parsed");
    artists = mergeArtists(artists, bands);
    diagnostics.succeeded.push("MoreHate:" + bands.length);
  } catch (error) {
    diagnostics.failed.push("MoreHate:" + describeFetchError(error));
  }

  try {
    diagnostics.attempted.push("DARKSIDE");
    let darksideEntries = [];
    try {
      const url = "https://www.darkside.ru/bands/";
      const response = await fetchWithTimeout(url, Math.max(timeoutMs, 30000), DARKSIDE_REQUEST_HEADERS);
      if (!response.ok) throw new Error("HTTP " + response.status);
      const bytes = await response.arrayBuffer();
      let html;
      try { html = new TextDecoder("windows-1251").decode(bytes); }
      catch { html = new TextDecoder().decode(bytes); }
      darksideEntries = parseDarksideBandEntries(html);
      if (!darksideEntries.length) throw new Error("No band records parsed");
      diagnostics.succeeded.push("DARKSIDE:full:" + darksideEntries.length +
        ":russian=" + darksideEntries.filter(item => item.country === "Россия").length);
    } catch (primaryError) {
      diagnostics.failed.push("DARKSIDE:full:" + describeFetchError(primaryError));
      const letters = selectDarksideLetterBatch(Math.floor(Date.now() / 86400000), 2);
      const pages = await mapInBatches(letters, 2, async letter => {
        try {
          const url = "https://www.darkside.ru/links/bands/" + letter + "/";
          const response = await fetchWithTimeout(url, Math.max(timeoutMs, 30000), DARKSIDE_REQUEST_HEADERS);
          if (!response.ok) throw new Error("HTTP " + response.status);
          const bytes = await response.arrayBuffer();
          let html;
          try { html = new TextDecoder("windows-1251").decode(bytes); }
          catch { html = new TextDecoder().decode(bytes); }
          return parseDarksideBandEntries(html);
        } catch (error) {
          diagnostics.failed.push("DARKSIDE:" + letter + ":" + describeFetchError(error));
          return [];
        }
      });
      darksideEntries = mergeArtists(...pages);
      if (darksideEntries.length) diagnostics.succeeded.push("DARKSIDE:fallback:" +
        darksideEntries.length + ":letters=" + letters.join(""));
      else diagnostics.failed.push("DARKSIDE:NoBandRecordsParsed");
    }
    artists = mergeArtists(artists, darksideEntries.map(item => ({
      name: item.name, country: item.country, genres: [],
      sources: ["DARKSIDE"], urls: [item.url, "https://www.darkside.ru/bands/"],
      artistType: "group"
    })));
  } catch (error) {
    diagnostics.failed.push("DARKSIDE:" + describeFetchError(error));
  }

  const previousArtistKeys = new Set((previous.artists || []).map(item =>
    normalize(item?.name).toLocaleLowerCase("ru").replace(/ё/g, "е")
  ).filter(Boolean));
  const previousGenreKeys = new Set((previous.genres || []).map(item =>
    String(item?.id || item?.name || "").toLocaleLowerCase("ru")
  ).filter(Boolean));
  const mergedArtists = mergeArtists(previous.artists || [], artists);
  const snapshotArtists = selectMusicCatalogSnapshotArtists(mergedArtists, artists, 6000);
  const mergedGenres = [...new Map([...(previous.genres || []), ...genres]
    .map(item => [String(item.id || item.name), item])).values()];
  const newlyFoundArtistNames = artists
    .filter(item => !previousArtistKeys.has(musicCatalogArtistKey(item)))
    .map(item => item.name);
  const newlyFoundArtistKeys = new Set(newlyFoundArtistNames.map(name => musicCatalogArtistKey({ name })));
  const retainedNewArtistCount = snapshotArtists.filter(item => newlyFoundArtistKeys.has(musicCatalogArtistKey(item))).length;
  const newlyFoundGenreNames = genres.filter(item =>
    !previousGenreKeys.has(String(item.id || item.name).toLocaleLowerCase("ru"))
  ).map(item => item.name);
  const snapshot = {
    version: 1,
    updatedAt: new Date().toISOString(),
    artists: snapshotArtists,
    genres: mergedGenres.slice(0, 500),
    diagnostics
  };
  if (db) await putJson(db, CATALOG_KEY, snapshot);
  const genreCounts = new Map();
  const sourceCounts = new Map();
  const cityCounts = new Map();
  for (const artist of snapshot.artists) {
    for (const genre of artist.genres || []) genreCounts.set(genre, (genreCounts.get(genre) || 0) + 1);
    for (const source of artist.sources || []) sourceCounts.set(source, (sourceCounts.get(source) || 0) + 1);
    if (artist.city) cityCounts.set(artist.city, (cityCounts.get(artist.city) || 0) + 1);
  }
  return {
    updatedAt: snapshot.updatedAt,
    artistCount: snapshot.artists.length,
    catalogCap: 6000,
    droppedArtistCount: Math.max(0, mergedArtists.length - snapshot.artists.length),
    retainedNewArtists: retainedNewArtistCount,
    genreCount: snapshot.genres.length,
    attributedArtistCount: snapshot.artists.filter(item => (item.genres || []).length).length,
    russianArtistCount: snapshot.artists.filter(item => item.country === "Россия").length,
    rostovArtistCount: snapshot.artists.filter(item => normalizeMusicCatalogCity(item.city) === normalizeMusicCatalogCity("Ростов")).length,
    historicalRostovArtistCount: snapshot.artists.filter(item => item.status === "historical" && normalizeMusicCatalogCity(item.city) === normalizeMusicCatalogCity("Ростов")).length,
    currentRostovArtistCount: snapshot.artists.filter(item => item.status !== "historical" && normalizeMusicCatalogCity(item.city) === normalizeMusicCatalogCity("Ростов")).length,
    newlyFoundArtists: newlyFoundArtistNames.length,
    newlyFoundArtistSamples: [...new Set(newlyFoundArtistNames)].slice(0, 30),
    newlyFoundGenres: newlyFoundGenreNames.length,
    sourceHealth: diagnostics.attempted.map(source => ({
      source,
      refreshed: diagnostics.succeeded.some(item => item === source || item.startsWith(source + ":")),
      detail: diagnostics.succeeded.filter(item => item === source || item.startsWith(source + ":")),
      errors: diagnostics.failed.filter(item => item.startsWith(source + ":"))
    })),
    topGenres: [...genreCounts.entries()].sort((a, b) => b[1] - a[1]).slice(0, 20).map(([name, count]) => ({ name, count })),
    sourceCounts: [...sourceCounts.entries()].sort((a, b) => b[1] - a[1]).map(([source, count]) => ({ source, count })),
    topCities: [...cityCounts.entries()].sort((a, b) => b[1] - a[1]).slice(0, 20).map(([city, count]) => ({ city, count })),
    diagnostics
  };
}

export function normalizeMusicCatalogCity(value) {
  return String(value || "").trim().toLocaleLowerCase("ru")
    .replace(/ё/g, "е")
    .replace(/ростов(?:-на-дону)?|rostov-on-don/g, "ростов")
    .replace(/\s+/g, " ");
}

export async function getMusicCatalogStats(db) {
  const snapshot = await getJson(db, CATALOG_KEY, {
    artists: [], genres: [], diagnostics: { attempted: [], succeeded: [], failed: [] }
  }).catch(() => ({ artists: [], genres: [], diagnostics: { attempted: [], succeeded: [], failed: [] } }));
  const artists = mergeArtists(getSeedMusicCatalog(), snapshot.artists || []);
  const genreCounts = new Map();
  const sourceCounts = new Map();
  for (const artist of artists) {
    for (const genre of artist.genres || []) genreCounts.set(genre, (genreCounts.get(genre) || 0) + 1);
    for (const source of artist.sources || []) sourceCounts.set(source, (sourceCounts.get(source) || 0) + 1);
  }
  const diagnostics = snapshot.diagnostics || { attempted: [], succeeded: [], failed: [] };
  return {
    updatedAt: snapshot.updatedAt || null,
    artistCount: artists.length,
    genreCount: (snapshot.genres || []).length,
    attributedArtistCount: artists.filter(item => (item.genres || []).length).length,
    russianArtistCount: artists.filter(item => item.country === "Россия").length,
    rostovArtistCount: artists.filter(item => normalizeMusicCatalogCity(item.city) === normalizeMusicCatalogCity("Ростов")).length,
    topGenres: [...genreCounts.entries()].sort((a, b) => b[1] - a[1]).slice(0, 10).map(([name, count]) => ({ name, count })),
    sourceCounts: [...sourceCounts.entries()].sort((a, b) => b[1] - a[1]).slice(0, 8).map(([source, count]) => ({ source, count })),
    sourceHealth: (diagnostics.attempted || []).map(source => ({
      source,
      refreshed: (diagnostics.succeeded || []).some(item => item === source || item.startsWith(source + ":")),
      detail: (diagnostics.succeeded || []).filter(item => item === source || item.startsWith(source + ":")),
      errors: (diagnostics.failed || []).filter(item => item.startsWith(source + ":"))
    }))
  };
}

export async function getMusicCatalogArtists(db, options = {}) {
  const snapshot = await getJson(db, CATALOG_KEY, null).catch(() => null);
  const all = mergeArtists(getSeedMusicCatalog(), snapshot?.artists || []);
  const wanted = new Set((options.genres || []).map(value => String(value).toLocaleLowerCase("ru")));
  const country = String(options.country || "").trim().toLocaleLowerCase("ru");
  const countryFiltered = country
    ? all.filter(artist => String(artist.country || "").toLocaleLowerCase("ru") === country)
    : all;
  const requestedCity = normalizeMusicCatalogCity(options.city);
  const cityFiltered = requestedCity
    ? countryFiltered.filter(artist => normalizeMusicCatalogCity(artist.city).includes(requestedCity))
    : countryFiltered;
  const filtered = wanted.size
    ? cityFiltered.filter(artist => artist.genres.some(genre => {
        const candidate = genre.toLocaleLowerCase("ru").replace(/ё/g, "е");
        return [...wanted].some(term => {
          const wantedTerm = term.replace(/ё/g, "е");
          return candidate === wantedTerm ||
            (wantedTerm.length >= 5 && candidate.includes(wantedTerm)) ||
            (candidate.length >= 5 && wantedTerm.includes(candidate));
        });
      }))
    : cityFiltered;
  return filtered.slice(0, Math.max(1, Math.min(6000, Number(options.limit) || 120)));
}

export async function getMusicCatalogArtist(db, artistName) {
  const wanted = normalize(artistName).toLocaleLowerCase("ru").replace(/ё/g, "е");
  if (!wanted) return null;
  const artists = await getMusicCatalogArtists(db, { limit: 6000 });
  return artists.find(item => item.name.toLocaleLowerCase("ru").replace(/ё/g, "е") === wanted) || null;
}
