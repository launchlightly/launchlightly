import { Anchor, Code, Stack, Text } from '@mantine/core';
import { Empty, Panel, useAsync } from '../ui';
import { ago, api } from '../api';

interface Ref { path: string; startingLineNumber: number; lines: string }
interface Repo { name: string; sourceLink: string; hunkUrlTemplate: string; branch: string; head: string; syncTime: number; hunkCount: number; fileCount: number; references: Ref[] }

/** Where a flag appears in code, as reported by ld-find-code-refs. */
export function CodeRefs({ project, flagKey }: { project: string; flagKey: string }) {
  const data = useAsync(() => api<{ repositories: Repo[]; extinctions: { repoName: string; revision: string; message: string; time: number }[] }>(`/code-refs/flags/${project}/${flagKey}`), [project, flagKey]);
  const repos = data.data?.repositories ?? [];
  const hunkLink = (r: Repo, ref: Ref) => r.hunkUrlTemplate
    ? r.hunkUrlTemplate.replace('${sha}', r.head).replace('${filePath}', ref.path).replace('${lineNumber}', String(ref.startingLineNumber)).replace('${branchName}', r.branch)
    : '';
  return (
    <Stack className="rise">
      {repos.length === 0 && <Panel flush><Empty loading={data.loading}>No code references reported yet. Run LaunchDarkly's ld-find-code-refs with --baseUri pointing at this server.</Empty></Panel>}
      {repos.map((r) => (
        <Panel key={r.name} title={r.sourceLink ? <Anchor href={r.sourceLink} target="_blank" rel="noreferrer">{r.name}</Anchor> : r.name} sub={`${r.branch} · ${r.fileCount} files, ${r.hunkCount} places · scanned ${ago(r.syncTime)}`}>
          {r.references.map((ref, i) => (
            <div key={i}>
              <Text size="sm" className="mono">{hunkLink(r, ref) ? <Anchor href={hunkLink(r, ref)} target="_blank" rel="noreferrer">{ref.path}:{ref.startingLineNumber}</Anchor> : `${ref.path}:${ref.startingLineNumber}`}</Text>
              <Code block>{ref.lines}</Code>
            </div>
          ))}
        </Panel>
      ))}
      {(data.data?.extinctions.length ?? 0) > 0 && <Panel title="Removed from code">
        {data.data!.extinctions.map((x, i) => <Text key={i} size="sm">{x.repoName} @ <span className="mono">{x.revision.slice(0, 8)}</span>: {x.message.trim()} <Text span c="dimmed">{ago(x.time)}</Text></Text>)}
      </Panel>}
    </Stack>
  );
}
