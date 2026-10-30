import { atom, update } from 'claude-code'
import type { EngineInterface } from 'claude-code'

import type { Tab } from '../types'

export const PANE = 'cockpit'
export const PANE_TITLE = 'Cockpit'

export const tab = atom({ plugin: 'cockpit', key: 'tab' } as const, 'projekt' as Tab)

export async function openCockpit($: EngineInterface, to?: Tab) {
  if (to) await update($, tab, () => to)

  return $.ui.open({ id: PANE, title: PANE_TITLE })
}

export const k = (n: number) => (n >= 1000 ? `${Math.round(n / 1000)}k` : `${n}`)
