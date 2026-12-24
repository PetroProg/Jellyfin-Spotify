# Jellyfy (Jellyfin-Spotify)

Self-hosted music streaming platform built on Jellyfin, combining a Fastify/SQLite backend (Node.js 22), adaptive Opus transcoding, autonomous taste-driven recommendations, an installable React 18 PWA client, and a native Kotlin Android wrapper (`Media3 / ExoPlayer`).

[![TypeScript](https://img.shields.io/badge/TypeScript-5.5-3178C6?style=flat-square)](https://www.typescriptlang.org/)
[![React](https://img.shields.io/badge/React-18-20232A?style=flat-square)](https://react.dev/)
[![Fastify](https://img.shields.io/badge/Fastify-4-000000?style=flat-square)](https://fastify.dev/)
[![Node.js](https://img.shields.io/badge/Node.js-22-339933?style=flat-square)](https://nodejs.org/)
[![SQLite](https://img.shields.io/badge/SQLite-WAL-003B57?style=flat-square)](https://www.sqlite.org/)
[![Android Media3](https://img.shields.io/badge/Android-Kotlin%20%2B%20Media3-3DDC84?style=flat-square)](android/README.md)
[![Docker](https://img.shields.io/badge/Docker-Compose-2496ED?style=flat-square)](https://www.docker.com/)
[![License: MIT](https://img.shields.io/badge/License-MIT-4B5563?style=flat-square)](LICENSE)

---

## Overview

Jellyfy provides a self-hosted audio streaming service and multi-platform player backed by a local Jellyfin media library. Designed for low-overhead continuous operation on home servers, it supports both direct byte-range delivery and adaptive server-side transcoding for constrained mobile connections.

The platform combines local library management with autonomous catalog discovery and recommendations (**ListenBrainz Labs**, **Deezer**, **iTunes**, plus optional **Last.fm** and **Spotify** integrations) alongside throttled background acquisition via `yt-dlp` and `ffmpeg`. Playback is delivered through a dual-theme React 18 PWA and a dedicated Kotlin Android client (`WebView` + native `ExoPlayer`) engineered for uninterrupted background playback and persistent paused sessions.

---

## Core Capabilities

### Audio Streaming and Playback
- **Direct Streaming**: HTTP byte-range delivery (`Accept-Ranges: bytes`) with zero-copy ID3v2 header stripping for minimal start latency.
- **Adaptive Opus Transcoding**: On-the-fly `Ogg/Opus` transcoding with decoupled file-tailing, disk-backed LRU caching, and immediate abort on track switch.
- **Client Stream Optimization**: Client-side LRU smart stream cache, bandwidth-aware bitrate selection, and seamless preview-to-full-track upgrades during on-demand playback.
- **Web & PWA Reliability**: Web MediaSession integration, background/Bluetooth resume handling, Chrome `FREEZE` recovery, safe prompt-based Service Worker updates (`registerType: 'prompt'`, deferred while audio is playing), and a rolling 10-minute playback diagnostics log.
- **Audio Controls**: Built-in equalizer, persistent per-device playback state, and automatic skipping of unavailable media.

### Native Android Client (`android/`)
- **Hybrid Architecture**: Loads the live Jellyfy web UI inside an Android `WebView` (server UI updates apply immediately without rebuilding the APK) while delegating all audio playback to native `androidx.media3` (`ExoPlayer`) over a JavaScript bridge.
- **Persistent Background Pause**: Runs `JellyfyPlaybackService` (`MediaSessionService`, `FOREGROUND_SERVICE_TYPE_MEDIA_PLAYBACK`) with direct `MediaStyle` notification management that stays foregrounded across prolonged pauses until explicitly dismissed by the user.
- **Native Audio Pipeline**: Full Android `AudioFocus`, Bluetooth/headset and lock-screen controls, 512 MB disk-backed `SimpleCache` (LRU), and a 5-band `DynamicsProcessing` equalizer with headroom management and true-peak limiter.
- **Device Integration**: Isolated WebView audio hooks (preventing dual focus conflicts), automatic WebView HTTP cache reset on `versionCode` upgrades, and an in-app shortcut to disable Android battery restrictions.

### Interface and Themes
- **Dual Visual Themes**: Switch seamlessly in **Settings** between **Liquid Glass** (translucent floating surfaces with dynamic album-art blurred `LiquidBackdrop`) and **Catppuccin Mocha**.
- **Adaptive Layouts**: Floating glass sidebar, bottom dock player, and live queue panel on desktop; floating navigation capsule, mini-player, and full-screen player on mobile.
- **Soft Pull-to-Refresh**: Smooth rubber-band swipe-to-refresh across all views with haptic feedback and scroll/modal conflict protection that refreshes data without interrupting music playback.

### Catalog, Discovery, and Artist Profiles
- **Multi-Source Search**: Parallel querying across Deezer, iTunes, and Spotify (standalone public links and bulk paste import work without Spotify Premium) with variant-aware YouTube matching and Studio Master replacement.
- **Artist Pages**: Clickable artist links across player, queue, search, and playlist views displaying combined local and external catalogs, paginated top tracks, lazy-loaded discographies, and similar artists.
- **Unified Playback Queue**: Seamless playback of local library items and external tracks with on-demand background download (`play-instant`).
- **Resilient Download Scheduler**: Deduplicated, priority `yt-dlp`/`ffmpeg` worker queue running on Node.js 22 (supporting YouTube JS challenges) with `--force-ipv4`, socket timeouts, CDN retry/URL re-extraction, and resume support.

### Playlists, Taste Ratings, and Daily Mix
- **Playlist Management**: Custom playlists, auto-generated genre/style cover artwork, in-playlist search, track sorting, one-tap heart-to-playlist modal, name-verified deletion with a **7-day recoverable Trash**, and offline-capable optimistic mutations backed by a background outbox queue.
- **Autonomous Recommendation Engine**: Works out of the box without paid API keys by combining **ListenBrainz Labs** session-based similarity, **Deezer** Radio / co-occurrence playlists / related artists, and **iTunes**, with optional **Last.fm** and **Spotify** enrichment.
- **Backend Taste Rating Engine**: Maintains per-user `user_genre_ratings` (categories and subgenres) and `user_artist_ratings` using 30-day half-life listening decay, Top-25 play bonuses, persistent playlist/like signals with recency boosts, and skip/blacklist penalties.
- **Personalized Nightly Daily Mix**: Automated scheduled mix generation featuring smart vibe clustering, user novelty preferences (`familiar` / `balanced` / `discovery`), dynamic fresh-track scaling (`10–34` new tracks up to `45` per mix), duplicate filtering, and SQLite-persisted reserve queues (`daily_mix_reserve_json`) that survive container restarts.
- **Library Controls and Analytics**: Per-user track blacklisting and in-app listening history analytics with non-destructive visual reset.

### Multi-User and Synchronization
- **Isolated User Accounts**: JWT-based authentication with `bcrypt` password hashing and per-user libraries, favorites, playlists, taste profiles, and listening statistics.
- **Cross-Device Sync**: Real-time playback state synchronization and remote device picker over WebSockets.
- **Offline Support and Localization**: Client-side offline track storage and multi-language UI support.

---

## Architecture

```text
+----------------------------------+   +--------------------------------------+
|       React 18 PWA Client        |   |    Native Android Client (Kotlin)    |
|  Liquid Glass / Catppuccin Mocha |   |  WebView UI + JS Bridge              |
|  Zustand | PullToRefresh | LRU   |   |  Media3 ExoPlayer | 512MB Cache | EQ |
+----------------+-----------------+   +------------------+-------------------+
                 |    HTTP/REST, Range/Opus Stream, WS    |
                 +-------------------+--------------------+
                                     |
+------------------------------------v----------------------------------------+
|                        Fastify Backend (Node.js 22)                         |
|      JWT Auth | SQLite (WAL) | Brotli/Gzip | WS Sync | Nightly Scheduler    |
+-------------------+------------------------------------+--------------------+
| Stream & Audio    | Discovery, Taste & Acquisition     | Media Server       |
| - Direct Range    | - Taste Rating & Daily Mix Engine  | - Jellyfin Core    |
| - ID3v2 Stripper  | - ListenBrainz / Deezer / iTunes   | - Library Sync     |
| - Opus Tailer     | - Optional Last.fm / Spotify API   | - Optional VAAPI   |
|                   | - Priority yt-dlp / ffmpeg Queue   |                    |
+--------+----------+-----------------+------------------+---------+----------+
         |                            |                            |
         v                            v                            v
  +--------------+           +----------------+           +----------------+
  | /app/data    |           | /app/music     |           | Jellyfin       |
  | SQLite & LRU |           | Audio Storage  |           | (:8096)        |
  +--------------+           +----------------+           +----------------+
```

| Layer | Technologies |
|---|---|
| **Frontend (Web / PWA)** | React 18, TypeScript 5.5, Vite, `vite-plugin-pwa`, Tailwind CSS (Liquid Glass & Catppuccin Mocha), Zustand, Lucide Icons |
| **Android App** | Kotlin, AndroidX Media3 (`ExoPlayer` 1.5.1, `MediaSessionService`, OkHttp DataSource), `SimpleCache` (512 MB LRU), `DynamicsProcessing` DSP, WebView JS Bridge |
| **Backend** | Node.js 22, Fastify 4, `@fastify/jwt`, `@fastify/compress`, `better-sqlite3` (WAL), `ws`, `undici`, `bcryptjs` |
| **Media & Discovery Pipeline** | `ffmpeg`, `yt-dlp` (Node 22 JS runtime), ListenBrainz Labs, Deezer API, iTunes API, optional Last.fm & Spotify APIs |
| **Media Core** | Jellyfin `12.2` (pinned digest, optional Intel VAAPI / Quick Sync passthrough) |
| **Infrastructure** | Docker, Docker Compose (multi-stage `node:22-alpine` build, non-root runtime), GitHub Actions (Android APK CI) |

---

## Deployment

### Prerequisites
- Docker and Docker Compose
- Reverse proxy or Tailscale (recommended for HTTPS, PWA installation, and Android client access)

### 1. Clone and Configure Environment

```bash
git clone https://github.com/PetroProg/Jellyfin-Spotify.git
cd Jellyfin-Spotify
cp .env.example .env
chmod 600 .env
```

Edit `.env` and set a strong random `JWT_SECRET` along with any optional integration keys:

| Variable | Required | Description |
|---|---|---|
| `PORT` | No | Backend HTTP port (default: `5050`) |
| `NODE_ENV` | No | Runtime mode (default: `production`) |
| `DB_PATH` | No | SQLite database path inside container (default: `/app/data/app.db`) |
| `MUSIC_DIR` | No | Audio library directory inside container (default: `/app/music`) |
| `JWT_SECRET` | Yes | Secret key used to sign JWT session tokens |
| `JELLYFIN_URL` | No | Internal Jellyfin base URL (default: `http://jellyfin:8096`) |
| `JELLYFIN_PUBLIC_URL` | No | External Jellyfin URL exposed to clients |
| `JELLYFIN_API_KEY` | No | Jellyfin API key for library synchronization |
| `SPOTIFY_CLIENT_ID` | No | Optional Spotify Web API Client ID |
| `SPOTIFY_CLIENT_SECRET` | No | Optional Spotify Web API Client Secret |
| `LASTFM_API_KEY` | No | Optional free Last.fm API key for supplemental similar-track lookups |
| `NOTIFY_PHONE_IP` | No | Optional admin notification target host |
| `NOTIFY_PHONE_URL` | No | Optional admin notification webhook URL |

### 2. Review `docker-compose.yml`

Before starting the stack, adjust host-specific bindings in `docker-compose.yml` to match your server:
- **Port bindings**: `app` binds to `127.0.0.1:5050` by default; `jellyfin` binds to explicit local/VPN/LAN interfaces rather than `0.0.0.0`.
- **Hardware acceleration**: update or remove `/dev/dri/renderD128` and `group_add` under `jellyfin` if VAAPI is not used on the host.

### 3. Build and Start

```bash
docker compose up -d --build
```

Verify container health:

```bash
docker compose ps
```

The web interface is served locally at `http://127.0.0.1:5050`.

### 4. HTTPS / Remote Access (Tailscale Serve)

PWA installation, Web MediaSession, and the Android client require a secure HTTPS endpoint. To publish the loopback port over Tailscale:

```bash
tailscale serve --bg --https=10443 http://127.0.0.1:5050
```

Access the application at `https://<node-name>.<tailnet-domain>.ts.net:10443`. Alternatively, terminate TLS in front of `127.0.0.1:5050` using Nginx, Caddy, or Traefik with WebSocket upgrade support enabled.

### 5. Optional External APIs (Spotify & Last.fm)

Multi-source search, public Spotify links (tracks, albums, artists, and playlists up to 100 tracks), bulk track-list paste import, and Daily Mix recommendations (ListenBrainz Labs + Deezer + iTunes) work completely autonomously without API keys or subscriptions.

- **Spotify Web API (Optional)**: For OAuth library sync under Spotify **Personal Tier** (requires an active Spotify Premium account on the app owner and supports up to 5 allowlisted users in *User Management*), create an app in the [Spotify Developer Dashboard](https://developer.spotify.com/dashboard) and configure `SPOTIFY_CLIENT_ID` and `SPOTIFY_CLIENT_SECRET` in `.env` or via the in-app **Settings** view.
- **Last.fm API (Optional)**: Add a free `LASTFM_API_KEY` in `.env` or via **Settings** for supplemental track-level similarity queries.

---

## Android APK Build

The native Kotlin Android client lives in [`android/`](android/README.md) (target SDK 35, min SDK 26 / Android 8.0+).

### 1. GitHub Actions (Recommended)
Run **Actions → Build Jellyfy Android APK → Run workflow** (optionally passing `server_url` to pre-fill the HTTPS server address, or leave it blank to enter the URL on first launch) and download the `jellyfy-android-release-apk` or `jellyfy-android-debug-apk` artifact.

### 2. Local Docker Build (No Android Studio Required)

```bash
docker run --rm \
  -u "$(id -u):$(id -g)" \
  -e HOME=/tmp \
  -e GRADLE_USER_HOME=/tmp/.gradle \
  -v "$(pwd)/android:/workspace" \
  -w /workspace \
  -e JELLYFY_SERVER_URL="https://your-server.ts.net:10443" \
  ghcr.io/cirruslabs/android-sdk:35 \
  ./gradlew assembleDebug assembleRelease --no-daemon
```

Built APKs are written to `android/app/build/outputs/apk/release/app-release.apk` and `debug/app-debug.apk`.

> **Note**: By default, `release` builds fall back to the debug signing keystore. For seamless in-place upgrades across different build hosts, configure a persistent release keystore outside the repository (e.g., via GitHub Secrets).

---

## Security Model

- **Non-Root Container**: The application container runs on `node:22-alpine` as the unprivileged `node` user (`USER node`) with bounded Node.js heap (`--max-old-space-size=512`) and container memory limits (`1024M`).
- **Secret Management**: Runtime secrets (`JWT_SECRET`, API keys) are loaded from `.env` (`chmod 600`, excluded from Git) and never hardcoded in source or Compose definitions.
- **Network Isolation**: The application port (`5050`) is bound exclusively to `127.0.0.1` for reverse-proxy or Tailscale exposure; Jellyfin (`8096`) is scoped to explicit local/VPN/LAN interfaces rather than `0.0.0.0`.
- **Input, Storage, and Client Hardening**: Parameterized SQLite queries, rate limiting, WebSocket message validation, SSRF guards on external metadata/URL fetches, path-traversal protection on audio and artwork endpoints, and host-scoped Bearer token transmission in the Android OkHttp media cache (`AudioCacheHolder.kt`).

---

## Project Structure

```text
Jellyfin-Spotify/
├── .github/
│   └── workflows/
│       └── build-android.yml    # GitHub Actions CI for Android Debug/Release APKs
├── android/
│   ├── app/src/main/java/com/jellyfy/android/
│   │   ├── MainActivity.kt              # WebView host, server setup, versionCode cache reset
│   │   ├── JellyfyApplication.kt        # Application entry point
│   │   ├── bridge/JellyfyJsBridge.kt    # JS ↔ Kotlin playback/DSP/battery bridge
│   │   └── audio/
│   │       ├── JellyfyPlaybackService.kt # Foreground Media3/ExoPlayer service
│   │       ├── AudioCacheHolder.kt       # 512 MB LRU SimpleCache + host-scoped auth
│   │       ├── NativeAudioDsp.kt         # 5-band DynamicsProcessing EQ + limiter
│   │       └── PlaybackModels.kt         # Playback state and queue models
│   ├── app/build.gradle.kts
│   └── README.md
├── backend/
│   ├── src/
│   │   ├── index.ts             # Fastify server, REST routes, streaming endpoints
│   │   ├── db.ts                # SQLite schema, migrations, WAL pragmas, indexes
│   │   ├── authSecret.ts        # JWT secret resolution and validation
│   │   ├── transcoder.ts        # Decoupled file-tailing Ogg/Opus transcoder
│   │   ├── streamOptimizer.ts   # Zero-copy ID3v2 header stripping
│   │   ├── downloader.ts        # Priority yt-dlp/ffmpeg download scheduler
│   │   ├── artistService.ts     # Artist profiles, discographies, catalog merge
│   │   ├── tasteRating.ts       # Per-user genre/subgenre/artist taste scoring engine
│   │   ├── dailyMix.ts          # Personalized Daily Mix builder & reserve backfill
│   │   ├── recommendations.ts   # Multi-level recommendation scoring & language filter
│   │   ├── listenbrainz.ts      # Autonomous ListenBrainz Labs similarity client
│   │   ├── lastfm.ts            # Optional Last.fm API client
│   │   ├── spotify.ts           # Spotify/Deezer/iTunes metadata integration
│   │   ├── nightlyScheduler.ts  # Scheduled background maintenance and mixes
│   │   ├── playlistCover.ts     # Automated playlist cover generation
│   │   ├── playlistTrash.ts     # 7-day recoverable playlist trash management
│   │   ├── jellyfin.ts          # Jellyfin API client and library sync
│   │   ├── sync.ts              # Cross-device WebSocket playback sync
│   │   ├── listeningStats.ts    # Listening history aggregation
│   │   └── notify.ts            # Admin notification helper
│   ├── package.json
│   └── tsconfig.json
├── frontend/
│   ├── src/
│   │   ├── api/                 # Typed HTTP client
│   │   ├── components/          # Players, Sidebar, BottomNav, LiquidBackdrop, PullToRefresh,
│   │   │                        # Queue, Equalizer, ArtistLinks, PlaylistTrashModal, Modals
│   │   ├── pages/               # Home, ArtistView, PlaylistView, LikedSongs, SearchImport,
│   │   │                        # Settings, Login, Register
│   │   ├── store/               # Zustand stores (player, theme, auth, sync, navigation,
│   │   │                        # offline, toast, i18n)
│   │   ├── utils/               # nativeAudioBridge, streamCache, pullRefresh, pwaUpdate,
│   │   │                        # offline/outbox sync, networkQuality, listeningTracker, diag
│   │   ├── types.ts             # Shared frontend type definitions
│   │   ├── App.tsx              # Application shell and view routing
│   │   └── main.tsx             # Entry point
│   ├── tailwind.config.js
│   ├── vite.config.ts           # Vite and VitePWA configuration
│   └── package.json
├── Dockerfile                   # Multi-stage Node 22 Alpine build (non-root)
├── docker-compose.yml
├── .env.example
└── README.md
```

---

## Development

Build frontend, backend, and Android client locally:

```bash
# Frontend
cd frontend
npm install
npm run build

# Backend
cd ../backend
npm install
npm run build

# Android (requires JDK 17 + Android SDK 35)
cd ../android
./gradlew assembleDebug
```

---

## License

This project is licensed under the MIT License. See [LICENSE](LICENSE) for details.
