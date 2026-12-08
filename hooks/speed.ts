import { atom, update } from 'claude-code'
import type { On, TurnUsage } from 'claude-code'

import type { LiveRate, Rate } from '../types'

// Change a tag when that value's fields change: it declines what an earlier
// version stored, which outlives a reload.
const rates = atom({ plugin: 'cockpit', key: 'rates' } as const, [] as Rate[], { shape: 'rates-1' })
const liveRate = atom({ plugin: 'cockpit', key: 'liveRate' } as const, null as LiveRate, { shape: 'live-1' })

const KEPT_RATES = 120
// A request shorter or smaller than this says more about latency than speed.
const MIN_MS = 400
const MIN_OUTPUT = 20
// How often the live estimate is written while a response streams.
const LIVE_EVERY_MS = 1000
// Pieces between clock reads, so the stream is not slowed by them.
const CLOCK_EVERY = 8

const CHARS_PER_TOKEN = 4

export const formatTps = (tps: number) => `${tps >= 100 ? Math.round(tps) : tps.toFixed(1).replace(/\.0$/, '')} tok/s`

export function median(values: readonly number[]) {
  if (values.length === 0) return 0
  const sorted = [...values].sort((a, b) => a - b)
  const mid = Math.floor(sorted.length / 2)

  const upper = sorted[mid] ?? 0

  return sorted.length % 2 === 1 ? upper : ((sorted[mid - 1] ?? upper) + upper) / 2
}

// The rate of one finished request, or null when it is too short to say.
export function rateOf(output: number, ms: number) {
  if (output < MIN_OUTPUT || ms < MIN_MS) return null

  return output / (ms / 1000)
}

export function registerSpeed(on: On) {
  // Times each main-loop model request from its first generated piece (text,
  // thinking or a tool call; not the envelope, which arrives before any
  // generation) to its end, and divides the API's output_tokens by it.
  on('turn.step', async function* ($, e, next) {
    if (e.agentId !== undefined) return yield* next(e)

    let firstAt: number | null = null
    let lastLiveAt = 0
    let chars = 0
    let pieces = 0

    // Measuring must never break the response: a failed clock read or write
    // only loses the figure.
    const safely = async <T>(work: () => Promise<T>) => work().catch(() => undefined)

    let usage: TurnUsage | null = null
    let endAt: number | undefined
    const stream = next(e)
    try {
      for await (const chunk of stream) {
        yield chunk
        if (chunk.kind === 'stop') {
          // The stop carries the request's usage: the end of generation.
          usage = chunk.usage
          endAt = await safely(() => $.clock.now())
          continue
        }
        if (chunk.kind === 'engine') continue

        chars +=
          chunk.kind === 'text' || chunk.kind === 'thinking' ? chunk.text.length : chunk.kind === 'input' ? chunk.json.length : 0
        pieces++
        if (firstAt === null) {
          firstAt = (await safely(() => $.clock.now())) ?? null
          lastLiveAt = firstAt ?? 0
          continue
        }
        if (pieces % CLOCK_EVERY !== 0) continue

        const now = await safely(() => $.clock.now())
        if (now === undefined || now - lastLiveAt < LIVE_EVERY_MS) continue
        lastLiveAt = now
        const tps = chars / CHARS_PER_TOKEN / ((now - firstAt) / 1000)
        await safely(() => update($, liveRate, () => ({ tps, at: now })))
      }
    } finally {
      await safely(() => update($, liveRate, () => null))
    }

    const result = await stream.result
    usage = usage ?? result?.usage ?? null
    if (usage && endAt === undefined) endAt = await safely(() => $.clock.now())
    if (firstAt !== null && usage && endAt !== undefined) {
      const tps = rateOf(usage.output_tokens, endAt - firstAt)
      if (tps !== null) {
        const rate: Rate = { at: endAt, tps, output: usage.output_tokens, ms: endAt - firstAt, model: usage.model }
        await safely(() => update($, rates, list => [...list, rate].slice(-KEPT_RATES)))
      }
    }

    return result
  })
}
