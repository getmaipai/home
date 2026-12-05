import json,re,statistics as st,sys
G='/Users/jessetorres/Developer/github.com/getmaipai/home/data-scratch/chatgpt-gap/'
def L(p): return [json.loads(l) for l in open(G+p)]
corpus={r['id']:r for r in L('corpus/turns.jsonl')}; held={r['id']:r for r in L('heldout/turns.jsonl')}
emoji=re.compile('[\U0001F300-\U0001FAFF☀-➿]')
def f(t): return dict(w=len(t.split()),hdr=bool(re.search(r'^#{1,4} ',t,re.M)),tbl='|---' in t.replace(' ',''),emo=bool(emoji.search(t)),bul=bool(re.search(r'^\s*[-*] ',t,re.M)))
def agg(ts):
    fs=[f(t) for t in ts]; n=len(fs); w=sorted(x['w'] for x in fs)
    return dict(n=n,med=st.median(w),p90=w[int(n*.9)-1],hdr=round(100*sum(x['hdr'] for x in fs)/n),tbl=round(100*sum(x['tbl'] for x in fs)/n),emo=round(100*sum(x['emo'] for x in fs)/n),bul=round(100*sum(x['bul'] for x in fs)/n))
out={}
raw={r['id']:r for r in L('run/instant.jsonl') if r.get('answer')}
home={r['id']:r for r in L('run/home-instant.jsonl') if r.get('reply') and not r.get('error')}
ids=[i for i in home if i in raw and corpus[i]['position']==0]
out['core75']={'n':len(ids),'chatgpt':agg([corpus[i]['answer'] for i in ids]),'raw':agg([raw[i]['answer'] for i in ids]),'home':agg([home[i]['reply'] for i in ids])}
rawh={r['id']:r for r in L('run/heldout-instant.jsonl') if r.get('answer')}
homeh={r['id']:r for r in L('run/home-heldout.jsonl') if r.get('reply') and not r.get('error')}
hid=[i for i in homeh if i in rawh]
out['held39']={'n':len(hid),'chatgpt':agg([held[i]['answer'] for i in hid]),'raw':agg([rawh[i]['answer'] for i in hid]),'home':agg([homeh[i]['reply'] for i in hid])}
print(json.dumps(out,indent=1))
json.dump(out,open(G+'run/stats-home-vs-raw.json','w'),indent=1)
