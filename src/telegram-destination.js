import { getJson } from "./d1-store.js";

export async function resolveTelegramChatId(env = {}) {
  const configured = String(env.TELEGRAM_CHAT_ID || "").trim();
  if (/^-?\d+$/.test(configured)) return configured;
  if (!env.DB) return "";
  try {
    const saved = await getJson(env.DB, "ozon:telegram-chat-id", null);
    const value = String(saved || "").trim();
    return /^-?\d+$/.test(value) ? value : "";
  } catch {
    return "";
  }
}
