#!/usr/bin/env python3
"""Per sampled turn: how much work ChatGPT did before answering (thinking messages, thinking seconds, searches, references).
Reads the export in place, writes numbers only (no text) to <out>/traces.json.
usage: chatgptGapTrace.py <export dir> <sample-v1.json> <out dir>"""
import glob, json, re, sys
exp, sample, out = sys.argv[1:4]
cand = json.load(open(sample))['candidates']
want = {c['conversationId'] for c in cand}
convs = {}
for f in sorted(glob.glob(exp + '/conversations-*.json')):
    for c in json.load(open(f)):
        cid = c.get('conversation_id') or c.get('id')
        if cid in want: convs[cid] = c
def turns(c):
    m = c['mapping']; path = []; n = c.get('current_node')
    while n:
        path.append(m[n]); n = m[n].get('parent')
    path.reverse()
    out = []
    for node in path:
        msg = node.get('message')
        if not msg: continue
        role = msg['author']['role']
        if role == 'user': out.append({'user': msg, 'assistant': []})
        elif role == 'assistant' and out: out[-1]['assistant'].append(msg)
    return out
res = {}
for cd in cand:
    c = convs.get(cd['conversationId'])
    if not c: continue
    ts = turns(c)
    if cd['position'] >= len(ts): continue
    a = ts[cd['position']]['assistant']
    thoughts = [m for m in a if m['content']['content_type'] == 'thoughts']
    chars = 0
    for m in thoughts:
        for t in m['content'].get('thoughts', []):
            chars += len(t.get('content', '') or '') + len(t.get('summary', '') or '')
    secs = 0
    for m in a:
        if m['content']['content_type'] == 'reasoning_recap':
            mt = re.search(r'(\d+)\s*(second|minute)', ' '.join(map(str, m['content'].get('content', ''))) if isinstance(m['content'].get('content'), list) else str(m['content'].get('content', '')))
            if mt: secs += int(mt.group(1)) * (60 if mt.group(2) == 'minute' else 1)
    groups = sum(len(m.get('metadata', {}).get('search_result_groups', []) or []) for m in a)
    results = sum(len(g.get('entries', []) or []) for m in a for g in (m.get('metadata', {}).get('search_result_groups', []) or []))
    reftypes = {}
    for m in a:
        for r in m.get('metadata', {}).get('content_references', []) or []:
            reftypes[r.get('type', '?')] = reftypes.get(r.get('type', '?'), 0) + 1
    res[cd['id']] = {'thought_msgs': len(thoughts), 'thought_chars': chars, 'thinking_seconds': secs, 'search_groups': groups, 'search_results': results, 'ref_types': reftypes, 'assistant_msgs': len(a), 'model': a[-1].get('metadata', {}).get('model_slug') if a else None}
json.dump(res, open(out + '/traces.json', 'w'))
print(len(res), 'traces;', sum(1 for v in res.values() if v['thought_msgs']), 'with thinking;', sum(1 for v in res.values() if v['search_groups']), 'with search')
