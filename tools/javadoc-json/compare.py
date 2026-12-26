import json,glob,re,sys
old_dir,new_dir=sys.argv[1],sys.argv[2]
def load(d):
    r={}
    for f in glob.glob(d+'/*.json'):
        with open(f,encoding='utf-8') as s: j=json.load(s)
        r[j['name']]={c['name']:c for c in j['classes']}
    return r
def types(m):
    """Parameter types without package and type arguments; None if the file does not give them."""
    t=[p.get('type') for p in m['params']]
    return [re.sub(r'<.*>','',x).strip().split('.')[-1] for x in t] if all(t) else None
def label(m): return '%s(%s)'%(m['name'],','.join(types(m) or ['?']*len(m['params'])))
def match(old,new):
    """Pairs of the same method: by parameter types, or by their number where a side has no types."""
    new=list(new); pairs=[]; missing=[]
    def take(m,same):
        n=next((x for x in new if x['name']==m['name'] and same(types(m),types(x),x)),None)
        if n is not None: new.remove(n); pairs.append((m,n))
        return n is not None
    rest=[m for m in old if not take(m,lambda a,b,x: a is not None and a==b)]
    for m in rest:
        if not take(m,lambda a,b,x: (a is None or b is None) and len(m['params'])==len(x['params'])): missing.append(m)
    return pairs,missing,new
O,N=load(old_dir),load(new_dir)
tot=dict(cls_missing=0,cls_extra=0,meth_old=0,meth_missing=0,meth_extra=0,doc_lost=0,doc_gained=0,ret_lost=0,
         cls_doc_lost=0,field_missing=0,field_doc_lost=0,ctor_doc_lost=0)
lost=[]
def ctors(c): return [{**m,'name':'<init>'} for m in c.get('constructors',[])]+[m for m in c['methods'] if m['name']=='<init>']
print('%-40s %5s %5s %6s %6s %6s %6s %6s'%('package','clsO','clsN','mthO','miss','extra','docLost','docGain'))
for p in sorted(set(O)|set(N)):
    o,n=O.get(p,{}),N.get(p,{})
    mo=miss=extra=dl=dg=0
    for c in sorted(set(o)|set(n)):
        oc,nc=o.get(c),n.get(c)
        at=p+' '+c
        if not nc:
            tot['cls_missing']+=1
            if oc.get('docu'): lost.append(at)
        if not oc: tot['cls_extra']+=1
        if oc and nc:
            # Class text, fields, constructors (old files: methods named <init>; new: "constructors").
            if oc.get('docu') and not nc.get('docu'): tot['cls_doc_lost']+=1; lost.append(at+' description')
            fo={f['name']:f for f in oc.get('fields',[])}; fn={f['name']:f for f in nc.get('fields',[])}
            for f in sorted(set(fo)-set(fn)): tot['field_missing']+=1; lost.append(at+'.'+f)
            for f in sorted(set(fo)&set(fn)):
                if fo[f].get('docu') and not fn[f].get('docu'): tot['field_doc_lost']+=1; lost.append(at+'.'+f)
            pairs,gone,_=match(ctors(oc),ctors(nc))
            for m in gone+[a for a,b in pairs if not b.get('docu')]:
                if m.get('docu'): tot['ctor_doc_lost']+=1; lost.append(at+'.'+label(m))
        def meths(x): return [m for m in x['methods'] if m['name']!='<init>'] if x else []
        pairs,gone,new=match(meths(oc),meths(nc))
        mo+=len(pairs)+len(gone); miss+=len(gone); extra+=len(new)
        lost+=[at+'.'+label(m) for m in gone if m.get('docu')]
        for a,b in pairs:
            if a.get('docu') and not b.get('docu'): dl+=1; lost.append(at+'.'+label(a))
            if b.get('docu') and not a.get('docu'): dg+=1
            if a.get('returnType') and not b.get('returnType'): tot['ret_lost']+=1; lost.append(at+'.'+label(a)+' return type')
    print('%-40s %5d %5d %6d %6d %6d %6d %6d'%(p,len(o),len(n),mo,miss,extra,dl,dg))
    for k,v in (('meth_old',mo),('meth_missing',miss),('meth_extra',extra),('doc_lost',dl),('doc_gained',dg)): tot[k]+=v
print(tot)
for l in lost: print('lost:',l)
