Approved production cutover retry 2 (user confirmed SPOTIFY_REFRESH_TOKEN was corrected). Run the guarded Cloudflare cutover workflow: deploy without cron, validate all production integrations, run read-only API and Alice checks, then switch the existing Telegram webhook to the production Worker.

Retry production cutover after correcting the Spotify secret-name mismatch: use repository Actions secret SPOTIFY_REFRESH_TOKEN. Deploy without cron, validate production integrations, run read-only checks, then switch the existing Telegram webhook only after all checks pass.

Retry after fixing Cloudflare gradual-version secret mutation: deploy Worker and all secrets atomically via wrangler --secrets-file; no cron; validate integrations and Alice; only then switch existing Telegram webhook.

Retry production cutover with safe Spotify rejection diagnostics identifying token-refresh versus profile failure. Keep webhook unchanged until all checks pass.

Retry production provider smoke test with retries for transient authorization propagation after Worker deployment; keep Telegram webhook unchanged unless all provider checks and Alice smoke test pass.
Retry production cutover with explicit step-output propagation for the generated route secret; preserve existing Telegram webhook until all smoke tests pass.
Verify production integrations after the Spotify refresh token was updated; only switch Telegram after all checks pass.
Deploy safe Spotify OAuth callback diagnostics; do not switch Telegram unless provider checks and Alice smoke test pass.
Deploy callback page with correct GitHub Actions refresh-token storage instructions; retain production smoke-test gates.
Run production Spotify token verification now that the user has saved the refreshed SPOTIFY_REFRESH_TOKEN in GitHub Actions repository secrets. Keep all existing cutover safety gates; do not switch Telegram unless every provider check and Alice smoke test passes.
