// Optional steps after rendering: Open Image Denoise per frame, ffmpeg for the video.
import { spawnSync } from 'node:child_process';
import { rmSync } from 'node:fs';
import { join } from 'node:path';

function run(cmd, args) {
  const r = spawnSync(cmd, args, { encoding: 'utf8', maxBuffer: 1 << 26 });
  if (r.error?.code === 'ENOENT') throw new Error(`${cmd} is not installed`);
  if (r.status !== 0) throw new Error(`${cmd} failed: ${(r.stderr || r.stdout || r.signal || '').trim().split('\n').slice(-3).join(' / ')}`);
}
const ffmpeg = (...args) => run('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', ...args]);

export function findDenoiser() {
  const bin = process.env.OIDN_DENOISE || 'oidnDenoise';
  if (spawnSync(bin, ['--help']).error) {
    throw new Error('denoise needs oidnDenoise on the PATH or in OIDN_DENOISE (https://github.com/RenderKit/oidn/releases)');
  }
  return bin;
}

// Works on the finished 8-bit picture, so any page can use it. Alpha is dropped.
export function denoise(image, { format }) {
  const [noisy, clean] = [`${image}.in.pfm`, `${image}.out.pfm`];
  try {
    ffmpeg('-i', image, '-pix_fmt', 'gbrpf32le', '-f', 'image2', '-update', '1', '-c:v', 'pfm', noisy);
    run(findDenoiser(), ['--ldr', noisy, '--srgb', '-o', clean]);
    const codec = format === 'jpeg' ? ['-c:v', 'mjpeg', '-q:v', '2', '-pix_fmt', 'yuvj444p'] : ['-c:v', 'png', '-pix_fmt', 'rgb24'];
    ffmpeg('-i', clean, '-f', 'image2', '-update', '1', ...codec, image);
  } finally {
    rmSync(noisy, { force: true });
    rmSync(clean, { force: true });
  }
}

export function encode({ config, out }) {
  const file = join(out, 'video.mp4');
  const ext = config.format === 'jpeg' ? 'jpg' : 'png';
  const input = ['-framerate', String(config.fps), '-i', join(out, 'frames', `frame_%05d.${ext}`)];
  const output = [
    '-vf', 'scale=out_color_matrix=bt709:out_range=tv,format=yuv420p',
    '-colorspace', 'bt709', '-color_primaries', 'bt709', '-color_trc', 'bt709', '-color_range', 'tv',
    '-movflags', '+faststart', file,
  ];
  // Trying is the only reliable test: A100 and H100 have no NVENC, and it has a size limit.
  if (process.platform === 'linux') {
    try {
      ffmpeg(...input, '-c:v', 'h264_nvenc', '-preset', 'p7', '-rc', 'vbr', '-cq', '19', '-b:v', '0', ...output);
      return file;
    } catch { /* use the CPU */ }
  }
  ffmpeg(...input, '-c:v', 'libx264', '-preset', 'slow', '-crf', '17', ...output);
  return file;
}
