#!/usr/bin/env python3
"""Merge diagnostic labels for the final tables: cloud labels (Codex luna high) for rows the privacy gate let out, local labels (Standard) for rows it held back.
usage: chatgptGapMerge.py <gap dir> <config>  -> writes judge/final-<config>.json (counts only, no text)"""
import glob, json, sys, collections
G = sys.argv[1].rstrip('/') + '/'; cfg = sys.argv[2]
side = {}
for l in open(G + 'corpus/turns.jsonl'): r = json.loads(l); side[r['id']] = r['side']
def raw(path):
    s = open(path).read(); return json.loads(s[s.index('['):s.rindex(']') + 1])
cloud = {}
paths = glob.glob(G + f'judge/diag-{cfg}/out-*.json') + glob.glob(G + f'judge/diag-web-{cfg}/out-*.json')
for p in paths:
    for o in raw(p): cloud[o['key'].split('|')[0]] = o
local = {}
try:
    for l in open(G + f'judge/local-{cfg}.jsonl'): o = json.loads(l); local[o['key'].split('|')[0]] = o
except FileNotFoundError: pass
final = {}
for i, o in cloud.items():
    if i not in local: final[i] = ('cloud', o)
for i, o in local.items(): final[i] = ('local', o)
out = {}
for part in ('core', 'web'):
    for src in ('cloud', 'local', 'all'):
        rows = [o for i, (s, o) in final.items() if (side[i] == (part == 'web')) and (src == 'all' or s == src)]
        t = collections.defaultdict(collections.Counter)
        for o in rows:
            for k, v in o.items():
                if k in ('key', 'fix', 'judge') : continue
                t[k][str(v)] += 1
        out[f'{part}-{src}'] = {'n': len(rows), 'tally': {k: dict(v) for k, v in t.items()}}
    fixes = [o.get('fix') for i, (s, o) in final.items() if side[i] == (part == 'web') and o.get('fix')]
    out[f'{part}-fixes'] = fixes
json.dump(out, open(G + f'judge/final-{cfg}.json', 'w'), indent=1)
print({k: v['n'] for k, v in out.items() if isinstance(v, dict) and 'n' in v})
