export interface DirEntry {
  name: string;
  path: string;
  isDir: boolean;
  mtimeMs: number;
}

export interface WorkspaceInfo {
  root: string;
  name: string;
}

export interface ReadFileResult {
  content: string;
  mtimeMs: number;
  size: number;
}

export type Platform = 'win32' | 'darwin' | 'linux';

export interface ScanFile {
  path: string;
  content: string;
  mtimeMs: number;
}

export interface ScanResult {
  files: ScanFile[];
  removed: string[];
  truncated: boolean;
}

export type DiagnosticSeverityDto = 'error' | 'warning' | 'info' | 'hint';

export interface LspDiagnosticDto {
  severity: DiagnosticSeverityDto;
  message: string;
  source: string;
  code: string;
  startLine: number;
  startCol: number;
  endLine: number;
  endCol: number;
}

export interface LspDiagnosticsPayload {
  path: string;
  diagnostics: LspDiagnosticDto[];
}

export interface LspCompletionItemDto {
  label: string;
  kind: number;
  detail: string;
  documentation: string;
  insertText: string;
  sortText: string;
  filterText: string;
}

export interface LspServerStatus {
  id: string;
  label: string;
  state: 'starting' | 'ready' | 'missing' | 'error';
  message: string;
}

export interface OpenWorkspaceFileResult {
  workspace: WorkspaceInfo;
  folderCount: number;
}

export interface SearchRunOptions {
  query: string;
  caseSensitive: boolean;
  regex: boolean;
  wholeWord: boolean;
  preserveCase: boolean;
  include: string;
  exclude: string;
  onlyOpenEditors: boolean;
  openPaths: string[];
}

export interface SearchMatch {
  path: string;
  line: number;
  column: number;
  endColumn: number;
  lineText: string;
  matchText: string;
}

export interface SearchRunResult {
  matches: SearchMatch[];
  truncated: boolean;
  fileCount: number;
}

export interface ReplaceAllResult {
  changedFiles: number;
  replacedCount: number;
}

export interface ReplaceOneParams {
  path: string;
  line: number;
  column: number;
  matchText: string;
  replacement: string;
  preserveCase?: boolean;
}

export type BgSlot = 'editor' | 'sidebar' | 'panel';

export interface BgImages {
  editor: string | null;
  sidebar: string | null;
  panel: string | null;
}

export type DeleteMode = 'trash' | 'permanent';

export interface GitEntry {
  path: string;
  relPath: string;
  indexStatus: string;
  worktreeStatus: string;
  untracked: boolean;
  conflicted: boolean;
  origPath?: string;
}

export interface GitStatus {
  isRepo: boolean;
  repoRoot: string;
  branch: string;
  detached: boolean;
  upstream: string;
  ahead: number;
  behind: number;
  entries: GitEntry[];
}

export interface GitRef {
  id: string;
  name: string;
  kind: 'head' | 'branch' | 'remote' | 'tag';
}

export interface GitStats {
  files: number;
  insertions: number;
  deletions: number;
}

export interface GitCommit {
  hash: string;
  shortHash: string;
  parents: string[];
  author: string;
  date: string;
  timestamp: number;
  subject: string;
  message: string;
  refs: GitRef[];
  stats: GitStats;
}

export interface GitLogResult {
  commits: GitCommit[];
  head: string;
}

export interface GitHunk {
  index: number;
  oldStart: number;
  oldLines: number;
  newStart: number;
  newLines: number;
  header: string;
}

export interface GitFileDiff {
  untracked: boolean;
  isNew: boolean;
  isBinary: boolean;
  hunks: GitHunk[];
}

export interface GitBlameLine {
  line: number;
  hash: string;
  shortHash: string;
  author: string;
  date: string;
  summary: string;
}

export interface OutlineSymbol {
  name: string;
  detail: string;
  kind: string;
  startLine: number;
  startColumn: number;
  endLine: number;
  endColumn: number;
  children: OutlineSymbol[];
}

export interface TerminalInfo {
  id: number;
  shell: string;
  cwd: string;
}

export interface HistoryResult {
  ok: boolean;
  action?: string;
  remapOld?: string;
  remapNew?: string;
}

export interface BatApi {
  platform: Platform;
  setDeleteMode(mode: DeleteMode): Promise<void>;
  historyUndo(): Promise<HistoryResult>;
  historyRedo(): Promise<HistoryResult>;
  gitStatus(): Promise<GitStatus>;
  gitStage(paths: string[]): Promise<void>;
  gitUnstage(paths: string[]): Promise<void>;
  gitDiscard(entry: { path: string; untracked: boolean }): Promise<void>;
  gitCommit(message: string): Promise<void>;
  gitBranches(): Promise<string[]>;
  gitCheckout(name: string): Promise<void>;
  gitCreateBranch(name: string): Promise<void>;
  gitLog(limit?: number): Promise<GitLogResult>;
  gitShow(rev: string, path: string): Promise<string | null>;
  gitWorktreeFile(path: string): Promise<string | null>;
  gitDiff(opts: { path: string; staged?: boolean }): Promise<GitFileDiff | null>;
  gitStageHunk(path: string, hunkIndex: number): Promise<void>;
  gitUnstageHunk(path: string, hunkIndex: number): Promise<void>;
  gitDiscardHunk(path: string, hunkIndex: number): Promise<void>;
  gitFileLog(path: string, limit?: number): Promise<GitCommit[]>;
  gitBlame(path: string): Promise<GitBlameLine[] | null>;
  confirmClose(): Promise<void>;
  onCloseRequested(cb: () => void): () => void;
  getAppLocale(): Promise<string>;
  setAppLocale(locale: string): Promise<void>;
  searchRun(opts: SearchRunOptions): Promise<SearchRunResult>;
  searchReplaceAll(
    opts: SearchRunOptions,
    replacement: string,
    skipPaths: string[],
  ): Promise<ReplaceAllResult>;
  searchReplaceOne(params: ReplaceOneParams): Promise<boolean>;
  bgGetAll(): Promise<BgImages>;
  bgPick(slot: BgSlot): Promise<string | null>;
  bgClear(slot: BgSlot): Promise<void>;
  openWorkspace(): Promise<WorkspaceInfo | null>;
  setWorkspace(root: string): Promise<WorkspaceInfo>;
  openWorkspaceFromFile(): Promise<OpenWorkspaceFileResult | null>;
  newWindow(): Promise<void>;
  closeWindow(): Promise<void>;
  pickFile(): Promise<string | null>;
  getWorkspace(): Promise<WorkspaceInfo | null>;
  readDir(dir: string): Promise<DirEntry[]>;
  readFile(file: string): Promise<ReadFileResult>;
  writeFile(file: string, content: string): Promise<number>;
  createFile(parentDir: string, name: string): Promise<string>;
  createDir(parentDir: string, name: string): Promise<string>;
  rename(oldPath: string, newName: string): Promise<string>;
  movePath(source: string, destDir: string): Promise<string>;
  remove(target: string): Promise<void>;
  listFiles(): Promise<string[]>;
  onFsChanged(cb: () => void): () => void;
  scanWorkspace(known: { path: string; mtimeMs: number }[] | null): Promise<ScanResult>;
  lspOpen(path: string, languageId: string, text: string): Promise<void>;
  lspChange(path: string, text: string): Promise<void>;
  lspClose(path: string): Promise<void>;
  lspSetFiles(paths: string[]): Promise<void>;
  lspRefresh(): Promise<void>;
  lspComplete(
    path: string,
    position: { line: number; character: number },
  ): Promise<LspCompletionItemDto[]>;
  lspDocumentSymbols(path: string): Promise<OutlineSymbol[] | null>;
  clipboardRead(): Promise<string>;
  clipboardWrite(text: string): Promise<void>;
  getLspStatuses(): Promise<LspServerStatus[]>;
  setOfflineMode(enabled: boolean): Promise<void>;
  onLspDiagnostics(cb: (payload: LspDiagnosticsPayload) => void): () => void;
  onLspStatuses(cb: (statuses: LspServerStatus[]) => void): () => void;
  terminalCreate(cwd?: string, cols?: number, rows?: number): Promise<TerminalInfo | null>;
  terminalWrite(id: number, data: string): Promise<void>;
  terminalResize(id: number, cols: number, rows: number): Promise<void>;
  terminalKill(id: number): Promise<void>;
  onTerminalData(cb: (id: number, data: string) => void): () => void;
  onTerminalExit(cb: (id: number, code: number | null) => void): () => void;
  setWindowTheme(theme: 'dark' | 'light'): Promise<void>;
}
