import { atom, read, update } from 'claude-code'
import type { On } from 'claude-code'

import type { Tab } from '../types'
import { refreshProject } from './project'
import { drawExplain, startExplain } from './explain'
import { drawProject } from './project-tab'
import { openCockpit } from './shared'
import { drawTokens, tokensReport } from './tokens'

// Each file that reads a value names its own reference; the scan lists them.
const tab = atom({ plugin: 'cockpit', key: 'tab' } as const, 'projekt' as Tab)

const TABS: { id: Tab; label: string }[] = [
  { id: 'projekt', label: 'Projekt' },
  { id: 'forklara', label: 'Förklara' },
  { id: 'tokens', label: 'Tokens' },
]

export function registerPane(on: On) {
  on('session.start', async ($, e, next) => {
    await $.command.register({
      name: 'cockpit',
      description: 'Öppna cockpit: projektet, förklaringar (/cockpit förklara) och tokens (/cockpit tokens)',
    })
    await startExplain($)

    return next(e)
  })

  // `/cockpit` opens the Projekt tab, `/cockpit tokens` the Tokens tab; where
  // no pane can be placed, the Tokens report comes back as text.
  on('command.run', { command: 'cockpit' }, async ($, e) => {
    const to: Tab = /^\s*tok/i.test(e.args) ? 'tokens' : /^\s*f[öo]r/i.test(e.args) ? 'forklara' : 'projekt'
    const { isPlaced } = await openCockpit($, to)
    if (to === 'projekt') await refreshProject($)
    if (isPlaced) return { text: 'Cockpit är öppen i panelen.' }

    return { text: await tokensReport($) }
  }).catch(() => ({ text: 'Cockpit kunde inte öppnas just nu.' }))

  on('ui.render', { component: 'Pane', requestId: 'cockpit' }, async ($, e) => {
    const { Box, Button } = $.ui.resolve(e)
    const current = await read($, tab)
    const body =
      current === 'tokens'
        ? await drawTokens($, e)
        : current === 'forklara'
          ? await drawExplain($, e)
          : await drawProject($, e)

    return (
      <Box flexDirection="column" gap={1}>
        <Box flexDirection="row" gap={1}>
          {TABS.map(t => (
            <Button
              key={`tab-${t.id}`}
              label={t.label}
              variant={t.id === current ? 'primary' : 'secondary'}
              onPress={async () => {
                await update($, tab, () => t.id)
                if (t.id === 'projekt') await refreshProject($)
              }}
            />
          ))}
        </Box>
        {body}
      </Box>
    )
  })
}
