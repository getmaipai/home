#!/usr/bin/env python3
"""Tests for coding_bench.py: a fake pi-lane and a throwaway git repo, no model call.
Run: python3 -m unittest backend/scripts/bench/test_coding_bench.py  (or python3 backend/scripts/bench/test_coding_bench.py)"""
import json, os, stat, subprocess, sys, tempfile, time, unittest

HERE = os.path.dirname(os.path.abspath(__file__)); sys.path.insert(0, HERE)
import coding_bench as cb

FAKE = r'''#!/usr/bin/env python3
import json, os, sys
a = sys.argv[1:]; g = lambda k: a[a.index(k) + 1]
w, name = g("--worktree"), g("--name")
mode = os.environ.get("FAKE_MODE", "fix")
if mode == "fix": open(os.path.join(w, "backend/src/x.txt"), "w").write("fixed\n")
if mode == "edit-test": os.makedirs(os.path.join(w, "backend/tests"), exist_ok=True); open(os.path.join(w, "backend/tests/cheat.test.ts"), "w").write("x")
d = os.path.join(os.environ["PI_LANE_RUNS"], name); os.makedirs(d)
json.dump({"verdict": "DONE" if mode == "fix" else "FAILED", "steps": 7, "seconds": 3, "flags": [x for x in os.environ.get("FAKE_FLAGS", "").split(",") if x], "served": {"body_model": os.environ.get("FAKE_SERVED", "qwen-27b-test")}}, open(os.path.join(d, "receipt.json"), "w"))
print("DONE" if mode == "fix" else "FAILED")
'''


def make_repo(root):
    r = os.path.join(root, "repo"); os.makedirs(os.path.join(r, "backend/src"))
    open(os.path.join(r, "backend/src/x.txt"), "w").write("broken\n")
    open(os.path.join(r, "package.json"), "w").write("{}")
    for c in (["init", "-q"], ["add", "-A"], ["-c", "user.name=t", "-c", "user.email=t@example.invalid", "commit", "-q", "-m", "p"]):
        subprocess.run(["git", "-C", r, *c], check=True, capture_output=True)
    sha = subprocess.run(["git", "-C", r, "rev-parse", "HEAD"], capture_output=True, text=True).stdout.strip()
    return r, sha


def manifest(root, sha):
    d = os.path.join(root, "m"); t = os.path.join(d, "tasks/hard8/t1"); os.makedirs(t)
    json.dump({"id": "t1", "repo": "home", "commit": sha, "parent": sha, "test_cmd": "grep -q fixed backend/src/x.txt", "test_files": [], "source_files_changed": ["backend/src/x.txt"]}, open(os.path.join(t, "task.json"), "w"))
    open(os.path.join(t, "brief.md"), "w").write("make x.txt say fixed")
    p = os.path.join(d, "sets.json")
    json.dump({"sets": {"hard8": {"kind": "commit", "dir": "tasks/hard8", "tasks": ["t1"], "pass_line": 1, "of": 1}}}, open(p, "w"))
    # task_info reads BENCH-relative dirs: point the module at this folder for the test
    cb.BENCH = d
    return p


class Bench(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.mkdtemp(); self.repo, self.sha = make_repo(self.tmp); self.m = manifest(self.tmp, self.sha)
        self.lane = os.path.join(self.tmp, "pi-lane"); open(self.lane, "w").write(FAKE); os.chmod(self.lane, os.stat(self.lane).st_mode | stat.S_IEXEC)
        self.out = os.path.join(self.tmp, "out"); os.environ["PI_LANE_RUNS"] = os.path.join(self.tmp, "runs")

    def run_bench(self, tag, mode="fix", served="qwen-27b-test"):
        os.environ["FAKE_MODE"] = mode; os.environ["FAKE_SERVED"] = served
        argv = ["run", "--manifest", self.m, "--sets", "hard8", "--pi-lane", self.lane, "--home-repo", self.repo, "--out", self.out, "--work-root", os.path.join(self.tmp, "w"),
                "--install-cmd", "", "--arm-status", "", "--min-free-gb", "0", "--tag", tag]
        rc = cb.main(argv)
        return rc, json.load(open(os.path.join(self.out, tag, "results.json")))

    def test_pass_is_graded_on_a_pristine_tree(self):
        rc, run = self.run_bench("a1")
        self.assertEqual(run["results"][0]["state"], "pass"); self.assertEqual(rc, 0)
        self.assertTrue(run["tally"]["hard8"]["met"])
        self.assertTrue(os.path.isfile(os.path.join(self.out, "a1", "report.md")))

    def test_regression_against_the_last_run_is_flagged(self):
        self.run_bench("a1")
        rc, run = self.run_bench("a2", mode="none")
        self.assertEqual(run["results"][0]["state"], "fail"); self.assertEqual(run["compare"]["regressions"], ["t1"]); self.assertEqual(rc, 1)

    def test_failure_under_ship_overlap_is_invalid(self):
        os.environ["FAKE_FLAGS"] = "SHIP-OVERLAP"
        try: rc, run = self.run_bench("a4", mode="none")
        finally: os.environ.pop("FAKE_FLAGS")
        self.assertEqual(run["results"][0]["state"], "invalid")

    def test_resume_keeps_finished_tasks(self):
        self.run_bench("r1")
        rc, run = self.run_bench("r1")   # same tag again: the finished task is kept, not rerun
        self.assertEqual(len(run["results"]), 1); self.assertFalse(os.path.isdir(os.path.join(os.environ["PI_LANE_RUNS"], "bench-r1-t1-2")))

    def test_ready_reports_pressure_memory_and_health(self):
        import coding_bench_guard as g
        self.assertEqual(g.ready(0, ""), "" if g.pressure_level() == 1 else g.ready(0, ""))
        self.assertIn("free memory", g.ready(10 ** 6, ""))
        self.assertIn("health", g.ready(0, "http://127.0.0.1:9/healthz"))
        self.assertTrue(g.wait_ready(10 ** 6, "", max_s=1, poll=0.2))   # gives up with the reason
        self.assertGreater(g.loadavg(), -1)

    def test_wrong_served_model_is_invalid_not_a_failure(self):
        rc, run = self.run_bench("a3", served="some-other-model")
        self.assertEqual(run["results"][0]["state"], "invalid"); self.assertEqual(run["tally"]["hard8"]["valid"], 0)

    def test_test_edits_never_reach_the_pristine_grade(self):
        d, files = cb.patch_of(self._tree_with_test_edit(), set())
        self.assertNotIn("cheat.test.ts", d); self.assertEqual(files, ["backend/src/x.txt"])

    def _tree_with_test_edit(self):
        t = os.path.join(self.tmp, "tt"); cb.build_commit_tree(json.load(open(os.path.join(cb.BENCH, "tasks/hard8/t1/task.json"))), self.repo, t, "")
        open(os.path.join(t, "backend/src/x.txt"), "w").write("fixed\n"); os.makedirs(os.path.join(t, "backend/tests")); open(os.path.join(t, "backend/tests/cheat.test.ts"), "w").write("x")
        return t

    def test_infinite_memory_test_command_is_killed(self):
        code, out = cb.sh("python3 -c \"x=[]\nwhile True: x.append(bytearray(b'a')*(50*2**20))\"", cwd=self.tmp, timeout=120, shell=True)
        self.assertEqual(code, 137); self.assertIn("memory", out)

    def test_orphan_left_in_the_task_tree_is_swept(self):
        import coding_bench_guard as g
        d = os.path.realpath(os.path.join(self.tmp, "orph")); os.makedirs(d)
        p = subprocess.Popen(["sleep", "300"], cwd=d, start_new_session=True); time.sleep(0.5)
        self.assertIn(p.pid, g.sweep(d, since_s=60)); p.wait(timeout=5)

    def test_pins_point_at_an_existing_tag_folder(self):
        tags = os.path.join(self.tmp, "ct"); os.makedirs(os.path.join(tags, "spec-spec-v0.1.9", "spec")); os.makedirs(os.path.join(tags, "spec-spec-v0.1.10", "spec"))
        d = os.path.join(self.tmp, "pt"); os.makedirs(os.path.join(d, "backend"))
        open(os.path.join(d, "backend/package.json"), "w").write('{"dependencies":{"@maipai/spec":"file:../../commons-tags/spec-spec-v0.1.2/spec"}}')
        cb.fix_pins(d, tags)
        self.assertIn(os.path.join(tags, "spec-spec-v0.1.10", "spec"), open(os.path.join(d, "backend/package.json")).read())

    def test_compare_ignores_invalid_runs(self):
        old = {"results": [{"set": "s", "id": "a", "state": "pass"}]}; new = {"results": [{"set": "s", "id": "a", "state": "invalid"}]}
        c = cb.compare_runs(old, new); self.assertEqual(c["regressions"], []); self.assertEqual(c["not_comparable"], ["a"])

    def test_shipped_manifest_is_complete(self):
        cb.BENCH = os.path.join(HERE, "coding-bench"); m = cb.load_manifest()
        self.assertEqual({k: len(v["tasks"]) for k, v in m["sets"].items()}, {"hard8": 8, "round1": 5, "swe_nt": len(m["sets"]["swe_nt"]["tasks"])})
        self.assertGreaterEqual(len(m["sets"]["swe_nt"]["tasks"]), 12)
        for sn in ("hard8", "round1"):
            for t in m["sets"][sn]["tasks"]:
                i = cb.task_info(m, sn, t); self.assertTrue(os.path.isfile(i["brief"])); self.assertTrue(i["test_cmd"])


if __name__ == "__main__":
    unittest.main()
