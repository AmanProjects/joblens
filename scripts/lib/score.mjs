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

  const loc = classifyLocation(cp, job.location, { remote: job.remote, text: job.description || '' });
  score += loc.weight;

  score = Math.max(0, Math.min(100, Math.round(score)));
  return { score, fit: loc.fit, locationLabel: loc.label, remote: loc.remote, reasons, skills };
}

export function tierOf(score) {
  if (score >= 75) return 'excellent';
  if (score >= 58) return 'good';
  return 'fair';
}
