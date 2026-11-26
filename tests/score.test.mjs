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

test('engineering roles with DevEx in the title are dropped, docs engineers kept', () => {
  assert.equal(s('Staff Software Engineer, Developer Experience', 'Bengaluru'), null);
  assert.equal(s('Engineering Manager, APIs and DevEx', 'Remote'), null);
  assert.ok(s('Documentation Engineer', 'Pune')?.score > 40);
  assert.ok(s('Developer Advocate', 'Bengaluru'));
});
