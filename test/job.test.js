import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { formatRange, loadJob, parseRange, prepareOutput } from '../src/job.js';

function folder(config = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'farframe-test-'));
  writeFileSync(join(dir, 'index.html'), '<canvas></canvas>');
  writeFileSync(join(dir, 'farframe.json'), JSON.stringify(config));
  return dir;
}

test('frame ranges survive a round trip and reject nonsense', () => {
  assert.deepEqual(parseRange('0-2,7', 10), [0, 1, 2, 7]);
  assert.equal(formatRange([0, 1, 2, 7]), '0-2,7');
  assert.equal(parseRange(undefined, 3).length, 3);
  assert.throws(() => parseRange('8-12', 10), /outside/);
  assert.throws(() => parseRange('a', 10), /cannot read/);
});

test('dotfiles and node_modules are never part of a job', () => {
  const dir = folder();
  writeFileSync(join(dir, '.env'), 'SECRET=1');
  mkdirSync(join(dir, 'node_modules'));
  writeFileSync(join(dir, 'node_modules', 'x.js'), '');
  assert.deepEqual([...loadJob(dir).files.keys()].sort(), ['farframe.json', 'index.html']);
});

test('typos and impossible values in farframe.json are errors', () => {
  assert.throws(() => loadJob(folder({ widht: 5 })), /unknown key.*widht/);
  assert.throws(() => loadJob(folder({ samples: 0 })), /samples/);
  assert.throws(() => loadJob(folder({ frames: 2, width: 101 })), /even/);
});

test('frames of a changed job are not mixed with new ones', () => {
  const dir = folder();
  prepareOutput(loadJob(dir));
  prepareOutput(loadJob(dir)); // unchanged: fine
  assert.throws(() => prepareOutput(loadJob(dir, { samples: '9' })), /different version/);
  prepareOutput(loadJob(dir, { samples: '9' }), true);
});

test('a folder farframe did not make is left alone', () => {
  const dir = folder();
  assert.throws(() => prepareOutput(loadJob(dir, { out: dir }), true), /not made by farframe/);
});
