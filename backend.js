// 1. Core Functions Imports
const functions = require('firebase-functions');
const express = require('express');
const fetch = require('node-fetch');
const cheerio = require('cheerio');
const cors = require('cors');

const { initializeApp } = require("firebase-admin/app");

initializeApp();

// --- API KEY CONFIGURATION 
const NEWSDATA_KEY = 'pub_3673521eeb9c49e09c6aaf22f6e18296';
const MEDIASTACK_KEY = '61328ce689dbe1d2b07cca13e9ff918c';
const NEWSAPIAI_KEY = '';
const NEWSAPI_KEY = 'LEGACY_KEY_REMOVED';

// 2. Initial Setup
const app = express();


const allowedOrigins = [
    'http://127.0.0.1:5500',
    'http://localhost:5500',
    'http://127.0.0.1:5000',
    'http://localhost:5000'
];
const corsMiddleware = cors({ origin: allowedOrigins });

app.use(corsMiddleware);
app.options('*', corsMiddleware);
app.use(express.json());


const CACHE = new Map();
const CACHE_TTL = 1000 * 60 * 60;
function cacheGet(key) {
    const r = CACHE.get(key);
    if (!r) return null;
    if (Date.now() - r.ts > CACHE_TTL) { CACHE.delete(key); return null; }
    return r.val;
}
function cacheSet(key, val) { CACHE.set(key, { ts: Date.now(), val }); }


function normalizeText(s = '') { return String(s).replace(/\u2019/g, "'").replace(/[^\w\s%₹,.-]/g, ' ').replace(/\s+/g, ' ').trim().toLowerCase(); }
function tokenize(s = '') { return normalizeText(s).split(/\s+/).filter(Boolean); }
function buildTF(tokens) {
    const tf = {};
    for (const t of tokens) tf[t] = (tf[t] || 0) + 1;
    const len = tokens.length || 1;
    Object.keys(tf).forEach(k => tf[k] = tf[k] / len);
    return tf;
}
function buildIDF(docsTokens) {
    const N = docsTokens.length;
    const df = {};
    for (const tokens of docsTokens) {
        const seen = new Set();
        for (const t of tokens) if (!seen.has(t)) { df[t] = (df[t] || 0) + 1; seen.add(t); }
    }
    const idf = {};
    Object.keys(df).forEach(k => idf[k] = Math.log((N + 1) / (df[k] + 1)) + 1);
    return idf;
}
function tfidfVector(tf, idf) {
    const v = {};
    Object.keys(tf).forEach(k => v[k] = tf[k] * (idf[k] || 0.5));
    return v;
}
function cosineSim(a, b) {
    let dot = 0, na = 0, nb = 0;
    Object.keys(a).forEach(k => { dot += (a[k] || 0) * (b[k] || 0); na += (a[k] || 0) ** 2; });
    Object.keys(b).forEach(k => { nb += (b[k] || 0) ** 2; });
    if (na === 0 || nb === 0) return 0;
    return dot / (Math.sqrt(na) * Math.sqrt(nb));
}
function extractNumbers(s = '') {
    return (String(s).match(/[\d,]+(?:\.\d+)?%?|₹\s?[\d,]+|rs\.?\s?[\d,]+/gi) || []).map(x => x.replace(/[,₹\s]|rs\.?/gi, '').toLowerCase());
}


async function wikiSearchTopTitles(query, limit = 4) {
    const cacheKey = 'wiki_search_' + query;
    const cached = cacheGet(cacheKey);
    if (cached) return cached;
    const url = `https://en.wikipedia.org/w/api.php?action=query&list=search&format=json&origin=*&srsearch=${encodeURIComponent(query)}&srlimit=${limit}`;
    const res = await fetch(url);
    if (!res.ok) return [];
    const j = await res.json();
    const titles = (j.query && j.query.search || []).map(r => r.title);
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


async function newsDataSearch(query, lang = 'en', pageSize = 3) { return []; }
async function mediastackSearch(query, lang = 'en', limit = 3) { return []; }
async function newsApiAiSearch(query, lang = 'en', limit = 3) { return []; }


async function snopesSearch(query) {
    const cacheKey = 'snopes_' + query;
    const cached = cacheGet(cacheKey);
    if (cached) return cached;
    try {
        const url = `https://www.snopes.com/?s=${encodeURIComponent(query)}`;
        const r = await fetch(url, { headers: { 'User-Agent': 'Mozilla/5.0 (SafeClick Demo)' } });
        if (!r.ok) return [];
        const html = await r.text();
        const $ = cheerio.load(html);
        const results = [];
        $('article .search-results__content').each((i, el) => {
            const a = $(el).find('a').first();
            const title = a.text().trim();
            const href = a.attr('href');
            const excerpt = $(el).find('.search-results__excerpt').text().trim();
            if (href) results.push({ source: 'Snopes', title, url: href, extract: excerpt });
        });
        cacheSet(cacheKey, results);
        return results;
    } catch (e) {
        console.warn('snopesSearch error (Scraper failed)', e);
        return [];
    }
}
async function altNewsSearch(query) {
    const cacheKey = 'altnews_' + query;
    const cached = cacheGet(cacheKey);
    if (cached) return cached;
    try {
        const url = `https://www.altnews.in/?s=${encodeURIComponent(query)}`;
        const r = await fetch(url, { headers: { 'User-Agent': 'Mozilla/5.0 (SafeClick Demo)' } });
        if (!r.ok) return [];
        const html = await r.text();
        const $ = cheerio.load(html);
        const res = [];
        $('.archive-entry .entry-title a').each((i, el) => {
            const a = $(el);
            res.push({ source: 'AltNews', title: a.text().trim(), url: a.attr('href'), extract: '' });
        });
        cacheSet(cacheKey, res);
        return res;
    } catch (e) {
        console.warn('altnewsSearch error (Scraper failed)', e);
        return [];
    }
}


async function aggregateEvidence(statement, lang) {
    const cacheKey = 'agg_' + statement + '_' + lang;
    const cached = cacheGet(cacheKey);
    if (cached) return cached;

    const candidates = [];

    
    const wikiTitles = await wikiSearchTopTitles(statement, 4);
    for (const t of wikiTitles) {
        const ex = await wikiGetExtract(t);
        if (ex && ex.extract && ex.extract.length > 20) candidates.push({ source: 'Wikipedia', title: ex.title, url: ex.url, extract: ex.extract });
    }

    
    candidates.push(...await newsDataSearch(statement, lang));
    candidates.push(...await mediastackSearch(statement, lang));
    candidates.push(...await newsApiAiSearch(statement, lang));

    
    candidates.push(...await snopesSearch(statement));
    candidates.push(...await altNewsSearch(statement));

    
    const statementTokens = tokenize(statement);
    const docsTokens = candidates.map(c => tokenize(c.extract || c.title || ''));
    const allDocs = [statementTokens, ...docsTokens];
    const tfs = allDocs.map(buildTF);
    const idf = buildIDF(allDocs);
    const statementVec = tfidfVector(tfs[0], idf);

    const scoredAggregated = [];
    for (let i = 0; i < candidates.length; i++) {
        const u = candidates[i];
        const docVec = tfidfVector(tfs[i + 1], idf);
        const sim = cosineSim(statementVec, docVec);

        
        let baseScore = (u.source === 'Wikipedia' || u.source === 'Snopes') ? 85 : 60;
        let score = Math.round((sim * 0.4 + (baseScore / 100) * 0.6) * 100);

        
        const contradiction = /no evidence|not a|not|debunked|disputed|false|incorrect|no proof|contradict/i.test((u.extract || '').toLowerCase());
        if (contradiction) score = Math.max(0, score - 40);

        scoredAggregated.push({ source: u.source, title: u.title || u.url, url: u.url, extract: u.extract || '', sim, score });
    }

    scoredAggregated.sort((a, b) => b.score - a.score);
    const best = scoredAggregated[0] || null;

    const fallback = heuristicFallbackAnalyze(statement);
    const finalScore = best ? best.score : fallback.safetyScore;

    let risk = 'Critical';
    if (finalScore >= 90) risk = 'Low';
    else if (finalScore >= 70) risk = 'Medium';
    else if (finalScore >= 35) risk = 'High';

    const breakdown = [];
    if (best) {
        breakdown.push(`Best source: ${best.source} — ${best.title}`);
        breakdown.push(`Semantic match strength: ${(best.sim * 100).toFixed(0)}%`);
        if (best.source === 'Wikipedia') breakdown.push('Factual confirmation from Wikipedia.');
    } else {
        breakdown.push(`Fallback analysis: ${fallback.explanation}`);
    }

    const out = { finalScore, risk, breakdown, aggregated: scoredAggregated, fallback: null };
    cacheSet('agg_' + statement, out);
    return out;
}

// --- HEURISTIC FALLBACK 
function heuristicFallbackAnalyze(text) {
    const lower = text.toLowerCase();
    const threats = [];
    let score = 78;
    if (/\b(now|immediately|urgent|act now|click here)\b/i.test(lower)) { threats.push('Urgency'); score -= 22; }
    if (/\b(bit\.ly|tinyurl|t\.co)\b/i.test(lower)) { threats.push('Shortened link'); score -= 22; }
    return { safetyScore: Math.max(0, score), riskLevel: score >= 80 ? 'Low' : score >= 50 ? 'Medium' : 'High', threatsDetected: threats, explanation: threats.length ? ('Detected: ' + threats.join(',')) : 'No flags' };
}


app.post('/', async (req, res) => {
    try {
        const text = (req.body && req.body.text) ? String(req.body.text).trim() : '';
        const lang = (req.body && req.body.lang) ? String(req.body.lang).trim() : 'auto';

        if (!text) return res.status(400).json({ error: 'text required' });

        const agg = await aggregateEvidence(text, lang);

        return res.json(agg);

    } catch (e) {
        console.error('VERIFY_ERROR (Uncaught exception in route logic):', e);
        return res.status(500).json({ error: 'Internal Server Error', detail: String(e) });
    }
});

// --- CLOUD FUNCTION EXPORT ---
exports.verifyApi = functions.https.onRequest(app);
