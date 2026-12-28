// Contract test for code references with LaunchDarkly's real ld-find-code-refs tool: it
// scans a small git repository, reports to LaunchLightly, and the API shows the references.
// Needs the ld-find-code-refs binary (LD_FIND_CODE_REFS, or on PATH) and git.
import { execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, rmSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { api, call, checker, newProject, S } from '../lib.mjs';

const { check, done } = checker('Code references');
const bin = process.env.LD_FIND_CODE_REFS ?? 'ld-find-code-refs';
const T = await newProject('coderefs');
const P = T.project;
for (const key of ['new-checkout', 'dark-mode', 'unused-flag']) await api(`/flags/${P}`, { key, kind: 'boolean' });
const token = (await api('/tokens', { name: `coderefs ${P}`, role: 'writer' })).token;

const dir = mkdtempSync(join(tmpdir(), 'coderefs-'));
const git = (...a) => execFileSync('git', a, { cwd: dir, stdio: 'pipe' }).toString().trim();
git('init', '-q', '-b', 'main');
git('config', 'user.email', 'test@launchlightly.test');
git('config', 'user.name', 'Test');
mkdirSync(join(dir, 'src'));
writeFileSync(join(dir, 'src/checkout.ts'), `export function render(client) {\n  if (client.variation('new-checkout', ctx, false)) {\n    return 'new';\n  }\n  return client.variation("dark-mode", ctx, false) ? 'dark' : 'old';\n}\n`);
writeFileSync(join(dir, 'src/other.py'), `def theme(client):\n    return client.variation("dark-mode", ctx, False)\n`);
git('add', '.');
git('commit', '-q', '-m', 'first');

const run = () => execFileSync(bin, ['--accessToken', token, '--projKey', P, '--repoName', `sample-${P}`, '--dir', dir, '--baseUri', S.base, '--contextLines', '1', '--lookback', '5'],
  { stdio: 'pipe', env: { ...process.env, NO_COLOR: '1' } }).toString();
let out = '';
try { out = run(); check('ld-find-code-refs runs', true); } catch (e) { check('ld-find-code-refs runs', false, String(e.stderr ?? e.message).slice(-600)); done(); }

const repo = await call(`/code-refs/repositories/sample-${P}`);
check('the repository is registered', repo.status === 200 && repo.data.defaultBranch === 'main', JSON.stringify(repo.data));
const branch = await call(`/code-refs/repositories/sample-${P}/branches/main`);
const files = branch.data?.references ?? [];
check('the branch has references by file', files.length === 2 && files.some((f) => f.path === 'src/checkout.ts'), JSON.stringify(files).slice(0, 300));
const stats = await call(`/code-refs/statistics/${P}`);
check('statistics count references per flag', stats.data.flags['dark-mode']?.[0]?.fileCount === 2 && stats.data.flags['new-checkout']?.[0]?.hunkCount === 1 && !stats.data.flags['unused-flag'], JSON.stringify(stats.data));
const flagRefs = await call(`/code-refs/flags/${P}/new-checkout`);
check('a flag lists its lines', flagRefs.data.repositories[0]?.references?.[0]?.lines.includes("variation('new-checkout'"), JSON.stringify(flagRefs.data).slice(0, 300));

// Remove a flag from the code: the next scan reports it extinct.
writeFileSync(join(dir, 'src/checkout.ts'), `export function render(client) {\n  return client.variation("dark-mode", ctx, false) ? 'dark' : 'old';\n}\n`);
git('commit', '-q', '-am', 'remove new-checkout');
try { run(); } catch (e) { check('second scan runs', false, String(e.stderr ?? e.message).slice(-400)); }
const after = await call(`/code-refs/statistics/${P}`);
check('removed references disappear', !after.data.flags['new-checkout'] && after.data.flags['dark-mode']);
const ext = await call(`/code-refs/extinctions?projKey=${P}&flagKey=new-checkout`);
check('an extinction is recorded', (ext.data.items['new-checkout'] ?? []).some((x) => x.message.includes('remove new-checkout')), JSON.stringify(ext.data).slice(0, 300));

rmSync(dir, { recursive: true, force: true });
done();
