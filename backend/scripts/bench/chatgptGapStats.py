#!/usr/bin/env python3
"""Deterministic style stats for a chat gap run, unweighted and population-weighted, plus repeat noise.
Weight of a prompt = fair-pool size of its stratum / prompts sampled from it (stats.json), so the 10 quick questions drawn from 2,281
count as 2,281 and not as 10. Refuses rows not served by the Standard model.
usage: chatgptGapStats.py <gap dir> <run name> [<repeat run name> ...]"""
import json, re, sys, statistics as st
G = sys.argv[1].rstrip('/') + '/'
names = sys.argv[2:]
corpus = {}
for p in ('corpus/turns.jsonl', 'heldout/turns.jsonl'):
    try:
        for l in open(G + p): r = json.loads(l); corpus[r['id']] = r
    except FileNotFoundError: pass
sj = json.load(open(G + 'stats.json'))['perStratum']
W = {k: (v['pool'] / v['sampled']) if v.get('sampled') else 0 for k, v in sj.items()}
emoji = re.compile('[\U0001F300-\U0001FAFF☀-➿]')
def feat(t): return dict(words=len(t.split()), hdr=bool(re.search(r'^#{1,4} ', t, re.M)), bul=bool(re.search(r'^\s*[-*] ', t, re.M)), bold='**' in t, code='```' in t, table='|---' in t.replace(' ', ''), emoji=bool(emoji.search(t)))
def wq(vals, ws, q):
    pairs = sorted(zip(vals, ws)); tot = sum(w for _, w in pairs); acc = 0
    for v, w in pairs:
        acc += w
        if acc >= q * tot: return v
    return pairs[-1][0]
def agg(ts, ws):
    fs = [feat(t) for t in ts]; n = len(fs); words = [f['words'] for f in fs]
    o = {'n': n, 'median_words': wq(words, ws, .5), 'p90_words': wq(words, ws, .9)}
    tw = sum(ws)
    for k in ('hdr', 'bul', 'bold', 'code', 'table', 'emoji'): o[k + '_pct'] = round(100 * sum(w for f, w in zip(fs, ws) if f[k]) / tw)
    return o
def load(name):
    rows = [json.loads(l) for l in open(G + f'run/{name}.jsonl')]
    return [r for r in rows if r.get('answer') and not r.get('error') and not r['side']]
out = {}
for name in names:
    rows = load(name)
    bad = [r for r in rows if not str(r.get('servedModel', '')).startswith('qwen3-6-35b-a3b')]
    rows = [r for r in rows if r not in bad]
    ids = [r for r in rows if r['id'] in corpus]
    ref = [corpus[r['id']]['answer'] for r in ids]; loc = [r['answer'] for r in ids]
    one = [1] * len(ids)
    w = [W.get(r['stratum'], 1) or 1 for r in ids]
    out[name] = {'refused_not_standard': len(bad), 'unweighted': {'local': agg(loc, one), 'reference': agg(ref, one)}, 'population_weighted': {'local': agg(loc, w), 'reference': agg(ref, w)},
                 'speed': {'median_total_s': round(st.median(r['ms'] for r in ids) / 1000, 1), 'median_tok_per_s': round(st.median(r['timings']['predicted_per_second'] for r in ids if r.get('timings')))}}
if len(names) > 1:
    base = {r['id']: len(r['answer'].split()) for r in load(names[0])}
    noise = {}
    for name in names[1:]:
        m = {r['id']: len(r['answer'].split()) for r in load(name)}
        common = [i for i in m if i in base]
        d = [abs(m[i] - base[i]) / max(1, base[i]) for i in common]
        noise[name] = {'prompts': len(common), 'median_abs_word_change_pct': round(100 * st.median(d)) if d else None, 'median_words_a': st.median(base[i] for i in common) if common else None, 'median_words_b': st.median(m[i] for i in common) if common else None}
    out['repeat_noise_vs_' + names[0]] = noise
json.dump(out, open(G + 'run/stats-v2.json', 'w'), indent=1)
print(json.dumps(out, indent=1))
