#!/usr/bin/env python3
"""Writes docs/dev/module-index.md: every folder under backend/src/lib and every route file under backend/src/routes, with the first line of its leading comment (empty when none) and, for routes, the mount path taken from where the app mounts it.

  python3 scripts/module-index.py           rewrite docs/dev/module-index.md
  python3 scripts/module-index.py --check   exit 1 if the file is stale (names what changed and the regenerate command)
  python3 scripts/module-index.py --root DIR run against another tree (used by scripts/moduleIndex.test.ts)

Standard library only. Every entry is read from the code itself, so the index cannot describe something that is not there.
"""
import os, re, sys

def rel(path, root):
    return os.path.relpath(path, root).replace(os.sep, "/")


def leading_comment(path):
    """The first line of the file's leading comment block, without its markers. Empty when the file has no leading comment."""
    try:
        text = open(path, errors="replace").read()
    except OSError:
        return ""
    lines = [l.strip() for l in text.splitlines()]
    # A leading comment block: // lines, /* ... */ blocks, or * continuation lines, possibly after a shebang.
    i = 0
    while i < len(lines) and (not lines[i] or lines[i].startswith("#!")):
        i += 1
    body = ""
    while i < len(lines) and not body:
        s = lines[i]
        m = re.match(r"^//+\s?(.*)$", s)
        if not m:
            m = re.match(r"^/\*+\s?(.*?)\*{0,2}/?$", s)
        if not m:
            m = re.match(r"^\*\s?(.*)$", s)
        if m:
            cand = m.group(1).strip().rstrip("*/").strip()
            if cand:
                body = cand
        elif s.startswith("/*"):
            pass
        else:
            break
        i += 1
    return body.replace("|", "/")


def resolve_import(spec, owner_dir):
    """Turn an import specifier into an absolute path under backend/src, or None."""
    spec = spec.strip()
    if spec.startswith("@/"):
        base = spec[2:]
    elif spec.startswith("."):
        base = os.path.relpath(os.path.normpath(os.path.join(owner_dir, spec)), owner_dir)
    else:
        return None
    # The alias @/ points at backend/src itself; relative imports resolve against the importing file's folder.
    for cand in (base + ".ts", base + "/index.ts"):
        p = os.path.normpath(os.path.join(owner_dir, cand))
        if os.path.exists(p):
            return p
    return None


def route_mounts(root):
    """Map each route file (relative to backend/src) to the mount paths that use it, read from app.ts and from other route files that mount sub-routers."""
    src = os.path.join(root, "backend", "src")
    mounts = {}

    def add(file_rel, path):
        mounts.setdefault(file_rel, [])
        if path not in mounts[file_rel]:
            mounts[file_rel].append(path)

    def scan(text, owner_dir):
        # Map imported names to their source files.
        name_file = {}
        for group in re.findall(r"import\s*\{([^}]*)\}\s*from\s*\"([^\"]+)\"", text):
            names, spec = group
            target = resolve_import(spec, owner_dir)
            if not target:
                continue
            for raw in names.split(","):
                name = raw.strip().split(" as ")[-1].strip()
                if name:
                    name_file[name] = rel(target, src)
        # Default imports: `import x from "..."` maps the whole specifier.
        for names, spec in re.findall(r"import\s+(\w+)\s+from\s*\"([^\"]+)\"", text):
            t = resolve_import(spec, owner_dir)
            if t:
                name_file[names] = rel(t, src)
        # Destructured loop bindings: `for (const { id, routes } of mediaAppRoutes)` binds `routes` to whatever mediaAppRoutes yields,
        # so a `.route()` call on it belongs to the file that builds that array (here mediaApps.ts).
        loop_var_file = {}
        for m in re.finditer(r"for\s*\(\s*const\s*\{([^}]*)\}\s*of\s*(\w+)", text):
            bindings, source = m.groups()
            source_file = name_file.get(source)
            for raw in bindings.split(","):
                parts = [p.strip() for p in raw.split(":")]
                local = parts[-1].strip()
                if local and source_file:
                    loop_var_file[local] = source_file
        # Each `x.route("/path", y)` line gives y's mount path.
        for m in re.finditer(r"(?:^|[;{}()])\s*(?:for\s*\([^)]*\)\s*)?(\w+(?:\.\w+)?)\.route\(\s*([`\"'][^`\"']+[`\"'])\s*,\s*([\w.]+)", text):
            _, path, expr = m.groups()
            path = path.strip("`\"'")
            head = expr.split("(")[0].split(".")[-1]
            target = name_file.get(head) or loop_var_file.get(head)
            if not target:
                continue
            clean = path.strip("/")
            if "${" in path:
                # A template placeholder becomes a named segment: `/api/plugins/${id}` -> /api/plugins/{id}.
                clean = re.sub(r"\$\{(\w+)\}", r"{\1}", clean)
            elif clean.startswith("{"):
                clean = "{" + clean.split("{", 1)[1].split("}", 1)[0] + "}"
            add(target, "/" + clean if clean else "/")

    app_path = os.path.join(src, "app.ts")
    if os.path.exists(app_path):
        scan(open(app_path, errors="replace").read(), src)
    routes_dir = os.path.join(src, "routes")
    for name in sorted(os.listdir(routes_dir)):
        if not name.endswith(".ts") or ".test." in name:
            continue
        p = os.path.join(routes_dir, name)
        scan(open(p, errors="replace").read(), routes_dir)
    return mounts


def render(root):
    src = os.path.join(root, "backend", "src")
    lib_dir = os.path.join(src, "lib")
    routes_dir = os.path.join(src, "routes")
    mounts = route_mounts(root)

    lib_rows = []
    for name in sorted(os.listdir(lib_dir)):
        d = os.path.join(lib_dir, name)
        if not os.path.isdir(d):
            continue
        note = ""
        for entry in sorted(os.listdir(d)):
            p = os.path.join(d, entry)
            if not os.path.isfile(p) or ".test." in entry or not entry.endswith(".ts"):
                continue
            note = leading_comment(p)
            if note:
                break
        lib_rows.append("| `%s/` | %s |" % (rel(d, root), note))

    route_rows = []
    for name in sorted(os.listdir(routes_dir)):
        if not name.endswith(".ts") or ".test." in name:
            continue
        p = os.path.join(routes_dir, name)
        file_rel = rel(p, root)
        paths = ", ".join("`%s`" % m for m in mounts.get(rel(p, src), []))
        route_rows.append("| `%s` | %s | %s |" % (file_rel, paths or "(not mounted)", leading_comment(p)))

    head = ("# Module index\n\n"
            "Generated by `scripts/module-index.py`; do not edit by hand. Every folder under `backend/src/lib` and every route file under "
            "`backend/src/routes`, with the first line of its leading comment (empty when the file has none) and, for routes, the mount path "
            "taken from where the app mounts it. Regenerate with `python3 scripts/module-index.py`.\n\n"
            "## Lib folders (`backend/src/lib`)\n\n| Folder | First comment line |\n|---|---|\n" + "\n".join(lib_rows) + "\n\n"
            "## Route files (`backend/src/routes`)\n\n| File | Mount path | First comment line |\n|---|---|---|\n" + "\n".join(route_rows) + "\n")
    return head


def main():
    argv = sys.argv[1:]
    root = None
    if "--root" in argv:
        i = argv.index("--root")
        root = argv[i + 1]
        del argv[i:i + 2]
    positional = [a for a in argv if not a.startswith("--")]
    root = root or (positional[0] if positional else os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
    out = os.path.join(root, "docs", "dev", "module-index.md")
    text = render(root)
    if "--check" in sys.argv:
        current = open(out).read() if os.path.exists(out) else ""
        if current == text:
            print("module index is current")
            sys.exit(0)
        missing = []
        cur_lines = set(current.splitlines())
        for line in text.splitlines():
            if line not in cur_lines:
                missing.append(line)
        detail = "; ".join(m[:160] for m in missing[:5]) if missing else "the header changed"
        print("docs/dev/module-index.md is stale (%s): run python3 scripts/module-index.py and commit it" % detail)
        sys.exit(1)
    os.makedirs(os.path.dirname(out), exist_ok=True)
    open(out, "w").write(text)
    print("wrote", rel(out, root), len(text.splitlines()), "lines")


if __name__ == "__main__":
    main()