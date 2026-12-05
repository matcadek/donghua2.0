# Anime & Donghua • Sumber Rasmi — Addon untuk Nuvio / Stremio

Addon protocol Stremio-standard (boleh dipasang dalam **Nuvio** dan **Stremio**).

- **Metadata / katalog:** AniList GraphQL (`graphql.anilist.co`) — anime & donghua (`countryOfOrigin: CN`)
- **Stream:** pautan rasmi berlesen sahaja:
  - Pautan per-episod rasmi dari `streamingEpisodes` AniList (kebanyakannya Crunchyroll)
  - `externalLinks` jenis `STREAMING` (Crunchyroll, Netflix, WeTV, Tencent Video, iQIYI, dll.)
  - Channel YouTube rasmi: Muse Asia, Ani-One Asia (anime), Made By Bilibili (donghua)
- Tiada scraper, tiada torrent, tiada sumber tidak sah.

## Endpoints

| Route | Fungsi |
| --- | --- |
| `/manifest.json` | Manifest addon (7 katalog, jenis `series` + `movie`, prefix id `anilist`) |
| `/catalog/{type}/{id}.json` | Katalog (trending / popular / airing / movies × anime / donghua) |
| `/catalog/{type}/{id}/search=x.json` | Carian dalam katalog (`skip` disokong) |
| `/meta/{type}/anilist{id}.json` | Meta penuh + senarai episod |
| `/stream/{type}/anilist{id}[:1:EP].json` | Stream: pautan rasmi (`externalUrl`) |

ID: `anilist{ID}` (contoh `anilist16498`); episod: `anilist16498:1:3`.

## Jalankan lokal

```bash
node server.js          # PORT default 3000
```

Zero-dependency (Node ≥ 18, native fetch). CORS `*` diaktifkan untuk semua endpoint.

## Deployment

Dibungkus untuk ZCode Sites (stage `.zcode-site/stage/` dengan `start.sh` → `node server.js`).
Stage dah lulus `zcode-site check` (live, HTTP 200). Deploy semula selepas sign-in:

```bash
node /home/z/my-project/skills/site-deploy/scripts/zcode-site.mjs deploy .zcode-site/stage
```

URL manifest = `{site-url}/manifest.json` (Nuvio → Settings → Addons → Add Addon).

## Jalankan di PC/rangkaian tempatan (tanpa hosting)

```bash
node server.js     # PORT=3000
```

Pastikan telefon & PC dalam Wi-Fi sama, kemudian dalam Nuvio tambah addon dengan
`http://<IP-PC>:3000/manifest.json` (contoh: `http://192.168.1.5:3000/manifest.json`).
Cari IP: `hostname -I` (Linux).

## Sumber & kredit

- Data & artwork: [AniList](https://anilist.co) (API awam)
- [Muse Asia](https://www.youtube.com/c/MuseAsia), [Ani-One Asia](https://www.youtube.com/c/AniOneAsia), [Made By Bilibili](https://www.youtube.com/@MadeByBilibili) — distribusi YouTube rasmi berlesen (Asia Tenggara)
- Pautan platform berlesen diambil dari data AniList
