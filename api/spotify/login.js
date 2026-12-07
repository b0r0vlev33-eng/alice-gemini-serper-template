import { spotifyLogin } from "../_spotify.js";

export default function handler(req, res) {
  if (req.method !== "GET") {
    res.setHeader("Allow", "GET");
    return res.status(405).send("Method not allowed");
  }
  try {
    return spotifyLogin(req, res);
  } catch (error) {
    return res.status(500).send("Spotify login is not configured. Check Spotify environment variables in Vercel.");
  }
}
