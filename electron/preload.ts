import { contextBridge, ipcRenderer } from 'electron';
import type {
  BatApi,
  BgImages,
  BgSlot,
  DeleteMode,
  DirEntry,
  GitBlameLine,
  GitCommit,
  GitFileDiff,
  GitLogResult,
  GitStatus,
  HistoryResult,
  LspCompletionItemDto,
  LspDiagnosticsPayload,
  LspServerStatus,
  OpenWorkspaceFileResult,
  OutlineSymbol,
  ReadFileResult,
  ReplaceAllResult,
  ReplaceOneParams,
  ScanResult,
  SearchRunOptions,
  SearchRunResult,
  TerminalInfo,
  WorkspaceInfo,
} from '../shared/types';

const api: BatApi = {
  platform: process.platform as BatApi['platform'],
  setDeleteMode: (mode: DeleteMode) =>
    ipcRenderer.invoke('app:setDeleteMode', mode) as Promise<void>,
  historyUndo: () => ipcRenderer.invoke('history:undo') as Promise<HistoryResult>,
  historyRedo: () => ipcRenderer.invoke('history:redo') as Promise<HistoryResult>,
  gitStatus: () => ipcRenderer.invoke('git:status') as Promise<GitStatus>,
  gitStage: (paths: string[]) => ipcRenderer.invoke('git:stage', paths) as Promise<void>,
  gitUnstage: (paths: string[]) => ipcRenderer.invoke('git:unstage', paths) as Promise<void>,
  gitDiscard: (entry: { path: string; untracked: boolean }) =>
    ipcRenderer.invoke('git:discard', entry) as Promise<void>,
  gitCommit: (message: string) => ipcRenderer.invoke('git:commit', message) as Promise<void>,
  gitBranches: () => ipcRenderer.invoke('git:branches') as Promise<string[]>,
  gitCheckout: (name: string) => ipcRenderer.invoke('git:checkout', name) as Promise<void>,
  gitCreateBranch: (name: string) =>
    ipcRenderer.invoke('git:createBranch', name) as Promise<void>,
  gitLog: (limit?: number) =>
    ipcRenderer.invoke('git:log', limit) as Promise<GitLogResult>,
  gitShow: (rev: string, filePath: string) =>
    ipcRenderer.invoke('git:show', rev, filePath) as Promise<string | null>,
  gitWorktreeFile: (filePath: string) =>
    ipcRenderer.invoke('git:worktreeFile', filePath) as Promise<string | null>,
  gitDiff: (opts: { path: string; staged?: boolean }) =>
    ipcRenderer.invoke('git:diff', opts) as Promise<GitFileDiff | null>,
  gitStageHunk: (filePath: string, hunkIndex: number) =>
    ipcRenderer.invoke('git:stageHunk', filePath, hunkIndex) as Promise<void>,
  gitUnstageHunk: (filePath: string, hunkIndex: number) =>
    ipcRenderer.invoke('git:unstageHunk', filePath, hunkIndex) as Promise<void>,
  gitDiscardHunk: (filePath: string, hunkIndex: number) =>
    ipcRenderer.invoke('git:discardHunk', filePath, hunkIndex) as Promise<void>,
  gitFileLog: (filePath: string, limit?: number) =>
    ipcRenderer.invoke('git:fileLog', filePath, limit) as Promise<GitCommit[]>,
  gitBlame: (filePath: string) =>
    ipcRenderer.invoke('git:blame', filePath) as Promise<GitBlameLine[] | null>,
  confirmClose: () => ipcRenderer.invoke('window:confirmClose') as Promise<void>,
  onCloseRequested: (cb: () => void) => {
    const listener = (): void => cb();
    ipcRenderer.on('app:close-requested', listener);
    return () => {
      ipcRenderer.removeListener('app:close-requested', listener);
    };
  },
  getAppLocale: () => ipcRenderer.invoke('app:getLocale') as Promise<string>,
  setAppLocale: (locale: string) =>
    ipcRenderer.invoke('app:setLocale', locale) as Promise<void>,
  searchRun: (opts: SearchRunOptions) =>
    ipcRenderer.invoke('search:run', opts) as Promise<SearchRunResult>,
  searchReplaceAll: (opts: SearchRunOptions, replacement: string, skipPaths: string[]) =>
    ipcRenderer.invoke(
      'search:replaceAll',
      opts,
      replacement,
      skipPaths,
    ) as Promise<ReplaceAllResult>,
  searchReplaceOne: (params: ReplaceOneParams) =>
    ipcRenderer.invoke('search:replaceOne', params) as Promise<boolean>,
  bgGetAll: () => ipcRenderer.invoke('bg:getAll') as Promise<BgImages>,
  bgPick: (slot: BgSlot) => ipcRenderer.invoke('bg:pick', slot) as Promise<string | null>,
  bgClear: (slot: BgSlot) => ipcRenderer.invoke('bg:clear', slot) as Promise<void>,
  openWorkspace: () =>
    ipcRenderer.invoke('workspace:open') as Promise<WorkspaceInfo | null>,
  setWorkspace: (root: string) =>
    ipcRenderer.invoke('workspace:set', root) as Promise<WorkspaceInfo>,
  openWorkspaceFromFile: () =>
    ipcRenderer.invoke('workspace:openFromFile') as Promise<OpenWorkspaceFileResult | null>,
  newWindow: () => ipcRenderer.invoke('window:new') as Promise<void>,
  closeWindow: () => ipcRenderer.invoke('window:close') as Promise<void>,
  pickFile: () => ipcRenderer.invoke('dialog:pickFile') as Promise<string | null>,
  getWorkspace: () =>
    ipcRenderer.invoke('workspace:get') as Promise<WorkspaceInfo | null>,
  readDir: (dir: string) =>
    ipcRenderer.invoke('fs:readDir', dir) as Promise<DirEntry[]>,
  readFile: (file: string) =>
    ipcRenderer.invoke('fs:readFile', file) as Promise<ReadFileResult>,
  writeFile: (file: string, content: string) =>
    ipcRenderer.invoke('fs:writeFile', file, content) as Promise<number>,
  createFile: (parentDir: string, name: string) =>
    ipcRenderer.invoke('fs:createFile', parentDir, name) as Promise<string>,
  createDir: (parentDir: string, name: string) =>
    ipcRenderer.invoke('fs:createDir', parentDir, name) as Promise<string>,
  rename: (oldPath: string, newName: string) =>
    ipcRenderer.invoke('fs:rename', oldPath, newName) as Promise<string>,
  movePath: (source: string, destDir: string) =>
    ipcRenderer.invoke('fs:move', source, destDir) as Promise<string>,
  remove: (target: string) =>
    ipcRenderer.invoke('fs:remove', target) as Promise<void>,
  listFiles: () => ipcRenderer.invoke('fs:listFiles') as Promise<string[]>,
  onFsChanged: (cb: () => void) => {
    const listener = (): void => cb();
    ipcRenderer.on('fs:changed', listener);
    return () => {
      ipcRenderer.removeListener('fs:changed', listener);
    };
  },
  scanWorkspace: (known: { path: string; mtimeMs: number }[] | null) =>
    ipcRenderer.invoke('fs:scanWorkspace', known) as Promise<ScanResult>,
  lspOpen: (path: string, languageId: string, text: string) =>
    ipcRenderer.invoke('lsp:open', path, languageId, text) as Promise<void>,
  lspChange: (path: string, text: string) =>
    ipcRenderer.invoke('lsp:change', path, text) as Promise<void>,
  lspClose: (path: string) =>
    ipcRenderer.invoke('lsp:close', path) as Promise<void>,
  lspSetFiles: (paths: string[]) =>
    ipcRenderer.invoke('lsp:setFiles', paths) as Promise<void>,
  lspRefresh: () => ipcRenderer.invoke('lsp:refresh') as Promise<void>,
  lspComplete: (path: string, position: { line: number; character: number }) =>
    ipcRenderer.invoke('lsp:complete', path, position) as Promise<LspCompletionItemDto[]>,
  lspDocumentSymbols: (path: string) =>
    ipcRenderer.invoke('lsp:documentSymbols', path) as Promise<OutlineSymbol[] | null>,
  clipboardRead: () => ipcRenderer.invoke('clipboard:read') as Promise<string>,
  clipboardWrite: (text: string) =>
    ipcRenderer.invoke('clipboard:write', text) as Promise<void>,
  getLspStatuses: () =>
    ipcRenderer.invoke('lsp:getStatuses') as Promise<LspServerStatus[]>,
  setOfflineMode: (enabled: boolean) =>
    ipcRenderer.invoke('lsp:setOfflineMode', enabled) as Promise<void>,
  onLspDiagnostics: (cb: (payload: LspDiagnosticsPayload) => void) => {
    const listener = (_event: unknown, payload: LspDiagnosticsPayload): void => cb(payload);
    ipcRenderer.on('lsp:diagnostics', listener);
    return () => {
      ipcRenderer.removeListener('lsp:diagnostics', listener);
    };
  },
  onLspStatuses: (cb: (statuses: LspServerStatus[]) => void) => {
    const listener = (_event: unknown, statuses: LspServerStatus[]): void => cb(statuses);
    ipcRenderer.on('lsp:statuses', listener);
    return () => {
      ipcRenderer.removeListener('lsp:statuses', listener);
    };
  },
  terminalCreate: (cwd?: string, cols?: number, rows?: number) =>
    ipcRenderer.invoke('terminal:create', cwd, cols, rows) as Promise<TerminalInfo | null>,
  terminalWrite: (id: number, data: string) =>
    ipcRenderer.invoke('terminal:write', id, data) as Promise<void>,
  terminalResize: (id: number, cols: number, rows: number) =>
    ipcRenderer.invoke('terminal:resize', id, cols, rows) as Promise<void>,
  terminalKill: (id: number) => ipcRenderer.invoke('terminal:kill', id) as Promise<void>,
  onTerminalData: (cb: (id: number, data: string) => void) => {
    const listener = (_event: unknown, payload: { id: number; data: string }): void =>
      cb(payload.id, payload.data);
    ipcRenderer.on('terminal:data', listener);
    return () => {
      ipcRenderer.removeListener('terminal:data', listener);
    };
  },
  onTerminalExit: (cb: (id: number, code: number | null) => void) => {
    const listener = (_event: unknown, payload: { id: number; code: number | null }): void =>
      cb(payload.id, payload.code);
    ipcRenderer.on('terminal:exit', listener);
    return () => {
      ipcRenderer.removeListener('terminal:exit', listener);
    };
  },
  setWindowTheme: (theme: 'dark' | 'light') =>
    ipcRenderer.invoke('window:setTheme', theme) as Promise<void>,
};

contextBridge.exposeInMainWorld('api', api);
