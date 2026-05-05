import {onRequest} from "firebase-functions/v2/https";
import {defineSecret} from "firebase-functions/params";
import * as jwt from "jsonwebtoken";
import * as crypto from "crypto";

const APPLE_PRIVATE_KEY = defineSecret("APPLE_PRIVATE_KEY");
const APPLE_KEY_ID = defineSecret("APPLE_KEY_ID");
const APPLE_TEAM_ID = defineSecret("APPLE_TEAM_ID");
const GENIUS_ACCESS_TOKEN = defineSecret("GENIUS_ACCESS_TOKEN");

export const getMusicToken = onRequest(
  {secrets: [APPLE_PRIVATE_KEY, APPLE_KEY_ID, APPLE_TEAM_ID]},
  (req, res) => {
    res.set("Access-Control-Allow-Origin", "*");

    const rawKey = APPLE_PRIVATE_KEY.value()
      .replace(/\\n/g, "\n")
      .replace(/\r/g, "");

    const privateKey = crypto.createPrivateKey({
      key: rawKey,
      format: "pem",
      type: "pkcs8",
    });

    const token = jwt.sign({}, privateKey, {
      algorithm: "ES256",
      expiresIn: "180d",
      issuer: APPLE_TEAM_ID.value(),
      header: {alg: "ES256", kid: APPLE_KEY_ID.value()},
    });

    res.json({token});
  }
);


export const getCredits = onRequest(
  {secrets: [GENIUS_ACCESS_TOKEN]},
  async (req, res) => {
    res.set("Access-Control-Allow-Origin", "*");

    if (req.method === "OPTIONS") {
      res.set("Access-Control-Allow-Methods", "GET");
      res.set("Access-Control-Allow-Headers", "Content-Type");
      res.status(204).send("");
      return;
    }

    const {title, artist} = req.query as {title?: string; artist?: string};
    if (!title) {
      res.status(400).json({error: "Missing required query param: title"});
      return;
    }

    const token = GENIUS_ACCESS_TOKEN.value();
    const headers = {Authorization: `Bearer ${token}`};
    const query = artist ? `${title} ${artist}` : title;

    // Step 1: search for the song to get its ID
    const searchRes = await fetch(
      `https://api.genius.com/search?q=${encodeURIComponent(query)}`,
      {headers}
    );

    if (!searchRes.ok) {
      res.status(502).json({
        error: "Genius search failed",
        status: searchRes.status,
      });
      return;
    }

    type SearchResult = {
      id: number;
      title: string;
      // eslint-disable-next-line camelcase
      primary_artist: {name: string};
    };
    const searchData = await searchRes.json() as {
      response: {hits: Array<{result: SearchResult}>}
    };

    const hits = searchData.response.hits;
    if (hits.length === 0) {
      res.status(404).json({error: "No results found"});
      return;
    }

    const {id} = hits[0].result;

    // Step 2: fetch full song details for credits
    const songRes = await fetch(
      `https://api.genius.com/songs/${id}`,
      {headers}
    );

    if (!songRes.ok) {
      res.status(502).json({
        error: "Failed to fetch song details",
        status: songRes.status,
      });
      return;
    }

    type SongData = {response: {song: Record<string, unknown>}};
    const songData = await songRes.json() as SongData;
    const s = songData.response.song;

    res.json({
      id: s["id"],
      title: s["title"],
      title_with_featured: s["title_with_featured"],
      full_title: s["full_title"],
      artist_names: s["artist_names"],
      primary_artist: s["primary_artist"],
      primary_artists: s["primary_artists"],
      album: s["album"],
      release_date: s["release_date"],
      release_date_for_display: s["release_date_for_display"],
      language: s["language"],
      recording_location: s["recording_location"],
      apple_music_id: s["apple_music_id"],
      url: s["url"],
      path: s["path"],
      header_image_url: s["header_image_url"],
      header_image_thumbnail_url: s["header_image_thumbnail_url"],
      song_art_image_url: s["song_art_image_url"],
      song_art_image_thumbnail_url: s["song_art_image_thumbnail_url"],
      media: s["media"],
      writer_artists: s["writer_artists"],
      producer_artists: s["producer_artists"],
      featured_artists: s["featured_artists"],
      custom_performances: s["custom_performances"],
    });
  }
);
