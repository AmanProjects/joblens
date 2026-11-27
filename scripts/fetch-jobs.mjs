#!/usr/bin/env node
// Collects openings from public job APIs, scores them against
// config/profile.json, and writes data/jobs.json for the web app.
// No dependencies; needs Node 20+. Run: node scripts/fetch-jobs.mjs

import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { compileProfile, scoreJob, titleLooksRelevant, tierOf, isExcludedTitle } from './lib/score.mjs';
// Every source below is run by the employer itself (its applicant-tracking
// board or official careers API), so each link goes to the employer's posting.

const ROOT = new URL('..', import.meta.url);
const OUT = new URL('data/jobs.json', ROOT);
const UA = 'Mozilla/5.0 (compatible; JobLens/1.0; personal job tracker)';
const TIMEOUT_MS = 25000;
const DAY = 86400000;

const profile = JSON.parse(await readFile(new URL('config/profile.json', ROOT), 'utf8'));
const sources = JSON.parse(await readFile(new URL('config/sources.json', ROOT), 'utf8'));
const cp = compileProfile(profile);
const QUERIES = profile.searchQueries;
// Workday throttles cloud IPs hard, so it gets few, slow requests: three broad
// searches per tenant, descriptions only for the strongest titles, one tenant at a time.
const WORKDAY_QUERIES = ['writer documentation', 'content', 'learning'];
const WORKDAY_GAP_MS = 3000;
const WORKDAY_DETAILS = 6;
let workdayBlockedStreak = 0;
const BROWSER_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0 Safari/537.36';

// Each source counts how many postings it looked at, so the Sources tab can
// tell "responded but nothing relevant" apart from "returned nothing at all".
import { AsyncLocalStorage } from 'node:async_hooks';
const counter = new AsyncLocalStorage();
const scanned = (arr) => {
  const c = counter.getStore();
  if (c && Array.isArray(arr)) {
    c.n += arr.length;
    for (const x of arr) if (c.samples.length < 4) { const t = x?.title || x?.text || x?.name || x?.Title || x?.position || x?.jobTitle; if (t) c.samples.push(t); }
  }
};

// ---------- helpers ----------

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Retries rate limits (429) and transient 5xx with backoff, honouring Retry-After.
async function http(url, opts = {}) {
  for (let attempt = 0; ; attempt++) {
    try {
      return await httpOnce(url, opts);
    } catch (e) {
      const retryable = e.status === 429 || e.status >= 500 || e.name === 'AbortError';
      if (!retryable || attempt >= 3) throw e;
      await sleep(Math.max(e.retryAfter || 0, 2500 * 2 ** attempt) + Math.random() * 1000);
    }
  }
}

async function httpOnce(url, { method = 'GET', body, headers = {}, type = 'json' } = {}) {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), TIMEOUT_MS);
  try {
    const res = await fetch(url, {
      method,
      signal: ctrl.signal,
      headers: { 'User-Agent': UA, Accept: 'application/json', ...(body ? { 'Content-Type': 'application/json' } : {}), ...headers },
      body: body ? JSON.stringify(body) : undefined,
    });
    if (!res.ok) {
      const err = new Error(`HTTP ${res.status}`);
      err.status = res.status;
      err.retryAfter = Number(res.headers.get('retry-after')) * 1000 || 0;
      throw err;
    }
    return type === 'json' ? await res.json() : await res.text();
  } finally {
    clearTimeout(t);
  }
}

const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', '#39': "'" };
function decode(s) {
  return String(s || '').replace(/&(#x?[0-9a-f]+|\w+);/gi, (m, e) => {
    if (e[0] === '#') {
      const n = e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      return Number.isFinite(n) ? String.fromCodePoint(n) : m;
    }
    return ENTITIES[e.toLowerCase()] ?? m;
  });
}
function plain(html) {
  return decode(decode(html)).replace(/<(script|style)[\s\S]*?<\/\1>/gi, ' ').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
}
function toISO(v) {
  if (v == null || v === '') return null;
  const d = typeof v === 'number' ? new Date(v < 1e12 ? v * 1000 : v) : new Date(v);
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
}
// Workday says "Posted Today", "Posted Yesterday", "Posted 3 Days Ago", "Posted 30+ Days Ago".
function workdayPosted(s) {
  if (!s) return null;
  const now = Date.now();
  if (/today/i.test(s)) return new Date(now).toISOString();
  if (/yesterday/i.test(s)) return new Date(now - DAY).toISOString();
  const m = s.match(/(\d+)\+?\s*days?/i);
  return m ? new Date(now - Number(m[1]) * DAY).toISOString() : null;
}

async function pool(items, n, fn) {
  const out = [];
  let i = 0;
  await Promise.all(Array.from({ length: Math.min(n, items.length) }, async () => {
    while (i < items.length) { const idx = i++; out[idx] = await fn(items[idx]); }
  }));
  return out;
}

// ---------- adapters: each returns raw jobs {id,title,company,location,url,postedAt,description,remote} ----------

const adapters = {
  async greenhouse(token) {
    const data = await http(`https://boards-api.greenhouse.io/v1/boards/${token}/jobs?content=true`);
    const company = data.meta?.name || token;
    scanned(data.jobs);
    return (data.jobs || []).filter((j) => titleLooksRelevant(cp, j.title)).map((j) => ({
      id: `gh-${token}-${j.id}`,
      title: j.title,
      company: j.company_name || company,
      location: [j.location?.name, ...(j.offices || []).map((o) => o.location || o.name)].filter(Boolean).filter((v, i, a) => a.indexOf(v) === i).join('; '),
      url: j.absolute_url,
      postedAt: toISO(j.first_published || j.updated_at),
      description: plain(j.content),
    }));
  },

  async lever(slug) {
    const data = await http(`https://api.lever.co/v0/postings/${slug}?mode=json`);
    scanned(data);
    return (Array.isArray(data) ? data : []).filter((j) => titleLooksRelevant(cp, j.text)).map((j) => ({
      id: `lv-${slug}-${j.id}`,
      title: j.text,
      company: slug.charAt(0).toUpperCase() + slug.slice(1),
      location: [j.categories?.location, ...(j.categories?.allLocations || [])].filter(Boolean).filter((v, i, a) => a.indexOf(v) === i).join('; '),
      url: j.hostedUrl,
      postedAt: toISO(j.createdAt),
      description: [j.descriptionPlain, ...(j.lists || []).map((l) => `${l.text} ${plain(l.content)}`), j.additionalPlain].filter(Boolean).join(' '),
      remote: j.workplaceType === 'remote',
    }));
  },

  async ashby(org) {
    const data = await http(`https://api.ashbyhq.com/posting-api/job-board/${org}`);
    scanned(data.jobs);
    return (data.jobs || []).filter((j) => j.isListed !== false && titleLooksRelevant(cp, j.title)).map((j) => ({
      id: `ab-${org}-${j.id}`,
      title: j.title,
      company: data.organizationName || org.charAt(0).toUpperCase() + org.slice(1),
      location: [j.location, ...(j.secondaryLocations || []).map((s) => s.location)].filter(Boolean).join('; '),
      url: j.jobUrl,
      postedAt: toISO(j.publishedAt),
      description: j.descriptionPlain || plain(j.descriptionHtml),
      remote: j.isRemote || j.workplaceType === 'Remote',
    }));
  },

  async smartrecruiters(co) {
    const seen = new Map();
    for (const q of ['writer', 'documentation', 'content']) {
      const data = await http(`https://api.smartrecruiters.com/v1/companies/${encodeURIComponent(co)}/postings?q=${encodeURIComponent(q)}&limit=100`);
      scanned(data.content);
      for (const j of data.content || []) if (titleLooksRelevant(cp, j.name)) seen.set(j.id, j);
    }
    return [...seen.values()].map((j) => ({
      id: `sr-${co}-${j.id}`,
      title: j.name,
      company: j.company?.name || co,
      location: [j.location?.city, j.location?.region, j.location?.country?.toUpperCase() === 'IN' ? 'India' : j.location?.country, j.location?.remote ? 'Remote' : ''].filter(Boolean).join(', '),
      url: `https://jobs.smartrecruiters.com/${encodeURIComponent(co)}/${j.id}`,
      postedAt: toISO(j.releasedDate),
      description: '',
      remote: !!j.location?.remote,
    }));
  },

  async workday(w) {
    if (workdayBlockedStreak >= 3) throw new Error('skipped: Workday is rate-limiting this runner');
    const api = `https://${w.host}/wday/cxs/${w.tenant}/${w.site}`;
    const web = w.webBase || `https://${w.host}/en-US/${w.site}`;
    const headers = { Origin: `https://${w.host}`, Referer: `${web}`, 'User-Agent': BROWSER_UA, 'Accept-Language': 'en-US,en;q=0.9' };
    const seen = new Map();
    for (const q of WORKDAY_QUERIES) {
      const data = await http(`${api}/jobs`, { method: 'POST', headers, body: { appliedFacets: {}, limit: 20, offset: 0, searchText: q } });
      scanned(data.jobPostings);
      await sleep(WORKDAY_GAP_MS);
      for (const j of data.jobPostings || []) if (j.externalPath && titleLooksRelevant(cp, j.title)) seen.set(j.externalPath, j);
    }
    const jobs = [...seen.values()];
    const strongest = new Set(jobs.map((j) => ({ j, s: scoreJob(cp, { title: j.title, location: j.locationsText }) }))
      .filter((x) => x.s).sort((a, b) => b.s.score - a.s.score).slice(0, WORKDAY_DETAILS).map((x) => x.j));
    // Descriptions (one extra call each) feed keyword, domain and visa detection.
    return pool(jobs, 1, async (j) => {
      let description = '', location = j.locationsText || '', remote = /remote/i.test(j.remoteType || '');
      if (strongest.has(j)) try {
        await sleep(WORKDAY_GAP_MS);
        const d = await http(`${api}${j.externalPath}`, { headers });
        const info = d.jobPostingInfo || {};
        description = plain(info.jobDescription);
        location = [info.location, ...(info.additionalLocations || [])].filter(Boolean).join('; ') || location;
        remote = remote || /remote/i.test(info.remoteType || '');
        if (info.startDate) j.postedAtISO = toISO(info.startDate);
      } catch { /* list data is enough to score on title */ }
      return {
        id: `wd-${w.tenant}-${j.bulletFields?.[0] || j.externalPath}`,
        title: j.title,
        company: w.name,
        location,
        url: `${web}${j.externalPath}`,
        postedAt: j.postedAtISO || workdayPosted(j.postedOn),
        description,
        remote,
      };
    });
  },

  async remotive() {
    const seen = new Map();
    for (const q of ['technical writer', 'documentation', 'content design', 'instructional design', 'knowledge management', 'AI content']) {
      const data = await http(`https://remotive.com/api/remote-jobs?search=${encodeURIComponent(q)}&limit=100`);
      scanned(data.jobs);
      for (const j of data.jobs || []) if (titleLooksRelevant(cp, j.title)) seen.set(j.id, j);
    }
    return [...seen.values()].map((j) => ({
      id: `rm-${j.id}`, title: j.title, company: j.company_name,
      location: `Remote${j.candidate_required_location ? ` (${j.candidate_required_location})` : ''}`,
      url: j.url, postedAt: toISO(j.publication_date), description: plain(j.description), remote: true,
    }));
  },

  async jobicy() {
    const seen = new Map();
    for (const tag of ['technical writer', 'documentation', 'content design', 'instructional design']) {
      const data = await http(`https://jobicy.com/api/v2/remote-jobs?count=50&tag=${encodeURIComponent(tag)}`);
      scanned(data.jobs);
      for (const j of data.jobs || []) if (titleLooksRelevant(cp, j.jobTitle)) seen.set(j.id, j);
    }
    return [...seen.values()].map((j) => ({
      id: `jc-${j.id}`, title: decode(j.jobTitle), company: j.companyName,
      location: `Remote (${j.jobGeo || 'Anywhere'})`, url: j.url, postedAt: toISO(j.pubDate),
      description: plain(j.jobDescription || j.jobExcerpt), remote: true,
    }));
  },

  async remoteok() {
    const data = await http('https://remoteok.com/api');
    scanned(data);
    return (Array.isArray(data) ? data : []).filter((j) => j.id && titleLooksRelevant(cp, j.position)).map((j) => ({
      id: `ro-${j.id}`, title: j.position, company: j.company,
      location: `Remote${j.location ? ` (${j.location})` : ''}`, url: j.url, postedAt: toISO(j.date),
      description: plain(j.description), remote: true,
    }));
  },

  async himalayas() {
    const seen = new Map();
    for (const q of ['technical writer', 'documentation', 'content design', 'instructional designer', 'learning']) {
      const data = await http(`https://himalayas.app/jobs/api/search?q=${encodeURIComponent(q)}`);
      scanned(data.jobs);
      for (const j of data.jobs || []) if (titleLooksRelevant(cp, j.title)) seen.set(j.guid || j.applicationLink, j);
    }
    return [...seen.values()].map((j) => {
      const restrict = (j.locationRestrictions || []).map((r) => (typeof r === 'string' ? r : r.name || r.alpha2)).filter(Boolean);
      return {
        id: `hm-${(j.guid || j.applicationLink || j.title).replace(/\W+/g, '').slice(-40)}`,
        title: j.title, company: j.companyName,
        location: `Remote${restrict.length ? ` (${restrict.join(', ')})` : ''}`,
        url: j.applicationLink || j.guid, postedAt: toISO(j.pubDate),
        description: plain(j.description || j.excerpt), remote: true,
      };
    });
  },

  async amazon() {
    const seen = new Map();
    for (const q of QUERIES) {
      const data = await http(`https://www.amazon.jobs/en/search.json?base_query=${encodeURIComponent(q)}&normalized_country_code%5B%5D=IND&result_limit=100&sort=recent`, { headers: { 'User-Agent': BROWSER_UA } });
      scanned(data.jobs);
      for (const j of data.jobs || []) if (titleLooksRelevant(cp, j.title)) seen.set(j.id_icims || j.id, j);
    }
    return [...seen.values()].map((j) => ({
      id: `amz-${j.id_icims || j.id}`, title: j.title, company: 'Amazon',
      location: j.normalized_location || j.location, url: `https://www.amazon.jobs${j.job_path}`,
      postedAt: toISO(j.posted_date), description: plain(`${j.description || j.description_short || ''} ${j.basic_qualifications || ''} ${j.preferred_qualifications || ''}`),
    }));
  },

  async microsoft() {
    const seen = new Map();
    for (const q of QUERIES.slice(0, 5)) {
      const data = await http(`https://apply.careers.microsoft.com/api/pcsx/search?domain=microsoft.com&query=${encodeURIComponent(q)}&location=India&start=0&sort_by=timestamp`, { headers: { 'User-Agent': BROWSER_UA } });
      scanned(data.data?.positions);
      for (const j of data.data?.positions || []) if (titleLooksRelevant(cp, j.name)) seen.set(j.id, j);
    }
    return [...seen.values()].map((j) => ({
      id: `ms-${j.id}`, title: j.name, company: 'Microsoft',
      location: (j.standardizedLocations || j.locations || []).join('; '),
      url: j.positionUrl ? new URL(j.positionUrl, 'https://apply.careers.microsoft.com').href : `https://apply.careers.microsoft.com/careers/job/${j.id}`,
      postedAt: toISO(j.postedTs), description: '',
    }));
  },

  // Apple Careers (jobs.apple.com). Apple's search page calls an internal
  // JSON API; its shape isn't documented, so this tries the API first and
  // falls back to the data embedded in the server-rendered search page.
  async apple(search) {
    const seen = new Map();
    for (let page = 1; page <= (search.pages || 2); page++) {
      const results = await appleSearch(search, page);
      scanned(results);
      for (const j of results) {
        const id = j.positionId || j.id || j.reqId;
        const title = j.postingTitle || j.title;
        if (!id || !title) continue;
        // A pinned search keeps titles containing one of its terms (by default
        // the comma-separated parts of the query) plus anything that matches
        // your profile; other searches keep only profile matches.
        const terms = (search.mustInclude || search.query.split(',')).map((t) => t.trim().toLowerCase()).filter(Boolean);
        const hit = search.pinned && !isExcludedTitle(cp, title) && terms.some((t) => title.toLowerCase().includes(t));
        if (hit || titleLooksRelevant(cp, title)) seen.set(id, j);
      }
      if (results.length < 20) break;
    }
    return [...seen.values()].map((j) => {
      const id = j.positionId || j.id || j.reqId;
      const slug = j.transformedPostingTitle || (j.postingTitle || j.title || '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
      const locs = (j.locations || []).map((l) => [l.name, l.countryName].filter(Boolean).join(', '));
      return {
        id: `apple-${id}`,
        title: j.postingTitle || j.title,
        company: j.team?.teamName ? `Apple (${j.team.teamName})` : 'Apple',
        location: [...new Set(locs)].join('; ') + (j.homeOffice ? '; Remote' : ''),
        url: `https://jobs.apple.com/en-us/details/${id}/${slug}`,
        postedAt: toISO(j.postDateInGMT || j.postingDate),
        description: plain(j.jobSummary || ''),
        pinned: !!search.pinned,
        pinnedLabel: search.label,
      };
    });
  },

  async oracle() {
    const seen = new Map();
    for (const q of QUERIES.slice(0, 4)) {
      const finder = `findReqs;siteNumber=CX_45001,keyword="${q}",limit=50,sortBy=POSTING_DATES_DESC`;
      const data = await http(`https://eeho.fa.us2.oraclecloud.com/hcmRestApi/resources/latest/recruitingCEJobRequisitions?onlyData=true&expand=requisitionList.secondaryLocations&finder=${encodeURIComponent(finder)}`);
      scanned(data.items?.[0]?.requisitionList);
      for (const j of data.items?.[0]?.requisitionList || []) if (titleLooksRelevant(cp, j.Title)) seen.set(j.Id, j);
    }
    return [...seen.values()].map((j) => ({
      id: `orc-${j.Id}`, title: j.Title, company: 'Oracle',
      location: [j.PrimaryLocation, ...(j.secondaryLocations || []).map((s) => s.Name)].filter(Boolean).join('; '),
      url: `https://careers.oracle.com/jobs/#en/sites/jobsearch/job/${j.Id}`,
      postedAt: toISO(j.PostedDate), description: plain(j.ShortDescriptionStr || ''),
    }));
  },
};

async function appleSearch(search, page) {
  const errors = [];
  // 1) JSON API, which needs a CSRF token and the cookies that come with it.
  try {
    const tok = await fetch('https://jobs.apple.com/api/v1/CSRFToken', { headers: { 'User-Agent': BROWSER_UA, Accept: 'application/json' } });
    const csrf = tok.headers.get('x-apple-csrf-token');
    const cookie = (tok.headers.getSetCookie?.() || []).map((c) => c.split(';')[0]).join('; ');
    if (!csrf) throw new Error(`no CSRF token (HTTP ${tok.status})`);
    const body = {
      query: search.query, filters: search.locations?.length ? { locations: search.locations.map((l) => `postLocation-${l}`) } : {},
      page, locale: 'en-us', sort: search.sort || 'relevance', format: { longDate: 'MMMM D, YYYY', mediumDate: 'MMM D, YYYY' },
    };
    const data = await http('https://jobs.apple.com/api/v1/search', {
      method: 'POST', body,
      headers: { 'User-Agent': BROWSER_UA, 'x-apple-csrf-token': csrf, Cookie: cookie, Origin: 'https://jobs.apple.com', Referer: 'https://jobs.apple.com/en-us/search' },
    });
    const res = data.res || data;
    if (Array.isArray(res.searchResults)) return res.searchResults;
    throw new Error('API answered without searchResults');
  } catch (e) { errors.push(`api: ${e.message}`); }
  // 2) Server-rendered search page with embedded hydration data.
  try {
    const q = new URLSearchParams({ search: search.query, sort: search.sort || 'relevance', page: String(page) });
    if (search.pageLocation) q.set('location', search.pageLocation);
    const html = await http(`https://jobs.apple.com/en-us/search?${q}`, { type: 'text', headers: { 'User-Agent': BROWSER_UA, Accept: 'text/html' } });
    const m = html.match(/__staticRouterHydrationData\s*=\s*JSON\.parse\(("(?:[^"\\]|\\.)*")\)/);
    if (m) {
      const state = JSON.parse(JSON.parse(m[1]));
      const found = findArray(state, 'searchResults');
      if (found) return found;
    }
    throw new Error('no embedded search data in page');
  } catch (e) { errors.push(`page: ${e.message}`); }
  throw new Error(errors.join(' | '));
}

function findArray(obj, key, depth = 0) {
  if (!obj || typeof obj !== 'object' || depth > 8) return null;
  if (Array.isArray(obj[key])) return obj[key];
  for (const v of Object.values(obj)) { const r = findArray(v, key, depth + 1); if (r) return r; }
  return null;
}

// ---------- run ----------

const tasks = [
  ...sources.greenhouse.map((s) => ({ kind: 'greenhouse', key: s, label: `Greenhouse · ${s}` })),
  ...sources.lever.map((s) => ({ kind: 'lever', key: s, label: `Lever · ${s}` })),
  ...sources.ashby.map((s) => ({ kind: 'ashby', key: s, label: `Ashby · ${s}` })),
  ...sources.smartrecruiters.map((s) => ({ kind: 'smartrecruiters', key: s, label: `SmartRecruiters · ${s}` })),
  ...sources.workday.map((w) => ({ kind: 'workday', key: w, label: `Workday · ${w.name}` })),
  ...(sources.apple || []).map((a) => ({ kind: 'apple', key: a, label: `Apple · ${a.label}` })),
  ...sources.aggregators.map((a) => ({ kind: a, key: a, label: a.charAt(0).toUpperCase() + a.slice(1) })),
];

const only = process.argv.slice(2);
const selected = only.length ? tasks.filter((t) => only.some((o) => t.label.toLowerCase().includes(o.toLowerCase()))) : tasks;

let previous = { jobs: [] };
try { previous = JSON.parse(await readFile(OUT, 'utf8')); } catch { /* first run */ }
const prevById = new Map((previous.jobs || []).map((j) => [j.id, j]));

const started = Date.now();
const report = [];
const raw = [];
async function runTask(t) {
  const t0 = Date.now();
  const c = { n: 0, samples: [] };
  try {
    const jobs = await counter.run(c, () => adapters[t.kind](t.key));
    raw.push(...jobs.map((j) => ({ ...j, source: t.label })));
    report.push({ source: t.label, ok: true, scanned: c.n, found: jobs.length, ms: Date.now() - t0, samples: c.samples });
    if (t.kind === 'workday') workdayBlockedStreak = 0;
  } catch (e) {
    const error = String(e.cause?.code || e.message || e).slice(0, 120);
    report.push({ source: t.label, ok: false, scanned: c.n, found: 0, error, ms: Date.now() - t0 });
    if (t.kind === 'workday' && /429/.test(error)) workdayBlockedStreak++;
  }
}
// Workday rate-limits hard, so those tenants go one at a time (two lanes).
await Promise.all([
  pool(selected.filter((t) => t.kind !== 'workday'), 8, runTask),
  pool(selected.filter((t) => t.kind === 'workday'), 1, runTask),
]);

// Jobs imported from job-alert emails (LinkedIn/Naukri/Indeed). They are
// job-board listings, so they're labelled as such and an employer-sourced copy
// of the same role wins over them. Alerts older than 45 days are dropped.
let alertCount = 0;
if (!only.length) try {
  const alerts = JSON.parse(await readFile(new URL('data/alerts-raw.json', ROOT), 'utf8'));
  for (const a of alerts.jobs || []) {
    if (Date.now() - Date.parse(a.alertDate) > 45 * DAY) continue;
    raw.push({ ...a, postedAt: toISO(a.alertDate), description: a.description || '', source: `${a.board} job alert`, sourceType: 'alert' });
    alertCount++;
  }
} catch { /* no alerts imported */ }

const now = new Date();
const cutoff = now.getTime() - profile.maxAgeDays * DAY;
const byKey = new Map();
let dropped = { score: 0, age: 0, dup: 0 };
for (const j of raw) {
  if (!j.title || !j.url) continue;
  let s = scoreJob(cp, j);
  if (j.pinned) {
    // Results of a search you asked for are always kept (unless the title is
    // on the exclude list), whatever their score or location.
    if (!s) s = { score: 30, fit: 'elsewhere', locationLabel: j.location || 'Location not stated', remote: false, reasons: [], skills: [], domains: [], visa: 'unknown', visaEvidence: '' };
    s.reasons = [`Your search: ${j.pinnedLabel}`, ...s.reasons];
  } else {
    if (!s || s.score < profile.minScore) { dropped.score++; continue; }
  // Roles outside India stay when the employer's posting offers visa sponsorship
  // (fit "global-visa"), or, for reference, when the title is a strong leadership
  // match and the posting doesn't rule sponsorship out.
    if (s.fit === 'elsewhere' && (s.score < 45 || s.visa === 'no')) { dropped.score++; continue; }
  }
  if (j.postedAt && Date.parse(j.postedAt) < cutoff) { dropped.age++; continue; }
  const prev = prevById.get(j.id);
  const job = {
    id: j.id,
    title: j.title.trim(),
    company: (j.company || '').trim(),
    location: j.location || '',
    locationLabel: s.locationLabel,
    fit: s.fit,
    remote: s.remote,
    url: j.url,
    source: j.source,
    sourceType: j.sourceType || 'employer',
    postedAt: j.postedAt,
    firstSeen: prev?.firstSeen || now.toISOString(),
    score: s.score,
    tier: tierOf(s.score),
    reasons: s.reasons,
    skills: s.skills,
    domains: s.domains,
    pinned: !!j.pinned,
    visa: s.visa,
    visaEvidence: s.visaEvidence,
    snippet: (j.description || '').slice(0, 420),
    // Kept for the resume tailor, which matches resume bullets to the posting.
    description: (j.description || '').slice(0, 6000),
  };
  // The same role is often cross-posted (aggregator + company board). Keep the higher score.
  const key = `${job.company.toLowerCase().replace(/\W/g, '')}|${job.title.toLowerCase().replace(/\W/g, '')}|${job.fit}`;
  const existing = byKey.get(key);
  if (existing) {
    dropped.dup++;
    const employerFirst = (x) => (x.sourceType === 'alert' ? 0 : 1);
    if (employerFirst(existing) > employerFirst(job)) continue;
    if (employerFirst(existing) === employerFirst(job) && existing.score >= job.score) continue;
  }
  byKey.set(key, job);
}

const jobs = [...byKey.values()].sort((a, b) => b.score - a.score || (Date.parse(b.postedAt || b.firstSeen) - Date.parse(a.postedAt || a.firstSeen)));
for (const r of report) if (r.found) delete r.samples;
report.sort((a, b) => Number(a.ok) - Number(b.ok) || b.found - a.found || a.source.localeCompare(b.source));

const output = {
  generatedAt: now.toISOString(),
  durationMs: Date.now() - started,
  profile: { headline: profile.headline, summary: profile.summary, homeCity: profile.homeCity, queries: profile.searchQueries },
  stats: {
    sourcesTried: report.length,
    sourcesOk: report.filter((r) => r.ok).length,
    rawMatches: raw.length,
    alertJobs: alertCount,
    kept: jobs.length,
    dropped,
  },
  sources: report,
  // Employer career sites that block automated scans from cloud servers
  // (Workday). The app links to a ready-made search on each official site.
  directSearch: sources.workday.map((w) => {
    const web = w.webBase || `https://${w.host}/en-US/${w.site}`;
    return {
      name: w.name,
      blocked: report.some((r) => r.source === `Workday · ${w.name}` && !r.ok),
      links: [['Docs & writing', 'technical writer'], ['Documentation', 'documentation'], ['Learning', 'learning'], ['Content', 'content']]
        .map(([label, q]) => ({ label, url: `${web}?q=${encodeURIComponent(q)}` })),
    };
  }),
  jobs,
};

if (only.length) {
  // Partial run (debugging): print, do not overwrite the published data.
  console.log(JSON.stringify({ ...output, jobs: jobs.slice(0, 30) }, null, 2));
} else {
  await mkdir(new URL('data/', ROOT), { recursive: true });
  await writeFile(OUT, JSON.stringify(output, null, 1) + '\n');
}

const failed = report.filter((r) => !r.ok);
console.log(`Sources OK ${output.stats.sourcesOk}/${report.length}; raw title matches ${raw.length}; kept ${jobs.length} (dropped ${JSON.stringify(dropped)}) in ${(output.durationMs / 1000).toFixed(1)}s`);
for (const r of report.filter((r) => r.ok)) console.log(`  ✓ ${r.source}: ${r.found} relevant of ${r.scanned} scanned${!r.found && r.samples?.length ? ` e.g. ${r.samples.join(' | ')}` : ''}`);
console.log(`Job-alert listings considered: ${alertCount}; kept: ${jobs.filter((j) => j.sourceType === 'alert').length}`);
console.log(`Global roles with visa sponsorship: ${jobs.filter((j) => j.fit === 'global-visa').length}`);
if (failed.length) console.log(`Failed: ${failed.map((r) => `${r.source} (${r.error})`).join(', ')}`);
for (const j of jobs.slice(0, 25)) console.log(`  ${String(j.score).padStart(3)} ${j.tier.padEnd(9)} ${j.title} — ${j.company} — ${j.locationLabel}`);
