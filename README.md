# Jellyfy (Jellyfin-Spotify)

Self-hosted music streaming platform built on Jellyfin, combining a Fastify/SQLite backend, adaptive Opus transcoding, multi-source catalog discovery, and an installable React 18 PWA client.

[![TypeScript](https://img.shields.io/badge/TypeScript-5.5-3178C6?style=flat-square)](https://www.typescriptlang.org/)
[![React](https://img.shields.io/badge/React-18-20232A?style=flat-square)](https://react.dev/)
[![Fastify](https://img.shields.io/badge/Fastify-4-000000?style=flat-square)](https://fastify.dev/)
[![SQLite](https://img.shields.io/badge/SQLite-WAL-003B57?style=flat-square)](https://www.sqlite.org/)
[![Docker](https://img.shields.io/badge/Docker-Compose-2496ED?style=flat-square)](https://www.docker.com/)
[![License: MIT](https://img.shields.io/badge/License-MIT-4B5563?style=flat-square)](LICENSE)

---

## Overview

Jellyfy provides a self-hosted audio streaming service and web player backed by a local Jellyfin media library. It is designed for low-overhead continuous operation in containerized home-server environments, supporting both direct byte-range playback and adaptive server-side transcoding for constrained mobile connections.

The platform integrates local library management with external catalog metadata (Deezer, iTunes, Spotify) and throttled background acquisition via `yt-dlp` and `ffmpeg`, exposing a unified playback queue across local and on-demand tracks.

---

## Core Capabilities

### Audio Streaming and Playback
- **Direct Streaming**: HTTP byte-range delivery (`Accept-Ranges: bytes`) with zero-copy ID3v2 header stripping for minimal latency.
- **Adaptive Opus Transcoding**: On-the-fly `Ogg/Opus` transcoding with decoupled file-tailing, disk-backed caching, and immediate abort on track switch.
- **Client Stream Optimization**: Client-side LRU smart stream cache, bandwidth-aware bitrate selection, and seamless preview-to-full-track upgrades during on-demand playback.
- **Mobile PWA Reliability**: Web MediaSession integration, background/Bluetooth resume handling, Chrome `FREEZE` recovery, prompt-based Service Worker updates (`registerType: 'prompt'`), and a rolling 10-minute playback diagnostics log.
- **Audio Controls**: Built-in equalizer, persistent per-device playback state, and automatic skipping of unavailable media.

### Catalog, Discovery, and Artist Profiles
- **Multi-Source Search**: Parallel querying across Deezer, iTunes, and Spotify with variant-aware YouTube matching and Studio Master replacement.
- **Artist Pages**: Clickable artist links across player, queue, search, and playlist views, displaying combined local and external catalogs, paginated top tracks, lazy-loaded discographies, and similar artists.
- **Unified Playback Queue**: Seamless playback of local library items and external tracks with on-demand background download (`play-instant`).
- **Priority Download Scheduler**: Deduplicated, low-priority `yt-dlp`/`ffmpeg` worker queue with resume support.

### Playlists, Daily Mix, and Recommendations
- **Playlist Management**: Custom playlists, auto-generated genre/style cover artwork, track sorting, and optimistic offline-capable mutations backed by a background outbox queue.
- **Nightly Daily Mix**: Scheduled automated mix generation with duplicate filtering and track backfill.
- **Recommendation Engine**: Multi-level scoring using playlist genre profile, artist metadata, related-artist graphs, and language filtering.
- **Library Controls and Analytics**: Per-user track blacklisting and in-app listening history analytics with non-destructive visual reset.

### Multi-User and Synchronization
- **Isolated User Accounts**: JWT-based authentication with `bcrypt` password hashing and per-user libraries, favorites, playlists, and statistics.
- **Cross-Device Sync**: Real-time playback state synchronization and device selection over WebSockets.
- **Offline Support and Localization**: Client-side offline track storage and multi-language interface support.

---

## Architecture

```text
+----------------------------------------------------------------------+
|                         React 18 PWA Client                          |
|  Vite | Tailwind CSS (Catppuccin Mocha) | Zustand | Stream LRU Cache |
+----------------------------------+-----------------------------------+
                                   | HTTP/REST, Range/Opus Stream, WS
+----------------------------------v-----------------------------------+
|                       Fastify Backend (Node 20)                      |
|      JWT Auth | SQLite (WAL) | Brotli/Gzip | WS Sync | Scheduler     |
+-----------------+----------------------------------+-----------------+
| Stream & Audio  | Acquisition & Metadata           | Media Server    |
| - Direct Range  | - Priority yt-dlp/ffmpeg Queue   | - Jellyfin Core |
| - Opus Tailer   | - Deezer / iTunes / Spotify API  | - Library Sync  |
+--------+--------+----------------+-----------------+--------+--------+
         |                         |                          |
         v                         v                          v
  +--------------+        +----------------+         +----------------+
  | /app/data    |        | /app/music     |         | Jellyfin       |
  | SQLite & LRU |        | Audio Storage  |         | (:8096)        |
  +--------------+        +----------------+         +----------------+
```

| Layer | Technologies |
|---|---|
| **Frontend** | React 18, TypeScript, Vite, `vite-plugin-pwa`, Tailwind CSS, Zustand, Lucide Icons |
| **Backend** | Node.js 20, Fastify 4, `@fastify/jwt`, `@fastify/compress`, `better-sqlite3` (WAL), `ws`, `undici` |
| **Media Pipeline** | `ffmpeg`, `yt-dlp`, HTML5 Audio, WebAudio API, Web MediaSession API |
| **Media Core** | Jellyfin (pinned release image, optional VAAPI hardware acceleration) |
| **Infrastructure** | Docker, Docker Compose (multi-stage Alpine build, non-root runtime) |

---

## Deployment

### Prerequisites
- Docker and Docker Compose
- Reverse proxy or Tailscale (recommended for HTTPS and PWA installation)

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
| `SPOTIFY_CLIENT_ID` | No | Optional Spotify Web API Client ID for enhanced metadata |
| `SPOTIFY_CLIENT_SECRET` | No | Optional Spotify Web API Client Secret |

### 2. Review `docker-compose.yml`

Before starting the stack, adjust host-specific bindings in `docker-compose.yml` to match your server:
- Port bindings: `app` binds to `127.0.0.1:5050` by default; `jellyfin` binds to explicit host interfaces rather than `0.0.0.0`.
- Optional hardware acceleration: update or remove `/dev/dri/renderD128` and `group_add` under `jellyfin` if VAAPI is not used on the host.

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

PWA installation and Web MediaSession features require a secure context (HTTPS). To publish the loopback port over Tailscale:

```bash
tailscale serve --bg --https=10443 http://127.0.0.1:5050
```

Access the application at `https://<node-name>.<tailnet-domain>.ts.net:10443`. Alternatively, terminate TLS in front of `127.0.0.1:5050` using Nginx, Caddy, or Traefik with WebSocket upgrade support enabled.

### 5. Spotify Web API (Optional)

Public Spotify links (tracks, albums, artists, and playlists up to 100 tracks), multi-source search (Deezer/iTunes), and bulk track-list paste import work out of the box without credentials or Spotify Premium. For optional Spotify Web API and OAuth synchronization (Spotify **Personal Tier** — requires an active **Spotify Premium** subscription on the app owner account and supports up to 5 allowlisted users in *User Management*), create an application in the [Spotify Developer Dashboard](https://developer.spotify.com/dashboard) and configure `SPOTIFY_CLIENT_ID` and `SPOTIFY_CLIENT_SECRET` either in `.env` or via the in-app **Settings** view.

---

## Security Model

- **Non-Root Container**: The application container runs as the unprivileged `node` user (`USER node`) with bounded Node.js heap (`--max-old-space-size=512`) and container memory limits.
- **Secret Management**: Runtime secrets (`JWT_SECRET`, API keys) are loaded from `.env` (excluded from Git) and never hardcoded in source or Compose definitions.
- **Network Isolation**: The application port (`5050`) is bound exclusively to `127.0.0.1` for reverse-proxy or Tailscale exposure; Jellyfin (`8096`) is scoped to explicit local/VPN interfaces.
- **Input and Storage Hardening**: Parameterized SQLite queries, rate limiting, WebSocket message validation, SSRF guards on external metadata/URL fetches, and path-traversal protection on audio and artwork endpoints.

---

## Project Structure

```text
Jellyfin-Spotify/
├── backend/
│   ├── src/
│   │   ├── index.ts             # Fastify server, REST routes, streaming endpoints
│   │   ├── db.ts                # SQLite schema, migrations, WAL pragmas, indexes
│   │   ├── authSecret.ts        # JWT secret resolution and validation
│   │   ├── transcoder.ts        # Decoupled file-tailing Ogg/Opus transcoder
│   │   ├── streamOptimizer.ts   # Zero-copy ID3v2 header stripping
│   │   ├── downloader.ts        # Priority yt-dlp/ffmpeg download scheduler
│   │   ├── artistService.ts     # Artist profiles, discographies, catalog merge
│   │   ├── recommendations.ts   # Multi-level genre/artist/language scoring
│   │   ├── dailyMix.ts          # Daily Mix builder and backfill logic
│   │   ├── nightlyScheduler.ts  # Scheduled background maintenance and mixes
│   │   ├── spotify.ts           # Spotify/Deezer/iTunes metadata integration
│   │   ├── jellyfin.ts          # Jellyfin API client and library sync
│   │   ├── sync.ts              # Cross-device WebSocket playback sync
│   │   ├── listeningStats.ts    # Listening history aggregation
│   │   ├── playlistCover.ts     # Automated playlist cover generation
│   │   └── notify.ts            # Admin notification helper
│   ├── package.json
│   └── tsconfig.json
├── frontend/
│   ├── src/
│   │   ├── api/                 # Typed HTTP client
│   │   ├── components/          # Players, Queue, Equalizer, ArtistLinks, Modals
│   │   ├── pages/               # Home, ArtistView, PlaylistView, LikedSongs, SearchImport, Settings
│   │   ├── store/               # Zustand stores (player, auth, sync, navigation, offline, i18n)
│   │   ├── utils/               # Stream cache, offline/outbox sync, network quality, diagnostics
│   │   ├── types.ts             # Shared frontend type definitions
│   │   ├── App.tsx              # Application shell and view routing
│   │   └── main.tsx             # Entry point
│   ├── tailwind.config.js
│   ├── vite.config.ts           # Vite and VitePWA configuration
│   └── package.json
├── Dockerfile
├── docker-compose.yml
├── .env.example
└── README.md
```

---

## Development

Build frontend and backend locally:

```bash
# Frontend
cd frontend
npm install
npm run build

# Backend
cd ../backend
npm install
npm run build
```

---

## License

This project is licensed under the MIT License. See [LICENSE](LICENSE) for details.
