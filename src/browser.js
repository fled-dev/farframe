// Start headless Chromium on the real GPU, or fail. Chromium itself falls back to the CPU silently.
import { existsSync } from 'node:fs';
import { chromium } from 'playwright-core';

const NVIDIA_LIBS = '/usr/lib64-nvidia'; // where Colab keeps the driver libraries
const EGL = '/usr/share/glvnd/egl_vendor.d/10_nvidia.json'; // both written by scripts/setup-colab.sh
const VULKAN = '/usr/share/vulkan/icd.d/nvidia_icd.json';

const BACKENDS = {
  darwin: { metal: ['--use-angle=metal'] },
  linux: {
    vulkan: ['--use-angle=vulkan', '--enable-features=Vulkan'],
    'gl-egl': ['--use-gl=angle', '--use-angle=gl-egl'],
  },
}[process.platform] ?? { default: [] };

const COMMON = [
  '--ignore-gpu-blocklist', '--enable-gpu', '--force-color-profile=srgb',
  ...(process.platform === 'linux' ? ['--no-sandbox'] : []), // Colab runs as root
];

const SOFTWARE = /swiftshader|llvmpipe|softpipe|software|basic render/i;

let known; // backend that worked, so that restarts and further workers skip the search

export async function launch({ allowSoftware = false } = {}) {
  const env = { ...process.env };
  if (existsSync(NVIDIA_LIBS)) {
    env.LD_LIBRARY_PATH = [NVIDIA_LIBS, env.LD_LIBRARY_PATH].filter(Boolean).join(':');
    if (existsSync(EGL)) env.__EGL_VENDOR_LIBRARY_FILENAMES = EGL;
    if (existsSync(VULKAN)) env.VK_ICD_FILENAMES = VULKAN;
  }
  const tried = [];
  for (const backend of known ? [known] : Object.keys(BACKENDS)) {
    const browser = await chromium.launch({ channel: 'chromium', args: [...COMMON, ...BACKENDS[backend]], env });
    try {
      const gpu = { backend, ...(await probe(browser)) };
      if (gpu.renderer && (allowSoftware || !SOFTWARE.test(gpu.renderer))) {
        known = backend;
        return { browser, gpu };
      }
      tried.push(`${backend}: ${gpu.renderer ?? 'no WebGL2'}`);
    } catch (e) {
      tried.push(`${backend}: ${e.message.split('\n')[0]}`);
    }
    await browser.close();
  }
  throw new Error(`no hardware WebGL2, refusing to render on the CPU.\n  ${tried.join('\n  ')}`);
}

async function probe(browser) {
  const page = await browser.newPage();
  const info = await page.evaluate(() => {
    const gl = document.createElement('canvas').getContext('webgl2');
    if (!gl) return {};
    const ext = gl.getExtension('WEBGL_debug_renderer_info');
    return {
      renderer: gl.getParameter(ext ? ext.UNMASKED_RENDERER_WEBGL : gl.RENDERER),
      maxTexture: gl.getParameter(gl.MAX_TEXTURE_SIZE),
      floatTargets: !!gl.getExtension('EXT_color_buffer_float'),
    };
  });
  await page.close();
  return info;
}
