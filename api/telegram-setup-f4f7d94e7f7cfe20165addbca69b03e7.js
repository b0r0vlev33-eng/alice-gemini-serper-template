import { createHash } from "node:crypto";

export default async function handler(req, res) {
  if (req.method !== "GET") {
    res.setHeader("Allow", "GET");
    return res.status(405).json({ ok: false });
  }

  const cronSecret = process.env.CRON_SECRET;
  const botToken = process.env.TELEGRAM_BOT_TOKEN;
  if (!cronSecret || !botToken) {
    return res.status(503).json({ ok: false, error: "Required environment is missing" });
  }

  const webhookSecret = createHash("sha256").update(cronSecret).digest("hex");
  const host = process.env.VERCEL_PROJECT_PRODUCTION_URL || "alice-gemini-serper-template-3lmi.vercel.app";
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 5000);

  try {
    const response = await fetch(`https://api.telegram.org/bot${botToken}/setWebhook`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        url: `https://${host}/api/telegram-webhook`,
        secret_token: webhookSecret,
        allowed_updates: ["message"],
        drop_pending_updates: false
      }),
      signal: controller.signal
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok || data?.ok !== true) {
      console.error("One-time Telegram webhook setup failed:", data?.description || response.status);
      return res.status(502).json({ ok: false, error: "Telegram registration failed" });
    }
    return res.status(200).json({ ok: true, webhook: "registered" });
  } catch (error) {
    console.error("One-time Telegram webhook setup failed:", error?.name || "unknown");
    return res.status(502).json({ ok: false, error: "Telegram registration failed" });
  } finally {
    clearTimeout(timer);
  }
}
