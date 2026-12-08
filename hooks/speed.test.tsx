import { expect, test } from 'claude-code/testing'

const BAND = {
  plugin: 'cockpit',
  component: 'AbovePrompt',
  props: {
    hasSurvey: false,
    isCollapsed: false,
    isWorking: true,
    maxRows: 10,
    bodyColumns: 120,
    scroll: { offset: 0, bodyRows: 10 },
    view: {},
  },
} as const

const PANE = {
  plugin: 'cockpit',
  component: 'Pane',
  requestId: 'cockpit',
  props: {
    title: 'Cockpit',
    isFocused: false,
    bodyColumns: 80,
    placement: 'dock',
    scroll: { offset: 0, bodyRows: 40 },
    view: {},
  },
} as const

// The `on` a test body is handed.
type TestOn = Parameters<Extract<Parameters<typeof test>[1], (...args: never[]) => unknown>>[1]

const STEP = { turnId: 't1', index: 0, model: 'claude-opus-5-5', messageCount: 3 } as const

const usage = (output: number) => ({
  model: 'claude-opus-5-5',
  input_tokens: 10,
  output_tokens: output,
  cache_read_input_tokens: 0,
  cache_creation_input_tokens: 0,
})

// The clock moves 100 ms on every read.
function tickingClock(on: TestOn) {
  let now = 0
  on('clock.now', () => ({ value: (now += 100) }))
  on('ui.open', () => ({ value: { isPlaced: false, reason: 'test' } }))
  on('session.usage', () => ({ value: { startedAt: 0, context: { tokens: 20_000, window: 1_000_000, percent: 2 }, rateLimits: [] } }))
}

// The engine beneath: `pieces` text pieces of 40 characters.
function streamOf(on: TestOn, pieces: number, output: number, seen?: string[]) {
  on('turn.step', async function* () {
    for (let i = 0; i < pieces; i++) {
      yield { kind: 'text', index: 0, text: 'x'.repeat(40) } as const
      seen?.push(`piece ${i}`)
    }
    yield { kind: 'stop', stopReason: 'end_turn', usage: usage(output) } as const

    return { turnId: 't1', index: 0, answer: 'x', toolUses: [], stopReason: 'end_turn', usage: usage(output) } as const
  })
}

async function drain(stream: AsyncIterable<unknown> & { result: Promise<unknown> }) {
  const chunks: unknown[] = []
  for await (const c of stream) chunks.push(c)

  await stream.result

  return { chunks }
}

test('a finished request records its exact output speed, on every surface', async ($, on) => {
  tickingClock(on)
  streamOf(on, 30, 500)

  const { chunks } = await drain($.turn.step(STEP))
  // Every piece passes through untouched.
  expect(chunks.length).toBe(31)
  expect(chunks[30]).toEqual({ kind: 'stop', stopReason: 'end_turn', usage: usage(500) })

  for (const surface of ['terminal', 'desktop', 'vscode', 'mobile'] as const) {
    const ui = await $.ui.mount({ ...BAND, surface })
    const row = await ui.find({ type: 'Text', text: /tok\/s/ })
    expect(row?.text).toMatch(/ \d+(\.\d)? tok\/s/)
    expect(row?.text).not.toContain('~')
    await ui.unmount()
  }

  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  await ui.press({ key: 'tab-tokens' })
  expect((await ui.find({ type: 'Text', text: /^Tokens\/s/ }))?.text).toBeDefined()
  expect((await ui.find({ type: 'Text', text: /median/ }))?.text).toContain('över 1 anrop')
  await ui.unmount()

  const r = await $.command.run({ command: 'cockpit', args: 'tokens' })
  expect(r.text).toContain('Hastighet: senaste')
})

test('the band shows a live estimate while the response streams', async ($, on) => {
  tickingClock(on)
  const seen: string[] = []
  streamOf(on, 200, 3000, seen)
  // A first request gives the band a figure to stand on.
  await drain($.turn.step(STEP))
  seen.length = 0

  const band = await $.ui.mount({ ...BAND, surface: 'desktop' })
  const stream = $.turn.step(STEP)
  let liveText: string | undefined
  for await (const c of stream) {
    if (liveText === undefined && seen.length >= 150 && (c as { kind: string }).kind === 'text') {
      liveText = (await band.find({ type: 'Text', text: /tok\/s/ }))?.text
    }
  }
  await stream.result
  await band.unmount()

  expect(liveText).toContain('~')

  const ui = await $.ui.mount({ ...BAND, surface: 'desktop' })
  expect((await ui.find({ type: 'Text', text: /tok\/s/ }))?.text).not.toContain('~')
  await ui.unmount()
})

test('a tiny request is not counted', async ($, on) => {
  tickingClock(on)
  streamOf(on, 2, 5)

  await drain($.turn.step(STEP))

  const r = await $.command.run({ command: 'cockpit', args: 'tokens' })
  expect(r.text).toContain('Hastighet: inga anrop mätta än.')
})

test("a subagent's request is not counted", async ($, on) => {
  tickingClock(on)
  streamOf(on, 30, 500)

  await drain($.turn.step({ ...STEP, agentId: 'a1' }))

  const r = await $.command.run({ command: 'cockpit', args: 'tokens' })
  expect(r.text).toContain('Hastighet: inga anrop mätta än.')
})
