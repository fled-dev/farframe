#!/usr/bin/env node
import { parseArgs } from 'node:util';
import { loadJob } from '../src/job.js';

const HELP = `farframe - render WebGL pages frame by frame, here or on a Colab GPU

  farframe check                   show which GPU the headless browser gets; fails on software rendering
  farframe render <job>            render on this machine
  farframe colab  <job> [--gpu T4] render on a fresh Colab runtime, fetch the frames, release the runtime

Job overrides       --width N --height N --frames N --samples N --denoise
Both                --out DIR (default <job>/out)   --only 0-9,20   --workers N   --no-video
                    --fresh (discard frames of an earlier, different job in --out)
render / check      --allow-software (tests only)
colab               --gpu T4|L4|G4|A100|H100   --any-gpu   --high-mem   --pull frames|video
                    --session NAME (use a runtime you already have; it is not released)   --keep
`;

const str = { type: 'string' }, flag = { type: 'boolean' };

try {
  const { values: o, positionals: [command, dir] } = parseArgs({
    allowPositionals: true,
    options: {
      width: str, height: str, frames: str, samples: str, denoise: flag,
      out: str, only: str, workers: str, 'no-video': flag, fresh: flag, 'allow-software': flag,
      gpu: str, 'any-gpu': flag, 'high-mem': flag, pull: str, session: str, keep: flag, help: flag,
    },
  });
  if (o.help || !command) {
    console.log(HELP);
  } else if (command === 'check') {
    const { launch } = await import('../src/browser.js');
    const { browser, gpu } = await launch({ allowSoftware: o['allow-software'] });
    await browser.close();
    console.log(`OK  ${gpu.renderer}\n    ANGLE backend: ${gpu.backend}, max texture ${gpu.maxTexture}, float targets: ${gpu.floatTargets}`);
  } else if (command === 'render' || command === 'colab') {
    if (!dir) throw new Error(`usage: farframe ${command} <job folder>`);
    const job = loadJob(dir, o);
    const run = command === 'render' ? (await import('../src/render.js')).render : (await import('../src/colab.js')).colab;
    await run(job, o);
  } else {
    throw new Error(`unknown command "${command}"\n\n${HELP}`);
  }
} catch (e) {
  console.error(`farframe: ${e.message}`);
  process.exitCode = 1;
}
