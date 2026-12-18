#!/usr/bin/env python3
"""Meta gate for a promise ledger: a DONE item counts only when its check is a real end-to-end test.

Usage: python3 scripts/ledger-meta-gate.py <slug> [--only ID,ID]

For every DONE item in ~/.claude/promises/<slug>.json it finds the test file named in the item's check, then requires:
  1. the file parses (a Python file with ast, a TypeScript test by a token scan);
  2. it launches agent_service.py (a subprocess call naming it) or imports the Home app (src/app.ts);
  3. it uses no mock, monkeypatch or spyOn, and imports nothing from src/lib/;
  4. mutation: with the entry point stubbed out, the check must fail. Step 4 needs a per-repo stub and is NOT RUN yet:
     the gate says so and exits 1, so it can never pass by skipping it.
Exit 0 only when every DONE item passes all four steps.
"""
import ast
import json
import os
import re
import sys

LEDGER = os.path.expanduser("~/.claude/promises/%s.json")
TEST_PATH = re.compile(r"[\w./-]*(?:test_\w+\.py|\w+\.test\.ts)")
FORBIDDEN_WORDS = re.compile(r"\b(mock|monkeypatch|spyOn|MagicMock|patch\()", re.I)
TS_INNER_IMPORT = re.compile(r"""from\s+["'](?:@/lib/|(?:\.\./)+src/lib/|src/lib/)""")
TS_APP_IMPORT = re.compile(r"""from\s+["'](?:@/app|(?:\.\./)+src/app|src/app)(?:\.ts)?["']""")


def find_test(item):
    cwd = item.get("cwd", "")
    for hit in TEST_PATH.findall(item.get("check", "")):
        for base in (cwd, os.path.join(cwd, "backend"), os.path.join(cwd, "agent"), os.path.dirname(cwd)):
            path = hit if os.path.isabs(hit) else os.path.join(base, hit)
            if os.path.isfile(path):
                return path
    return None


def py_launches_agent(tree):
    for node in ast.walk(tree):
        if isinstance(node, ast.Call):
            fn = ast.unparse(node.func)
            if fn.startswith("subprocess.") or fn in ("Popen", "run"):
                if any(isinstance(n, ast.Constant) and isinstance(n.value, str) and "agent_service.py" in n.value
                       for a in node.args for n in ast.walk(a)):
                    return True
    return False


def py_inner_imports(tree):
    return [ast.unparse(n) for n in ast.walk(tree) if isinstance(n, (ast.Import, ast.ImportFrom))
            and any(m in ast.unparse(n) for m in ("agent_service", "home_body", "home_client", "head_control", "home_gestures", "gaze"))
            and "import subprocess" not in ast.unparse(n)]


def check(item):
    path = find_test(item)
    if not path:
        return ["no test file found in the check (a bare command is not an end-to-end test)"]
    text = open(path, encoding="utf-8").read()
    problems = []
    if path.endswith(".py"):
        try:
            tree = ast.parse(text)
        except SyntaxError as exc:
            return [f"{path} does not parse: {exc}"]
        if not py_launches_agent(tree):
            problems.append("does not launch agent_service.py as a subprocess")
        inner = py_inner_imports(tree)
        if inner:
            problems.append("imports inner modules: " + "; ".join(inner[:3]))
    else:
        if not TS_APP_IMPORT.search(text):
            problems.append("does not import the Home app (src/app.ts)")
        if TS_INNER_IMPORT.search(text):
            problems.append("imports from src/lib/")
    if FORBIDDEN_WORDS.search(text):
        problems.append("uses mock, monkeypatch or spyOn")
    problems.append("mutation step NOT RUN (stub the entry point and re-run is not implemented yet)")
    return problems


def main(argv):
    if not argv:
        print(__doc__)
        return 2
    only = set(argv[argv.index("--only") + 1].split(",")) if "--only" in argv else None
    ledger = json.load(open(LEDGER % argv[0]))
    done = [i for i in ledger["items"] if i.get("verdict") == "DONE" and (only is None or i["id"] in only)]
    failing = 0
    for item in done:
        problems = check(item)
        real = [p for p in problems if "mutation step NOT RUN" not in p]
        status = "PASS" if not problems else ("PASS-but-unmutated" if not real else "FAIL")
        failing += 1 if problems else 0
        print(f"{status:18} {item['id']}  {'; '.join(problems)[:200]}")
    passed = len(done) - failing
    print(f"meta gate: {passed} of {len(done)} DONE items are proven end to end")
    return 0 if failing == 0 else 1


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
