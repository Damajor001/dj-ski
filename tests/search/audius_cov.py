import json,urllib.request,urllib.parse,re,concurrent.futures as cf
Q=json.load(open('queries.json'))
def norm(s): return re.sub(r'[^a-z0-9 ]+',' ',s.lower().replace("'",''))
def get(path,**p):
    p['app_name']='DJski'
    u='https://api.audius.co/v1'+path+'?'+urllib.parse.urlencode(p)
    return json.load(urllib.request.urlopen(urllib.request.Request(u,headers={'User-Agent':'Mozilla/5.0'}),timeout=30))['data']
def one(item):
    q,exp=item
    try: d=get('/tracks/search',query=q,limit=20)
    except Exception as e: return {'q':q,'err':str(e)}
    if exp.startswith('*'):
        a=exp[1:]; own=[t for t in d if a in norm(t['user']['name'])]
        return {'q':q,'artistOnly':True,'ownTracks':len(own),'verified':sum(t['user'].get('is_verified',False) for t in own),'top':[t['user']['name']+' - '+t['title'] for t in d[:3]]}
    art=norm(q).split()[0].replace('dbanj','banj')
    m=[t for t in d if exp in norm(t['title']) and art in norm(t['user']['name']+' '+t['title'])]
    off=[t for t in m if t['user'].get('is_verified')]
    return {'q':q,'any':len(m)>0,'verified':len(off)>0,'top':[(t['user']['name'],t['title'],t['user'].get('is_verified'),t.get('bpm'),t.get('musical_key'),t['duration']) for t in m[:2]]}
with cf.ThreadPoolExecutor(6) as ex: R=list(ex.map(one,Q))
json.dump(R,open('audius_coverage.json','w'),indent=1)
songs=[r for r in R if 'any' in r]
print('songs with some upload (title+artist match):',sum(r['any'] for r in songs),'/',len(songs))
print('from a verified artist account:',sum(r['verified'] for r in songs),'/',len(songs))
for r in R: print(r)
