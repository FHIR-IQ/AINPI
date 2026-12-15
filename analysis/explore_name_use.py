"""Tally Practitioner.name use-code patterns in one NDH release file.

Reads Practitioner NDJSON on stdin and prints one JSON object of counts.
Keys ending in _active count records with active = true. Family names are
compared on letters only, upper-cased. Used for the 2026-12-14 article
"Former names presented as current in the National Provider Directory".

    zstd -dc <release>/Practitioner*.ndjson.zst | python3 analysis/explore_name_use.py

The same counts for any archived release, on Databricks, are the first query
in docs/articles/2026-12-14-former-names-presented-as-current.md.
"""
import json, sys, collections
c = collections.Counter(); uses = collections.Counter()
for line in sys.stdin:
    try: r = json.loads(line)
    except Exception: c['bad_json'] += 1; continue
    if r.get('resourceType') != 'Practitioner': continue
    c['practitioners'] += 1
    act = r.get('active') is True
    if act: c['active'] += 1
    names = [n for n in (r.get('name') or []) if isinstance(n, dict)]
    if not names: c['no_name'] += 1; continue
    for n in names: uses[n.get('use') or '(none)'] += 1
    fam = lambda n: ''.join(ch for ch in str(n.get('family') or '').upper() if ch.isalpha())
    off = [n for n in names if n.get('use') == 'official']
    usual = [n for n in names if n.get('use') == 'usual']
    distinct_fam = {fam(n) for n in names if fam(n)}
    k = lambda key: (c.__setitem__(key, c[key] + 1), act and c.__setitem__(key + '_active', c[key + '_active'] + 1))
    if len(names) > 1: k('multi_name')
    if len(distinct_fam) > 1: k('multi_family')
    if len({fam(n) for n in off if fam(n)}) > 1: k('official_conflicting_families')
    if len(usual) > 1: k('multiple_usual')
    if any(n.get('use') in ('old', 'maiden') for n in names): k('any_old_or_maiden')
    if any(isinstance(n.get('period'), dict) and n['period'].get('end') for n in names): k('any_period_end')
    if any(n.get('text') for n in names): k('any_name_text')
    if names[0].get('use') != 'official': k('name0_not_official')
    if len(distinct_fam) > 1 and not any(n.get('use') in ('old', 'maiden') for n in names) and not any(isinstance(n.get('period'), dict) and n['period'].get('end') for n in names):
        k('multi_family_none_marked_superseded')
print(json.dumps({'counts': dict(c), 'uses': dict(uses)}))
