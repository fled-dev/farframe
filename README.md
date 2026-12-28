<h1>
  <picture>
    <source media="(prefers-reduced-motion: reduce)" srcset="docs/banner-still.png">
    <img src="docs/banner.webp" alt="farframe: renders heavy WebGL pages on a Colab GPU" width="100%">
  </picture>
</h1>

**Renders heavy WebGL pages on a Colab GPU.** The banner is one of them: [`examples/banner`](examples/banner), rendered with farframe.

[![Open in Colab](https://colab.research.google.com/assets/colab-badge.svg)](https://colab.research.google.com/github/fled-dev/farframe/blob/main/notebooks/farframe.ipynb)
[![test](https://github.com/fled-dev/farframe/actions/workflows/test.yml/badge.svg)](https://github.com/fled-dev/farframe/actions/workflows/test.yml)

You have a page that draws something expensive: a three.js film, a path traced still, a thousand frames in 4K. farframe renders it in headless Chromium, on your own machine or on a rented Google Colab GPU. The command and the result are the same.

```bash
farframe render my-scene            # here
farframe colab  my-scene --gpu T4   # there: rent, render, fetch the frames, release
```

| ![Glass and lacquer marbles, path traced](docs/marbles.jpg) | ![A twisted ribbon of coloured slats](docs/three-ribbon.jpg) |
|---|---|
| [`examples/marbles`](examples/marbles): path tracer in plain WebGL2, 60 samples, denoised | [`examples/three-ribbon`](examples/three-ribbon): three.js, a 4 second loop |

- **Never renders on the CPU by accident.** On Colab, headless Chromium falls back to software rendering without an error. farframe registers the NVIDIA driver, checks the actual renderer, and stops if it is not a GPU.
- **Resumes.** Finished frames are kept and skipped, also when a Colab runtime disappears halfway. Frames from a changed job are never mixed in.
- **Watches your credits.** It releases the runtime at the end, after an error and on Ctrl-C, and refuses a different GPU than the one you asked for.
- **Small.** One dependency (`playwright-core`), no build step.

> **Status: early.** The GPU setup was verified by hand on a Colab T4 (driver 580, Ubuntu 24.04). Local rendering is tested on macOS. The full `farframe colab` round trip is so far tested only against a stand-in for the Colab CLI, and the notebook has not been run on Colab yet. Start with a small job.

## Install

Needs Node 22 or newer, and ffmpeg for video.

```bash
git clone https://github.com/fled-dev/farframe && cd farframe
npm install && npm link
npx playwright-core install chromium
farframe check
```

For `farframe colab` you also need Google's [Colab CLI](https://github.com/googlecolab/google-colab-cli) (macOS and Linux) and a Google account with access to the GPU you want:

```bash
uv tool install google-colab-cli
```

Without a terminal, use the [notebook](https://colab.research.google.com/github/fled-dev/farframe/blob/main/notebooks/farframe.ipynb).

## Your page

A job is a folder with a page and a `farframe.json`:

```json
{ "width": 1920, "height": 1080, "frames": 240, "fps": 30 }
```

The page tells farframe how to draw one frame:

```js
window.farframe = {
  canvas: renderer.domElement,             // optional, default: the first <canvas>
  setup({ width, height, params }) { },    // once: size the canvas, load assets
  frame({ index, time, progress }) { },    // draw frame `index`; time in seconds, progress from 0 to below 1
  sample(frame, i) { },                    // optional: called `samples` times per frame, for path tracing
  finish(frame) { },                       // optional: tone map and draw the result to the canvas
};
```

Every function may be async. Two rules:

1. **A frame depends only on its number.** No clock, no unseeded `Math.random()`, nothing carried over from the previous frame. Frames are rendered in any order and by several browsers.
2. **Keep single draw calls short.** The GPU driver may kill one that runs for seconds. Put the work into many `sample` calls; farframe waits for the GPU after each.

Only files inside the job folder exist for the page. Dotfiles and `node_modules` are left out, locally as well as on Colab, so **bundle your app** or import from a CDN. With Vite, put `farframe.json` into `public/` and render `dist`.

### farframe.json

| Key | Default | |
|---|---|---|
| `page` | `"index.html"` | |
| `width`, `height` | `1920`, `1080` | |
| `frames`, `fps` | `1`, `30` | |
| `samples` | `1` | calls of `sample` per frame |
| `format`, `quality` | `"png"`, `0.95` | or `"jpeg"` with quality 0 to 1; smaller downloads |
| `video` | `true` if there is more than one frame | writes `video.mp4` (H.264) |
| `denoise` | `false` | [Open Image Denoise](https://www.openimagedenoise.org) on each finished frame; locally it needs `oidnDenoise` on the `PATH` or in `OIDN_DENOISE` |
| `stepTimeout` | `300` | seconds without progress before the browser is restarted |
| `params` | `{}` | anything your page wants to know |

`--width`, `--height`, `--frames`, `--samples` and `--denoise` override it, for example for a quick preview:

```bash
farframe render my-scene --width 640 --height 360 --samples 20 --only 0,60,120 --out preview
```

`farframe --help` lists all options.

## Output

```
my-scene/out/
  frames/frame_00000.png ...
  video.mp4
  status.json      state, frames done, seconds left, GPU
  colab.log        log of the remote render
```

Run the same command again to continue. `status.json` is updated every few seconds, for scripts and agents that want to watch.

## On Colab

`farframe colab` starts a new runtime, uploads farframe and the job, runs [`scripts/setup-colab.sh`](scripts/setup-colab.sh), renders in the background and brings finished frames back while it renders. Then it encodes the video on your machine and releases the runtime.

- **Keep the terminal open.** It is what fetches the frames and releases the runtime. farframe keeps a Mac from idling to sleep, but closing the lid still sleeps it. If in doubt, look at `colab sessions`.
- **"Too many active sessions"** means an older runtime is still running. farframe never stops one it did not start. Use `colab sessions` and `colab stop -s NAME`.
- `--session NAME` uses a runtime you already have and leaves it running. `--keep` leaves a new one running.
- `--pull video` encodes on Colab, with NVENC if the card has it (A100 and H100 do not), and downloads only the video. Good for long films, but it cannot resume on a new runtime.
- `--workers N` sets the number of browsers. The default is one if a frame has several samples, because a path tracer keeps the GPU busy alone, and otherwise up to four, limited by CPU cores and GPU memory.
- Your job is uploaded to a Google machine. [Colab's terms](https://research.google.com/colaboratory/faq.html) apply.

### Just the GPU fix

Colab keeps the NVIDIA libraries in `/usr/lib64-nvidia` but does not register them, so Chromium finds only Mesa and SwiftShader. `setup-colab.sh` writes the two missing files, and [`src/browser.js`](src/browser.js) has the environment variables and flags. Use them in your own project if that is all you need.

## Related projects

- [webgl2video](https://github.com/Avi130805/webgl2video): exact, very fast 4K60 and HDR video from WebGL, locally or on RunPod.
- [cloudrenderkit](https://github.com/sanjaysureshv/cloudrenderkit): Blender, three.js, Remotion and more on Kaggle and Colab.
- [frameswarm](https://github.com/mrf0xvn/frameswarm): canvas pages to MP4 on local GPUs through WebCodecs.
- [Remotion](https://www.remotion.dev): videos in React.

## Development

`npm test` runs everything, including the Colab round trip against a stand-in. It never contacts Google.

License: [MIT](LICENSE)
