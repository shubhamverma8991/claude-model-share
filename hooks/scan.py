"""Sum token usage per model across Claude Code transcripts since a start time.

Usage: python3 -I scan.py <start_epoch_ms | auto>
"auto" starts at the latest Thursday 7:30 pm, local time.
Prints JSON: {"models": {model_id: weighted_tokens},
             "split": {model_id: {"input": n, "output": n, "cached": n}},
             "days": {"YYYY-MM-DD": weighted_tokens},
             "last": {model_id: weighted_tokens},
             "lastSoFar": {model_id: weighted_tokens},
             "files": n, "start": epoch_ms}
"input" is fresh input plus cache writes, "cached" is cache reads (raw counts).
"days" totals every model's weighted tokens per local calendar day.
"last" is the week before the start (the previous window, whole); "lastSoFar"
is that week up to the same point in it as now is in this one.
"""
import json, os, sys, time
from datetime import datetime, timedelta

root = os.path.join(os.environ.get('CLAUDE_CONFIG_DIR') or os.path.expanduser('~/.claude'), 'projects')
if sys.argv[1] == 'auto':
    now = datetime.now()
    s = (now - timedelta(days=(now.weekday() - 3) % 7)).replace(hour=19, minute=30, second=0, microsecond=0)
    if s > now:
        s -= timedelta(days=7)
    start = s.timestamp()
else:
    start = int(sys.argv[1]) / 1000
WEEK = 7 * 24 * 3600
last_start = start - WEEK
same_point = time.time() - WEEK
seen = set()
models = {}
last = {}
last_so_far = {}
split = {}
days = {}
files = 0

for dirpath, _, names in os.walk(root):
    for name in names:
        if not name.endswith('.jsonl'):
            continue
        path = os.path.join(dirpath, name)
        try:
            mtime = os.path.getmtime(path)
            if mtime < last_start:
                continue
            fh = open(path, encoding='utf-8', errors='replace')
        except OSError:
            continue
        if mtime >= start:
            files += 1
        with fh:
            for line in fh:
                if '"usage"' not in line or '"assistant"' not in line:
                    continue
                try:
                    d = json.loads(line)
                except ValueError:
                    continue
                if d.get('type') != 'assistant':
                    continue
                m = d.get('message') or {}
                u = m.get('usage')
                model = m.get('model')
                if not u or not model or model == '<synthetic>':
                    continue
                ts = d.get('timestamp')
                try:
                    at = datetime.fromisoformat(ts.replace('Z', '+00:00')).timestamp()
                except Exception:
                    continue
                if at < last_start:
                    continue
                key = (m.get('id'), d.get('requestId'))
                if key in seen:
                    continue
                seen.add(key)
                fresh = (u.get('input_tokens') or 0) + (u.get('cache_creation_input_tokens') or 0)
                out = u.get('output_tokens') or 0
                cached = u.get('cache_read_input_tokens') or 0
                weighted = fresh + out + 0.1 * cached
                if at < start:
                    last[model] = last.get(model, 0) + weighted
                    if at < same_point:
                        last_so_far[model] = last_so_far.get(model, 0) + weighted
                    continue
                models[model] = models.get(model, 0) + weighted
                day = datetime.fromtimestamp(at).strftime('%Y-%m-%d')
                days[day] = days.get(day, 0) + weighted
                one = split.setdefault(model, {'input': 0, 'output': 0, 'cached': 0})
                one['input'] += fresh
                one['output'] += out
                one['cached'] += cached

print(json.dumps({'models': models, 'split': split, 'days': days,
                  'last': last, 'lastSoFar': last_so_far, 'files': files, 'start': int(start * 1000)}))
