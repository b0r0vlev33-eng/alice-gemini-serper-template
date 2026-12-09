import { createHash } from "node:crypto";

export default async function handler(req, res) {
  res.setHeader("Cache-Control", "no-store, max-age=0");
  if (req.method !== "GET") {
    res.setHeader("Allow", "GET");
    return res.status(405).json({ ok: false, error: "Method not allowed" });
  }
  const supplied = typeof req.query?.key === "string" ? req.query.key : "";
  const expected = process.env.TELEGRAM_RESTORE_NONCE || "";
  if (!expected || supplied.length !== expected.length || supplied !== expected) {
    return res.status(404).json({ ok: false, error: "Not found" });
  }
  const cronSecret = process.env.CRON_SECRET;
  const botToken = process.env.TELEGRAM_BOT_TOKEN;
  if (!cronSecret || !botToken) {
    return res.status(503).json({ ok: false, error: "Production Telegram credentials are not configured" });
  }
  const host = process.env.VERCEL_PROJECT_PRODUCTION_URL || "alice-gemini-serper-template-3lmi.vercel.app";
  const webhookUrl = `https://${host}/api/telegram-webhook`;
  const webhookSecret = createHash("sha256").update(cronSecret).digest("hex");
  try {
    const response = await fetch(`https://api.telegram.org/bot${botToken}/setWebhook`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        url: webhookUrl,
        secret_token: webhookSecret,
        allowed_updates: ["message"],
        drop_pending_updates: false
      })
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok || data?.ok !== true) {
      console.error("One-time Telegram webhook restore failed:", data?.description || response.status);
      return res.status(502).json({ ok: false, error: "Telegram webhook registration failed" });
    }
    return res.status(200).json({ ok: true, webhook: "registered", destination: webhookUrl });
  } catch (error) {
    console.error("One-time Telegram webhook restore failed:", error?.name || "unknown");
    return res.status(502).json({ ok: false, error: "Telegram webhook registration failed" });
  }
}
