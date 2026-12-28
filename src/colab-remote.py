# Runs in the Colab kernel. src/colab.js sends this file plus one call at a time through `colab exec`.
import hashlib, json, os, subprocess, sys, tarfile, time

CHUNK = 32 << 20  # `colab upload/download` moves a file as one base64 string in memory, so keep pieces small


def reply(**data):
    print("\n@@farframe " + json.dumps(data), flush=True)


def sha(path):
    with open(path, "rb") as f:
        return hashlib.file_digest(f, "sha256").hexdigest()


def begin(root):
    os.makedirs(root)
    r = subprocess.run(["nvidia-smi", "--query-gpu=name", "--format=csv,noheader"], capture_output=True, text=True)
    reply(gpu=r.stdout.strip())


def receive(root, name, count, digest):
    """Join uploaded pieces, verify, unpack into root/name."""
    path = f"{root}/{name}.tgz"
    with open(path, "wb") as out:
        for i in range(count):
            with open(f"{path}.{i}", "rb") as piece:
                out.write(piece.read())
            os.remove(f"{path}.{i}")
    if sha(path) != digest:
        sys.exit(f"upload of {name} is damaged")
    os.makedirs(f"{root}/{name}")
    subprocess.run(["tar", "-xzf", path, "-C", f"{root}/{name}"], check=True)
    os.remove(path)


def offer(path):
    """Cut a file into pieces for download."""
    count = 0
    with open(path, "rb") as f:
        while data := f.read(CHUNK):
            with open(f"{path}.{count}", "wb") as piece:
                piece.write(data)
            count += 1
    return {"path": path, "count": count, "sha": sha(path)}


def offer_file(path):
    reply(**offer(path))


def run(cwd, cmd):
    p = subprocess.Popen(cmd, cwd=cwd, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True)
    for line in p.stdout:
        print(line, end="", flush=True)
    if p.wait():
        sys.exit(p.returncode)


def start(root, cmd):
    """Render detached from the kernel, so a dropped connection does not end it."""
    script = '"$@" > "$0/render.log" 2>&1; echo $? > "$0/exit.tmp"; mv "$0/exit.tmp" "$0/exit"'
    subprocess.Popen(["bash", "-c", script, root, *cmd], cwd=f"{root}/farframe", start_new_session=True,
                     stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)


def poll(root, have, offset, frames):
    """Report progress and pack up to CHUNK bytes of finished frames that the other side does not have yet."""
    code = None
    if os.path.exists(f"{root}/exit"):  # read before listing frames, so none can be missed
        code = int(open(f"{root}/exit").read())
    status, age = None, None
    if os.path.exists(f"{root}/out/status.json"):
        status = json.load(open(f"{root}/out/status.json"))
        age = time.time() - os.path.getmtime(f"{root}/out/status.json")
    log = ""
    if os.path.exists(f"{root}/render.log"):
        with open(f"{root}/render.log", "rb") as f:
            f.seek(offset)
            data = f.read(1 << 18)
            offset += len(data)
            log = data.decode(errors="replace")
    pack, more = None, False
    folder = f"{root}/out/frames"
    if frames and os.path.isdir(folder):
        have, picked, size = set(have), [], 0
        for name in sorted(os.listdir(folder)):
            if name in have or not name.endswith((".png", ".jpg")):
                continue
            if picked and size > CHUNK:
                more = True
                break
            picked.append(name)
            size += os.path.getsize(f"{folder}/{name}")
        if picked:
            with tarfile.open(f"{root}/pack.tar", "w") as t:
                for name in picked:
                    t.add(f"{folder}/{name}", arcname=name)
            pack = offer(f"{root}/pack.tar")
    reply(exit=code, status=status, age=age, log=log, offset=offset, pack=pack, more=more)
