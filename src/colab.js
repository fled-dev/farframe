// Run a job on a Colab runtime through Google's official CLI (https://github.com/googlecolab/google-colab-cli).
import { spawn, spawnSync } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { appendFileSync, copyFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { allFrames, formatRange, frameName, framePath, missingFrames, prepareOutput } from './job.js';
import { encode } from './post.js';
import { formatTime } from './render.js';

const HOME = fileURLToPath(new URL('..', import.meta.url));
const REMOTE_PY = readFileSync(new URL('./colab-remote.py', import.meta.url), 'utf8');
const REMOTE_ROOT = process.env.FARFRAME_REMOTE_ROOT ?? '/content'; // changed by the tests
const POLL_MS = Number(process.env.FARFRAME_POLL_MS ?? 15_000);
const CHUNK = 32 << 20;
const GPUS = { T4: /\bT4\b/, L4: /\bL4\b/, G4: /RTX PRO 6000/i, A100: /\bA100\b/, H100: /\bH100\b/ };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export async function colab(job, options) {
  const gpu = (options.gpu ?? 'T4').toUpperCase();
  const pull = options.pull ?? 'frames';
  if (!GPUS[gpu]) throw new Error(`--gpu must be one of ${Object.keys(GPUS).join(', ')}`);
  if (!['frames', 'video'].includes(pull)) throw new Error('--pull must be frames or video');
  if (pull === 'video' && (!job.config.video || options.only)) throw new Error('--pull video needs a job with video, and all of its frames');
  if (spawnSync('colab', ['version']).error) throw new Error('the Colab CLI is missing: uv tool install google-colab-cli');

  prepareOutput(job, options.fresh);
  const todo = pull === 'video' ? allFrames(job) : missingFrames(job, options.only);
  if (!todo.length) return finish(job, pull);

  const id = `farframe-${randomBytes(3).toString('hex')}`;
  const session = options.session ?? id;
  const owned = !options.session;
  const root = `${REMOTE_ROOT}/${id}`;
  const temp = mkdtempSync(join(tmpdir(), 'farframe-'));

  // Ctrl-C must still release the runtime, so it only raises a flag and ends the running call.
  let aborted = false, child = null, allocating = false;
  const abort = () => {
    console.error(aborted ? 'farframe: already stopping, please wait' : '\nfarframe: stopping');
    aborted = true;
    if (!allocating && child) try { process.kill(-child.pid); } catch { /* already gone */ } // its whole process group
  };
  const signals = ['SIGINT', 'SIGTERM', 'SIGHUP'];

  function cli(args, { input, quiet } = {}) {
    if (aborted) throw new Error('interrupted');
    return new Promise((resolve, reject) => {
      // detached: a Ctrl-C in the terminal reaches farframe, not the CLI
      child = spawn('colab', args, { detached: true, stdio: ['pipe', 'pipe', 'pipe'] });
      let text = '', tail = '';
      child.stdout.on('data', (d) => { text += d; if (!quiet) process.stdout.write(d); });
      child.stderr.on('data', (d) => { tail = (tail + d).slice(-2000); if (!quiet) process.stderr.write(d); });
      child.stdin.on('error', () => {});
      child.stdin.end(input ?? '');
      child.on('error', reject);
      child.on('close', (code) => {
        child = null;
        if (aborted) reject(new Error('interrupted'));
        else if (code) reject(new Error(`colab ${args[0]} failed: ${(tail.trim() || text.trim()).split('\n').slice(-3).join(' / ')}`));
        else resolve(text);
      });
    });
  }

  // Call one function of colab-remote.py in the kernel.
  async function remote(fn, args, { timeout = 120, quiet = true } = {}) {
    const literal = JSON.stringify(JSON.stringify(args)); // a JSON string is also a valid Python string
    const text = await cli(['exec', '-s', session, '--timeout', String(timeout)], { input: `${REMOTE_PY}\n${fn}(*json.loads(${literal}))\n`, quiet });
    const line = text.split('\n').findLast((l) => l.startsWith('@@farframe '));
    return line && JSON.parse(line.slice(11));
  }

  async function upload(name, folder) {
    const file = join(temp, `${name}.tgz`);
    const tar = spawnSync('tar', ['--no-xattrs', '-czf', file, '-C', folder, '.'], { env: { ...process.env, COPYFILE_DISABLE: '1' }, encoding: 'utf8' });
    if (tar.status) throw new Error(`tar failed: ${tar.stderr}`);
    const data = readFileSync(file);
    let count = 0;
    for (let at = 0; at < data.length; at += CHUNK, count++) {
      writeFileSync(`${file}.${count}`, data.subarray(at, at + CHUNK));
      await cli(['upload', '-s', session, `${file}.${count}`, `${root}/${name}.tgz.${count}`], { quiet: true });
    }
    await remote('receive', [root, name, count, sha256(data)]);
    console.log(`upload  ${name} (${(data.length / 1e6).toFixed(1)} MB)`);
  }

  async function download({ path, count, sha }) {
    const pieces = [];
    for (let i = 0; i < count; i++) {
      const piece = join(temp, `piece.${i}`);
      for (let attempt = 1; ; attempt++) {
        try {
          await cli(['download', '-s', session, `${path}.${i}`, piece], { quiet: true });
          break;
        } catch (e) {
          if (aborted || attempt >= 5) throw e;
          console.error(`farframe: ${e.message} - trying again (${attempt}/5)`);
          await sleep(POLL_MS);
        }
      }
      pieces.push(readFileSync(piece));
    }
    const data = Buffer.concat(pieces);
    if (sha256(data) !== sha) throw new Error('a download arrived damaged');
    return data;
  }

  const wanted = new Set(todo.map((i) => frameName(job, i)));
  async function fetchFrames(pack) {
    const [tar, dir] = [join(temp, 'pack.tar'), join(temp, 'pack')];
    writeFileSync(tar, await download(pack));
    rmSync(dir, { recursive: true, force: true });
    mkdirSync(dir);
    if (spawnSync('tar', ['-xf', tar, '-C', dir]).status) throw new Error('could not unpack frames');
    for (const name of readdirSync(dir)) {
      if (!wanted.has(name)) continue;
      const target = join(job.out, 'frames', name);
      copyFileSync(join(dir, name), `${target}.part`); // the temp folder may be on another disk
      renameSync(`${target}.part`, target);
    }
  }

  async function follow() {
    let offset = 0, failures = 0, silent = 0;
    for (;;) {
      let r;
      try {
        const have = pull === 'frames' ? todo.filter((i) => existsSync(framePath(job, i))).map((i) => frameName(job, i)) : [];
        r = await remote('poll', [root, have, offset, pull === 'frames']);
        if (r.pack) await fetchFrames(r.pack);
        failures = 0;
      } catch (e) {
        if (aborted || ++failures >= 10) throw e;
        console.error(`farframe: ${e.message} - trying again (${failures}/10)`);
        await sleep(POLL_MS);
        continue;
      }
      offset = r.offset;
      if (r.log) appendFileSync(join(job.out, 'colab.log'), r.log);
      if (r.status) {
        const done = pull === 'frames' ? job.config.frames - missingFrames(job).length : r.status.done;
        writeFileSync(join(job.out, 'status.json'), JSON.stringify({ ...r.status, done }, null, 2) + '\n');
        if (r.exit === null) console.log(`remote  ${r.status.done} rendered, ${done} here of ${job.config.frames}, ${formatTime(r.status.etaSeconds)} left`);
      }
      if (r.more) continue;
      if (r.exit === 0) return;
      if (r.exit !== null) throw new Error(`the remote render failed:\n${readFileSync(join(job.out, 'colab.log'), 'utf8').trim().split('\n').slice(-8).join('\n')}`);
      // status.json is rewritten every 2 s, except while the video is encoded or a frame is denoised.
      silent = r.age === null ? silent + POLL_MS / 1000 : r.age;
      if (silent > 1800) throw new Error('the remote render stopped responding');
      await sleep(POLL_MS);
    }
  }

  let requested = false;
  for (const s of signals) process.on(s, abort);
  // Keep a Mac awake for as long as this process runs. While it sleeps, nobody releases the runtime.
  if (process.platform === 'darwin') spawn('caffeinate', ['-i', '-w', String(process.pid)], { stdio: 'ignore' }).unref();
  try {
    // First call with the terminal attached: this is where the CLI asks for a login if it needs one.
    if (spawnSync('colab', ['sessions'], { stdio: 'inherit' }).status) throw new Error('the Colab CLI is not ready, see above');
    if (owned) {
      requested = allocating = true;
      try {
        await cli(['new', '-s', session, '--gpu', gpu, ...(options['high-mem'] ? ['--high-mem'] : [])]);
      } finally {
        allocating = false;
      }
    }
    const { gpu: got } = await remote('begin', [root]);
    console.log(`gpu     ${got || 'none'}`);
    if (!got) throw new Error('this runtime has no GPU');
    if ((owned || options.gpu) && !options['any-gpu'] && !GPUS[gpu].test(got)) {
      throw new Error(`asked for ${gpu}, got "${got}", which may cost more or be slower. Use --any-gpu to accept it.`);
    }

    const tool = join(temp, 'tool'), staged = join(temp, 'staged');
    for (const f of ['bin', 'src', 'scripts', 'package.json', 'package-lock.json']) cpSync(join(HOME, f), join(tool, f), { recursive: true });
    for (const [name, abs] of job.files) {
      mkdirSync(dirname(join(staged, name)), { recursive: true });
      copyFileSync(abs, join(staged, name));
    }
    writeFileSync(join(staged, 'farframe.json'), JSON.stringify({ ...job.config, video: pull === 'video' })); // with command line overrides
    await upload('farframe', tool);
    await upload('job', staged);

    console.log('setup   installing Chromium and checking the GPU, this takes a few minutes');
    await remote('run', [`${root}/farframe`, ['bash', 'scripts/setup-colab.sh', ...(job.config.denoise ? ['--oidn'] : [])]], { timeout: 0, quiet: false });
    await remote('start', [root, [
      'node', 'bin/farframe.js', 'render', `${root}/job`, '--out', `${root}/out`, '--only', formatRange(todo),
      ...(options.workers ? ['--workers', options.workers] : []),
    ]]);
    await follow();
    if (pull === 'video') {
      const r = await remote('offer_file', [`${root}/out/video.mp4`]);
      writeFileSync(join(job.out, 'video.mp4'), await download(r));
    }
  } finally {
    if (requested && !options.keep) release(session);
    else if (requested || !owned) console.log(`session ${session} is still running and uses credits. Release it with: colab stop -s ${session}`);
    for (const s of signals) process.off(s, abort);
    rmSync(temp, { recursive: true, force: true });
  }
  finish(job, pull);
}

function release(session) {
  const r = spawnSync('colab', ['stop', '-s', session], { encoding: 'utf8', timeout: 120_000, detached: true });
  if (r.status === 0) return console.log('runtime released');
  console.error(`\n!! Could not confirm that session ${session} was released. It may still use credits.\n!! Check with: colab sessions   Release with: colab stop -s ${session}\n`);
}

function finish(job, pull) {
  if (pull === 'frames') {
    console.log(`frames  ${join(job.out, 'frames')}`);
    if (!job.config.video) return;
    if (missingFrames(job).length) return console.log('video   skipped, not all frames are there yet');
    encode(job);
  }
  console.log(`video   ${join(job.out, 'video.mp4')}`);
}

const sha256 = (data) => createHash('sha256').update(data).digest('hex');
