"""Process guards for test commands (2026-12-05: two orphaned `bun test` runs held 23 GB and 6.9 GB for 35 minutes).
run_limited: one command in its own process group with a wall limit and a resident-memory limit; the whole group is killed when it ends.
sweep: kill every process whose cwd is inside a task tree (orphans that left their group). wait_free: hold until enough memory is free."""
import os, re, signal, subprocess, time

RSS_GB = float(os.environ.get("BENCH_RSS_GB", "4"))


def _ps():
    out = subprocess.run(["ps", "-axo", "pid=,ppid=,pgid=,rss="], capture_output=True, text=True).stdout
    rows = []
    for ln in out.splitlines():
        try: pid, ppid, pgid, rss = (int(x) for x in ln.split()); rows.append((pid, ppid, pgid, rss))
        except ValueError: pass
    return rows


def group_rss_gb(pgid):
    return sum(r for p, pp, g, r in _ps() if g == pgid) / 1048576.0


def kill_group(pgid):
    for sig in (signal.SIGTERM, signal.SIGKILL):
        try: os.killpg(pgid, sig)
        except (ProcessLookupError, PermissionError): return
        if sig == signal.SIGTERM: time.sleep(0.5)


def run_limited(cmd, cwd, timeout=900, rss_gb=None, env=None, tick=1.0):
    """Returns (code, output, reason) where reason is None, 'timeout' or 'memory'. The process group is always killed at the end."""
    lim = RSS_GB if rss_gb is None else rss_gb
    e = dict(os.environ); e.update(env or {})
    p = subprocess.Popen(["bash", "-c", cmd], cwd=cwd, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, stdin=subprocess.DEVNULL, text=True, env=e, start_new_session=True)
    pg = p.pid; reason = None; t0 = time.time(); buf = []
    import threading
    th = threading.Thread(target=lambda: buf.append(p.stdout.read()), daemon=True); th.start()
    while p.poll() is None:
        if time.time() - t0 > timeout: reason = "timeout"; break
        if lim and group_rss_gb(pg) > lim: reason = "memory"; break
        time.sleep(tick)
    kill_group(pg)
    try: p.wait(timeout=10)
    except Exception: pass
    th.join(timeout=5)
    out = (buf[0] if buf else "") + (f"\n(killed: {reason} limit)" if reason else "")
    return (124 if reason == "timeout" else 137 if reason == "memory" else p.returncode), out, reason


def tree_pids(root):
    """Pids whose current directory is inside root (lsof)."""
    root = os.path.realpath(root).rstrip("/") + "/"
    out = subprocess.run(["lsof", "-a", "-d", "cwd", "-Fpn"], capture_output=True, text=True).stdout
    pid = None; res = []
    for ln in out.splitlines():
        if ln.startswith("p"): pid = int(ln[1:])
        elif ln.startswith("n") and pid and (ln[1:].rstrip("/") + "/").startswith(root): res.append(pid)
    me = {os.getpid(), os.getppid()}
    return [p for p in dict.fromkeys(res) if p not in me]


def _etimes():
    out = subprocess.run(["ps", "-axo", "pid=,etime="], capture_output=True, text=True).stdout; res = {}
    for ln in out.splitlines():
        try:
            pid, et = ln.split(); days, _, rest = et.partition("-") if "-" in et else ("0", "", et)
            parts = [int(x) for x in rest.split(":")]; sec = 0
            for x in parts: sec = sec * 60 + x
            res[int(pid)] = int(days) * 86400 + sec
        except ValueError: pass
    return res


def sweep(root, rss_gb=None, since_s=None, exclude=()):
    """Kill processes running inside the tree; with rss_gb only those above it; with since_s only those started in the last since_s seconds
    (never another session's older dev server). Returns the pids killed."""
    rows = {p: r for p, _, _, r in _ps()}; killed = []; et = _etimes() if since_s is not None else {}
    for pid in tree_pids(root):
        if pid in exclude: continue
        if since_s is not None and et.get(pid, 0) > since_s + 5: continue
        if rss_gb is not None and rows.get(pid, 0) / 1048576.0 <= rss_gb: continue
        try: os.kill(pid, signal.SIGKILL); killed.append(pid)
        except (ProcessLookupError, PermissionError): pass
    return killed


def free_gb():
    out = subprocess.run(["vm_stat"], capture_output=True, text=True).stdout
    m = re.search(r"page size of (\d+)", out); ps = int(m.group(1)) if m else 16384
    def pages(label):
        mm = re.search(label + r":\s+(\d+)", out); return int(mm.group(1)) if mm else 0
    return (pages("Pages free") + pages("Pages inactive") + pages("Pages speculative")) * ps / 2 ** 30


def wait_free(min_gb=40.0, max_s=1800, poll=30, log=None):
    """Hold until at least min_gb is free (free + inactive + speculative). Gives up after max_s and returns False."""
    t0 = time.time()
    while free_gb() < min_gb:
        if time.time() - t0 > max_s: return False
        if log: log(f"free memory {free_gb():.0f} GB < {min_gb:.0f} GB, waiting")
        time.sleep(poll)
    return True


def pressure_level():
    """macOS memory pressure: 1 normal, 2 warning, 4 critical. 1 when the sysctl is missing (not macOS)."""
    r = subprocess.run(["sysctl", "-n", "kern.memorystatus_vm_pressure_level"], capture_output=True, text=True)
    try: return int(r.stdout.strip())
    except ValueError: return 1


def loadavg():
    try: return round(os.getloadavg()[0], 2)
    except OSError: return None


def ready(min_gb=40.0, health_url=""):
    """Why the machine is not ready for the next task, or '' when it is: memory pressure above normal, free memory under min_gb, or the health URL not answering 200."""
    lvl = pressure_level()
    if lvl > 1: return f"memory pressure level {lvl}"
    if min_gb and free_gb() < min_gb: return f"free memory {free_gb():.0f} GB under {min_gb:.0f} GB"
    if health_url:
        try:
            import urllib.request
            with urllib.request.urlopen(health_url, timeout=10) as r:
                if r.status != 200: return f"health {r.status}"
        except Exception as e: return f"health check failed: {str(e)[:60]}"
    return ""


def wait_ready(min_gb=40.0, health_url="", max_s=3600, poll=30, log=None):
    """Hold until ready() is empty; gives up after max_s and returns the last reason (the caller records it and goes on)."""
    t0 = time.time(); why = ready(min_gb, health_url)
    while why:
        if time.time() - t0 > max_s: return why
        if log: log("not ready: " + why)
        time.sleep(poll); why = ready(min_gb, health_url)
    return ""
