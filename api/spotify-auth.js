import { randomBytes } from "node:crypto";
import { get, put } from "@vercel/blob";

const REDIRECT_URI = process.env.SPOTIFY_REDIRECT_URI;
const CLIENT_ID = process.env.SPOTIFY_CLIENT_ID;
const SCOPES = ["user-read-private", "user-top-read", "user-read-recently-played", "user-library-read"];

export default async function handler(req, res) {
  if (req.method !== "GET") return res.status(405).send("Method not allowed");
  if (!CLIENT_ID || !REDIRECT_URI || !process.env.BLOB_READ_WRITE_TOKEN) {
    return res.status(503).send("Spotify connection is not configured yet.");
  }
  const chatId = String(req.query?.chat_id || "");
  if (!/^\d{1,24}$/.test(chatId)) return res.status(400).send("Invalid Telegram chat.");
  const state = randomBytes(24).toString("hex");
  await put("spotify-oauth/state-" + state + ".json", JSON.stringify({
    chatId, createdAt: Date.now()
  }), {
    access: "private", addRandomSuffix: false, allowOverwrite: true,
    contentType: "application/json"
  });
  const url = new URL("https://accounts.spotify.com/authorize");
  url.search = new URLSearchParams({
    client_id: CLIENT_ID,
    response_type: "code",
    redirect_uri: REDIRECT_URI,
    scope: SCOPES.join(" "),
    state,
    show_dialog: "true"
  }).toString();
  res.setHeader("Cache-Control", "no-store");
  return res.redirect(302, url.toString());
}
