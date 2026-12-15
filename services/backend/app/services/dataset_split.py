"""Plan a reproducible split without modifying samples or frozen revisions."""
import hashlib
import json
import random
from collections import Counter, defaultdict
from math import floor

from app.core.errors import AppError

PARTS = ('train', 'val', 'test')


def source_groups(items):
    # A group may span slides, and different imports of one slide may use different group IDs.
    parent = {}

    def root(key):
        parent.setdefault(key, key)
        while parent[key] != key:
            parent[key] = parent[parent[key]]
            key = parent[key]
        return key

    keys = {}
    for row in items:
        source = str((row.meta_json or {}).get('group_id') or row.slide_id or '').strip()
        if not source:
            raise AppError('MISSING_SOURCE_GROUP', '有样本缺少来源分组，请先补充后再划分', 422)
        if row.slide_id:
            parent[root(('slide', row.slide_id))] = root(source)
        keys[row.id] = source
    groups = defaultdict(list)
    for row in items:
        groups[root(keys[row.id])].append(row)
    return groups


def targets(n, ratios):
    exact = {k: n*r for k,r in ratios.items()}
    counts = {k: floor(x) for k,x in exact.items()}
    for k in sorted(counts, key=lambda k: counts[k]-exact[k])[:n-sum(counts.values())]:
        counts[k] += 1
    for k in counts:
        if not counts[k]:
            counts[max(counts, key=counts.get)] -= 1
            counts[k] = 1
    return counts


def plan_split(items, body, classification):
    items = sorted(items, key=lambda row: row.id)
    ratios = dict(train=body.train, val=body.val, test=body.test)
    if abs(sum(ratios.values())-1) > 1e-6 or (body.test == 0) != body.keep_test:
        raise AppError('INVALID_SPLIT', '比例合计须为 100%，参与划分的各项比例须大于 0', 422)
    groups = source_groups(items)
    pool = dict(groups)
    assignment = {}
    if body.keep_test:
        del ratios['test']
        for key,rows in groups.items():
            parts = {row.split for row in rows}
            if 'test' in parts:
                if len(parts) > 1:
                    raise AppError('GROUP_SPLIT_LEAKAGE', '测试集与其他集合存在相同来源，请先核对来源或重新划分全部样本', 422)
                assignment[key] = 'test'
                del pool[key]
        if not assignment:
            raise AppError('EMPTY_TEST', '没有可保留的测试集，请选择全部重新划分', 422)
    if len(pool) < len(ratios):
        raise AppError('INSUFFICIENT_GROUPS', f'参与划分的样本至少需要 {len(ratios)} 个独立来源，当前只有 {len(pool)} 个', 422)

    # Allocate rare classes and large groups first. The seed breaks ties only.
    labels = {k: Counter(i.label for i in rows) if classification else Counter() for k,rows in pool.items()}
    sources = Counter(label for counts in labels.values() for label in counts)
    totals = Counter(i.label for rows in pool.values() for i in rows) if classification else Counter()
    wanted = targets(sum(map(len,pool.values())), ratios)
    sizes = Counter()
    counts = {part: Counter() for part in ratios}
    keys = list(pool)
    random.Random(body.seed).shuffle(keys)
    keys.sort(key=lambda k: (min((sources[c] for c in labels[k]), default=0), -len(pool[k])))
    for index,key in enumerate(keys):
        n = len(pool[key])
        empty = [p for p in ratios if not sizes[p]]
        choices = empty if len(keys)-index == len(empty) else list(ratios)

        def priority(p):
            # Prefer class coverage, then minimize overflow and normalized squared error.
            missing = sum(1 for c in labels[key] if sources[c] >= len(ratios) and not counts[p][c])
            overflow = max(0, sizes[p]+n-wanted[p])
            error = n*(2*sizes[p]+n)/wanted[p]
            for c,m in labels[key].items():
                error += m*(2*counts[p][c]+m)/(totals[c]*ratios[p])
            return -missing, overflow, error

        part = min(choices, key=priority)
        assignment[key] = part
        sizes[part] += n
        counts[part].update(labels[key])

    splits = {row.id: assignment[k] for k,rows in groups.items() for row in rows}
    distribution = defaultdict(Counter)
    if classification:
        for i in items:
            distribution[i.label][splits[i.id]] += 1
    fingerprint = [[i.id, i.label, i.slide_id, (i.meta_json or {}).get('group_id'),
                    i.split, splits[i.id]] for i in items]
    digest = hashlib.sha256(json.dumps(fingerprint, separators=(',', ':')).encode()).hexdigest()
    current = Counter(i.split for i in items)
    actual = Counter(splits.values())
    return splits, dict(groups=len(groups), seed=body.seed, preview_id=digest,
        current={p: current[p] for p in PARTS}, splits={p: actual[p] for p in PARTS},
        changed=sum(i.split != splits[i.id] for i in items),
        classes=[dict(label=c, **{p: dist[p] for p in PARTS}) for c,dist in sorted(distribution.items())])
