import { app, BrowserWindow, clipboard, dialog, ipcMain, Menu, protocol, shell } from 'electron';
import { spawn as spawnPty, type IPty } from '@lydell/node-pty';
import { existsSync, statSync, watch, type FSWatcher } from 'node:fs';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { isLocale, resolveLocale, type Locale } from '../shared/i18n';
import type {
  BgImages,
  BgSlot,
  DeleteMode,
  DirEntry,
  HistoryResult,
  OpenWorkspaceFileResult,
  ReadFileResult,
  ReplaceAllResult,
  ReplaceOneParams,
  ScanFile,
  ScanResult,
  SearchRunOptions,
  SearchRunResult,
  TerminalInfo,
  WorkspaceInfo,
} from '../shared/types';
import { getResolvedShellEnv, loadShellBinDirs, LspManager } from './lsp-manager';
import { getRipgrepPath } from './ripgrep';
import * as gitOps from './git';
import { replaceAll, replaceOne, runSearch, type FileChange } from './search';

const isMac = process.platform === 'darwin';
const isWin = process.platform === 'win32';

// custom scheme for background images: avoids huge data urls in CSS (Chromium caps custom property size)
protocol.registerSchemesAsPrivileged([
  {
    scheme: 'batbg',
    privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true },
  },
]);

const MAX_TEXT_SIZE = 50 * 1024 * 1024;
const LIST_IGNORED_DIRS = new Set([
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

const MAX_INDEX_FILES = 20000;
const MAX_INDEX_DEPTH = 16;

const SCAN_EXTENSIONS = new Set([
  '.ts',
  '.tsx',
  '.mts',
  '.cts',
  '.js',
  '.jsx',
  '.mjs',
  '.cjs',
  '.json',
  '.jsonc',
  '.css',
  '.scss',
  '.less',
  '.html',
  '.htm',
  '.vue',
  '.go',
  '.py',
  '.pyi',
  '.pyw',
  '.rs',
  '.c',
  '.h',
  '.cc',
  '.cpp',
  '.cxx',
  '.hpp',
  '.hh',
  '.hxx',
  '.ino',
  '.yaml',
  '.yml',
  '.sh',
  '.bash',
  '.zsh',
  '.lua',
  '.php',
  '.rb',
  '.java',
  '.cs',
  '.dart',
  '.kt',
  '.kts',
  '.swift',
  '.zig',
  '.toml',
]);
const SCAN_EXCLUDED_DIRS = new Set([...LIST_IGNORED_DIRS, 'vendor', 'testdata']);
const SCAN_MAX_FILES = 800;
const SCAN_MAX_FILE_SIZE = 512 * 1024;

type FileOpEntry =
  | { kind: 'replace'; action: 'replaceAll' | 'replaceOne'; changes: FileChange[] }
  | { kind: 'rename'; action: 'rename' | 'move'; from: string; to: string };

const MAX_HISTORY = 30;

interface WindowState {
  win: BrowserWindow;
  workspaceRoot: string | null;
  watcher: FSWatcher | null;
  watchTimer: NodeJS.Timeout | null;
  lsp: LspManager;
  history: FileOpEntry[];
  redoStack: FileOpEntry[];
  forceClose: boolean;
  terminals: Map<number, IPty>;
}

let nextTerminalId = 1;

const windows = new Map<number, WindowState>();
let appLocale: Locale = 'en';
let deleteMode: DeleteMode = 'trash';
let quitRequested = false;

function pushHistory(state: WindowState, entry: FileOpEntry): void {
  state.history.push(entry);
  if (state.history.length > MAX_HISTORY) {
    state.history.shift();
  }
  state.redoStack = [];
}

function getState(event: Electron.IpcMainInvokeEvent): WindowState {
  const state = windows.get(event.sender.id);
  if (!state) {
    throw new Error('err.windowClosed');
  }
  return state;
}

function dialogParent(event: Electron.IpcMainInvokeEvent): BrowserWindow | undefined {
  return BrowserWindow.fromWebContents(event.sender) ?? undefined;
}

function toWorkspaceInfo(root: string): WorkspaceInfo {
  return {
    root,
    name: path.basename(root) || root,
  };
}

async function setWorkspace(state: WindowState, root: string): Promise<WorkspaceInfo> {
  let resolved = path.resolve(root);
  try {
    // expand windows 8.3 short paths so lsp servers match file uris
    resolved = await fs.realpath(resolved);
  } catch {
    // keep resolved path
  }
  const stat = await fs.stat(resolved);
  if (!stat.isDirectory()) {
    throw new Error('err.notFolder');
  }
  state.workspaceRoot = resolved;
  startWatcher(state);
  void state.lsp.setWorkspace(resolved);
  return toWorkspaceInfo(resolved);
}

// security: renderer can only touch files inside the opened workspace
function resolveInWorkspace(state: WindowState, target: string): string {
  if (!state.workspaceRoot) {
    throw new Error('err.openFolderFirst');
  }
  const root = path.resolve(state.workspaceRoot);
  const resolved = path.resolve(target);
  const rel = path.relative(root, resolved);
  if (rel.startsWith('..') || path.isAbsolute(rel)) {
    throw new Error('err.outsideWorkspace');
  }
  return resolved;
}

const INVALID_NAME_CHARS = /[\\/:*?"<>|]/;

function assertValidName(name: string): string {
  const trimmed = name.trim();
  if (!trimmed || trimmed === '.' || trimmed === '..') {
    throw new Error('err.invalidName');
  }
  if (INVALID_NAME_CHARS.test(trimmed)) {
    throw new Error('err.invalidNameChars');
  }
  if (isWin && /[. ]$/.test(trimmed)) {
    throw new Error('err.invalidNameTail');
  }
  return trimmed;
}

function isBinary(buf: Buffer): boolean {
  return buf.includes(0);
}

async function readTextFile(state: WindowState, filePath: string): Promise<ReadFileResult> {
  const resolved = resolveInWorkspace(state, filePath);
  const stat = await fs.stat(resolved);
  if (!stat.isFile()) {
    throw new Error('err.notFile');
  }
  if (stat.size > MAX_TEXT_SIZE) {
    throw new Error('err.fileTooLarge');
  }
  const buf = await fs.readFile(resolved);
  if (isBinary(buf)) {
    throw new Error('err.binaryFile');
  }
  try {
    const content = new TextDecoder('utf-8', { fatal: true }).decode(buf);
    return { content, mtimeMs: stat.mtimeMs, size: buf.length };
  } catch {
    throw new Error('err.badUtf8');
  }
}

async function listDir(state: WindowState, dirPath: string): Promise<DirEntry[]> {
  const resolved = resolveInWorkspace(state, dirPath);
  const dirents = await fs.readdir(resolved, { withFileTypes: true });
  const entries: DirEntry[] = await Promise.all(
    dirents.map(async (d) => {
      const full = path.join(resolved, d.name);
      let mtimeMs = 0;
      try {
        mtimeMs = (await fs.stat(full)).mtimeMs;
      } catch {
        // entry vanished or unreadable
      }
      return {
        name: d.name,
        path: full,
        isDir: d.isDirectory(),
        mtimeMs,
      };
    }),
  );
  entries.sort((a, b) => {
    if (a.isDir !== b.isDir) {
      return a.isDir ? -1 : 1;
    }
    return a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' });
  });
  return entries;
}

async function walkFiles(dir: string, out: string[], depth: number): Promise<void> {
  if (out.length >= MAX_INDEX_FILES || depth > MAX_INDEX_DEPTH) {
    return;
  }
  let dirents;
  try {
    dirents = await fs.readdir(dir, { withFileTypes: true });
  } catch {
    return;
  }
  for (const d of dirents) {
    if (out.length >= MAX_INDEX_FILES) {
      return;
    }
    if (d.isDirectory()) {
      if (LIST_IGNORED_DIRS.has(d.name)) {
        continue;
      }
      await walkFiles(path.join(dir, d.name), out, depth + 1);
    } else if (d.isFile()) {
      out.push(path.join(dir, d.name));
    }
  }
}

async function pathExists(target: string): Promise<boolean> {
  try {
    await fs.access(target);
    return true;
  } catch {
    return false;
  }
}

function startWatcher(state: WindowState): void {
  if (state.watcher) {
    state.watcher.close();
    state.watcher = null;
  }
  if (!state.workspaceRoot) {
    return;
  }
  try {
    state.watcher = watch(state.workspaceRoot, { recursive: true }, (_eventType, filename) => {
      if (filename) {
        const parts = filename.split(/[\\/]/);
        if (parts.some((p) => p === '.git' || p === 'node_modules')) {
          return;
        }
      }
      scheduleFsChanged(state);
    });
    state.watcher.on('error', () => {
      // watcher failure is non-fatal, tree refresh still works manually
    });
  } catch {
    state.watcher = null;
  }
}

function scheduleFsChanged(state: WindowState): void {
  if (state.watchTimer) {
    clearTimeout(state.watchTimer);
  }
  state.watchTimer = setTimeout(() => {
    state.watchTimer = null;
    if (!state.win.isDestroyed()) {
      state.win.webContents.send('fs:changed');
    }
    state.lsp.requestRefresh();
  }, 250);
}

async function scanWorkspace(
  state: WindowState,
  known: { path: string; mtimeMs: number }[] | null,
): Promise<ScanResult> {
  if (!state.workspaceRoot) {
    return { files: [], removed: [], truncated: false };
  }
  const knownMap = new Map<string, number>();
  for (const k of known ?? []) {
    if (k && typeof k.path === 'string' && typeof k.mtimeMs === 'number') {
      knownMap.set(k.path, k.mtimeMs);
    }
  }
  const seen = new Set<string>();
  const files: ScanFile[] = [];
  let truncated = false;

  const walk = async (dir: string, depth: number): Promise<void> => {
    if (truncated || depth > MAX_INDEX_DEPTH) {
      return;
    }
    let dirents;
    try {
      dirents = await fs.readdir(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const d of dirents) {
      if (d.isDirectory()) {
        if (!SCAN_EXCLUDED_DIRS.has(d.name)) {
          await walk(path.join(dir, d.name), depth + 1);
        }
        continue;
      }
      if (!d.isFile()) {
        continue;
      }
      if (!SCAN_EXTENSIONS.has(path.extname(d.name).toLowerCase())) {
        continue;
      }
      if (files.length >= SCAN_MAX_FILES) {
        truncated = true;
        return;
      }
      const full = path.join(dir, d.name);
      let stat;
      try {
        stat = await fs.stat(full);
      } catch {
        continue;
      }
      seen.add(full);
      if (stat.size > SCAN_MAX_FILE_SIZE) {
        continue;
      }
      if (knownMap.get(full) === stat.mtimeMs) {
        continue;
      }
      try {
        const buf = await fs.readFile(full);
        if (isBinary(buf)) {
          continue;
        }
        const content = new TextDecoder('utf-8', { fatal: true }).decode(buf);
        files.push({ path: full, content, mtimeMs: stat.mtimeMs });
      } catch {
        // unreadable or undecodable, skip
      }
    }
  };

  await walk(state.workspaceRoot, 0);
  const removed: string[] = [];
  if (!truncated) {
    for (const knownPath of knownMap.keys()) {
      if (!seen.has(knownPath)) {
        removed.push(knownPath);
      }
    }
  }
  return { files, removed, truncated };
}

function isLinuxCaseSensitive(): boolean {
  return process.platform === 'linux';
}

function registerIpc(): void {
  ipcMain.handle('workspace:open', async (event) => {
    const state = getState(event);
    const options: Electron.OpenDialogOptions = {
      title: '打开文件夹',
      properties: ['openDirectory', 'createDirectory'],
    };
    const parent = dialogParent(event);
    const result = parent
      ? await dialog.showOpenDialog(parent, options)
      : await dialog.showOpenDialog(options);
    if (result.canceled || result.filePaths.length === 0) {
      return null;
    }
    return setWorkspace(state, result.filePaths[0]);
  });

  ipcMain.handle(
    'workspace:openFromFile',
    async (event): Promise<OpenWorkspaceFileResult | null> => {
      const state = getState(event);
      const options: Electron.OpenDialogOptions = {
        title: '从文件夹打开工作区（选择 .code-workspace 文件）',
        properties: ['openFile'],
        filters: [
          { name: 'Workspace', extensions: ['code-workspace', 'json'] },
          { name: '所有文件', extensions: ['*'] },
        ],
      };
      const parent = dialogParent(event);
      const result = parent
        ? await dialog.showOpenDialog(parent, options)
        : await dialog.showOpenDialog(options);
      if (result.canceled || result.filePaths.length === 0) {
        return null;
      }
      const filePath = result.filePaths[0];
      let parsed: unknown;
      try {
        parsed = JSON.parse(await fs.readFile(filePath, 'utf8'));
      } catch {
        throw new Error('err.badWorkspaceFile');
      }
      const folders = (parsed as { folders?: { path?: string; uri?: string }[] } | null)
        ?.folders;
      if (!Array.isArray(folders) || folders.length === 0) {
        throw new Error('err.noFolders');
      }
      const first = folders[0];
      let folderPath = '';
      if (typeof first?.path === 'string' && first.path) {
        folderPath = first.path;
      } else if (typeof first?.uri === 'string' && first.uri.startsWith('file:')) {
        try {
          folderPath = fileURLToPath(first.uri);
        } catch {
          folderPath = '';
        }
      }
      if (!folderPath) {
        throw new Error('err.badFolderPath');
      }
      const resolvedFolder = path.resolve(path.dirname(filePath), folderPath);
      const workspace = await setWorkspace(state, resolvedFolder);
      return { workspace, folderCount: folders.length };
    },
  );

  ipcMain.handle('workspace:set', async (event, root: string) => {
    const state = getState(event);
    if (typeof root !== 'string' || !root.trim()) {
      throw new Error('err.invalidFolderPath');
    }
    return setWorkspace(state, root);
  });

  ipcMain.handle('dialog:pickFile', async (event) => {
    const options: Electron.OpenDialogOptions = {
      title: '打开文件',
      properties: ['openFile'],
    };
    const parent = dialogParent(event);
    const result = parent
      ? await dialog.showOpenDialog(parent, options)
      : await dialog.showOpenDialog(options);
    if (result.canceled || result.filePaths.length === 0) {
      return null;
    }
    return result.filePaths[0];
  });

  ipcMain.handle('workspace:get', (event) => {
    const state = getState(event);
    if (!state.workspaceRoot) {
      return null;
    }
    return toWorkspaceInfo(state.workspaceRoot);
  });

  ipcMain.handle('window:new', () => {
    createWindow(null);
  });

  ipcMain.handle('window:close', (event) => {
    BrowserWindow.fromWebContents(event.sender)?.close();
  });

  ipcMain.handle('fs:readDir', (event, dir: string) => listDir(getState(event), dir));

  ipcMain.handle('fs:readFile', (event, file: string) => readTextFile(getState(event), file));

  ipcMain.handle('fs:writeFile', async (event, file: string, content: string) => {
    const state = getState(event);
    const resolved = resolveInWorkspace(state, file);
    await fs.writeFile(resolved, content, 'utf8');
    const stat = await fs.stat(resolved);
    return stat.mtimeMs;
  });

  ipcMain.handle('fs:createFile', async (event, parentDir: string, rawName: string) => {
    const state = getState(event);
    const name = assertValidName(rawName);
    const dir = resolveInWorkspace(state, parentDir);
    const target = path.join(dir, name);
    resolveInWorkspace(state, target);
    try {
      await fs.writeFile(target, '', { encoding: 'utf8', flag: 'wx' });
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'EEXIST') {
        throw new Error('err.exists');
      }
      throw err;
    }
    return target;
  });

  ipcMain.handle('fs:createDir', async (event, parentDir: string, rawName: string) => {
    const state = getState(event);
    const name = assertValidName(rawName);
    const dir = resolveInWorkspace(state, parentDir);
    const target = path.join(dir, name);
    resolveInWorkspace(state, target);
    if (await pathExists(target)) {
      throw new Error('err.exists');
    }
    await fs.mkdir(target);
    return target;
  });

  ipcMain.handle('fs:rename', async (event, oldPath: string, rawNewName: string) => {
    const state = getState(event);
    const newName = assertValidName(rawNewName);
    const resolvedOld = resolveInWorkspace(state, oldPath);
    if (state.workspaceRoot && resolvedOld === path.resolve(state.workspaceRoot)) {
      throw new Error('err.renameRoot');
    }
    const target = path.join(path.dirname(resolvedOld), newName);
    resolveInWorkspace(state, target);
    if (target === resolvedOld) {
      return target;
    }
    const caseOnlyRename =
      !isLinuxCaseSensitive() && target.toLowerCase() === resolvedOld.toLowerCase();
    if (!caseOnlyRename && (await pathExists(target))) {
      throw new Error('err.targetExists');
    }
    await fs.rename(resolvedOld, target);
    pushHistory(state, { kind: 'rename', action: 'rename', from: resolvedOld, to: target });
    return target;
  });

  ipcMain.handle('fs:move', async (event, rawSource: string, rawDestDir: string) => {
    const state = getState(event);
    if (typeof rawSource !== 'string' || typeof rawDestDir !== 'string') {
      throw new Error('err.invalidName');
    }
    const source = resolveInWorkspace(state, rawSource);
    const destDir = resolveInWorkspace(state, rawDestDir);
    if (state.workspaceRoot && source === path.resolve(state.workspaceRoot)) {
      throw new Error('err.renameRoot');
    }
    const destStat = await fs.stat(destDir);
    if (!destStat.isDirectory()) {
      throw new Error('err.notFolder');
    }
    if (path.resolve(destDir) === path.dirname(source)) {
      return source;
    }
    const relCheck = path.relative(source, destDir);
    if (relCheck === '' || (!relCheck.startsWith('..') && !path.isAbsolute(relCheck))) {
      throw new Error('err.moveIntoSelf');
    }
    const target = path.join(destDir, path.basename(source));
    resolveInWorkspace(state, target);
    if (await pathExists(target)) {
      throw new Error('err.targetExists');
    }
    await fs.rename(source, target);
    pushHistory(state, { kind: 'rename', action: 'move', from: source, to: target });
    return target;
  });

  ipcMain.handle('fs:remove', async (event, target: string) => {
    const state = getState(event);
    const resolved = resolveInWorkspace(state, target);
    if (state.workspaceRoot && resolved === path.resolve(state.workspaceRoot)) {
      throw new Error('err.deleteRoot');
    }
    if (deleteMode === 'permanent') {
      await fs.rm(resolved, { recursive: true, force: false });
    } else {
      // move to system trash instead of permanent delete
      await shell.trashItem(resolved);
    }
  });

  ipcMain.handle('fs:listFiles', async (event) => {
    const state = getState(event);
    if (!state.workspaceRoot) {
      return [];
    }
    const out: string[] = [];
    await walkFiles(state.workspaceRoot, out, 0);
    return out;
  });

  ipcMain.handle(
    'fs:scanWorkspace',
    (event, known: { path: string; mtimeMs: number }[] | null) =>
      scanWorkspace(getState(event), known),
  );

  ipcMain.handle(
    'lsp:open',
    (event, filePath: string, languageId: string, text: string) => {
      if (typeof filePath === 'string' && typeof text === 'string') {
        getState(event).lsp.didOpen(
          filePath,
          typeof languageId === 'string' ? languageId : '',
          text,
        );
      }
    },
  );

  ipcMain.handle('lsp:change', (event, filePath: string, text: string) => {
    if (typeof filePath === 'string' && typeof text === 'string') {
      getState(event).lsp.didChange(filePath, text);
    }
  });

  ipcMain.handle('lsp:close', (event, filePath: string) => {
    if (typeof filePath === 'string') {
      getState(event).lsp.didClose(filePath);
    }
  });

  ipcMain.handle('lsp:setFiles', (event, paths: string[]) => {
    if (Array.isArray(paths)) {
      getState(event).lsp.setFiles(
        paths.filter((p): p is string => typeof p === 'string'),
      );
    }
  });

  ipcMain.handle('lsp:refresh', (event) => {
    getState(event).lsp.requestRefresh();
  });

  ipcMain.handle('lsp:getStatuses', (event) => getState(event).lsp.getStatuses());

  ipcMain.handle('lsp:documentSymbols', (event, filePath: string) => {
    if (typeof filePath !== 'string') {
      return null;
    }
    return getState(event).lsp.documentSymbols(filePath);
  });

  ipcMain.handle('lsp:setOfflineMode', (event, enabled: boolean) => {
    getState(event).lsp.setOfflineMode(Boolean(enabled));
  });

  ipcMain.handle(
    'lsp:complete',
    (event, filePath: string, position: { line: number; character: number }) => {
      const state = getState(event);
      if (typeof filePath !== 'string') {
        return [];
      }
      const pos =
        position && typeof position.line === 'number' && typeof position.character === 'number'
          ? position
          : { line: 0, character: 0 };
      return state.lsp.complete(filePath, pos);
    },
  );

  ipcMain.handle('clipboard:read', () => clipboard.readText());

  ipcMain.handle('clipboard:write', (_event, text: string) => {
    if (typeof text === 'string') {
      clipboard.writeText(text);
    }
  });

  ipcMain.handle('app:getLocale', () => appLocale);

  ipcMain.handle('app:setLocale', (_event, locale: string) => {
    if (isLocale(locale)) {
      appLocale = locale;
      for (const state of windows.values()) {
        state.lsp.notifyLocaleChanged();
      }
    }
  });

  ipcMain.handle('search:run', (event, raw: unknown): Promise<SearchRunResult> => {
    const state = getState(event);
    const opts = sanitizeSearchOptions(raw);
    if (!state.workspaceRoot) {
      return Promise.resolve({ matches: [], truncated: false, fileCount: 0 });
    }
    return runSearch(state.workspaceRoot, opts, getRipgrepPath());
  });

  ipcMain.handle(
    'search:replaceAll',
    async (event, raw: unknown, replacement: unknown, rawSkip: unknown): Promise<ReplaceAllResult> => {
      const state = getState(event);
      const opts = sanitizeSearchOptions(raw);
      if (!state.workspaceRoot) {
        throw new Error('err.openFolderFirst');
      }
      const skip = Array.isArray(rawSkip)
        ? rawSkip.filter((p): p is string => typeof p === 'string')
        : [];
      const outcome = await replaceAll(
        state.workspaceRoot,
        opts,
        typeof replacement === 'string' ? replacement : '',
        skip,
        getRipgrepPath(),
      );
      if (outcome.changes.length > 0) {
        pushHistory(state, {
          kind: 'replace',
          action: 'replaceAll',
          changes: outcome.changes,
        });
      }
      return outcome.summary;
    },
  );

  ipcMain.handle('search:replaceOne', async (event, raw: unknown): Promise<boolean> => {
    const state = getState(event);
    const p = (raw ?? {}) as Partial<ReplaceOneParams>;
    if (typeof p.path !== 'string') {
      throw new Error('err.invalidFolderPath');
    }
    const resolved = resolveInWorkspace(state, p.path);
    const outcome = await replaceOne(resolved, {
      path: resolved,
      line: typeof p.line === 'number' ? p.line : 0,
      column: typeof p.column === 'number' ? p.column : 0,
      matchText: typeof p.matchText === 'string' ? p.matchText : '',
      replacement: typeof p.replacement === 'string' ? p.replacement : '',
      preserveCase: Boolean(p.preserveCase),
    });
    if (outcome.ok && outcome.change) {
      pushHistory(state, {
        kind: 'replace',
        action: 'replaceOne',
        changes: [outcome.change],
      });
    }
    return outcome.ok;
  });

  ipcMain.handle('app:setDeleteMode', (_event, mode: string) => {
    deleteMode = mode === 'permanent' ? 'permanent' : 'trash';
  });

  ipcMain.handle('history:undo', async (event): Promise<HistoryResult> => {
    const state = getState(event);
    const entry = state.history.pop();
    if (!entry) {
      return { ok: false };
    }
    if (entry.kind === 'replace') {
      for (const change of entry.changes) {
        await fs.writeFile(change.path, change.before, 'utf8');
      }
      state.redoStack.push(entry);
      return { ok: true, action: entry.action };
    }
    try {
      await fs.rename(entry.to, entry.from);
    } catch (err) {
      state.history.push(entry);
      throw err;
    }
    state.redoStack.push(entry);
    return { ok: true, action: 'rename', remapOld: entry.to, remapNew: entry.from };
  });

  ipcMain.handle('history:redo', async (event): Promise<HistoryResult> => {
    const state = getState(event);
    const entry = state.redoStack.pop();
    if (!entry) {
      return { ok: false };
    }
    if (entry.kind === 'replace') {
      for (const change of entry.changes) {
        await fs.writeFile(change.path, change.after, 'utf8');
      }
      state.history.push(entry);
      return { ok: true, action: entry.action };
    }
    try {
      await fs.rename(entry.from, entry.to);
    } catch (err) {
      state.redoStack.push(entry);
      throw err;
    }
    state.history.push(entry);
    return { ok: true, action: 'rename', remapOld: entry.from, remapNew: entry.to };
  });

  ipcMain.handle('bg:getAll', async (): Promise<BgImages> => ({
    editor: await readBgSlot('editor'),
    sidebar: await readBgSlot('sidebar'),
    panel: await readBgSlot('panel'),
  }));

  ipcMain.handle('bg:pick', async (event, slot: BgSlot): Promise<string | null> => {
    if (!BG_SLOTS.has(slot)) {
      throw new Error('err.badImage');
    }
    const options: Electron.OpenDialogOptions = {
      title: '选择背景图片',
      properties: ['openFile'],
      filters: [{ name: 'Images', extensions: ['png', 'jpg', 'jpeg', 'webp', 'gif', 'bmp', 'svg'] }],
    };
    const parent = dialogParent(event);
    const result = parent
      ? await dialog.showOpenDialog(parent, options)
      : await dialog.showOpenDialog(options);
    if (result.canceled || result.filePaths.length === 0) {
      return null;
    }
    const source = result.filePaths[0];
    const ext = path.extname(source).toLowerCase();
    const mime = BG_MIME[ext];
    if (!mime) {
      throw new Error('err.badImage');
    }
    const stat = await fs.stat(source);
    if (stat.size > MAX_BG_SIZE) {
      throw new Error('err.imageTooLarge');
    }
    const buf = await fs.readFile(source);
    const dir = bgDir();
    await fs.mkdir(dir, { recursive: true });
    await removeBgFiles(slot);
    await fs.writeFile(path.join(dir, `${slot}${ext}`), buf);
    return `batbg://bg/${slot}?v=${Date.now()}`;
  });

  ipcMain.handle('bg:clear', async (_event, slot: BgSlot) => {
    if (BG_SLOTS.has(slot)) {
      await removeBgFiles(slot);
    }
  });

  ipcMain.handle('window:confirmClose', (event) => {
    const state = getState(event);
    state.forceClose = true;
    const win = state.win;
    if (!win.isDestroyed()) {
      win.close();
    }
    if (quitRequested) {
      quitRequested = false;
      app.quit();
    }
  });

  ipcMain.handle('git:status', (event) => {
    const state = getState(event);
    if (!state.workspaceRoot) {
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
    return gitOps.status(state.workspaceRoot);
  });

  ipcMain.handle('git:stage', (event, paths: string[]) => {
    const state = getState(event);
    if (!state.workspaceRoot) {
      throw new Error('err.openFolderFirst');
    }
    const list = Array.isArray(paths) ? paths.filter((p): p is string => typeof p === 'string') : [];
    return gitOps.stage(state.workspaceRoot, list);
  });

  ipcMain.handle('git:unstage', (event, paths: string[]) => {
    const state = getState(event);
    if (!state.workspaceRoot) {
      throw new Error('err.openFolderFirst');
    }
    const list = Array.isArray(paths) ? paths.filter((p): p is string => typeof p === 'string') : [];
    return gitOps.unstage(state.workspaceRoot, list);
  });

  ipcMain.handle(
    'git:discard',
    async (event, raw: { path?: string; untracked?: boolean }) => {
      const state = getState(event);
      if (!state.workspaceRoot) {
        throw new Error('err.openFolderFirst');
      }
      if (typeof raw?.path !== 'string') {
        throw new Error('err.invalidFolderPath');
      }
      if (raw.untracked) {
        if (deleteMode === 'permanent') {
          await fs.rm(raw.path, { recursive: true, force: false });
        } else {
          await shell.trashItem(raw.path);
        }
        return;
      }
      await gitOps.discard(state.workspaceRoot, raw.path);
    },
  );

  ipcMain.handle('git:commit', (event, message: string) => {
    const state = getState(event);
    if (!state.workspaceRoot) {
      throw new Error('err.openFolderFirst');
    }
    return gitOps.commit(state.workspaceRoot, typeof message === 'string' ? message : '');
  });

  ipcMain.handle('git:branches', (event) => {
    const state = getState(event);
    if (!state.workspaceRoot) {
      return [];
    }
    return gitOps.branches(state.workspaceRoot);
  });

  ipcMain.handle('git:checkout', (event, name: string) => {
    const state = getState(event);
    if (!state.workspaceRoot) {
      throw new Error('err.openFolderFirst');
    }
    if (typeof name !== 'string' || !name.trim()) {
      throw new Error('err.invalidName');
    }
    return gitOps.checkout(state.workspaceRoot, name.trim());
  });

  ipcMain.handle('git:createBranch', (event, name: string) => {
    const state = getState(event);
    if (!state.workspaceRoot) {
      throw new Error('err.openFolderFirst');
    }
    return gitOps.createBranch(state.workspaceRoot, typeof name === 'string' ? name : '');
  });

  ipcMain.handle('git:log', (event, limit?: number) => {
    const state = getState(event);
    if (!state.workspaceRoot) {
      return { commits: [], head: '' };
    }
    return gitOps.log(state.workspaceRoot, typeof limit === 'number' ? limit : 80);
  });

  ipcMain.handle('git:show', (event, rev: string, filePath: string) => {
    const state = getState(event);
    if (!state.workspaceRoot || typeof filePath !== 'string' || typeof rev !== 'string') {
      return null;
    }
    if (!/^(?:HEAD|index|[0-9a-fA-F]{4,64}\^?)$/.test(rev)) {
      return null;
    }
    return gitOps.show(state.workspaceRoot, rev, filePath);
  });

  ipcMain.handle('git:worktreeFile', (_event, filePath: string) => {
    if (typeof filePath !== 'string') {
      return null;
    }
    return gitOps.worktreeFile(filePath);
  });

  ipcMain.handle('git:diff', (event, raw: { path?: string; staged?: boolean }) => {
    const state = getState(event);
    if (!state.workspaceRoot || typeof raw?.path !== 'string') {
      return null;
    }
    return gitOps.diffFile(state.workspaceRoot, raw.path, Boolean(raw.staged));
  });

  ipcMain.handle('git:stageHunk', (event, filePath: string, hunkIndex: number) => {
    const state = getState(event);
    if (!state.workspaceRoot) {
      throw new Error('err.openFolderFirst');
    }
    if (typeof filePath !== 'string' || !Number.isInteger(hunkIndex)) {
      throw new Error('err.invalidName');
    }
    return gitOps.stageHunk(state.workspaceRoot, filePath, hunkIndex);
  });

  ipcMain.handle('git:unstageHunk', (event, filePath: string, hunkIndex: number) => {
    const state = getState(event);
    if (!state.workspaceRoot) {
      throw new Error('err.openFolderFirst');
    }
    if (typeof filePath !== 'string' || !Number.isInteger(hunkIndex)) {
      throw new Error('err.invalidName');
    }
    return gitOps.unstageHunk(state.workspaceRoot, filePath, hunkIndex);
  });

  ipcMain.handle('git:discardHunk', (event, filePath: string, hunkIndex: number) => {
    const state = getState(event);
    if (!state.workspaceRoot) {
      throw new Error('err.openFolderFirst');
    }
    if (typeof filePath !== 'string' || !Number.isInteger(hunkIndex)) {
      throw new Error('err.invalidName');
    }
    return gitOps.discardHunk(state.workspaceRoot, filePath, hunkIndex);
  });

  ipcMain.handle('git:fileLog', (event, filePath: string, limit?: number) => {
    const state = getState(event);
    if (!state.workspaceRoot || typeof filePath !== 'string') {
      return [];
    }
    return gitOps.fileLog(state.workspaceRoot, filePath, typeof limit === 'number' ? limit : 80);
  });

  ipcMain.handle('git:blame', (event, filePath: string) => {
    const state = getState(event);
    if (!state.workspaceRoot || typeof filePath !== 'string') {
      return null;
    }
    return gitOps.blame(state.workspaceRoot, filePath);
  });

  ipcMain.handle('window:setTheme', (event, theme: string) => {
    const win = BrowserWindow.fromWebContents(event.sender);
    if (!win) {
      return;
    }
    const light = theme === 'light';
    try {
      win.setBackgroundColor(light ? '#ffffff' : '#1e1e1e');
    } catch {
      // window gone
    }
    try {
      win.setTitleBarOverlay({
        color: light ? '#dddddd' : '#3c3c3c',
        symbolColor: light ? '#333333' : '#cccccc',
        height: 35,
      });
    } catch {
      // not a windows overlay titlebar (mac/linux)
    }
  });

  ipcMain.handle('terminal:create', async (event, rawCwd: unknown, rawCols: unknown, rawRows: unknown) => {
    const cols =
      typeof rawCols === 'number' && Number.isFinite(rawCols) ? Math.max(2, Math.floor(rawCols)) : 80;
    const rows =
      typeof rawRows === 'number' && Number.isFinite(rawRows) ? Math.max(1, Math.floor(rawRows)) : 24;
    await loadShellBinDirs();
    return spawnTerminal(getState(event), typeof rawCwd === 'string' ? rawCwd : undefined, cols, rows);
  });

  ipcMain.handle('terminal:write', (event, id: number, data: string) => {
    const state = getState(event);
    const term = typeof id === 'number' ? state.terminals.get(id) : undefined;
    if (term && typeof data === 'string') {
      term.write(data);
    }
  });

  ipcMain.handle('terminal:resize', (event, id: number, cols: number, rows: number) => {
    const state = getState(event);
    const term = typeof id === 'number' ? state.terminals.get(id) : undefined;
    if (term && Number.isFinite(cols) && Number.isFinite(rows)) {
      try {
        term.resize(Math.max(2, Math.floor(cols)), Math.max(1, Math.floor(rows)));
      } catch {
        // terminal already exited
      }
    }
  });

  ipcMain.handle('terminal:kill', (event, id: number) => {
    const state = getState(event);
    const term = typeof id === 'number' ? state.terminals.get(id) : undefined;
    if (term) {
      state.terminals.delete(id);
      try {
        term.kill();
      } catch {
        // already gone
      }
    }
  });
}

// real pseudoterminal session backed by node-pty (conpty on Windows)
function spawnTerminal(
  state: WindowState,
  rawCwd: string | undefined,
  cols: number,
  rows: number,
): TerminalInfo | null {
  let cwd = state.workspaceRoot ?? os.homedir();
  if (rawCwd) {
    try {
      cwd = resolveInWorkspace(state, rawCwd);
    } catch {
      // fall back to workspace root
    }
  }
  const file = isWin ? 'powershell.exe' : process.env.SHELL || (isMac ? '/bin/zsh' : '/bin/bash');
  // login shell so PATH from .zprofile/.bash_profile is loaded when launched from Finder
  const shellArgs = isWin ? [] : ['-l'];
  const env: Record<string, string> = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (typeof value === 'string') {
      env[key] = value;
    }
  }
  // merge login shell env (launchd apps miss PATH/LANG etc.)
  Object.assign(env, getResolvedShellEnv());
  env.TERM = 'xterm-256color';
  env.COLORTERM = 'truecolor';
  // make sure programs like nano/vim render and accept multibyte (CJK) text properly
  const currentLocale = env.LC_ALL || env.LC_CTYPE || env.LANG || '';
  if (!/utf-?8/i.test(currentLocale)) {
    const utf8 = isMac ? 'en_US.UTF-8' : 'C.UTF-8';
    if (env.LC_ALL) {
      delete env.LC_ALL;
    }
    env.LANG = utf8;
    env.LC_CTYPE = utf8;
  }
  let proc: IPty;
  try {
    proc = spawnPty(file, shellArgs, {
      name: 'xterm-256color',
      cols,
      rows,
      cwd,
      env,
    });
  } catch {
    return null;
  }
  const id = nextTerminalId;
  nextTerminalId += 1;
  state.terminals.set(id, proc);
  const send = (channel: string, payload: unknown): void => {
    if (!state.win.isDestroyed()) {
      state.win.webContents.send(channel, payload);
    }
  };
  proc.onData((data) => {
    send('terminal:data', { id, data });
  });
  proc.onExit(({ exitCode }) => {
    state.terminals.delete(id);
    send('terminal:exit', { id, code: exitCode });
  });
  return { id, shell: path.basename(file), cwd };
}

const BG_SLOTS = new Set<string>(['editor', 'sidebar', 'panel']);
const MAX_BG_SIZE = 20 * 1024 * 1024;
const BG_MIME: Record<string, string> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.bmp': 'image/bmp',
  '.svg': 'image/svg+xml',
};

function bgDir(): string {
  return path.join(app.getPath('userData'), 'backgrounds');
}

async function removeBgFiles(slot: string): Promise<void> {
  const dir = bgDir();
  let names: string[] = [];
  try {
    names = await fs.readdir(dir);
  } catch {
    return;
  }
  for (const name of names) {
    if (name.startsWith(`${slot}.`)) {
      await fs.rm(path.join(dir, name), { force: true }).catch(() => {});
    }
  }
}

async function findBgFile(slot: string): Promise<{ file: string; mime: string } | null> {
  const dir = bgDir();
  let names: string[] = [];
  try {
    names = await fs.readdir(dir);
  } catch {
    return null;
  }
  const file = names.find(
    (n) => n.startsWith(`${slot}.`) && Boolean(BG_MIME[path.extname(n).toLowerCase()]),
  );
  if (!file) {
    return null;
  }
  return { file, mime: BG_MIME[path.extname(file).toLowerCase()] };
}

async function readBgSlot(slot: string): Promise<string | null> {
  const found = await findBgFile(slot);
  if (!found) {
    return null;
  }
  try {
    const stat = await fs.stat(path.join(bgDir(), found.file));
    return `batbg://bg/${slot}?v=${Math.floor(stat.mtimeMs)}`;
  } catch {
    return null;
  }
}

async function handleBgRequest(request: Request): Promise<Response> {
  try {
    const url = new URL(request.url);
    const slot = url.pathname.replace(/^\//, '');
    if (!BG_SLOTS.has(slot)) {
      return new Response('Not found', { status: 404 });
    }
    const found = await findBgFile(slot);
    if (!found) {
      return new Response('Not found', { status: 404 });
    }
    const buf = await fs.readFile(path.join(bgDir(), found.file));
    return new Response(new Uint8Array(buf), {
      status: 200,
      headers: { 'content-type': found.mime, 'cache-control': 'no-store' },
    });
  } catch {
    return new Response('Not found', { status: 404 });
  }
}

function sanitizeSearchOptions(raw: unknown): SearchRunOptions {
  const r = (raw ?? {}) as Partial<SearchRunOptions>;
  return {
    query: typeof r.query === 'string' ? r.query : '',
    caseSensitive: Boolean(r.caseSensitive),
    regex: Boolean(r.regex),
    wholeWord: Boolean(r.wholeWord),
    preserveCase: Boolean(r.preserveCase),
    include: typeof r.include === 'string' ? r.include : '',
    exclude: typeof r.exclude === 'string' ? r.exclude : '',
    onlyOpenEditors: Boolean(r.onlyOpenEditors),
    openPaths: Array.isArray(r.openPaths)
      ? r.openPaths.filter((p): p is string => typeof p === 'string')
      : [],
  };
}

function findInitialFolder(): string | null {
  const args = process.argv.slice(app.isPackaged ? 1 : 2);
  for (const arg of args) {
    if (!arg || arg.startsWith('-')) {
      continue;
    }
    try {
      if (statSync(arg).isDirectory()) {
        return path.resolve(arg);
      }
    } catch {
      // ignore invalid args (e.g. file passed to open)
    }
  }
  return null;
}

function buildMenu(): void {
  if (!isMac) {
    Menu.setApplicationMenu(null);
    return;
  }
  // macOS needs an app menu so Cmd+C/V/Q work; Cmd+W stays unbound for closing tabs
  const template: Electron.MenuItemConstructorOptions[] = [
    {
      label: app.name,
      submenu: [
        { role: 'about' },
        { type: 'separator' },
        { role: 'hide' },
        { role: 'hideOthers' },
        { role: 'unhide' },
        { type: 'separator' },
        { role: 'quit' },
      ],
    },
    {
      label: '编辑',
      submenu: [
        { role: 'undo' },
        { role: 'redo' },
        { type: 'separator' },
        { role: 'cut' },
        { role: 'copy' },
        { role: 'paste' },
        { role: 'selectAll' },
      ],
    },
    {
      label: '查看',
      submenu: [
        { role: 'reload' },
        { role: 'forceReload' },
        { role: 'toggleDevTools' },
        { type: 'separator' },
        { role: 'togglefullscreen' },
      ],
    },
    {
      label: '窗口',
      submenu: [{ role: 'minimize' }, { role: 'zoom' }, { role: 'front' }],
    },
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

function createWindow(initialRoot: string | null): BrowserWindow {
  // custom titlebar on win/mac, native frame stays on linux
  const titleBarOptions: Electron.BrowserWindowConstructorOptions = isMac
    ? { titleBarStyle: 'hiddenInset' }
    : isWin
      ? {
          titleBarStyle: 'hidden',
          titleBarOverlay: {
            color: '#3c3c3c',
            symbolColor: '#cccccc',
            height: 35,
          },
        }
      : {};

  const iconPath = app.isPackaged
    ? path.join(process.resourcesPath, 'icon.png')
    : path.join(app.getAppPath(), 'build', 'icon.png');
  const win = new BrowserWindow({
    width: 1360,
    height: 860,
    minWidth: 760,
    minHeight: 480,
    backgroundColor: '#1e1e1e',
    title: 'BatGCode',
    ...(existsSync(iconPath) ? { icon: iconPath } : {}),
    autoHideMenuBar: !isMac,
    show: true,
    ...titleBarOptions,
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      spellcheck: false,
    },
  });

  const wcId = win.webContents.id;
  const lsp = new LspManager(
    (channel, payload) => {
      if (!win.isDestroyed()) {
        win.webContents.send(channel, payload);
      }
    },
    () => appLocale,
  );
  const state: WindowState = {
    win,
    workspaceRoot: null,
    watcher: null,
    watchTimer: null,
    lsp,
    history: [],
    redoStack: [],
    forceClose: false,
    terminals: new Map(),
  };
  windows.set(wcId, state);

  win.on('close', (event) => {
    if (state.forceClose || win.webContents.isDestroyed()) {
      return;
    }
    // ask the renderer to confirm unsaved changes before closing
    event.preventDefault();
    win.webContents.send('app:close-requested');
  });

  win.webContents.on('before-input-event', (event, input) => {
    if (input.type === 'keyDown' && input.key === 'F12') {
      win.webContents.toggleDevTools();
      event.preventDefault();
    }
  });

  const devUrl = process.env.VITE_DEV_SERVER_URL;
  if (devUrl) {
    void win.loadURL(devUrl);
  } else {
    void win.loadFile(path.join(__dirname, '../dist/index.html'));
  }

  if (initialRoot) {
    void setWorkspace(state, initialRoot).catch(() => {
      // invalid folder arg, start without workspace
    });
  }

  win.on('closed', () => {
    for (const child of state.terminals.values()) {
      child.kill();
    }
    state.terminals.clear();
    lsp.dispose();
    if (state.watcher) {
      state.watcher.close();
      state.watcher = null;
    }
    if (state.watchTimer) {
      clearTimeout(state.watchTimer);
      state.watchTimer = null;
    }
    windows.delete(wcId);
  });

  return win;
}

const gotLock = app.requestSingleInstanceLock();

if (!gotLock) {
  app.quit();
} else {
  app.on('second-instance', () => {
    const win = BrowserWindow.getAllWindows()[0];
    if (win) {
      if (win.isMinimized()) {
        win.restore();
      }
      win.focus();
    }
  });

  void app.whenReady().then(() => {
    protocol.handle('batbg', handleBgRequest);
    appLocale = resolveLocale(app.getLocale());
    if (isMac && !app.isPackaged && app.dock) {
      const devIcon = path.join(app.getAppPath(), 'build', 'icon.png');
      if (existsSync(devIcon)) {
        app.dock.setIcon(devIcon);
      }
    }
    const initial = findInitialFolder();
    registerIpc();
    buildMenu();
    createWindow(initial);
    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0) {
        createWindow(null);
      }
    });
  });
}

app.on('window-all-closed', () => {
  if (!isMac) {
    app.quit();
  }
});

app.on('before-quit', () => {
  quitRequested = true;
});
