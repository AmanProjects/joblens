// Resume tailor: builds a job-specific resume from resume/resume.json.
// The local engine only selects, orders and emphasises real resume content.
// The optional Claude pass rewrites wording with your own API key, under
// instructions not to add facts.

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

// ATS-style vocabulary: terms recruiters and parsers look for in this field.
const VOCAB = [
  ['Generative AI', /\b(generative ai|genai|gen ai)\b/i], ['LLMs', /\b(llms?|large language models?)\b/i],
  ['MCP', /\b(mcp|model context protocol)\b/i], ['Agentic AI', /\b(agentic|ai agents?)\b/i],
  ['Prompt engineering', /\bprompt(s| engineering| design)?\b/i], ['RAG', /\b(rag|retrieval[- ]augmented)\b/i],
  ['Claude', /\bclaude\b/i], ['ChatGPT / Copilot', /\b(chatgpt|copilot|openai)\b/i],
  ['AI-assisted workflows', /\bai[- ](assisted|powered|enabled)\b/i], ['Evaluation frameworks', /\b(evals?|evaluation)\b/i],
  ['Quality models', /\bquality\b/i], ['Governance', /\bgovernance\b/i], ['Content operations', /\bcontent (operations|ops)\b/i],
  ['Content strategy', /\bcontent strateg\w*/i], ['Content design', /\bcontent design\w*/i], ['UX writing', /\bux writ\w*/i],
  ['Information architecture', /\binformation architect\w*/i], ['Taxonomy / metadata', /\b(taxonom\w*|metadata)\b/i],
  ['Structured content', /\bstructured (content|authoring)\b/i], ['DITA', /\bdita\b/i], ['XML', /\bxml\b/i], ['CCMS', /\b(ccms|component content)\b/i],
  ['Docs-as-code', /\bdocs[- ]as[- ]code\b/i], ['Markdown', /\bmarkdown\b/i], ['Git / GitHub', /\b(git|github|gitlab)\b/i],
  ['Jira', /\bjira\b/i], ['Confluence', /\bconfluence\b/i], ['API documentation', /\bapis?\b/i], ['SDK', /\bsdks?\b/i],
  ['Release notes', /\brelease notes\b/i], ['Style guides / standards', /\b(style guides?|standards)\b/i],
  ['Localization', /\b(locali[sz]ation|translation|l10n)\b/i], ['Accessibility', /\baccessib\w*/i],
  ['People management', /\b(people manag\w*|direct reports|manage (a )?team|team lead\w*|managing (a )?team)\b/i],
  ['Coaching / mentoring', /\b(mentor\w*|coach\w*)\b/i], ['Hiring', /\b(hiring|recruit\w*|build(ing)? (a |the )?team)\b/i],
  ['Stakeholder management', /\bstakeholders?\b/i], ['Change management', /\bchange (management|program|initiatives?)\b/i],
  ['Cross-functional leadership', /\bcross[- ]functional\b/i], ['Executive alignment', /\bexecutive\w*\b/i], ['Agile', /\b(agile|scrum)\b/i],
  ['Roadmap / strategy', /\broadmap\w*\b/i], ['Metrics / KPIs', /\b(metrics|kpis?|measur\w*)\b/i],
  ['Automation', /\bautomat\w*\b/i], ['Python', /\bpython\b/i], ['Scripting', /\bscript\w*\b/i], ['VS Code extensions', /\b(vs ?code|cursor)\b/i],
  ['Knowledge management', /\bknowledge (management|base|bases)\b/i], ['Instructional design', /\binstructional design\w*/i],
  ['E-learning', /\be-?learning\b/i], ['LMS', /\b(lms|learning management)\b/i], ['Curriculum', /\bcurricul\w*/i],
  ['Training', /\btrain(ing|ed)\b/i], ['Enablement', /\benablement\b/i], ['Workshops', /\bworkshops?\b/i],
  ['Semiconductor', /\bsemiconductors?\b/i], ['FPGA', /\bfpgas?\b/i], ['SoC', /\bsocs?\b/i], ['EDA', /\beda\b/i],
  ['Embedded / firmware', /\b(embedded|firmware)\b/i], ['Tcl', /\btcl\b/i], ['AEM', /\b(aem|adobe experience manager)\b/i],
  ['FrameMaker', /\bframemaker\b/i], ['Oxygen XML', /\boxygen\b/i], ['Developer documentation', /\bdeveloper (documentation|docs|content)\b/i],
  ['Migration', /\bmigrat\w*\b/i], ['Publishing', /\bpublish\w*\b/i],
];

const TRACK_BOOST = {
  ai: { ai: 5, automation: 2, governance: 1, ops: 1 },
  docs: { leadership: 2, ops: 2, governance: 2, api: 1, ai: 1 },
  learning: { learning: 5, leadership: 2, ai: 1 },
  semi: { semi: 5, structured: 2, automation: 1, ai: 1 },
  general: { leadership: 2, governance: 1, ai: 1 },
};
export const TRACKS = [
  ['ai', 'AI × technical communication'], ['docs', 'Documentation / content leadership'],
  ['learning', 'Learning & training'], ['semi', 'Semiconductors'], ['general', 'General'],
];

export function guessTrack(job) {
  const t = `${job?.title || ''}`;
  if (/\b(learning|training|instructional|enablement|curriculum|l&d)\b/i.test(t)) return 'learning';
  if (/\b(ai|genai|llm|agentic|knowledge|prompt|conversation)/i.test(t)) return 'ai';
  const d = job?.domains || [];
  if (d.includes('semi')) return 'semi';
  if (d.includes('ai')) return 'ai';
  if (d.includes('learning')) return 'learning';
  return 'docs';
}

const termsIn = (text) => new Set(VOCAB.filter(([, re]) => re.test(text)).map(([t]) => t));

function resumeText(r) {
  return [r.summaries && Object.values(r.summaries).join(' '), r.strengths.map((s) => s.text).join(' '),
    r.experience.map((e) => `${e.intro} ${e.bullets.map((b) => b.text).join(' ')}`).join(' '),
    r.skills.map((g) => g.items.join(' ')).join(' '), r.earlier].join(' ');
}

export function analyse(resume, jdText) {
  const jd = termsIn(jdText || '');
  const have = termsIn(resumeText(resume));
  return { jd, matched: [...jd].filter((t) => have.has(t)), missing: [...jd].filter((t) => !have.has(t)) };
}

// Builds the tailored resume model (plain data, rendered by toHTML).
export function tailor(resume, { jdText = '', track = 'docs', job = null } = {}) {
  const boost = TRACK_BOOST[track] || TRACK_BOOST.general;
  const { jd } = analyse(resume, jdText);
  const jdHits = (text) => [...jd].filter((t) => VOCAB.find(([n]) => n === t)[1].test(text)).length;
  const tagScore = (tags) => tags.reduce((a, t) => a + (boost[t] || 0), 0);

  const strengths = resume.strengths
    .map((s, i) => ({ s, v: tagScore(s.tags) + 3 * jdHits(s.text) - i * 0.01 }))
    .sort((a, b) => b.v - a.v).slice(0, 9).map((x) => x.s.text);

  const experience = resume.experience.map((e) => {
    const ranked = e.bullets
      .map((b, i) => ({ b, v: b.priority + tagScore(b.tags) + 2.5 * jdHits(b.text) - i * 0.01 }))
      .sort((a, b) => b.v - a.v)
      .slice(0, e.keep);
    return { ...e, bullets: ranked.map((x) => x.b.text) };
  });

  const skills = resume.skills
    .map((g, i) => ({
      group: g.group,
      items: [...g.items].sort((a, b) => jdHits(b) - jdHits(a)),
      v: tagScore(g.tags) + jdHits(g.items.join(' ')) - i * 0.01,
    }))
    .sort((a, b) => b.v - a.v);

  const summary = [resume.summaries.opening, resume.summaries[track] || resume.summaries.docs].join(' ');
  return {
    name: resume.name, location: resume.location, linkedin: resume.linkedin,
    headline: resume.headlines[track] || resume.headlines.general,
    summary, strengths, experience, earlier: resume.earlier, skills, education: resume.education,
    target: job ? `${job.title} at ${job.company}` : '',
  };
}

export function toHTML(m, contact = {}) {
  const contactLine = [m.location, contact.email, contact.phone, m.linkedin].filter(Boolean).map(esc).join(' | ');
  return `
  <h1>${esc(m.name)}</h1>
  <p class="r-headline">${esc(m.headline)}</p>
  <p class="r-contact">${contactLine}</p>
  <h2>Professional Summary</h2>
  <p>${esc(m.summary)}</p>
  <p><b>Core strengths:</b> ${m.strengths.map(esc).join(', ')}.</p>
  <h2>Work Experience</h2>
  ${m.experience.map((e) => `
    <div class="r-role">
      <p class="r-title"><b>${esc(e.title)}</b></p>
      <p class="r-meta">${esc(e.company)} | ${esc(e.location)} | ${esc(e.dates)}</p>
      <p>${esc(e.intro)}</p>
      <ul>${e.bullets.map((b) => `<li>${esc(b)}</li>`).join('')}</ul>
    </div>`).join('')}
  <p class="r-earlier">${esc(m.earlier)}</p>
  <h2>Skills</h2>
  ${m.skills.map((g) => `<p><b>${esc(g.group)}:</b> ${g.items.map(esc).join(', ')}.</p>`).join('')}
  <h2>Education</h2>
  ${m.education.map((e) => `<p>${esc(e)}</p>`).join('')}`;
}

// ---------- optional Claude polish (runs in the browser with the user's key) ----------

const POLISH_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['headline', 'summary', 'strengths', 'roles', 'notes'],
  properties: {
    headline: { type: 'string' },
    summary: { type: 'string' },
    strengths: { type: 'array', items: { type: 'string' } },
    roles: {
      type: 'array',
      items: {
        type: 'object', additionalProperties: false, required: ['company', 'bullets'],
        properties: { company: { type: 'string' }, bullets: { type: 'array', items: { type: 'string' } } },
      },
    },
    notes: { type: 'array', items: { type: 'string' } },
  },
};

const SYSTEM = `You tailor resumes for a senior technical communication leader. You receive the candidate's master resume (JSON, the only source of truth), a draft tailored resume, and a job posting.

Rewrite the draft so it reads as a strong, honest match for this job:
- Use only facts present in the master resume. Never add employers, titles, dates, tools, certifications, metrics, team sizes or achievements that are not there. Keep every number exactly as written.
- You may reorder, shorten, merge or rephrase bullets, and mirror the job's terminology where the master resume supports it (for example, call MCP-based tooling "agentic AI workflows" if the job uses that term).
- headline: one line, at most 14 words, pipe-separated phrases, aimed at this role.
- summary: 3 to 4 sentences, first person implied (no "I" at the start of every sentence), no clichés.
- strengths: 8 or 9 short phrases, most relevant first.
- roles: one entry per role in the draft, same order, same company string; keep that role's bullet count or fewer. Start bullets with strong verbs; keep each under 55 words.
- notes: 2 to 5 short, practical observations for the candidate: requirements in the posting the resume does not show (say "only add if true"), and anything to stress in a cover letter or interview.
Plain text only, no markdown.`;

export async function polishWithClaude({ apiKey, master, draft, jdText, job }) {
  const { default: Anthropic } = await import('https://cdn.jsdelivr.net/npm/@anthropic-ai/sdk@1.7.0/+esm');
  const client = new Anthropic({ apiKey, dangerouslyAllowBrowser: true });
  const user = [
    `<master_resume>\n${JSON.stringify(master)}\n</master_resume>`,
    `<draft>\n${JSON.stringify({ headline: draft.headline, summary: draft.summary, strengths: draft.strengths, roles: draft.experience.map((e) => ({ company: e.company, bullets: e.bullets })) })}\n</draft>`,
    `<job_posting>\n${job ? `Title: ${job.title}\nCompany: ${job.company}\nLocation: ${job.location}\n\n` : ''}${jdText}\n</job_posting>`,
  ].join('\n\n');
  const response = await client.beta.messages.create({
    model: 'claude-opus-5-5',
    max_tokens: 16000,
    betas: ['server-side-fallback-2026-07-01'],
    fallbacks: 'default',
    output_config: { effort: 'medium', format: { type: 'json_schema', schema: POLISH_SCHEMA } },
    system: SYSTEM,
    messages: [{ role: 'user', content: user }],
  });
  if (response.stop_reason === 'refusal') throw new Error('Claude declined this request.');
  if (response.stop_reason === 'max_tokens') throw new Error('The response was cut off. Try again.');
  const text = response.content.filter((b) => b.type === 'text').map((b) => b.text).join('');
  const out = JSON.parse(text);
  // Merge back into the draft; keep each role's metadata from the master.
  const experience = draft.experience.map((e, i) => {
    const r = out.roles.find((x) => x.company === e.company) || out.roles[i];
    return r?.bullets?.length ? { ...e, bullets: r.bullets } : e;
  });
  return { model: { ...draft, headline: out.headline, summary: out.summary, strengths: out.strengths, experience }, notes: out.notes || [] };
}
