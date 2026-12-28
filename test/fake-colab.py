#!/usr/bin/env python3
"""Stands in for Google's `colab` CLI: a local folder plays the runtime. Logs every call to $FAKE/calls."""
import os, shutil, subprocess, sys

fake, args = os.environ["FAKE"], sys.argv[1:]
with open(f"{fake}/calls", "a") as f:
    f.write(" ".join(args) + "\n")
cmd = args[0]
if cmd == "new" and os.environ.get("FAKE_NEW_FAILS"):
    sys.exit("[colab] Allocation refused: too many active sessions")
if cmd in ("upload", "download"):
    if cmd == "download" and not os.path.exists(f"{fake}/dropped"):
        open(f"{fake}/dropped", "w").close()
        sys.exit("[colab] Download failed: connection reset")  # one network error, must be survived
    shutil.copyfile(args[-2], args[-1])
elif cmd == "exec":
    # No apt here: replace the setup script, and allow the CPU.
    code = sys.stdin.read().replace("scripts/setup-colab.sh", os.environ["FAKE_SETUP"])
    code = code.replace('\\"render\\"', '\\"render\\",\\"--allow-software\\"')
    sys.exit(subprocess.run([sys.executable, "-c", code]).returncode)
