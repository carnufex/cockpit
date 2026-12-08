export type Warning = {
  id: string
  level: 'info' | 'warn'
  text: string
  at: number
}

export type TurnRecord = {
  at: number
  uncached: number
  cacheRead: number
  cacheWrite: number
  output: number
  contextPercent: number | null
}

// Output speed of one model request: tokens/s from its first streamed piece to
// its end, exact from the API's output_tokens.
export type Rate = { at: number; tps: number; output: number; ms: number; model: string }

// The request streaming now: an estimate from the streamed characters.
export type LiveRate = { tps: number; at: number } | null

export type Slice = { name: string; tokens: number }

export type Snapshot = {
  tokens: number
  window: number
  percent: number
  categories: Slice[]
  skills: Slice[]
  mcp: Slice[]
  memory: Slice[]
}

export type Check = { at: number; outcome: string }

export type JudgeCost = { checks: number; skipped: number; inputTokens: number; outputTokens: number; ms: number }

export type Tab = 'projekt' | 'forklara' | 'tokens'

export type Explainer = { id: string; title: string; summary: string; svg: string; steps: string[]; at: number }

export type Label = { name: string; color: string }
export type Issue = { number: number; title: string; url: string; labels: Label[]; milestone: string | null }
export type Milestone = { number: number; title: string; isOpen: boolean; open: number; closed: number }
export type Pull = {
  number: number
  title: string
  url: string
  isDraft: boolean
  isReviewRequested: boolean
  isApproved: boolean
  branch: string
}
export type Merged = { number: number; title: string; url: string; mergedAt: string; additions: number; deletions: number }
export type Adr = { file: string; title: string; status: string }

export type Project = {
  repo: string
  branch: string
  fetchedAt: number
  milestones: Milestone[]
  issues: Issue[]
  pulls: Pull[]
  merged: Merged[]
  adrs: Adr[]
}

// What the Projekt tab shows: the session's repository, or why there is none.
export type ProjectView =
  | { kind: 'loading' }
  | { kind: 'no-repo' }
  | { kind: 'no-github'; remote: string | null }
  | { kind: 'error'; repo: string; message: string; last: Project | null }
  | { kind: 'ready'; project: Project }

declare module 'claude-code' {
  interface PluginState {
    cockpit: {
      tab: Tab
      project: Shaped<ProjectView>
      isRefreshing: boolean
      repoOptions: Shaped<string[] | null>
      explainers: Shaped<Explainer[]>
      selected: string | null
      replay: number
      lastCheck: Shaped<Check | null>
      cost: Shaped<JudgeCost>
      turns: Shaped<TurnRecord[]>
      snapshot: Shaped<Snapshot | null>
      warnings: Shaped<Warning[]>
      rates: Shaped<Rate[]>
      liveRate: Shaped<LiveRate>
      isHidden: boolean
    }
  }
}
