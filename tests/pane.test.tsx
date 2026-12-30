import { expect, mock, test } from 'claude-code/testing'

const PANE = {
  plugin: 'model-share',
  component: 'Pane',
  requestId: 'model-share',
  props: {
    title: 'Model share',
    isFocused: false,
    bodyColumns: 40,
    placement: 'dock',
    scroll: { offset: 0, bodyRows: 40 },
    view: {},
  },
} as const

const SCAN = {"models": {"claude-opus-5-5": 5630816.899999999, "claude-fable-5-2": 8134257.100000002, "claude-sonnet-5-5": 7094939.8}, "files": 31, "start": 1794492000000}

test('the pane shows each model with its share, on every surface', async ($, on) => {
  on('command.register', () => ({ value: { command: 'model-share' } }))
  on('ui.open', () => ({ value: { isPlaced: true } }))
  on('session.usage', () => ({
    value: {
      startedAt: 0,
      context: {},
      rateLimits: [{ kind: 'seven_day', percentUsed: 59, resetsAt: '2026-11-19T14:00:00.000Z' }],
    },
  }))
  on('process.run', () => ({ value: { exitCode: 0, stdout: JSON.stringify(SCAN), stderr: '' } }))
  on('ui.status', () => ({ value: undefined }))
  on('store.set', () => ({ value: undefined }))
  on('store.get', () => ({ value: undefined }))
  on('clock.now', () => ({ value: Date.parse('2026-11-14T14:00:00.000Z') }))

  const ran = await $.command.run({ command: 'model-share', args: '' })
  expect(ran.text).toContain('Fable 5.2')

  for (const surface of ['terminal', 'desktop', 'vscode', 'mobile'] as const) {
    const ui = await $.ui.mount({ ...PANE, surface })
    expect((await ui.find({ type: 'Text', text: /^Fable 5\.2$/ }))?.text).toBe('Fable 5.2')
    expect((await ui.find({ type: 'Text', text: /resets in/ }))?.text).toMatch(/– resets in 5d 0h$/)
    expect(await ui.find({ type: 'Text', text: /^59%$/ })).toBeTruthy()
    // The limit meter: 59% used with 29% of the week gone is well ahead of
    // pace. No second bar for the week itself.
    expect(await ui.find({ type: 'Text', text: /^Weekly$/ })).toBeTruthy()
    expect(await ui.find({ type: 'Text', text: /^Week$/ })).toBeFalsy()
    expect(await ui.find({ type: 'Text', text: /^Hits 100% ~/ })).toBeTruthy()
    // Each model's share of what was used: the week's usage is the whole.
    const shares = (await ui.findAll({ type: 'Text', text: /^\d+%$/ }))
      .map(t => Number(t.text.slice(0, -1)))
      .slice(-3) // the last three; the limit's 59% comes first
    expect(shares).toEqual([39, 34, 27])
    expect(shares.reduce((a, b) => a + b, 0)).toBe(100)
    await ui.unmount()
  }
})

test('a client without the limit shows the one another session saw', async ($, on) => {
  on('command.register', () => ({ value: { command: 'model-share' } }))
  on('ui.open', () => ({ value: { isPlaced: true } }))
  on('ui.status', () => ({ value: undefined }))
  on('session.usage', () => ({
    value: {
      startedAt: 0,
      context: {},
      rateLimits: [{ kind: 'seven_day', percentUsed: undefined, resetsAt: '2026-11-19T14:00:00.000Z' }],
    },
  }))
  on('store.get', (_, e) => ({
    value:
      e.key === 'limit'
        ? { weekPct: 59, resetsAt: '2026-11-19T14:00:00.000Z', at: Date.parse('2026-11-14T13:55:00.000Z') }
        : e.key === 'fiveHour'
          ? { pct: 17, resetsAt: '2026-11-14T18:00:00.000Z', at: Date.parse('2026-11-14T13:55:00.000Z') }
          : undefined,
  }))
  on('process.run', () => ({ value: { exitCode: 0, stdout: JSON.stringify(SCAN), stderr: '' } }))
  on('clock.now', () => ({ value: Date.parse('2026-11-14T14:00:00.000Z') }))

  await $.command.run({ command: 'model-share', args: '' })
  const ui = await $.ui.mount({ ...PANE, surface: 'vscode' })
  expect(await ui.find({ type: 'Text', text: /^59%$/ })).toBeTruthy()
  expect(await ui.find({ type: 'Text', text: /Limits as of/ })).toBeTruthy()
  // VS Code: the 5-hour figure another session saw, and thin SVG bars (5 Hour, Weekly)
  expect(await ui.find({ type: 'Text', text: /^5 Hour$/ })).toBeTruthy()
  expect(await ui.find({ type: 'Text', text: /^17%$/ })).toBeTruthy()
  expect((await ui.findAll({ type: 'Svg' })).length).toBe(2)
  await ui.unmount()
})

test('the pane says it is counting before the first scan', async ($) => {
  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  expect((await ui.find({ type: 'Text' }))?.text).toMatch(/Counting/)
  await ui.unmount()
})

test('the auto-refresh interval can be changed and is saved', async ($, on) => {
  const saved: Record<string, unknown> = {}
  on('command.register', () => ({ value: { command: 'model-share' } }))
  on('ui.open', () => ({ value: { isPlaced: true } }))
  on('ui.status', () => ({ value: undefined }))
  on('store.get', () => ({ value: undefined }))
  on('store.set', (_, e) => {
    saved[e.key] = e.value
    return { value: undefined }
  })
  on('clock.every', () => ({ value: { cancel: () => {} } }))
  on('clock.now', () => ({ value: Date.parse('2026-11-14T14:00:00.000Z') }))
  on('session.usage', () => ({ value: { startedAt: 0, context: {}, rateLimits: [] } }))
  on('process.run', () => ({ value: { exitCode: 0, stdout: JSON.stringify(SCAN), stderr: '' } }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))

  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  const set = await $.command.run({ command: 'model-share', args: 'every 5m' })
  expect(set.text).toBe('Model share auto refresh: every 5m.')
  expect(saved.refreshMs).toBe(300_000)

  const off = await $.command.run({ command: 'model-share', args: 'every off' })
  expect(off.text).toBe('Model share auto refresh: off.')
  expect(saved.refreshMs).toBe(0)

  const tooFast = await $.command.run({ command: 'model-share', args: 'every 5s' })
  expect(tooFast.text).toBe('Model share: pick 30s or more.')
})

const SPLIT_SCAN = {"models": {"claude-opus-5-5": 10726238.099999994, "claude-fable-5-2": 8134257.100000002, "claude-sonnet-5-5": 7401049.300000002}, "split": {"claude-opus-5-5": {"input": 2222315, "output": 390896, "cached": 81130271}, "claude-fable-5-2": {"input": 1990422, "output": 324972, "cached": 58188631}, "claude-sonnet-5-5": {"input": 2373003, "output": 347723, "cached": 46803233}}, "files": 31, "start": 1794492000000}

test('In / out shows each model\'s input, output and cached tokens, and is saved', async ($, on) => {
  const saved: Record<string, unknown> = {}
  on('command.register', () => ({ value: { command: 'model-share' } }))
  on('ui.open', () => ({ value: { isPlaced: true } }))
  on('ui.status', () => ({ value: undefined }))
  on('store.get', () => ({ value: undefined }))
  on('store.set', (_, e) => {
    saved[e.key] = e.value
    return { value: undefined }
  })
  on('session.usage', () => ({ value: { startedAt: 0, context: {}, rateLimits: [] } }))
  on('process.run', () => ({ value: { exitCode: 0, stdout: JSON.stringify(SPLIT_SCAN), stderr: '' } }))
  on('clock.now', () => ({ value: Date.parse('2026-11-15T14:00:00.000Z') }))

  const ran = await $.command.run({ command: 'model-share', args: '' })
  expect(ran.text).toMatch(/Opus 5\.5 .*in [\d.]+[Mk] · out [\d.]+[Mk] · cached [\d.]+M/)

  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  expect(await ui.find({ type: 'Text', text: /^in .* · out / })).toBeFalsy()
  await ui.press({ key: 'split' })
  const lines = await ui.findAll({ type: 'Text', text: /^in .* · out .* · cached / })
  expect(lines.length).toBe(3)
  expect(saved.showSplit).toBe(true)
  await ui.unmount()
})

test('5-hour limit, context and the compact controls', async ($, on) => {
  const calls: string[] = []
  let autoCompact = true
  on('command.register', () => ({ value: { command: 'model-share' } }))
  on('ui.open', () => ({ value: { isPlaced: true } }))
  on('ui.status', () => ({ value: undefined }))
  on('ui.toast', (_, e) => {
    calls.push(`toast:${e.text}`)
    return { value: undefined }
  })
  on('store.get', () => ({ value: undefined }))
  on('store.set', () => ({ value: undefined }))
  on('session.usage', () => ({
    value: {
      startedAt: 0,
      rateLimits: [
        // 2% used, 30 minutes into the 5-hour window: on pace for about 20%
        { kind: 'five_hour', percentUsed: 2, resetsAt: '2026-11-15T18:30:00.000Z' },
        { kind: 'seven_day', percentUsed: 65, resetsAt: '2026-11-19T14:00:00.000Z' },
      ],
      context: {
        tokens: 395_000,
        window: 1_000_000,
        percent: 39.5,
        breakdown: {
          categories: [
            { name: 'Messages', tokens: 341_000, color: 'x', isDeferred: false, kind: 'used' },
            { name: 'System tools', tokens: 35_000, color: 'x', isDeferred: false, kind: 'used' },
            { name: 'System prompt', tokens: 19_000, color: 'x', isDeferred: false, kind: 'used' },
            { name: 'Free space', tokens: 572_000, color: 'x', isDeferred: false, kind: 'free' },
          ],
        },
      },
    },
  }))
  on('config.list', () => ({
    value: [{ key: 'autoCompact', label: 'Auto-compact', kind: 'boolean', value: autoCompact, isLocked: false }],
  }))
  on('config.set', (_, e) => {
    calls.push(`config:${e.key}=${e.value}`)
    autoCompact = e.value === true
    return { value: e.value }
  })
  on('session.compact', () => {
    calls.push('compact')
    return { skip: 'nothing to compact in a test' }
  })
  on('process.run', () => ({ value: { exitCode: 0, stdout: JSON.stringify(SPLIT_SCAN), stderr: '' } }))
  on('clock.now', () => ({ value: Date.parse('2026-11-15T14:00:00.000Z') }))

  await $.command.run({ command: 'model-share', args: '' })
  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })

  expect(await ui.find({ type: 'Text', text: /^5 Hour$/ })).toBeTruthy()
  expect(await ui.find({ type: 'Text', text: /On pace for ~20% by reset – resets in 4h 30m/ })).toBeTruthy()
  expect(await ui.find({ type: 'Text', text: /^Context$/ })).toBeTruthy()
  // the desktop draws thin SVG bars: 5 Hour, Weekly and Context
  expect((await ui.findAll({ type: 'Svg' })).length).toBe(3)
  expect(await ui.find({ type: 'Text', text: /Messages 341k · Tools 35k · Other 19k/ })).toBeTruthy()

  await ui.press({ key: 'compact' })
  expect(calls).toContain('compact')
  expect(calls).toContain('toast:Compact skipped: nothing to compact in a test')

  await ui.press({ key: 'auto-compact' })
  expect(calls).toContain('config:autoCompact=false')
  await ui.unmount()
})

// Local calendar day, as the scanner keys them.
const localDay = (iso: string) => {
  const d = new Date(iso)
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}

type On = Parameters<Parameters<typeof test>[1]>[1]

// The engine as the weekly tests need it: a weekly limit at pct() resetting on
// Nov 19, the clock at now(), the scan given, and store writes kept in saved.
const stubWeek = (
  on: On,
  { pct, now, scan = SCAN, saved = {}, cost }: {
    pct: () => number
    now: () => number
    /** This session's cost so far, as Claude Code reports it, USD. */
    cost?: () => number
    scan?: object
    saved?: Record<string, unknown>
  },
) => {
  on('command.register', () => ({ value: { command: 'model-share' } }))
  on('ui.open', () => ({ value: { isPlaced: true } }))
  on('ui.status', () => ({ value: undefined }))
  on('store.get', () => ({ value: undefined }))
  on('store.set', (_, e) => {
    saved[e.key] = e.value
    return { value: undefined }
  })
  on('clock.every', () => ({ value: { cancel: () => {} } }))
  on('session.usage', () => ({
    value: {
      startedAt: 0,
      context: {},
      rateLimits: [{ kind: 'seven_day', percentUsed: pct(), resetsAt: '2026-11-19T14:00:00.000Z' }],
      ...(cost ? { cost: { usd: cost() } } : {}),
    },
  }))
  on('process.run', () => ({ value: { exitCode: 0, stdout: JSON.stringify(scan), stderr: '' } }))
  on('clock.now', () => ({ value: now() }))
}

const SAT = Date.parse('2026-11-14T14:00:00.000Z')

test('the weekly burn line and usage per day', async ($, on) => {
  const days = {
    [localDay('2026-11-12T16:00:00.000Z')]: 4_000_000,
    [localDay('2026-11-13T12:00:00.000Z')]: 12_000_000,
    [localDay('2026-11-14T12:00:00.000Z')]: 4_860_013.8,
  }
  stubWeek(on, { pct: () => 59, now: () => SAT, scan: { ...SCAN, days } })

  // 59% in 2 days is ~30% a day; 41% left over the 5 days to the reset is ~8% a day.
  const ran = await $.command.run({ command: 'model-share', args: '' })
  expect(ran.text).toContain('Burning ~30%/day · budget to last: ~8%/day')
  expect(ran.text).toMatch(/Per day: .*%/)

  const today = new Date(SAT).toLocaleDateString('en-US', { weekday: 'short' })
  // Weekday over its share, in columns, on every surface.
  for (const surface of ['terminal', 'desktop', 'vscode'] as const) {
    const ui = await $.ui.mount({ ...PANE, surface })
    expect(await ui.find({ type: 'Text', text: 'Burning ~30%/day · budget to last: ~8%/day' })).toBeTruthy()
    // Each day's share of the limit: whole percents adding up to the 59% used.
    const labels = (await ui.findAll({ type: 'Text', text: /^(Mon|Tue|Wed|Thu|Fri|Sat|Sun)$/ })).map(t => t.text)
    expect(labels.length).toBeGreaterThanOrEqual(3)
    expect(labels[labels.length - 1]).toBe(today)
    const all = (await ui.findAll({ type: 'Text', text: /^\d+%$/ })).map(t => Number(t.text.slice(0, -1)))
    // the limit's 59% first, then one per day, then the three model shares
    const perDay = all.slice(1, 1 + labels.length)
    expect(perDay.reduce((a, b) => a + b, 0)).toBe(59)
    await ui.unmount()
  }
})

test('no burn line in the first hours of the week or once the limit is reached', async ($, on) => {
  let pct = 3
  let now = Date.parse('2026-11-12T15:00:00.000Z') // an hour into the week
  stubWeek(on, { pct: () => pct, now: () => now })

  await $.command.run({ command: 'model-share', args: '' })
  let ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  expect(await ui.find({ type: 'Text', text: /^Burning/ })).toBeFalsy()
  await ui.unmount()

  pct = 100
  now = Date.parse('2026-11-18T14:00:00.000Z')
  await $.command.run({ command: 'model-share', args: '' })
  ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  expect(await ui.find({ type: 'Text', text: /^Burning/ })).toBeFalsy()
  expect(await ui.find({ type: 'Text', text: /^Limit reached/ })).toBeTruthy()
  await ui.unmount()

  // The last day: what's left, for the hours left.
  pct = 90
  now = Date.parse('2026-11-19T04:00:00.000Z')
  const ran = await $.command.run({ command: 'model-share', args: '' })
  expect(ran.text).toContain('Burning ~14%/day · ~10% left for the last 10h 0m')
})

test('VS Code: thin bars like the desktop, and an Auto refresh button that steps through the choices', async ($, on) => {
  const saved: Record<string, unknown> = {}
  stubWeek(on, { pct: () => 59, now: () => SAT, saved })

  await $.command.run({ command: 'model-share', args: '' })
  const ui = await $.ui.mount({ ...PANE, surface: 'vscode' })
  // No dropdown with its label above it: one button showing the interval.
  expect(await ui.find({ type: 'Select' })).toBeFalsy()
  expect(await ui.find({ type: 'Button', label: 'Auto refresh: 3 min' })).toBeTruthy()
  await ui.press({ key: 'auto-refresh' })
  expect(saved.refreshMs).toBe(5 * 60_000)
  // The weekly bar: a thin SVG on its own line, as the desktop draws it.
  expect(await ui.find({ type: 'Svg', alt: 'Weekly 59% used' })).toBeTruthy()
  await ui.unmount()

  // The desktop keeps its dropdown.
  const desk = await $.ui.mount({ ...PANE, surface: 'desktop' })
  expect(await desk.find({ type: 'Select' })).toBeTruthy()
  await desk.unmount()
})

test('this week against last week at the same point, overall and per model', async ($, on) => {
  // This week: Opus 5.6M, Fable 8.1M, Sonnet 7.1M (20.9M). Last week by now:
  // Opus 4M, Sonnet 7.1M, no Fable (11.1M), and 30M in the whole week.
  const scan = {
    ...SCAN,
    lastSoFar: { 'claude-opus-5-5': 3_000_000, 'claude-opus-5-5[1m]': 1_000_000, 'claude-sonnet-5-5': 7_094_939.8 },
    last: { 'claude-opus-5-5': 12_000_000, 'claude-sonnet-5-5': 18_000_000 },
  }
  stubWeek(on, { pct: () => 59, now: () => SAT, scan })

  const ran = await $.command.run({ command: 'model-share', args: '' })
  expect(ran.text).toContain('Compared with last week: +88% (20.9M tok now, 11.1M by this time last week; 30.0M in all of last week)')
  expect(ran.text).toMatch(/Opus 5\.5 +27% +\+41%/)

  for (const surface of ['terminal', 'desktop', 'vscode'] as const) {
    const ui = await $.ui.mount({ ...PANE, surface })
    expect(await ui.find({ type: 'Text', text: 'Compared with last week' })).toBeTruthy()
    expect(await ui.find({ type: 'Text', text: '+88%' })).toBeTruthy()
    // Named columns over the figures.
    for (const name of ['Model', 'Tokens', 'vs last wk', 'Share']) {
      expect(await ui.find({ type: 'Text', text: name })).toBeTruthy()
    }
    // Per model: up on last week, new this week, and the same.
    expect(await ui.find({ type: 'Text', text: '+41%' })).toBeTruthy()
    expect(await ui.find({ type: 'Text', text: 'new' })).toBeTruthy()
    expect(await ui.find({ type: 'Text', text: 'same' })).toBeTruthy()
    // Shares stay this week's own, adding up to 100.
    const shares = (await ui.findAll({ type: 'Text', text: /^\d+%$/ })).map(t => Number(t.text.slice(0, -1))).slice(-3)
    expect(shares).toEqual([39, 34, 27])
    await ui.unmount()
  }
})

test('nothing to compare when last week had no usage', async ($, on) => {
  stubWeek(on, { pct: () => 59, now: () => SAT, scan: { ...SCAN, lastSoFar: {}, last: {} } })
  const ran = await $.command.run({ command: 'model-share', args: '' })
  expect(ran.text).not.toContain('last week')
  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  expect(await ui.find({ type: 'Text', text: /last week/ })).toBeFalsy()
  expect(await ui.find({ type: 'Text', text: 'new' })).toBeFalsy()
  await ui.unmount()
})

test('the API cost estimate: this session, its last reply, today, the week and per model', async ($, on) => {
  // At API prices this week: Fable $96.10, Opus $58.40, Sonnet $20.50.
  const scan = {
    ...SCAN,
    cost: { 'claude-fable-5-2': 96.1, 'claude-opus-5-5': 40, 'claude-opus-5-5[1m]': 18.4, 'claude-sonnet-5-5': 20.5 },
    costDays: { '2026-11-14': 31.2, '2026-11-13': 50 },
  }
  let usd = 2.63
  stubWeek(on, { pct: () => 59, now: () => SAT, scan, cost: () => usd })
  on('turn.complete', () => ({ text: '' }))

  await $.command.run({ command: 'model-share', args: '' })
  usd = 2.84
  await $.turn.complete({ answer: 'ok', durationMs: 1, isAborted: false, turnId: 't1', reason: 'answer' })
  await new Promise(r => setTimeout(r, 50))
  const ran = await $.command.run({ command: 'model-share', args: '' })
  expect(ran.text).toContain('API cost estimate: This session $2.84 (+$0.21 last reply) · Today $31.20 · This week $175')
  expect(ran.text).toContain('Fable 5.2 $96.10 · Sonnet 5.5 $20.50 · Opus 5.5 $58.40')
  expect(ran.text).toContain('Not a charge.')

  for (const surface of ['terminal', 'desktop', 'vscode'] as const) {
    const ui = await $.ui.mount({ ...PANE, surface })
    // One row until Show is pressed.
    const button = async () => (await ui.findAll({ type: 'Button' })).find(b => b.key === 'cost-toggle')?.props.label
    expect(await ui.find({ type: 'Text', text: 'API cost estimate' })).toBeTruthy()
    expect(await button()).toBe('Show')
    expect(await ui.find({ type: 'Text', text: 'This week' })).toBeFalsy()
    expect(await ui.find({ type: 'Text', text: /^Not a charge/ })).toBeFalsy()
    await ui.press({ key: 'cost-toggle' })
    expect(await button()).toBe('Hide')
    for (const [label, figure] of [['This session', '$2.84'], ['Today', '$31.20'], ['This week', '$175']]) {
      expect(await ui.find({ type: 'Text', text: label })).toBeTruthy()
      expect(await ui.find({ type: 'Text', text: figure })).toBeTruthy()
    }
    expect(await ui.find({ type: 'Text', text: 'Last reply' })).toBeTruthy()
    expect(await ui.find({ type: 'Text', text: '+$0.21' })).toBeTruthy()
    expect(await ui.find({ type: 'Text', text: '$58.40' })).toBeTruthy()
    expect(await ui.find({ type: 'Text', text: /^Not a charge\. .*API key\. Your plan is limited by the 5-hour and weekly bars instead\.$/ })).toBeTruthy()
    await ui.press({ key: 'cost-toggle' })
    expect(await button()).toBe('Show')
    expect(await ui.find({ type: 'Text', text: '$58.40' })).toBeFalsy()
    await ui.unmount()
  }
})

test('no cost box when the scan has no prices and the session no cost', async ($, on) => {
  stubWeek(on, { pct: () => 59, now: () => SAT })
  const ran = await $.command.run({ command: 'model-share', args: '' })
  expect(ran.text).not.toContain('API cost')
  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  expect(await ui.find({ type: 'Text', text: 'API cost estimate' })).toBeFalsy()
  await ui.unmount()
})

test('a model with no price yet is named, not shown as $0', async ($, on) => {
  const now = Date.parse('2026-11-14T14:00:00.000Z')
  const days = { [localDay('2026-11-14T14:00:00.000Z')]: 1_000_000 }
  const scan = { ...SCAN, models: { 'claude-opus-9-9': 1_000_000 }, days, cost: {}, costDays: {} }
  stubWeek(on, { pct: () => 59, now: () => now, scan, cost: () => 0.23 })
  const ran = await $.command.run({ command: 'model-share', args: '' })
  expect(ran.text).toContain('This session $0.23 · Today no price yet · This week no price yet')
  expect(ran.text).toContain('Leaves out Opus 9.9: no price yet')

  const ui = await $.ui.mount({ ...PANE, surface: 'vscode' })
  await ui.press({ key: 'cost-toggle' })
  expect((await ui.findAll({ type: 'Text', text: /^no price yet$/ })).length).toBe(2)
  expect(await ui.find({ type: 'Text', text: /^Leaves out Opus 9\.9/ })).toBeTruthy()
  expect(await ui.find({ type: 'Text', text: /^\$0$/ })).toBeFalsy()
  await ui.unmount()
})

test('agents running: a box under the title that opens to what each is doing', async ($, on) => {
  const T0 = Date.parse('2026-11-14T14:00:00.000Z')
  const clock = mock.clock(on, { now: T0 })
  const agent = (id: string, status: string, label: string, startTime: number) =>
    ({ id, type: 'Explore', description: 'the task', label, status, startTime })
  let list: ReturnType<typeof agent>[] = []
  on('command.register', () => ({ value: { command: 'model-share' } }))
  on('ui.open', () => ({ value: { isPlaced: true } }))
  on('ui.status', () => ({ value: undefined }))
  on('store.get', () => ({ value: undefined }))
  on('store.set', () => ({ value: undefined }))
  on('session.usage', () => ({ value: { startedAt: 0, context: {}, rateLimits: [] } }))
  on('process.run', () => ({ value: { exitCode: 0, stdout: JSON.stringify(SCAN), stderr: '' } }))
  on('turn.start', (_, e) => ({ turnId: e.turnId }))
  on('agent.list', () => ({ value: list as never }))

  await $.command.run({ command: 'model-share', args: '' })
  for (const surface of ['terminal', 'desktop', 'vscode'] as const) {
    list = []
    const ui = await $.ui.mount({ ...PANE, surface })
    // "2 Show": the count beside the title, and the button's word.
    const line = async () => {
      const button = (await ui.findAll({ type: 'Button' })).find(b => b.key === 'agents-toggle')
      if (!button) return undefined
      expect(await ui.find({ type: 'Text', text: 'Agents running' })).toBeTruthy()
      return `${(await ui.find({ type: 'Text', text: /^\d+$/ }))?.text} ${button.props.label}`
    }
    expect(await line()).toBeUndefined()

    // Two running; the finished, failed, stopped and idle ones don't count.
    list = [
      agent('b', 'running', 'Explore\n the   tests', clock.now() - 30_000),
      agent('a', 'waiting', '', clock.now() - 4 * 60_000),
      agent('c', 'completed', 'x', T0), agent('d', 'failed', 'x', T0),
      agent('e', 'killed', 'x', T0), agent('f', 'idle', 'x', T0),
    ]
    await $.turn.start({ text: '', turnId: 't1', agentId: 'a' })
    await clock.settle()
    expect(await line()).toBe('2 Show')
    expect(await ui.find({ type: 'Text', text: /Explore the tests/ })).toBeFalsy()

    await ui.press({ key: 'agents-toggle' })
    expect(await line()).toBe('2 Hide')
    expect(await ui.find({ type: 'Text', text: /^the task · Explore$/ })).toBeTruthy()
    expect(await ui.find({ type: 'Text', text: '4m' })).toBeTruthy()
    // Its type isn't said twice.
    expect(await ui.find({ type: 'Text', text: /^Explore the tests$/ })).toBeTruthy()
    expect(await ui.find({ type: 'Text', text: '<1m' })).toBeTruthy()
    await ui.press({ key: 'agents-toggle' })
    expect(await ui.find({ type: 'Text', text: /Explore the tests/ })).toBeFalsy()

    // One is stopped with no event of its own: the next look drops it, and the
    // line goes with the last one.
    list = list.map(a => (a.id === 'a' ? { ...a, status: 'killed' } : a))
    await clock.advance(3000)
    expect(await line()).toBe('1 Show')
    list = []
    await clock.advance(3000)
    expect(await line()).toBeUndefined()
    await ui.unmount()
  }
})

test('agents running: an older Claude Code that gives no start time or note', async ($, on) => {
  stubWeek(on, { pct: () => 59, now: () => SAT })
  on('turn.start', (_, e) => ({ turnId: e.turnId }))
  on('agent.list', () => ({ value: [{ id: 'a', type: 'Explore', description: 'Map the stack', status: 'running' }] as never }))
  await $.command.run({ command: 'model-share', args: '' })
  await $.turn.start({ text: '', turnId: 't1', agentId: 'a' })
  await new Promise(r => setTimeout(r, 50))
  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  await ui.press({ key: 'agents-toggle' })
  expect(await ui.find({ type: 'Text', text: /^Map the stack · Explore$/ })).toBeTruthy()
  expect(await ui.find({ type: 'Text', text: /NaN|undefined/ })).toBeFalsy()
  await ui.unmount()
})
