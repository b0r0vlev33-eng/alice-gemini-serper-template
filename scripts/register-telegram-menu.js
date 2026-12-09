import { registerTelegramMenu } from "../src/telegram-menu.js";

const token = process.env.TELEGRAM_BOT_TOKEN;
if (!token) {
  console.log("TELEGRAM_BOT_TOKEN is not configured; Telegram menu registration skipped.");
  process.exit(0);
}

try {
  const result = await registerTelegramMenu(token);
  console.log(JSON.stringify({ ok: true, ...result }));
} catch (error) {
  console.error(error?.message || "Telegram menu registration failed");
  process.exit(1);
}
