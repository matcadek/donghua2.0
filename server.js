// Nuvio / Stremio addon: Anime & Donghua — sumber rasmi (legal) sahaja
// Metadata: AniList GraphQL (api.anilist.co). Stream: pautan rasmi berlesen
// (Crunchyroll per-episode dari AniList streamingEpisodes, platform STREAMING
// links, dan channel YouTube rasmi Muse Asia / Ani-One Asia / Made By Bilibili).
// Zero-dependency Node HTTP server (node >= 18, native fetch).

import http from 'node:http';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.PORT || 3000);
const HOST = process.env.HOST || '0.0.0.0';

const ANILIST = 'https://graphql.anilist.co';
const ADDON_ID = 'community.anime-donghua-official';
const VERSION = '1.0.0';

const OFFICIAL_CHANNELS = {
  anime: [
    { site: 'Muse Asia', url: 'https://www.youtube.com/c/MuseAsia' },
    { site: 'Ani-One Asia', url: 'https://www.youtube.com/c/AniOneAsia' },
  ],
  donghua: [{ site: 'Made By Bilibili', url: 'https://www.youtube.com/@MadeByBilibili' }],
};

// ---------- kecil util ----------

const cache = new Map(); // key -> { exp, val }
const TTL = { catalog: 6 * 3600e3, meta: 3600e3, stream: 30 * 60e3 };
cache.getOr = (key, ttl, fn) => {
  const hit = cache.get(key);
  const now = Date.now();
  if (hit && hit.exp > now) return hit.val;
  const p = Promise.resolve(fn()).then(
    (val) => (cache.set(key, { exp: Date.now() + ttl, val }), val),
    (err) => { cache.delete(key); throw err; },
  );
  cache.set(key, { exp: now + ttl, val: p }); // dedupe in-flight
  p.catch(() => {});
  return p;
};

// AniList: 90 req/min max — jarangkan (300ms) & retry pada 429
let gqlChain = Promise.resolve();
function gql(query, variables) {
  const run = gqlChain
    .then(() => new Promise((r) => setTimeout(r, 300)))
    .then(() => postGql(query, variables, 0));
  gqlChain = run.catch(() => {});
  return run;
}
function postGql(query, variables, attempt) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 9000);
  return fetch(ANILIST, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify({ query, variables }),
    signal: ctrl.signal,
  })
    .then(async (res) => {
      if (res.status === 429 || res.status === 500) {
        if (attempt >= 2) return { data: null };
        await new Promise((r) => setTimeout(r, res.status === 429 ? 3000 : 1200));
        return postGql(query, variables, attempt + 1);
      }
      const json = await res.json().catch(() => ({}));
      if (json.errors) console.error('AniList errors:', JSON.stringify(json.errors).slice(0, 300));
      return json;
    })
    .catch((err) => {
      if (attempt >= 2) { console.error('AniList fetch failed:', String(err).slice(0, 200)); return { data: null }; }
      return postGql(query, variables, attempt + 1);
    })
    .finally(() => clearTimeout(timer));
}

function stripHtml(s) {
  if (!s) return '';
  return s
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/?(b|i|strong|em)>/gi, '')
    .replace(/<[^>]*>/g, '')
    .replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&#039;/g, "'")
    .replace(/&apos;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>')
    .replace(/&hellip;/g, '…').replace(/&mdash;/g, '—').replace(/&nbsp;/g, ' ')
    .trim();
}
const title = (m) => m.title.english || m.title.romaji || m.title.native || 'Tanpa tajuk';
const ytSearch = (q) => 'https://www.youtube.com/results?search_query=' + encodeURIComponent(q);

// ---------- AniList pertanyaan ----------

const CATALOGS = {
  'anime-trending':   { type: 'series', donghua: false, movie: false, sort: 'TRENDING_DESC' },
  'anime-popular':    { type: 'series', donghua: false, movie: false, sort: 'POPULARITY_DESC' },
  'anime-airing':     { type: 'series', donghua: false, movie: false, sort: 'POPULARITY_DESC', releasing: true },
  'anime-movies':     { type: 'movie',  donghua: false, movie: true,  sort: 'POPULARITY_DESC' },
  'donghua-trending': { type: 'series', donghua: true,  movie: false, sort: 'TRENDING_DESC' },
  'donghua-popular':  { type: 'series', donghua: true,  movie: false, sort: 'POPULARITY_DESC' },
  'donghua-movies':   { type: 'movie',  donghua: true,  movie: true,  sort: 'POPULARITY_DESC' },
};

const PAGE_QUERY = `query ($page: Int, $perPage: Int, $sort: [MediaSort], $search: String,
  $country: CountryCode, $format: MediaFormat, $status: MediaStatus) {
  Page(page: $page, perPage: $perPage) {
    media(type: ANIME, isAdult: false, sort: $sort, search: $search,
      countryOfOrigin: $country, format: $format, status: $status) {
      id title { romaji english } coverImage { extraLarge } bannerImage
      description(asHtml: false) episodes duration averageScore format
      countryOfOrigin startDate { year } genres status
    }
  }
}`;

const META_QUERY = `query ($id: Int) {
  Media(id: $id, type: ANIME) {
    id title { romaji english native } coverImage { extraLarge } bannerImage
    description(asHtml: false) episodes duration averageScore format countryOfOrigin
    genres status startDate { year month day } endDate { year }
    studios(isMain: true) { nodes { name } }
    externalLinks { site url type }
    streamingEpisodes { title url site thumbnail }
  }
}`;

async function fetchCatalogPage(cfg, search, skip) {
  const perPage = 24;
  const page = Math.floor((skip || 0) / perPage) + 1;
  const vars = { page, perPage, sort: search ? ['SEARCH_MATCH'] : [cfg.sort] };
  if (search) vars.search = search;
  if (cfg.donghua) vars.country = 'CN';
  if (cfg.movie) vars.format = 'MOVIE';
  if (cfg.releasing && !search) vars.status = 'RELEASING';
  const json = await gql(PAGE_QUERY, vars);
  const media = json?.data?.Page?.media || [];
  return media.map((m) => ({
    id: 'anilist' + m.id,
    type: cfg.movie ? 'movie' : 'series',
    name: title(m),
    poster: m.coverImage?.extraLarge || undefined,
    description: stripHtml(m.description).slice(0, 400),
    releaseInfo: m.startDate?.year ? String(m.startDate.year) : undefined,
    imdbRating: m.averageScore ? (m.averageScore / 10).toFixed(1) : undefined,
    genres: (m.genres || []).slice(0, 3),
  }));
}

async function fetchMeta(mediaId) {
  const json = await gql(META_QUERY, { id: mediaId });
  const m = json?.data?.Media;
  if (!m) return null;
  const desc = stripHtml(m.description);
  const start = m.startDate;
  const released = start?.year ? `${start.year}-${String(start.month || 1).padStart(2, '0')}-${String(start.day || 1).padStart(2, '0')}` : undefined;

  // Episod: guna streamingEpisodes bila ada (parsing nombor episod), else 1..episodes
  const seMap = new Map();
  for (const se of m.streamingEpisodes || []) {
    const mt = (se.title || '').match(/Episode\s+(\d+)/i);
    if (mt) seMap.set(Number(mt[1]), se);
  }
  const count = m.episodes || seMap.size || 1;
  const videos = [];
  const isMovie = m.format === 'MOVIE';
  if (!isMovie) {
    for (let n = 1; n <= Math.min(count, 500); n++) {
      const se = seMap.get(n);
      videos.push({
        id: `anilist${m.id}:1:${n}`,
        title: se ? stripHtml(se.title).slice(0, 120) : `Episod ${n}`,
        season: 1,
        episode: n,
        thumbnail: se?.thumbnail || undefined,
        released: n === 1 && released ? released : undefined,
      });
    }
  }

  const meta = {
    id: 'anilist' + m.id,
    type: isMovie ? 'movie' : 'series',
    name: title(m),
    aka: [m.title.romaji, m.title.native].filter(Boolean),
    poster: m.coverImage?.extraLarge || undefined,
    background: m.bannerImage || undefined,
    description: desc,
    releaseInfo: released ? String(start.year) : undefined,
    imdbRating: m.averageScore ? (m.averageScore / 10).toFixed(1) : undefined,
    genres: m.genres || [],
    runtime: m.duration ? `${m.duration} min` : undefined,
    status: m.status,
    country: m.countryOfOrigin,
    studio: m.studios?.nodes?.[0]?.name,
  };
  if (!isMovie) meta.videos = videos;
  meta.links = (m.externalLinks || []).filter((l) => l.type === 'STREAMING').map((l) => ({ site: l.site, url: l.url }));
  // Pautan episod spesifik (cth. Crunchyroll) — field dalaman, ditapis sebelum dihantar ke client
  meta._episodeLinks = [];
  for (const se of m.streamingEpisodes || []) {
    const mt = (se.title || '').match(/Episode\s+(\d+)/i);
    if (mt && se.url) meta._episodeLinks.push({ ep: Number(mt[1]), site: se.site || 'Streaming rasmi', url: se.url });
  }
  meta.officialChannels = OFFICIAL_CHANNELS[m.countryOfOrigin === 'CN' ? 'donghua' : 'anime'];
  return meta;
}

function buildStreams(meta, epNum) {
  const streams = [];
  const label = epNum ? `Episod ${epNum}` : 'Filem';

  // 1) Link episod spesifik dari AniList streamingEpisodes (cth. Crunchyroll)
  const epLinks = (meta._episodeLinks || []).filter((l) => !epNum || l.ep === epNum);
  for (const s of epLinks) {
    streams.push({
      name: `${s.site} • ${label} (rasmi)`,
      title: `${s.site} — ${meta.name} ${label}`,
      externalUrl: s.url,
      description: `Pautan episod rasmi berlesen di ${s.site}. Buka untuk tonton secara sah.`,
    });
  }

  // 2) Platform streaming rasmi (AniList externalLinks, type STREAMING)
  const seen = new Set();
  for (const l of meta.links || []) {
    if (seen.has(l.site)) continue;
    seen.add(l.site);
    streams.push({
      name: `${l.site} (rasmi)`,
      title: `${meta.name} — halaman rasmi di ${l.site}`,
      externalUrl: l.url,
      description: `Halaman siri rasmi pada platform berlesen ${l.site}.`,
    });
  }

  // 3) Channel YouTube rasmi (free & berlesen untuk sebahagian tajuk, Asia Tenggara)
  for (const ch of meta.officialChannels || []) {
    streams.push({
      name: `YouTube: ${ch.site} (rasmi)`,
      title: `Cari "${meta.name}${epNum ? ' ' + label : ''}" di channel ${ch.site}`,
      externalUrl: ytSearch(`${ch.site} ${meta.name} ${epNum ? 'episode ' + epNum : 'full'}`),
      description: `${ch.site} ialah distributer rasmi berlesen. Episod penuh percuma tersedia untuk sebahagian tajuk di rantau Asia Tenggara.`,
    });
  }

  for (const s of streams) s.behaviorHints = { notWebReady: true };
  return streams.slice(0, 12);
}

// ---------- routing ----------

function baseOf(req) {
  const proto = req.headers['x-forwarded-proto'] || 'http';
  const host = req.headers['x-forwarded-host'] || req.headers.host || 'localhost';
  return `${proto}://${host}`;
}

function manifest(req) {
  const base = baseOf(req);
  return {
    id: ADDON_ID,
    version: VERSION,
    name: 'Anime & Donghua • Sumber Rasmi',
    description:
      'Katalog anime & donghua berpandukan AniList. Stream: pautan rasmi berlesen sahaja — ' +
      'episod Crunchyroll, platform streaming berlesen, dan channel YouTube rasmi ' +
      '(Muse Asia, Ani-One Asia, Made By Bilibili). Tiada sumber cetak rompak.',
    logo: `${base}/logo.svg`,
    background: `${base}/bg.svg`,
    resources: ['catalog', 'meta', 'stream'],
    types: ['series', 'movie'],
    idPrefixes: ['anilist'],
    catalogs: Object.entries(CATALOGS).map(([id, cfg]) => ({
      id,
      name: cfg.movie
        ? (cfg.donghua ? 'Donghua Filem' : 'Anime Filem')
        : id.endsWith('trending') ? (cfg.donghua ? 'Donghua Trending' : 'Anime Trending')
        : id.endsWith('airing') ? 'Anime Sedang Tayang'
        : (cfg.donghua ? 'Donghua Paling Popular' : 'Anime Paling Popular'),
      type: cfg.movie ? 'movie' : 'series',
      extra: [{ name: 'search', isRequired: false }, { name: 'skip', isRequired: false }],
    })),
    behaviorHints: { configurable: false },
  };
}

async function handle(req, res, pathname) {
  // CORS untuk semua response (wajib untuk protocol Stremio)
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Headers', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, OPTIONS');
  if (req.method === 'OPTIONS') { res.writeHead(204); res.end(); return; }

  const base = baseOf(req);

  if (pathname === '/' || pathname === '/index.html') {
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end(landing(base));
    return;
  }
  if (pathname === '/logo.svg') return sendFile(res, 'logo.svg', 'image/svg+xml');
  if (pathname === '/bg.svg') return sendFile(res, 'bg.svg', 'image/svg+xml');

  if (pathname === '/manifest.json') {
    return sendJson(res, manifest(req));
  }

  const m = pathname.match(/^\/(catalog|meta|stream)\/(series|movie)\/(.+)\.json$/);
  if (!m) return sendJson(res, { error: 'not found' }, 404);
  const [, resource, type, tail] = m;

  try {
    if (resource === 'catalog') {
      const [catalogId, extraStr] = tail.split('/');
      const cfg = CATALOGS[catalogId];
      if (!cfg || cfg.type !== type) return sendJson(res, { metas: [] });
      const extra = new URLSearchParams(extraStr || '');
      const search = (extra.get('search') || '').trim();
      const skip = Math.max(0, parseInt(extra.get('skip') || '0', 10) || 0);
      const metas = await cache.getOr(
        `cat:${catalogId}:${search}:${skip}`, TTL.catalog,
        () => fetchCatalogPage(cfg, search, skip),
      );
      return sendJson(res, { metas });
    }

    if (resource === 'meta') {
      const idm = tail.match(/^anilist(\d+)$/);
      if (!idm) return sendJson(res, { meta: null }, 404);
      const meta = await cache.getOr(`meta:${idm[1]}`, TTL.meta, () => fetchMeta(Number(idm[1])));
      if (!meta) return sendJson(res, { meta: null }, 404);
      const publicMeta = { ...meta };
      delete publicMeta._episodeLinks; // field dalaman
      return sendJson(res, { meta: publicMeta });
    }

    if (resource === 'stream') {
      // movie: anilist123  |  series: anilist123:1:5
      const sm = tail.match(/^anilist(\d+)(?::(\d+):(\d+))?$/);
      if (!sm) return sendJson(res, { streams: [] });
      const mediaId = Number(sm[1]);
      const epNum = sm[3] ? Number(sm[3]) : null;
      const isMovieReq = type === 'movie';
      const streams = await cache.getOr(`str:${mediaId}:${epNum || 'mv'}`, TTL.stream, async () => {
        const meta = await cache.getOr(`meta:${mediaId}`, TTL.meta, () => fetchMeta(mediaId));
        if (!meta) return [];
        if (isMovieReq !== (meta.type === 'movie')) return [];
        return buildStreams(meta, isMovieReq ? null : epNum);
      });
      return sendJson(res, { streams });
    }
  } catch (err) {
    console.error('handler error', pathname, String(err).slice(0, 300));
    return sendJson(res, resource === 'catalog' ? { metas: [] } : resource === 'stream' ? { streams: [] } : { meta: null });
  }
  return sendJson(res, { error: 'not found' }, 404);
}

function sendJson(res, obj, code = 200) {
  const body = JSON.stringify(obj);
  res.writeHead(code, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'public, max-age=300',
  });
  res.end(body);
}
function sendFile(res, name, mime) {
  try {
    const body = readFileSync(path.join(__dirname, name));
    res.writeHead(200, { 'Content-Type': mime, 'Cache-Control': 'public, max-age=86400' });
    res.end(body);
  } catch { res.writeHead(404); res.end(); }
}

// streamingEpisodes link per-episode diisi dalam fetchMeta (meta._episodeLinks)

// ---------- landing page ----------

let landingHtml;
function landing(base) {
  if (!landingHtml) {
    try { landingHtml = readFileSync(path.join(__dirname, 'landing.html'), 'utf8'); }
    catch { landingHtml = '<h1>Addon Anime & Donghua</h1>'; }
  }
  return landingHtml.replaceAll('{{MANIFEST_URL}}', `${base}/manifest.json`);
}

const server = http.createServer((req, res) => {
  let pathname;
  try { pathname = decodeURIComponent(new URL(req.url, baseOf(req)).pathname); }
  catch { res.writeHead(400); res.end(); return; }
  handle(req, res, pathname).catch((err) => {
    console.error('fatal', String(err).slice(0, 300));
    try { sendJson(res, { error: 'internal' }, 500); } catch {}
  });
});
server.listen(PORT, HOST, () => console.log(`Addon listening on http://${HOST}:${PORT}`));
