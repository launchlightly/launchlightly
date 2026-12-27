import { ago, api } from '../api';
import { useAsync } from '../ui';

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
    <div className="stack">
      {repos.length === 0 && <div className="card empty">No code references reported yet. Run LaunchDarkly's ld-find-code-refs with --baseUri pointing at this server.</div>}
      {repos.map((r) => (
        <div className="card stack" key={r.name}>
          <div className="spread"><b>{r.sourceLink ? <a href={r.sourceLink} target="_blank" rel="noreferrer">{r.name}</a> : r.name}</b>
            <span className="muted small">{r.branch} · {r.fileCount} files, {r.hunkCount} places · scanned {ago(r.syncTime)}</span></div>
          {r.references.map((ref, i) => (
            <div key={i} className="stack small">
              <div className="mono">{hunkLink(r, ref) ? <a href={hunkLink(r, ref)} target="_blank" rel="noreferrer">{ref.path}:{ref.startingLineNumber}</a> : `${ref.path}:${ref.startingLineNumber}`}</div>
              <pre className="code">{ref.lines}</pre>
            </div>
          ))}
        </div>
      ))}
      {(data.data?.extinctions.length ?? 0) > 0 && <div className="card stack"><b>Removed from code</b>
        {data.data!.extinctions.map((x, i) => <div key={i} className="small">{x.repoName} @ <span className="mono">{x.revision.slice(0, 8)}</span>: {x.message.trim()} <span className="muted">{ago(x.time)}</span></div>)}
      </div>}
    </div>
  );
}
