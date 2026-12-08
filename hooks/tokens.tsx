import { atom, read, update } from 'claude-code'
import type { EngineInterface, On, RenderInput, SessionContextBreakdown } from 'claude-code'

import type { Check, JudgeCost, LiveRate, Rate, Slice, Snapshot, TurnRecord, Warning } from '../types'
import {
  JUDGE_SYSTEM,
  QUIET_GROWTH,
  GATE_TOKENS,
  HIGH_QUIET,
  background,
  digest,
  isAnswer,
  judgePrompt,
  parseVerdict,
  shouldSuggest,
  touchedFileIn,
} from './topic'
import { ASK_PREFIX } from './explain'
import { openCockpit } from './shared'
import { formatTps, median } from './speed'

// Change a tag when that value's fields change: it declines what an earlier
// version stored, which outlives a reload.
const lastCheck = atom({ plugin: 'cockpit', key: 'lastCheck' } as const, null, { shape: 'check-1' })
const NO_COST: JudgeCost = { checks: 0, skipped: 0, inputTokens: 0, outputTokens: 0, ms: 0 }
const cost = atom({ plugin: 'cockpit', key: 'cost' } as const, NO_COST, { shape: 'cost-1' })
const turns = atom({ plugin: 'cockpit', key: 'turns' } as const, [], { shape: 'turns-1' })
const snapshot = atom({ plugin: 'cockpit', key: 'snapshot' } as const, null, { shape: 'snapshot-1' })
const warnings = atom({ plugin: 'cockpit', key: 'warnings' } as const, [], { shape: 'warnings-1' })
const isHidden = atom({ plugin: 'cockpit', key: 'isHidden' } as const, false)
// Written by speed.ts; same keys and shapes as there.
const rates = atom({ plugin: 'cockpit', key: 'rates' } as const, [] as Rate[], { shape: 'rates-1' })
const liveRate = atom({ plugin: 'cockpit', key: 'liveRate' } as const, null as LiveRate, { shape: 'live-1' })

// Thresholds, in tokens unless named otherwise.
const BIG_RESULT = 10_000
const HUGE_RESULT = 25_000
const COUNTED_READ = 2_000
const REREADS = 3
const CONTEXT_PERCENT_STEPS = [60, 80] as const
const CACHE_REWRITE = 40_000
const SKILL_LISTING = 5_000
const MEMORY_FILE = 4_000
const MCP_SERVER = 8_000
const KEPT_TURNS = 120

// One color per context category, readable on light and dark themes.
const CATEGORY_COLORS: Record<string, string> = {
  Messages: '#3b82f6',
  'System prompt': '#8b5cf6',
  'System tools': '#06b6d4',
  'MCP tools': '#f59e0b',
  'MCP server instructions': '#d97706',
  Skills: '#ec4899',
  'Memory files': '#10b981',
  'Custom agents': '#84cc16',
}
const OTHER_COLOR = '#9ca3af'
const LANES = [
  { key: 'cacheRead', label: 'Cache läst', color: 'success' },
  { key: 'cacheWrite', label: 'Cache skriven', color: 'warning' },
  { key: 'uncached', label: 'Ej cachad', color: 'error' },
] as const
const SPARKS = '▁▂▃▄▅▆▇█'
const LABEL = 24

const estimate = (text: string) => Math.ceil(text.length / 4)
const k = (n: number) => (n >= 1000 ? `${Math.round(n / 1000)}k` : `${n}`)
const colorOf = (name: string) => CATEGORY_COLORS[name] ?? OTHER_COLOR

function sumBy<T>(items: readonly T[], name: (one: T) => string, tokens: (one: T) => number): Slice[] {
  const sums = new Map<string, number>()
  for (const one of items) sums.set(name(one), (sums.get(name(one)) ?? 0) + tokens(one))

  return [...sums].map(([n, t]) => ({ name: n, tokens: t })).sort((a, b) => b.tokens - a.tokens)
}

function toSnapshot(tokens: number, window: number, percent: number, b: SessionContextBreakdown): Snapshot {
  return {
    tokens,
    window,
    percent,
    categories: b.categories
      .filter(c => c.kind === 'used' && c.tokens > 0)
      .map(c => ({ name: c.name, tokens: c.tokens }))
      .sort((x, y) => y.tokens - x.tokens),
    skills: sumBy(b.skills?.skillFrontmatter ?? [], s => s.pluginName ?? s.source, s => s.tokens),
    mcp: sumBy(b.mcpTools.filter(t => t.isLoaded), t => t.serverName, t => t.tokens),
    memory: b.memoryFiles.map(f => ({ name: f.path, tokens: f.tokens })),
  }
}

async function takeSnapshot($: EngineInterface) {
  const { context } = await $.session.usage({ breakdown: 'summary' })
  if (!context.breakdown) return null

  const snap = toSnapshot(context.tokens ?? 0, context.window, context.percent ?? 0, context.breakdown)
  await update($, snapshot, () => snap)

  return { snap, skillsTotal: context.breakdown.skills }
}

async function note($: EngineInterface, outcome: string) {
  const check: Check = { at: await $.clock.now(), outcome }
  await update($, lastCheck, () => check)
}

const seconds = (ms: number) => `${(ms / 1000).toFixed(1)} s`
const costLine = (c: JudgeCost) =>
  c.checks === 0 && c.skipped === 0
    ? 'Sessionsvakten har inte bedömt något än.'
    : `Sessionsvakten hittills: ${c.checks} bedömningar, ${k(c.inputTokens + c.outputTokens)} Haiku-tokens, ` +
      `${seconds(c.ms)} väntan, ${c.skipped} hoppades över`

async function warn($: EngineInterface, w: Omit<Warning, 'at'>) {
  const at = await $.clock.now()
  let isNew = false
  await update($, warnings, list => {
    isNew = !list.some(one => one.id === w.id)

    return isNew ? [...list, { ...w, at }].slice(-30) : list
  })

  if (isNew && w.level === 'warn') {
    await update($, isHidden, () => false)
    $.ui.toast(`Cockpit: ${w.text}`)
  }
}

async function checkBaseline($: EngineInterface) {
  const taken = await takeSnapshot($)
  if (!taken) return

  const { snap, skillsTotal } = taken
  if (skillsTotal && skillsTotal.tokens >= SKILL_LISTING) {
    const top = snap.skills
      .slice(0, 3)
      .map(s => `${s.name} ${k(s.tokens)}`)
      .join(', ')
    await warn($, {
      id: 'base:skills',
      level: 'info',
      text: `skill-listan är ${k(skillsTotal.tokens)} i varje anrop (${skillsTotal.totalSkills} skills, mest: ${top})`,
    })
  }

  for (const file of snap.memory) {
    if (file.tokens >= MEMORY_FILE) {
      await warn($, {
        id: `base:memory:${file.name}`,
        level: 'info',
        text: `${file.name} är ${k(file.tokens)} och följer med varje anrop`,
      })
    }
  }

  for (const server of snap.mcp) {
    if (server.tokens >= MCP_SERVER) {
      await warn($, {
        id: `base:mcp:${server.name}`,
        level: 'info',
        text: `MCP-servern ${server.name} har ${k(server.tokens)} laddade verktygsscheman`,
      })
    }
  }
}

// Splits `width` cells between the slices by their tokens, at least one cell
// for any slice that has tokens.
function cells(slices: readonly Slice[], total: number, width: number) {
  return slices.map(s => (s.tokens > 0 ? Math.max(1, Math.round((s.tokens / Math.max(total, 1)) * width)) : 0))
}

function spark(value: number, max: number) {
  if (value <= 0 || max <= 0) return ' '

  return SPARKS[Math.min(SPARKS.length - 1, Math.floor((value / max) * SPARKS.length))]
}

function report(snap: Snapshot | null, list: readonly Warning[]) {
  const lines: string[] = []
  if (snap) {
    lines.push(`Kontext: ${k(snap.tokens)} av ${k(snap.window)} (${snap.percent}%)`, '', 'Störst i kontexten:')
    for (const c of snap.categories.slice(0, 6)) lines.push(`  ${c.name}: ${k(c.tokens)}`)
    if (snap.skills.length > 0) {
      lines.push('', 'Skills per plugin:')
      for (const s of snap.skills.slice(0, 5)) lines.push(`  ${s.name}: ${k(s.tokens)}`)
    }
    if (snap.mcp.length > 0) {
      lines.push('', 'Laddade MCP-scheman:')
      for (const s of snap.mcp.slice(0, 5)) lines.push(`  ${s.name}: ${k(s.tokens)}`)
    }
  }
  lines.push('', list.length > 0 ? 'Noteringar:' : 'Inga noteringar ännu.')
  for (const w of list) lines.push(`  ${w.level === 'warn' ? '⚠' : '·'} ${w.text}`)

  return lines.join('\n')
}

const START_SESSION = 'mcp__ccd_session__start_session'
const SPLIT_PREFIX = 'Starta en ny session för den här uppgiften och gör den inte här: '
// Prompts no person typed: a notification, a trigger, another agent or session.
const MACHINE_ORIGINS = new Set([
  'task-notification',
  'scheduled-trigger',
  'peer',
  'peer-send-message',
  'projects-relay',
  'channel',
  'coordinator',
  'observer',
  'observer-activity',
])
// An app event (a side session's note, a reminder) can arrive with no origin,
// but always as a tagged block, which no person types to open a prompt.
const EVENT_TAG = /^\s*<[a-z][a-z0-9-]*[\s>]/i
const isTyped = (origin: { kind: string; asUser?: boolean } | undefined, text: string) =>
  !EVENT_TAG.test(text) &&
  (origin === undefined ||
    (origin.kind === 'plugin' ? origin.asUser === true : !MACHINE_ORIGINS.has(origin.kind)))


export async function tokensReport($: EngineInterface) {
  await takeSnapshot($).catch(() => undefined)
  const check = await read($, lastCheck)
  const checkLine = `Sessionsvakten, senaste prompt: ${check ? check.outcome : 'ingen kontrollerad än'}`
  const speed = await read($, rates)
  const lastSpeed = speed.at(-1)
  const speedLine =
    lastSpeed === undefined
      ? 'Hastighet: inga anrop mätta än.'
      : `Hastighet: senaste ${formatTps(lastSpeed.tps)}, median ${formatTps(median(speed.map(r => r.tps)))} över ${speed.length} anrop`

  return `${report(await read($, snapshot), await read($, warnings))}

${speedLine}
${checkLine}
${costLine(await read($, cost))}`
}

export async function drawTokens($: EngineInterface, e: RenderInput<'Pane'>) {
    const { Box, Text } = $.ui.resolve(e)
    const snap = await read($, snapshot)
    const history = await read($, turns)
    const list = await read($, warnings)
    const check = await read($, lastCheck)
    const spentSoFar = await read($, cost)
    const speed = await read($, rates)
    const speedPeak = Math.max(1, ...speed.slice(-60).map(r => r.tps))
    const lastSpeed = speed.at(-1)
    const width = Math.max(10, (e.props.bodyColumns ?? 60) - LABEL - 10)

    const lane = (label: string, color: string, n: number, value: string, isSub = false) => (
      <Box flexDirection="row">
        <Text mono dimColor={isSub}>
          {(isSub ? '  └ ' + label : label).slice(0, LABEL - 1).padEnd(LABEL)}
        </Text>
        <Text mono color={color} dimColor={isSub}>
          {'█'.repeat(n)}
        </Text>
        <Text mono dimColor>
          {' ' + value}
        </Text>
      </Box>
    )

    const speedSection = (
    <Box flexDirection="column">
      <Text weight="semibold">Hastighet (ut-tokens per sekund, per modellanrop)</Text>
      {lastSpeed === undefined && <Text dimColor>Inga anrop mätta än.</Text>}
      {lastSpeed !== undefined && (
        <Box flexDirection="row">
          <Text mono>{'Tokens/s'.padEnd(LABEL)}</Text>
          <Text mono color="success">
            {speed.slice(-width).map(r => spark(r.tps, speedPeak)).join('')}
          </Text>
          <Text mono dimColor>
            {' ' + formatTps(lastSpeed.tps)}
          </Text>
        </Box>
      )}
      {lastSpeed !== undefined && (
        <Text dimColor>
          Senaste {formatTps(lastSpeed.tps)} ({lastSpeed.model}) · median{' '}
          {formatTps(median(speed.map(r => r.tps)))} över {speed.length} anrop
        </Text>
      )}
    </Box>
    )

    if (!snap) {
      return (
        <Box flexDirection="column" gap={1}>
          <Text dimColor>Ingen mätning än: den kommer efter nästa tur.</Text>
          {speedSection}
        </Box>
      )
    }

    const used = snap.categories.reduce((sum, c) => sum + c.tokens, 0)
    const full = width + LABEL
    const windowCells = cells(snap.categories, snap.window, full)
    const laneCells = cells(snap.categories, used, width)
    const shown = history.slice(-width)
    const peak = Math.max(1, ...shown.map(t => t.cacheRead + t.cacheWrite + t.uncached))
    const subs: Record<string, Slice[]> = { Skills: snap.skills, 'MCP tools': snap.mcp, 'Memory files': snap.memory }

    return (
      <Box flexDirection="column" gap={1}>
        <Box flexDirection="column">
          <Text weight="semibold">
            Kontextfönstret: {k(snap.tokens)} av {k(snap.window)} ({snap.percent}%)
          </Text>
          <Box flexDirection="row">
            {snap.categories.map((c, i) => (
              <Text mono color={colorOf(c.name)}>
                {'█'.repeat(windowCells[i])}
              </Text>
            ))}
            <Text mono dimColor>
              {'░'.repeat(Math.max(0, full - windowCells.reduce((a, b) => a + b, 0)))}
            </Text>
          </Box>
        </Box>

        <Box flexDirection="column">
          <Text weight="semibold">Var det går (andel av det använda)</Text>
          {snap.categories.flatMap((c, i) => [
            lane(c.name, colorOf(c.name), laneCells[i], `${k(c.tokens)} · ${Math.round((100 * c.tokens) / Math.max(used, 1))}%`),
            ...(subs[c.name] ?? [])
              .slice(0, 3)
              .map(s =>
                lane(s.name, colorOf(c.name), Math.max(1, Math.round((s.tokens / Math.max(used, 1)) * width)), k(s.tokens), true),
              ),
          ])}
        </Box>

        <Box flexDirection="column">
          <Text weight="semibold">Per tur ({shown.length} senaste, äldst till vänster)</Text>
          {shown.length === 0 && <Text dimColor>Inga turer mätta än.</Text>}
          {shown.length > 0 &&
            LANES.map(l => (
              <Box flexDirection="row">
                <Text mono>{l.label.padEnd(LABEL)}</Text>
                <Text mono color={l.color}>
                  {shown.map(t => spark(t[l.key], peak)).join('')}
                </Text>
                <Text mono dimColor>
                  {' ' + k(shown[shown.length - 1][l.key])}
                </Text>
              </Box>
            ))}
          {shown.length > 0 && (
            <Box flexDirection="row">
              <Text mono>{'Varningar'.padEnd(LABEL)}</Text>
              <Text mono color="warning">
                {shown
                  .map((t, i) => {
                    const from = i > 0 ? shown[i - 1].at : -Infinity
                    return list.some(w => w.level === 'warn' && w.at > from && w.at <= t.at) ? '⚠' : '·'
                  })
                  .join('')}
              </Text>
            </Box>
          )}
        </Box>

        {speedSection}

        <Box flexDirection="column">
          <Text weight="semibold">Sessionsvakten</Text>
          <Text dimColor>{check ? `Senaste prompt: ${check.outcome}` : 'Ingen prompt kontrollerad än.'}</Text>
          <Text dimColor>{costLine(spentSoFar)}</Text>
        </Box>

        <Box flexDirection="column">
          <Text weight="semibold">Noteringar</Text>
          {list.length === 0 && <Text dimColor>Inga än.</Text>}
          {[...list].reverse().map(w => (
            <Text color={w.level === 'warn' ? 'warning' : undefined} dimColor={w.level !== 'warn'}>
              {w.level === 'warn' ? '⚠ ' : '· '}
              {w.text}
            </Text>
          ))}
        </Box>
      </Box>
    )
}

export function registerTokens(on: On) {
  const reads = new Map<string, number>()
  let hasCheckedBaseline = false
  let quiet = { below: 0, why: '' }
  let isStartRefused = false

  // A new task typed into a big context: judge how much of the session it
  // needs and, where a fresh session is cheaper, offer to start one with it.
  on('prompt.submit', async ($, e, next) => {
    const isTypedTask =
      e.command === undefined &&
      e.isMeta === undefined &&
      e.turnId === undefined &&
      isTyped(e.origin, e.text) &&
      !e.text.startsWith(SPLIT_PREFIX) &&
      !e.text.startsWith(ASK_PREFIX)
    if (!isTypedTask) return next(e)
    if (isAnswer(e.text)) {
      await note($, 'släpptes: ser ut som ett svar, inte en ny uppgift')
      return next(e)
    }

    const { context } = await $.session.usage()
    const tokens = context.tokens ?? 0
    const percent = context.percent ?? 0
    if (tokens < GATE_TOKENS) {
      await note($, `släpptes: kontexten ${k(tokens)} är under ${k(GATE_TOKENS)}`)
      return next(e)
    }
    if (tokens < quiet.below) {
      await update($, cost, c => ({ ...c, skipped: c.skipped + 1 }))
      await note($, `släpptes: ${quiet.why}, tyst till ${k(quiet.below)}`)
      return next(e)
    }

    const cwd = await $.session.cwd()
    const d = digest(await $.session.messages())
    if (d.prompts.length === 0) {
      await note($, 'släpptes: inga tidigare promptar att jämföra med')
      return next(e)
    }
    const file = touchedFileIn(e.text, d.files)
    if (file) {
      await update($, cost, c => ({ ...c, skipped: c.skipped + 1 }))
      await note($, `släpptes: nämner ${file}, som sessionen redan har rört`)
      return next(e)
    }

    const askedAt = await $.clock.now()
    const judged = await $.model.complete({
      model: 'haiku',
      system: JUDGE_SYSTEM,
      prompt: judgePrompt(d, cwd, e.text),
      maxTokens: 300,
      effort: 'low',
      timeoutMs: 10_000,
    })
    const ms = (await $.clock.now()) - askedAt
    const u = judged.usage
    const spentIn = u.input_tokens + u.cache_read_input_tokens + u.cache_creation_input_tokens
    await update($, cost, c => ({
      checks: c.checks + 1,
      skipped: c.skipped,
      inputTokens: c.inputTokens + spentIn,
      outputTokens: c.outputTokens + u.output_tokens,
      ms: c.ms + ms,
    }))
    const spent = `${k(spentIn + u.output_tokens)} tokens, ${seconds(ms)}`

    const verdict = judged.isAnswered ? parseVerdict(judged.text) : null
    if (!verdict) {
      await note($, `släpptes: bedömningen misslyckades (${judged.isAnswered ? 'oläsbart svar' : judged.reason}; ${spent})`)
      return next(e)
    }
    if (!shouldSuggest(verdict.overlap, tokens, percent)) {
      if (verdict.overlap === 'high') {
        quiet = { below: tokens + HIGH_QUIET, why: 'förra frågan hörde till samma arbete' }
      }
      await note($, `bedömd: överlapp ${verdict.overlap} vid ${k(tokens)}, stannar här (${spent})`)
      return next(e)
    }

    const snap = await read($, snapshot)
    const base = snap ? snap.categories.filter(c => c.name !== 'Messages').reduce((sum, c) => sum + c.tokens, 0) : 0
    const canStart = (await $.tool.list()).some(t => t.name === START_SESSION)
    const shared =
      verdict.overlap === 'none' ? 'Den behöver inget härifrån.' : `Från den här sessionen behövs: ${verdict.needs}`
    const question =
      `Det här ser ut som en ny uppgift (${verdict.title}). Här skickas ~${k(tokens)} tokens med i varje anrop, ` +
      `en ny session börjar på ~${k(base || GATE_TOKENS)}. ${shared} Starta en ny session?`
    const options = canStart ? ['Ny session', 'Fortsätt här'] : ['Fortsätt här', 'Avbryt, jag startar själv']
    const answer = await $.ui.ask(question, { header: 'Ny session?', options }).catch(() => 'Fortsätt här')

    if (answer === 'Avbryt, jag startar själv') {
      await note($, `bedömd: överlapp ${verdict.overlap}, du startar själv`)
      await $.prompt.fill({ text: e.text })

      return { drop: 'Prompten ligger kvar i rutan: starta en ny session och klistra in den där.' }
    }

    if (answer === 'Ny session') {
      const started = isStartRefused
        ? { deny: 'nekad tidigare i sessionen', isError: undefined, text: undefined }
        : await $.tool
            .call({
              tool: START_SESSION,
              initiation: 'user_asked',
              title: verdict.title,
              prompt: e.text,
              context: 'fresh',
              background: background(d, cwd, tokens, verdict),
            })
            .catch((err: unknown) => ({ deny: String(err), isError: undefined, text: undefined }))
      const failure = started.deny ?? (started.isError === true ? (started.text ?? 'okänt fel') : undefined)
      if (failure === undefined) {
        await note($, `flyttad till en ny session: ${verdict.title}`)
        await warn($, { id: `split:${tokens}`, level: 'info', text: `flyttade "${verdict.title}" till en ny session` })

        return { drop: `Startade en ny session för "${verdict.title}".` }
      }

      // The app refused the mod's own call (auto mode classifies only what the
      // model asks for): put the request back in the box, worded as an ask the
      // person reads and sends themselves, and skip the call from now on.
      const reason = /auto mode classifier/i.test(failure)
        ? 'auto-läget godkänner inte verktygsanrop som en mod gör själv'
        : failure.slice(0, 160)
      if (!isStartRefused) {
        isStartRefused = true
        await warn($, { id: 'split-refused', level: 'info', text: `modden får inte starta sessioner själv: ${reason}` })
      }
      await note($, `ny session vald, prompten lagd i rutan (${reason})`)
      await $.prompt.fill({ text: `${SPLIT_PREFIX}${e.text}` })

      return { drop: `Prompten ligger i rutan: skicka den, så startar Claude den nya sessionen. (${reason})` }
    }

    quiet = { below: tokens + QUIET_GROWTH, why: 'du valde Fortsätt här' }
    await note($, `bedömd: överlapp ${verdict.overlap}, du valde Fortsätt här (${spent})`)

    return next(e)
  }).catch(async ($, e, next) => {
    await note($, `fel i kontrollen: ${String(next.error).slice(0, 160)}`).catch(() => undefined)

    return next(e)
  })



  on('tool.call', async ($, e, next) => {
    const ran = await next(e)
    if (e.agentId !== undefined || ran.deny !== undefined) return ran

    const tokens = estimate(ran.text ?? '')

    if (e.tool === 'Edit' || e.tool === 'Write') {
      reads.delete(e.file_path)
    } else if (e.tool === 'Read' && tokens >= COUNTED_READ) {
      const count = (reads.get(e.file_path) ?? 0) + 1
      reads.set(e.file_path, count)
      if (count === REREADS) {
        await warn($, {
          id: `reread:${e.file_path}`,
          level: 'warn',
          text: `${e.file_path} har lästs ${count} gånger utan att ändras`,
        })
      }
    }

    if (tokens < BIG_RESULT) return ran

    const what =
      e.tool === 'Read' ? `Read ${e.file_path}` : e.tool === 'Bash' ? `Bash \`${e.command.slice(0, 40)}\`` : e.tool
    await warn($, {
      id: `big:${e.tool_use_id}`,
      level: 'warn',
      text: `${what} gav ~${k(tokens)} tokens`,
    })

    if (tokens < HUGE_RESULT) return ran

    return {
      ...ran,
      context: [
        ...(ran.context ?? []),
        `cockpit: that result was about ${k(tokens)} tokens and now rides along in every later request. ` +
          'Next time narrow it: Read with offset/limit, grep with -l/-c or head, or a subagent for broad searches.',
      ],
    }
  }).catch(($, e, next) => next(e))

  on('turn.complete', async ($, e, next) => {
    const done = await next(e)
    if (e.agentId !== undefined) return done

    if (!hasCheckedBaseline) {
      hasCheckedBaseline = true
      await checkBaseline($).catch(() => undefined)
    } else {
      await takeSnapshot($).catch(() => undefined)
    }

    const { context } = await $.session.usage()
    const percent = context.percent ?? 0

    if (e.usage) {
      const u = e.usage
      const record: TurnRecord = {
        at: await $.clock.now(),
        uncached: u.input_tokens,
        cacheRead: u.cache_read_input_tokens,
        cacheWrite: u.cache_creation_input_tokens,
        output: u.output_tokens,
        contextPercent: context.percent ?? null,
      }
      await update($, turns, list => [...list, record].slice(-KEPT_TURNS))

      if (u.cache_creation_input_tokens >= CACHE_REWRITE && u.cache_creation_input_tokens > u.cache_read_input_tokens) {
        await warn($, {
          id: `cache:${e.turnId}`,
          level: 'warn',
          text: `turen skrev ~${k(u.cache_creation_input_tokens)} tokens till cachen, mer än den läste (gick cachen ut under en paus?)`,
        })
      }
    }

    if (percent < CONTEXT_PERCENT_STEPS[0]) {
      await update($, warnings, list => list.filter(w => !w.id.startsWith('ctx:')))
    }
    for (const step of CONTEXT_PERCENT_STEPS) {
      if (percent >= step) {
        await warn($, {
          id: `ctx:${step}`,
          level: 'warn',
          text:
            step >= 80
              ? `kontexten är ${percent}% full, nära auto-compact: starta en ny session eller kör /compact`
              : `kontexten är ${percent}% full (~${k(context.tokens ?? 0)} per anrop): byt session vid nästa ämnesbyte`,
        })
      }
    }

    return done
  })


  on('ui.render', { component: 'AbovePrompt' }, async ($, e, next) => {
    const history = await read($, turns)
    const list = await read($, warnings)
    const check = await read($, lastCheck)
    const speed = await read($, rates)
    const live = await read($, liveRate)
    const isQuiet =
      e.props.hasSurvey ||
      (history.length === 0 && list.length === 0 && check === null && speed.length === 0 && live === null) ||
      (await read($, isHidden))

    if (isQuiet) {
      return next(e)
    }

    const { Box, Button, Text } = $.ui.resolve(e)
    const turn = history[history.length - 1]
    const latest = [...list].reverse().find(w => w.level === 'warn')
    const input = turn ? turn.uncached + turn.cacheRead + turn.cacheWrite : 0
    const figures = turn
      ? `Kontext ${turn.contextPercent ?? '?'}% · senaste tur ${k(input)} in, ` +
        `${input > 0 ? Math.round((100 * turn.cacheRead) / input) : 0}% från cache`
      : 'cockpit'
    const lastRate = speed.at(-1)
    const tps = live ? ` · ~${formatTps(live.tps)}` : lastRate ? ` · ${formatTps(lastRate.tps)}` : ''

    // One row: the latest check's outcome is in the Tokens tab, not here.
    return (
      <Box flexDirection="row" gap={1}>
        <Text dimColor={latest === undefined} wrap="truncate-end">
          {figures}
          {tps}
          {latest ? ` · ⚠ ${latest.text}` : ''}
        </Text>
        <Button key="map" label="Cockpit" onPress={() => openCockpit($, 'tokens')} />
        <Button key="hide" label="Dölj" onPress={() => update($, isHidden, () => true)} />
      </Box>
    )
  })
}
