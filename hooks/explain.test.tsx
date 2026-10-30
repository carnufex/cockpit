import { expect, test } from 'claude-code/testing'

const PANE = {
  plugin: 'cockpit',
  component: 'Pane',
  requestId: 'cockpit',
  props: {
    title: 'Cockpit',
    isFocused: false,
    bodyColumns: 100,
    placement: 'dock',
    scroll: { offset: 0, bodyRows: 60 },
    view: {},
  },
} as const

const SVG =
  '<svg viewBox="0 0 200 100" xmlns="http://www.w3.org/2000/svg"><rect width="200" height="100" fill="#1e293b"/>' +
  '<circle r="4" fill="#38bdf8"><animateMotion dur="2s" repeatCount="indefinite" path="M10,50 L190,50"/></circle></svg>'

const EXPLAINER = {
  tool: 'mcp__cockpit__show_explainer',
  title: 'Sessionsvakten',
  summary: 'Varje prompt bedöms innan den når modellen.',
  svg: SVG,
  steps: ['Prompten skickas', 'Haiku bedömer överlappet', 'Du väljer'],
} as const

function host(on: Parameters<Parameters<typeof test>[1]>[1], withOpen = true) {
  const stored: Record<string, unknown> = {}
  on('store.get', (_, e) => ({ value: stored[String(e.key)] }))
  on('store.set', (_, e) => {
    stored[String(e.key)] = e.value
    return { value: undefined }
  })
  on('clock.now', () => ({ value: 1_000 }))
  on('session.repo', () => ({ value: null }))
  if (withOpen) on('ui.open', () => ({ value: { isPlaced: true } }))

  return stored
}

test('an explainer from Claude opens the Förklara tab with its animation', async ($, on) => {
  const stored = host(on)

  const r = await $.tool.call(EXPLAINER as never)

  expect(r.deny).toBeUndefined()
  expect(String(r.result)).toContain('Sessionsvakten')
  expect((stored.explainers as unknown[]).length).toBe(1)

  for (const surface of ['desktop', 'vscode', 'mobile'] as const) {
    const ui = await $.ui.mount({ ...PANE, surface })
    expect([surface, (await ui.find({ type: 'Text', text: /^Sessionsvakten$/ }))?.text]).toEqual([surface, 'Sessionsvakten'])
    expect([surface, (await ui.find({ type: 'Svg' })) !== undefined]).toEqual([surface, true])
    expect([surface, (await ui.find({ type: 'Text', text: /Haiku bedömer/ }))?.text]).toEqual([surface, '2. Haiku bedömer överlappet'])
    await ui.unmount()
  }

  // A terminal has no Svg: the steps stand in for it.
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  expect((await ui.find({ type: 'Text', text: /visas i desktop-appen/ }))?.text).toBeDefined()
  expect((await ui.find({ type: 'Text', text: /Du väljer/ }))?.text).toBeDefined()
  await ui.unmount()
})

test('an svg with a script is refused, with the reason', async ($, on) => {
  host(on)

  const r = await $.tool.call({ ...EXPLAINER, svg: '<svg><script>alert(1)</script></svg>' } as never)

  expect(r.deny).toContain('<script>')
})

test('the tab offers a new explainer when there is none', async ($, on) => {
  host(on)
  const filled: string[] = []
  on('prompt.fill', (_, e) => {
    filled.push(e.text)
    return { isFilled: true }
  })

  await $.command.run({ command: 'cockpit', args: 'förklara' })
  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  expect((await ui.find({ type: 'Text', text: /Inga förklaringar än/ }))?.text).toBeDefined()
  await ui.press({ key: 'ask' })
  expect(filled[0]).toContain('Förklara med en animation i cockpit')
  await ui.unmount()
})

test('an svg with a viewBox alone is drawn at its own size', async ($, on) => {
  host(on)

  await $.tool.call(EXPLAINER as never)

  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  const drawn = await ui.find({ type: 'Svg' })
  expect(String((drawn as { props?: { source?: string } } | undefined)?.props?.source)).toContain(
    '<svg width="200" height="100" viewBox="0 0 200 100"',
  )
  await ui.unmount()
})

test('the animation gets the pane width, and Helskärm shows it alone', async ($, on) => {
  host(on, false)
  const opened: string[] = []
  on('ui.open', (_, e) => {
    opened.push(String(e.id))
    return { value: { isPlaced: true } }
  })

  await $.tool.call(EXPLAINER as never)

  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  const drawn = (await ui.find({ type: 'Svg' })) as { props?: { width?: number; height?: number } } | undefined
  expect(drawn?.props?.width).toBe(800)
  expect(drawn?.props?.height).toBe(400)
  await ui.press({ key: 'view' })
  expect(opened).toContain('cockpit-view')
  await ui.unmount()

  const view = await $.ui.mount({ ...PANE, requestId: 'cockpit-view', props: { ...PANE.props, bodyColumns: 200 } , surface: 'desktop' })
  const big = (await view.find({ type: 'Svg' })) as { props?: { width?: number } } | undefined
  expect(big?.props?.width).toBe(1600)
  expect((await view.find({ type: 'Text', text: /Esc stänger/ }))?.text).toBeDefined()
  await view.unmount()
})
