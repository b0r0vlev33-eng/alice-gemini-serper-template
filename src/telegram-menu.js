import { TELEGRAM_BOT_COMMANDS } from "./telegram-setup.js";

export function normalizeTelegramToken(value) {
  let token = String(value || "").trim();
  const urlMatch = token.match(/^https?:\/\/api\.telegram\.org\/bot([^/]+)(?:\/.*)?$/i);
  if (urlMatch) token = urlMatch[1];
  if (token.startsWith("bot")) token = token.slice(3);
  if (!/^\d+:[A-Za-z0-9_-]+$/.test(token)) {
    throw new Error("TELEGRAM_BOT_TOKEN has an invalid format");
  }
  return token;
}

async function telegramCall(token, method, payload, fetchImpl) {
  const response = await fetchImpl("https://api.telegram.org/bot" + token + "/" + method, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
    signal: AbortSignal.timeout(10000)
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok || data?.ok !== true) {
    throw new Error("Telegram " + method + " failed (HTTP " + response.status + ")");
  }
  return data.result;
}

export async function registerTelegramMenu(botToken, fetchImpl = fetch) {
  const token = normalizeTelegramToken(botToken);
  await telegramCall(token, "setMyCommands", { commands: TELEGRAM_BOT_COMMANDS }, fetchImpl);
  await telegramCall(token, "setChatMenuButton", { menu_button: { type: "commands" } }, fetchImpl);
  return { commandCount: TELEGRAM_BOT_COMMANDS.length, menuButton: "commands" };
}
