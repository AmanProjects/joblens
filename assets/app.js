// JobLens front end: reads data/jobs.json (refreshed by GitHub Actions)
// and keeps your pipeline in this browser's localStorage.
import { tailor, toHTML, analyse, guessTrack, TRACKS, polishWithClaude } from './resume.js';

const STORE_KEY = 'joblens.v1';
const STATUSES = [
  { id: 'saved', label: 'Saved' },
  { id: 'applied', label: 'Applied' },
  { id: 'interviewing', label: 'Interviewing' },
  { id: 'offer', label: 'Offer' },
  { id: 'closed', label: 'Closed' },
];
const DAY = 86400000;

const $ = (s, el = document) => el.querySelector(s);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const safeUrl = (u) => (/^https?:\/\//i.test(u || '') ? u : '#');

// ---------- storage ----------
function load() {
  try { return { tracked: {}, dismissed: {}, seenAt: null, ...JSON.parse(localStorage.getItem(STORE_KEY) || '{}') }; }
  catch { return { tracked: {}, dismissed: {}, seenAt: null }; }
}
let store = load();
function save() {
  try { localStorage.setItem(STORE_KEY, JSON.stringify(store)); }
  catch { toast('Could not save in this browser (private mode?). Export a backup.'); }
}
if (!store.seenAt) { store.seenAt = new Date().toISOString(); save(); }

let data = { jobs: [], sources: [], stats: {} };
const DOMAIN_LABEL = { ai: 'AI × TechComm', learning: 'Learning & Training', semi: 'Semiconductors' };
const ui = { q: '', loc: 'default', domain: 'all', src: 'all', tier: 'all', age: '0', sort: 'score', onlyNew: false, showHidden: false };
try { Object.assign(ui, JSON.parse(localStorage.getItem(STORE_KEY + '.ui') || '{}')); } catch { /* defaults */ }

// ---------- utils ----------
function ago(iso) {
  if (!iso) return '';
  const d = Math.floor((Date.now() - Date.parse(iso)) / DAY);
  if (d <= 0) return 'today';
  if (d === 1) return 'yesterday';
  if (d < 30) return `${d} days ago`;
  const m = Math.floor(d / 30);
  return `${m} month${m > 1 ? 's' : ''} ago`;
}
function toast(msg) {
  const t = $('#toast');
  t.textContent = msg; t.classList.add('show');
  clearTimeout(toast.t); toast.t = setTimeout(() => t.classList.remove('show'), 2600);
}
const isNew = (j) => j.firstSeen && store.seenAt && Date.parse(j.firstSeen) > Date.parse(store.seenAt);
const today = () => new Date().toISOString().slice(0, 10);

function track(job, status) {
  const cur = store.tracked[job.id];
  const snap = { id: job.id, title: job.title, company: job.company, location: job.locationLabel || job.location, url: job.url, score: job.score, source: job.source };
  store.tracked[job.id] = {
    ...(cur || { notes: '', nextStep: '', nextDate: '', createdAt: new Date().toISOString() }),
    job: { ...(cur?.job || {}), ...snap },
    status,
    jd: job.description || cur?.jd || '',
    appliedOn: status === 'applied' && !cur?.appliedOn ? today() : cur?.appliedOn || '',
    updatedAt: new Date().toISOString(),
  };
  delete store.dismissed[job.id];
  save();
}

// ---------- discover ----------
function filtered() {
  const q = ui.q.trim().toLowerCase();
  const maxAge = Number(ui.age) * DAY;
  let jobs = data.jobs.filter((j) => {
    if (!ui.showHidden && store.dismissed[j.id]) return false;
    if (ui.onlyNew && !isNew(j)) return false;
    if (ui.tier === 'excellent' && j.tier !== 'excellent') return false;
    if (ui.tier === 'good' && j.tier === 'fair') return false;
    if (ui.loc === 'default' && !(['india', 'remote', 'global-visa'].includes(j.fit) || j.pinned)) return false;
    if (ui.loc === 'visa' && j.fit !== 'global-visa') return false;
    if (ui.domain !== 'all' && !(j.domains || []).includes(ui.domain)) return false;
    if (ui.src === 'employer' && j.sourceType === 'alert') return false;
    if (ui.src === 'alert' && j.sourceType !== 'alert') return false;
    if (ui.loc === 'india' && j.fit !== 'india') return false;
    if (ui.loc === 'hyd' && !/hyderabad|secunderabad|telangana/i.test(j.location + j.locationLabel)) return false;
    if (ui.loc === 'remote' && j.fit !== 'remote') return false;
    if (maxAge && Date.now() - Date.parse(j.postedAt || j.firstSeen) > maxAge) return false;
    if (q) {
      const hay = `${j.title} ${j.company} ${j.location} ${j.skills.join(' ')} ${j.reasons.join(' ')} ${j.snippet}`.toLowerCase();
      if (!q.split(/\s+/).every((w) => hay.includes(w))) return false;
    }
    return true;
  });
  const by = {
    score: (a, b) => b.score - a.score || Date.parse(b.postedAt || b.firstSeen) - Date.parse(a.postedAt || a.firstSeen),
    date: (a, b) => Date.parse(b.postedAt || b.firstSeen) - Date.parse(a.postedAt || a.firstSeen),
    company: (a, b) => a.company.localeCompare(b.company) || b.score - a.score,
  };
  return jobs.sort(by[ui.sort] || by.score);
}

function jobCard(j) {
  const t = store.tracked[j.id];
  const hidden = store.dismissed[j.id];
  const posted = j.postedAt ? `Posted ${ago(j.postedAt)}` : `Found ${ago(j.firstSeen)}`;
  const status = t ? STATUSES.find((s) => s.id === t.status)?.label : '';
  return `
  <article class="job${hidden ? ' dismissed' : ''}" data-id="${esc(j.id)}">
    <div class="score ${j.tier}" title="Match score: ${j.tier}">${j.score}</div>
    <div>
      <h3><a href="${esc(safeUrl(j.url))}" target="_blank" rel="noopener">${esc(j.title)}</a>${isNew(j) ? '<span class="badge-new">NEW</span>' : ''}</h3>
      <div class="meta"><span class="co">${esc(j.company)}</span><span>${esc(j.locationLabel)}</span><span>${posted}</span><span>${esc(j.source)}</span></div>
      <div class="chips">${(j.domains || []).map((d) => `<span class="chip dom-${d}">${esc(DOMAIN_LABEL[d] || d)}</span>`).join('')}${j.pinned ? '<span class="chip pinned" title="Result of a search you asked JobLens to follow">📌 Your search</span>' : ''}${j.sourceType === 'alert' ? '<span class="chip alert" title="From your job-alert email. A job-board listing, not read from the employer\'s own site.">Job-board alert</span>' : '<span class="chip verified" title="Read from the employer\'s own careers system">✓ Employer site</span>'}${j.visa === 'yes' ? `<span class="chip visa" title="${esc(j.visaEvidence)}">✈ Visa sponsorship stated</span>` : ''}${j.visa === 'no' ? `<span class="chip novisa" title="${esc(j.visaEvidence)}">No sponsorship</span>` : ''}${j.reasons.filter((r) => r !== 'Visa sponsorship offered').map((r) => `<span class="chip why">${esc(r)}</span>`).join('')}${j.skills.slice(0, 6).map((s) => `<span class="chip">${esc(s)}</span>`).join('')}</div>
      ${j.visa === 'yes' && j.visaEvidence ? `<div class="evidence">From the posting: “…${esc(j.visaEvidence)}…”</div>` : ''}
      ${j.snippet ? `<details class="snippet"><summary>Preview</summary><p>${esc(j.snippet)}…</p></details>` : ''}
      ${j.location && j.location !== j.locationLabel ? `<div class="meta" style="margin-top:6px">${esc(j.location.slice(0, 160))}</div>` : ''}
      <div class="actions">
        ${t ? `<span class="status-pill">${esc(status)}</span>` : `<button class="btn small" data-act="save">☆ Save</button><button class="btn small" data-act="applied">Mark applied</button>`}
        ${hidden ? '<button class="btn small" data-act="restore">Restore</button>' : t ? '' : '<button class="btn small ghost" data-act="dismiss">Not for me</button>'}
        <button class="btn small ghost" data-act="tailor">Tailor resume</button>
        ${j.sourceType === 'alert'
          ? `<a class="btn small ghost" href="${esc(safeUrl(j.url))}" target="_blank" rel="noopener" title="Job-board listing from your alert email. Check the employer's own careers page before applying.">Open on ${esc((j.source || '').replace(' job alert', '') || 'job board')} ↗</a>`
          : `<a class="btn small ghost" href="${esc(safeUrl(j.url))}" target="_blank" rel="noopener" title="Opens the employer's own careers site">Open on employer site ↗</a>`}
      </div>
    </div>
  </article>`;
}

function renderDiscover() {
  const jobs = filtered();
  const all = data.jobs;
  const newCount = all.filter(isNew).length;
  const visible = all.filter((j) => ['india', 'remote', 'global-visa'].includes(j.fit));
  const counts = {
    india: visible.filter((j) => j.fit === 'india').length,
    ai: visible.filter((j) => (j.domains || []).includes('ai')).length,
    visa: all.filter((j) => j.fit === 'global-visa').length,
    excellent: visible.filter((j) => j.tier === 'excellent').length,
    new: visible.filter(isNew).length,
  };
  const active = activePreset();
  $('#summary').innerHTML = STAT_PRESETS.map((p) => `
    <button type="button" class="stat${active === p.id ? ' active' : ''}" data-preset="${p.id}" aria-pressed="${active === p.id}"
      title="${active === p.id ? 'Click again to clear this filter' : `Show the ${counts[p.id]} ${esc(p.label.toLowerCase())}`}">
      <b>${counts[p.id]}</b><span>${esc(p.label)}</span>
    </button>`).join('');
  $('#list').innerHTML = jobs.length
    ? jobs.map(jobCard).join('')
    : `<div class="empty">${data.jobs.length ? 'No roles match these filters. Try <b>Everywhere</b> or <b>Any date</b>.' : 'No job data yet. The first scan runs a few minutes after the GitHub Action is enabled.'}</div>`;
  $('#c-discover').textContent = jobs.length;
}

// Summary cards double as one-click filters. Each preset resets the other
// filters so the list matches the number on the card.
const FILTER_DEFAULTS = { q: '', loc: 'default', domain: 'all', src: 'all', tier: 'all', age: '0', onlyNew: false };
const STAT_PRESETS = [
  { id: 'india', label: 'In India', set: { loc: 'india' } },
  { id: 'ai', label: 'AI × TechComm', set: { domain: 'ai' } },
  { id: 'visa', label: 'Global, visa sponsored', set: { loc: 'visa' } },
  { id: 'excellent', label: 'Excellent matches', set: { tier: 'excellent' } },
  { id: 'new', label: 'New since last check', set: { onlyNew: true } },
];
function activePreset() {
  for (const p of STAT_PRESETS) {
    const want = { ...FILTER_DEFAULTS, ...p.set };
    if (Object.keys(want).every((k) => String(ui[k]) === String(want[k]))) return p.id;
  }
  return null;
}
const FILTER_CONTROLS = { 'f-q': 'q', 'f-loc': 'loc', 'f-domain': 'domain', 'f-src': 'src', 'f-tier': 'tier', 'f-age': 'age', 'f-sort': 'sort', 'f-new': 'onlyNew', 'f-hidden': 'showHidden' };
function syncFilterControls() {
  for (const [id, key] of Object.entries(FILTER_CONTROLS)) {
    const el = $('#' + id);
    if (el.type === 'checkbox') el.checked = !!ui[key]; else el.value = ui[key];
  }
}
function saveUi() { try { localStorage.setItem(STORE_KEY + '.ui', JSON.stringify({ ...ui, q: '' })); } catch { /* optional */ } }
function applyPreset(id) {
  const p = STAT_PRESETS.find((x) => x.id === id);
  Object.assign(ui, FILTER_DEFAULTS, activePreset() === id ? {} : p.set);
  syncFilterControls(); saveUi(); renderDiscover();
  $('#list').scrollIntoView({ behavior: 'smooth', block: 'start' });
}

// ---------- pipeline ----------
function renderPipeline() {
  const items = Object.values(store.tracked).sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt));
  const liveIds = new Set(data.jobs.map((j) => j.id));
  const due = items.filter((t) => t.nextDate && t.nextDate <= today() && t.status !== 'closed');
  $('#due').innerHTML = due.length ? `<div class="due">⏰ ${due.length} follow-up${due.length > 1 ? 's' : ''} due: ${due.map((t) => `<b>${esc(t.job.company)}</b> (${esc(t.nextStep || 'follow up')})`).join(', ')}</div>` : '';
  $('#board').innerHTML = STATUSES.map((s) => {
    const col = items.filter((t) => t.status === s.id);
    return `<div class="col" data-status="${s.id}"><h2>${s.label}<span>${col.length}</span></h2>${col.map((t) => pcard(t, liveIds)).join('') || ''}</div>`;
  }).join('');
  $('#c-pipeline').textContent = items.filter((t) => t.status !== 'closed').length || '';
}

function pcard(t, liveIds) {
  const j = t.job;
  const overdue = t.nextDate && t.nextDate <= today() && t.status !== 'closed';
  const gone = !j.id.startsWith('manual-') && data.jobs.length && !liveIds.has(j.id);
  return `<div class="pcard" data-id="${esc(j.id)}">
    <div class="t"><a href="${esc(safeUrl(j.url))}" target="_blank" rel="noopener">${esc(j.title)}</a></div>
    <div class="c">${esc(j.company)}${j.location ? ' · ' + esc(j.location) : ''}${j.score ? ` · ${j.score}` : ''}</div>
    ${gone && t.status === 'saved' ? '<div class="closed-tag">Posting no longer listed</div>' : ''}
    <label>Status<select data-f="status">${STATUSES.map((s) => `<option value="${s.id}"${s.id === t.status ? ' selected' : ''}>${s.label}</option>`).join('')}</select></label>
    ${t.nextStep || t.nextDate ? `<div style="font-size:12.5px;margin-top:6px">${overdue ? '<span class="overdue">Due:</span> ' : 'Next: '}${esc(t.nextStep)} ${t.nextDate ? `(${esc(t.nextDate)})` : ''}</div>` : ''}
    <details${t.notes ? '' : ''}><summary>Details & notes</summary>
      <label>Applied on<input type="date" data-f="appliedOn" value="${esc(t.appliedOn)}"></label>
      <label>Next step<input data-f="nextStep" value="${esc(t.nextStep)}" placeholder="e.g. Follow up with recruiter"></label>
      <label>Next step date<input type="date" data-f="nextDate" value="${esc(t.nextDate)}"></label>
      <label>Notes<textarea data-f="notes" rows="3" placeholder="Contacts, referral, salary, interview notes…">${esc(t.notes)}</textarea></label>
      <div class="row"><button class="btn small ghost" data-act="tailor">Tailor resume</button><button class="btn small ghost" data-act="remove">Remove</button></div>
    </details>
  </div>`;
}

// ---------- boards ----------
function renderBoards() {
  const roles = ['AI Content Strategist', 'Documentation Manager', 'Knowledge Management GenAI', 'Learning and Development Manager', 'Technical Publications Manager', 'Content Design Manager'];
  const places = [['Hyderabad', 'Hyderabad'], ['Pune', 'Pune'], ['Bengaluru', 'Bengaluru'], ['India (remote)', 'India']];
  const e = encodeURIComponent;
  const boards = [
    { name: 'LinkedIn', note: 'Past week, sorted by date. Turn on job alerts for the searches you like.',
      url: (r, p) => `https://www.linkedin.com/jobs/search/?keywords=${e(r)}&location=${e(p)}&f_TPR=r604800&sortBy=DD${p === 'India' ? '&f_WT=2' : ''}` },
    { name: 'Naukri', note: '12+ years experience filter.',
      url: (r, p) => `https://www.naukri.com/${r.toLowerCase().replace(/\s+/g, '-')}-jobs-in-${p.toLowerCase()}?experience=12` },
    { name: 'Indeed India', note: 'Last 14 days.', url: (r, p) => `https://in.indeed.com/jobs?q=${e(r)}&l=${e(p)}&fromage=14&sort=date` },
    { name: 'Instahyre', note: 'Strong for Indian product companies.', url: (r) => `https://www.instahyre.com/search-jobs/?q=${e(r)}` },
    { name: 'Foundit (Monster India)', note: '', url: (r, p) => `https://www.foundit.in/srp/results?query=${e(r)}&locations=${e(p)}` },
    { name: 'Wellfound', note: 'Startups, many remote.', url: (r) => `https://wellfound.com/jobs?q=${e(r)}` },
    { name: 'Google Jobs', note: 'Pulls from many company sites.', url: (r, p) => `https://www.google.com/search?q=${e(`${r} jobs ${p}`)}&ibp=htl;jobs` },
  ];
  const general = [
    ['Write the Docs job board', 'https://jobs.writethedocs.org/'],
    ['I\'d Rather Be Writing jobs (Tom Johnson)', 'https://idratherbewriting.com/jobs/'],
    ['Content Design London jobs', 'https://contentdesign.london/jobs/'],
    ['Google Careers: technical writer, India', 'https://www.google.com/about/careers/applications/jobs/results/?q=technical%20writer&location=India'],
    ['Atlassian careers: content design', 'https://www.atlassian.com/company/careers/all-jobs?search=content%20design'],
    ['Microsoft careers: content, India', 'https://jobs.careers.microsoft.com/global/en/search?q=content%20developer&lc=India'],
  ];
  const direct = data.directSearch || [];
  const semi = /qualcomm|nvidia|intel|amd|micron|analog|nxp|microchip|marvell|broadcom|arm|synopsys|cadence|siemens|applied materials|globalfoundries|onsemi|lam|kla|keysight|silicon labs|renesas|western digital/i;
  const directCard = (title, note, list) => list.length ? `
    <div class="bcard wide"><h3>${esc(title)}</h3><p>${esc(note)}</p>
      <ul class="cols">${list.map((d) => `<li><b>${esc(d.name)}</b>: ${d.links.map((l) => `<a href="${esc(l.url)}" target="_blank" rel="noopener">${esc(l.label)}</a>`).join(' · ')}</li>`).join('')}</ul>
    </div>` : '';
  const directHtml = directCard('Semiconductor employers: official career sites', 'These Workday career sites block automated scans from cloud servers, so JobLens links to a ready-made search on each official site. Check them weekly.', direct.filter((d) => semi.test(d.name)))
    + directCard('Other employers: official career sites', 'Same as above, for software, learning and finance employers.', direct.filter((d) => !semi.test(d.name)));
  $('#boards').innerHTML = directHtml + boards.map((b) => `
    <div class="bcard"><h3>${esc(b.name)}</h3>${b.note ? `<p>${esc(b.note)}</p>` : ''}
      <ul>${roles.map((r) => `<li>${esc(r)}: ${places.map(([lbl, p]) => `<a href="${esc(b.url(r, p))}" target="_blank" rel="noopener">${esc(lbl)}</a>`).join(' · ')}</li>`).join('')}</ul>
    </div>`).join('') + `
    <div class="bcard"><h3>Docs-specific boards & career pages</h3><ul>${general.map(([n, u]) => `<li><a href="${esc(u)}" target="_blank" rel="noopener">${esc(n)}</a></li>`).join('')}</ul></div>`;
}

// ---------- sources ----------
function renderSources() {
  const s = data.stats || {};
  const ok = data.sources.filter((r) => r.ok);
  const bad = data.sources.filter((r) => !r.ok);
  const row = (r) => `<tr><td>${esc(r.source)}</td><td class="${r.ok ? 'ok' : 'err'}">${r.ok ? 'OK' : esc(r.error)}</td><td class="n">${r.scanned ?? ''}</td><td class="n">${r.found}</td><td class="n">${(r.ms / 1000).toFixed(1)}s</td></tr>`;
  $('#sources').innerHTML = `
    <p class="hint"><b>Verified sources only.</b> Every source is run by the employer itself: its applicant-tracking board (Greenhouse, Lever, Ashby, SmartRecruiters, Workday) or its official careers site (Amazon, Microsoft, Oracle). Third-party job aggregators are not used, and every link opens the employer's own posting. A role is marked “visa sponsorship stated” only when the employer's posting says so; the quoted text is shown on the card.</p>
    <p class="hint">The scan runs every 6 hours on GitHub Actions. It checked <b>${s.sourcesTried ?? 0}</b> sources (${s.sourcesOk ?? 0} responded),
    found <b>${s.rawMatches ?? 0}</b> postings with relevant titles${s.alertJobs ? ` (including ${s.alertJobs} from your LinkedIn/Naukri/Indeed alert emails, labelled “Job-board alert”)` : ''}, and kept <b>${s.kept ?? 0}</b> after scoring for fit, location and age.
    Edit <code>config/sources.json</code> to add companies and <code>config/profile.json</code> to tune scoring.</p>
    ${data.profile ? `<p class="hint"><b>Scoring profile:</b> ${esc(data.profile.summary)}</p>` : ''}
    <div class="table-wrap"><table><thead><tr><th>Source</th><th>Status</th><th>Scanned</th><th>Relevant</th><th>Time</th></tr></thead>
    <tbody>${ok.map(row).join('')}${bad.map(row).join('')}</tbody></table></div>`;
}

// ---------- events ----------
function bind() {
  document.querySelectorAll('.tabs button').forEach((b) => b.addEventListener('click', () => showTab(b.dataset.tab)));

  syncFilterControls();
  for (const [id, key] of Object.entries(FILTER_CONTROLS)) {
    const el = $('#' + id);
    el.addEventListener(el.type === 'search' ? 'input' : 'change', () => {
      ui[key] = el.type === 'checkbox' ? el.checked : el.value;
      saveUi(); renderDiscover();
    });
  }
  $('#summary').addEventListener('click', (e) => {
    const card = e.target.closest('[data-preset]');
    if (card) applyPreset(card.dataset.preset);
  });
  $('#mark-seen').addEventListener('click', () => { store.seenAt = new Date().toISOString(); save(); renderDiscover(); toast('All roles marked as seen'); });

  $('#list').addEventListener('click', (e) => {
    const btn = e.target.closest('[data-act]'); if (!btn) return;
    const id = btn.closest('.job').dataset.id;
    const job = data.jobs.find((j) => j.id === id);
    const act = btn.dataset.act;
    if (act === 'save') { track(job, 'saved'); toast('Saved to your pipeline'); }
    if (act === 'applied') { track(job, 'applied'); toast('Moved to Applied'); }
    if (act === 'dismiss') { store.dismissed[id] = new Date().toISOString(); save(); toast('Hidden. Tick "Show dismissed" to see it again.'); }
    if (act === 'restore') { delete store.dismissed[id]; save(); }
    if (act === 'tailor') { openResume(id); return; }
    renderDiscover(); renderPipeline();
  });

  const board = $('#board');
  board.addEventListener('change', (e) => {
    const f = e.target.dataset.f; if (!f) return;
    const id = e.target.closest('.pcard').dataset.id;
    const t = store.tracked[id];
    t[f] = e.target.value;
    if (f === 'status' && e.target.value === 'applied' && !t.appliedOn) t.appliedOn = today();
    t.updatedAt = new Date().toISOString();
    save();
    if (f === 'status' || f === 'nextDate' || f === 'nextStep') { renderPipeline(); renderDiscover(); }
  });
  board.addEventListener('input', (e) => {
    if (e.target.dataset.f !== 'notes') return;
    const t = store.tracked[e.target.closest('.pcard').dataset.id];
    t.notes = e.target.value; save();
  });
  board.addEventListener('click', (e) => {
    if (e.target.dataset.act === 'tailor') { openResume(e.target.closest('.pcard').dataset.id); return; }
    if (e.target.dataset.act !== 'remove') return;
    const id = e.target.closest('.pcard').dataset.id;
    if (!confirm('Remove this job from your pipeline?')) return;
    delete store.tracked[id]; save(); renderPipeline(); renderDiscover();
  });

  const dlg = $('#dlg');
  $('select[name="status"]', dlg).innerHTML = STATUSES.map((s) => `<option value="${s.id}">${s.label}</option>`).join('');
  $('#add-job').addEventListener('click', () => { $('#dlg-form').reset(); dlg.showModal(); });
  dlg.addEventListener('close', () => {
    if (dlg.returnValue !== 'ok') return;
    const fd = Object.fromEntries(new FormData($('#dlg-form')));
    if (!fd.title || !fd.company) return;
    const job = { id: `manual-${Date.now()}`, title: fd.title, company: fd.company, location: fd.location, url: fd.url, source: 'Added by you' };
    track(job, fd.status);
    store.tracked[job.id].notes = fd.notes || ''; save();
    renderPipeline(); toast('Added');
  });

  $('#export-json').addEventListener('click', () => download(`joblens-backup-${today()}.json`, JSON.stringify(store, null, 2), 'application/json'));
  $('#export-csv').addEventListener('click', () => {
    const cols = ['status', 'title', 'company', 'location', 'appliedOn', 'nextStep', 'nextDate', 'notes', 'url'];
    const q = (v) => `"${String(v ?? '').replace(/"/g, '""')}"`;
    const rows = Object.values(store.tracked).map((t) => cols.map((c) => q(c in t ? t[c] : t.job[c])).join(','));
    download(`joblens-pipeline-${today()}.csv`, [cols.join(','), ...rows].join('\n'), 'text/csv');
  });
  $('#import-json').addEventListener('change', async (e) => {
    const file = e.target.files[0]; if (!file) return;
    try {
      const incoming = JSON.parse(await file.text());
      if (!incoming || typeof incoming.tracked !== 'object') throw new Error('not a JobLens backup');
      // Merge: keep whichever copy of each job was updated last.
      for (const [id, t] of Object.entries(incoming.tracked)) {
        const cur = store.tracked[id];
        if (!cur || Date.parse(t.updatedAt) > Date.parse(cur.updatedAt)) store.tracked[id] = t;
      }
      Object.assign(store.dismissed, incoming.dismissed || {});
      save(); renderPipeline(); renderDiscover();
      toast(`Imported ${Object.keys(incoming.tracked).length} jobs`);
    } catch (err) { toast(`Import failed: ${err.message}`); }
    e.target.value = '';
  });
}

function download(name, text, type) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([text], { type }));
  a.download = name; a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

function showTab(tab) {
  document.querySelectorAll('.tabs button').forEach((b) => b.setAttribute('aria-selected', String(b.dataset.tab === tab)));
  document.querySelectorAll('.tab').forEach((s) => { s.hidden = s.id !== `tab-${tab}`; });
  if (location.hash !== `#${tab}`) history.replaceState(null, '', `#${tab}`);
}

// ---------- resume ----------
const RKEY = STORE_KEY + '.resume';
let master = null;
let rstate = { jobId: '', track: '', email: '', phone: '', key: '' };
try { rstate = { ...rstate, ...JSON.parse(localStorage.getItem(RKEY) || '{}') }; } catch { /* defaults */ }
const saveR = () => { try { localStorage.setItem(RKEY, JSON.stringify({ ...rstate, key: $('#r-remember').checked ? rstate.key : '' })); } catch { /* optional */ } };
let currentModel = null;

function jobById(id) {
  return data.jobs.find((j) => j.id === id) || (store.tracked[id] ? { ...store.tracked[id].job, description: store.tracked[id].jd || '' } : null);
}

function renderResumeJobs() {
  const tracked = Object.values(store.tracked).map((t) => t.job);
  const top = data.jobs.filter((j) => !store.tracked[j.id] && ['india', 'remote', 'global-visa'].includes(j.fit)).slice(0, 40);
  const opt = (j) => `<option value="${esc(j.id)}"${j.id === rstate.jobId ? ' selected' : ''}>${esc(j.title)} · ${esc(j.company)}</option>`;
  $('#r-job').innerHTML = `<option value="">Paste a job description</option>`
    + (tracked.length ? `<optgroup label="My pipeline">${tracked.map(opt).join('')}</optgroup>` : '')
    + (top.length ? `<optgroup label="Top matches">${top.map(opt).join('')}</optgroup>` : '');
}

function buildResume() {
  if (!master) return;
  const job = rstate.jobId ? jobById(rstate.jobId) : null;
  const jdText = job ? `${job.title}\n${job.description || job.snippet || ''}` : $('#r-jd').value;
  if (job && !(job.description || job.snippet)) $('#r-jd-wrap').hidden = false;
  $('#r-jd-wrap').hidden = !!(job && (job.description || job.snippet));
  const track = rstate.track || guessTrack(job);
  $('#r-track').value = track;
  currentModel = tailor(master, { jdText, track, job });
  renderDoc();
  const a = analyse(master, jdText);
  $('#r-analysis').innerHTML = jdText.trim().length > 40 ? `
    <div class="r-box"><b>Keyword match: ${a.matched.length} of ${a.jd.size}</b>
      <p class="hint">Terms from the posting that your resume already shows. The tailor puts these first.</p>
      <div class="chips">${a.matched.map((t) => `<span class="chip visa">${esc(t)}</span>`).join('') || '<span class="hint">None found yet</span>'}</div>
      ${a.missing.length ? `<p class="hint" style="margin-top:10px">In the posting but not in your resume. Add only if true:</p><div class="chips">${a.missing.map((t) => `<span class="chip novisa">${esc(t)}</span>`).join('')}</div>` : ''}
    </div>` : '<p class="hint">Pick a job or paste a description to see keyword coverage.</p>';
  $('#r-notes').innerHTML = '';
  $('#r-status').textContent = job ? `Tailored for ${job.title} at ${job.company}. Click into the resume to edit any line.` : 'Click into the resume to edit any line.';
}

function renderDoc() {
  $('#resume-doc').innerHTML = toHTML(currentModel, { email: rstate.email, phone: rstate.phone });
}

function openResume(id) {
  rstate.jobId = id; rstate.track = ''; saveR();
  renderResumeJobs(); buildResume(); showTab('resume');
  window.scrollTo({ top: 0 });
}

async function initResume() {
  try {
    master = await (await fetch('resume/resume.json', { cache: 'no-store' })).json();
  } catch (e) { $('#resume-doc').textContent = 'Could not load resume/resume.json'; return; }
  $('#r-track').innerHTML = TRACKS.map(([v, l]) => `<option value="${v}">${esc(l)}</option>`).join('');
  $('#r-email').value = rstate.email; $('#r-phone').value = rstate.phone;
  $('#r-key').value = rstate.key; $('#r-remember').checked = !!rstate.key;
  renderResumeJobs(); buildResume();

  $('#r-job').addEventListener('change', (e) => { rstate.jobId = e.target.value; rstate.track = ''; saveR(); buildResume(); });
  $('#r-track').addEventListener('change', (e) => { rstate.track = e.target.value; saveR(); buildResume(); });
  let t; $('#r-jd').addEventListener('input', () => { clearTimeout(t); t = setTimeout(buildResume, 400); });
  for (const f of ['email', 'phone']) $('#r-' + f).addEventListener('input', (e) => { rstate[f] = e.target.value.trim(); saveR(); renderDoc(); });
  $('#r-key').addEventListener('input', (e) => { rstate.key = e.target.value.trim(); saveR(); });
  $('#r-remember').addEventListener('change', saveR);
  $('#r-reset').addEventListener('click', buildResume);
  $('#r-pdf').addEventListener('click', () => {
    const job = rstate.jobId ? jobById(rstate.jobId) : null;
    const prev = document.title;
    document.title = `Aman_Talwar_Resume${job ? '_' + job.company.replace(/\W+/g, '_') : ''}`;
    window.print();
    document.title = prev;
  });
  $('#r-copy').addEventListener('click', async () => {
    try { await navigator.clipboard.writeText($('#resume-doc').innerText); toast('Resume text copied'); } catch { toast('Copy failed: select the text and copy manually'); }
  });
  $('#r-word').addEventListener('click', () => {
    const job = rstate.jobId ? jobById(rstate.jobId) : null;
    const html = `<html xmlns:o="urn:schemas-microsoft-com:office:office" xmlns:w="urn:schemas-microsoft-com:office:word"><head><meta charset="utf-8"><style>body{font-family:Calibri,Arial,sans-serif;font-size:10.5pt;line-height:1.3}h1{font-size:18pt;margin:0}h2{font-size:12pt;border-bottom:1px solid #999;margin:12pt 0 4pt}p{margin:2pt 0}ul{margin:2pt 0 4pt 18pt}.r-headline{font-weight:bold}.r-meta{color:#444}</style></head><body>${$('#resume-doc').innerHTML}</body></html>`;
    download(`Aman_Talwar_Resume${job ? '_' + job.company.replace(/\W+/g, '_') : ''}.doc`, html, 'application/msword');
  });
  $('#r-polish').addEventListener('click', async () => {
    if (!rstate.key) { toast('Enter your Anthropic API key first'); return; }
    const job = rstate.jobId ? jobById(rstate.jobId) : null;
    const jdText = job ? (job.description || job.snippet || '') : $('#r-jd').value;
    if (jdText.trim().length < 40) { toast('Pick a job or paste a job description first'); return; }
    const btn = $('#r-polish'); btn.disabled = true; btn.textContent = 'Polishing… (up to a minute)';
    try {
      const { model, notes } = await polishWithClaude({ apiKey: rstate.key, master, draft: currentModel, jdText, job });
      currentModel = model; renderDoc();
      $('#r-notes').innerHTML = notes.length ? `<p class="hint" style="margin-top:10px"><b>Notes from Claude</b></p><ul class="notes">${notes.map((n) => `<li>${esc(n)}</li>`).join('')}</ul>` : '';
      $('#r-status').textContent = 'Polished with Claude. Check every line before sending; Reset restores the local version.';
    } catch (e) {
      toast(`Claude polish failed: ${e.message || e}`);
    } finally { btn.disabled = false; btn.textContent = 'Polish with Claude'; }
  });
}

// ---------- boot ----------
async function boot() {
  bind();
  renderBoards();
  showTab(['discover', 'pipeline', 'resume', 'boards', 'sources'].includes(location.hash.slice(1)) ? location.hash.slice(1) : 'discover');
  try {
    const res = await fetch(`data/jobs.json?t=${Date.now()}`, { cache: 'no-store' });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    data = await res.json();
    const version = document.querySelector('meta[name="app-version"]')?.content || 'dev';
    $('#updated').innerHTML = `Jobs updated ${esc(ago(data.generatedAt))}<br>${new Date(data.generatedAt).toLocaleString()}<br><span class="version">App version ${esc(version)}</span>`;
  } catch (e) {
    $('#updated').textContent = 'Job data unavailable';
    console.error(e);
  }
  $('#headline').textContent = data.profile?.headline || 'Personal job tracker';
  renderDiscover(); renderPipeline(); renderSources();
  await initResume();
}
boot();
