import json,sys,urllib.request,urllib.parse,concurrent.futures as cf,re
base=sys.argv[1]; out=sys.argv[2]; path=sys.argv[3] if len(sys.argv)>3 else '/search'
Q=json.load(open('queries.json'))
def norm(s): return re.sub(r'[^a-z0-9 ]+',' ',s.lower().replace("'",''))
def one(item):
    q,exp=item
    u=base+path+'?'+urllib.parse.urlencode({'q':q,'max':25})
    try:
        r=urllib.request.urlopen(urllib.request.Request(u,headers={'Origin':'https://dj-ski.pages.dev','User-Agent':'Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 Chrome/131 Mobile Safari/537.36'}),timeout=60); j=json.load(r)
    except urllib.error.HTTPError as e: j={'error':e.read().decode()[:200]}
    except Exception as e: j={'error':str(e)}
    tr=j.get('tracks',[]) or []
    if exp.startswith('*'):
        a=exp[1:]; n=sum(1 for t in tr if a in norm(t['artist']+' '+t.get('channel','')))
        hit= n>=8; rank=None
    else:
        art=norm(q).split()[0].replace('dbanj','d banj')
        rank=next((i+1 for i,t in enumerate(tr) if exp in norm(t['title']+' '+t.get('rawTitle','')) and (art in norm(t['artist']+' '+t.get('channel','')+' '+t.get('rawTitle','')).replace('dbanj','d banj'))),None)
        hit= rank is not None and rank<=5; n=None
    return {'q':q,'count':len(tr),'hit':hit,'rank':rank,'artistSongs':n,'top':[t['artist']+' - '+t['title'] for t in tr[:3]],'all':[[t['artist'],t['title'],t.get('channel',''),t.get('kind',''),t.get('duration',0)] for t in tr],'error':j.get('error')}
with cf.ThreadPoolExecutor(int(sys.argv[4]) if len(sys.argv)>4 else 1) as ex: res=list(ex.map(one,Q))
json.dump(res,open(out,'w'),indent=1)
h=sum(r['hit'] for r in res); print(f'hit {h}/{len(res)}  avg results {sum(r["count"] for r in res)/len(res):.1f}')
for r in res: print(('OK ' if r['hit'] else 'MISS'), r['count'], r['rank'], r['artistSongs'], r['q'], '|', r['top'][:2], r['error'] or '')
