#!/usr/bin/env bash
# Prepare a Colab GPU runtime, then prove that headless Chromium really uses the card.
# Usage: bash scripts/setup-colab.sh [--oidn]     (--oidn also installs Open Image Denoise)
set -euo pipefail
cd "$(dirname "$0")/.."

LIBS=/usr/lib64-nvidia
[ -e "$LIBS/libEGL_nvidia.so.0" ] || { echo "No NVIDIA driver in $LIBS. Is this a Colab GPU runtime?" >&2; exit 1; }
nvidia-smi --query-gpu=name,driver_version,memory.total --format=csv,noheader

export DEBIAN_FRONTEND=noninteractive
apt-get update -qq
apt-get install -y -qq libvulkan1 libegl1 libgl1 >/dev/null
npm ci --omit=dev --silent
npx playwright-core install --with-deps chromium >/dev/null

# Colab ships the driver libraries but does not register them. Without these two files
# Chromium finds only Mesa and SwiftShader, and renders on the CPU without saying so.
mkdir -p /usr/share/vulkan/icd.d /usr/share/glvnd/egl_vendor.d
echo "{\"file_format_version\":\"1.0.0\",\"ICD\":{\"library_path\":\"$LIBS/libEGL_nvidia.so.0\",\"api_version\":\"1.4.0\"}}" > /usr/share/vulkan/icd.d/nvidia_icd.json
echo "{\"file_format_version\":\"1.0.0\",\"ICD\":{\"library_path\":\"$LIBS/libEGL_nvidia.so.0\"}}" > /usr/share/glvnd/egl_vendor.d/10_nvidia.json

if [ "${1:-}" = "--oidn" ] && ! command -v oidnDenoise >/dev/null; then
  V=2.5.1
  SHA=743c3e2aff8c220d5d70fe6cb970fb3d36f2702d2693c61d1d148e404cf37cd6
  curl -fsSL -o /tmp/oidn.tgz "https://github.com/RenderKit/oidn/releases/download/v$V/oidn-$V.x86_64.linux.tar.gz"
  echo "$SHA  /tmp/oidn.tgz" | sha256sum -c --quiet
  tar -xzf /tmp/oidn.tgz -C /opt
  ln -sf "/opt/oidn-$V.x86_64.linux/bin/oidnDenoise" /usr/local/bin/oidnDenoise
fi

node bin/farframe.js check
