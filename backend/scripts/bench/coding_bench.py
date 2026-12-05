#!/usr/bin/env python3
"""Coding bench: one command runs the fixed coding set on the current setup, grades on pristine trees,
compares with the last stored run, flags regressions, and writes a markdown table plus json.

  python3 backend/scripts/bench/coding_bench.py run [--sets hard8,round1,swe_nt] [--tasks id,id]
  python3 backend/scripts/bench/coding_bench.py compare OLD.json NEW.json
  python3 backend/scripts/bench/coding_bench.py report RUN_DIR

Docs: docs/dev/coding-bench.md. Nothing here names a machine, a person or a path outside the repo:
every location comes from a flag or an environment variable (see `--help`).
"""
import argparse, datetime, json, os, re, shutil, subprocess, sys, time

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import coding_bench_guard as guard

HERE = os.path.dirname(os.path.abspath(__file__))
BENCH = os.path.join(HERE, "coding-bench")
REPO = os.path.abspath(os.path.join(HERE, "..", "..", ".."))
TEST_PATH = re.compile(r"(^|/)(tests?|__tests__|spec)/|\.(test|spec)\.[jt]sx?$", re.I)
ARTIFACT = re.compile(r"(^|/)(node_modules/|bun\.lockb?$|package-lock\.json$|yarn\.lock$|pnpm-lock\.yaml$)|\.tsbuildinfo$")
GIT = ["git", "-c", "user.name=bench", "-c", "user.email=bench@example.invalid"]


def sh(cmd, cwd=None, timeout=1800, env=None, shell=False):
    """Every command runs in its own process group with a wall limit and a resident-memory limit (BENCH_RSS_GB, default 4); the group dies with it."""
    line = cmd if shell else " ".join(__import__("shlex").quote(c) for c in cmd)
    code, out, reason = guard.run_limited(line, cwd or os.getcwd(), timeout=timeout, env=env)
    return code, out


def load_manifest(path=None):
    return json.load(open(path or os.path.join(BENCH, "sets.json")))


def task_info(manifest, set_name, tid):
    s = manifest["sets"][set_name]
    if s["kind"] == "commit":
        d = os.path.join(BENCH, s["dir"], tid)
        t = json.load(open(os.path.join(d, "task.json")))
        t["brief"] = os.path.join(d, "brief.md"); t["set"] = set_name; t["kind"] = "commit"
        return t
    return {"id": tid, "set": set_name, "kind": "swe"}


# ---------- trees ----------

def clone_tree(src, dst):
    """Copy-on-write clone where the filesystem has it (APFS), plain copy elsewhere."""
    if os.path.exists(dst): shutil.rmtree(dst)
    os.makedirs(os.path.dirname(dst), exist_ok=True)
    for cmd in (["cp", "-cR", src, dst], ["cp", "-a", "--reflink=auto", src, dst], ["cp", "-a", src, dst]):
        if subprocess.run(cmd, capture_output=True).returncode == 0: return
        if os.path.exists(dst): shutil.rmtree(dst, ignore_errors=True)
    raise RuntimeError(f"could not copy {src}")


def repo_for(task, a):
    r = task["repo"]
    if r == "home": return a.home_repo
    if r == "stack": return a.stack_repo
    return None


def fix_pins(dest, tags_dir):
    """Old commits pin shared packages by a local tag folder (file:../../commons-tags/<pkg>-v1.2.3/<pkg>) that may be gone or relative to another layout.
    Point each pin at an absolute folder in tags_dir: the pinned version when it exists, else the newest one of the same package."""
    if not tags_dir or not os.path.isdir(tags_dir): return
    pat = re.compile(r"file:(?:\.\./)+commons-tags/((?:[a-z]+)-(?:[a-z]+))-v([0-9.]+)/([a-z]+)")
    def ver(v): return tuple(int(x) for x in v.split(".") if x.isdigit())
    for rel in ("package.json", "backend/package.json", "frontend/package.json"):
        f = os.path.join(dest, rel)
        if not os.path.isfile(f): continue
        txt = open(f).read()
        def sub(m):
            pkg, v, leaf = m.group(1), m.group(2), m.group(3)
            want = os.path.join(tags_dir, f"{pkg}-v{v}", leaf)
            if os.path.isdir(want): return "file:" + want
            cands = sorted((d for d in os.listdir(tags_dir) if d.startswith(pkg + "-v") and os.path.isdir(os.path.join(tags_dir, d, leaf))), key=lambda d: ver(d.rsplit("-v", 1)[1]))
            return "file:" + os.path.join(tags_dir, cands[-1], leaf) if cands else m.group(0)
        new = pat.sub(sub, txt)
        if new != txt: open(f, "w").write(new)


def build_commit_tree(task, repo, dest, install_cmd="bun install", tags_dir=""):
    """The red tree: the commit's parent source plus only the commit's test files, one git commit, dependencies installed."""
    if os.path.exists(dest): shutil.rmtree(dest)
    os.makedirs(dest)
    top = [p for p in ("backend", "shared", "scripts", "package.json", "bun.lock", ".gitignore") if sh(["git", "-C", repo, "cat-file", "-e", f"{task['parent']}:{p}"])[0] == 0]
    arch = subprocess.run(["git", "-C", repo, "archive", task["parent"], "--"] + top, capture_output=True)
    if arch.returncode: raise RuntimeError("git archive failed: " + arch.stderr.decode(errors="replace")[:300])
    t = subprocess.run(["tar", "-x", "-C", dest], input=arch.stdout, capture_output=True)
    if t.returncode: raise RuntimeError("tar failed")
    for f in task.get("test_files", []):
        os.makedirs(os.path.dirname(os.path.join(dest, f)), exist_ok=True)
        c = subprocess.run(["git", "-C", repo, "show", f"{task['commit']}:{f}"], capture_output=True)
        if c.returncode: raise RuntimeError(f"test file {f} not in {task['commit']}")
        open(os.path.join(dest, f), "wb").write(c.stdout)
    pj = os.path.join(dest, "package.json")
    if os.path.isfile(pj) and "frontend" in open(pj).read() and not os.path.isfile(os.path.join(dest, "frontend", "package.json")):
        os.makedirs(os.path.join(dest, "frontend"), exist_ok=True); open(os.path.join(dest, "frontend", "package.json"), "w").write('{"name":"frontend","version":"0.0.0","private":true}')
    fix_pins(dest, tags_dir)
    if install_cmd:
        code, out = sh(install_cmd, cwd=os.path.join(dest, "backend") if os.path.isdir(os.path.join(dest, "backend")) else dest, timeout=900, shell=True)
        if code: raise RuntimeError("install failed: " + out[-300:])
    sh(["git", "init", "-q"], cwd=dest)
    open(os.path.join(dest, ".git", "info", "exclude"), "a").write("node_modules\n")
    sh(["git", "add", "-A"], cwd=dest)
    sh(GIT + ["commit", "-q", "-m", "red tree"], cwd=dest)


def patch_of(tree, protected=()):
    """The model's change as one patch: tracked changes plus new files, minus tests, lockfiles and install artifacts."""
    names = sh(["git", "diff", "HEAD", "--name-only"], cwd=tree)[1].split() + sh(["git", "ls-files", "--others", "--exclude-standard"], cwd=tree)[1].split()
    keep = [n for n in dict.fromkeys(names) if not ARTIFACT.search(n) and not TEST_PATH.search(n) and n not in protected]
    d = ""
    for n in keep:
        tracked = sh(["git", "ls-files", "--error-unmatch", n], cwd=tree)[0] == 0
        if tracked: d += sh(["git", "diff", "HEAD", "--", n], cwd=tree)[1]
        else: d += sh(["git", "diff", "--no-index", "--", "/dev/null", n], cwd=tree)[1]
    return d, keep


def grade_pristine(pristine, patch, test_cmd, work, timeout=1800):
    """Fresh clone of the untouched tree, the model's patch only, then the acceptance command. Returns (state, tail)."""
    if not patch.strip(): return "fail", "empty patch"
    g = os.path.join(work, "grade")
    clone_tree(pristine, g)
    pf = os.path.join(work, "model.patch"); open(pf, "w").write(patch)
    code, out = sh(["git", "apply", "--whitespace=nowarn", pf], cwd=g)
    if code: return "error", "patch did not apply on the pristine tree: " + out[-300:]
    code, out = sh(test_cmd, cwd=g, timeout=timeout, shell=True)
    shutil.rmtree(g, ignore_errors=True)
    return ("pass" if code == 0 else "fail"), out[-600:]


# ---------- pi-lane ----------

def runs_dir(a):
    return a.runs_dir or os.environ.get("PI_LANE_RUNS") or os.path.expanduser("~/.local/share/harness-trial/pi-lane/runs")


def arm(a, *args):
    """The engine arm protocol (state running with expected_end, idle after). Absent on a machine without the lane: skipped."""
    if a.arm_status and os.path.isfile(a.arm_status):
        sh(["python3", a.arm_status, *args], timeout=1200)


def run_lane(a, task, tree, name, edit, new, test_cmd, extra=()):
    cmd = [a.pi_lane, "run", "--worktree", tree, "--brief", task["brief"], "--test", test_cmd, "--name", name, *extra]
    if edit: cmd += ["--edit", *edit]
    if new: cmd += ["--new", *new]
    env = dict(os.environ, PI_LANE_MODEL=a.model, PI_LANE_FALLBACK="0")
    if a.runs_dir: env["PI_LANE_RUNS"] = a.runs_dir
    code, out = sh(cmd, timeout=a.task_timeout, env=env)
    rp = os.path.join(runs_dir(a), name, "receipt.json")
    rec = json.load(open(rp)) if os.path.isfile(rp) else {}
    return rec, out


def served_ok(rec, expect):
    """The served-model gate: the receipt must show the intended model at the start (and the end, when recorded)."""
    s = rec.get("served") or {}
    body = (s.get("body_model") or "").lower()
    end = ((rec.get("served_end") or {}).get("body_model") or body).lower() if isinstance(rec.get("served_end"), dict) else body
    return bool(body) and expect.lower() in body and expect.lower() in end, body


def summarize(rec, out):
    verdict = rec.get("verdict") or next((l.split()[0] for l in out.splitlines() if re.match(r"^(DONE|FAILED|HUNG|TIMEOUT|REFUSED|BLOCKED|REVIEW|RESIDUAL|TOO_BIG|NEEDS-FILE)", l)), "NO-RECEIPT")
    return {"verdict": verdict, "steps": rec.get("steps"), "secs": rec.get("seconds"), "flags": rec.get("flags", []), "reason": (rec.get("reason") or "")[:200],
            "accept_green": (rec.get("result") or {}).get("test_ok")}


# ---------- one task ----------

def run_task(a, manifest, set_name, tid, run_id):
    t0 = time.time()
    res = {"id": tid, "set": set_name, "state": "invalid", "why": "", "pi": {}, "served": ""}
    work = os.path.join(a.work_root, run_id, tid); os.makedirs(work, exist_ok=True)
    try:
        info = task_info(manifest, set_name, tid)
        if info["kind"] == "commit":
            repo = repo_for(info, a)
            if not repo or not os.path.isdir(repo):
                res["why"] = f"no {info['repo']} checkout (set --{info['repo']}-repo)"; res["state"] = "skipped"; return res
            pristine = os.path.join(work, "pristine")
            if a.dry_run: res["state"] = "dry"; return res
            build_commit_tree(info, repo, pristine, a.install_cmd, a.commons_tags)
            agent = os.path.join(work, "agent"); clone_tree(pristine, agent)
            edit, new = [], []
            for f in info["source_files_changed"]:
                (edit if os.path.exists(os.path.join(agent, f)) else new).append(f)
            test_cmd = info["test_cmd"]; extra = []
        else:
            sd = a.swe_dir
            if not sd or not os.path.isdir(os.path.join(sd, "trees", tid)):
                res["why"] = "no swe-dir tree (set --swe-dir or MAIPAI_SWE_DIR)"; res["state"] = "skipped"; return res
            if a.dry_run: res["state"] = "dry"; return res
            info["brief"] = os.path.join(sd, "trees", tid, "brief.md")
            pristine = os.path.join(sd, "trees", tid, "repo")
            agent = os.path.join(work, "agent"); clone_tree(pristine, agent)
            edit, new, test_cmd, extra = [], [], "true", ["--allow-green", "--no-red-first", "--no-audit", "--no-install"]
        name = f"bench-{run_id}-{tid}"
        if a.min_free_gb or a.health_url:   # before every task: memory pressure normal, enough free memory, the Stack answering
            why = guard.wait_ready(a.min_free_gb, a.health_url, 3600, 30, lambda m: print("  " + m, flush=True))
            if why: res["ready_timeout"] = why
        res["loadavg"] = guard.loadavg(); res["free_gb"] = round(guard.free_gb(), 1); res["pressure"] = guard.pressure_level()
        arm(a, "gate", f"bench-{run_id}", tid, "900")
        try:
            rec, out = run_lane(a, info, agent, name, edit, new, test_cmd, extra)
        finally:
            arm(a, "end", f"bench-{run_id}", tid)
        res["pi"] = summarize(rec, out)
        ok, body = served_ok(rec, a.expect_model); res["served"] = body
        if not rec:
            res["why"] = "no receipt from pi-lane"; return res
        if not ok:
            res["why"] = f"served model {body or 'unknown'} is not {a.expect_model}: not a valid run"; return res
        if res["pi"]["verdict"] in ("BLOCKED", "REFUSED", "ENV"):
            res["why"] = "harness: " + res["pi"]["reason"]; return res
        patch, files = patch_of(agent, set(info.get("test_files", [])))
        res["files"] = files
        if info["kind"] == "commit":
            state, tail = grade_pristine(pristine, patch, info["test_cmd"], work, a.grade_timeout)
        else:
            state, tail = grade_swe(a, tid, pristine, patch, work)
        res["state"] = state; res["why"] = tail if state != "pass" else ""
        flags = res["pi"].get("flags") or []
        if state == "fail" and ("SHIP-OVERLAP" in flags or res["pi"]["verdict"] == "ENV"):
            res["state"] = "invalid"; res["why"] = "a ship or hub restart overlapped this run; a failure under overlap is not a model result, rerun it"
        return res
    except Exception as e:
        res["why"] = f"harness error: {e}"; return res
    finally:
        res["orphans_swept"] = guard.sweep(work, since_s=int(time.time() - t0))   # test processes left running inside the task tree
        res["wall_s"] = int(time.time() - t0)
        if not a.keep_trees: shutil.rmtree(work, ignore_errors=True)


def grade_swe(a, tid, pristine, patch, work):
    if not patch.strip(): return "fail", "empty patch"
    g = os.path.join(work, "grade"); clone_tree(pristine, g)
    pf = os.path.join(work, "model.patch"); open(pf, "w").write(patch)
    code, out = sh(["git", "apply", "--whitespace=nowarn", pf], cwd=g)
    if code: return "error", "patch did not apply: " + out[-300:]
    code, out = sh(["python3", os.path.join(a.swe_dir, "grade.py"), tid, "--tree", g, "--quiet"], timeout=a.grade_timeout)
    shutil.rmtree(g, ignore_errors=True)
    return ("pass" if code == 0 else "error" if code == 2 else "fail"), out[-400:]


# ---------- results, compare, report ----------

def tally(results, manifest):
    out = {}
    for sn, s in manifest["sets"].items():
        rs = [r for r in results if r["set"] == sn]
        if not rs: continue
        valid = [r for r in rs if r["state"] in ("pass", "fail")]
        passed = sum(1 for r in valid if r["state"] == "pass")
        out[sn] = {"pass": passed, "valid": len(valid), "of": s["of"], "pass_line": s["pass_line"], "invalid": len(rs) - len(valid), "met": passed >= s["pass_line"] and len(valid) == len(rs) and len(rs) == s["of"]}
    return out


def compare_runs(old, new):
    """Regressions: valid pass in the old run, valid fail in the new one. Improvements the other way. Invalid runs are never a verdict."""
    o = {(r["set"], r["id"]): r["state"] for r in old.get("results", [])}
    reg, imp, unknown = [], [], []
    for r in new.get("results", []):
        k = (r["set"], r["id"]); was = o.get(k)
        if r["state"] not in ("pass", "fail"): unknown.append(r["id"]); continue
        if was == "pass" and r["state"] == "fail": reg.append(r["id"])
        if was == "fail" and r["state"] == "pass": imp.append(r["id"])
    return {"regressions": reg, "improvements": imp, "not_comparable": unknown}


def render_md(run, cmp=None):
    L = [f"# Coding bench {run['run_id']}", "", f"Model: {run['model']} (expected {run['expect_model']}). Started {run['started']}. Pass = graded on a pristine tree with only the model's non-test patch; a run counts only when the receipt shows the expected model.", ""]
    L += ["| Set | Pass | Valid | Of | Line | Met |", "|---|---:|---:|---:|---:|---|"]
    for sn, t in run["tally"].items():
        L.append(f"| {sn} | {t['pass']} | {t['valid']} | {t['of']} | {t['pass_line']} | {'yes' if t['met'] else 'no'} |")
    L += ["", "| Set | Task | Result | Lane verdict | Steps | Secs | Note |", "|---|---|---|---|---:|---:|---|"]
    for r in run["results"]:
        p = r.get("pi", {})
        L.append(f"| {r['set']} | {r['id']} | {r['state']} | {p.get('verdict', '')} | {p.get('steps') or ''} | {p.get('secs') or ''} | {(r.get('why') or '').replace('|', '/').replace(chr(10), ' ')[:120]} |")
    if cmp is not None:
        L += ["", "## Against the last stored run", "", f"- Regressions: {', '.join(cmp['regressions']) or 'none'}", f"- Improvements: {', '.join(cmp['improvements']) or 'none'}", f"- Not comparable (invalid or skipped): {', '.join(cmp['not_comparable']) or 'none'}"]
    return "\n".join(L) + "\n"


def latest_run(out_dir, skip=None):
    runs = sorted(d for d in (os.listdir(out_dir) if os.path.isdir(out_dir) else []) if os.path.isfile(os.path.join(out_dir, d, "results.json")) and d != skip)
    return json.load(open(os.path.join(out_dir, runs[-1], "results.json"))) if runs else None


def cmd_run(a):
    manifest = load_manifest(a.manifest)
    sets = [s for s in a.sets.split(",") if s]
    only = set(x for x in (a.tasks or "").split(",") if x)
    run_id = a.tag or datetime.datetime.now().strftime("%Y%m%d-%H%M%S")
    os.makedirs(a.out, exist_ok=True)
    d = os.path.join(a.out, run_id); os.makedirs(d, exist_ok=True)
    results = []
    prev_part = os.path.join(d, "results.json")
    if os.path.isfile(prev_part):   # resume: keep tasks already graded pass or fail in this run id
        results = [r for r in json.load(open(prev_part)).get("results", []) if r["state"] in ("pass", "fail")]
        print(f"resuming {run_id}: {len(results)} finished tasks kept", flush=True)
    done = {(r["set"], r["id"]) for r in results}
    todo = [(sn, t) for sn in sets for t in manifest["sets"][sn]["tasks"] if (not only or t in only) and (sn, t) not in done]
    arm(a, "claim", f"bench-{run_id}", str(os.getpid()))
    try:
        for sn, t in todo:
            print(f"[{sn}] {t} ...", flush=True)
            r = run_task(a, manifest, sn, t, run_id); results.append(r)
            json.dump({"run_id": run_id, "partial": True, "results": results}, open(prev_part, "w"), indent=1)   # a killed run loses nothing finished
            print(f"  -> {r['state']} {r.get('why', '')[:100]}", flush=True)
    finally:
        arm(a, "release", f"bench-{run_id}")
    run = {"run_id": run_id, "model": a.model, "expect_model": a.expect_model, "started": datetime.datetime.now().isoformat(timespec="seconds"), "results": results}
    run["tally"] = tally(results, {"sets": {k: v for k, v in manifest["sets"].items() if k in sets}})
    prev = json.load(open(a.baseline)) if a.baseline else latest_run(a.out, skip=run_id)
    cmp = compare_runs(prev, run) if prev else None
    run["compare"] = cmp
    json.dump(run, open(os.path.join(d, "results.json"), "w"), indent=1)
    open(os.path.join(d, "report.md"), "w").write(render_md(run, cmp))
    print(render_md(run, cmp))
    if cmp and cmp["regressions"]: return 1
    return 0 if all(t["met"] for t in run["tally"].values()) or only else 3


def cmd_compare(a):
    old, new = json.load(open(a.old)), json.load(open(a.new))
    c = compare_runs(old, new); print(json.dumps(c, indent=1)); return 1 if c["regressions"] else 0


def cmd_report(a):
    run = json.load(open(os.path.join(a.dir, "results.json")))
    print(render_md(run, run.get("compare"))); return 0


def main(argv=None):
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    sub = ap.add_subparsers(dest="cmd", required=True)
    r = sub.add_parser("run")
    r.add_argument("--sets", default="hard8,round1,swe_nt"); r.add_argument("--tasks", default="")
    r.add_argument("--model", default=os.environ.get("PI_LANE_MODEL", "maipai-coder")); r.add_argument("--expect-model", default=os.environ.get("BENCH_EXPECT_MODEL", "27b"))
    r.add_argument("--pi-lane", default=os.environ.get("BENCH_PI_LANE", "pi-lane")); r.add_argument("--runs-dir")
    r.add_argument("--arm-status", default=os.environ.get("BENCH_ARM_STATUS", os.path.expanduser("~/.local/share/harness-trial/pi-lane/arm_status.py")))
    r.add_argument("--home-repo", default=os.environ.get("BENCH_HOME_REPO", REPO)); r.add_argument("--stack-repo", default=os.environ.get("MAIPAI_STACK_REPO", ""))
    r.add_argument("--swe-dir", default=os.environ.get("MAIPAI_SWE_DIR", ""))
    r.add_argument("--out", default=os.path.join(REPO, "data-scratch", "coding-bench")); r.add_argument("--work-root", default=os.environ.get("BENCH_WORK", os.path.join(REPO, "data-scratch", "coding-bench-trees")))
    r.add_argument("--manifest"); r.add_argument("--baseline"); r.add_argument("--tag")
    r.add_argument("--commons-tags", default=os.environ.get("BENCH_COMMONS_TAGS", os.path.join(os.path.dirname(REPO), "commons-tags")), help="folder holding the shared-package tag checkouts that old commits pin"); r.add_argument("--install-cmd", default="bun install"); r.add_argument("--task-timeout", type=int, default=9000); r.add_argument("--grade-timeout", type=int, default=1800)
    r.add_argument("--min-free-gb", type=float, default=float(os.environ.get("BENCH_MIN_FREE_GB", "40"))); r.add_argument("--health-url", default=os.environ.get("BENCH_HEALTH_URL", ""), help="URL that must answer 200 before each task (the Stack /healthz)"); r.add_argument("--keep-trees", action="store_true"); r.add_argument("--dry-run", action="store_true")
    c = sub.add_parser("compare"); c.add_argument("old"); c.add_argument("new")
    p = sub.add_parser("report"); p.add_argument("dir")
    a = ap.parse_args(argv)
    return {"run": cmd_run, "compare": cmd_compare, "report": cmd_report}[a.cmd](a)


if __name__ == "__main__":
    sys.exit(main())
