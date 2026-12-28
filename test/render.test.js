// Real browser. Software rendering is allowed here, so this also runs on machines without a GPU.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const CLI = fileURLToPath(new URL('../bin/farframe.js', import.meta.url));
const PAGE = `<canvas></canvas><script>
const canvas = document.querySelector('canvas'), gl = canvas.getContext('webgl2');
let sum;
window.farframe = {
  setup(job) { canvas.width = job.width; canvas.height = job.height; },
  frame(f) { sum = 0; this.f = f; },
  sample() { sum++; },
  finish() { BREAK; gl.clearColor(this.f.index / 10, sum / 10, 1, 1); gl.clear(gl.COLOR_BUFFER_BIT); },
};
</script>`;

function job(config, page = PAGE.replace('BREAK;', '')) {
  const dir = mkdtempSync(join(tmpdir(), 'farframe-test-'));
  writeFileSync(join(dir, 'index.html'), page);
  writeFileSync(join(dir, 'farframe.json'), JSON.stringify({ width: 64, height: 32, ...config }));
  return dir;
}
const farframe = (...args) => spawnSync(process.execPath, [CLI, ...args, '--allow-software'], { encoding: 'utf8' });
const status = (dir) => JSON.parse(readFileSync(join(dir, 'out/status.json')));
const pixel = (file) => [...spawnSync('ffmpeg', ['-v', 'error', '-i', file, '-frames:v', '1', '-pix_fmt', 'rgb24', '-f', 'rawvideo', '-']).stdout.subarray(0, 3)];

test('renders frames and a video, with all samples, in parallel, and resumes', () => {
  const dir = job({ frames: 6, samples: 5 });
  const first = farframe('render', dir, '--workers', '2');
  assert.equal(first.status, 0, first.stderr);
  assert.equal(readdirSync(join(dir, 'out/frames')).length, 6);
  assert.ok(statSync(join(dir, 'out/video.mp4')).size > 0);
  const [r, g, b] = pixel(join(dir, 'out/frames/frame_00004.png'));
  assert.ok(Math.abs(r - 102) <= 1 && Math.abs(g - 128) <= 1 && b === 255, `${r} ${g} ${b}`);

  const kept = statSync(join(dir, 'out/frames/frame_00000.png')).mtimeMs;
  rmSync(join(dir, 'out/frames/frame_00003.png'));
  const second = farframe('render', dir);
  assert.match(second.stdout, /1 of 6 frames to render/);
  assert.equal(statSync(join(dir, 'out/frames/frame_00000.png')).mtimeMs, kept);
  assert.deepEqual([status(dir).state, status(dir).done], ['done', 6]);
});

test('a frame that keeps failing ends the run with the reason, and keeps the good frames', () => {
  const dir = job({ frames: 3, video: false }, PAGE.replace('BREAK;', 'if (this.f.index === 1) throw new Error("boom");'));
  const r = farframe('render', dir);
  assert.equal(r.status, 1);
  assert.match(r.stderr, /frame 1 failed 3 times: .*boom/);
  assert.deepEqual(readdirSync(join(dir, 'out/frames')).filter((f) => f.endsWith('.png')), ['frame_00000.png']);
  assert.equal(status(dir).state, 'failed');
});

test('a hanging page is stopped', () => {
  const r = farframe('render', job({ stepTimeout: 1 }, PAGE.replace('BREAK;', 'return new Promise(() => {});')));
  assert.equal(r.status, 1);
  assert.match(r.stderr, /no progress for 1 s/);
});
