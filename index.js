// Zero-dependency hourly scanner for 256MB free bot hosts.
// ROLE=deals   -> free memberships / API credits / student offers
// ROLE=servers -> free servers / nodes / bot hosting
// No secrets, no API keys: public sources only, so nothing sensitive
// ever lives on an untrusted free host. Muse pulls /latest and judges.
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const ROLE = process.env.ROLE || 'servers';
const PORT = process.env.PORT || 3000;
const INTERVAL_MS = Number(process.env.INTERVAL_MS || 3600_000);

const CONFIG = {
  deals: {
    queries: ['free tier API credits', 'free AI credits', 'student discount developer', 'free membership offer'],
    pages: [
      'https://fadehost.com/docs/app-free-plan/',
      'https://hokas.net/free-hosting',
    ],
  },
  servers: {
    queries: ['free VPS hosting', 'free bot hosting', 'free server hosting no credit card'],
    pages: [
      'https://fadehost.com/docs/app-free-plan/',
      'https://hokas.net/free-hosting',
      'https://bot-hosting.net/',
    ],
  },
}[ROLE] || { queries: [], pages: [] };

const dataDir = (() => {
  for (const d of ['/data', path.join(__dirname, 'data')]) {
    try { fs.mkdirSync(d, { recursive: true }); fs.accessSync(d, fs.constants.W_OK); return d; } catch {}
  }
  return null;
})();
const stateFile = dataDir ? path.join(dataDir, `state-${ROLE}.json`) : null;

let state = { role: ROLE, startedAt: new Date().toISOString(), scans: 0, lastScanAt: null, seen: {}, pageHashes: {}, latest: [] };
try { if (stateFile && fs.existsSync(stateFile)) state = { ...state, ...JSON.parse(fs.readFileSync(stateFile, 'utf8')) }; } catch {}

function save() {
  if (!stateFile) return;
  try { fs.writeFileSync(stateFile, JSON.stringify(state).slice(0, 512_000)); } catch {}
}

async function fetchText(url, ms = 15000) {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), ms);
  try {
    const r = await fetch(url, { signal: ctrl.signal, headers: { 'user-agent': 'free-host-scanner/1.0' } });
    return { status: r.status, text: await r.text() };
  } finally { clearTimeout(t); }
}

async function scan() {
  const found = [];
  const since = Math.floor(Date.now() / 1000) - 48 * 3600;
  for (const q of CONFIG.queries) {
    try {
      const url = `https://hn.algolia.com/api/v1/search_by_date?tags=story&hitsPerPage=10&numericFilters=created_at_i>${since}&query=${encodeURIComponent(q)}`;
      const { text } = await fetchText(url);
      for (const h of (JSON.parse(text).hits || [])) {
        const id = `hn:${h.objectID}`;
        if (!state.seen[id]) {
          state.seen[id] = Date.now();
          found.push({ source: 'hn', query: q, title: h.title, url: h.url || `https://news.ycombinator.com/item?id=${h.objectID}`, at: h.created_at });
        }
      }
    } catch (e) { console.log(`[scan] query failed: ${q}: ${e.message}`); }
  }
  for (const url of CONFIG.pages) {
    try {
      const { status, text } = await fetchText(url);
      const hash = crypto.createHash('sha256').update(text).digest('hex').slice(0, 16);
      if (state.pageHashes[url] && state.pageHashes[url] !== hash) {
        found.push({ source: 'page-change', title: `Page changed (${status}): ${url}`, url, at: new Date().toISOString() });
      }
      state.pageHashes[url] = hash;
    } catch (e) { console.log(`[scan] page failed: ${url}: ${e.message}`); }
  }
  // prune seen older than 14 days, cap latest
  const cutoff = Date.now() - 14 * 86400_000;
  for (const k of Object.keys(state.seen)) if (state.seen[k] < cutoff) delete state.seen[k];
  state.latest = [...found, ...state.latest].slice(0, 100);
  state.scans += 1;
  state.lastScanAt = new Date().toISOString();
  save();
  console.log(`[scan] role=${ROLE} #${state.scans} at ${state.lastScanAt} new=${found.length}`);
  for (const f of found) console.log(`[found] ${f.title} ${f.url}`);
  return found;
}

if (process.argv.includes('--once')) {
  scan().then(() => process.exit(0)).catch(e => { console.error(e); process.exit(1); });
} else {
  const server = http.createServer((req, res) => {
    res.setHeader('content-type', 'application/json');
    if (req.url === '/latest') return res.end(JSON.stringify({ role: ROLE, lastScanAt: state.lastScanAt, scans: state.scans, latest: state.latest }));
    return res.end(JSON.stringify({ ok: true, role: ROLE, startedAt: state.startedAt, lastScanAt: state.lastScanAt, scans: state.scans }));
  });
  server.listen(PORT, () => console.log(`started role=${ROLE} port=${PORT} interval=${INTERVAL_MS}ms`));
  scan().catch(e => console.error(e));
  setInterval(() => scan().catch(e => console.error(e)), INTERVAL_MS);
}
