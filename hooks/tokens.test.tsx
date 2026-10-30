import { expect, test } from 'claude-code/testing'

const BAND = {
  plugin: 'cockpit',
  component: 'AbovePrompt',
  props: { hasSurvey: false, isWorking: false, maxRows: 10, bodyColumns: 120 },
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

const BREAKDOWN = {
  categories: [
    { name: 'Messages', tokens: 75_000, kind: 'used' },
    { name: 'System tools', tokens: 36_000, kind: 'used' },
    { name: 'MCP tools', tokens: 20_000, kind: 'used' },
    { name: 'Skills', tokens: 10_000, kind: 'used' },
    { name: 'Free space', tokens: 800_000, kind: 'free' },
  ],
  skills: {
    totalSkills: 92,
    includedSkills: 92,
    tokens: 10_000,
    skillFrontmatter: [
      { name: 'pdf', source: 'plugin', pluginName: 'anthropic-skills', tokens: 4_000 },
      { name: 'modernize', source: 'plugin', pluginName: 'code-modernization', tokens: 2_000 },
    ],
  },
  mcpTools: [{ name: 'mcp__Claude_Browser__navigate', serverName: 'Claude_Browser', tokens: 11_000, isLoaded: true }],
  memoryFiles: [],
  agents: [],
}

const USAGE = {
  startedAt: 0,
  context: { tokens: 130_000, window: 200_000, percent: 65, breakdown: BREAKDOWN },
  rateLimits: [],
}

const TURN = {
  answer: 'done',
  durationMs: 1000,
  isAborted: false,
  turnId: 't1',
  reason: 'answer',
  usage: {
    model: 'claude-opus-5-5',
    input_tokens: 500,
    output_tokens: 800,
    cache_read_input_tokens: 10_000,
    cache_creation_input_tokens: 120_000,
  },
} as const

test('a big tool result warns in the band, on every surface', async ($, on) => {
  // Nothing sits beneath the plugin: each hook here stands for the engine.
  on('tool.call', () => ({ result: {}, text: 'x'.repeat(60_000) }))
  on('ui.toast', () => ({ value: undefined }))
  on('clock.now', () => ({ value: 1 }))

  await $.tool.call({ tool: 'Bash', command: 'cat huge.log' })

  for (const surface of ['terminal', 'desktop', 'vscode', 'mobile'] as const) {
    const ui = await $.ui.mount({ ...BAND, surface })
    const row = await ui.find({ type: 'Text', text: /gav/ })
    expect(row?.text).toContain('cat huge.log')
    expect(row?.text).toContain('15k tokens')
    await ui.unmount()
  }
})

test('a third read of the same file warns', async ($, on) => {
  on('tool.call', () => ({ result: {}, text: 'y'.repeat(12_000) }))
  on('ui.toast', () => ({ value: undefined }))
  on('clock.now', () => ({ value: 1 }))

  for (let i = 0; i < 3; i++) await $.tool.call({ tool: 'Read', file_path: '/repo/big.ts' })

  const ui = await $.ui.mount({ ...BAND, surface: 'desktop' })
  expect((await ui.find({ type: 'Text', text: /lästs 3 gånger/ }))?.text).toContain('/repo/big.ts')
  await ui.unmount()
})

test('a full context and a cache rewrite warn after the turn', async ($, on) => {
  on('session.usage', () => ({ value: USAGE }))
  on('turn.complete', (_, e) => ({ text: e.answer, usage: e.usage }))
  on('ui.toast', () => ({ value: undefined }))
  on('clock.now', () => ({ value: 1 }))

  await $.turn.complete(TURN)

  const ui = await $.ui.mount({ ...BAND, surface: 'desktop' })
  const row = await ui.find({ type: 'Text', text: /Kontext 65%/ })
  expect(row?.text).toContain('8% från cache')
  expect(row?.text).toContain('kontexten är 65% full')
  await ui.unmount()
})

test('the map draws color-coded lanes, on every surface', async ($, on) => {
  on('session.usage', () => ({ value: USAGE }))
  on('turn.complete', (_, e) => ({ text: e.answer, usage: e.usage }))
  on('ui.toast', () => ({ value: undefined }))
  on('clock.now', () => ({ value: 1 }))

  await $.turn.complete(TURN)

  for (const surface of ['terminal', 'desktop', 'vscode', 'mobile'] as const) {
    const ui = await $.ui.mount({ ...PANE, surface })
    await ui.press({ key: 'tab-tokens' })
    expect((await ui.find({ type: 'Text', text: /Kontextfönstret/ }))?.text).toContain('130k av 200k')
    expect((await ui.find({ type: 'Text', text: /^Messages/ }))?.text).toBeDefined()
    expect((await ui.find({ type: 'Text', text: /└ anthropic-skills/ }))?.text).toBeDefined()
    expect((await ui.find({ type: 'Text', text: /Claude_Browser/ }))?.text).toBeDefined()
    expect((await ui.find({ type: 'Text', text: /^Cache skriven/ }))?.text).toBeDefined()
    expect((await ui.find({ type: 'Text', text: /⚠/ }))?.text).toBeDefined()
    await ui.unmount()
  }
})

test('the map waits for its first measurement', async ($, on) => {
  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  await ui.press({ key: 'tab-tokens' })
  expect((await ui.find({ type: 'Text', text: /Ingen mätning/ }))?.text).toBeDefined()
  await ui.unmount()
})

test('the band is one row; the last check is in the Tokens report', async ($, on) => {
  on('session.usage', () => ({ value: { startedAt: 0, context: { tokens: 20_000, window: 1_000_000, percent: 2 }, rateLimits: [] } }))
  on('prompt.submit', (_, e) => ({ text: e.text }))
  on('clock.now', () => ({ value: 1 }))
  on('ui.open', () => ({ value: { isPlaced: false } }))

  await $.prompt.submit({ text: 'vad är linux DE egentligen?', asUser: true })

  for (const surface of ['terminal', 'desktop'] as const) {
    const ui = await $.ui.mount({ ...BAND, surface })
    expect(await ui.find({ type: 'Text', text: /Senaste prompt/ })).toBeUndefined()
    await ui.unmount()
  }
  const r = await $.command.run({ command: 'cockpit', args: 'tokens' })
  expect(r.text).toContain('under 60k')
})
