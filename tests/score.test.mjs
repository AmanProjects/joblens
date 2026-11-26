import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { compileProfile, scoreJob } from '../scripts/lib/score.mjs';

const cp = compileProfile(JSON.parse(readFileSync(new URL('../config/profile.json', import.meta.url))));
const s = (title, location = 'Hyderabad, India', description = '', remote = false) => scoreJob(cp, { title, location, description, remote });

test('leadership docs roles in Hyderabad score excellent', () => {
  const r = s('Manager, Technical Writing', 'Hyderabad, Telangana, India', 'Lead a team of writers on API and SDK docs, docs-as-code, generative AI and MCP.');
  assert.ok(r.score >= 75, JSON.stringify(r));
  assert.equal(r.fit, 'india');
});
test('documentation manager variants match', () => {
  for (const t of ['Documentation Manager', 'Head of Documentation', 'Senior Manager, Content Design', 'Technical Publications Manager', 'Content Operations Lead', 'Director, Developer Documentation'])
    assert.ok(s(t)?.score >= 60, t);
});
test('irrelevant and junior roles are dropped or low', () => {
  assert.equal(s('Software Engineer'), null);
  assert.equal(s('Content Moderator'), null);
  assert.equal(s('Technical Writing Intern'), null);
  assert.equal(s('Medical Writer'), null);
  assert.ok(s('Associate Technical Writer').score < 40);
});
test('remote US-only ranks below remote worldwide', () => {
  const us = s('Senior Technical Writer', 'Remote - US');
  const ww = s('Senior Technical Writer', 'Remote (Worldwide)');
  assert.equal(us.fit, 'remote-restricted');
  assert.equal(ww.fit, 'remote');
  assert.ok(ww.score > us.score);
});
test('description restriction catches remote roles', () => {
  assert.equal(s('Staff Technical Writer', 'Remote', 'You must be located in the United States.').fit, 'remote-restricted');
});
test('onsite outside India is penalised', () => {
  const r = s('Staff Technical Writer', 'San Francisco, CA');
  assert.equal(r.fit, 'elsewhere');
  assert.ok(r.score < s('Staff Technical Writer', 'Pune, India').score - 20);
});

test('engineering and developer-experience roles are dropped, docs engineers kept', () => {
  assert.equal(s('Staff Software Engineer, Developer Experience', 'Bengaluru'), null);
  assert.equal(s('Developer Experience Lead', 'Bengaluru'), null);
  assert.equal(s('Developer Advocate', 'Bengaluru'), null);
  assert.equal(s('Machine Learning Engineering Manager', 'Hyderabad'), null);
  assert.equal(s('AI Trainer - Writing', 'Remote'), null);
  assert.ok(s('Documentation Engineer', 'Pune')?.score > 40);
});
test('AI-in-techcomm roles rank at the top', () => {
  const r = s('AI Content Strategist', 'Hyderabad', 'Use LLMs and agentic workflows to transform documentation. Build RAG-ready structured content.');
  assert.ok(r.score >= 80, JSON.stringify(r));
  assert.ok(r.domains.includes('ai'));
  assert.ok(s('Manager, Knowledge Management and GenAI', 'Bengaluru').score >= 70);
  assert.ok(s('Knowledge Engineer', 'Remote (Worldwide)'));
});
test('learning and training roles match and are tagged', () => {
  const r = s('Learning & Development Manager', 'Hyderabad', 'Lead instructional design and e-learning with generative AI.');
  assert.ok(r.score >= 70, JSON.stringify(r));
  assert.ok(r.domains.includes('learning'));
  assert.ok(s('Senior Instructional Designer', 'Pune').score >= 40);
});
test('semiconductor companies and docs are tagged', () => {
  const r = scoreJob(cp, { title: 'Technical Documentation Manager', company: 'Qualcomm', location: 'Hyderabad, India', description: '' });
  assert.ok(r.domains.includes('semi'));
  const r2 = s('Staff Technical Writer', 'Bengaluru', 'Document FPGA and SoC tools for our silicon customers.');
  assert.ok(r2.domains.includes('semi'));
});
test('visa sponsorship turns a global role into a candidate; explicit "no" does not', () => {
  const yes = s('Senior Manager, Technical Writing', 'Amsterdam, Netherlands', 'We offer visa sponsorship and a relocation package.');
  assert.equal(yes.fit, 'global-visa');
  assert.equal(yes.visa, 'yes');
  const no = s('Senior Manager, Technical Writing', 'Dublin, Ireland', 'Relocation support available. We are unable to sponsor visas for this role.');
  assert.equal(no.visa, 'no');
  assert.equal(no.fit, 'elsewhere');
  assert.ok(yes.score > no.score + 15);
  assert.equal(s('Staff Technical Writer', 'Berlin', '').visa, 'unknown');
});
