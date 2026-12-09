# Cloudflare Worker secrets and one-time data import

The migration branch is isolated from Vercel Production. Do not switch Telegram or Alice endpoints until the final cutover is approved.

## Worker secrets to configure

In Cloudflare Dashboard, open **Workers & Pages → personal-assistant → Settings → Variables and Secrets** and add the following as encrypted secrets.

Required:
- `CRON_SECRET`
- `TELEGRAM_BOT_TOKEN`
- `TELEGRAM_CHAT_ID`
- `GEMINI_API_KEY`
- `SPOTIFY_CLIENT_ID`
- `SPOTIFY_CLIENT_SECRET`
- `SPOTIFY_REFRESH_TOKEN`
- `SPOTIFY_REDIRECT_URI`

Optional:
- `SERPER_API_KEY` — enables web search for Alice
- `LASTFM_API_KEY` — adds Last.fm genre metadata
- `TMDB_API_KEY` — enables the large dynamic catalogue of unseen films and series

Do not put secret values in source files, GitHub commits, or chat messages.

## Spotify redirect URI

The Cloudflare production Worker name is `personal-assistant`. Its callback URL is:

`https://personal-assistant.b0r0vlev33.workers.dev/api/spotify/callback`

Add this exact URL to the Spotify Developer Dashboard Redirect URIs. Keep the existing Vercel redirect URI as well until the cutover is complete. Set `SPOTIFY_REDIRECT_URI` in Cloudflare to the same exact callback URL.

## Existing Vercel Blob state

The one-time import workflow copies only:
- `music-trends/`
- `music-recommendations/`
- `recommendations/`

It reads the private Blob objects, preserves their original keys and JSON values in D1, and does not delete or modify the Vercel source objects.

To run it, add `BLOB_READ_WRITE_TOKEN` as a GitHub Actions secret, then open **Actions → Import Vercel Blob state into Cloudflare D1 → Run workflow**.

## Cutover safety

- The Telegram setup endpoint is authenticated and is never called automatically.
- The test Worker does not receive Telegram webhooks.
- Vercel Production remains unchanged.
- Do not register the Telegram webhook on Cloudflare until the production Worker has passed real integration checks and the user explicitly approves cutover.
