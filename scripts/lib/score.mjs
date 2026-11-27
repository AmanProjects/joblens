// Relevance scoring against config/profile.json.
// A job is scored on title (the strongest signal), description keywords,
// location fit, and seniority. Returns null when the job should be dropped.

const rx = (p) => new RegExp(p, 'i');

export function compileProfile(profile) {
  const rule = (r) => ({ ...r, re: rx(r.pattern) });
  return {
    ...profile,
    titleRules: profile.titleRules.map(rule),
    titlePenalties: profile.titlePenalties.map(rule),
    titleExcludeRe: rx(profile.titleExclude),
    engineeringRe: profile.engineeringExclude ? rx(profile.engineeringExclude) : null,
    docsWordsRe: rx(profile.docsWords || 'doc'),
    seniorityRe: rx(profile.seniority.pattern),
    keywords: profile.keywords.map(rule),
    domains: (profile.domains || []).map((dm) => ({
      ...dm,
      re: new RegExp(dm.pattern, 'gi'),
      titleRe: dm.titleBoost ? rx(dm.titleBoost) : null,
      companyRe: dm.companies ? rx(dm.companies) : null,
    })),
    visa: profile.visa ? { ...profile.visa, posRe: rx(profile.visa.positive), negRe: rx(profile.visa.negative) } : null,
    loc: {
      ...profile.locations,
      preferred: profile.locations.preferred.map(rule),
      remoteOpenRe: rx(profile.locations.remoteOpen),
      remoteRe: rx(profile.locations.remotePattern),
    },
  };
}

// Engineering/product roles (e.g. "Staff Software Engineer, DevEx") are out
// unless the title is also about docs or content ("Docs Engineer" stays).
function excluded(cp, title) {
  if (cp.titleExcludeRe.test(title)) return true;
  return !!cp.engineeringRe && cp.engineeringRe.test(title) && !cp.docsWordsRe.test(title);
}

export const isExcludedTitle = (cp, title) => excluded(cp, title || '');

// Cheap pre-filter so we only pull descriptions for promising titles.
export function titleLooksRelevant(cp, title) {
  if (!title) return false;
  if (excluded(cp, title)) return false;
  return cp.titleRules.some((r) => r.re.test(title));
}

export function classifyLocation(cp, location, { remote = false, text = '' } = {}) {
  const loc = (location || '').trim();
  const isRemote = remote || cp.loc.remoteRe.test(loc);
  for (const p of cp.loc.preferred) {
    if (p.re.test(loc)) {
      return { fit: 'india', weight: p.weight + (isRemote ? 2 : 0), label: isRemote ? `${p.label} · remote` : p.label, remote: isRemote };
    }
  }
  if (isRemote) {
    // Remote with no region named, or an open region, counts as India-eligible.
    // Description text can still reveal a restriction like "US only".
    const restrictedRe = /\b(us|u\.s\.|usa|united states|canada|uk|united kingdom|europe|eu|emea|latam|americas|germany|france|spain|poland|australia|brazil|mexico)\b[^.]{0,40}\b(only|based|residents?|time ?zones?)\b|\b(must|need to) (be )?(located|based|reside) in (the )?(us|u\.s\.|usa|united states|canada|uk|europe|eu)\b/i;
    const named = loc.replace(cp.loc.remoteRe, '').replace(/[-–,()/|·]/g, ' ').trim();
    const open = !named || cp.loc.remoteOpenRe.test(loc);
    const restricted = !open || restrictedRe.test(text.slice(0, 4000));
    if (!restricted) {
      return { fit: 'remote', weight: cp.loc.remoteIndiaWeight, label: 'Remote (open to India)', remote: true };
    }
    return { fit: 'remote-restricted', weight: cp.loc.remoteRestrictedWeight, label: `Remote (${named || 'region-restricted'})`, remote: true };
  }
  return { fit: 'elsewhere', weight: cp.loc.elsewhereWeight, label: loc || 'Location not stated', remote: false };
}

export function scoreJob(cp, job) {
  const title = job.title || '';
  if (excluded(cp, title)) return null;

  let titleHit = null;
  for (const r of cp.titleRules) {
    if (r.re.test(title) && (!titleHit || r.weight > titleHit.weight)) titleHit = r;
  }
  if (!titleHit) return null;

  const reasons = [titleHit.label];
  let score = titleHit.weight;

  for (const p of cp.titlePenalties) {
    if (p.re.test(title)) { score += p.weight; reasons.push(p.label); }
  }
  if (cp.seniorityRe.test(title)) score += cp.seniority.weight;

  const text = `${title}\n${job.description || ''}`;
  let kw = 0;
  const skills = [];
  for (const k of cp.keywords) {
    if (k.re.test(text)) { kw += k.weight; skills.push(k.label); }
  }
  score += Math.min(kw, cp.keywordCap);

  let loc = classifyLocation(cp, job.location, { remote: job.remote, text: job.description || '' });
  const visa = visaStatus(cp, job.description || '');
  // A role outside India is only realistic if the employer says it sponsors visas.
  if ((loc.fit === 'elsewhere' || loc.fit === 'remote-restricted') && visa.status === 'yes') {
    loc = { ...loc, fit: 'global-visa', weight: cp.visa.globalWeight, label: `${loc.label} · visa sponsorship` };
    reasons.push('Visa sponsorship offered');
  }
  score += loc.weight;

  score = Math.max(0, Math.min(100, Math.round(score)));
  return { score, fit: loc.fit, locationLabel: loc.label, remote: loc.remote, reasons, skills, domains: detectDomains(cp, job), visa: visa.status, visaEvidence: visa.evidence };
}

// Reads the employer's own posting text for an explicit sponsorship statement.
// "no" wins over "yes" so "relocation support, but we cannot sponsor visas" is a no.
export function visaStatus(cp, text) {
  if (!cp.visa || !text) return { status: 'unknown', evidence: '' };
  const quote = (m) => {
    const i = Math.max(0, m.index - 60);
    return text.slice(i, m.index + m[0].length + 60).replace(/\s+/g, ' ').trim();
  };
  const neg = text.match(cp.visa.negRe);
  if (neg) return { status: 'no', evidence: quote(neg) };
  const pos = text.match(cp.visa.posRe);
  if (pos) return { status: 'yes', evidence: quote(pos) };
  return { status: 'unknown', evidence: '' };
}

// Tags a job with the focus areas it belongs to (AI × TechComm, Learning, Semiconductors).
export function detectDomains(cp, job) {
  const title = job.title || '';
  const text = `${title}\n${job.description || ''}`;
  const out = [];
  for (const dm of cp.domains) {
    let hit = false;
    if (dm.companyRe && dm.companyRe.test(job.company || '')) hit = true;
    if (!hit && dm.titleRe && dm.titleRe.test(title)) hit = true;
    if (!hit) {
      const src = dm.field === 'title' ? title : text;
      const found = new Set((src.match(dm.re) || []).map((m) => m.toLowerCase()));
      hit = found.size >= (dm.minHits || 1);
    }
    if (hit) out.push(dm.id);
  }
  return out;
}

export function tierOf(score) {
  if (score >= 75) return 'excellent';
  if (score >= 58) return 'good';
  return 'fair';
}
