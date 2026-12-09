import { getJson } from "./d1-store.js";

const MAX_EMAIL_BYTES = 320_000;

function decodeBase64(value) {
  try {
    const binary = atob(String(value || "").replace(/\s/g, ""));
    const bytes = Uint8Array.from(binary, char => char.charCodeAt(0));
    return new TextDecoder("utf-8").decode(bytes);
  } catch { return ""; }
}
function decodeQuotedPrintable(value) {
  const normalized = String(value || "").replace(/=\r?\n/g, "");
  const bytes = [];
  for (let index = 0; index < normalized.length; index++) {
    if (normalized[index] === "=" && /^[0-9a-f]{2}$/i.test(normalized.slice(index + 1, index + 3))) {
      bytes.push(parseInt(normalized.slice(index + 1, index + 3), 16));
      index += 2;
    } else {
      const code = normalized.charCodeAt(index);
      if (code <= 255) bytes.push(code);
      else bytes.push(...new TextEncoder().encode(normalized[index]));
    }
  }
  return new TextDecoder("utf-8").decode(new Uint8Array(bytes));
}
function decodeMimeHeader(value) {
  return String(value || "").replace(/=\?([^?]+)\?([bq])\?([^?]*)\?=/gi, (_all, charset, mode, encoded) => {
    const decoded = mode.toLowerCase() === "b"
      ? decodeBase64(encoded)
      : decodeQuotedPrintable(encoded.replace(/_/g, " "));
    return decoded || encoded;
  });
}
function parseHeaderBlock(value) {
  const headers = {};
  const unfolded = String(value || "").replace(/\r?\n[ \t]+/g, " ");
  for (const line of unfolded.split(/\r?\n/)) {
    const separator = line.indexOf(":");
    if (separator <= 0) continue;
    headers[line.slice(0, separator).trim().toLowerCase()] = line.slice(separator + 1).trim();
  }
  return headers;
}
function splitHeadersAndBody(raw) {
  const match = /\r?\n\r?\n/.exec(raw);
  if (!match) return { headers: {}, body: "" };
  return { headers: parseHeaderBlock(raw.slice(0, match.index)), body: raw.slice(match.index + match[0].length) };
}
function decodeMimePart(headers, body) {
  const transfer = String(headers["content-transfer-encoding"] || "").toLowerCase();
  if (transfer.includes("base64")) return decodeBase64(body);
  if (transfer.includes("quoted-printable")) return decodeQuotedPrintable(body);
  return body;
}
function htmlToText(value) {
  return String(value || "")
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, " ")
    .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, " ")
    .replace(/<br\s*\/?>|<\/p>|<\/div>|<\/li>/gi, "\n")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/gi, " ").replace(/&amp;/gi, "&").replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'").replace(/&lt;/gi, "<").replace(/&gt;/gi, ">")
    .replace(/\s+/g, " ").trim();
}
function extractMimeText(headers, body) {
  const contentType = String(headers["content-type"] || "text/plain");
  const boundary = contentType.match(/boundary="?([^";]+)"?/i)?.[1];
  if (boundary) {
    const decoded = [];
    for (const part of body.split("--" + boundary)) {
      const trimmed = part.replace(/^\r?\n/, "").replace(/\r?\n--?\s*$/, "");
      if (!trimmed.trim() || trimmed.trim() === "--") continue;
      const parsed = splitHeadersAndBody(trimmed);
      const type = String(parsed.headers["content-type"] || "").toLowerCase();
      if (!type.includes("text/plain") && !type.includes("text/html")) continue;
      decoded.push({ html: type.includes("text/html"), text: decodeMimePart(parsed.headers, parsed.body) });
    }
    const plain = decoded.find(item => !item.html);
    const html = decoded.find(item => item.html);
    return plain?.text || (html ? htmlToText(html.text) : "");
  }
  const decoded = decodeMimePart(headers, body);
  return contentType.toLowerCase().includes("text/html") ? htmlToText(decoded) : decoded;
}
async function readRawEmail(message) {
  if (typeof message?.raw === "string") return message.raw.slice(0, MAX_EMAIL_BYTES);
  if (message?.raw && typeof message.raw.getReader === "function") {
    const reader = message.raw.getReader();
    const chunks = [];
    let total = 0;
    try {
      while (total < MAX_EMAIL_BYTES) {
        const { value, done } = await reader.read();
        if (done) break;
        const chunk = value instanceof Uint8Array ? value : new Uint8Array(value);
        const remaining = MAX_EMAIL_BYTES - total;
        chunks.push(chunk.slice(0, remaining));
        total += Math.min(chunk.byteLength, remaining);
        if (chunk.byteLength > remaining) break;
      }
    } finally { try { reader.releaseLock(); } catch {} }
    const combined = new Uint8Array(total);
    let offset = 0;
    for (const chunk of chunks) { combined.set(chunk, offset); offset += chunk.length; }
    return new TextDecoder("utf-8").decode(combined);
  }
  return String(message?.text || "");
}
function senderAddress(value) {
  const match = String(value || "").match(/<?([^<>\s]+@[^<>\s]+)>?/);
  return (match?.[1] || "").toLowerCase();
}
export function isOzonSender(value) {
  const domain = senderAddress(value).split("@")[1] || "";
  return domain === "ozon.ru" || domain.endsWith(".ozon.ru") || domain === "ozon.com" || domain.endsWith(".ozon.com");
}
export function isOzonPickupReady(subject, body) {
  const text = (String(subject || "") + " " + String(body || "")).toLocaleLowerCase("ru").replace(/ё/g, "е");
  return /ожидает получения|готов(?:о|а)? к получению|готов к выдаче|готова к выдаче|заказ поступил в пункт выдачи|поступил в пункт выдачи|прибыл в пункт выдачи|ожидает в пункте выдачи|можно забрать заказ|заберите заказ из пункта выдачи|ready for pickup/i.test(text);
}
async function sha256(value) {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(String(value)));
  return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, "0")).join("");
}
export async function parseOzonEmail(message) {
  const raw = await readRawEmail(message);
  const split = splitHeadersAndBody(raw);
  const headers = split.headers;
  const from = String(message?.from || headers.from || "");
  const subject = decodeMimeHeader(headers.subject || message?.subject || "");
  const body = extractMimeText(headers, split.body);
  const messageId = String(headers["message-id"] || message?.headers?.get?.("Message-ID") || "").trim();
  const id = messageId || await sha256(raw || from + subject + body);
  return {
    id, from, subject, body: String(body || "").slice(0, MAX_EMAIL_BYTES),
    orderRef: (subject + " " + body).match(/(?:заказ|order)\s*(?:№|#|номер)?\s*([0-9]{5,})/i)?.[1] || ""
  };
}
async function sendTelegram(botToken, chatId, text) {
  const response = await fetch("https://api.telegram.org/bot" + botToken + "/sendMessage", {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ chat_id: chatId, parse_mode: "HTML", disable_web_page_preview: true, text })
  });
  const result = await response.json().catch(() => ({}));
  return response.ok && result?.ok === true;
}
function escapeHtml(value) {
  return String(value ?? "").replace(/[&<>"]/g, char => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[char]);
}
export async function sendPendingOzonNotifications(env, chatIdOverride = "") {
  if (!env?.DB || !env?.TELEGRAM_BOT_TOKEN) return 0;
  let chatId = chatIdOverride || env.OZON_TELEGRAM_CHAT_ID || env.TELEGRAM_CHAT_ID || "";
  if (!chatId) {
    try { chatId = await getJson(env.DB, "ozon:telegram-chat-id", ""); } catch {}
  }
  if (!chatId) return 0;
  const rows = await env.DB.prepare(
    "SELECT message_id, order_ref FROM ozon_email_events WHERE notified_at IS NULL ORDER BY received_at ASC LIMIT 5"
  ).all();
  let sent = 0;
  for (const row of rows?.results || []) {
    const order = row.order_ref ? " Заказ №" + escapeHtml(row.order_ref) + "." : "";
    const message = "<b>Ozon: заказ готов к получению.</b>" + order +
      "\nПроверь пункт выдачи и срок хранения в приложении Ozon.";
    let delivered = false;
    try { delivered = await sendTelegram(env.TELEGRAM_BOT_TOKEN, chatId, message); }
    catch (error) { console.warn("Ozon Telegram notification failed:", error?.name || "Error"); }
    if (!delivered) break;
    await env.DB.prepare(
      "UPDATE ozon_email_events SET notified_at = ?1 WHERE message_id = ?2 AND notified_at IS NULL"
    ).bind(new Date().toISOString(), row.message_id).run();
    sent++;
  }
  return sent;
}
export async function handleOzonEmail(message, env = {}) {
  const parsed = await parseOzonEmail(message);
  if (!isOzonSender(parsed.from)) return { ignored: true, reason: "sender" };
  if (!isOzonPickupReady(parsed.subject, parsed.body)) return { ignored: true, reason: "status" };
  if (!env.DB) throw new Error("D1 database binding is required for Ozon email events");
  await env.DB.prepare(
    "INSERT OR IGNORE INTO ozon_email_events (message_id, event_type, order_ref) VALUES (?1, 'pickup_ready', ?2)"
  ).bind(parsed.id, parsed.orderRef || null).run();
  const notified = await sendPendingOzonNotifications(env);
  return { accepted: true, notified };
}
