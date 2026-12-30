/** Raw token counts: input is fresh input plus cache writes; cached is cache reads. */
export type TokenSplit = { input: number; output: number; cached: number }

/** cost: what the model's usage this week would cost at API prices, USD. */
export type ModelRow = { name: string; pct: number; tokens: number; split?: TokenSplit; cost?: number }

/** What usage would cost at Anthropic's per-token API prices, USD. An
 * estimate to compare with: subscription plans don't bill per token. */
export type CostEstimate = {
  /** This week so far, every session on this computer. */
  week: number
  /** Today (local calendar day). */
  today: number
  /** This session so far, as Claude Code's /cost totals it, when known. */
  session?: number
  /** What this session's last reply added, when known. */
  lastReply?: number
}

/** The 5-hour limit: percent used and when it resets. */
/** at: when another session read it, if this one didn't get the figure. */
export type FiveHour = { pct: number; resetsAt?: string; at?: number }

/** This session's context window: percent and tokens used, and where they go. */
export type ContextUse = {
  pct: number
  used: number
  window: number
  messages: number
  tools: number
  other: number
}

/** One of this session's running agents: its type, what it's doing (one line)
 * and how long it has been at it ("4m"), when known. */
export type RunningAgent = { id: string; type: string; doing: string; time?: string }

export type Snapshot = {
  rows: ModelRow[]
  /** Window start, epoch ms. */
  start: number
  /** When the weekly limit resets (ISO), when known. */
  resetsAt?: string
  /** Weekly limit used, 0-100, when known. */
  weekPct?: number
  /** When weekPct was read by another session (this one has none), epoch ms. */
  weekPctAt?: number
  /** The 5-hour limit, when Claude Code reports one. */
  fiveHour?: FiveHour
  /** This session's context window. */
  context?: ContextUse
  /** Weighted tokens per local calendar day ("YYYY-MM-DD") in the window. */
  days?: Record<string, number>
  /** Last week up to the same point as now, weighted tokens per model name. */
  lastSoFar?: Record<string, number>
  /** Last week in full, weighted tokens across every model. */
  lastTotal?: number
  /** Usage priced at the API's per-token rates, when known. */
  cost?: CostEstimate
  /** Claude Code's Auto-compact setting, when /config has the row. */
  autoCompact?: boolean
  files: number
  updatedAt: number
  error?: string
}

declare module 'claude-code' {
  interface PluginState {
    'model-share': { snapshot: Shaped<Snapshot | null>; refreshMs: number; showSplit: boolean; agentsRunning: RunningAgent[]; showAgents: boolean; showCost: boolean }
  }
}
