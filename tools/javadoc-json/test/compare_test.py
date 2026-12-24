"""Checks compare.py on two small folders: every kind of loss is counted and listed. Run with test.sh."""
import json, os, subprocess, sys, tempfile

here = os.path.dirname(os.path.abspath(__file__))


def method(name, docu, *types, ret='void'):
    m = {'name': name, 'docu': docu, 'params': [{'name': 'p', 'type': t} if t else {'name': 'p'} for t in types]}
    return {**m, 'returnType': ret} if ret else m


def compare(old, new):
    with tempfile.TemporaryDirectory() as d:
        for name, classes in (('old', old), ('new', new)):
            os.mkdir(os.path.join(d, name))
            with open(os.path.join(d, name, 'q.json'), 'w', encoding='utf-8') as f:
                json.dump({'name': 'q', 'classes': [{'name': c, 'docu': c, 'methods': m} for c, m in classes.items()]}, f)
        out = subprocess.run([sys.executable, os.path.join(here, '..', 'compare.py'), d + '/old', d + '/new'],
                             capture_output=True, text=True, check=True).stdout.splitlines()
    totals = next(l for l in out if l.startswith('{'))
    return json.loads(totals.replace("'", '"')), [l for l in out if l.startswith('lost:')]


failures = 0


def check(got, expected, what):
    global failures
    if got != expected:
        failures += 1
        print('FAIL: %s: expected %s, got %s' % (what, expected, got), file=sys.stderr)


t, lost = compare({'A': [], 'Gone': [method('x', 'X')]}, {'A': [], 'New1': [], 'New2': []})
check((t['cls_missing'], t['cls_extra']), (1, 2), 'classes missing and extra')
check(lost, ['lost: q Gone', 'lost: q Gone.x()'], 'a described class that is gone, with its methods')

t, lost = compare({'A': [method('x', '', ret='int')]}, {'A': [method('x', '', ret=None)]})
check((t['ret_lost'], lost), (1, ['lost: q A.x() return type']), 'return type lost')

t, lost = compare({'A': [method('x', 'text', 'int'), method('x', 'text', 'java.lang.String')]},
                  {'A': [method('x', '', 'int'), method('x', 'text', 'String')]})
check((t['meth_old'], t['meth_missing'], t['doc_lost'], lost), (2, 0, 1, ['lost: q A.x(int)']),
      'overloads with the same number of parameters')

t, lost = compare({'A': [method('x', 'text', 'int'), method('x', 'text', 'long')]}, {'A': [method('x', 'text', 'int')]})
check((t['meth_missing'], lost), (1, ['lost: q A.x(long)']), 'one overload gone')

t, lost = compare({'A': [method('x', 'text', None)]}, {'A': [method('x', 'text', 'int')]})
check((t['meth_missing'], t['meth_extra'], lost), (0, 0, []), 'old file without parameter types: by number')

print('compare_test: %s' % ('%d check(s) failed' % failures if failures else 'all checks passed'))
sys.exit(1 if failures else 0)
