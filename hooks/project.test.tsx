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

const GITHUB: Record<string, unknown> = {
  milestones: [
    { number: 5, title: 'M5: Release', state: 'open', open_issues: 2, closed_issues: 18 },
    { number: 1, title: 'M1: Start', state: 'closed', open_issues: 0, closed_issues: 11 },
  ],
  issues: [
    {
      number: 12,
      title: 'Make the nightly check less flaky',
      url: 'https://github.com/example/demo/issues/12',
      labels: [{ name: 'blocked', color: 'b60205' }, { name: 'area:evals', color: '1d76db' }],
      milestone: null,
    },
    {
      number: 34,
      title: 'Add a search box to the list view',
      url: 'https://github.com/example/demo/issues/34',
      labels: [{ name: 'type:feature', color: '0e8a16' }, { name: 'area:agent', color: '0052cc' }],
      milestone: null,
    },
  ],
  open: [],
  merged: [
    {
      number: 41,
      title: 'Fix sorting when two items share a date',
      url: 'https://github.com/example/demo/pull/41',
      mergedAt: '2026-10-30T08:00:00Z',
      additions: 2,
      deletions: 1,
    },
  ],
  review: [],
  repos: [{ nameWithOwner: 'example/demo' }, { nameWithOwner: 'example/other' }],
}

const WSL = String.raw`\\wsl.localhost\Ubuntu\home\dev\repos\demo`
// The engine hands paths over in the host's own spelling (backslashes here).
const slashed = (path: unknown) => String(path).split('\\').join('/')

// Stands for the engine and the host: gh and git answer from GITHUB. `found`
// says how the repository shows: the engine sees it, only its .git folder does
// (a WSL share that Windows git refuses), or nothing does.
function host(
  on: Parameters<Parameters<typeof test>[1]>[1],
  options: { failure?: string; found?: 'engine' | 'files' | 'none' } = {},
) {
  const { failure, found = 'engine' } = options
  const stored: Record<string, unknown> = {}
  const ran: string[][] = []
  on('session.repo', () => ({
    value:
      found === 'engine'
        ? { root: '/repo', remote: 'https://github.com/example/demo.git', internal: false, name: null }
        : null,
  }))
  on('session.cwd', () => ({ value: found === 'engine' ? '/repo' : WSL }))
  on('store.get', (_, e) => ({ value: stored[String(e.key)] }))
  on('store.set', (_, e) => {
    stored[String(e.key)] = e.value
    return { value: undefined }
  })
  on('clock.now', () => ({ value: Date.parse('2026-10-30T10:00:00Z') }))
  on('ui.open', () => ({ value: { isPlaced: true } }))
  on('fs.exists', (_, e) => {
    const path = slashed(e.path)
    const hasGit = found === 'files' && (path.endsWith('repos/demo/.git') || path.endsWith('repos/demo/.git/HEAD'))
    return { value: hasGit || path.endsWith('docs/adr') }
  })
  on('fs.list', () => ({
    value: [
      { name: '0001-use-sqlite.md', kind: 'file', size: 1, mtimeMs: 0, isLink: false },
      { name: '0002-a-new-idea.md', kind: 'file', size: 1, mtimeMs: 0, isLink: false },
      { name: 'index.md', kind: 'file', size: 1, mtimeMs: 0, isLink: false },
    ],
  }))
  on('fs.read', (_, e) => {
    const path = slashed(e.path)
    if (path.endsWith('.git/HEAD')) return { value: 'ref: refs/heads/feature/demo\n' }
    if (path.endsWith('.git/config')) {
      return { value: '[remote "origin"]\n\turl = https://github.com/example/demo.git\n' }
    }
    return {
      value: path.includes('0002')
        ? '# 0002. Ett nytt beslut\n\nStatus: proposed (2026-10-30)\n'
        : '# 0001. Use SQLite\n\nStatus: accepted (2026-10-29)\n',
    }
  })
  on('process.run', (_, e) => {
    const argv = e.argv as string[]
    ran.push(argv)
    const answer = (stdout: unknown) => ({
      value: { exitCode: 0, stdout: JSON.stringify(stdout), stderr: '', isStdoutTruncated: false, isStderrTruncated: false },
    })
    if (argv[0] === 'git') {
      return { value: { exitCode: 0, stdout: 'main\n', stderr: '', isStdoutTruncated: false, isStderrTruncated: false } }
    }
    if (failure) {
      return { value: { exitCode: 1, stdout: '', stderr: failure, isStdoutTruncated: false, isStderrTruncated: false } }
    }
    if (argv[1] === 'repo') return answer(GITHUB.repos)
    if (argv[1] === 'api') return answer(GITHUB.milestones)
    if (argv[1] === 'issue') return answer(GITHUB.issues)
    if (argv.includes('--search')) return answer(GITHUB.review)
    return answer(argv.includes('merged') ? GITHUB.merged : GITHUB.open)
  })

  return { stored, ran }
}

test('the Projekt tab shows what needs you, milestones and issues, on every surface', async ($, on) => {
  host(on)

  await $.command.run({ command: 'cockpit', args: '' })

  for (const surface of ['terminal', 'desktop', 'vscode', 'mobile'] as const) {
    const ui = await $.ui.mount({ ...PANE, surface })
    expect((await ui.find({ type: 'Text', text: /example\/demo/ }))?.text).toBeDefined()
    expect((await ui.find({ type: 'Text', text: /Behöver dig/ }))?.text).toContain('(2)')
    expect((await ui.find({ type: 'Text', text: /Ett nytt beslut/ }))?.text).toContain('proposed')
    expect((await ui.find({ type: 'Text', text: /nightly check/ }))?.text).toBeDefined()
    expect((await ui.find({ type: 'Text', text: /M5: Release/ }))?.text).toBeDefined()
    expect((await ui.find({ type: 'Text', text: /1 klara/ }))?.text).toContain('1 öppna')
    expect((await ui.find({ type: 'Text', text: /search box to the list/ }))?.text).toBeDefined()
    await ui.unmount()
  }
})

test('a failing gh says why', async ($, on) => {
  host(on, { failure: 'gh: To get started with GitHub CLI, please run: gh auth login' })

  await $.command.run({ command: 'cockpit', args: '' })

  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  expect((await ui.find({ type: 'Text', text: /Kunde inte hämta/ }))?.text).toContain('gh auth login')
  await ui.unmount()
})

test('a repo on a WSL share is read from its .git folder', async ($, on) => {
  const { ran } = host(on, { found: 'files' })

  await $.command.run({ command: 'cockpit', args: '' })

  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  expect((await ui.find({ type: 'Text', text: /^example\/demo$/ }))?.text).toBeDefined()
  expect((await ui.find({ type: 'Text', text: /feature\/demo/ }))?.text).toBe('på feature/demo')
  expect(ran.some(argv => argv[0] === 'git')).toBe(false)
  await ui.unmount()
})

test('with no repo found, the person picks one and cockpit keeps it', async ($, on) => {
  const { stored } = host(on, { found: 'none' })

  await $.command.run({ command: 'cockpit', args: '' })

  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  expect((await ui.find({ type: 'Text', text: /Hittade inget git-repo/ }))?.text).toBeDefined()
  await ui.press({ key: 'pick' })
  await ui.press({ key: 'repo-example/demo' })
  expect(Object.values(stored)).toContain('example/demo')
  expect((await ui.find({ type: 'Text', text: /M5: Release/ }))?.text).toBeDefined()
  await ui.unmount()
})
