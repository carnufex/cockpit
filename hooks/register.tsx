import type { Register } from 'claude-code'

import { registerExplain } from './explain'
import { registerPane } from './pane'
import { registerTokens } from './tokens'

export const register: Register = on => {
  registerPane(on)
  registerExplain(on)
  registerTokens(on)
}
