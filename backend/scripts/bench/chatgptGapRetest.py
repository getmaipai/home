#!/usr/bin/env python3
"""Fix-1 retest: paired difference in major-invention rate with and without a rule, bootstrap 95% interval over prompts.
Reads judge/diag-homej-{base,rule}-r{1,2,3}/out-*.json (cloud labels). usage: chatgptGapRetest.py <gap dir>"""
import glob, json, random, sys
G = sys.argv[1].rstrip('/') + '/'
def raw(p):
    s = open(p).read(); return json.loads(s[s.index('['):s.rindex(']') + 1])
def cloud(cfg):
    d = {}
    for p in glob.glob(G + f'judge/diag-{cfg}/out-*.json'):
        for o in raw(p): d[o['key'].split('|')[0]] = o
    return d
conds = {c: [cloud(f'homej-{c}-r{k}') for k in (1, 2, 3)] for c in ('base', 'rule')}
common = set.intersection(*[set(d) for ds in conds.values() for d in ds])
rate = lambda c, i, f: sum(d[i].get(f) == 'major' for d in conds[c]) / 3
diff = [rate('rule', i, 'invented') - rate('base', i, 'invented') for i in common]
rnd = random.Random(1); boots = sorted(sum(rnd.choice(diff) for _ in diff) / len(diff) for _ in range(5000))
print(json.dumps({'prompts': len(common), 'base': sum(rate('base', i, 'invented') for i in common) / len(common), 'rule': sum(rate('rule', i, 'invented') for i in common) / len(common), 'paired_diff': sum(diff) / len(diff), 'ci95': [boots[125], boots[4875]]}))
