import { spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import readline from 'node:readline';
import type {
  ReplaceAllResult,
  ReplaceOneParams,
  SearchMatch,
  SearchRunOptions,
  SearchRunResult,
} from '../shared/types';

const IGNORED_DIRS = new Set([
  'node_modules',
  '.git',
  'dist',
  'dist-electron',
  'target',
  '.next',
  '.nuxt',
  'build',
  'coverage',
  '__pycache__',
  '.venv',
  '.idea',
]);

const DEFAULT_EXCLUDES = ['**/node_modules', '**/.git'];
const MAX_SEARCH_FILE_SIZE = 1024 * 1024;
const MAX_MATCHES = 2000;
const MAX_DEPTH = 16;
const MAX_LINE_PREVIEW = 400;

/* ---------- shared helpers ---------- */

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function splitGlobs(input: string): string[] {
  return input
    .split(',')
    .map((s) => s.trim().replace(/^\.\//, ''))
    .filter(Boolean);
}

function buildPatternSource(opts: SearchRunOptions): string {
  let source = opts.regex ? opts.query : escapeRegExp(opts.query);
  if (opts.wholeWord) {
    source = `\\b(?:${source})\\b`;
  }
  return source;
}

function buildJsRegExp(opts: SearchRunOptions): RegExp {
  return new RegExp(buildPatternSource(opts), 'g' + (opts.caseSensitive ? '' : 'i'));
}

function validatePattern(opts: SearchRunOptions): RegExp {
  try {
    return buildJsRegExp(opts);
  } catch {
    throw new Error('err.invalidRegex');
  }
}

function applyPreserveCase(original: string, replacement: string): string {
  if (!original) {
    return replacement;
  }
  const upper = original.toUpperCase();
  const lower = original.toLowerCase();
  if (original === upper && original !== lower) {
    return replacement.toUpperCase();
  }
  if (original === lower && original !== upper) {
    return replacement.toLowerCase();
  }
  const first = original.charAt(0);
  if (first === first.toUpperCase() && first !== first.toLowerCase()) {
    return replacement.charAt(0).toUpperCase() + replacement.slice(1).toLowerCase();
  }
  return replacement;
}

/* ---------- ripgrep engine ---------- */

// relative posix targets for rg; open editors mode restricts to those files
function searchTargets(root: string, opts: SearchRunOptions): string[] {
  if (!opts.onlyOpenEditors) {
    return ['.'];
  }
  const seen = new Set<string>();
  const out: string[] = [];
  for (const p of opts.openPaths ?? []) {
    const rel = path.relative(root, p);
    if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) {
      continue;
    }
    const posix = rel.split(path.sep).join('/');
    if (!seen.has(posix)) {
      seen.add(posix);
      out.push(posix);
    }
  }
  return out;
}

function buildRgArgs(root: string, opts: SearchRunOptions, mode: 'json' | 'files'): string[] {
  const args = ['--no-config', '--crlf', '--hidden', '--no-require-git'];
  args.push(mode === 'json' ? '--json' : '--files-with-matches');
  args.push(opts.caseSensitive ? '--case-sensitive' : '--ignore-case');
  args.push('--regexp', buildPatternSource(opts));
  args.push('--max-filesize', String(MAX_SEARCH_FILE_SIZE));

  for (const ex of [...DEFAULT_EXCLUDES, ...splitGlobs(opts.exclude ?? '')]) {
    args.push('-g', `!${ex}`);
    if (!ex.endsWith('*')) {
      args.push('-g', `!${ex}/**`);
    }
  }
  for (const inc of splitGlobs(opts.include ?? '')) {
    args.push('-g', inc);
    if (!inc.startsWith('**')) {
      args.push('-g', `${inc}/**`);
    }
  }

  args.push('--');
  for (const target of searchTargets(root, opts)) {
    args.push(target);
  }
  return args;
}

interface RgEvent {
  type?: string;
  data?: {
    path?: { text?: string };
    lines?: { text?: string };
    line_number?: number;
    submatches?: { match?: { text?: string }; start?: number; end?: number }[];
  };
}

function runRgSearch(rgPath: string, root: string, opts: SearchRunOptions): Promise<SearchRunResult> {
  if (opts.onlyOpenEditors && searchTargets(root, opts).length === 0) {
    return Promise.resolve({ matches: [], truncated: false, fileCount: 0 });
  }
  const args = buildRgArgs(root, opts, 'json');
  return new Promise<SearchRunResult>((resolve, reject) => {
    const child = spawn(rgPath, args, { cwd: root, windowsHide: true });
    const matches: SearchMatch[] = [];
    const files = new Set<string>();
    let truncated = false;
    let stderr = '';
    let settled = false;

    child.stderr.on('data', (chunk: Buffer) => {
      stderr += chunk.toString('utf8');
    });
    const rl = readline.createInterface({ input: child.stdout });
    rl.on('line', (line) => {
      if (truncated || !line) {
        return;
      }
      let event: RgEvent;
      try {
        event = JSON.parse(line) as RgEvent;
      } catch {
        return;
      }
      if (event.type !== 'match' || !event.data) {
        return;
      }
      const data = event.data;
      const relPath = data.path?.text;
      const rawLine = data.lines?.text;
      if (!relPath || rawLine === undefined) {
        return;
      }
      const lineText = rawLine.replace(/\r?\n$/, '');
      const lineBytes = Buffer.from(lineText, 'utf8');
      const absPath = path.resolve(root, relPath);
      for (const sm of data.submatches ?? []) {
        const matchText = sm.match?.text ?? '';
        if (!matchText || sm.start === undefined) {
          continue;
        }
        if (matches.length >= MAX_MATCHES) {
          truncated = true;
          child.kill();
          rl.close();
          break;
        }
        const prefix = lineBytes.subarray(0, sm.start).toString('utf8');
        const column = prefix.length + 1;
        matches.push({
          path: absPath,
          line: data.line_number ?? 1,
          column,
          endColumn: column + matchText.length,
          lineText:
            lineText.length > MAX_LINE_PREVIEW
              ? lineText.slice(0, MAX_LINE_PREVIEW)
              : lineText,
          matchText,
        });
        files.add(absPath);
      }
    });
    child.on('error', (err) => {
      if (settled) {
        return;
      }
      settled = true;
      rl.close();
      reject(err);
    });
    child.on('close', (code) => {
      if (settled) {
        return;
      }
      settled = true;
      rl.close();
      if (truncated) {
        resolve({ matches, truncated: true, fileCount: files.size });
        return;
      }
      if (code !== 0 && code !== 1) {
        reject(new Error(stderr.trim() || `ripgrep exited with code ${code}`));
        return;
      }
      resolve({ matches, truncated: false, fileCount: files.size });
    });
  });
}

function rgListFiles(rgPath: string, root: string, opts: SearchRunOptions): Promise<string[]> {
  if (opts.onlyOpenEditors && searchTargets(root, opts).length === 0) {
    return Promise.resolve([]);
  }
  const args = buildRgArgs(root, opts, 'files');
  return new Promise<string[]>((resolve, reject) => {
    const child = spawn(rgPath, args, { cwd: root, windowsHide: true });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (chunk: Buffer) => {
      stdout += chunk.toString('utf8');
    });
    child.stderr.on('data', (chunk: Buffer) => {
      stderr += chunk.toString('utf8');
    });
    child.on('error', reject);
    child.on('close', (code) => {
      if (code !== 0 && code !== 1) {
        reject(new Error(stderr.trim() || `ripgrep exited with code ${code}`));
        return;
      }
      resolve(
        stdout
          .split(/\r?\n/)
          .filter(Boolean)
          .map((rel) => path.resolve(root, rel)),
      );
    });
  });
}

/* ---------- js fallback engine (no rg binary) ---------- */

function globSource(glob: string): string {
  let out = '';
  for (let i = 0; i < glob.length; i++) {
    const ch = glob[i];
    if (ch === '*') {
      if (glob[i + 1] === '*') {
        if (glob[i + 2] === '/') {
          out += '(?:.*/)?';
          i += 2;
        } else {
          out += '.*';
          i += 1;
        }
      } else {
        out += '[^/]*';
      }
    } else if (ch === '?') {
      out += '[^/]';
    } else if ('\\^$.|+()[]{}'.includes(ch)) {
      out += `\\${ch}`;
    } else {
      out += ch;
    }
  }
  return out;
}

function compileGlobs(input: string): ((relPosix: string) => boolean)[] {
  return splitGlobs(input).map((pattern) => {
    if (pattern.includes('/')) {
      const cleaned = pattern.replace(/\/+$/, '');
      const re = new RegExp('^' + globSource(cleaned));
      return (rel: string) => re.test(rel);
    }
    const re = new RegExp('^' + globSource(pattern) + '$');
    return (rel: string) => re.test(rel.slice(rel.lastIndexOf('/') + 1));
  });
}

async function walkFallbackFiles(
  root: string,
  opts: SearchRunOptions,
  onFile: (fullPath: string, content: string) => boolean | Promise<boolean>,
): Promise<void> {
  const includes = compileGlobs(opts.include ?? '');
  const excludes = compileGlobs([...DEFAULT_EXCLUDES, ...splitGlobs(opts.exclude ?? '')].join(','));
  const openSet = opts.onlyOpenEditors ? new Set(opts.openPaths ?? []) : null;
  let stopped = false;
  const walk = async (dir: string, depth: number): Promise<void> => {
    if (stopped || depth > MAX_DEPTH) {
      return;
    }
    let dirents;
    try {
      dirents = await fs.readdir(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const d of dirents) {
      if (stopped) {
        return;
      }
      const full = path.join(dir, d.name);
      if (d.isDirectory()) {
        if (!IGNORED_DIRS.has(d.name)) {
          await walk(full, depth + 1);
        }
        continue;
      }
      if (!d.isFile()) {
        continue;
      }
      if (openSet && !openSet.has(full)) {
        continue;
      }
      const rel = path.relative(root, full).split(path.sep).join('/');
      if (includes.length > 0 && !includes.some((f) => f(rel))) {
        continue;
      }
      if (excludes.some((f) => f(rel))) {
        continue;
      }
      let buf: Buffer;
      try {
        const stat = await fs.stat(full);
        if (stat.size > MAX_SEARCH_FILE_SIZE) {
          continue;
        }
        buf = await fs.readFile(full);
      } catch {
        continue;
      }
      if (buf.includes(0)) {
        continue;
      }
      let content: string;
      try {
        content = new TextDecoder('utf-8', { fatal: true }).decode(buf);
      } catch {
        continue;
      }
      if (await onFile(full, content)) {
        stopped = true;
        return;
      }
    }
  };
  await walk(root, 0);
}

async function runFallbackSearch(
  root: string,
  opts: SearchRunOptions,
  re: RegExp,
): Promise<SearchRunResult> {
  const matches: SearchMatch[] = [];
  const files = new Set<string>();
  let truncated = false;
  await walkFallbackFiles(root, opts, (fullPath, content) => {
    const lines = content.split(/\r?\n/);
    for (let li = 0; li < lines.length; li++) {
      const line = lines[li];
      if (!line) {
        continue;
      }
      re.lastIndex = 0;
      let m: RegExpExecArray | null;
      while ((m = re.exec(line)) !== null) {
        if (m[0].length === 0) {
          re.lastIndex += 1;
          continue;
        }
        if (matches.length >= MAX_MATCHES) {
          truncated = true;
          return true;
        }
        matches.push({
          path: fullPath,
          line: li + 1,
          column: m.index + 1,
          endColumn: m.index + m[0].length + 1,
          lineText: line.length > MAX_LINE_PREVIEW ? line.slice(0, MAX_LINE_PREVIEW) : line,
          matchText: m[0],
        });
        files.add(fullPath);
      }
    }
    return false;
  });
  return { matches, truncated, fileCount: files.size };
}

async function fallbackListFiles(root: string, opts: SearchRunOptions): Promise<string[]> {
  const out: string[] = [];
  const re = buildJsRegExp(opts);
  await walkFallbackFiles(root, opts, (fullPath, content) => {
    re.lastIndex = 0;
    if (re.test(content)) {
      out.push(fullPath);
    }
    return false;
  });
  return out;
}

function isMissingBinary(err: unknown): boolean {
  const code = (err as NodeJS.ErrnoException | null)?.code;
  return code === 'ENOENT' || code === 'EACCES';
}

/* ---------- public api ---------- */

export interface FileChange {
  path: string;
  before: string;
  after: string;
}

export interface ReplaceAllOutcome {
  summary: ReplaceAllResult;
  changes: FileChange[];
}

export interface ReplaceOneOutcome {
  ok: boolean;
  change?: FileChange;
}

export async function runSearch(
  root: string,
  opts: SearchRunOptions,
  rgPath: string | null = null,
): Promise<SearchRunResult> {
  if (!opts.query) {
    return { matches: [], truncated: false, fileCount: 0 };
  }
  const re = validatePattern(opts);
  if (rgPath) {
    try {
      return await runRgSearch(rgPath, root, opts);
    } catch (err) {
      if (!isMissingBinary(err)) {
        throw err;
      }
    }
  }
  return runFallbackSearch(root, opts, re);
}

export async function replaceAll(
  root: string,
  opts: SearchRunOptions,
  replacement: string,
  skipPaths: string[],
  rgPath: string | null = null,
): Promise<ReplaceAllOutcome> {
  if (!opts.query) {
    return { summary: { changedFiles: 0, replacedCount: 0 }, changes: [] };
  }
  validatePattern(opts);
  let filePaths: string[];
  if (rgPath) {
    try {
      filePaths = await rgListFiles(rgPath, root, opts);
    } catch (err) {
      if (!isMissingBinary(err)) {
        throw err;
      }
      filePaths = await fallbackListFiles(root, opts);
    }
  } else {
    filePaths = await fallbackListFiles(root, opts);
  }

  const skip = new Set(skipPaths);
  const changes: FileChange[] = [];
  let replacedCount = 0;

  for (const filePath of filePaths) {
    if (skip.has(filePath)) {
      continue;
    }
    let content: string;
    try {
      content = await fs.readFile(filePath, 'utf8');
    } catch {
      continue;
    }
    const fileRe = buildJsRegExp(opts);
    const singleRe = new RegExp(fileRe.source, fileRe.flags.replace('g', ''));
    let count = 0;
    const next = content.replace(fileRe, (match: string): string => {
      if (match.length === 0) {
        return match;
      }
      count += 1;
      const text = opts.regex ? match.replace(singleRe, replacement) : replacement;
      return opts.preserveCase ? applyPreserveCase(match, text) : text;
    });
    if (count > 0 && next !== content) {
      await fs.writeFile(filePath, next, 'utf8');
      changes.push({ path: filePath, before: content, after: next });
      replacedCount += count;
    }
  }

  return {
    summary: { changedFiles: changes.length, replacedCount },
    changes,
  };
}

export async function replaceOne(
  filePath: string,
  params: ReplaceOneParams,
): Promise<ReplaceOneOutcome> {
  const content = await fs.readFile(filePath, 'utf8');
  const lines = content.split(/\r?\n/);
  if (params.line < 1 || params.line > lines.length) {
    return { ok: false };
  }
  let offset = 0;
  for (let i = 0; i < params.line - 1; i++) {
    offset += lines[i].length;
    offset += content.startsWith('\r\n', offset) ? 2 : 1;
  }
  const idx = offset + (params.column - 1);
  if (idx < 0 || content.slice(idx, idx + params.matchText.length) !== params.matchText) {
    return { ok: false };
  }
  const text = params.preserveCase
    ? applyPreserveCase(params.matchText, params.replacement)
    : params.replacement;
  const next =
    content.slice(0, idx) + text + content.slice(idx + params.matchText.length);
  await fs.writeFile(filePath, next, 'utf8');
  return { ok: true, change: { path: filePath, before: content, after: next } };
}
