import json,glob,os,sys
old_dir,new_dir=sys.argv[1],sys.argv[2]
def load(d):
    r={}
    for f in glob.glob(d+'/*.json'):
        j=json.load(open(f)); r[j['name']]={c['name']:c for c in j['classes']}
    return r
O,N=load(old_dir),load(new_dir)
tot=dict(cls_missing=0,cls_extra=0,meth_old=0,meth_missing=0,meth_extra=0,doc_lost=0,doc_gained=0,ret_lost=0,
         cls_doc_lost=0,field_missing=0,field_doc_lost=0,ctor_doc_lost=0)
lost=[]
print('%-40s %5s %5s %6s %6s %6s %6s %6s'%('package','clsO','clsN','mthO','miss','extra','docLost','docGain'))
for p in sorted(set(O)|set(N)):
    o,n=O.get(p,{}),N.get(p,{})
    mo=mn=miss=extra=dl=dg=0
    for c in set(o)|set(n):
        oc,nc=o.get(c),n.get(c)
        if oc and nc:
            # Class text, fields, constructors (old files: methods named <init>; new: "constructors").
            if oc.get('docu') and not nc.get('docu'): tot['cls_doc_lost']+=1; lost.append(p+' '+c)
            fo={f['name']:f for f in oc.get('fields',[])}; fn={f['name']:f for f in nc.get('fields',[])}
            for f in set(fo)-set(fn): tot['field_missing']+=1; lost.append(p+' '+c+'.'+f)
            for f in set(fo)&set(fn):
                if fo[f].get('docu') and not fn[f].get('docu'): tot['field_doc_lost']+=1; lost.append(p+' '+c+'.'+f)
            co=[m for m in oc['methods'] if m['name']=='<init>']+oc.get('constructors',[])
            cn=nc.get('constructors',[])+[m for m in nc['methods'] if m['name']=='<init>']
            for m in co:
                same=[x for x in cn if len(x['params'])==len(m['params'])]
                if m.get('docu') and same and not any(x.get('docu') for x in same): tot['ctor_doc_lost']+=1; lost.append(p+' '+c+'.<init>')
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
for l in lost: print('lost:',l)
