import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

const root = new URL('../', import.meta.url);
const command = 'node --test "test/**/*.test.mjs"';
const escape = value => value.replace(/[.*+?^\x24{}()|[\]\\]/g, '\\$&');

function rootBlock(source, name) {
  const lines = source.split(/\r?\n/);
  const start = lines.findIndex(line => line.startsWith(name + ':'));
  assert.notEqual(start, -1, 'Missing top-level ' + name);
  const nested = [];
  for (const line of lines.slice(start + 1)) {
    if (/^[^\s#]/.test(line)) break;
    if (line.trim() && !line.trimStart().startsWith('#')) nested.push(line);
  }
  return [lines[start], ...nested].join('\n');
}

test('C12 accepts the documented least-privilege CI configuration', () => {
  const ci = readFileSync(new URL('.github/workflows/ci.yml', root), 'utf8');
  const triggers = rootBlock(ci, 'on');
  assert.match(triggers, /(?:^|\n)\s+push\s*:|^on:\s*\[[^\]\n]*\bpush\b/m);
  assert.match(triggers, /(?:^|\n)\s+pull_request\s*:|^on:\s*\[[^\]\n]*\bpull_request\b/m);

  const permissions = rootBlock(ci, 'permissions');
  assert.match(permissions, /^permissions:\s*(?:\n\s+contents:\s*read|\{\s*contents:\s*read\s*\})\s*$/);
  assert.equal([...ci.matchAll(/^\s*permissions\s*:/gm)].length, 1, 'Job must not override read-only permissions');

  const jobs = rootBlock(ci, 'jobs');
  assert.match(jobs, /^\s+timeout-minutes:\s*(?:[1-9]|[12][0-9]|30)\s*(?:#.*)?$/m);
  const actions = [...jobs.matchAll(/^\s*(?:-\s+)?uses:\s*["']?([^\s"']+)/gm)].map(match => match[1]);
  assert.ok(actions.some(action => action.startsWith('actions/setup-node@')));
  assert.ok(actions.every(action => action.startsWith('actions/')));
  const setup = jobs.split(/^\s*-\s+(?=name:|uses:|run:)/m)
    .find(step => /(?:^|\n)\s*uses:\s*["']?actions\/setup-node@/.test(step));
  assert.ok(setup, 'Expected an actions/setup-node step');
  assert.match(setup, /^\s*node-version:\s*["']?(\d+)(?:\.x|(?:\.\d+){1,2})?["']?\s*(?:#.*)?$/m);
  const major = Number(setup.match(/^\s*node-version:\s*["']?(\d+)/m)[1]);
  assert.ok(major >= 22, 'Expected Node 22 or later');
  assert.match(jobs, new RegExp('^\\s*(?:-\\s+)?run:\\s*(?:(?:[|>]\\s*\\n)\\s*)?' + escape(command) + '\\s*$', 'm'));
});

test('C14 accepts the documented command under Running the tests', () => {
  const readme = readFileSync(new URL('README.md', root), 'utf8');
  const lines = readme.split(/\r?\n/);
  const heading = lines.findIndex(line => /^#{1,6}\s+Running the tests\s*#*\s*$/.test(line));
  assert.notEqual(heading, -1, 'Missing Running the tests heading');
  const body = lines.slice(heading + 1);
  const next = body.findIndex(line => /^#{1,6}\s+\S/.test(line));
  assert.ok((next === -1 ? body : body.slice(0, next)).join('\n').includes(command));
});
