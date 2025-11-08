const express = require('express');
const fetch = (...args) => import('node-fetch').then(m=>m.default(...args));
const cheerio = require('cheerio');
const cors = require('cors');

const app = express();
app.use(express.json());
app.use(cors());
const PORT = process.env.PORT || 3000;
const NEWSAPI_KEY = process.env.NEWSAPI_KEY || ''; // optional

const CACHE = new Map();
const CACHE_TTL = 1000 * 60 * 60;

function cacheGet(key) {
  const r = CACHE.get(key);
  if (!r) return null;
  if (Date.now() - r.ts > CACHE_TTL) { CACHE.delete(key); return null; }
  return r.val;
}
function cacheSet(key, val) { CACHE.set(key, { ts: Date.now(), val }); }

function normalizeText(s='') {
  return String(s).replace(/\u2019/g,"'").replace(/[^\w\s%₹,.-]/g,' ').replace(/\s+/g,' ').trim().toLowerCase();
}
function tokenize(s='') { return normalizeText(s).split(/\s+/).filter(Boolean); }
function buildTF(tokens) {
  const tf = {};
  for (const t of tokens) tf[t] = (tf[t]||0) + 1;
  const len = tokens.length || 1;
  Object.keys(tf).forEach(k=>tf[k] = tf[k]/len);
  return tf;
}
function buildIDF(docsTokens) {
  const N = docsTokens.length;
  const df = {};
  for (const tokens of docsTokens) {
    const seen = new Set();
    for (const t of tokens) if (!seen.has(t)) { df[t] = (df[t]||0)+1; seen.add(t); }
  }
  const idf = {};
  Object.keys(df).forEach(k => idf[k] = Math.log((N+1)/(df[k]+1))+1);
  return idf;
}
function tfidfVector(tf, idf) {
  const v = {};
  Object.keys(tf).forEach(k => v[k] = tf[k] * (idf[k]||0.5));
  return v;
}
function cosineSim(a,b) {
  let dot=0, na=0, nb=0;
  Object.keys(a).forEach(k=>{ dot += (a[k]||0)*(b[k]||0); na += (a[k]||0)**2; });
  Object.keys(b).forEach(k=>{ nb += (b[k]||0)**2; });
  if (na===0 || nb===0) return 0;
  return dot / (Math.sqrt(na)*Math.sqrt(nb));
}
function extractNumbers(s='') {
  return (String(s).match(/[\d,]+(?:\.\d+)?%?|₹\s?[\d,]+|rs\.?\s?[\d,]+/gi) || []).map(x => x.replace(/[,₹\s]|rs\.?/gi,'').toLowerCase());
}

// Wikipedia helpers
async function wikiSearchTopTitles(query, limit=4) {
  const cacheKey = 'wiki_search_' + query;
  const cached = cacheGet(cacheKey);
  if (cached) return cached;
  const url = `https://en.wikipedia.org/w/api.php?action=query&format=json&prop=extracts&exintro=1&explaintext=1&redirects=1&titles=${encodeURIComponent(title)}`;

  const res = await fetch(url);
  if (!res.ok) return [];
  const j = await res.json();
  const titles = (j.query && j.query.search || []).map(r=>r.title);
  cacheSet(cacheKey, titles);
  return titles;
}
async function wikiGetExtract(title) {
  const cacheKey = 'wiki_extract_' + title;
  const cached = cacheGet(cacheKey);
  if (cached) return cached;
  const url = `https://en.wikipedia.org/w/api.php?action=query&format=json&origin=*&prop=extracts&exintro&explaintext&redirects=1&titles=${encodeURIComponent(title)}`;
  const r = await fetch(url);
  if (!r.ok) return null;
  const j = await r.json();
  if (!j.query || !j.query.pages) return null;
  const pages = j.query.pages; const pid = Object.keys(pages)[0];
  if (!pid || pid === '-1') return null;
  const p = pages[pid];
  const obj = { title: p.title, extract: p.extract || '', url: `https://en.wikipedia.org/?curid=${pid}` };
  cacheSet(cacheKey, obj);
  return obj;
}

// NewsAPI
async function newsApiSearch(query, pageSize=5) {
  if (!NEWSAPI_KEY) return [];
  const cacheKey = 'newsapi_' + query;
  const cached = cacheGet(cacheKey);
  if (cached) return cached;
  const url = `https://newsapi.org/v2/everything?q=${encodeURIComponent(query)}&pageSize=${pageSize}&language=en&sortBy=relevancy&apiKey=${NEWSAPI_KEY}`;
  const r = await fetch(url);
  if (!r.ok) return [];
  const j = await r.json();
  const items = (j.articles || []).map(a => ({ title: a.title, url: a.url, extract: (a.description||'') + ' ' + (a.content||'') }));
  cacheSet(cacheKey, items);
  return items;
}

// Snopes
async function snopesSearch(query) {
  const cacheKey = 'snopes_' + query;
  const cached = cacheGet(cacheKey);
  if (cached) return cached;
  try {
    const url = `https://www.snopes.com/?s=${encodeURIComponent(query)}`;
    const r = await fetch(url, { headers: { 'User-Agent': 'Mozilla/5.0 (SafeClick Demo)' }});
    if (!r.ok) return [];
    const html = await r.text();
    const $ = cheerio.load(html);
    const results = [];
    $('article .search-results__content').each((i, el) => {
      const a = $(el).find('a').first();
      const title = a.text().trim();
      const href = a.attr('href');
      const excerpt = $(el).find('.search-results__excerpt').text().trim();
      if (href) results.push({ title, url: href, extract: excerpt });
    });
    cacheSet(cacheKey, results);
    return results;
  } catch (e) {
    console.warn('snopesSearch error', e);
    return [];
  }
}

// AltNews
async function altNewsSearch(query) {
  const cacheKey = 'altnews_' + query;
  const cached = cacheGet(cacheKey);
  if (cached) return cached;
  try {
    const url = `https://www.altnews.in/?s=${encodeURIComponent(query)}`;
    const r = await fetch(url, { headers: { 'User-Agent': 'Mozilla/5.0 (SafeClick Demo)' }});
    if (!r.ok) return [];
    const html = await r.text();
    const $ = cheerio.load(html);
    const res = [];
    $('.archive-entry .entry-title a').each((i, el) => {
      const a = $(el);
      res.push({ title: a.text().trim(), url: a.attr('href'), extract: '' });
    });
    cacheSet(cacheKey, res);
    return res;
  } catch (e) {
    console.warn('altnewsSearch error', e);
    return [];
  }
}

// Aggregate evidence
async function aggregateEvidence(statement) {
  const cacheKey = 'agg_' + statement;
  const cached = cacheGet(cacheKey);
  if (cached) return cached;

  const candidates = [];

  const wikiTitles = await wikiSearchTopTitles(statement, 4);
  for (const t of wikiTitles) {
    const ex = await wikiGetExtract(t);
    if (ex && ex.extract && ex.extract.length>20) candidates.push({ source: 'Wikipedia', title: ex.title, url: ex.url, extract: ex.extract });
  }

  const newsItems = await newsApiSearch(statement, 6);
  for (const n of newsItems) candidates.push({ source: 'News', title: n.title, url: n.url, extract: n.extract });

  const snopes = await snopesSearch(statement);
  for (const s of snopes) candidates.push({ source: 'Snopes', title: s.title, url: s.url, extract: s.extract });

  const alt = await altNewsSearch(statement);
  for (const s of alt) candidates.push({ source: 'AltNews', title: s.title, url: s.url, extract: s.extract });

  const seen = new Set();
  const unique = [];
  for (const c of candidates) {
    if (!c.url) continue;
    if (seen.has(c.url)) continue;
    seen.add(c.url);
    unique.push(c);
  }

  const statementTokens = tokenize(statement);
  const docsTokens = unique.map(u => tokenize(u.extract || u.title || ''));
  const allDocs = [statementTokens, ...docsTokens];
  const tfs = allDocs.map(buildTF);
  const idf = buildIDF(allDocs);
  const statementVec = tfidfVector(tfs[0], idf);

  const aggregated = [];
  for (let i=0;i<unique.length;i++) {
    const u = unique[i];
    const docVec = tfidfVector(tfs[i+1], idf);
    const sim = cosineSim(statementVec, docVec);
    const predMatch = (function(){
      const m = statement.match(/^(.*?)\b(is|are|was|were|became|served as|serves as|is the|was the|was elected as|elected as)\b(.*)$/i);
      const predicate = m ? normalizeText(m[3] || '') : normalizeText(statement);
      const cleanedPred = predicate.split(/\s+/).slice(0,12).join(' ').trim();
      return cleanedPred && (u.extract||'').toLowerCase().includes(cleanedPred);
    })();
    const stmtNums = extractNumbers(statement);
    const extNums = extractNumbers(u.extract || '');
    let numericMatch = false;
    if (stmtNums.length && extNums.length) for (const sn of stmtNums) if (extNums.includes(sn)) numericMatch = true;
    const contradiction = /no evidence|not a|not|debunked|disputed|false|incorrect|no proof|contradict/i.test((u.extract||'').toLowerCase());
    let score = Math.round((sim * 0.6 + (predMatch?0.25:0) + (numericMatch?0.15:0)) * 100);
    if (contradiction) score = Math.max(0, score - 40);
    aggregated.push({ source: u.source, title: u.title||u.url, url: u.url, extract: u.extract||'', sim, predMatch, numericMatch, contradiction, score });
  }

  aggregated.sort((a,b)=>b.score - a.score);
  const best = aggregated[0] || null;
  const finalScore = best ? best.score : 0;
  let risk = 'Critical';
  if (finalScore >= 95) risk = 'Low';
  else if (finalScore >= 70) risk = 'Medium';
  else if (finalScore >= 35) risk = 'High';
  const breakdown = [];
  if (best) {
    breakdown.push(`Best source: ${best.source} — ${best.title}`);
    breakdown.push(`Semantic match: ${(best.sim*100).toFixed(0)}%`);
    if (best.predMatch) breakdown.push('Exact predicate match found in source');
    if (best.numericMatch) breakdown.push('Numeric values matched');
    if (best.contradiction) breakdown.push('Source contains contradiction / debunking language');
  } else {
    breakdown.push('No web evidence found; using heuristic fallback');
  }

  const out = { finalScore, risk, breakdown, aggregated, fallback: null };
  cacheSet('agg_' + statement, out);
  return out;
}

function heuristicFallbackAnalyze(text) {
  const lower = text.toLowerCase();
  const threats = [];
  let score = 78;
  if (/\b(now|immediately|urgent|act now|click here)\b/i.test(lower)){ threats.push('Urgency'); score -= 22; }
  if (/\b(bit\.ly|tinyurl|t\.co)\b/i.test(lower)){ threats.push('Shortened link'); score -= 22; }
  return { safetyScore: Math.max(0,score), riskLevel: score>=80?'Low':score>=50?'Medium':'High', threatsDetected: threats, explanation: threats.length?('Detected: '+threats.join(',')):'No flags' };
}

app.post('/api/verify', async (req, res) => {
  try {
    const text = (req.body && req.body.text) ? String(req.body.text).trim() : '';
    if (!text) return res.status(400).json({ error: 'text required' });

    const agg = await aggregateEvidence(text);
    if (agg && agg.aggregated && agg.aggregated.length) return res.json(agg);

    const fallback = heuristicFallbackAnalyze(text);
    return res.json({ finalScore: fallback.safetyScore, risk: fallback.riskLevel, breakdown: [fallback.explanation], aggregated: [], fallback });
  } catch (e) {
    console.error('verify error', e);
    return res.status(500).json({ error: 'internal error', detail: String(e) });
  }
});

app.listen(PORT, ()=>console.log(`SafeClick aggregator listening on ${PORT} (NEWSAPI_KEY=${!!NEWSAPI_KEY})`));
