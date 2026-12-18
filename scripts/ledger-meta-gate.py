#!/usr/bin/env python3
"""Meta gate for a promise ledger: a DONE item counts only when its check is a real end-to-end test.

Usage: python3 scripts/ledger-meta-gate.py <slug> [--only ID,ID]

For every DONE item in ~/.claude/promises/<slug>.json it finds the test file named in the item's check, then requires:
  1. the file parses (a Python file with ast, a TypeScript test by a token scan);
  2. it launches one of the agent's own processes (a subprocess call naming agent_service.py or home_body.py; the call may sit in a helper
     module the test imports from its own folder), imports the Home app (src/app.ts) or starts the hub process (Bun.spawn of src/index.ts);
  3. it uses no mock, monkeypatch or spyOn, and imports nothing from src/lib/ (helpers it imports are read too);
  4. mutation: a clean copy of origin/main with the entry stubbed out (the process exits at once, or app.ts throws on import): the check
     must fail there. A check that still passes proves nothing about the entry.
Deviation from the design note (2026-12-18): home_body.py counts as an entry beside agent_service.py, because the body helper is its own
process and the head moves are made there; reviewers should confirm.
Exit 0 only when every DONE item passes all four steps.
"""
import ast
import json
import os
import re
import shutil
import subprocess
import sys
import tempfile

LEDGER = os.path.expanduser("~/.claude/promises/%s.json")
TEST_PATH = re.compile(r"[\w./-]*(?:test_\w+\.py|\w+\.test\.ts)")
FORBIDDEN_WORDS = re.compile(r"\b(mock|monkeypatch|spyOn|MagicMock|patch\()", re.I)
TS_INNER_IMPORT = re.compile(r"""from\s+["'](?:@/lib/|(?:\.\./)+src/lib/|src/lib/)""")
TS_APP_IMPORT = re.compile(r"""from\s+["'](?:@/app|(?:\.\./)+src/app|src/app)(?:\.ts)?["']""")


CD = re.compile(r"cd\s+(\S+)")
_extracts = {}


def repo_root(directory):
    return subprocess.run(["git", "-C", directory, "rev-parse", "--show-toplevel"], capture_output=True, text=True).stdout.strip()


def extract(repo):
    """origin/main of a repo, unpacked once into a temp folder: the gate judges what is landed, not what a checkout holds."""
    if repo not in _extracts:
        tmp = tempfile.mkdtemp(prefix="meta-gate-src-")
        archive = subprocess.run(["git", "-C", repo, "archive", "origin/main"], capture_output=True)
        if archive.returncode == 0:
            subprocess.run(["tar", "-x", "-C", tmp], input=archive.stdout, check=True)
        _extracts[repo] = tmp
    return _extracts[repo]


def find_test(item):
    """(path inside the origin/main copy, repo root) of the test the check names, or (None, None)."""
    cd = CD.search(item.get("check", ""))
    directory = cd.group(1) if cd else item.get("cwd", "")
    if not os.path.isdir(directory):
        return None, None
    repo = repo_root(directory)
    if not repo:
        return None, None
    inside = os.path.relpath(directory, repo)
    copy = extract(repo)
    for hit in TEST_PATH.findall(item.get("check", "")):
        for base in (inside, os.path.join(inside, "backend"), os.path.join(inside, "agent"), os.path.dirname(inside)):
            path = os.path.join(copy, base, hit)
            if os.path.isfile(path):
                return path, repo
    return None, None


ENTRY_NAMES = ("agent_service.py", "home_body.py")


def local_helpers(path, tree):
    """Python files in the test's own folder that it imports (from helper import x), so a launch kept in a helper still counts."""
    folder, found = os.path.dirname(path), []
    for node in ast.walk(tree):
        names = [node.module] if isinstance(node, ast.ImportFrom) and node.module else [a.name for a in node.names] if isinstance(node, ast.Import) else []
        for name in names:
            candidate = os.path.join(folder, name.split(".")[0] + ".py")
            if os.path.isfile(candidate) and candidate != path:
                found.append(candidate)
    return found


def py_entries(tree):
    """The agent process names that a subprocess call in this tree launches."""
    names = set()
    for node in ast.walk(tree):
        if isinstance(node, ast.Call):
            fn = ast.unparse(node.func)
            if fn.startswith("subprocess.") or fn in ("Popen", "run"):
                for arg in node.args:
                    for n in ast.walk(arg):
                        if isinstance(n, ast.Constant) and isinstance(n.value, str):
                            names.update(entry for entry in ENTRY_NAMES if entry in n.value)
    return names


def py_launches_agent(tree):
    return bool(py_entries(tree))


def py_inner_imports(tree):
    return [ast.unparse(n) for n in ast.walk(tree) if isinstance(n, (ast.Import, ast.ImportFrom))
            and any(m in ast.unparse(n) for m in ("agent_service", "home_body", "home_client", "head_control", "home_gestures", "gaze"))
            and "import subprocess" not in ast.unparse(n)]


def mutate(item, entries, repo):
    """Run the item's check on a clean copy of origin/main with the entry stubbed. Returns a problem string, or None when the check failed there."""
    tmp = tempfile.mkdtemp(prefix="meta-gate-")
    try:
        archive = subprocess.run(["git", "-C", repo, "archive", "origin/main"], capture_output=True)
        if archive.returncode != 0:
            return "mutation could not copy origin/main of " + repo
        subprocess.run(["tar", "-x", "-C", tmp], input=archive.stdout, check=True)
        for sub in ("", "backend", "agent", "host"):           # installed dependencies are not in git: link the checkout's
            for modules in ("node_modules", ".venv"):
                source = os.path.join(repo, sub, modules)
                target = os.path.join(tmp, sub, modules)
                if os.path.isdir(source) and not os.path.exists(target):
                    os.symlink(source, target)
        stubbed = []
        for root, _dirs, files in os.walk(tmp):
            for name in files:
                full = os.path.join(root, name)
                if name in entries and full.endswith(("agent/" + name, "/" + name)) and "/tests/" not in full:
                    with open(full, encoding="utf-8") as f:
                        text = f.read()
                    with open(full, "w", encoding="utf-8") as f:
                        f.write("raise SystemExit(0)   # meta gate mutation: the entry does nothing\n" + text)
                    stubbed.append(full)
                if name in ("app.ts", "index.ts") and name in entries and full.endswith("src/" + name):
                    with open(full, encoding="utf-8") as f:
                        text = f.read()
                    with open(full, "w", encoding="utf-8") as f:
                        f.write('throw new Error("meta gate mutation: the app does nothing");\n' + text)
                    stubbed.append(full)
        if not stubbed:
            return "mutation found no entry file to stub in " + repo
        command = item["check"].replace(repo, tmp)
        result = subprocess.run(["bash", "-c", command], capture_output=True, text=True, timeout=900)
        if result.returncode == 0:
            return "mutation: the check still passes with the entry stubbed (" + ", ".join(os.path.basename(x) for x in stubbed) + ")"
        return None
    except subprocess.TimeoutExpired:
        return None            # a check that hangs without its entry has failed
    finally:
        shutil.rmtree(tmp, ignore_errors=True)


def check(item):
    path, repo = find_test(item)
    if not path:
        return ["no test file found in the check (a bare command is not an end-to-end test)"]
    text = open(path, encoding="utf-8").read()
    problems, entries = [], set()
    if path.endswith(".py"):
        try:
            tree = ast.parse(text)
        except SyntaxError as exc:
            return [f"{path} does not parse: {exc}"]
        trees, texts = [tree], [text]
        for helper in local_helpers(path, tree):
            helper_text = open(helper, encoding="utf-8").read()
            try:
                trees.append(ast.parse(helper_text))
                texts.append(helper_text)
            except SyntaxError as exc:
                problems.append(f"{helper} does not parse: {exc}")
        for t in trees:
            entries |= py_entries(t)
        if not entries:
            problems.append("does not launch agent_service.py or home_body.py as a subprocess")
        inner = [i for t in trees for i in py_inner_imports(t)]
        if inner:
            problems.append("imports inner modules: " + "; ".join(inner[:3]))
        text = "\n".join(texts)
    else:
        texts = [text]
        for rel in re.findall(r"""from\s+["'](\./[\w./-]+)["']""", text):          # helpers the test imports from its own folder
            for suffix in (".ts", ""):
                helper = os.path.normpath(os.path.join(os.path.dirname(path), rel + suffix))
                if os.path.isfile(helper):
                    texts.append(open(helper, encoding="utf-8").read())
                    break
        text = "\n".join(texts)
        if TS_APP_IMPORT.search(text):
            entries = {"app.ts"}
        elif re.search(r"Bun\.spawn\([^)]*src/index\.ts", text, re.S):
            entries = {"index.ts"}           # the whole hub as its own process, which contains the app
        else:
            problems.append("does not import the Home app (src/app.ts) or start the hub process (src/index.ts)")
        if TS_INNER_IMPORT.search(text):
            problems.append("imports from src/lib/")
    if FORBIDDEN_WORDS.search(text):
        problems.append("uses mock, monkeypatch or spyOn")
    if not problems:
        problem = mutate(item, entries, repo)
        if problem:
            problems.append(problem)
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
        status = "PASS" if not problems else "FAIL"
        failing += 1 if problems else 0
        print(f"{status:18} {item['id']}  {'; '.join(problems)[:200]}")
    passed = len(done) - failing
    print(f"meta gate: {passed} of {len(done)} DONE items are proven end to end")
    return 0 if failing == 0 else 1


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
