# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Commands

All commands are run from the `functions/` directory:

```bash
npm run build          # Compile TypeScript (src/ → lib/)
npm run build:watch    # Continuous compilation
npm run lint           # ESLint check
npm run serve          # Run local Firebase emulator
npm run deploy         # Deploy functions (runs lint + build first via predeploy hooks)
npm run logs           # Stream live function logs
npm run shell          # Interactive Firebase shell
```

## Architecture

This is a **Firebase Cloud Functions v2** backend for TrackSense.fm, a music tracking app. All function implementations live in a single file: `functions/src/index.ts`. The compiled output goes to `functions/lib/` (do not edit directly).

### Functions

| Function | Type | Auth | Purpose |
|---|---|---|---|
| `getMusicToken` | `onRequest` | ID token | Generates a signed ES256 JWT for Apple Music API access (7-day expiry) |
| `getCredits` | `onRequest` | ID token | Fetches song credits (writers, producers, featured artists) from Genius API |
| `getArtwork` | `onRequest` | none | Fetches album artwork URLs from iTunes Search API |
| `validateShareCode` | `onRequest` | ID token | Validates a 6-character share code; writes a 24-hour guest grant to `users/{owner}/guests/{guestUID}`; rate-limited to 10 req/min per IP |
| `createShareCode` | `onCall` | signed in | Generates a collision-free share code, replaces the old one, and clears all guest grants |
| `generateAuthCode` | `onCall` | signed in | Creates a one-hour 8-character code (stored hashed in `authCodes/`) for signing in to the web app |
| `validateAuthCode` | `onRequest` | none | Exchanges an auth code for a Firebase custom token; rate-limited per IP |
| `claimUsername` | `onCall` | signed in | Atomically claims or clears a unique username |
| `pruneStaleDevices` | `onSchedule` | — | Nightly: removes devices not seen for 30 days (except the active one). **Not deployed yet.** |

"ID token" means the HTTP function rejects calls without `Authorization: Bearer <Firebase ID token>` (verified by `requireAuthedUser`). Anonymous users count as signed in.

**Deploying:** deploy named functions with `firebase deploy --only functions:<name>`. A bare `npm run deploy` deploys every function, including `pruneStaleDevices`.

### Firebase Services

- **Firestore**: `shareCodes` collection stores share codes keyed by code string, with `ownerUID` and `permissions` fields. Users also have a `shareCode` field on their user document.
- **Realtime Database**: Share codes are synced here in addition to Firestore for real-time access. Access rules live in `database.rules.json`: guests with a current grant can read `session`, `playback` and `devices`, write `command`, and manage web devices only.
- **Firebase Secrets**: `APPLE_PRIVATE_KEY`, `APPLE_KEY_ID`, `APPLE_TEAM_ID` (for Apple Music JWT), `GENIUS_ACCESS_TOKEN` (for credits lookup).

### External APIs

- **Apple Music**: JWT authentication via ES256-signed tokens.
- **Genius API**: Song search + full song detail endpoints for credits metadata.
- **iTunes Search API**: Public API (no auth) used for artwork URLs.

### Key Patterns

- All `onRequest` functions wrap handlers with CORS (wildcard `*`); ones that take an ID token also allow the `Authorization` header in preflight.
- Rate limiting for `validateShareCode` is in-memory (resets on cold start), keyed by IP.
- Share code creation uses Firestore batch writes for atomicity when deleting the old code and writing the new one.
- Node.js version is **24**; TypeScript targets **ES2017** with `NodeNext` module resolution.
