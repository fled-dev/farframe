// Runs inside the page. Calls the page's window.farframe hooks and hands the finished canvas to the server.
export function installDriver() {
  // Keep the drawing buffer readable after the draw call, whatever the page asked for.
  const getContext = HTMLCanvasElement.prototype.getContext;
  HTMLCanvasElement.prototype.getContext = function (type, options) {
    return getContext.call(this, type, /^webgl/.test(type) ? { ...options, preserveDrawingBuffer: true } : options);
  };

  const channel = new MessageChannel();
  const tick = () => new Promise((r) => { channel.port1.onmessage = r; channel.port2.postMessage(0); });
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  let api, canvas, gl, job, frame, done;

  // Wait until the GPU has really finished. Otherwise thousands of samples pile up in its queue.
  async function gpuIdle() {
    if (!gl) return tick();
    const sync = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
    gl.flush();
    for (let i = 0; !gl.isContextLost() && gl.getSyncParameter(sync, gl.SYNC_STATUS) !== gl.SIGNALED; i++) await (i < 50 ? tick() : sleep(2));
    if (gl.isContextLost()) throw new Error('WebGL context lost (out of GPU memory, or one draw call took too long)');
    gl.deleteSync(sync);
  }

  window.__farframe = {
    async setup(config) {
      api = window.farframe;
      job = config;
      await api.setup?.(job);
      canvas = api.canvas ?? document.querySelector('canvas');
      if (!canvas) throw new Error('the page has no canvas');
      if (canvas.width !== job.width || canvas.height !== job.height) {
        throw new Error(`canvas is ${canvas.width}x${canvas.height}, the job wants ${job.width}x${job.height}; size it in setup()`);
      }
    },
    async begin(index) {
      frame = { index, time: index / job.fps, progress: index / job.frames, samples: job.samples };
      done = 0;
      await api.frame?.(frame);
      gl = canvas.getContext('webgl2'); // the page's own context, or null if it uses another kind
      if (!api.sample) done = job.samples;
    },
    // Work for about a second, then report back, so that the outside sees progress and notices a hang.
    async step() {
      const until = performance.now() + 1000;
      while (done < job.samples && performance.now() < until) {
        await api.sample(frame, done);
        await gpuIdle();
        done++;
      }
      return done;
    },
    async save(url) {
      await api.finish?.(frame);
      await gpuIdle();
      const blob = await new Promise((r) => canvas.toBlob(r, `image/${job.format}`, job.quality));
      if (!blob) throw new Error('the canvas could not be read');
      const res = await fetch(url, { method: 'POST', body: blob });
      if (!res.ok) throw new Error(await res.text());
    },
  };
}
