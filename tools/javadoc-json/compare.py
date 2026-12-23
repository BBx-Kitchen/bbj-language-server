import json,glob,os,sys
old_dir,new_dir=sys.argv[1],sys.argv[2]
def load(d):
    r={}
    for f in glob.glob(d+'/*.json'):
        j=json.load(open(f)); r[j['name']]={c['name']:c for c in j['classes']}
    return r
O,N=load(old_dir),load(new_dir)
tot=dict(cls_missing=0,cls_extra=0,meth_old=0,meth_missing=0,meth_extra=0,doc_lost=0,doc_gained=0,ret_lost=0)
print('%-40s %5s %5s %6s %6s %6s %6s %6s'%('package','clsO','clsN','mthO','miss','extra','docLost','docGain'))
for p in sorted(set(O)|set(N)):
    o,n=O.get(p,{}),N.get(p,{})
    mo=mn=miss=extra=dl=dg=0
    for c in set(o)|set(n):
        oc,nc=o.get(c),n.get(c)
        def keys(x): 
            return {} if not x else {(m['name'],len(m['params'])):m for m in x['methods']}
        ko,kn=keys(oc),keys(nc)
        mo+=len(ko)
        miss+=len(set(ko)-set(kn)); extra+=len(set(kn)-set(ko))
        for k in set(ko)&set(kn):
            if ko[k].get('docu') and not kn[k].get('docu'): dl+=1
            if kn[k].get('docu') and not ko[k].get('docu'): dg+=1
    print('%-40s %5d %5d %6d %6d %6d %6d %6d'%(p,len(o),len(n),mo,miss,extra,dl,dg))
    for k,v in (('meth_old',mo),('meth_missing',miss),('meth_extra',extra),('doc_lost',dl),('doc_gained',dg)): tot[k]+=v
print(tot)
