// The whole Colab round trip against a stand-in for the CLI. Never contacts Google.
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { chmodSync, copyFileSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const at = (p) => fileURLToPath(new URL(p, import.meta.url));

function world({ gpu = 'Tesla T4', env = {}, setup = '' } = {}) {
  const fake = mkdtempSync(join(tmpdir(), 'farframe-fake-'));
  const bin = join(fake, 'bin'), root = join(fake, 'content'), job = join(fake, 'job');
  for (const d of [bin, root, job]) mkdirSync(d);
  copyFileSync(at('fake-colab.py'), join(bin, 'colab'));
  writeFileSync(join(bin, 'nvidia-smi'), `#!/bin/sh\necho "${gpu}"\n`);
  for (const f of ['colab', 'nvidia-smi']) chmodSync(join(bin, f), 0o755);
  writeFileSync(join(fake, 'setup.sh'), `${setup}\nln -s "${at('../node_modules')}" node_modules\necho setup ran\n`);
  writeFileSync(join(job, 'farframe.json'), JSON.stringify({ width: 64, height: 32, frames: 4 }));
  writeFileSync(join(job, 'index.html'), `<canvas></canvas><script>
    const c = document.querySelector('canvas'), gl = c.getContext('webgl2');
    window.farframe = { setup(j) { c.width = j.width; c.height = j.height; },
      frame(f) { gl.clearColor(f.progress, 0, 0, 1); gl.clear(gl.COLOR_BUFFER_BIT); } };</script>`);
  const options = {
    encoding: 'utf8',
    env: { ...process.env, PATH: `${bin}:${process.env.PATH}`, FAKE: fake, FAKE_SETUP: join(fake, 'setup.sh'), FARFRAME_REMOTE_ROOT: root, FARFRAME_POLL_MS: '200', ...env },
  };
  const args = (...more) => [at('../bin/farframe.js'), 'colab', job, ...more];
  return {
    job, options, args,
    run: (...more) => spawnSync(process.execPath, args(...more), options),
    calls: () => readFileSync(join(fake, 'calls'), 'utf8').trim().split('\n'),
  };
}
const count = (w, word) => w.calls().filter((c) => c.startsWith(word)).length;

test('fetches all frames, survives a network error, encodes here, releases the runtime', () => {
  const w = world();
  const r = w.run();
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stderr, /connection reset - trying again/);
  assert.equal(readdirSync(join(w.job, 'out/frames')).length, 4);
  assert.ok(statSync(join(w.job, 'out/video.mp4')).size > 0);
  assert.match(w.calls().at(-1), /^stop -s farframe-/);
  w.run(); // everything is there: no second runtime
  assert.equal(count(w, 'new'), 1);
});

test('--pull video brings back only the video', () => {
  const w = world();
  const r = w.run('--pull', 'video');
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.equal(count(w, 'new'), 1);
  assert.ok(statSync(join(w.job, 'out/video.mp4')).size > 0);
  assert.equal(readdirSync(join(w.job, 'out/frames')).length, 0);
});

test('no free runtime: the reason is shown', () => {
  const r = world({ env: { FAKE_NEW_FAILS: '1' } }).run();
  assert.equal(r.status, 1);
  assert.match(r.stderr, /too many active sessions/);
});

test('another GPU than requested is refused and released', () => {
  const w = world({ gpu: 'NVIDIA A100-SXM4-40GB' });
  const r = w.run();
  assert.equal(r.status, 1);
  assert.match(r.stderr, /asked for T4, got "NVIDIA A100/);
  assert.equal(count(w, 'stop'), 1);
});

test('a failing setup (software rendering) ends the run and releases the runtime', () => {
  const w = world({ setup: 'echo "no hardware WebGL2"; exit 1' });
  const r = w.run();
  assert.equal(r.status, 1);
  assert.match(r.stdout, /no hardware WebGL2/);
  assert.equal(count(w, 'stop'), 1);
});

test('a session the user already had is never stopped', () => {
  const w = world();
  const r = w.run('--session', 'mine');
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.equal(count(w, 'new') + count(w, 'stop'), 0);
});

test('Ctrl-C releases the runtime', async () => {
  const w = world({ setup: 'echo waiting; sleep 30' });
  const p = spawn(process.execPath, w.args(), w.options);
  p.stdout.on('data', (d) => { if (String(d).includes('waiting')) p.kill('SIGINT'); });
  const code = await new Promise((r) => p.on('close', r));
  assert.equal(code, 1);
  assert.equal(count(w, 'stop'), 1);
});
