import {onRequest, onCall, HttpsError} from "firebase-functions/v2/https";
import {onSchedule} from "firebase-functions/v2/scheduler";
import {defineSecret} from "firebase-functions/params";
import * as jwt from "jsonwebtoken";
import * as crypto from "crypto";
import {
  initializeApp,
  applicationDefault,
  getApp,
} from "firebase-admin/app";
import {getAuth} from "firebase-admin/auth";
import {getFirestore, FieldValue} from "firebase-admin/firestore";
import {getDatabase} from "firebase-admin/database";
import sharp from "sharp";

initializeApp();

const APPLE_PRIVATE_KEY = defineSecret("APPLE_PRIVATE_KEY");
const APPLE_KEY_ID = defineSecret("APPLE_KEY_ID");
const APPLE_TEAM_ID = defineSecret("APPLE_TEAM_ID");
const GENIUS_ACCESS_TOKEN = defineSecret("GENIUS_ACCESS_TOKEN");

/**
 * Verifies the Firebase ID token in the `Authorization: Bearer` header.
 * Sends a 401 and returns null when the caller is not signed in.
 * @param {Request} req The incoming request.
 * @param {Response} res The response, used to reject unauthenticated calls.
 * @return {Promise<string | null>} The caller's uid, or null if rejected.
 */
async function requireAuthedUser(
  req: Parameters<Parameters<typeof onRequest>[0]>[0],
  res: Parameters<Parameters<typeof onRequest>[0]>[1],
): Promise<string | null> {
  const header = req.headers.authorization ?? "";
  const match = header.match(/^Bearer (.+)$/);
  if (!match) {
    res.status(401).json({error: "Missing ID token"});
    return null;
  }
  try {
    const decoded = await getAuth().verifyIdToken(match[1]);
    return decoded.uid;
  } catch {
    res.status(401).json({error: "Invalid ID token"});
    return null;
  }
}

export const getMusicToken = onRequest(
  {secrets: [APPLE_PRIVATE_KEY, APPLE_KEY_ID, APPLE_TEAM_ID]},
  async (req, res) => {
    res.set("Access-Control-Allow-Origin", "*");

    if (req.method === "OPTIONS") {
      res.set("Access-Control-Allow-Methods", "GET");
      res.set("Access-Control-Allow-Headers", "Authorization");
      res.status(204).send("");
      return;
    }

    if (!(await requireAuthedUser(req, res))) return;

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
      expiresIn: "7d",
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
      res.set("Access-Control-Allow-Headers", "Content-Type, Authorization");
      res.status(204).send("");
      return;
    }

    if (!(await requireAuthedUser(req, res))) return;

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

export const getArtwork = onRequest(
  async (req, res) => {
    res.set("Access-Control-Allow-Origin", "*");

    if (req.method === "OPTIONS") {
      res.set("Access-Control-Allow-Methods", "GET");
      res.set("Access-Control-Allow-Headers", "Content-Type");
      res.status(204).send("");
      return;
    }

    const {title, artist, album} = req.query as {
      title?: string; artist?: string; album?: string
    };
    if (!title) {
      res.status(400).json({error: "Missing required query param: title"});
      return;
    }

    const query = [title, artist, album]
      .filter(Boolean).join(" ");
    const url = `https://itunes.apple.com/search?term=${encodeURIComponent(query)}&media=music&entity=song&limit=1`;

    const searchRes = await fetch(url);

    if (!searchRes.ok) {
      res.status(502).json({
        error: "iTunes search failed",
        status: searchRes.status,
      });
      return;
    }

    type ItunesResult = {
      trackId: number;
      trackName: string;
      artistName: string;
      artworkUrl100: string;
      artworkUrl60: string;
    };
    const searchData = await searchRes.json() as {
      resultCount: number;
      results: ItunesResult[];
    };

    if (searchData.resultCount === 0) {
      res.status(404).json({error: "No results found"});
      return;
    }

    const top = searchData.results[0];
    const artworkUrl600 = top.artworkUrl100.replace("100x100", "600x600");

    let primaryColor: string | null = null;
    try {
      const imgRes = await fetch(artworkUrl600);
      const imgBuf = Buffer.from(await imgRes.arrayBuffer());
      // Resize to a small thumbnail and get raw RGB pixels
      const {data, info} = await sharp(imgBuf)
        .resize(50, 50, {fit: "cover"})
        .removeAlpha()
        .raw()
        .toBuffer({resolveWithObject: true});
      // Average the most saturated pixels
      let rSum = 0; let gSum = 0; let bSum = 0; let count = 0;
      const pixels = info.width * info.height;
      for (let i = 0; i < pixels * 3; i += 3) {
        const r = data[i]; const g = data[i + 1]; const b = data[i + 2];
        const max = Math.max(r, g, b);
        const min = Math.min(r, g, b);
        const sat = max === 0 ? 0 : (max - min) / max;
        if (sat > 0.2) {
          rSum += r; gSum += g; bSum += b; count++;
        }
      }
      if (count > 0) {
        const r = Math.round(rSum / count);
        const g = Math.round(gSum / count);
        const b = Math.round(bSum / count);
        primaryColor = `#${r.toString(16).padStart(2, "0")}` +
          `${g.toString(16).padStart(2, "0")}` +
          `${b.toString(16).padStart(2, "0")}`;
      }
    } catch {
      // non-critical — omit color if extraction fails
    }

    res.json({
      id: top.trackId,
      title: top.trackName,
      artist: top.artistName,
      artworkUrl600,
      artworkUrl100: top.artworkUrl100,
      artworkUrl60: top.artworkUrl60,
      primaryColor,
    });
  }
);

const CODE_CHARS = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";

/**
 * Generates a random 6-character alphanumeric code.
 * @return {string} The generated code.
 */
function generateCode(): string {
  let code = "";
  const bytes = crypto.randomBytes(6);
  for (let i = 0; i < 6; i++) {
    code += CODE_CHARS[bytes[i] % CODE_CHARS.length];
  }
  return code;
}

type RateLimitEntry = { count: number; windowStart: number };
const rateLimitStore = new Map<string, RateLimitEntry>();
const RATE_LIMIT_WINDOW_MS = 60_000;
const RATE_LIMIT_MAX = 10;

/**
 * Returns true if the given IP has exceeded the rate limit.
 * @param {string} ip - The caller's IP address.
 * @return {boolean} Whether the request should be blocked.
 */
function isRateLimited(ip: string): boolean {
  const now = Date.now();
  const entry = rateLimitStore.get(ip);
  if (!entry || now - entry.windowStart > RATE_LIMIT_WINDOW_MS) {
    rateLimitStore.set(ip, {count: 1, windowStart: now});
    return false;
  }
  if (entry.count >= RATE_LIMIT_MAX) return true;
  entry.count++;
  return false;
}

export const validateShareCode = onRequest(async (req, res) => {
  res.set("Access-Control-Allow-Origin", "*");

  if (req.method === "OPTIONS") {
    res.set("Access-Control-Allow-Methods", "GET");
    res.set("Access-Control-Allow-Headers", "Content-Type, Authorization");
    res.status(204).send("");
    return;
  }

  if (req.method !== "GET") {
    res.status(405).json({valid: false});
    return;
  }

  // The caller's uid is what gets granted access to the owner's queue.
  const guestUID = await requireAuthedUser(req, res);
  if (!guestUID) return;

  const forwarded = req.headers["x-forwarded-for"] as string | undefined;
  const ip =
    forwarded?.split(",")[0].trim() ?? req.socket.remoteAddress ?? "unknown";

  if (isRateLimited(ip)) {
    res.status(429).json({valid: false, error: "Too many requests"});
    return;
  }

  // Expect path like /ABCDEF or /validateShareCode/ABCDEF
  const code = req.path.split("/").filter(Boolean).pop() ?? "";
  if (!/^[ABCDEFGHJKLMNPQRSTUVWXYZ23456789]{6}$/.test(code)) {
    res.status(400).json({valid: false});
    return;
  }

  const snap = await getFirestore().collection("shareCodes").doc(code).get();
  if (!snap.exists) {
    res.json({valid: false});
    return;
  }

  const data = snap.data() ?? {};
  const ownerUID = data.ownerUID as string;

  // Grant this guest read access to the owner's session, playback and
  // devices for 24 hours (enforced in database.rules.json). The owner
  // doesn't need a grant for their own data.
  if (guestUID !== ownerUID) {
    await getDatabase()
      .ref(`users/${ownerUID}/guests/${guestUID}`)
      .set(Date.now());
  }

  res.json({
    valid: true,
    ownerUID,
    permissions: data.permissions as string[],
  });
});

export const createShareCode = onCall(async (request) => {
  if (!request.auth) {
    throw new HttpsError("unauthenticated", "Must be signed in.");
  }

  const uid = request.auth.uid;
  const db = getFirestore();

  // Find a collision-free code
  let code = "";
  for (;;) {
    const candidate = generateCode();
    const snap = await db.collection("shareCodes").doc(candidate).get();
    if (!snap.exists) {
      code = candidate;
      break;
    }
  }

  const userRef = db.collection("users").doc(uid);
  const userSnap = await userRef.get();
  const userData = userSnap.exists ? userSnap.data() : undefined;
  const oldCode = userData?.shareCode as string | undefined;

  // Delete old code document if present
  if (oldCode) {
    await db.collection("shareCodes").doc(oldCode).delete();
  }

  const batch = db.batch();

  batch.set(db.collection("shareCodes").doc(code), {
    ownerUID: uid,
    permissions: ["queue"],
    createdAt: FieldValue.serverTimestamp(),
  });

  batch.set(userRef, {shareCode: code}, {merge: true});

  await batch.commit();

  // A new code revokes everyone who joined with the old one.
  await getDatabase().ref(`users/${uid}`).update({
    shareCode: code,
    guests: null,
  });

  return {code};
});

/**
 * Generates a random 8-character alphanumeric auth code.
 * @return {string} The generated code.
 */
function generateAuthCodeString(): string {
  let code = "";
  const bytes = crypto.randomBytes(8);
  for (let i = 0; i < 8; i++) {
    code += CODE_CHARS[bytes[i] % CODE_CHARS.length];
  }
  return code;
}

export const validateAuthCode = onRequest(async (req, res) => {
  res.set("Access-Control-Allow-Origin", "*");

  if (req.method === "OPTIONS") {
    res.set("Access-Control-Allow-Methods", "GET");
    res.set("Access-Control-Allow-Headers", "Content-Type");
    res.status(204).send("");
    return;
  }

  if (req.method !== "GET") {
    res.status(405).json({valid: false});
    return;
  }

  const forwarded = req.headers["x-forwarded-for"] as string | undefined;
  const ip =
    forwarded?.split(",")[0].trim() ?? req.socket.remoteAddress ?? "unknown";

  if (isRateLimited(ip)) {
    res.status(429).json({valid: false, error: "Too many requests"});
    return;
  }

  const {code} = req.query as {code?: string};
  if (!code) {
    res.status(400).json({valid: false, error: "Missing required param: code"});
    return;
  }

  if (!/^[ABCDEFGHJKLMNPQRSTUVWXYZ23456789]{8}$/.test(code)) {
    res.status(400).json({valid: false});
    return;
  }

  const submittedHash = crypto.createHash("sha256").update(code).digest("hex");
  const snap = await getDatabase().ref(`authCodes/${submittedHash}`).get();
  if (!snap.exists()) {
    res.json({valid: false});
    return;
  }

  const {uid, generatedAt} = snap.val() as {
    uid: string;
    generatedAt: number;
  };

  const ONE_HOUR_MS = 60 * 60 * 1000;
  if (Date.now() - generatedAt > ONE_HOUR_MS) {
    res.json({valid: false, error: "Code expired"});
    return;
  }

  const customToken = await getAuth().createCustomToken(uid);
  res.json({valid: true, customToken});
});

export const generateAuthCode = onCall(async (request) => {
  if (!request.auth) {
    throw new HttpsError("unauthenticated", "Must be signed in.");
  }

  const uid = request.auth.uid;
  const code = generateAuthCodeString();
  const codeHash = crypto.createHash("sha256").update(code).digest("hex");
  const generatedAt = Date.now();

  // Clean up previous code's reverse lookup entry
  const existing = await getDatabase().ref(`users/${uid}/authCode`).get();
  if (existing.exists()) {
    const {codeHash: oldHash} = existing.val() as {codeHash: string};
    await getDatabase().ref(`authCodes/${oldHash}`).remove();
  }

  await Promise.all([
    getDatabase().ref(`users/${uid}/authCode`).set({codeHash, generatedAt}),
    getDatabase().ref(`authCodes/${codeHash}`).set({uid, generatedAt}),
  ]);

  return {code};
});

export const claimUsername = onCall(async (request) => {
  if (!request.auth) {
    throw new HttpsError("unauthenticated", "Must be signed in.");
  }

  const uid = request.auth.uid;
  const raw = (request.data as {username?: string}).username ?? "";
  const username = raw.trim().toLowerCase();

  const db = getDatabase();

  // Clear username
  if (username === "") {
    const oldSnap = await db.ref(`users/${uid}/profile/username`).get();
    const old = oldSnap.val() as string | null;
    if (old) {
      await db.ref(`usernames/${old}`).remove();
    }
    await db.ref(`users/${uid}/profile/username`).remove();
    return {username: null};
  }

  if (!/^[a-z0-9_]{3,20}$/.test(username)) {
    throw new HttpsError(
      "invalid-argument",
      "Username must be 3–20 characters: letters, numbers, or underscores only."
    );
  }

  // Atomically claim the username slot
  const usernameRef = db.ref(`usernames/${username}`);
  const txResult = await usernameRef.transaction(
    (current: string | null) => {
      if (current !== null && current !== uid) return; // abort — taken
      return uid;
    }
  );

  if (!txResult.committed) {
    throw new HttpsError("already-exists", "That username is already taken.");
  }

  // Release old username from the index
  const oldSnap = await db.ref(`users/${uid}/profile/username`).get();
  const oldUsername = oldSnap.val() as string | null;
  if (oldUsername && oldUsername !== username) {
    await db.ref(`usernames/${oldUsername}`).remove();
  }

  await db.ref(`users/${uid}/profile/username`).set(username);

  return {username};
});

const DEVICE_STALE_MS = 30 * 24 * 60 * 60 * 1000; // 30 days
const PRUNE_CONCURRENCY = 25;

/**
 * Lists the keys under `users` without downloading any user data. The Admin
 * SDK has no shallow read, so this uses the REST API's `shallow=true`, which
 * returns `{uid: true, ...}`.
 * @return {Promise<string[]>} Every user ID in the database.
 */
async function listUserIDs(): Promise<string[]> {
  const url = new URL(getDatabase().ref("users").toString());
  url.pathname += ".json";
  url.searchParams.set("shallow", "true");

  let token: string;
  if (process.env.FIREBASE_DATABASE_EMULATOR_HOST) {
    // The emulator serves every database from one host, so the ref URL
    // loses the namespace; it also accepts "owner" as an admin token.
    const dbURL = new URL(getApp().options.databaseURL ?? "");
    url.searchParams.set(
      "ns", dbURL.searchParams.get("ns") ?? dbURL.hostname.split(".")[0]
    );
    token = "owner";
  } else {
    token = (await applicationDefault().getAccessToken()).access_token;
  }

  const res = await fetch(url, {headers: {Authorization: `Bearer ${token}`}});
  if (!res.ok) {
    throw new Error(`Shallow read of users failed: ${res.status}`);
  }
  const body = await res.json() as Record<string, true> | null;
  return Object.keys(body ?? {});
}

/**
 * Finds a user's stale devices: `lastSeen` older than DEVICE_STALE_MS (or
 * missing) and not the active playback device. Reads only `devices` and
 * `playback/activeDevice`, never the rest of the user's data.
 * @param {string} uid The user to check.
 * @param {number} now The sweep's reference time in ms.
 * @return {Promise<string[]>} Database paths of the devices to delete.
 */
async function staleDevicePaths(uid: string, now: number): Promise<string[]> {
  const db = getDatabase();
  const [devicesSnap, activeSnap] = await Promise.all([
    db.ref(`users/${uid}/devices`).get(),
    db.ref(`users/${uid}/playback/activeDevice`).get(),
  ]);
  if (!devicesSnap.exists()) return [];

  const activeDevice = activeSnap.val() as string | null;
  const paths: string[] = [];
  devicesSnap.forEach((deviceSnap) => {
    if (deviceSnap.key === activeDevice) return;
    const lastSeen = deviceSnap.child("lastSeen").val() as number | null;
    if (lastSeen === null || now - lastSeen > DEVICE_STALE_MS) {
      paths.push(`users/${uid}/devices/${deviceSnap.key}`);
    }
  });
  return paths;
}

/**
 * Nightly sweep that removes stale entries from `users/{uid}/devices`.
 * Cost scales with the number of users and devices, not with how much
 * listening data each user has.
 *
 * NOT DEPLOYED YET. Deploy on its own with
 * `firebase deploy --only functions:pruneStaleDevices`, trigger it once from
 * Cloud Scheduler, and check the logs before relying on it. Remove this note
 * once it's live.
 */
export const pruneStaleDevices = onSchedule("every 24 hours", async () => {
  const uids = await listUserIDs();
  const now = Date.now();
  const updates: Record<string, null> = {};

  for (let i = 0; i < uids.length; i += PRUNE_CONCURRENCY) {
    const batch = uids.slice(i, i + PRUNE_CONCURRENCY);
    const results = await Promise.all(
      batch.map((uid) => staleDevicePaths(uid, now))
    );
    for (const path of results.flat()) updates[path] = null;
  }

  if (Object.keys(updates).length > 0) {
    await getDatabase().ref().update(updates);
  }
});
