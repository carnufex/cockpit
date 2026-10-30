import { atom, read, update } from 'claude-code'
import type { EngineInterface, On, RenderInput } from 'claude-code'

import type { Explainer, Tab } from '../types'
import { openCockpit } from './shared'

export const EXPLAIN_TOOL = 'mcp__cockpit__show_explainer'
const STORE_KEY = 'explainers'
const KEPT = 12
// The Svg element takes at most 131072 characters; leave room for the replay mark.
const MAX_SVG = 130_000
export const ASK_PREFIX = 'Förklara med en animation i cockpit: '

// Change a tag when the fields change: it declines what an earlier version
// stored, which outlives a reload.
const explainers = atom({ plugin: 'cockpit', key: 'explainers' } as const, [] as Explainer[], {
  shape: 'explainers-1',
})
const selected = atom({ plugin: 'cockpit', key: 'selected' } as const, null as string | null)
const replay = atom({ plugin: 'cockpit', key: 'replay' } as const, 0)
const tab = atom({ plugin: 'cockpit', key: 'tab' } as const, 'projekt' as Tab)

const DESCRIPTION = [
  "Shows an animated explanation in the Cockpit pane's Förklara tab, beside the chat.",
  'Use it when the person asks to explain, visualize or illustrate something: architecture, data flow,',
  'what a change does, an algorithm, how parts talk to each other.',
  '`svg`: one self-contained <svg> with a viewBox and the same width and height (say viewBox="0 0 800 450"',
  'width="800" height="450"; text at least 14 units); no script, no external references,',
  'under 120000 characters. Animate with SMIL (<animate>, <animateMotion> along a <path>) or CSS',
  '@keyframes in a <style>: reveal the parts stage by stage with staggered begin times, move small dots',
  'along the arrows to show data flowing, mark what is new in a distinct color, and end on the whole',
  'picture (fill="freeze") or loop gently. Label every box and arrow. It is drawn on light and dark',
  'themes: paint a background rect, or use mid-tone fills with text that contrasts on both.',
  "`summary`: two to four sentences in the person's language. `steps`: short captions, one per stage",
  'of the animation, in order; they show under it and stand in for it in a terminal.',
].join(' ')

const SCHEMA = {
  type: 'object',
  properties: {
    title: { type: 'string', description: 'A short name for what is explained.' },
    summary: { type: 'string', description: "Two to four sentences, in the person's language." },
    svg: { type: 'string', description: 'The animated <svg> document.' },
    steps: { type: 'array', items: { type: 'string' }, description: 'One caption per stage, in order.' },
  },
  required: ['title', 'summary', 'svg'],
}

// Checks what the model sent; returns why it cannot be shown, or the explainer.
export function toExplainer(input: Record<string, unknown>, id: string, at: number): Explainer | string {
  const { title, summary, svg, steps } = input
  if (typeof title !== 'string' || !title.trim()) return 'title is missing'
  if (typeof summary !== 'string') return 'summary is missing'
  if (typeof svg !== 'string' || !/^\s*(<\?xml[^>]*>\s*)?<svg[\s>]/i.test(svg)) return 'svg must be one <svg> document'
  if (svg.length > MAX_SVG) return `svg is ${svg.length} characters; keep it under ${MAX_SVG}`
  if (/<script[\s>]/i.test(svg)) return 'svg must not hold a <script>; animate with SMIL or CSS'

  return {
    id,
    title: title.trim().slice(0, 80),
    summary: summary.trim(),
    svg,
    steps: Array.isArray(steps) ? steps.filter((s): s is string => typeof s === 'string').slice(0, 12) : [],
    at,
  }
}

// An <svg> with a viewBox alone is drawn at the browser's default 300×150;
// give its root the viewBox's own size, so it fills the pane's width instead.
export function withSize(svg: string) {
  return svg.replace(/<svg\b[^>]*>/i, root => {
    if (/\swidth\s*=\s*["']?\d+(\.\d+)?(px)?["'\s>]/i.test(root)) return root
    const box = root.match(/viewBox\s*=\s*["']\s*[-\d.]+[\s,]+[-\d.]+[\s,]+([\d.]+)[\s,]+([\d.]+)/i)
    if (!box) return root

    return root
      .replace(/\s(width|height)\s*=\s*("[^"]*"|'[^']*')/gi, '')
      .replace(/^<svg\b/i, `<svg width="${box[1]}" height="${box[2]}"`)
  })
}

// The Svg frame stays at the browser's 300×150 unless told its size, so the
// drawing gets the pane's width in CSS pixels. A column is about 8 of them on
// the desktop (an estimate: the surface does not say).
const PX_PER_COLUMN = 8
const VIEW_PANE = 'cockpit-view'

function fit(svg: string, columns: number, replayMark: number) {
  const source = withSize(svg).replace(/<\/svg>\s*$/i, `<!-- ${replayMark} --></svg>`)
  const size = source.match(/<svg\b[^>]*\swidth="([\d.]+)"[^>]*\sheight="([\d.]+)"/i)
  const ratio = size ? Number(size[2]) / Number(size[1]) : 0.5625
  const width = Math.max(240, Math.round(columns * PX_PER_COLUMN))

  return { source, width, height: Math.round(width * ratio) }
}

function openView($: EngineInterface, title: string) {
  return $.ui.open({ id: VIEW_PANE, title, focus: true, closeOnEscape: true })
}

async function show($: EngineInterface, id: string) {
  await update($, selected, () => id)
  await update($, replay, n => n + 1)
}

async function remove($: EngineInterface, id: string) {
  const list = await update($, explainers, l => l.filter(x => x.id !== id))
  await $.store.set(STORE_KEY, list)
  await update($, selected, current => (current === id ? (list[0]?.id ?? null) : current))
}

// Called from the module's one `session.start` hook (in pane.tsx).
export async function startExplain($: EngineInterface) {
  await $.tool.register({ name: 'show_explainer', description: DESCRIPTION, inputSchema: SCHEMA })
  const kept = (await $.store.get(STORE_KEY)) as Explainer[] | undefined
  if (kept?.length && (await read($, explainers)).length === 0) {
    await update($, explainers, () => kept)
    await update($, selected, () => kept[0].id)
  }
}

export function registerExplain(on: On) {
  on('tool.call', { tool: EXPLAIN_TOOL }, async ($, e) => {
    const at = await $.clock.now()
    const made = toExplainer(e as unknown as Record<string, unknown>, `x${at}`, at)
    if (typeof made === 'string') return { deny: `Cockpit could not show it: ${made}.` }

    const list = await update($, explainers, l => [made, ...l].slice(0, KEPT))
    await $.store.set(STORE_KEY, list)
    await show($, made.id)
    await update($, tab, () => 'forklara' as Tab)
    const { isPlaced } = await openCockpit($)

    return {
      result: isPlaced
        ? `Showing "${made.title}" in the Cockpit pane's Förklara tab.`
        : `Saved "${made.title}" in Cockpit; the pane could not be placed here, so /cockpit opens it later.`,
    }
  }).catch(($, e, next) => (next.called ? next(e) : { deny: 'Cockpit could not show it: its hook failed.' }))

  // The chosen explainer alone, as large as its pane: the Helskärm button opens
  // it, ⤢ on the pane makes it fill the window, Escape closes it.
  on('ui.render', { component: 'Pane', requestId: 'cockpit-view' }, async ($, e) => {
    const ui = $.ui.resolve(e)
    const { Box, Text } = ui
    const list = await read($, explainers)
    const chosen = await read($, selected)
    const current = list.find(x => x.id === chosen) ?? list[0]
    if (!current) return <Text dimColor>Ingen förklaring att visa.</Text>

    const drawn = fit(current.svg, e.props.bodyColumns ?? 100, await read($, replay))

    return (
      <Box flexDirection="column" gap={1}>
        <Text dimColor>Förstora med ⤢ uppe till höger på panelen. Esc stänger.</Text>
        {e.surface !== 'terminal' && 'Svg' in ui ? (
          <ui.Svg
            source={drawn.source}
            alt={`${current.title}: ${current.summary}`}
            width={drawn.width}
            height={drawn.height}
            isInteractive
          />
        ) : (
          <Text dimColor>Animationen visas i desktop-appen.</Text>
        )}
        {current.steps.map((s, i) => (
          <Text>
            <Text dimColor>{`${i + 1}. `}</Text>
            {s}
          </Text>
        ))}
      </Box>
    )
  })
}

export async function drawExplain($: EngineInterface, e: RenderInput<'Pane'>) {
  const ui = $.ui.resolve(e)
  const { Box, Button, Text } = ui
  // The terminal draws no Svg; its steps stand in for the animation there.
  const canAnimate = e.surface !== 'terminal' && 'Svg' in ui
  const list = await read($, explainers)
  const chosen = await read($, selected)
  const current = list.find(x => x.id === chosen) ?? list[0]
  const n = await read($, replay)

  const ask = (
    <Button
      key="ask"
      label="Ny förklaring"
      variant="primary"
      onPress={() => $.prompt.fill({ text: ASK_PREFIX })}
    />
  )

  if (!current) {
    return (
      <Box flexDirection="column" gap={1}>
        <Text dimColor>
          Inga förklaringar än. Be Claude förklara något med en animation, till exempel hur en funktion i
          projektet fungerar eller vad en ändring gör, så visas den här.
        </Text>
        {ask}
      </Box>
    )
  }

  // A mark that changes with each replay makes the surface draw the SVG anew,
  // so its animation starts over.
  const drawn = fit(current.svg, e.props.bodyColumns ?? 60, n)

  return (
    <Box flexDirection="column" gap={1}>
      <Box flexDirection="row" gap={1} flexWrap="wrap">
        {ask}
        {list.map(x => (
          <Button
            key={`show-${x.id}`}
            label={x.title.length > 28 ? `${x.title.slice(0, 27)}…` : x.title}
            variant={x.id === current.id ? 'primary' : 'secondary'}
            onPress={() => show($, x.id)}
          />
        ))}
      </Box>
      <Text weight="semibold" size="heading">
        {current.title}
      </Text>
      {canAnimate && 'Svg' in ui ? (
        <ui.Svg
          source={drawn.source}
          alt={`${current.title}: ${current.summary}`}
          width={drawn.width}
          height={drawn.height}
          isInteractive
        />
      ) : (
        <Text dimColor>Animationen visas i desktop-appen; här är stegen.</Text>
      )}
      <Box flexDirection="row" gap={1}>
        <Button key="view" label="Helskärm" variant="primary" onPress={() => openView($, current.title)} />
        <Button key="replay" label="Spela igen" onPress={() => show($, current.id)} />
        <Button key="remove" label="Ta bort" onPress={() => remove($, current.id)} />
      </Box>
      <Text>{current.summary}</Text>
      {current.steps.length > 0 && (
        <Box flexDirection="column">
          {current.steps.map((s, i) => (
            <Text>
              <Text dimColor>{`${i + 1}. `}</Text>
              {s}
            </Text>
          ))}
        </Box>
      )}
    </Box>
  )
}
