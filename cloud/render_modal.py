# Renders the film's frames on Modal GPUs, one video segment per call, and writes them to a local folder.
import os, subprocess, time, pathlib
import modal

HERE = pathlib.Path(__file__).resolve().parent
SNAP = os.environ.get("SNAP", str(HERE.parent))  # folder holding the film's src/, vendor/ and index.html
GPU = os.environ.get("GPU", "RTX-PRO-6000")
N = int(os.environ.get("NGPU", "10"))
app = modal.App("skyfire-render")
image = (modal.Image.debian_slim(python_version="3.11")
    .apt_install("chromium", "ffmpeg", "nodejs", "vulkan-tools", "libvulkan1", "libegl1", "libgl1", "libgles2", "libglvnd0")
    .env({"NVIDIA_DRIVER_CAPABILITIES": "all", "CHROME_GL": os.environ.get("CHROME_GL", "--use-angle=gl-egl")}))
if modal.is_local():
    image = (image.add_local_dir(os.path.join(SNAP, "src"), "/film/src").add_local_dir(os.path.join(SNAP, "vendor"), "/film/vendor")
        .add_local_file(os.path.join(SNAP, "index.html"), "/film/index.html").add_local_file(os.path.join(SNAP, "package.json"), "/film/package.json")
        .add_local_file(str(HERE / "render_linux.mjs"), "/film/render_linux.mjs"))

def count(path):
    return int(subprocess.check_output(["ffprobe", "-v", "error", "-select_streams", "v:0", "-count_packets",
                                        "-show_entries", "stream=nb_read_packets", "-of", "csv=p=0", path]).strip() or 0)

@app.function(image=image, gpu=GPU, cpu=8, memory=24576, timeout=1500, retries=2, max_containers=N)
def segment(first: int, last: int, samples: int, w: int, h: int):
    t = time.time()
    r = subprocess.run(["node", "render_linux.mjs", "video", "--edit", "director", "--name", f"seg{first}.mp4", "--first", str(first),
                        "--last", str(last), "--w", str(w), "--h", str(h), "--samples", str(samples), "--crf", "18", "--stall", "600", "--dir", "logs"],
                       cwd="/film", capture_output=True, text=True, timeout=1450)
    log = r.stdout + r.stderr
    gpu = next((l for l in log.splitlines() if " GPU " in l), "no GPU line")
    out = f"/film/out/seg{first}.mp4"
    if r.returncode or "SwiftShader" in gpu or "NVIDIA" not in gpu or count(out) != last - first:
        raise RuntimeError(f"segment {first}: exit {r.returncode}\n{gpu}\n{log[-3000:]}")
    errs = [l for l in log.splitlines() if "MODULE" in l and ("FAILED" in l or "threw" in l)]
    if errs:
        raise RuntimeError("\n".join(errs[:5]))
    return first, last, pathlib.Path(out).read_bytes(), gpu, round(time.time() - t)

@app.local_entrypoint()
def main(out: str, first: int = 0, last: int = 7416, seg: int = 240, samples: int = 28, w: int = 3840, h: int = 2160):
    dst = pathlib.Path(out); dst.mkdir(parents=True, exist_ok=True)
    jobs = [(a, min(last, a + seg), samples, w, h) for a in range(first, last, seg)]
    jobs = [j for j in jobs if not (dst / f"s{j[0]:05d}.mp4").exists()]
    t = time.time()
    print(f"{len(jobs)} segments on up to {N} x {GPU}")
    for res in segment.starmap(jobs, order_outputs=False, return_exceptions=True):
        if isinstance(res, Exception):
            print("FAILED:", str(res)[:3000]); continue
        a, b, data, gpu, secs = res
        tmp = dst / f"s{a:05d}.part"; tmp.write_bytes(data); tmp.replace(dst / f"s{a:05d}.mp4")
        print(f"frames {a}-{b} done in {secs}s ({len(data)/1e6:.0f} MB) [{(time.time()-t)/60:.1f} min] {gpu.split('GPU',1)[1][:70]}", flush=True)

@app.function(image=image, gpu=GPU, cpu=8, memory=24576, timeout=600)
def still(t: str, samples: int, w: int, h: int):
    r = subprocess.run(["node", "render_linux.mjs", "stills", "--edit", "director", "--times", t, "--w", str(w), "--h", str(h),
                        "--samples", str(samples), "--stall", "600", "--dir", "st"], cwd="/film", capture_output=True, text=True, timeout=550)
    print((r.stdout + r.stderr)[-600:])
    raw = f"-f rawvideo -pixel_format rgba -video_size {w}x{h} -i pipe:0"
    return next(pathlib.Path("/film/out/st").glob("*.png")).read_bytes()

@app.local_entrypoint()
def stillrun(out: str, t: str = "35.2", samples: int = 28, w: int = 3840, h: int = 2160):
    pathlib.Path(out).write_bytes(still.remote(t, samples, w, h))
