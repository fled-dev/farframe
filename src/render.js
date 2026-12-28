import { spawnSync } from 'node:child_process';
import { existsSync, renameSync, writeFileSync } from 'node:fs';
import { cpus } from 'node:os';
import { join } from 'node:path';
import { launch } from './browser.js';
import { installDriver } from './driver.js';
import { allFrames, framePath, missingFrames, prepareOutput } from './job.js';
import { denoise, encode, findDenoiser } from './post.js';
import { serve } from './server.js';

const ATTEMPTS = 3;

export async function render(job, options = {}) {
  const { config } = job;
  prepareOutput(job, options.fresh);
  if (config.denoise) findDenoiser(); // fail now, not after the first frame

  const queue = missingFrames(job, options.only);
  const status = trackStatus(job, queue.length);
  if (queue.length) {
    const server = await serve(job.files, (i) => `${framePath(job, i)}.part`);
    let failure; // the first worker to give up stops the others after their current frame
    try {
      const first = await launch({ allowSoftware: options['allow-software'] });
      const workers = Math.min(queue.length, options.workers ? Number(options.workers) : autoWorkers(config));
      if (!(workers >= 1)) throw new Error('--workers must be at least 1');
      status.start(first.gpu.renderer, workers);
      await Promise.all(Array.from({ length: workers }, (_, id) =>
        work(job, queue, server, status, id, options, id === 0 ? first : null, () => failure)
          .catch((e) => { failure ??= e; })));
      if (failure) throw failure;
    } catch (e) {
      status.end('failed', e.message);
      throw e;
    } finally {
      server.close();
    }
  }

  if (config.video) {
    if (allFrames(job).every((i) => existsSync(framePath(job, i)))) console.log(`video   ${encode(job)}`);
    else console.log('video   skipped, not all frames are there yet');
  }
  status.end('done');
  console.log(`frames  ${join(job.out, 'frames')}`);
}

async function work(job, queue, server, status, id, options, session, stopped) {
  let page, attempts = 0;
  const { stepTimeout } = job.config;
  try {
    while (queue.length && !stopped()) {
      const index = queue.shift();
      const started = Date.now();
      try {
        session ??= await launch({ allowSoftware: options['allow-software'] });
        page ??= await openPage(session.browser, job, server);
        const call = (fn, arg) => limit(page.evaluate(fn, arg), stepTimeout, `frame ${index}`);
        await call((i) => window.__farframe.begin(i), index);
        for (let n = 0; n < job.config.samples;) {
          n = await call(() => window.__farframe.step());
          status.progress(id, n / job.config.samples);
        }
        await call((url) => window.__farframe.save(url), server.frameUrl(index));
        const part = `${framePath(job, index)}.part`;
        if (job.config.denoise) denoise(part, job.config);
        renameSync(part, framePath(job, index)); // a frame that exists under its final name is complete
        status.frame(id, index, Date.now() - started);
        attempts = 0;
      } catch (e) {
        // Crashed browser, lost context, hang: start over with a new browser.
        await session?.browser.close().catch(() => {});
        session = page = null;
        queue.unshift(index);
        status.progress(id, 0);
        const reason = e.message.replace(/^page\.\w+: /, '').split('\n')[0];
        if (++attempts >= ATTEMPTS) throw new Error(`frame ${index} failed ${ATTEMPTS} times: ${reason}`);
        console.error(`frame ${index}: ${reason} - retrying in a new browser`);
      }
    }
  } finally {
    await session?.browser.close().catch(() => {});
  }
}

async function openPage(browser, job, server) {
  const { page: path, stepTimeout, ...config } = job.config;
  const page = await browser.newPage({ viewport: { width: 1280, height: 720 }, deviceScaleFactor: 1 });
  let lastError = '';
  page.on('pageerror', (e) => { lastError = e.message; console.error(`page: ${e.message}`); });
  page.on('console', (m) => { if (['error', 'warning'].includes(m.type())) console.error(`page: ${m.text()}`); });
  page.on('response', (r) => { if (r.status() >= 400) console.error(`page: ${r.status()} ${r.url()}`); });
  await page.addInitScript(installDriver);
  await page.goto(`${server.base}/${path.split('/').map(encodeURIComponent).join('/')}`);
  await page.waitForFunction(() => window.farframe, null, { timeout: 60_000 })
    .catch(() => { throw new Error(`the page never set window.farframe${lastError && ` (${lastError})`}`); });
  await limit(page.evaluate((c) => window.__farframe.setup(c), config), stepTimeout, 'setup');
  return page;
}

function limit(promise, seconds, what) {
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error(`${what}: no progress for ${seconds} s (stepTimeout)`)), seconds * 1000);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

// Path tracing keeps the GPU busy from a single browser. Light frames are limited by readback and
// PNG encoding on the CPU, so more browsers help, as long as GPU memory lasts.
function autoWorkers({ samples }) {
  if (process.platform === 'darwin' || samples > 1) return 1;
  const smi = spawnSync('nvidia-smi', ['--query-gpu=memory.free', '--format=csv,noheader,nounits'], { encoding: 'utf8' });
  const freeMb = parseInt(smi.stdout, 10) || 0;
  return Math.max(1, Math.min(4, cpus().length, Math.floor(freeMb / 3000)));
}

// status.json is the interface for anything watching from outside.
function trackStatus(job, todo) {
  const file = join(job.out, 'status.json');
  const total = job.config.frames;
  const partial = {};
  const s = { state: 'rendering', total, done: total - missingFrames(job).length, etaSeconds: null, renderer: null, workers: 0 };
  let began, finished = 0, timer, printed = 0;

  function write() {
    const work = finished + Object.values(partial).reduce((a, b) => a + b, 0);
    if (began && work > 0) s.etaSeconds = Math.round(((Date.now() - began) / 1000 / work) * (todo - work));
    writeFileSync(`${file}.tmp`, JSON.stringify({ ...s, updated: new Date().toISOString() }, null, 2) + '\n');
    renameSync(`${file}.tmp`, file);
  }
  return {
    start(renderer, workers) {
      Object.assign(s, { renderer, workers });
      began = Date.now();
      console.log(`gpu     ${renderer}\njob     ${todo} of ${total} frames to render, ${workers} browser(s)`);
      write();
      timer = setInterval(write, 2000);
    },
    progress(id, part) { partial[id] = part; },
    frame(id, index, ms) {
      partial[id] = 0;
      finished++;
      s.done++;
      write();
      if (Date.now() - printed < 2000 && finished < todo) return; // light frames would flood the log
      printed = Date.now();
      console.log(`frame ${index}  ${(ms / 1000).toFixed(1)} s  (${s.done}/${total}, ${formatTime(s.etaSeconds)} left)`);
    },
    end(state, error) {
      clearInterval(timer);
      began = null;
      Object.assign(s, { state, error, etaSeconds: state === 'done' ? 0 : null });
      write();
    },
  };
}

export function formatTime(s) {
  if (s == null) return '?';
  if (s < 90) return `${s} s`;
  return s < 5400 ? `${Math.round(s / 60)} min` : `${(s / 3600).toFixed(1)} h`;
}
