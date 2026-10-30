import { expect, test } from 'claude-code/testing'

const START_SESSION = 'mcp__ccd_session__start_session'
const UNRELATED = 'Skriv ett bash-skript som rensar gamla docker-images på servern'

const MESSAGES = [
  { role: 'user', text: 'Bygg en mod som varnar för token bloat', toolUses: [] },
  {
    role: 'assistant',
    text: 'Modden token-bloat är klar.',
    toolUses: [{ tool_use_id: 'a', tool: 'Write', input: { file_path: '/mods/token-bloat/hooks/register.tsx' } }],
  },
]

const usage = (tokens: number, percent: number) => ({
  value: { startedAt: 0, context: { tokens, window: 1_000_000, percent }, rateLimits: [] },
})

const verdict = (overlap: string) => ({
  value: {
    isAnswered: true,
    text: JSON.stringify({ overlap, title: 'Rensa docker-images', needs: 'inget' }),
    usage: { input_tokens: 900, output_tokens: 40, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 },
  },
})

// Stands for the engine beneath the plugin; `seen` records what reached it.
function engine(
  on: Parameters<Parameters<typeof test>[1]>[1],
  answer: string,
  overlap: string,
  tokens = 400_000,
  refuseStart?: string,
) {
  const seen = { prompts: [] as string[], started: [] as Record<string, unknown>[], asked: 0, judged: 0, attempts: 0, messages: MESSAGES as unknown[] }
  on('session.usage', () => usage(tokens, Math.round(tokens / 10_000)))
  on('session.cwd', () => ({ value: '/repo' }))
  on('session.messages', () => ({ value: seen.messages }))
  on('model.complete', () => {
    seen.judged += 1
    return verdict(overlap)
  })
  on('tool.list', () => ({ value: [{ name: START_SESSION }] }))
  on('clock.now', () => ({ value: 1 }))
  on('ui.toast', () => ({ value: undefined }))
  on('tool.call', (_, e) => {
    if (e.tool === 'AskUserQuestion') {
      // $.ui.ask is a call of this tool: the person's pick is its answer.
      seen.asked += 1
      return { result: { questions: e.questions, answers: { [e.questions[0].question]: answer } } }
    }
    seen.attempts += 1
    if (refuseStart) return { deny: refuseStart }
    seen.started.push(e as Record<string, unknown>)
    return { result: {} }
  })
  on('prompt.submit', (_, e) => {
    seen.prompts.push(e.text)
    return { text: e.text }
  })

  return seen
}

test('an unrelated task in a big context moves to a new session', async ($, on) => {
  const seen = engine(on, 'Ny session', 'none')

  const r = await $.prompt.submit({ text: UNRELATED, asUser: true })

  expect(r.drop).toContain('Rensa docker-images')
  expect(seen.prompts).toEqual([])
  expect(seen.started[0]?.tool).toBe(START_SESSION)
  expect(seen.started[0]?.prompt).toBe(UNRELATED)
  expect(String(seen.started[0]?.background).length).toBeGreaterThan(80)
})

test('a related task stays without asking', async ($, on) => {
  const seen = engine(on, 'Ny session', 'high')

  await $.prompt.submit({ text: 'Lägg till en färgkodad tidslinje i token-bloat-panelen', asUser: true })

  expect(seen.asked).toBe(0)
  expect(seen.prompts.length).toBe(1)
})

test('a small context is never judged', async ($, on) => {
  const seen = engine(on, 'Ny session', 'none', 20_000)

  await $.prompt.submit({ text: UNRELATED, asUser: true })

  expect(seen.judged).toBe(0)
  expect(seen.prompts.length).toBe(1)
})

test('"Fortsätt här" keeps the prompt and quiets the next ask', async ($, on) => {
  const seen = engine(on, 'Fortsätt här', 'none')

  await $.prompt.submit({ text: UNRELATED, asUser: true })
  await $.prompt.submit({ text: `${UNRELATED} och loggar`, asUser: true })

  expect(seen.asked).toBe(1)
  expect(seen.prompts.length).toBe(2)
  expect(seen.started.length).toBe(0)
})

test('a refused start puts the request back in the box for the person to send', async ($, on) => {
  const seen = engine(on, 'Ny session', 'none', 400_000, 'not allowed from a plugin')
  const filled: string[] = []
  on('prompt.fill', (_, e) => {
    filled.push(e.text)
    return { isFilled: true }
  })

  const r = await $.prompt.submit({ text: UNRELATED, asUser: true })

  expect(r.drop).toContain('not allowed from a plugin')
  expect(seen.prompts).toEqual([])
  expect(filled[0]).toContain(UNRELATED)

  // Sending that text goes through, unasked.
  await $.prompt.submit({ text: filled[0], asUser: true })
  expect(seen.prompts).toEqual([filled[0]])

  // Once refused, the mod goes straight to the box.
  await $.prompt.submit({ text: `${UNRELATED} en gång till`, asUser: true })
  expect(seen.attempts).toBe(1)
  expect(filled.length).toBe(2)
})

test('a short new question is judged, a short answer is not', async ($, on) => {
  const seen = engine(on, 'Fortsätt här', 'none')

  await $.prompt.submit({ text: 'ja, kör på det', asUser: true })
  expect(seen.judged).toBe(0)

  await $.prompt.submit({ text: 'vad är medivia?', asUser: true })
  expect(seen.judged).toBe(1)
  expect(seen.asked).toBe(1)
})

test('an app event in the prompt is never judged', async ($, on) => {
  const seen = engine(on, 'Ny session', 'none')

  await $.prompt.submit({
    text: '<side-sessions-event>None of the sessions you started is working now.</side-sessions-event>',
    asUser: true,
  })

  expect(seen.judged).toBe(0)
  expect(seen.asked).toBe(0)
  expect(seen.prompts.length).toBe(1)
})

test('a "high" verdict quiets the next check', async ($, on) => {
  const seen = engine(on, 'Ny session', 'high')

  await $.prompt.submit({ text: 'Lägg till en tidslinje i panelen för varningarna', asUser: true })
  await $.prompt.submit({ text: 'Och gör staplarna lite bredare i panelen också', asUser: true })

  expect(seen.judged).toBe(1)
  expect(seen.prompts.length).toBe(2)
})

test('a prompt naming a file the session touched is not judged', async ($, on) => {
  const seen = engine(on, 'Ny session', 'none')

  await $.prompt.submit({ text: 'Fixa felet i register.tsx som du nämnde', asUser: true })

  expect(seen.judged).toBe(0)
  expect(seen.prompts.length).toBe(1)
})

test('each check adds its tokens and time to the report', async ($, on) => {
  engine(on, 'Fortsätt här', 'none')
  on('command.register', () => ({ value: { command: 'cockpit' } }))
  on('ui.open', () => ({ value: { isPlaced: false } }))

  await $.prompt.submit({ text: UNRELATED, asUser: true })
  const r = await $.command.run({ command: 'cockpit', args: 'tokens' })

  expect(r.text).toContain('1 bedömningar')
  expect(r.text).toContain('940 Haiku-tokens')
})

test('a Windows path counts as a touched file', async ($, on) => {
  const seen = engine(on, 'Ny session', 'none')
  seen.messages = [
      { role: 'user', text: 'Ändra i modden', toolUses: [] },
      {
        role: 'assistant',
        text: 'Klart.',
        toolUses: [{ tool_use_id: 'b', tool: 'Edit', input: { file_path: String.raw`C:\Users\dev\mods\hooks\topic.ts` } }],
      },
  ]

  await $.prompt.submit({ text: 'Lägg till en kommentar överst i topic.ts', asUser: true })

  expect(seen.judged).toBe(0)
})
