export default async function handler(req, res) {
  if (req.method !== "POST") {
    res.setHeader("Allow", "POST");
    return res.status(405).json({ ok: false, error: "Method not allowed" });
  }

  const cronSecret = process.env.CRON_SECRET;
  if (!cronSecret || req.headers.authorization !== `Bearer ${cronSecret}`) {
    return res.status(401).json({ ok: false, error: "Unauthorized" });
  }

  const botToken = process.env.TELEGRAM_BOT_TOKEN;
  const webhookSecret = process.env.TELEGRAM_WEBHOOK_SECRET;
  if (!botToken || !webhookSecret) {
    return res.status(503).json({
      ok: false,
      error: "TELEGRAM_BOT_TOKEN or TELEGRAM_WEBHOOK_SECRET is not configured"
    });
  }
  if (!/^[A-Za-z0-9_-]{1,256}$/.test(webhookSecret)) {
    return res.status(503).json({
      ok: false,
      error: "TELEGRAM_WEBHOOK_SECRET must contain only letters, numbers, underscores or hyphens"
    });
  }

  const host = process.env.VERCEL_PROJECT_PRODUCTION_URL || "alice-gemini-serper-template-3lmi.vercel.app";
  const webhookUrl = `https://${host}/api/telegram-webhook`;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 5000);
  try {
    const response = await fetch(`https://api.telegram.org/bot${botToken}/setWebhook`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        url: webhookUrl,
        secret_token: webhookSecret,
        allowed_updates: ["message"],
        drop_pending_updates: false
      }),
      signal: controller.signal
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok || data?.ok !== true) {
      console.error("Telegram webhook registration failed:", data?.description || response.status);
      return res.status(502).json({ ok: false, error: "Telegram webhook registration failed" });
    }
    return res.status(200).json({ ok: true, webhook: "registered" });
  } catch (error) {
    console.error("Telegram webhook registration failed:", error?.name || "unknown");
    return res.status(502).json({ ok: false, error: "Telegram webhook registration failed" });
  } finally {
    clearTimeout(timer);
  }
}
