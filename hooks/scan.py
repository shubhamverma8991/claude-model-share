"""Sum token usage per model across Claude Code transcripts since a start time.

Usage: python3 -I scan.py <start_epoch_ms | auto>
"auto" starts at the latest Thursday 7:30 pm, local time.
Prints JSON: {"models": {model_id: weighted_tokens},
             "split": {model_id: {"input": n, "output": n, "cached": n}},
             "days": {"YYYY-MM-DD": weighted_tokens},
             "last": {model_id: weighted_tokens},
             "lastSoFar": {model_id: weighted_tokens},
             "cost": {model_id: usd}, "costDays": {"YYYY-MM-DD": usd},
             "files": n, "start": epoch_ms}
"input" is fresh input plus cache writes, "cached" is cache reads (raw counts).
"days" totals every model's weighted tokens per local calendar day.
"last" is the week before the start (the previous window, whole); "lastSoFar"
is that week up to the same point in it as now is in this one.
"cost" is what the same usage would cost at Anthropic's published API prices
(per million tokens: input, cache writes, cache reads, output), an estimate
only: subscription plans don't bill per token. Models missing from PRICES
are left out of it.
"""
import json, os, re, sys, time
from datetime import datetime, timedelta

# USD per million tokens on the Claude API: input, output, cache read.
# Cache writes are 1.25x input (5 minutes) or 2x input (1 hour). From
# https://platform.claude.com/docs/en/about-claude/pricing (December 2026).
PRICES = {
    'fable-5-2': (8, 40, 0.20), 'mythos-5-2': (8, 40, 0.20),
    'fable-5-1': (10, 50, 0.25), 'mythos-5-1': (10, 50, 0.25),
    'fable-5': (10, 50, 1), 'mythos-5': (10, 50, 1),
    'opus-5-6': (4, 20, 0.20), 'opus-5-5': (4, 20, 0.20), 'opus-5': (5, 25, 0.50),
    'opus-4-8': (5, 25, 0.50), 'opus-4-7': (5, 25, 0.50), 'opus-4-6': (5, 25, 0.50),
    'opus-4-5': (5, 25, 0.50), 'opus-4-1': (15, 75, 1.50), 'opus-4': (15, 75, 1.50),
    'sonnet-5-6': (2, 10, 0.10), 'sonnet-5-5': (2, 10, 0.10), 'sonnet-5': (2, 10, 0.20),
    'sonnet-4-6': (3, 15, 0.30), 'sonnet-4-5': (3, 15, 0.30), 'sonnet-4': (3, 15, 0.30),
    'haiku-5-5': (0.10, 0.50, 0.01), 'haiku-4-5': (1, 5, 0.10),
}
# Claude Haiku 5.5 costs more when one request's prompt is over 100k tokens.
LONG_PROMPT = {'haiku-5-5': (100_000, (0.50, 2.50, 0.05))}
# Fast mode's premium: input and output price per million, caching on top.
FAST = {'fable-5-2': (16, 80), 'mythos-5-2': (16, 80),
        'opus-5-6': (8, 40), 'opus-5-5': (8, 40), 'opus-5': (10, 50)}
WEB_SEARCH = 10 / 1000  # per search


def price_key(model):
    """"claude-opus-5-5-20261001[1m]" -> "opus-5-5"; None when unknown."""
    m = re.match(r'claude-([a-z]+)-(\d+)(?:-(\d{1,2}))?(?:-\d{8})?$', re.sub(r'\[.*\]$', '', model))
    if not m:
        return None
    key = f'{m[1]}-{m[2]}' + (f'-{m[3]}' if m[3] else '')
    return key if key in PRICES else None


def cost_of(model, u):
    """USD for one reply's usage at API prices, or None for an unknown model."""
    key = price_key(model)
    if not key:
        return None
    fin, fout, fread = PRICES[key]
    fresh = u.get('input_tokens') or 0
    write = u.get('cache_creation_input_tokens') or 0
    read = u.get('cache_read_input_tokens') or 0
    out = u.get('output_tokens') or 0
    long_at = LONG_PROMPT.get(key)
    if long_at and fresh + write + read > long_at[0]:
        fin, fout, fread = long_at[1]
    mult_read = fread / fin
    if u.get('speed') == 'fast' and key in FAST:
        fin, fout = FAST[key]
        fread = fin * mult_read
    split = u.get('cache_creation') or {}
    hour = split.get('ephemeral_1h_input_tokens') or 0
    five = max(0, write - hour)
    usd = (fresh * fin + five * fin * 1.25 + hour * fin * 2 + read * fread + out * fout) / 1e6
    searches = (u.get('server_tool_use') or {}).get('web_search_requests') or 0
    usd += searches * WEB_SEARCH
    if u.get('inference_geo') == 'us':
        usd *= 1.1
    return usd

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
cost = {}
cost_days = {}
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
                usd = cost_of(model, u)
                if usd is not None:
                    cost[model] = cost.get(model, 0) + usd
                    cost_days[day] = cost_days.get(day, 0) + usd
                one = split.setdefault(model, {'input': 0, 'output': 0, 'cached': 0})
                one['input'] += fresh
                one['output'] += out
                one['cached'] += cached

print(json.dumps({'models': models, 'split': split, 'days': days,
                  'last': last, 'lastSoFar': last_so_far, 'cost': cost, 'costDays': cost_days,
                  'files': files, 'start': int(start * 1000)}))
