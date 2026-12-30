import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register, Timer } from 'claude-code'

import type { ContextUse, FiveHour, ModelRow, RunningAgent, Snapshot, TokenSplit } from '../types'

// Share of tokens per model across every Claude Code session on this computer,
// for the current weekly limit window, shown in a pane and the status line.

const PANE = 'model-share'
const TITLE = 'Model share'
const WEEK_MS = 7 * 24 * 60 * 60 * 1000
const FIVE_HOURS_MS = 5 * 60 * 60 * 1000
const DAY_MS = 24 * 60 * 60 * 1000
const CONTEXT_COLOR = '#5BC8E8'
const TOOLS_COLOR = '#A78BFA'
const OTHER_COLOR = '#6E6E73'
const TICK_COLOR = '#A1A1A6'
const TONE_HEX = { success: '#7FB069', warning: '#D9A23B', error: '#E5534B' } as const
// The desktop bar's thickness in CSS pixels.
const BAR_PX = 6
const LIMIT_KEY = 'limit'
// The meter's quiet track.
const TRACK = '#3A3A3C'
// Recount this often while a session is open. Local file scan only: no model
// calls, no tokens.
const DEFAULT_REFRESH_MS = 3 * 60_000
const REFRESH_KEY = 'refreshMs'
const SPLIT_KEY = 'showSplit'
// The choices offered in the pane; 0 is off.
const INTERVALS = [
  { value: String(60_000), label: '1 min' },
  { value: String(3 * 60_000), label: '3 min' },
  { value: String(5 * 60_000), label: '5 min' },
  { value: String(10 * 60_000), label: '10 min' },
  { value: '0', label: 'Off' },
] as const
// The choice after `ms` in INTERVALS, wrapping round (an unlisted one starts over).
const nextInterval = (ms: number) => {
  const i = INTERVALS.findIndex(o => o.value === String(ms))
  return Number(INTERVALS[(i + 1) % INTERVALS.length]?.value ?? DEFAULT_REFRESH_MS)
}
const intervalLabel = (ms: number) =>
  ms <= 0 ? 'off' : ms % 60_000 === 0 ? `${ms / 60_000}m` : `${Math.round(ms / 1000)}s`

type SavedLimit = { weekPct: number; resetsAt?: string; at: number }
type SavedFive = { pct: number; resetsAt?: string; at: number }
const FIVE_KEY = 'fiveHour'

// The auto-refresh interval in ms (0 = off), kept in $.store across sessions.
const refreshEvery = atom({ plugin: 'model-share', key: 'refreshMs' } as const, DEFAULT_REFRESH_MS)

// Whether each model's row also shows its input / output / cached tokens,
// kept in $.store across sessions.
const showSplit = atom({ plugin: 'model-share', key: 'showSplit' } as const, false)

// This session's agents that are running right now, oldest first.
const agentsRunning = atom({ plugin: 'model-share', key: 'agentsRunning' } as const, [])

// Whether the "Agents running" box is open, listing each one. Closed at the
// start of every session.
const showAgents = atom({ plugin: 'model-share', key: 'showAgents' } as const, false)

// Whether the API cost estimate is open. Closed at the start of every session,
// to save room.
const showCost = atom({ plugin: 'model-share', key: 'showCost' } as const, false)

const snapshot = atom({ plugin: 'model-share', key: 'snapshot' } as const, null, {
  shape: 'snapshot-6',
})

type Scan = {
  models: Record<string, number>
  split?: Record<string, TokenSplit>
  days?: Record<string, number>
  last?: Record<string, number>
  lastSoFar?: Record<string, number>
  cost?: Record<string, number>
  costDays?: Record<string, number>
  files: number
  start: number
}

// Brand-ish colors per model family, readable on dark and light.
const COLORS: Record<string, string> = {
  Opus: '#D97757',
  Sonnet: '#6A9BCC',
  Fable: '#7FB069',
  Haiku: '#C9A227',
}
const colorOf = (name: string) => COLORS[name.split(' ')[0] ?? ''] ?? '#9A8FD1'

// "claude-sonnet-5-5-20261001[1m]" -> "Sonnet 5.5"
const pretty = (id: string): string => {
  const m = id.replace(/\[.*\]$/, '').match(/claude-([a-z]+)-(\d+)(?:-(\d{1,2}))?(?:-\d{8})?$/)
  const family = m?.[1]
  if (!m || !family) return id
  const name = family.charAt(0).toUpperCase() + family.slice(1)
  return m[3] ? `${name} ${m[2]}.${m[3]}` : `${name} ${m[2]}`
}

// Rows per display name: ids that read the same ("claude-opus-5-5" and its
// 1M-context variant) are merged, their token splits summed.
const rowsOf = (
  models: Record<string, number>,
  split: Record<string, TokenSplit> = {},
  cost?: Record<string, number>,
): ModelRow[] => {
  const merged: Record<string, number> = {}
  const costs = cost ? byName(cost) : undefined
  const splits: Record<string, TokenSplit> = {}
  for (const [id, n] of Object.entries(models)) {
    const name = pretty(id)
    merged[name] = (merged[name] ?? 0) + n
    const one = split[id]
    if (one) {
      const sum = splits[name] ?? { input: 0, output: 0, cached: 0 }
      splits[name] = {
        input: sum.input + one.input,
        output: sum.output + one.output,
        cached: sum.cached + one.cached,
      }
    }
  }
  const total = Object.values(merged).reduce((a, b) => a + b, 0)
  if (total === 0) return []
  return Object.entries(merged)
    .map(([name, tokens]) => ({
      name, tokens, pct: (tokens / total) * 100, split: splits[name],
      cost: costs ? (costs[name] ?? 0) : undefined,
    }))
    .sort((a, b) => b.pct - a.pct)
}

// Weighted tokens per display name, ids merged as in rowsOf.
const byName = (models: Record<string, number> = {}): Record<string, number> => {
  const out: Record<string, number> = {}
  for (const [id, n] of Object.entries(models)) out[pretty(id)] = (out[pretty(id)] ?? 0) + n
  return out
}
const sum = (o: Record<string, number> = {}) => Object.values(o).reduce((a, b) => a + b, 0)

// This week against last week up to the same point: "+18%", "-12%", "same",
// or "new" when last week had none. Undefined when there's nothing to compare.
type Change = { text: string; dir: 'up' | 'down' | 'same' | 'new' }
const changeOf = (now: number, before: number | undefined): Change | undefined => {
  if (before === undefined) return undefined
  if (before <= 0) return now > 0 ? { text: 'new', dir: 'new' } : undefined
  const pct = ((now - before) / before) * 100
  if (Math.abs(pct) < 1) return { text: 'same', dir: 'same' }
  if (pct >= 1000) return { text: `${Math.round(now / before)}×`, dir: 'up' }
  return pct > 0 ? { text: `+${Math.round(pct)}%`, dir: 'up' } : { text: `-${Math.round(-pct)}%`, dir: 'down' }
}

// The week so far against last week at the same point: overall, and per model
// row (in rows order). Nothing when last week had no usage to compare with.
const versusOf = (snap: Snapshot) => {
  const before = sum(snap.lastSoFar)
  if (!snap.lastSoFar || before <= 0 || snap.rows.length === 0) return undefined
  const total = snap.rows.reduce((a, r) => a + r.tokens, 0)
  return {
    total,
    before,
    overall: changeOf(total, before),
    rows: snap.rows.map(r => changeOf(r.tokens, snap.lastSoFar?.[r.name] ?? 0)),
  }
}
const VERSUS = 'Compared with last week'
// The models table's column widths, in cells.
const TOKENS_W = 6
const VERSUS_W = 10
const SHARE_W = 5
// Up on last week reads amber, down green; same and new stay quiet.
const CHANGE_HEX: Record<Change['dir'], string | undefined> = {
  up: TONE_HEX.warning, down: TONE_HEX.success, same: undefined, new: undefined,
}

// "/model-share" lines: a model's row, and the overall comparison.
const commandRow = (x: ModelRow, share: number | undefined, change: Change | undefined, isVs: boolean) => {
  const pct = String(share) + '%'
  const vsCell = isVs ? '  ' + (change?.text ?? '').padStart(5) : ''
  const splitCell = x.split ? '   ' + splitLine(x.split) : ''
  return x.name.padEnd(14) + ' ' + pct.padStart(4) + vsCell + splitCell
}
const commandVersus = (vs: NonNullable<ReturnType<typeof versusOf>>, lastTotal: number | undefined) => {
  if (!vs.overall) return ''
  const full = lastTotal ? '; ' + fmtTokens(lastTotal) + ' in all of last week' : ''
  return `\n${VERSUS}: ${vs.overall.text} (${fmtTokens(vs.total)} tok now, ${fmtTokens(vs.before)} by this time last week${full})`
}

// Dollars, short: "$1.2k", "$142", "$18.40", "$0.03", "<$0.01".
const fmtUsd = (n: number) => {
  if (n >= 1000) return `$${(n / 1000).toFixed(1)}k`
  if (n >= 100) return `$${Math.round(n)}`
  if (n >= 0.01) return `$${n.toFixed(2)}`
  return n > 0 ? '<$0.01' : '$0'
}

const COST_TITLE = 'API cost estimate'
// In plain words: what the figures are, and that they aren't a bill.
const COST_NOTE = "Not a charge. It's roughly what this would cost if paid per use with an API key. Your plan is limited by the 5-hour and weekly bars instead."

// Models used this week that the scanner has no price for (newer than its
// table): their usage is missing from the estimate, so it says so.
const unpricedOf = (snap: Snapshot) => snap.rows.filter(r => r.tokens > 0 && !r.cost).map(r => r.name)
const NO_PRICE = 'no price yet'
const unpricedNote = (names: string[]) => `Leaves out ${names.join(', ')}: ${NO_PRICE} in this version of the mod.`
// A period's dollars, or "no price yet" when it had usage but none of it is
// priced: "$0" would read as no usage.
const periodCost = (usd: number, tokens: number) => (usd <= 0 && tokens > 0 ? NO_PRICE : fmtUsd(usd))
const todayCost = (snap: Snapshot) =>
  periodCost(snap.cost?.today ?? 0, snap.days?.[dayKey(snap.updatedAt)] ?? 0)
const weekCost = (snap: Snapshot) =>
  periodCost(snap.cost?.week ?? 0, snap.rows.reduce((a, r) => a + r.tokens, 0))

// "/model-share" lines for the cost estimate.
const commandCost = (snap: Snapshot) => {
  const c = snap.cost
  if (!c) return ''
  const reply = c.lastReply === undefined ? '' : ' (+' + fmtUsd(c.lastReply) + ' last reply)'
  const session = c.session === undefined ? '' : 'This session ' + fmtUsd(c.session) + reply + ' · '
  const models = snap.rows.filter(r => r.cost).map(r => `${r.name} ${fmtUsd(r.cost ?? 0)}`).join(' · ')
  const unpriced = unpricedOf(snap)
  return `\n${COST_TITLE}: ${session}Today ${todayCost(snap)} · This week ${weekCost(snap)}` +
    (models ? `\n  ${models}` : '') + (unpriced.length ? `\n  ${unpricedNote(unpriced)}` : '') + `\n  ${COST_NOTE}`
}

const splitLine = (t: TokenSplit) =>
  `in ${fmtTokens(t.input)} · out ${fmtTokens(t.output)} · cached ${fmtTokens(t.cached)}`

// Whole numbers in proportion to `values` that add up to exactly `total`
// (largest remainder), so displayed figures and bar widths always agree.
const apportion = (values: number[], total: number): number[] => {
  const sum = values.reduce((a, b) => a + b, 0)
  if (sum <= 0) return values.map(() => 0)
  const exact = values.map(v => (v / sum) * total)
  const out = exact.map(Math.floor)
  let rest = total - out.reduce((a, b) => a + b, 0)
  const order = exact.map((v, i) => [v - Math.floor(v), i] as const).sort((a, b) => b[0] - a[0])
  for (const [, i] of order) {
    if (rest <= 0) break
    out[i] = (out[i] ?? 0) + 1
    rest -= 1
  }
  return out
}

const fmtPct = (pct: number) => (pct > 0 && pct < 1 ? '<1%' : `${Math.round(pct)}%`)
const fmtTokens = (n: number) =>
  n >= 1e6 ? `${(n / 1e6).toFixed(1)}M` : n >= 1e3 ? `${Math.round(n / 1e3)}k` : `${Math.round(n)}`
const when = (ms: number) =>
  new Date(ms).toLocaleString('en-US', {
    weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit',
  })
const left = (ms: number) => {
  const hours = Math.max(0, Math.round(ms / 3_600_000))
  return hours >= 24 ? `${Math.floor(hours / 24)}d ${hours % 24}h` : `${hours}h`
}

// Each model's share of what was used this week, whatever the limit stands
// at: the week's usage is the whole (100%). Whole percents adding up to 100.
const sharesOf = (snap: Snapshot): number[] => apportion(snap.rows.map(r => r.pct), 100)

const statusLine = (snap: Snapshot) => {
  const shares = sharesOf(snap)
  const used = snap.weekPct !== undefined ? ` (${fmtPct(snap.weekPct)} used)` : ''
  return `This week${used}: ${snap.rows.map((x, i) => `${x.name} ${shares[i]}%`).join(' · ')}`
}

// How the week's usage compares with the time gone: on pace when the limit
// used is no further along than the week, and when 100% comes at this rate.
// "4h 52m", "35m", "2d 3h": time left, compact.
const leftHm = (ms: number) => {
  const mins = Math.max(0, Math.round(ms / 60_000))
  if (mins >= 24 * 60) return `${Math.floor(mins / 1440)}d ${Math.floor((mins % 1440) / 60)}h`
  return mins >= 60 ? `${Math.floor(mins / 60)}h ${mins % 60}m` : `${mins}m`
}

type Pace = { weekGone: number; tone: 'success' | 'warning' | 'error'; text: string }
const paceOf = (used: number, start: number, reset: number, now: number): Pace | undefined => {
  const weekGone = Math.min(100, Math.max(0, ((now - start) / (reset - start)) * 100))
  if (weekGone < 2) return undefined
  const ratio = used / weekGone
  const hitsFullAt = start + ((now - start) * 100) / Math.max(used, 0.1)
  const day = new Date(hitsFullAt).toLocaleString('en-US', { weekday: 'short', hour: 'numeric' })
  const resets = `resets in ${leftHm(reset - now)}`
  if (used >= 100) return { weekGone, tone: 'error', text: `Limit reached – ${resets}` }
  if (ratio <= 1) return { weekGone, tone: 'success', text: `On pace – ${resets}` }
  if (hitsFullAt >= reset) return { weekGone, tone: 'warning', text: `Slightly ahead, should last – ${resets}` }
  return { weekGone, tone: ratio > 1.5 ? 'error' : 'warning', text: `Hits 100% ~${day} – ${resets}` }
}

// The weekly limit per day: the average used per day so far, and what's left
// to spend per day until the reset. `at` is when the figure was read.
const burnOf = (used: number, start: number, reset: number, at: number, now: number) => {
  if (used >= 100 || (at - start) / (reset - start) < 0.02) return undefined
  const perDay = (used * DAY_MS) / (at - start)
  const leftMs = reset - now
  if (leftMs <= 0) return undefined
  const rest = Math.max(0, 100 - used)
  const budget =
    leftMs >= DAY_MS
      ? `budget to last: ~${fmtPct((rest * DAY_MS) / leftMs)}/day`
      : `~${fmtPct(rest)} left for the last ${leftHm(leftMs)}`
  return `Burning ~${fmtPct(perDay)}/day · ${budget}`
}

// Each calendar day of the window so far, oldest first, with its weekday and
// its share: of the weekly limit (whole percents adding up to the limit used)
// when that's known, else its tokens.
type DayCell = { key: string; label: string; value: string; isToday: boolean }
const dayKey = (ms: number) => {
  const d = new Date(ms)
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}
const daysOf = (snap: Snapshot): DayCell[] => {
  if (!snap.days || !snap.start) return []
  const keys: string[] = []
  const labels: string[] = []
  const today = dayKey(snap.updatedAt)
  for (let t = snap.start; keys.length < 8; t += DAY_MS) {
    const k = dayKey(Math.min(t, snap.updatedAt))
    if (keys[keys.length - 1] !== k) {
      keys.push(k)
      labels.push(new Date(Math.min(t, snap.updatedAt)).toLocaleDateString('en-US', { weekday: 'short' }))
    }
    if (k === today) break
  }
  const tokens = keys.map(k => snap.days?.[k] ?? 0)
  const pcts = snap.weekPct !== undefined ? apportion(tokens, Math.round(snap.weekPct)) : undefined
  return keys.map((k, i) => ({
    key: k,
    label: labels[i] ?? '',
    value: pcts ? `${pcts[i]}%` : fmtTokens(tokens[i] ?? 0),
    isToday: k === today,
  }))
}

// The 5-hour window's pace: where it lands by the reset at this rate, and how
// much of the window has gone (for the bar's even-pace tick).
const fiveHourPace = (f: FiveHour, now: number) => {
  const reset = f.resetsAt ? Date.parse(f.resetsAt) : NaN
  if (Number.isNaN(reset)) return { tone: 'success' as const, text: '', gone: undefined }
  const resets = `resets in ${leftHm(reset - now)}`
  const elapsed = now - (reset - FIVE_HOURS_MS)
  const gone = Math.min(1, Math.max(0, elapsed / FIVE_HOURS_MS))
  if (f.pct >= 100) return { tone: 'error' as const, text: `Limit reached – ${resets}`, gone }
  if (gone < 0.03 || f.pct <= 0) return { tone: 'success' as const, text: resets, gone }
  const projected = f.pct / gone
  if (projected <= 100) {
    return {
      tone: projected <= 80 ? ('success' as const) : ('warning' as const),
      text: `On pace for ~${Math.round(projected)}% by reset – ${resets}`,
      gone,
    }
  }
  const hitsIn = (elapsed * 100) / f.pct - elapsed
  return { tone: 'error' as const, text: `Hits 100% in ~${leftHm(hitsIn)} – ${resets}`, gone }
}

// The context window, from the status line's figures and the local
// /context estimate (no API call): messages, tools, and everything else used.
const contextOf = (usage: Awaited<ReturnType<EngineInterface['session']['usage']>>): ContextUse | undefined => {
  const c = usage.context
  if (!c.window) return undefined
  const parts = { messages: 0, tools: 0, other: 0 }
  for (const cat of c.breakdown?.categories ?? []) {
    if (cat.kind !== 'used' || cat.isDeferred) continue
    if (cat.name === 'Messages') parts.messages += cat.tokens
    else if (/tool/i.test(cat.name)) parts.tools += cat.tokens
    else parts.other += cat.tokens
  }
  const used = c.tokens ?? c.breakdown?.totalTokens ?? parts.messages + parts.tools + parts.other
  return { pct: c.percent ?? (used / c.window) * 100, used, window: c.window, ...parts }
}

// Compacts the conversation, as /compact does; refused while Claude replies.
const compactNow = async ($: EngineInterface) => {
  try {
    const r = await $.session.compact()
    $.ui.toast(r.skip ? `Compact skipped: ${r.skip}` : 'Conversation compacted.')
  } catch {
    $.ui.toast("Can't compact while Claude is replying. Try again when it's done.")
  }
  await refresh($)
}

// Claude Code's own Auto-compact setting, as /config shows and changes it.
const toggleAutoCompact = async ($: EngineInterface) => {
  const row = (await $.config.list()).find(r => r.key === 'autoCompact')
  if (!row) return $.ui.toast('Auto-compact setting not found in this Claude Code version.')
  const { deny } = await $.config.set({ key: 'autoCompact', value: row.value !== true })
  if (deny) $.ui.toast(`Auto-compact not changed: ${deny}`)
  await refresh($)
}

// This session's cost when its last reply ended (as /cost totals it), and
// what that reply added: the "+$0.21" beside the session's figure.
let costAtLastReply: number | undefined
let lastReplyCost: number | undefined

// What Claude Code reports for this session: the limits, the context and
// the cost so far. After a reply of this session's own, notes what it cost.
type Measured = {
  start: number | 'auto'
  resetsAt?: string
  weekPct?: number
  fiveHour?: FiveHour
  context?: ContextUse
  sessionCost?: number
}
const measure = async ($: EngineInterface, isReplyEnd: boolean): Promise<Measured> => {
  const m: Measured = { start: 'auto' }
  try {
    const usage = await $.session.usage({ breakdown: 'summary' })
    m.context = contextOf(usage)
    if (usage.cost && Number.isFinite(usage.cost.usd)) m.sessionCost = noteReplyCost(usage.cost.usd, isReplyEnd)
    const five = usage.rateLimits.find(r => r.kind === 'five_hour')
    if (five && Number.isFinite(five.percentUsed)) m.fiveHour = { pct: five.percentUsed, resetsAt: five.resetsAt }
    const week = usage.rateLimits.find(r => r.kind === 'seven_day')
    m.weekPct = week?.percentUsed
    const end = week?.resetsAt ? Date.parse(week.resetsAt) : NaN
    if (!Number.isNaN(end)) {
      m.start = end - WEEK_MS
      m.resetsAt = week?.resetsAt
    }
  } catch {}
  return m
}

// Keeps the session's cost at the end of each of its replies, and what the
// last reply added. Returns the cost so far.
const noteReplyCost = (usd: number, isReplyEnd: boolean) => {
  if (isReplyEnd && costAtLastReply !== undefined) lastReplyCost = Math.max(0, usd - costAtLastReply)
  if (isReplyEnd || costAtLastReply === undefined) costAtLastReply = usd
  return usd
}

const readAutoCompact = async ($: EngineInterface) => {
  try {
    const row = (await $.config.list()).find(r => r.key === 'autoCompact')
    return typeof row?.value === 'boolean' ? row.value : undefined
  } catch {
    return undefined
  }
}

// Some clients (the VS Code extension) don't get the limit's percentage.
// Remember the last one any session saw for this window, and fall back to it.
const withSavedWeek = async ($: EngineInterface, m: Measured, now: number) => {
  if (m.weekPct !== undefined) {
    await $.store.set(LIMIT_KEY, { weekPct: m.weekPct, resetsAt: m.resetsAt, at: now } satisfies SavedLimit)
    return undefined
  }
  const saved = (await $.store.get(LIMIT_KEY)) as SavedLimit | undefined
  const savedEnd = saved?.resetsAt ? Date.parse(saved.resetsAt) : NaN
  const isSameWindow = m.resetsAt ? saved?.resetsAt === m.resetsAt : savedEnd > now
  if (!saved || !isSameWindow) return undefined
  m.weekPct = saved.weekPct
  if (!m.resetsAt && saved.resetsAt) {
    m.resetsAt = saved.resetsAt
    m.start = savedEnd - WEEK_MS
  }
  return saved.at
}

// The 5-hour figure, like the weekly one, doesn't reach every client:
// remember the last one any session saw, while its window is still open.
const withSavedFive = async ($: EngineInterface, m: Measured, now: number) => {
  if (m.fiveHour) {
    await $.store.set(FIVE_KEY, { pct: m.fiveHour.pct, resetsAt: m.fiveHour.resetsAt, at: now } satisfies SavedFive)
    return
  }
  const saved = (await $.store.get(FIVE_KEY)) as SavedFive | undefined
  const end = saved?.resetsAt ? Date.parse(saved.resetsAt) : NaN
  if (saved && Number.isFinite(saved.pct) && end > now) {
    m.fiveHour = { pct: saved.pct, resetsAt: saved.resetsAt, at: saved.at }
  }
}

// Runs the scanner for the window starting at `start`.
const runScan = async ($: EngineInterface, start: number | 'auto'): Promise<Scan> => {
  const r = await $.process.run(
    ['python3', '-I', `${$.plugin.root}/hooks/scan.py`, String(start)],
    { timeoutMs: 60_000 },
  )
  if (r.exitCode !== 0) throw new Error(r.stderr.trim().split('\n').pop() || `scan exited ${r.exitCode}`)
  return JSON.parse(r.stdout) as Scan
}

// Recount from the session files and publish the result. After a reply of
// this session's own, also note what that reply cost.
const refresh = async ($: EngineInterface, isReplyEnd = false): Promise<Snapshot> => {
  const m = await measure($, isReplyEnd)
  const autoCompact = await readAutoCompact($)
  const now = await $.clock.now()
  const weekPctAt = await withSavedWeek($, m, now)
  await withSavedFive($, m, now)
  const { start, resetsAt, weekPct, fiveHour, context } = m

  let snap: Snapshot
  try {
    const scan = await runScan($, start)
    snap = {
      rows: rowsOf(scan.models, scan.split, scan.cost), start: scan.start, resetsAt, weekPct, weekPctAt,
      fiveHour, context, autoCompact, days: scan.days,
      lastSoFar: scan.lastSoFar ? byName(scan.lastSoFar) : undefined,
      lastTotal: scan.last ? sum(scan.last) : undefined,
      cost: scan.cost
        ? {
            week: sum(scan.cost),
            today: scan.costDays?.[dayKey(now)] ?? 0,
            session: m.sessionCost,
            lastReply: lastReplyCost,
          }
        : undefined,
      files: scan.files, updatedAt: await $.clock.now(),
    }
  } catch (err) {
    snap = {
      rows: [], start: typeof start === 'number' ? start : 0, resetsAt, weekPct, weekPctAt, files: 0,
      fiveHour, context, autoCompact,
      updatedAt: await $.clock.now(), error: err instanceof Error ? err.message : String(err),
    }
  }

  await update($, snapshot, () => snap)
  $.ui.status(
    snap.error
      ? `Model share: scan failed (${snap.error})`
      : snap.rows.length
        ? statusLine(snap)
        : undefined,
  )
  return snap
}

// A thin rounded bar as SVG, for surfaces that draw Svg: segments laid side by
// side over a quiet track, and an optional tick (0..1) marking even pace.
// Drawn wide and squeezed to its slot (preserveAspectRatio none).
type Segment = { pct: number; color: string }
const barSvg = (segments: Segment[], tick?: number) => {
  const W = 1000
  let x = 0
  const rects = segments
    .map(seg => {
      const w = (Math.min(100, Math.max(0, seg.pct)) / 100) * W
      const r = `<rect x="${x.toFixed(1)}" y="0" width="${Math.min(w, W - x).toFixed(1)}" height="${BAR_PX}" fill="${seg.color}"/>`
      x += w
      return r
    })
    .join('')
  const tickRect =
    tick === undefined ? '' : `<rect x="${Math.min(W - 6, Math.max(0, tick * W - 3)).toFixed(1)}" y="0" width="6" height="${BAR_PX}" fill="${TICK_COLOR}"/>`
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" width="4000" height="${BAR_PX}" viewBox="0 0 ${W} ${BAR_PX}" preserveAspectRatio="none">` +
    `<clipPath id="r"><rect width="${W}" height="${BAR_PX}" rx="${BAR_PX / 2}" ry="${BAR_PX / 2}"/></clipPath>` +
    `<g clip-path="url(#r)"><rect width="${W}" height="${BAR_PX}" fill="${TRACK}"/>${rects}${tickRect}</g></svg>`
  )
}

// The running auto-refresh timer; a reload of the mod drops it and
// session.start sets a new one.
let timer: Timer | undefined

const schedule = ($: EngineInterface, ms: number) => {
  timer?.cancel()
  timer = ms > 0 ? $.clock.every(ms, () => void refresh($)) : undefined
}

// Ended agents stay in Claude Code's list for a while, and an idle teammate is
// only waiting for a message: neither is running.
const NOT_RUNNING = new Set(['idle', 'completed', 'failed', 'killed'])
const DOING_MAX = 120

// What an agent is doing, on one line: its latest progress note where Claude
// Code keeps one, else the task it was given.
const doingOf = (label: string) => {
  const line = label.replace(/\s+/g, ' ').trim()
  return line.length > DOING_MAX ? `${line.slice(0, DOING_MAX - 1).trimEnd()}…` : line
}

// "Explore the backend" already says it's an Explore agent.
const isTypeInDoing = (a: RunningAgent) => a.doing.toLowerCase().startsWith(a.type.toLowerCase())

// "4m". Older Claude Code versions give no start time: nothing then.
const runningFor = (now: number, startTime: number | undefined) => {
  if (startTime === undefined) return undefined
  return now - startTime < 60_000 ? '<1m' : leftHm(now - startTime)
}

const countAgents = async ($: EngineInterface): Promise<number> => {
  let running: RunningAgent[] = []
  try {
    const now = await $.clock.now()
    running = (await $.agent.list())
      .filter(a => !NOT_RUNNING.has(a.status))
      .sort((a, b) => (a.startTime ?? 0) - (b.startTime ?? 0))
      .map(a => ({
        id: a.id,
        type: a.type,
        doing: doingOf(a.label || a.description || ''),
        time: runningFor(now, a.startTime),
      }))
  } catch {
    // No agent list in this Claude Code version: the box stays hidden.
  }
  // Redraw only when something shown has changed.
  const shown = await read($, agentsRunning)
  if (JSON.stringify(running) !== JSON.stringify(shown)) await update($, agentsRunning, () => running)
  return running.length
}

// Counts now, then every few seconds until no agent is left, so one that is
// stopped or crashes drops out too. Reads a list in memory: no tokens.
const AGENTS_EVERY_MS = 3000
let agentsTimer: Timer | undefined

const watchAgents = async ($: EngineInterface) => {
  agentsTimer?.cancel()
  const mine = $.clock.every(AGENTS_EVERY_MS, async () => {
    if ((await countAgents($)) === 0) mine.cancel()
  })
  agentsTimer = mine
  await countAgents($)
}

const toggleSplit = async ($: EngineInterface) => {
  const next = !(await read($, showSplit))
  await $.store.set(SPLIT_KEY, next)
  await update($, showSplit, () => next)
}

const setRefreshEvery = async ($: EngineInterface, ms: number) => {
  await $.store.set(REFRESH_KEY, ms)
  await update($, refreshEvery, () => ms)
  schedule($, ms)
}

export const register: Register = on => {

  on('session.start', async ($, e, next) => {
    await $.command.register({
      name: 'model-share',
      description: "Open the pane showing which models this week's Claude Code usage went to",
    })
    void $.ui.open({ id: PANE, title: TITLE })
    void refresh($)
    void watchAgents($)
    // Picks up usage from your other sessions while this one sits idle.
    const isSplitSaved = (await $.store.get(SPLIT_KEY)) === true
    await update($, showSplit, () => isSplitSaved)
    const saved = Number(await $.store.get(REFRESH_KEY))
    const ms = Number.isFinite(saved) && saved >= 0 ? saved : DEFAULT_REFRESH_MS
    await update($, refreshEvery, () => ms)
    schedule($, ms)
    return next(e)
  })

  // The weekly limit's figures can arrive after the session starts (another
  // client's first reply): recount when they move.
  on('session.measure', async ($, e, next) => {
    const result = await next(e)
    if (e.changed.includes('rateLimits')) void refresh($)
    return result
  })

  // An agent starts (or resumes): count the ones running until they're done.
  on('turn.start', async ($, e, next) => {
    const result = await next(e)
    if (e.agentId) void watchAgents($)
    return result
  })

  // Recount after each reply, without holding up the turn.
  on('turn.complete', async ($, e, next) => {
    const result = await next(e)
    void refresh($, !e.agentId)
    return result
  })

  on('command.run', { command: 'model-share' }, async ($, e) => {
    // `/model-share every 5m` (or 90s, 2 or off) sets the auto-refresh interval.
    const every = e.args.trim().match(/^every\s+(off|0|(\d+)\s*(s|m|min)?)$/i)
    if (every) {
      const n = Number(every[2] ?? 0)
      const ms = every[1]?.toLowerCase() === 'off' || n === 0 ? 0 : every[3]?.toLowerCase() === 's' ? n * 1000 : n * 60_000
      if (ms > 0 && ms < 30_000) return { text: 'Model share: pick 30s or more.' }
      await setRefreshEvery($, ms)
      return { text: ms ? `Model share auto refresh: every ${intervalLabel(ms)}.` : 'Model share auto refresh: off.' }
    }
    if (e.args.trim()) return { text: 'Usage: /model-share, or /model-share every <1m | 3m | 5m | 90s | off>' }
    const { isPlaced } = await $.ui.open({ id: PANE, title: TITLE })
    const snap = await refresh($)
    if (snap.error) return { text: `Model share: scan failed (${snap.error})` }
    const shares = sharesOf(snap)
    const reset = snap.resetsAt ? Date.parse(snap.resetsAt) : snap.start + WEEK_MS
    const burn =
      snap.weekPct !== undefined
        ? burnOf(snap.weekPct, snap.start, reset, snap.weekPctAt ?? snap.updatedAt, snap.updatedAt)
        : undefined
    const perDay = daysOf(snap).map(d => `${d.label} ${d.value}`).join(' · ')
    const vs = versusOf(snap)
    const rows = snap.rows.map((x, i) => commandRow(x, shares[i], vs?.rows[i], vs !== undefined)).join('\n')
    const versus = vs ? commandVersus(vs, snap.lastTotal) : ''
    const used = snap.weekPct === undefined ? '' : ' (' + fmtPct(snap.weekPct) + ' of the weekly limit used)'
    const head = (isPlaced ? 'Model share pane opened.' : 'Model share this week:') + used
    const lines = [
      head + '\n' + (rows || 'No usage yet this week.') + versus,
      burn ? '\n' + burn : '',
      perDay ? '\nPer day: ' + perDay : '',
      commandCost(snap),
    ]
    return { text: lines.join('') }
  })

  on('ui.render', { component: 'Pane', requestId: PANE }, async ($, e) => {
    const table = $.ui.resolve(e)
    const { Box, Text, Button, Select } = table
    // Thin SVG bars where the surface draws Svg. VS Code draws an Svg as wide
    // as the pane, so there the bar takes a line of its own under the label
    // and figure; the desktop app keeps label, bar and figure on one row.
    const Svg = 'Svg' in table && (e.surface === 'desktop' || e.surface === 'vscode') ? table.Svg : undefined
    const barBelow = e.surface === 'vscode'
    // VS Code draws each spacing step much taller than the desktop app, and
    // rounds a fractional gap or height to nothing: no gaps there, and a
    // fraction of a row of padding above Weekly and Context instead (padding it
    // draws at fractions), as the desktop's gaps set the meters apart.
    const space = e.surface === 'vscode' ? 0 : 1
    const meterTop = e.surface === 'vscode' ? 0.8 : 0
    // A little room above and below the limits box: VS Code counts spacing in
    // whole rows, so a fraction of one; the desktop app's own scale elsewhere.
    const padY = e.surface === 'vscode' ? 0.3 : 1
    const snap = await read($, snapshot)
    const everyMs = await read($, refreshEvery)
    const isSplit = await read($, showSplit)
    const agents = await read($, agentsRunning)
    const isAgentsOpen = await read($, showAgents)
    const isCostOpen = await read($, showCost)

    if (!snap) return <Text dimColor>Counting this week's usage…</Text>

    const shares = sharesOf(snap)
    const reset = snap.resetsAt ? Date.parse(snap.resetsAt) : snap.start + WEEK_MS
    const pace =
      snap.weekPct !== undefined ? paceOf(snap.weekPct, snap.start, reset, snap.updatedAt) : undefined
    const five = snap.fiveHour ? fiveHourPace(snap.fiveHour, snap.updatedAt) : undefined
    const burn =
      snap.weekPct !== undefined
        ? burnOf(snap.weekPct, snap.start, reset, snap.weekPctAt ?? snap.updatedAt, snap.updatedAt)
        : undefined
    const days = daysOf(snap)
    const vs = versusOf(snap)
    const ctx = snap.context
    const cost = snap.cost
    const unpriced = unpricedOf(snap)
    // One line of the cost box: what, then the dollars.
    const costRow = (key: string, label: string, figure: string | undefined) =>
      figure === undefined ? null : (
        <Box key={key} flexDirection="row" justifyContent="space-between">
          <Text dimColor>{label}</Text>
          <Text bold>{figure}</Text>
        </Box>
      )
    const clock = (ms: number) =>
      new Date(ms).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' })

    // A bar: thin rounded SVG where the surface draws it, else coloured cells.
    const bar = (key: string, alt: string, segments: Segment[], tick?: number) =>
      Svg ? (
        <Box key={key} flexGrow={1} flexShrink={1} height={1} alignItems="center">
          <Svg alt={alt} source={barSvg(segments, tick)} height={BAR_PX} />
        </Box>
      ) : (
        <Box key={key} flexDirection="row" flexGrow={1} height={1} backgroundColor={TRACK}>
          {segments.map((seg, i) => (
            <Box key={`${key}-${i}`} width={`${Math.round(Math.min(100, Math.max(0, seg.pct)))}%`} height={1} backgroundColor={seg.color}>
              <Text> </Text>
            </Box>
          ))}
        </Box>
      )

    // One meter: label, bar, figure on a row; a dim status line under it.
    const meter = (
      label: string,
      pct: number,
      segments: Segment[],
      tone: string,
      note: string,
      tick?: number,
      extra?: ReturnType<typeof Text>,
    ) => (
      <Box key={`meter-${label}`} flexDirection="column" paddingTop={label === '5 Hour' ? 0 : meterTop}>
        <Box flexDirection="row" alignItems="center" gap={1}>
          <Box width={7} flexShrink={0}>
            <Text>{label}</Text>
          </Box>
          {barBelow ? <Box flexGrow={1} /> : bar(`bar-${label}`, `${label} ${fmtPct(pct)} used`, segments, tick)}
          <Box width={4} flexShrink={0} justifyContent="flex-end">
            <Text bold color={tone}>{fmtPct(pct)}</Text>
          </Box>
        </Box>
        {barBelow && Svg ? (
          // A little room above and below the bar, so it doesn't touch the text.
          <Box key={`bar-${label}`} paddingY={0.25}>
            <Svg alt={`${label} ${fmtPct(pct)} used`} source={barSvg(segments, tick)} height={BAR_PX} />
          </Box>
        ) : null}
        {note ? <Text dimColor wrap="truncate-end">{note}</Text> : null}
        {extra ?? null}
      </Box>
    )

    // A right-aligned cell of the models table, so figures line up under
    // their column names.
    const cell = (key: string, width: number, child: ReturnType<typeof Text>) => (
      <Box key={key} width={width} flexShrink={0} justifyContent="flex-end">
        {child}
      </Box>
    )

    // The whole week so far against last week at the same point: under the
    // Weekly bar when there is one, else atop the models box.
    const versusLine = vs?.overall ? (
      <Box key="versus" flexDirection="row" justifyContent="space-between">
        <Text dimColor>{VERSUS}</Text>
        <Text bold color={CHANGE_HEX[vs.overall.dir]} dimColor={vs.overall.dir === 'same' || vs.overall.dir === 'new'}>
          {vs.overall.text}
        </Text>
      </Box>
    ) : null
    const isVersusInWeek = snap.weekPct !== undefined

    // Under the Weekly bar: the burn line, then each day of the window so far
    // (weekday over its share), today in bold. Text only, no bars.
    const weekExtra = (
      <Box key="week-extra" flexDirection="column">
        {burn ? <Text dimColor wrap="truncate-end">{burn}</Text> : null}
        {versusLine}
        {days.length ? (
          <Box flexDirection="row">
            {days.map(d => (
              <Box key={`day-${d.key}`} flexDirection="column" flexGrow={1} width={0} alignItems="center">
                <Text dimColor>{d.label}</Text>
                <Text bold={d.isToday} dimColor={!d.isToday}>{d.value}</Text>
              </Box>
            ))}
          </Box>
        ) : null}
      </Box>
    )

    return (
      <Box flexDirection="column" paddingX={1} gap={1}>
        <Box flexDirection="row" justifyContent="space-between">
          <Text bold>MODEL SHARE</Text>
          <Text dimColor>updated {clock(snap.updatedAt)}</Text>
        </Box>

        {agents.length > 0 ? (
          // Only while agents run: how many, and with Show, what each one is
          // doing with its time lined up on the right.
          <Box key="agents" flexDirection="column" borderStyle="round" borderColor="subtle" paddingX={1}>
            <Box flexDirection="row" justifyContent="space-between" alignItems="center">
              <Box flexDirection="row" gap={1}>
                <Text color={TONE_HEX.success}>●</Text>
                <Text bold>Agents running</Text>
                <Text bold color={TONE_HEX.success}>{String(agents.length)}</Text>
              </Box>
              <Button
                key="agents-toggle"
                label={isAgentsOpen ? 'Hide' : 'Show'}
                onPress={() => void update($, showAgents, open => !open)}
              />
            </Box>
            {isAgentsOpen
              ? agents.map(a => (
                  <Box key={`agent-${a.id}`} flexDirection="row" justifyContent="space-between" gap={1}>
                    <Box flexGrow={1} flexShrink={1}>
                      <Text wrap="wrap">
                        {a.doing}
                        {isTypeInDoing(a) ? null : <Text dimColor> · {a.type}</Text>}
                      </Text>
                    </Box>
                    {a.time ? (
                      <Box flexShrink={0}>
                        <Text dimColor>{a.time}</Text>
                      </Box>
                    ) : null}
                  </Box>
                ))
              : null}
          </Box>
        ) : null}

        <Box flexDirection="column" borderStyle="round" borderColor="subtle" paddingX={1} paddingY={padY} gap={space}>
          <Box flexDirection="column" gap={space}>
            {snap.fiveHour && five
              ? meter(
                  '5 Hour',
                  snap.fiveHour.pct,
                  [{ pct: snap.fiveHour.pct, color: TONE_HEX[five.tone] }],
                  TONE_HEX[five.tone],
                  five.text,
                  five.gone,
                )
              : null}
            {snap.weekPct !== undefined
              ? meter(
                  'Weekly',
                  snap.weekPct,
                  [{ pct: snap.weekPct, color: TONE_HEX[pace?.tone ?? 'success'] }],
                  TONE_HEX[pace?.tone ?? 'success'],
                  pace?.text ?? `resets in ${leftHm(reset - snap.updatedAt)}`,
                  pace ? pace.weekGone / 100 : undefined,
                  weekExtra,
                )
              : null}
            {snap.weekPctAt !== undefined || snap.fiveHour?.at !== undefined ? (
              <Text dimColor>Limits as of {clock(snap.weekPctAt ?? snap.fiveHour?.at ?? snap.updatedAt)}</Text>
            ) : null}
          </Box>

          {ctx ? (
            <Box flexDirection="column">
              {meter(
                'Context',
                ctx.pct,
                [
                  { pct: (ctx.messages / ctx.window) * 100, color: CONTEXT_COLOR },
                  { pct: (ctx.tools / ctx.window) * 100, color: TOOLS_COLOR },
                  { pct: (ctx.other / ctx.window) * 100, color: OTHER_COLOR },
                ],
                ctx.pct >= 80 ? TONE_HEX.error : ctx.pct >= 60 ? TONE_HEX.warning : TONE_HEX.success,
                '',
              )}
              <Text dimColor wrap="truncate-end">
                <Text color={CONTEXT_COLOR}>Messages</Text> {fmtTokens(ctx.messages)} · <Text color={TOOLS_COLOR}>Tools</Text>{' '}
                {fmtTokens(ctx.tools)} · Other {fmtTokens(ctx.other)}
              </Text>
              <Box flexDirection="row" gap={1} marginTop={space} paddingTop={e.surface === 'vscode' ? 0.5 : 0}>
                <Button key="compact" label="Compact" onPress={() => void compactNow($)} />
                {snap.autoCompact !== undefined ? (
                  <Button
                    key="auto-compact"
                    label={`Auto compact: ${snap.autoCompact ? 'On' : 'Off'}`}
                    onPress={() => void toggleAutoCompact($)}
                  />
                ) : null}
              </Box>
            </Box>
          ) : null}
        </Box>

        <Box flexDirection="column" borderStyle="round" borderColor="subtle" paddingX={1}>
          {snap.error ? (
            <Text color="error">Scan failed: {snap.error}</Text>
          ) : snap.rows.length === 0 ? (
            <Text dimColor>No Claude Code usage yet this week.</Text>
          ) : (
            <Box key="models" flexDirection="column">
            {isVersusInWeek ? null : versusLine}
            {/* Column names, so each figure says what it is. */}
            <Box key="columns" flexDirection="row" justifyContent="space-between">
              <Text dimColor>Model</Text>
              <Box flexDirection="row" gap={1}>
                {cell('col-tokens', TOKENS_W, <Text dimColor>Tokens</Text>)}
                {vs ? cell('col-versus', VERSUS_W, <Text dimColor>vs last wk</Text>) : null}
                {cell('col-share', SHARE_W, <Text dimColor>Share</Text>)}
              </Box>
            </Box>
            {snap.rows.map((r, i) => (
              <Box key={`row-${r.name}`} flexDirection="column">
                <Box flexDirection="row" justifyContent="space-between">
                  <Box flexDirection="row" gap={1}>
                    <Text color={colorOf(r.name)}>■</Text>
                    <Text color={colorOf(r.name)} bold>{r.name}</Text>
                  </Box>
                  <Box flexDirection="row" gap={1}>
                    {cell(`tokens-${r.name}`, TOKENS_W, <Text dimColor>{fmtTokens(r.tokens)}</Text>)}
                    {vs ? cell(`versus-${r.name}`, VERSUS_W, <Text dimColor>{vs.rows[i]?.text ?? ''}</Text>) : null}
                    {cell(`share-${r.name}`, SHARE_W, <Text bold>{shares[i]}%</Text>)}
                  </Box>
                </Box>
                {isSplit && r.split ? (
                  <Box paddingLeft={2}>
                    <Text dimColor>{splitLine(r.split)}</Text>
                  </Box>
                ) : null}
              </Box>
            ))}
            </Box>
          )}
        </Box>

        {cost ? (
          // What the usage would cost at per-token API prices, said plainly:
          // an estimate to compare with, not what the plan charges. One row until
          // Show is pressed.
          <Box key="cost" flexDirection="column" borderStyle="round" borderColor="subtle" paddingX={1}>
            <Box flexDirection="row" justifyContent="space-between" alignItems="center">
              <Text bold>{COST_TITLE}</Text>
              <Button
                key="cost-toggle"
                label={isCostOpen ? 'Hide' : 'Show'}
                onPress={() => void update($, showCost, open => !open)}
              />
            </Box>
            {isCostOpen ? (
              <Box key="cost-details" flexDirection="column">
                {costRow('cost-session', 'This session', cost.session === undefined ? undefined : fmtUsd(cost.session))}
                {cost.lastReply !== undefined ? (
                  <Box key="cost-reply" flexDirection="row" justifyContent="space-between">
                    <Text dimColor>Last reply</Text>
                    <Text dimColor>+{fmtUsd(cost.lastReply)}</Text>
                  </Box>
                ) : null}
                {costRow('cost-today', 'Today', todayCost(snap))}
                {costRow('cost-week', 'This week', weekCost(snap))}
                {snap.rows.some(r => r.cost) ? (
                  <Text key="cost-models" wrap="wrap">
                    {snap.rows
                      .filter(r => r.cost)
                      .map((r, i) => (
                        <Text key={`cost-${r.name}`}>
                          {i ? <Text dimColor> · </Text> : null}
                          <Text color={colorOf(r.name)}>{r.name}</Text> <Text dimColor>{fmtUsd(r.cost ?? 0)}</Text>
                        </Text>
                      ))}
                  </Text>
                ) : null}
                {unpriced.length ? <Text key="cost-unpriced" dimColor wrap="wrap">{unpricedNote(unpriced)}</Text> : null}
                <Text dimColor wrap="wrap">{COST_NOTE}</Text>
              </Box>
            ) : null}
          </Box>
        ) : null}

        <Box flexDirection="column">
          <Text dimColor>Claude Code only · {snap.files} files this week</Text>
          <Box flexDirection="row" justifyContent="space-between" alignItems="center" marginTop={1}>
            {e.surface === 'vscode' ? (
              // VS Code draws a Select as a full-width dropdown with its label on
              // a line above: a button that steps through the choices instead.
              <Button
                key="auto-refresh"
                label={`Auto refresh: ${INTERVALS.find(o => o.value === String(everyMs))?.label ?? intervalLabel(everyMs)}`}
                onPress={() => void setRefreshEvery($, nextInterval(everyMs))}
              />
            ) : (
              <Select
                key="auto-refresh"
                label="Auto refresh"
                options={INTERVALS}
                value={INTERVALS.some(o => o.value === String(everyMs)) ? String(everyMs) : undefined}
                onSelect={value => void setRefreshEvery($, Number(value))}
              />
            )}
            <Box flexDirection="row" gap={1}>
              <Button
                key="split"
                label={isSplit ? 'Hide split' : 'In / out'}
                onPress={() => void toggleSplit($)}
              />
              <Button key="refresh" label="Refresh" onPress={() => void refresh($)} />
            </Box>
          </Box>
        </Box>
      </Box>
    )
  })
}
