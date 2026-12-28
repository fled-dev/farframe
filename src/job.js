// A job is a folder: a page, its assets, and farframe.json.
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

const DEFAULTS = {
  page: 'index.html', width: 1920, height: 1080, frames: 1, fps: 30, samples: 1,
  format: 'png', quality: 0.95, denoise: false, video: null, stepTimeout: 300, params: {},
};
const MARKER = 'farframe-output.json'; // identifies a folder farframe writes to

export function loadJob(dir, overrides = {}) {
  dir = resolve(dir);
  const file = join(dir, 'farframe.json');
  if (!existsSync(file)) throw new Error(`no farframe.json in ${dir}`);
  const given = JSON.parse(readFileSync(file, 'utf8'));
  const unknown = Object.keys(given).filter((k) => !(k in DEFAULTS));
  if (unknown.length) throw new Error(`unknown key in farframe.json: ${unknown.join(', ')}`);

  const config = { ...DEFAULTS, ...given };
  for (const k of ['width', 'height', 'frames', 'samples']) if (overrides[k] !== undefined) config[k] = Number(overrides[k]);
  if (overrides.denoise) config.denoise = true;
  config.video = overrides['no-video'] ? false : config.video ?? config.frames > 1;

  for (const k of ['width', 'height', 'frames', 'samples']) {
    if (!Number.isInteger(config[k]) || config[k] < 1) throw new Error(`${k} must be a positive whole number`);
  }
  if (!(config.fps > 0)) throw new Error('fps must be positive');
  if (!['png', 'jpeg'].includes(config.format)) throw new Error('format must be "png" or "jpeg"');
  if (config.video && (config.width % 2 || config.height % 2)) throw new Error('video needs an even width and height');

  const files = listFiles(dir);
  if (!files.has(config.page)) throw new Error(`page "${config.page}" not found in ${dir}`);
  return { dir, config, files, out: resolve(overrides.out ?? join(dir, 'out')) };
}

// The one definition of "what belongs to the job": it is served to the page, hashed for
// resuming, and uploaded. So what works locally also works remotely, and dotfiles (.env) never leave.
function listFiles(root, rel = '', files = new Map()) {
  for (const entry of readdirSync(join(root, rel), { withFileTypes: true })) {
    if (entry.name.startsWith('.') || entry.name === 'node_modules') continue;
    const path = rel ? `${rel}/${entry.name}` : entry.name;
    const abs = join(root, path);
    if (entry.isDirectory()) {
      if (!existsSync(join(abs, MARKER))) listFiles(root, path, files);
    } else if (statSync(abs).isFile()) {
      files.set(path, abs);
    } else {
      throw new Error(`linked folders are not supported in a job: ${path}`);
    }
  }
  return files;
}

function fingerprint({ config, files }) {
  const { video, stepTimeout, ...picture } = config; // these do not change the frames
  const hash = createHash('sha256').update(JSON.stringify(picture));
  for (const name of [...files.keys()].sort()) {
    if (name !== 'farframe.json') hash.update(`\0${name}\0`).update(readFileSync(files.get(name)));
  }
  return hash.digest('hex');
}

// Finished frames are kept between runs, but only if they came from exactly this job.
export function prepareOutput(job, fresh) {
  const marker = join(job.out, MARKER);
  const id = fingerprint(job);
  if (existsSync(marker)) {
    if (JSON.parse(readFileSync(marker, 'utf8')).job !== id) {
      if (!fresh) throw new Error(`${job.out} holds frames of a different version of this job. Use --fresh to discard them, or another --out.`);
      rmSync(join(job.out, 'frames'), { recursive: true, force: true });
    }
  } else if (existsSync(job.out) && readdirSync(job.out).length) {
    throw new Error(`${job.out} is not empty and was not made by farframe`);
  }
  mkdirSync(join(job.out, 'frames'), { recursive: true });
  writeFileSync(marker, JSON.stringify({ job: id }) + '\n');
}

export const frameName = (job, i) => `frame_${String(i).padStart(5, '0')}.${job.config.format === 'jpeg' ? 'jpg' : 'png'}`;
export const framePath = (job, i) => join(job.out, 'frames', frameName(job, i));
export const allFrames = (job) => Array.from({ length: job.config.frames }, (_, i) => i);
export const missingFrames = (job, only) => parseRange(only, job.config.frames).filter((i) => !existsSync(framePath(job, i)));

export function parseRange(text, count) {
  if (!text) return Array.from({ length: count }, (_, i) => i);
  const set = new Set();
  for (const part of text.split(',')) {
    const m = /^(\d+)(?:-(\d+))?$/.exec(part.trim());
    if (!m) throw new Error(`cannot read frame range "${part}"`);
    const [a, b] = [Number(m[1]), Number(m[2] ?? m[1])];
    if (b < a || b >= count) throw new Error(`frame range "${part}" is outside 0-${count - 1}`);
    for (let i = a; i <= b; i++) set.add(i);
  }
  return [...set].sort((a, b) => a - b);
}

export function formatRange(frames) {
  const runs = [];
  for (const i of frames) {
    const last = runs.at(-1);
    if (last && last[1] === i - 1) last[1] = i; else runs.push([i, i]);
  }
  return runs.map(([a, b]) => (a === b ? `${a}` : `${a}-${b}`)).join(',');
}
