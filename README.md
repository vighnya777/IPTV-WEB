# IPTVMine Pro — Web & Smart TV Edition

A full-featured web version of **IPTVMine Pro** powered by **Node.js 22 + Express + TypeScript** with an in-process **Vega Extension & Host Extractor Runtime**, designed to run smoothly on any PC, phone, or **Smart TV browser**.

## Features Included
- **Live TV (M3U / M3U8):** Add multiple M3U playlists, category filtering, instant channel search, `#EXTVLCOPT` header support, and built-in HLS.js playback.
- **VOD Movies & Series (Vega JS Extensions):** Add Vega provider repos (with automatic `cdn.jsdelivr.net` mirror fallback), install/uninstall extensions, browse catalogs, search, view movie/series details & episodes.
- **Upgraded Episode & Host Stream Extraction:** Full `cheerio` DOM support, cookie-jar HTTP client, direct `x-max-redirects: 0` / `maxRedirects: 0` first-hop `Location` capture, built-in HubCloud/Gofile/Pixeldrain/GDFlix/SuperVideo extractors, season-aware episode matching, and automatic cross-server / cross-extension fallback.
- **Built-in HLS, Range & Remote ZIP Stream Proxy (`/api/proxy`, `/api/zip/stream`):** Handles CORS, custom `User-Agent`/`Referer` headers, `206 Partial Content` seeking, `.m3u8` segment rewriting, and instant Range-based remote ZIP season pack streaming.
- **DNS over HTTPS (DoH):** Cloudflare (`1.1.1.1`), Google (`8.8.8.8`), AdGuard DNS, Custom DoH URL, or System Default with live latency testing and circuit breaker.
- **Mobile + Desktop + Smart TV 10ft UI:** AMOLED Black / Dark / Light themes, TV Mode toggle, and keyboard/TV-remote D-pad navigation.

## Quick Start

### Prerequisites
- **Node.js 20+**

### Run Locally
```bash
npm install
npm run dev
```
Then open `http://localhost:3000`.

