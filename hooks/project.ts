import { atom, read, update } from 'claude-code'
import type { EngineInterface } from 'claude-code'

import type { Adr, Issue, Merged, Milestone, Project, ProjectView, Pull } from '../types'

// Change a tag when the fields change: it declines what an earlier version
// stored, which outlives a reload.
const project = atom({ plugin: 'cockpit', key: 'project' } as const, { kind: 'loading' } as ProjectView, {
  shape: 'project-1',
})
const isRefreshing = atom({ plugin: 'cockpit', key: 'isRefreshing' } as const, false)
const repoOptions = atom({ plugin: 'cockpit', key: 'repoOptions' } as const, null as string[] | null, {
  shape: 'repo-options-1',
})

// Older than this, opening the cockpit fetches again.
export const STALE_MS = 5 * 60_000
const ADR_DIRS = ['docs/adr', 'doc/adr', 'adr', 'docs/decisions']
const ADR_READS = 30
// An issue with one of these labels waits on the owner.
export const NEEDS_YOU = /^(blocked|question|decision|needs[-:].*|owner.*|waiting.*)$/i
const SETTLED = /^(accepted|superseded|rejected|deprecated|done|implemented)/i

export function slugOf(remote: string | null) {
  const m = remote?.match(/github\.com[:/]([^/]+)\/([^/]+?)(?:\.git)?\/?$/)

  return m ? `${m[1]}/${m[2]}` : null
}

const storeKey = (slug: string) => `project:${slug}`
const choiceKey = (cwd: string) => `repo-for:${cwd}`

type FoundRepo = { root: string; remote: string | null; branch: string }

const parentOf = (dir: string) => dir.replace(/[\\/][^\\/]+[\\/]?$/, '')
const join = (dir: string, name: string) => `${dir}${dir.includes('\\') ? '\\' : '/'}${name}`

// Windows git refuses a repository on a WSL share ("dubious ownership"), and
// the engine then reports none; the .git folder itself still says which it is.
export async function repoFromFiles($: EngineInterface, start: string): Promise<FoundRepo | null> {
  let dir = start
  for (let depth = 0; depth < 10 && dir; depth++) {
    const dotGit = join(dir, '.git')
    if (await $.fs.exists(dotGit)) {
      let gitDir = dotGit
      let commonDir = dotGit
      if (!(await $.fs.exists(join(dotGit, 'HEAD')))) {
        // A worktree's .git is a file naming its folder, a Linux path on a WSL share.
        const pointer = String(await $.fs.read(dotGit)).match(/gitdir:\s*(.+)/)?.[1]?.trim() ?? ''
        const share = dir.match(/^(\\\\[^\\]+\\[^\\]+)\\/)?.[1]
        gitDir = pointer.startsWith('/') && share ? share + pointer.replace(/\//g, '\\') : pointer
        commonDir = gitDir.replace(/[\\/]worktrees[\\/][^\\/]+$/, '')
      }
      const head = String(await $.fs.read(join(gitDir, 'HEAD')).catch(() => ''))
      const config = String(await $.fs.read(join(commonDir, 'config')).catch(() => ''))

      return {
        root: dir,
        remote: config.match(/\[remote "origin"\][^[]*?url\s*=\s*(\S+)/)?.[1] ?? null,
        branch: head.match(/ref:\s*refs\/heads\/(.+)/)?.[1]?.trim() ?? '',
      }
    }
    const parent = parentOf(dir)
    if (parent === dir) break
    dir = parent
  }

  return null
}

// The repository the person picked for this session's folder, where none was found.
export async function chooseRepo($: EngineInterface, slug: string) {
  await $.store.set(choiceKey(await $.session.cwd()), slug)
  await update($, repoOptions, () => null)
  await refreshProject($, true)
}

export async function loadRepoOptions($: EngineInterface) {
  const listed = (await gh($, ['repo', 'list', '--limit', '15', '--json', 'nameWithOwner'])) as {
    nameWithOwner: string
  }[]
  await update($, repoOptions, () => listed.map(r => r.nameWithOwner))
}

async function gh($: EngineInterface, args: string[]) {
  const ran = await $.process.run(['gh', ...args], { timeoutMs: 30_000 })
  if (ran.exitCode !== 0) {
    throw new Error(ran.stderr.trim().split('\n')[0] || `gh ${args.slice(0, 2).join(' ')} misslyckades`)
  }

  return JSON.parse(ran.stdout) as unknown
}

type RawLabel = { name: string; color: string }
type RawIssue = {
  number: number
  title: string
  url: string
  labels: RawLabel[]
  milestone: { title: string } | null
}
type RawMilestone = { number: number; title: string; state: string; open_issues: number; closed_issues: number }
type RawPull = {
  number: number
  title: string
  url: string
  isDraft: boolean
  reviewDecision: string
  headRefName: string
}
type RawMerged = Merged

async function readAdrs($: EngineInterface, root: string): Promise<Adr[]> {
  for (const dir of ADR_DIRS) {
    const path = `${root}/${dir}`
    if (!(await $.fs.exists(path))) continue

    const files = (await $.fs.list(path))
      .filter(f => f.kind === 'file' && /\.md$/i.test(f.name) && !/^(index|readme|template)/i.test(f.name))
      .map(f => f.name)
      .sort()
      .slice(-ADR_READS)
    const adrs: Adr[] = []
    for (const file of files) {
      const text = String(await $.fs.read(`${path}/${file}`)).slice(0, 1500)
      const status = text.match(/^\s*(?:[-*]\s*)?\**status\**\s*:\s*\**\s*([^\n.(]+)/im)?.[1]?.trim() ?? ''
      if (status && !SETTLED.test(status)) {
        const title = text.match(/^#\s+(.+)$/m)?.[1]?.trim() ?? file
        adrs.push({ file: `${dir}/${file}`, title, status })
      }
    }

    return adrs
  }

  return []
}

export async function fetchProject($: EngineInterface, slug: string, root: string, knownBranch = ''): Promise<Project> {
  const [milestones, issues, pulls, merged, reviewMe, branch, adrs] = await Promise.all([
    gh($, ['api', `repos/${slug}/milestones?state=all&per_page=100`]) as Promise<RawMilestone[]>,
    gh($, [
      'issue', 'list', '-R', slug, '--state', 'open', '--limit', '200',
      '--json', 'number,title,url,labels,milestone',
    ]) as Promise<RawIssue[]>,
    gh($, [
      'pr', 'list', '-R', slug, '--state', 'open', '--limit', '50',
      '--json', 'number,title,url,isDraft,reviewDecision,headRefName',
    ]) as Promise<RawPull[]>,
    gh($, [
      'pr', 'list', '-R', slug, '--state', 'merged', '--limit', '8',
      '--json', 'number,title,url,mergedAt,additions,deletions',
    ]) as Promise<RawMerged[]>,
    gh($, ['pr', 'list', '-R', slug, '--search', 'review-requested:@me', '--json', 'number']) as Promise<
      { number: number }[]
    >,
    knownBranch ||
      $.process
        .run(['git', 'rev-parse', '--abbrev-ref', 'HEAD'], { cwd: root })
        .then(r => (r.exitCode === 0 ? r.stdout.trim() : ''))
        .catch(() => ''),
    readAdrs($, root).catch(() => []),
  ])
  const asked = new Set(reviewMe.map(p => p.number))

  return {
    repo: slug,
    branch,
    fetchedAt: await $.clock.now(),
    milestones: milestones.map(
      (m): Milestone => ({
        number: m.number,
        title: m.title,
        isOpen: m.state === 'open',
        open: m.open_issues,
        closed: m.closed_issues,
      }),
    ),
    issues: issues.map(
      (i): Issue => ({
        number: i.number,
        title: i.title,
        url: i.url,
        labels: i.labels.map(l => ({ name: l.name, color: l.color })),
        milestone: i.milestone?.title ?? null,
      }),
    ),
    pulls: pulls.map(
      (p): Pull => ({
        number: p.number,
        title: p.title,
        url: p.url,
        isDraft: p.isDraft,
        isReviewRequested: asked.has(p.number),
        isApproved: p.reviewDecision === 'APPROVED',
        branch: p.headRefName,
      }),
    ),
    merged,
    adrs,
  }
}

// Shows what the store kept for this repository at once, then fetches again
// when that is missing or older than `STALE_MS` (or always, with `isForced`).
export async function refreshProject($: EngineInterface, isForced = false) {
  const cwd = await $.session.cwd()
  const known = await $.session.repo()
  const found: FoundRepo | null = known
    ? { root: known.root, remote: known.remote, branch: '' }
    : await repoFromFiles($, cwd).catch(() => null)
  const picked = (await $.store.get(choiceKey(cwd))) as string | undefined
  const slug = picked ?? slugOf(found?.remote ?? null)
  if (!slug) {
    return update($, project, () =>
      (found ? { kind: 'no-github', remote: found.remote } : { kind: 'no-repo' }) as ProjectView,
    )
  }
  const repo = { root: found?.root ?? cwd, branch: found?.branch ?? '' }

  const kept = (await $.store.get(storeKey(slug))) as Project | undefined
  const shown = await read($, project)
  if (kept && (shown.kind === 'loading' || shown.kind === 'no-repo')) {
    await update($, project, () => ({ kind: 'ready', project: kept }) as ProjectView)
  }
  if (!isForced && kept && (await $.clock.now()) - kept.fetchedAt < STALE_MS) return
  if (await read($, isRefreshing)) return

  await update($, isRefreshing, () => true)
  try {
    const fresh = await fetchProject($, slug, repo.root, repo.branch)
    await $.store.set(storeKey(slug), fresh)
    await update($, project, () => ({ kind: 'ready', project: fresh }) as ProjectView)
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    await update($, project, () => ({ kind: 'error', repo: slug, message, last: kept ?? null }) as ProjectView)
  } finally {
    await update($, isRefreshing, () => false)
  }
}
