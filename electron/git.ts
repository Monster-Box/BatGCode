import { execFile, spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import type {
  GitBlameLine,
  GitCommit,
  GitEntry,
  GitFileDiff,
  GitHunk,
  GitLogResult,
  GitRef,
  GitStats,
  GitStatus,
} from '../shared/types';

const execFileAsync = promisify(execFile);

const GIT_ENV = {
  ...process.env,
  GIT_TERMINAL_PROMPT: '0',
  LC_ALL: 'C',
};

async function git(root: string, args: string[]): Promise<string> {
  try {
    const { stdout } = await execFileAsync('git', args, {
      cwd: root,
      maxBuffer: 32 * 1024 * 1024,
      windowsHide: true,
      env: GIT_ENV,
    });
    return stdout;
  } catch (err) {
    const e = err as { stderr?: string; message?: string };
    const detail = (e.stderr ?? '').trim() || (e.message ?? 'git failed');
    throw new Error(detail);
  }
}

async function repoRoot(root: string): Promise<string | null> {
  try {
    const out = (await git(root, ['rev-parse', '--show-toplevel'])).trim();
    return out ? path.resolve(out) : null;
  } catch {
    return null;
  }
}

export async function status(root: string): Promise<GitStatus> {
  const top = await repoRoot(root);
  if (!top) {
    return {
      isRepo: false,
      repoRoot: '',
      branch: '',
      detached: false,
      upstream: '',
      ahead: 0,
      behind: 0,
      entries: [],
    };
  }
  const raw = await git(top, [
    'status',
    '--porcelain=v2',
    '--branch',
    '-z',
    '--untracked-files=all',
  ]);
  const parts = raw.split('\0');
  const entries: GitEntry[] = [];
  const result: GitStatus = {
    isRepo: true,
    repoRoot: top,
    branch: '',
    detached: false,
    upstream: '',
    ahead: 0,
    behind: 0,
    entries,
  };
  for (let i = 0; i < parts.length; i++) {
    const line = parts[i];
    if (!line) {
      continue;
    }
    if (line.startsWith('# ')) {
      const body = line.slice(2);
      if (body.startsWith('branch.head ')) {
        const name = body.slice('branch.head '.length);
        if (name === '(detached)') {
          result.detached = true;
        } else {
          result.branch = name;
        }
      } else if (body.startsWith('branch.upstream ')) {
        result.upstream = body.slice('branch.upstream '.length);
      } else if (body.startsWith('branch.ab ')) {
        const m = /\+(\d+)\s+-(\d+)/.exec(body);
        if (m) {
          result.ahead = Number(m[1]);
          result.behind = Number(m[2]);
        }
      }
      continue;
    }
    if (line.startsWith('? ')) {
      const rel = line.slice(2);
      entries.push({
        path: path.join(top, rel),
        relPath: rel,
        indexStatus: '?',
        worktreeStatus: '?',
        untracked: true,
        conflicted: false,
      });
      continue;
    }
    if (line.startsWith('1 ')) {
      const rest = line.slice(2);
      const fields = rest.split(' ');
      const xy = fields[0] ?? '..';
      const rel = fields.slice(7).join(' ');
      entries.push({
        path: path.join(top, rel),
        relPath: rel,
        indexStatus: xy[0],
        worktreeStatus: xy[1],
        untracked: false,
        conflicted: false,
      });
      continue;
    }
    if (line.startsWith('2 ')) {
      const rest = line.slice(2);
      const fields = rest.split(' ');
      const xy = fields[0] ?? '..';
      const rel = fields.slice(8).join(' ');
      const orig = parts[i + 1] ?? '';
      i += 1;
      entries.push({
        path: path.join(top, rel),
        relPath: rel,
        indexStatus: xy[0],
        worktreeStatus: xy[1],
        untracked: false,
        conflicted: false,
        origPath: orig || undefined,
      });
      continue;
    }
    if (line.startsWith('u ')) {
      const rest = line.slice(2);
      const fields = rest.split(' ');
      const xy = fields[0] ?? 'UU';
      const rel = fields.slice(9).join(' ');
      entries.push({
        path: path.join(top, rel),
        relPath: rel,
        indexStatus: xy[0],
        worktreeStatus: xy[1],
        untracked: false,
        conflicted: true,
      });
    }
  }
  entries.sort((a, b) => a.relPath.localeCompare(b.relPath));
  return result;
}

function toRel(top: string, absPath: string): string {
  return path.relative(top, absPath).split(path.sep).join('/');
}

async function requireTop(root: string): Promise<string> {
  const top = await repoRoot(root);
  if (!top) {
    throw new Error('Not a git repository');
  }
  return top;
}

export async function stage(root: string, paths: string[]): Promise<void> {
  const top = await requireTop(root);
  const rels = paths.map((p) => toRel(top, p));
  await git(top, ['add', '-A', '--', ...rels]);
}

export async function unstage(root: string, paths: string[]): Promise<void> {
  const top = await requireTop(root);
  const rels = paths.map((p) => toRel(top, p));
  try {
    await git(top, ['restore', '--staged', '--', ...rels]);
  } catch {
    // unborn branch: no HEAD to restore from
    await git(top, ['rm', '--cached', '-r', '-q', '--', ...rels]);
  }
}

export async function discard(root: string, absPath: string): Promise<void> {
  const top = await requireTop(root);
  const rel = toRel(top, absPath);
  await git(top, ['restore', '--worktree', '--', rel]);
}

export async function commit(root: string, message: string): Promise<void> {
  const top = await requireTop(root);
  await git(top, ['commit', '-m', message]);
}

export async function branches(root: string): Promise<string[]> {
  const top = await requireTop(root);
  const out = await git(top, ['branch', '--format=%(refname:short)']);
  return out
    .split(/\r?\n/)
    .map((s) => s.trim())
    .filter(Boolean);
}

export async function checkout(root: string, name: string): Promise<void> {
  const top = await requireTop(root);
  await git(top, ['checkout', name]);
}

export async function createBranch(root: string, name: string): Promise<void> {
  const top = await requireTop(root);
  const branch = name.trim();
  if (!branch) {
    throw new Error('Invalid branch name');
  }
  await git(top, ['check-ref-format', '--branch', branch]);
  await git(top, ['checkout', '-b', branch]);
}

// same record shape as vscode's git extension: --format + -z + --shortstat
const COMMIT_FORMAT = '%H%n%aN%n%aE%n%at%n%ct%n%P%n%D%n%B';
const COMMIT_RE =
  /([0-9a-f]{40})\n(.*)\n(.*)\n(.*)\n(.*)\n(.*)\n(.*)(?:\n([^]*?))?(?:\x00)(?:\n((?:.*)files? changed(?:.*))$)?/gm;

function parseRefs(raw: string): GitRef[] {
  const refs: GitRef[] = [];
  for (const token of raw.split(',').map((s) => s.trim()).filter(Boolean)) {
    if (token === 'HEAD') {
      refs.push({ id: 'HEAD', name: 'HEAD', kind: 'head' });
      continue;
    }
    if (token.startsWith('HEAD -> ')) {
      const target = token.slice('HEAD -> '.length);
      if (target.startsWith('refs/heads/')) {
        refs.push({ id: target, name: target.slice('refs/heads/'.length), kind: 'head' });
      }
      continue;
    }
    if (token.includes(' -> ')) {
      // e.g. refs/remotes/origin/HEAD -> refs/remotes/origin/main
      continue;
    }
    if (token.startsWith('tag: ')) {
      const id = token.slice('tag: '.length);
      const name = id.startsWith('refs/tags/') ? id.slice('refs/tags/'.length) : id;
      refs.push({ id, name, kind: 'tag' });
      continue;
    }
    if (token.startsWith('refs/heads/')) {
      refs.push({ id: token, name: token.slice('refs/heads/'.length), kind: 'branch' });
    } else if (token.startsWith('refs/remotes/')) {
      refs.push({ id: token, name: token.slice('refs/remotes/'.length), kind: 'remote' });
    }
  }
  return refs;
}

function parseLog(data: string): GitCommit[] {
  const commits: GitCommit[] = [];
  COMMIT_RE.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = COMMIT_RE.exec(data)) !== null) {
    const hash = match[1];
    const author = match[2];
    const timestamp = (Number(match[4]) || 0) * 1000;
    const parents = match[6] ? match[6].split(' ').filter(Boolean) : [];
    const refs = parseRefs(match[7] ?? '');
    let message = match[8] ?? '';
    if (message.endsWith('\n')) {
      message = message.slice(0, -1);
    }
    const stat = /(\d+) files? changed(?:, (\d+) insertions?\(\+\))?(?:, (\d+) deletions?\(-\))?/.exec(
      match[9] ?? '',
    );
    const stats: GitStats = stat
      ? {
          files: Number(stat[1]),
          insertions: Number(stat[2] ?? 0),
          deletions: Number(stat[3] ?? 0),
        }
      : { files: 0, insertions: 0, deletions: 0 };
    commits.push({
      hash,
      shortHash: hash.slice(0, 7),
      parents,
      author,
      date: formatDay(timestamp / 1000),
      timestamp,
      subject: message.split('\n')[0] ?? '',
      message,
      refs,
      stats,
    });
  }
  return commits;
}

export async function log(root: string, limit: number): Promise<GitLogResult> {
  const top = await repoRoot(root);
  if (!top) {
    return { commits: [], head: '' };
  }
  let out = '';
  const baseArgs = [
    '-c',
    'i18n.logOutputEncoding=UTF-8',
    'log',
    `--format=${COMMIT_FORMAT}`,
    '-z',
    '--shortstat',
    '--topo-order',
    '--decorate=full',
    '--all',
    `-n${Math.max(1, Math.min(200, limit))}`,
  ];
  try {
    try {
      out = await git(top, [...baseArgs.slice(0, 6), '--diff-merges=first-parent', ...baseArgs.slice(6)]);
    } catch {
      out = await git(top, baseArgs);
    }
  } catch {
    return { commits: [], head: '' }; // repo without commits
  }
  let head = '';
  try {
    head = (await git(top, ['rev-parse', '--verify', 'HEAD'])).trim();
  } catch {
    head = '';
  }
  return { commits: parseLog(out), head };
}

export async function fileLog(root: string, absPath: string, limit: number): Promise<GitCommit[]> {
  const top = await repoRoot(root);
  if (!top) {
    return [];
  }
  const rel = toRel(top, absPath);
  let out = '';
  try {
    out = await git(top, [
      '-c',
      'i18n.logOutputEncoding=UTF-8',
      'log',
      `--format=${COMMIT_FORMAT}`,
      '-z',
      '--shortstat',
      '--follow',
      `-n${Math.max(1, Math.min(200, limit))}`,
      '--',
      rel,
    ]);
  } catch {
    return [];
  }
  return parseLog(out);
}

const REV_RE = /^(?:HEAD|index|[0-9a-fA-F]{4,64}\^?)$/;

export async function show(root: string, rev: string, absPath: string): Promise<string | null> {
  if (!REV_RE.test(rev)) {
    return null;
  }
  const top = await repoRoot(root);
  if (!top) {
    return null;
  }
  const rel = toRel(top, absPath);
  const spec = rev === 'index' ? `:${rel}` : `${rev}:${rel}`;
  try {
    return await git(top, ['show', spec]);
  } catch {
    return null;
  }
}

export async function worktreeFile(absPath: string): Promise<string | null> {
  try {
    return await fs.readFile(absPath, 'utf8');
  } catch {
    return null;
  }
}

function runGitInput(root: string, args: string[], input: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = spawn('git', args, { cwd: root, env: GIT_ENV, windowsHide: true });
    let stderr = '';
    child.stderr?.on('data', (chunk: Buffer) => {
      stderr += chunk.toString();
    });
    child.on('error', (err) => {
      reject(err);
    });
    child.on('close', (code) => {
      if (code === 0) {
        resolve();
      } else {
        reject(new Error(stderr.trim() || `git failed (${code})`));
      }
    });
    child.stdin?.end(input);
  });
}

async function isTracked(top: string, rel: string): Promise<boolean> {
  try {
    await git(top, ['ls-files', '--error-unmatch', '--', rel]);
    return true;
  } catch {
    return false;
  }
}

async function isIgnored(top: string, rel: string): Promise<boolean> {
  try {
    await git(top, ['check-ignore', '-q', '--', rel]);
    return true;
  } catch {
    return false;
  }
}

async function looksBinary(absPath: string): Promise<boolean> {
  try {
    const fh = await fs.open(absPath, 'r');
    try {
      const buf = Buffer.alloc(8000);
      const { bytesRead } = await fh.read(buf, 0, buf.length, 0);
      for (let i = 0; i < bytesRead; i++) {
        if (buf[i] === 0) {
          return true;
        }
      }
      return false;
    } finally {
      await fh.close();
    }
  } catch {
    return false;
  }
}

interface PatchSplit {
  header: string;
  hunks: string[];
}

// split a single-file unified diff into header + per-hunk raw text
function splitPatch(patch: string): PatchSplit {
  const lines = patch.replace(/\n+$/, '').split('\n');
  let first = -1;
  for (let i = 0; i < lines.length; i++) {
    if (lines[i].startsWith('@@ ')) {
      first = i;
      break;
    }
  }
  if (first < 0) {
    return { header: patch, hunks: [] };
  }
  const header = lines.slice(0, first).join('\n');
  const hunks: string[] = [];
  let current: string[] | null = null;
  for (let i = first; i < lines.length; i++) {
    if (lines[i].startsWith('@@ ')) {
      if (current) {
        hunks.push(current.join('\n'));
      }
      current = [lines[i]];
    } else if (current) {
      current.push(lines[i]);
    }
  }
  if (current) {
    hunks.push(current.join('\n'));
  }
  return { header, hunks };
}

const HUNK_RE = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/;

function parseDiff(patch: string): GitFileDiff {
  const isNew = /^new file mode /m.test(patch) || /^--- \/dev\/null/m.test(patch);
  if (/^Binary files /m.test(patch) || /^GIT binary patch/m.test(patch)) {
    return { untracked: false, isNew, isBinary: true, hunks: [] };
  }
  const split = splitPatch(patch);
  const hunks: GitHunk[] = [];
  for (let i = 0; i < split.hunks.length; i++) {
    const headerLine = split.hunks[i].split('\n', 1)[0];
    const m = HUNK_RE.exec(headerLine);
    if (!m) {
      continue;
    }
    hunks.push({
      index: i,
      oldStart: Number(m[1]),
      oldLines: m[2] === undefined ? 1 : Number(m[2]),
      newStart: Number(m[3]),
      newLines: m[4] === undefined ? 1 : Number(m[4]),
      header: headerLine,
    });
  }
  return { untracked: false, isNew, isBinary: false, hunks };
}

async function readDiffPatch(top: string, rel: string, staged: boolean): Promise<string> {
  const args = ['diff', '-U0', '--no-color', '--no-ext-diff', '--no-textconv'];
  if (staged) {
    args.push('--cached');
  }
  args.push('--', rel);
  return git(top, args);
}

export async function diffFile(
  root: string,
  absPath: string,
  staged: boolean,
): Promise<GitFileDiff | null> {
  const top = await repoRoot(root);
  if (!top) {
    return null;
  }
  const rel = toRel(top, absPath);
  if (!(await isTracked(top, rel))) {
    if (await isIgnored(top, rel)) {
      // ignored files are not part of git at all, no quick diff for them
      return { untracked: false, isNew: false, isBinary: false, hunks: [] };
    }
    const binary = await looksBinary(absPath);
    return { untracked: true, isNew: true, isBinary: binary, hunks: [] };
  }
  const patch = await readDiffPatch(top, rel, staged);
  if (!patch.trim()) {
    return { untracked: false, isNew: false, isBinary: false, hunks: [] };
  }
  return parseDiff(patch);
}

async function singleHunkPatch(
  root: string,
  absPath: string,
  hunkIndex: number,
  staged: boolean,
): Promise<{ top: string; patch: string }> {
  const top = await requireTop(root);
  const rel = toRel(top, absPath);
  const patch = await readDiffPatch(top, rel, staged);
  const split = splitPatch(patch);
  const hunk = split.hunks[hunkIndex];
  if (!hunk) {
    throw new Error('Hunk not found');
  }
  return { top, patch: `${split.header}\n${hunk}\n` };
}

const APPLY_BASE = ['--recount', '--unidiff-zero', '--whitespace=nowarn'];

export async function stageHunk(root: string, absPath: string, hunkIndex: number): Promise<void> {
  const top = await requireTop(root);
  const rel = toRel(top, absPath);
  if (!(await isTracked(top, rel))) {
    // untracked file has no index baseline, staging one "hunk" stages the whole file
    await git(top, ['add', '-A', '--', rel]);
    return;
  }
  const { patch } = await singleHunkPatch(root, absPath, hunkIndex, false);
  await runGitInput(top, ['apply', '--cached', ...APPLY_BASE, '-'], patch);
}

export async function unstageHunk(root: string, absPath: string, hunkIndex: number): Promise<void> {
  const { top, patch } = await singleHunkPatch(root, absPath, hunkIndex, true);
  await runGitInput(top, ['apply', '--cached', '--reverse', ...APPLY_BASE, '-'], patch);
}

export async function discardHunk(root: string, absPath: string, hunkIndex: number): Promise<void> {
  const { top, patch } = await singleHunkPatch(root, absPath, hunkIndex, false);
  await runGitInput(top, ['apply', '--reverse', ...APPLY_BASE, '-'], patch);
}

function formatDay(sec: number): string {
  const d = new Date(sec * 1000);
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

export async function blame(root: string, absPath: string): Promise<GitBlameLine[] | null> {
  const top = await repoRoot(root);
  if (!top) {
    return null;
  }
  const rel = toRel(top, absPath);
  let out = '';
  try {
    out = await git(top, ['blame', '--line-porcelain', '--', rel]);
  } catch {
    return null;
  }
  const lines: GitBlameLine[] = [];
  let hash = '';
  let author = '';
  let time = 0;
  let summary = '';
  for (const row of out.split('\n')) {
    if (row.startsWith('\t')) {
      if (hash) {
        lines.push({
          line: lines.length + 1,
          hash,
          shortHash: hash.slice(0, 7),
          author,
          date: formatDay(time),
          summary,
        });
      }
      continue;
    }
    if (/^[0-9a-f]{40} /.test(row)) {
      hash = row.slice(0, 40);
      author = '';
      time = 0;
      summary = '';
      continue;
    }
    if (row.startsWith('author ')) {
      author = row.slice(7);
    } else if (row.startsWith('author-time ')) {
      time = Number(row.slice(12)) || 0;
    } else if (row.startsWith('summary ')) {
      summary = row.slice(8);
    }
  }
  return lines;
}
