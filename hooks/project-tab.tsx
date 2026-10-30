import { atom, read } from 'claude-code'
import type { EngineInterface, RenderInput } from 'claude-code'

import type { Issue, Label, Project, ProjectView } from '../types'
import { NEEDS_YOU, chooseRepo, loadRepoOptions, refreshProject } from './project'

const project = atom({ plugin: 'cockpit', key: 'project' } as const, { kind: 'loading' } as ProjectView, {
  shape: 'project-1',
})
const isRefreshing = atom({ plugin: 'cockpit', key: 'isRefreshing' } as const, false)
const repoOptions = atom({ plugin: 'cockpit', key: 'repoOptions' } as const, null as string[] | null, {
  shape: 'repo-options-1',
})

const AREA = /^area:/i
const TYPE = /^type:/i

function ago(ms: number) {
  const minutes = Math.round(ms / 60_000)
  if (minutes < 1) return 'nyss'
  if (minutes < 60) return `${minutes} min sedan`
  const hours = Math.round(minutes / 60)

  return hours < 48 ? `${hours} h sedan` : `${Math.round(hours / 24)} d sedan`
}

const isWaiting = (i: Issue) => i.labels.some(l => NEEDS_YOU.test(l.name))

function byArea(issues: readonly Issue[]) {
  const groups = new Map<string, Issue[]>()
  for (const issue of issues) {
    const area = issue.labels.find(l => AREA.test(l.name))?.name.replace(AREA, '') ?? 'övrigt'
    groups.set(area, [...(groups.get(area) ?? []), issue])
  }

  return [...groups].sort((a, b) => b[1].length - a[1].length)
}

export async function drawProject($: EngineInterface, e: RenderInput<'Pane'>) {
  const { Box, Button, Link, Text } = $.ui.resolve(e)
  const view = await read($, project)
  const isBusy = await read($, isRefreshing)
  const columns = e.props.bodyColumns ?? 60

  const refresh = (
    <Button
      key="refresh"
      label={isBusy ? 'Hämtar…' : 'Uppdatera'}
      onPress={() => refreshProject($, true)}
    />
  )

  if (view.kind === 'loading') {
    return (
      <Box flexDirection="column" gap={1}>
        <Text dimColor>Hämtar projektet från GitHub…</Text>
        {refresh}
      </Box>
    )
  }
  const options = await read($, repoOptions)
  const picker = (
    <Box flexDirection="column" gap={1}>
      {options === null ? (
        <Button key="pick" label="Välj repo" variant="primary" onPress={() => loadRepoOptions($)} />
      ) : (
        <Box flexDirection="row" gap={1} flexWrap="wrap">
          {options.map(slug => (
            <Button key={`repo-${slug}`} label={slug} onPress={() => chooseRepo($, slug)} />
          ))}
        </Box>
      )}
    </Box>
  )

  if (view.kind === 'no-repo' || view.kind === 'no-github') {
    return (
      <Box flexDirection="column" gap={1}>
        <Text dimColor>
          {view.kind === 'no-repo'
            ? 'Hittade inget git-repo i sessionens mapp.'
            : `Repot har ingen GitHub-remote (${view.remote ?? 'ingen remote'}).`}{' '}
          Välj vilket GitHub-repo den här mappen hör till, så minns cockpit det.
        </Text>
        {picker}
      </Box>
    )
  }

  const p: Project | null = view.kind === 'ready' ? view.project : view.last
  const failure = view.kind === 'error' ? view.message : null
  if (!p) {
    return (
      <Box flexDirection="column" gap={1}>
        <Text color="error">Kunde inte hämta {view.kind === 'error' ? view.repo : 'projektet'}: {failure}</Text>
        {refresh}
      </Box>
    )
  }

  const now = await $.clock.now()
  const tag = (l: Label) => (
    <Text color={`#${l.color}`}>[{l.name.replace(TYPE, '').replace(AREA, '')}]</Text>
  )
  const issueRow = (i: Issue) => (
    <Box flexDirection="row" gap={1}>
      <Link href={i.url} label={`#${i.number}`} />
      <Text wrap="truncate-end">{i.title}</Text>
      {i.labels.filter(l => !AREA.test(l.name)).slice(0, 3).map(tag)}
    </Box>
  )

  const waiting = p.issues.filter(isWaiting)
  const toReview = p.pulls.filter(pr => !pr.isDraft && (pr.isReviewRequested || !pr.isApproved))
  const needsYou = waiting.length + toReview.length + p.adrs.length
  const open = p.milestones.filter(m => m.isOpen).sort((a, b) => a.number - b.number)
  const closedCount = p.milestones.length - open.length
  const barWidth = Math.max(8, Math.min(30, columns - 50))
  const others = p.issues.filter(i => !isWaiting(i))

  return (
    <Box flexDirection="column" gap={1}>
      <Box flexDirection="row" gap={1}>
        <Text weight="semibold">{p.repo}</Text>
        {p.branch && <Text dimColor>på {p.branch}</Text>}
        <Text dimColor>· uppdaterad {ago(now - p.fetchedAt)}</Text>
        {refresh}
        {options === null && <Button key="pick" label="Byt repo" onPress={() => loadRepoOptions($)} />}
      </Box>
      {options !== null && picker}
      {failure && <Text color="error">Senaste hämtningen misslyckades: {failure}</Text>}

      <Box flexDirection="column">
        <Text weight="semibold" color={needsYou > 0 ? 'warning' : undefined}>
          Behöver dig ({needsYou})
        </Text>
        {needsYou === 0 && <Text dimColor>Inget väntar på dig just nu.</Text>}
        {p.adrs.map(a => (
          <Text>
            <Text color="warning">beslut </Text>
            {a.title} <Text dimColor>({a.status})</Text>
          </Text>
        ))}
        {toReview.map(pr => (
          <Box flexDirection="row" gap={1}>
            <Text color="warning">granska</Text>
            <Link href={pr.url} label={`#${pr.number}`} />
            <Text wrap="truncate-end">{pr.title}</Text>
          </Box>
        ))}
        {waiting.map(i => (
          <Box flexDirection="row" gap={1}>
            <Text color="warning">väntar</Text>
            {issueRow(i)}
          </Box>
        ))}
      </Box>

      <Box flexDirection="column">
        <Text weight="semibold">Pågår nu</Text>
        {p.pulls.length === 0 && <Text dimColor>Inga öppna PR:er.</Text>}
        {p.pulls.map(pr => (
          <Box flexDirection="row" gap={1}>
            <Link href={pr.url} label={`#${pr.number}`} />
            <Text wrap="truncate-end">{pr.title}</Text>
            {pr.isDraft && <Text dimColor>[utkast]</Text>}
          </Box>
        ))}
        <Text dimColor>Senast klart:</Text>
        {p.merged.slice(0, 5).map(m => (
          <Box flexDirection="row" gap={1}>
            <Link href={m.url} label={`#${m.number}`} />
            <Text wrap="truncate-end">{m.title}</Text>
            <Text color="success">+{m.additions}</Text>
            <Text color="error">−{m.deletions}</Text>
            <Text dimColor>{ago(now - Date.parse(m.mergedAt))}</Text>
          </Box>
        ))}
      </Box>

      <Box flexDirection="column">
        <Text weight="semibold">
          Milstolpar ({open.length} öppna, {closedCount} klara)
        </Text>
        {open.map(m => {
          const total = m.open + m.closed
          const filled = total > 0 ? Math.round((m.closed / total) * barWidth) : 0
          return (
            <Box flexDirection="row" gap={1}>
              <Text mono color="success">
                {'█'.repeat(filled)}
              </Text>
              <Text mono dimColor>
                {'░'.repeat(barWidth - filled)}
              </Text>
              <Text mono dimColor>
                {`${m.closed}/${total}`.padStart(5)}
              </Text>
              <Text wrap="truncate-end">{m.title}</Text>
            </Box>
          )
        })}
      </Box>

      <Box flexDirection="column">
        <Text weight="semibold">Öppna issues per område ({others.length})</Text>
        {others.length === 0 && <Text dimColor>Inga andra öppna issues.</Text>}
        {byArea(others).flatMap(([area, list]) => [
          <Text dimColor>{area}</Text>,
          ...list.map(issueRow),
        ])}
      </Box>
    </Box>
  )
}
