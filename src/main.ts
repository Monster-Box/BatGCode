import './style.css';
import logoUrl from './assets/batgcode.png';
import type * as Mon from 'monaco-editor';
import type {
  BgImages,
  BgSlot,
  DeleteMode,
  DirEntry,
  GitCommit,
  GitEntry,
  GitHunk,
  GitStatus,
  HistoryResult,
  LspDiagnosticsPayload,
  OutlineSymbol,
  SearchMatch,
  WorkspaceInfo,
} from '../shared/types';
import {
  configureLanguages,
  createEditor,
  detectLanguage,
  languageLabel,
  monaco,
  resetHoverDelegateFactory,
  setSemanticValidation,
} from './editor';
import { registerLspCompletions } from './completions';
import {
  applyStaticI18n,
  getLocale,
  resolveLocale,
  setLocale,
  t,
  type Locale,
} from './i18n';
import { GitView, type GitChangeGroup } from './git-view';
import { fileIcon, ICONS } from './icons';
import { MultiDiffView, type MultiDiffSection } from './multi-diff';
import { BottomPanel } from './bottom-panel';
import { extractSymbols, outlineIcon } from './outline';
import { ProblemsController, type ProblemItem, type ProblemsLevel } from './problems';
import { QuickDiffController } from './quick-diff';
import type { TerminalPanel } from './terminal';
import {
  getResolvedTheme,
  isThemeMode,
  monacoThemeId,
  resolveTheme,
  setResolvedTheme,
  type ResolvedTheme,
  type ThemeMode,
} from './theme';
import { SearchView } from './search-view';
import { WorkspaceScanner } from './workspace-scanner';
import {
  closeWindowModal,
  confirmModal,
  openQuickOpen,
  showContextMenu,
  showToast,
  unsavedModal,
  type ContextMenuItem,
} from './overlays';
import { createDropdown, createSlider, type DropdownHandle } from './widgets';

interface OpenFile {
  path: string;
  name: string;
  model: Mon.editor.ITextModel;
  viewState: Mon.editor.ICodeEditorViewState | null;
  savedVersion: number;
  savedContent: string;
  dirty: boolean;
  large: boolean;
}

interface RowData {
  name: string;
  path: string;
  isDir: boolean;
  depth: number;
  expanded: boolean;
  editing?: boolean;
}

interface TreeEditing {
  mode: 'new-file' | 'new-folder' | 'rename';
  parentPath: string;
  oldPath?: string;
  isDir: boolean;
  value: string;
}

interface BgOpacity {
  editor: number;
  sidebar: number;
  panel: number;
}

type ExplorerSortMode = 'default' | 'mixed' | 'filesFirst' | 'type' | 'modified';

function isExplorerSortMode(value: unknown): value is ExplorerSortMode {
  return (
    value === 'default' ||
    value === 'mixed' ||
    value === 'filesFirst' ||
    value === 'type' ||
    value === 'modified'
  );
}

interface AppSettings {
  largeFileMode: boolean;
  tsSemantic: boolean;
  offlineMode: boolean;
  autoSave: boolean;
  gitBlame: boolean;
  problemsLevel: ProblemsLevel;
  theme: ThemeMode;
  outlineHeight: number;
  outlineCollapsed: boolean;
  explorerSort: ExplorerSortMode;
  explorerSortReverse: boolean;
  explorerCompactFolders: boolean;
  explorerDecorations: boolean;
  locale: Locale | '';
  bgOpacity: BgOpacity;
  bgApplyTerminal: boolean;
  bgApplyOutline: boolean;
  sidebarWidth: number;
  deleteMode: DeleteMode;
}

const DEFAULT_BG_OPACITY: BgOpacity = { editor: 30, sidebar: 30, panel: 30 };

const LARGE_FILE_BYTES = 8 * 1024 * 1024;
const SETTINGS_KEY = 'batgcode.settings';
const RECENT_KEY = 'batgcode.recent';
const MAX_RECENT = 8;

const api = window.api;
const isMac = api.platform === 'darwin';

let editor!: Mon.editor.IStandaloneCodeEditor;
let problems!: ProblemsController;
let scanner!: WorkspaceScanner;
let searchView!: SearchView;
let gitView!: GitView;
let quickDiff!: QuickDiffController;
let multiDiff: MultiDiffView | null = null;
let multiDiffTabTitle: string | null = null;
let multiDiffActive = false;
let terminalPanel: TerminalPanel | null = null;
let bottomPanel!: BottomPanel;
let outlineSymbols: OutlineSymbol[] = [];
let latestGitStatus: GitStatus | null = null;
let outlineSeq = 0;
let outlineTimer: number | null = null;
let outlinePath: string | null = null;
let breadcrumbSig = '';
const outlineCollapsedKeys = new Set<string>();
let bgImages: BgImages = { editor: null, sidebar: null, panel: null };
let diffEditor: Mon.editor.IStandaloneDiffEditor | null = null;
let diffOriginalModel: Mon.editor.ITextModel | null = null;
let diffModifiedModel: Mon.editor.ITextModel | null = null;
let diffModifiedFromTab = false;
let diffMode: { path: string; staged: boolean; untracked: boolean; headBase: boolean } | null = null;
let diffHunks: GitHunk[] = [];
let diffHunkIndex = 0;
let closePromptOpen = false;
let workspace: WorkspaceInfo | null = null;
const expanded = new Set<string>();
let selectedPath: string | null = null;
let selectedIsDir = false;
let treeEditing: TreeEditing | null = null;
let editingInput: HTMLInputElement | null = null;
let treeEditCommitted = false;
const openFiles: OpenFile[] = [];
let activePath: string | null = null;
let syncing = false;
let explorerRenderToken = 0;
let fsRefreshTimer: number | null = null;
const lspChangeTimers = new Map<string, number>();
const autoSaveTimers = new Map<string, number>();
const modelPaths = new Map<string, string>();
let activeView: 'explorer' | 'search' | 'git' | 'settings' = 'explorer';
let settings: AppSettings = loadSettings();

function clampOpacity(value: unknown, fallback: number): number {
  const n = typeof value === 'number' && Number.isFinite(value) ? value : fallback;
  return Math.min(100, Math.max(0, Math.round(n)));
}

function loadSettings(): AppSettings {
  try {
    const raw = window.localStorage.getItem(SETTINGS_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<AppSettings>;
      const rawOp = (parsed.bgOpacity ?? {}) as Partial<BgOpacity>;
      const width =
        typeof parsed.sidebarWidth === 'number' && Number.isFinite(parsed.sidebarWidth)
          ? Math.min(640, Math.max(160, Math.round(parsed.sidebarWidth)))
          : 300;
      return {
        largeFileMode: parsed.largeFileMode !== false,
        tsSemantic: parsed.tsSemantic !== false,
        offlineMode: parsed.offlineMode === true,
        autoSave: parsed.autoSave === true,
        gitBlame: parsed.gitBlame === true,
        problemsLevel:
          parsed.problemsLevel === 'all' || parsed.problemsLevel === 'errorsWarnings'
            ? parsed.problemsLevel
            : 'vscode',
        theme: isThemeMode(parsed.theme) ? parsed.theme : 'dark',
        outlineHeight:
          typeof parsed.outlineHeight === 'number' && Number.isFinite(parsed.outlineHeight)
            ? Math.min(600, Math.max(60, Math.round(parsed.outlineHeight)))
            : 190,
        outlineCollapsed: parsed.outlineCollapsed === true,
        explorerSort: isExplorerSortMode(parsed.explorerSort) ? parsed.explorerSort : 'default',
        explorerSortReverse: parsed.explorerSortReverse === true,
        explorerCompactFolders: parsed.explorerCompactFolders !== false,
        explorerDecorations: parsed.explorerDecorations !== false,
        locale:
          parsed.locale === 'en' || parsed.locale === 'zh-CN' || parsed.locale === 'zh-TW'
            ? parsed.locale
            : '',
        bgOpacity: {
          editor: clampOpacity(rawOp.editor, DEFAULT_BG_OPACITY.editor),
          sidebar: clampOpacity(rawOp.sidebar, DEFAULT_BG_OPACITY.sidebar),
          panel: clampOpacity(rawOp.panel, DEFAULT_BG_OPACITY.panel),
        },
        bgApplyTerminal: parsed.bgApplyTerminal === true,
        bgApplyOutline: parsed.bgApplyOutline === true,
        sidebarWidth: width,
        deleteMode: parsed.deleteMode === 'permanent' ? 'permanent' : 'trash',
      };
    }
  } catch {
    // corrupted or unavailable storage, fall back to defaults
  }
  return {
    largeFileMode: true,
    tsSemantic: true,
    offlineMode: false,
    autoSave: false,
    gitBlame: false,
    problemsLevel: 'vscode',
    theme: 'dark',
    outlineHeight: 190,
    outlineCollapsed: false,
    explorerSort: 'default',
    explorerSortReverse: false,
    explorerCompactFolders: true,
    explorerDecorations: true,
    locale: '',
    bgOpacity: { ...DEFAULT_BG_OPACITY },
    bgApplyTerminal: false,
    bgApplyOutline: false,
    sidebarWidth: 300,
    deleteMode: 'trash',
  };
}

function saveSettings(): void {
  try {
    window.localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings));
  } catch {
    // storage unavailable, settings stay in memory only
  }
}

function loadRecent(): WorkspaceInfo[] {
  try {
    const raw = window.localStorage.getItem(RECENT_KEY);
    if (raw) {
      const parsed: unknown = JSON.parse(raw);
      if (Array.isArray(parsed)) {
        return parsed
          .filter(
            (r): r is WorkspaceInfo =>
              Boolean(r) &&
              typeof (r as WorkspaceInfo).root === 'string' &&
              typeof (r as WorkspaceInfo).name === 'string',
          )
          .slice(0, MAX_RECENT);
      }
    }
  } catch {
    // corrupted storage, start with empty list
  }
  return [];
}

function saveRecent(): void {
  try {
    window.localStorage.setItem(RECENT_KEY, JSON.stringify(recent));
  } catch {
    // storage unavailable, recent list stays in memory only
  }
}

let recent: WorkspaceInfo[] = loadRecent();

function addRecent(info: WorkspaceInfo): void {
  recent = [info, ...recent.filter((r) => r.root !== info.root)].slice(0, MAX_RECENT);
  saveRecent();
  renderRecent();
}

function removeRecent(root: string): void {
  recent = recent.filter((r) => r.root !== root);
  saveRecent();
  renderRecent();
}

function byId(id: string): HTMLElement {
  const el = document.getElementById(id);
  if (!el) {
    throw new Error(`missing element #${id}`);
  }
  return el;
}

const dom = {
  sidebar: byId('sidebar'),
  sidebarHeader: byId('sidebar-header'),
  workspaceName: byId('workspace-name'),
  tree: byId('tree'),
  searchView: byId('search-view'),
  gitView: byId('git-view'),
  sidebarResizer: byId('sidebar-resizer'),
  settingsView: byId('settings-view'),
  settingLargeFile: byId('setting-large-file') as HTMLInputElement,
  settingTsSemantic: byId('setting-ts-semantic') as HTMLInputElement,
  settingLocaleMount: byId('setting-locale-mount'),
  settingDeleteMount: byId('setting-delete-mount'),
  settingProblemsMount: byId('setting-problems-mount'),
  settingThemeMount: byId('setting-theme-mount'),
  settingExplorerSortMount: byId('setting-explorer-sort-mount'),
  settingExplorerReverse: byId('setting-explorer-reverse') as HTMLInputElement,
  settingExplorerCompact: byId('setting-explorer-compact') as HTMLInputElement,
  settingExplorerDecorations: byId('setting-explorer-decorations') as HTMLInputElement,
  bgSlots: byId('bg-slots'),
  settingBgTerminal: byId('setting-bg-terminal') as HTMLInputElement,
  settingBgOutline: byId('setting-bg-outline') as HTMLInputElement,
  tabs: byId('tabs'),
  breadcrumbs: byId('breadcrumbs'),
  outlinePanel: byId('outline-panel'),
  outlineHeader: byId('outline-header'),
  outlineTwisty: byId('outline-twisty'),
  outlineList: byId('outline-list'),
  outlineResizer: byId('outline-resizer'),
  tabsScrollLeft: byId('tabs-scroll-left') as HTMLButtonElement,
  tabsScrollRight: byId('tabs-scroll-right') as HTMLButtonElement,
  editorArea: byId('editor-area'),
  editorHost: byId('editor-host'),
  diffView: byId('diff-view'),
  diffTitle: byId('diff-title'),
  diffClose: byId('diff-close') as HTMLButtonElement,
  diffEditorHost: byId('diff-editor-host'),
  diffHunkBar: byId('diff-hunk-bar'),
  diffHunkPrev: byId('diff-hunk-prev') as HTMLButtonElement,
  diffHunkNext: byId('diff-hunk-next') as HTMLButtonElement,
  diffHunkLabel: byId('diff-hunk-label'),
  diffHunkStage: byId('diff-hunk-stage') as HTMLButtonElement,
  diffHunkDiscard: byId('diff-hunk-discard') as HTMLButtonElement,
  historyView: byId('history-view'),
  historyTitle: byId('history-title'),
  historyClose: byId('history-close') as HTMLButtonElement,
  historyList: byId('history-list'),
  welcome: byId('welcome'),
  welcomeLogo: byId('welcome-logo') as HTMLImageElement,
  welcomeOpenFile: byId('welcome-open-file') as HTMLButtonElement,
  welcomeOpenFolder: byId('welcome-open-folder') as HTMLButtonElement,
  recentList: byId('recent-list'),
  titlebarTitle: byId('titlebar-title'),
  btnTitlebarMenu: byId('btn-titlebar-menu'),
  btnExplorer: byId('btn-explorer'),
  btnSearch: byId('btn-search'),
  btnGit: byId('btn-git'),
  btnSettings: byId('btn-settings'),
  btnNewFile: byId('btn-new-file'),
  btnNewFolder: byId('btn-new-folder'),
  btnRefresh: byId('btn-refresh'),
  btnCollapse: byId('btn-collapse'),
  statusWorkspace: byId('status-workspace'),
  statusEol: byId('status-eol') as HTMLButtonElement,
  statusLanguage: byId('status-language'),
  statusCursor: byId('status-cursor'),
  statusDirty: byId('status-dirty'),
  modalBackdrop: byId('modal-backdrop'),
  quickOpen: byId('quick-open'),
};

function sepOf(p: string): string {
  return p.includes('\\') ? '\\' : '/';
}

function baseName(p: string): string {
  const idx = Math.max(p.lastIndexOf('/'), p.lastIndexOf('\\'));
  return idx >= 0 ? p.slice(idx + 1) : p;
}

function dirName(p: string): string {
  const idx = Math.max(p.lastIndexOf('/'), p.lastIndexOf('\\'));
  if (idx < 0) {
    return p;
  }
  if (idx === 2 && p[1] === ':') {
    return p.slice(0, 3);
  }
  return p.slice(0, idx);
}

function relativeToRoot(p: string, root: string): string {
  const sep = sepOf(root);
  const prefix = root.endsWith(sep) ? root : root + sep;
  const rel = p.startsWith(prefix) ? p.slice(prefix.length) : p;
  return rel.split(/[\\/]/).join('/');
}

function isSameOrInside(target: string, base: string): boolean {
  if (target === base) {
    return true;
  }
  const sep = sepOf(base);
  return target.startsWith(base.endsWith(sep) ? base : base + sep);
}

function detectEol(content: string): 'LF' | 'CRLF' {
  const idx = content.indexOf('\n');
  if (idx > 0 && content.charCodeAt(idx - 1) === 13) {
    return 'CRLF';
  }
  return 'LF';
}

function friendlyError(err: unknown): string {
  const raw = err instanceof Error ? err.message : String(err);
  const marker = 'Error: ';
  const idx = raw.lastIndexOf(marker);
  const msg = idx >= 0 ? raw.slice(idx + marker.length) : raw;
  return msg.startsWith('err.') ? t(msg) : msg;
}

function editorHasFocus(): boolean {
  const el = document.activeElement;
  return el instanceof HTMLElement && el.closest('.editor-host') !== null;
}

/* ---------- explorer ---------- */

function createTreeRow(data: RowData): HTMLElement {
  const row = document.createElement('div');
  row.className = 'tree-row';
  row.style.paddingLeft = `${10 + data.depth * 14}px`;

  const twisty = document.createElement('span');
  twisty.className = 'twisty';

  const icon = document.createElement('span');
  icon.className = 'tree-icon';

  if (data.editing) {
    row.classList.add('editing');
    if (data.isDir) {
      icon.classList.add('folder');
      icon.innerHTML = ICONS.folder;
    } else {
      icon.innerHTML = fileIcon(data.name);
    }
    const input = document.createElement('input');
    input.className = 'tree-input';
    input.type = 'text';
    input.spellcheck = false;
    input.value = data.name;
    input.addEventListener('input', () => {
      if (treeEditing) {
        treeEditing.value = input.value;
      }
      if (data.isDir) {
        icon.classList.add('folder');
        icon.style.color = '';
        icon.innerHTML = ICONS.folder;
      } else {
        icon.classList.remove('folder');
        icon.innerHTML = fileIcon(input.value);
      }
    });
    input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        e.stopPropagation();
        editingInput = null;
        void commitTreeEdit();
      } else if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        editingInput = null;
        cancelTreeEdit();
      }
    });
    input.addEventListener('blur', () => {
      if (editingInput !== input) {
        return;
      }
      editingInput = null;
      void commitTreeEdit();
    });
    editingInput = input;
    row.append(twisty, icon, input);
    return row;
  }

  if (data.path === selectedPath) {
    row.classList.add('selected');
  }
  row.dataset.path = data.path;
  row.dataset.isdir = data.isDir ? '1' : '0';
  row.draggable = true;

  if (data.isDir) {
    twisty.innerHTML = data.expanded ? ICONS.chevronDown : ICONS.chevronRight;
  }

  if (data.isDir) {
    icon.classList.add('folder');
    icon.innerHTML = data.expanded ? ICONS.folderOpen : ICONS.folder;
  } else {
    icon.innerHTML = fileIcon(data.name);
  }

  const name = document.createElement('span');
  name.className = 'tree-name';
  name.textContent = data.name;

  row.append(twisty, icon, name);
  return row;
}

function compareNames(a: string, b: string): number {
  return a.localeCompare(b, undefined, { numeric: true, sensitivity: 'base' });
}

function extOf(name: string): string {
  const idx = name.lastIndexOf('.');
  return idx > 0 ? name.slice(idx + 1).toLowerCase() : '';
}

function sortDirEntries(entries: DirEntry[], mode: ExplorerSortMode, reverse: boolean): DirEntry[] {
  const dirsFirst = (a: DirEntry, b: DirEntry): number => {
    if (a.isDir !== b.isDir) {
      return a.isDir ? -1 : 1;
    }
    return 0;
  };
  const sorted = entries.slice().sort((a, b) => {
    let res = 0;
    if (mode === 'mixed') {
      res = compareNames(a.name, b.name);
    } else if (mode === 'filesFirst') {
      if (a.isDir !== b.isDir) {
        res = a.isDir ? 1 : -1;
      } else {
        res = compareNames(a.name, b.name);
      }
    } else if (mode === 'type') {
      res = dirsFirst(a, b);
      if (res === 0 && !a.isDir) {
        res = extOf(a.name).localeCompare(extOf(b.name)) || compareNames(a.name, b.name);
      } else if (res === 0) {
        res = compareNames(a.name, b.name);
      }
    } else if (mode === 'modified') {
      res = dirsFirst(a, b);
      if (res === 0) {
        res = b.mtimeMs - a.mtimeMs || compareNames(a.name, b.name);
      }
    } else {
      res = dirsFirst(a, b) || compareNames(a.name, b.name);
    }
    return reverse ? -res : res;
  });
  return sorted;
}

async function readSortedDir(dir: string): Promise<DirEntry[] | null> {
  try {
    const entries = await api.readDir(dir);
    return sortDirEntries(entries, settings.explorerSort, settings.explorerSortReverse);
  } catch {
    return null;
  }
}

const MAX_COMPACT_DEPTH = 12;

async function collectRows(dir: string, depth: number, out: RowData[]): Promise<void> {
  const entries = await readSortedDir(dir);
  if (!entries) {
    return;
  }
  if (treeEditing && treeEditing.mode !== 'rename' && treeEditing.parentPath === dir) {
    out.push({
      name: treeEditing.value,
      path: '',
      isDir: treeEditing.mode === 'new-folder',
      depth,
      expanded: false,
      editing: true,
    });
  }
  for (const entry of entries) {
    if (treeEditing?.mode === 'rename' && entry.path === treeEditing.oldPath) {
      out.push({
        name: treeEditing.value,
        path: entry.path,
        isDir: entry.isDir,
        depth,
        expanded: false,
        editing: true,
      });
      continue;
    }
    if (!entry.isDir) {
      out.push({
        name: entry.name,
        path: entry.path,
        isDir: false,
        depth,
        expanded: false,
      });
      continue;
    }
    let displayName = entry.name;
    let targetPath = entry.path;
    let isExpanded = expanded.has(targetPath);
    if (settings.explorerCompactFolders) {
      let children = await readSortedDir(targetPath);
      let guard = 0;
      while (children && children.length === 1 && children[0].isDir && guard < MAX_COMPACT_DEPTH) {
        const sole = children[0];
        // keep the chain open when an inline edit targets something inside it
        const targetsInside =
          treeEditing !== null &&
          ((treeEditing.oldPath !== undefined && isSameOrInside(treeEditing.oldPath, targetPath)) ||
            isSameOrInside(treeEditing.parentPath, targetPath));
        if (targetsInside) {
          isExpanded = true;
          break;
        }
        displayName = `${displayName}/${sole.name}`;
        targetPath = sole.path;
        isExpanded = isExpanded || expanded.has(targetPath);
        children = await readSortedDir(targetPath);
        guard += 1;
      }
    }
    out.push({
      name: displayName,
      path: targetPath,
      isDir: true,
      depth,
      expanded: isExpanded,
    });
    if (isExpanded) {
      await collectRows(targetPath, depth + 1, out);
    }
  }
}

function gitDecorationFor(entry: GitEntry): { char: string; cls: string } {
  if (entry.conflicted) {
    return { char: 'C', cls: 'git-conflict' };
  }
  if (entry.untracked) {
    return { char: 'U', cls: 'git-added' };
  }
  const ch = entry.worktreeStatus !== '.' ? entry.worktreeStatus : entry.indexStatus;
  switch (ch) {
    case 'A':
      return { char: 'A', cls: 'git-added' };
    case 'D':
      return { char: 'D', cls: 'git-deleted' };
    case 'R':
      return { char: 'R', cls: 'git-renamed' };
    case 'C':
      return { char: 'C', cls: 'git-renamed' };
    default:
      return { char: ch === '.' ? 'M' : ch, cls: 'git-modified' };
  }
}

function applyTreeDecorations(): void {
  const rows = dom.tree.querySelectorAll<HTMLElement>('.tree-row[data-path]');
  const entries = settings.explorerDecorations && latestGitStatus?.isRepo ? latestGitStatus.entries : [];
  for (const row of rows) {
    row.classList.remove(
      'git-modified',
      'git-added',
      'git-deleted',
      'git-renamed',
      'git-conflict',
    );
    const oldBadge = row.querySelector('.tree-git-badge');
    if (oldBadge) {
      oldBadge.remove();
    }
    if (entries.length === 0) {
      continue;
    }
    const path = row.dataset.path;
    if (!path) {
      continue;
    }
    const isDir = row.dataset.isdir === '1';
    if (isDir) {
      const hit = entries.find((en) => en.path !== path && isSameOrInside(en.path, path));
      if (hit) {
        row.classList.add(gitDecorationFor(hit).cls);
      }
    } else {
      const hit = entries.find((en) => en.path === path);
      if (hit) {
        const deco = gitDecorationFor(hit);
        row.classList.add(deco.cls);
        const badge = document.createElement('span');
        badge.className = `tree-git-badge ${deco.cls}`;
        badge.textContent = deco.char;
        row.appendChild(badge);
      }
    }
  }
}

async function renderExplorer(): Promise<void> {
  const token = ++explorerRenderToken;
  if (!workspace) {
    dom.tree.textContent = '';
    dom.workspaceName.hidden = true;
    const empty = document.createElement('div');
    empty.className = 'sidebar-empty';
    const text = document.createElement('p');
    text.textContent = t('sidebar.notOpened');
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'btn btn-primary';
    btn.textContent = t('sidebar.openFolder');
    btn.addEventListener('click', () => {
      void openWorkspaceDialog();
    });
    empty.append(text, btn);
    dom.tree.appendChild(empty);
    return;
  }

  dom.workspaceName.hidden = activeView !== 'explorer' || !workspace;
  dom.workspaceName.textContent = workspace.name.toUpperCase();
  dom.workspaceName.title = workspace.root;

  const rows: RowData[] = [
    {
      name: workspace.name,
      path: workspace.root,
      isDir: true,
      depth: 0,
      expanded: true,
    },
  ];
  await collectRows(workspace.root, 1, rows);
  if (token !== explorerRenderToken) {
    return;
  }
  const fragment = document.createDocumentFragment();
  for (const row of rows) {
    fragment.appendChild(createTreeRow(row));
  }
  // swap in one shot so the old tree never flashes empty while reading dirs
  dom.tree.replaceChildren(fragment);
  applyTreeDecorations();
  if (editingInput && treeEditing) {
    const input = editingInput;
    input.focus();
    if (treeEditing.mode === 'rename' && !treeEditing.isDir) {
      const dot = input.value.lastIndexOf('.');
      input.setSelectionRange(0, dot > 0 ? dot : input.value.length);
    } else {
      input.select();
    }
  }
}

function setSelection(path: string | null, isDir = false): void {
  selectedPath = path;
  selectedIsDir = isDir;
  dom.tree.querySelectorAll<HTMLElement>('.tree-row').forEach((row) => {
    row.classList.toggle('selected', row.dataset.path === path);
  });
}

function targetDir(): string | null {
  if (!workspace) {
    return null;
  }
  if (selectedPath) {
    return selectedIsDir ? selectedPath : dirName(selectedPath);
  }
  return workspace.root;
}

function cancelTreeEdit(): void {
  if (!treeEditing) {
    return;
  }
  treeEditing = null;
  editingInput = null;
  treeEditCommitted = false;
  void renderExplorer();
}

async function commitTreeEdit(): Promise<void> {
  if (!treeEditing || treeEditCommitted) {
    return;
  }
  const edit = treeEditing;
  const value = edit.value.trim();
  if (!value) {
    cancelTreeEdit();
    return;
  }
  treeEditCommitted = true;
  try {
    if (edit.mode === 'new-file') {
      const newPath = await api.createFile(edit.parentPath, value);
      treeEditing = null;
      treeEditCommitted = false;
      expanded.add(edit.parentPath);
      selectedPath = newPath;
      selectedIsDir = false;
      await renderExplorer();
      await openFile(newPath);
    } else if (edit.mode === 'new-folder') {
      const newPath = await api.createDir(edit.parentPath, value);
      treeEditing = null;
      treeEditCommitted = false;
      expanded.add(edit.parentPath);
      selectedPath = newPath;
      selectedIsDir = true;
      await renderExplorer();
    } else if (edit.mode === 'rename' && edit.oldPath) {
      if (value === baseName(edit.oldPath)) {
        cancelTreeEdit();
        return;
      }
      const newPath = await api.rename(edit.oldPath, value);
      treeEditing = null;
      treeEditCommitted = false;
      remapPaths(edit.oldPath, newPath);
      await renderExplorer();
    }
  } catch (err) {
    treeEditCommitted = false;
    showToast(friendlyError(err), 'error');
    void renderExplorer();
  }
}

async function newFileIn(dir: string): Promise<void> {
  if (!workspace) {
    return;
  }
  expanded.add(dir);
  treeEditing = { mode: 'new-file', parentPath: dir, isDir: false, value: '' };
  editingInput = null;
  treeEditCommitted = false;
  await renderExplorer();
}

async function newFolderIn(dir: string): Promise<void> {
  if (!workspace) {
    return;
  }
  expanded.add(dir);
  treeEditing = { mode: 'new-folder', parentPath: dir, isDir: true, value: '' };
  editingInput = null;
  treeEditCommitted = false;
  await renderExplorer();
}

function remapPaths(oldPath: string, newPath: string): void {
  const nextExpanded = new Set<string>();
  for (const p of expanded) {
    nextExpanded.add(
      isSameOrInside(p, oldPath) ? newPath + p.slice(oldPath.length) : p,
    );
  }
  expanded.clear();
  for (const p of nextExpanded) {
    expanded.add(p);
  }
  if (selectedPath && isSameOrInside(selectedPath, oldPath)) {
    selectedPath = newPath + selectedPath.slice(oldPath.length);
  }
  for (const file of openFiles) {
    if (isSameOrInside(file.path, oldPath)) {
      const prevPath = file.path;
      releaseLspDoc(prevPath);
      clearAutoSave(prevPath);
      file.path = newPath + file.path.slice(oldPath.length);
      file.name = baseName(file.path);
      modelPaths.set(file.model.uri.toString(), file.path);
      void api.lspOpen(file.path, file.model.getLanguageId(), file.model.getValue());
    }
  }
  if (activePath && isSameOrInside(activePath, oldPath)) {
    activePath = newPath + activePath.slice(oldPath.length);
  }
  renderTabs();
  updateTitle();
  quickDiff?.setActivePath(activePath);
  gitView?.scheduleRefresh();
}

async function moveEntry(sourcePath: string, destDir: string): Promise<void> {
  try {
    const newPath = await api.movePath(sourcePath, destDir);
    if (newPath === sourcePath) {
      return;
    }
    remapPaths(sourcePath, newPath);
    await renderExplorer();
    void scanner.sync();
  } catch (err) {
    showToast(friendlyError(err), 'error');
  }
}

async function renameEntry(oldPath: string, isDir: boolean): Promise<void> {
  treeEditing = {
    mode: 'rename',
    parentPath: dirName(oldPath),
    oldPath,
    isDir,
    value: baseName(oldPath),
  };
  editingInput = null;
  treeEditCommitted = false;
  await renderExplorer();
}

async function deleteEntry(target: string): Promise<void> {
  const name = baseName(target);
  const permanent = settings.deleteMode === 'permanent';
  const ok = await confirmModal({
    title: t('confirm.deleteTitle', { name }),
    message: permanent ? t('confirm.deleteMessagePermanent') : t('confirm.deleteMessage'),
    confirmText: t('confirm.delete'),
    danger: true,
  });
  if (!ok) {
    return;
  }
  try {
    await api.remove(target);
    const affected = openFiles.filter((f) => isSameOrInside(f.path, target));
    for (const f of affected) {
      await closeFile(f.path, true);
    }
    if (selectedPath && isSameOrInside(selectedPath, target)) {
      selectedPath = null;
      selectedIsDir = false;
    }
    expanded.delete(target);
    for (const p of [...expanded]) {
      if (isSameOrInside(p, target)) {
        expanded.delete(p);
      }
    }
    await renderExplorer();
  } catch (err) {
    showToast(friendlyError(err), 'error');
  }
}

function wireExplorer(): void {
  dom.tree.addEventListener('click', (e) => {
    const target = e.target as HTMLElement;
    const row = target.closest('.tree-row') as HTMLElement | null;
    if (!row) {
      return;
    }
    const path = row.dataset.path as string;
    const isDir = row.dataset.isdir === '1';
    if (isDir) {
      if (expanded.has(path)) {
        expanded.delete(path);
      } else {
        expanded.add(path);
      }
      setSelection(path, true);
      void renderExplorer();
    } else {
      void openFile(path);
    }
  });

  dom.tree.addEventListener('contextmenu', (e) => {
    const target = e.target as HTMLElement;
    const row = target.closest('.tree-row') as HTMLElement | null;
    if (!row || !workspace) {
      return;
    }
    e.preventDefault();
    const path = row.dataset.path as string;
    const isDir = row.dataset.isdir === '1';
    const isRoot = path === workspace.root;
    setSelection(path, isDir);
    const items: ContextMenuItem[] = [];
    if (isDir) {
      items.push(
        {
          label: t('ctx.newFile'),
          icon: ICONS.newFile,
          action: () => {
            void newFileIn(path);
          },
        },
        {
          label: t('ctx.newFolder'),
          icon: ICONS.newFolder,
          action: () => {
            void newFolderIn(path);
          },
        },
        { separator: true },
      );
    } else {
      items.push({
        label: t('ctx.open'),
        icon: ICONS.file,
        action: () => {
          void openFile(path);
        },
      });
    }
    if (!isRoot) {
      items.push(
        {
          label: t('ctx.rename'),
          icon: ICONS.rename,
          action: () => {
            void renameEntry(path, isDir);
          },
        },
        {
          label: t('ctx.delete'),
          icon: ICONS.trash,
          danger: true,
          action: () => {
            void deleteEntry(path);
          },
        },
      );
    }
    items.push(
      { separator: true },
      {
        label: t('ctx.refresh'),
        icon: ICONS.refresh,
        action: () => {
          void renderExplorer();
        },
      },
    );
    showContextMenu(e.clientX, e.clientY, items);
  });

  // drag files/folders onto a folder (or onto a file to use its folder) to move them
  let childDrag: { path: string; isDir: boolean } | null = null;
  const clearTreeDrop = (): void => {
    for (const el of dom.tree.querySelectorAll('.tree-row.drag-over')) {
      el.classList.remove('drag-over');
    }
  };
  const resolveDropDir = (
    source: { path: string; isDir: boolean },
    row: HTMLElement,
  ): string | null => {
    const path = row.dataset.path;
    if (!path || path === source.path) {
      return null;
    }
    const destDir = row.dataset.isdir === '1' ? path : dirName(path);
    if (destDir === dirName(source.path)) {
      return null;
    }
    if (source.isDir && isSameOrInside(destDir, source.path)) {
      return null;
    }
    return destDir;
  };

  dom.tree.addEventListener('dragstart', (e) => {
    const row = (e.target as HTMLElement).closest('.tree-row') as HTMLElement | null;
    if (!row || row.classList.contains('editing')) {
      e.preventDefault();
      return;
    }
    const path = row.dataset.path;
    if (!path || (workspace && path === workspace.root)) {
      e.preventDefault();
      return;
    }
    childDrag = { path, isDir: row.dataset.isdir === '1' };
    row.classList.add('dragging');
    if (e.dataTransfer) {
      e.dataTransfer.effectAllowed = 'move';
      e.dataTransfer.setData('text/plain', path);
    }
  });

  dom.tree.addEventListener('dragover', (e) => {
    if (!childDrag) {
      return;
    }
    const row = (e.target as HTMLElement).closest('.tree-row') as HTMLElement | null;
    clearTreeDrop();
    if (!row) {
      return;
    }
    const destDir = resolveDropDir(childDrag, row);
    if (!destDir) {
      return;
    }
    e.preventDefault();
    if (e.dataTransfer) {
      e.dataTransfer.dropEffect = 'move';
    }
    row.classList.add('drag-over');
  });

  dom.tree.addEventListener('dragleave', (e) => {
    if (!childDrag) {
      return;
    }
    const related = e.relatedTarget as Node | null;
    if (!related || !dom.tree.contains(related)) {
      clearTreeDrop();
    }
  });

  dom.tree.addEventListener('drop', (e) => {
    if (!childDrag) {
      return;
    }
    e.preventDefault();
    const row = (e.target as HTMLElement).closest('.tree-row') as HTMLElement | null;
    const source = childDrag;
    childDrag = null;
    clearTreeDrop();
    for (const el of dom.tree.querySelectorAll('.tree-row.dragging')) {
      el.classList.remove('dragging');
    }
    if (!row) {
      return;
    }
    const destDir = resolveDropDir(source, row);
    if (destDir) {
      void moveEntry(source.path, destDir);
    }
  });

  dom.tree.addEventListener('dragend', () => {
    childDrag = null;
    clearTreeDrop();
    for (const el of dom.tree.querySelectorAll('.tree-row.dragging')) {
      el.classList.remove('dragging');
    }
  });

  dom.tabs.addEventListener('contextmenu', (e) => {
    const target = e.target as HTMLElement;
    const tabEl = target.closest('.tab') as HTMLElement | null;
    if (!tabEl) {
      return;
    }
    e.preventDefault();
    if (tabEl.classList.contains('multi-diff-tab')) {
      showContextMenu(e.clientX, e.clientY, [
        {
          label: t('tabCtx.close'),
          icon: ICONS.close,
          action: () => {
            multiDiff?.close();
          },
        },
      ]);
      return;
    }
    const path = tabEl.dataset.path as string;
    showContextMenu(e.clientX, e.clientY, [
      {
        label: t('tabCtx.close'),
        icon: ICONS.close,
        action: () => {
          void closeFile(path);
        },
      },
      {
        label: t('tabCtx.closeOthers'),
        icon: ICONS.close,
        action: () => {
          void closeOtherFiles(path);
        },
      },
      {
        label: t('tabCtx.closeAll'),
        icon: ICONS.collapseAll,
        action: () => {
          void closeAllFiles();
        },
      },
      { separator: true },
      {
        label: t('tabCtx.copyPath'),
        icon: ICONS.copy,
        action: () => {
          void api.clipboardWrite(path);
        },
      },
    ]);
  });
}

async function closeOtherFiles(keepPath: string): Promise<void> {
  for (const f of [...openFiles]) {
    if (f.path !== keepPath && openFiles.some((o) => o.path === f.path)) {
      const ok = await closeFile(f.path);
      if (!ok) {
        return;
      }
    }
  }
}

async function closeAllFiles(): Promise<void> {
  for (const f of [...openFiles]) {
    if (openFiles.some((o) => o.path === f.path)) {
      const ok = await closeFile(f.path);
      if (!ok) {
        return;
      }
    }
  }
}

/* ---------- tabs & files ---------- */

function renderTabs(): void {
  dom.tabs.textContent = '';
  const fragment = document.createDocumentFragment();
  for (const tab of openFiles) {
    const el = document.createElement('div');
    el.className = 'tab';
    if (tab.path === activePath && !multiDiffActive) {
      el.classList.add('active');
    }
    if (tab.dirty) {
      el.classList.add('dirty');
    }
    el.dataset.path = tab.path;
    el.draggable = true;
    el.title =
      tab.large && settings.largeFileMode
        ? `${tab.path}${t('tab.largeTooltip')}`
        : tab.path;

    const icon = document.createElement('span');
    icon.className = 'tab-icon';
    icon.innerHTML = fileIcon(tab.name);

    const name = document.createElement('span');
    name.className = 'tab-name';
    name.textContent = tab.name;

    const close = document.createElement('button');
    close.type = 'button';
    close.className = 'tab-close';
    close.title = t('tabs.close');
    const closeX = document.createElement('span');
    closeX.className = 'tab-close-x';
    closeX.innerHTML = ICONS.close;
    const dot = document.createElement('span');
    dot.className = 'tab-dirty-dot';
    close.append(closeX, dot);

    el.append(icon, name, close);
    fragment.appendChild(el);
  }
  if (multiDiffTabTitle !== null) {
    const el = document.createElement('div');
    el.className = 'tab multi-diff-tab';
    if (multiDiffActive) {
      el.classList.add('active');
    }
    el.dataset.multi = '1';
    el.title = multiDiffTabTitle;
    const icon = document.createElement('span');
    icon.className = 'tab-icon multi-diff-tab-icon';
    icon.innerHTML = ICONS.diffMultiple;
    const name = document.createElement('span');
    name.className = 'tab-name';
    name.textContent = multiDiffTabTitle;
    const close = document.createElement('button');
    close.type = 'button';
    close.className = 'tab-close';
    close.title = t('tabs.close');
    const closeX = document.createElement('span');
    closeX.className = 'tab-close-x';
    closeX.innerHTML = ICONS.close;
    close.append(closeX);
    el.append(icon, name, close);
    fragment.appendChild(el);
  }
  dom.tabs.appendChild(fragment);
  const activeEl = dom.tabs.querySelector('.tab.active');
  activeEl?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  updateTabsOverflow();
}

function updateTabsOverflow(): void {
  const overflow = dom.tabs.scrollWidth > dom.tabs.clientWidth + 1;
  dom.tabsScrollLeft.hidden = !overflow || dom.tabs.scrollLeft <= 1;
  dom.tabsScrollRight.hidden =
    !overflow || dom.tabs.scrollLeft >= dom.tabs.scrollWidth - dom.tabs.clientWidth - 1;
}

/* ---------- outline & breadcrumbs ---------- */

function scheduleOutlineRefresh(): void {
  if (outlineTimer !== null) {
    window.clearTimeout(outlineTimer);
  }
  outlineTimer = window.setTimeout(() => {
    outlineTimer = null;
    void refreshOutline();
  }, 400);
}

async function refreshOutline(): Promise<void> {
  const tab = openFiles.find((f) => f.path === activePath);
  const my = ++outlineSeq;
  if (!tab) {
    outlineSymbols = [];
    outlinePath = null;
    renderOutline();
    updateBreadcrumbs();
    return;
  }
  if (outlinePath !== tab.path) {
    outlinePath = tab.path;
    outlineCollapsedKeys.clear();
  }
  let symbols: OutlineSymbol[] | null = null;
  try {
    symbols = await api.lspDocumentSymbols(tab.path);
  } catch {
    symbols = null;
  }
  if (my !== outlineSeq || activePath !== tab.path) {
    return;
  }
  outlineSymbols = symbols ?? extractSymbols(tab.model);
  renderOutline();
  updateBreadcrumbs();
}

function outlineEmpty(text: string): HTMLElement {
  const el = document.createElement('div');
  el.className = 'outline-empty';
  el.textContent = text;
  return el;
}

function renderOutline(): void {
  dom.outlinePanel.classList.toggle('collapsed', settings.outlineCollapsed);
  dom.outlineTwisty.innerHTML = settings.outlineCollapsed ? ICONS.chevronRight : ICONS.chevronDown;
  dom.outlinePanel.hidden = activeView !== 'explorer';
  dom.outlineResizer.hidden = activeView !== 'explorer' || settings.outlineCollapsed;
  dom.outlinePanel.style.height = settings.outlineCollapsed ? '' : `${settings.outlineHeight}px`;
  dom.outlineList.textContent = '';
  if (settings.outlineCollapsed) {
    return;
  }
  const tab = openFiles.find((f) => f.path === activePath);
  if (!tab) {
    dom.outlineList.appendChild(outlineEmpty(t('outline.noFile')));
    return;
  }
  if (outlineSymbols.length === 0) {
    dom.outlineList.appendChild(outlineEmpty(t('outline.empty')));
    return;
  }
  const fragment = document.createDocumentFragment();
  for (const sym of outlineSymbols) {
    appendOutlineRows(fragment, sym, 0);
  }
  dom.outlineList.appendChild(fragment);
}

function appendOutlineRows(fragment: DocumentFragment, sym: OutlineSymbol, depth: number): void {
  const key = `${sym.startLine}:${sym.startColumn}:${sym.name}`;
  const hasChildren = sym.children.length > 0;
  const collapsed = outlineCollapsedKeys.has(key);
  const row = document.createElement('div');
  row.className = 'outline-row';
  row.style.paddingLeft = `${8 + depth * 12}px`;
  row.title = sym.detail ? `${sym.name} · ${sym.detail}` : sym.name;
  const twisty = document.createElement('span');
  twisty.className = 'outline-twisty';
  if (hasChildren) {
    twisty.innerHTML = collapsed ? ICONS.chevronRight : ICONS.chevronDown;
    twisty.addEventListener('click', (e) => {
      e.stopPropagation();
      if (outlineCollapsedKeys.has(key)) {
        outlineCollapsedKeys.delete(key);
      } else {
        outlineCollapsedKeys.add(key);
      }
      renderOutline();
    });
  }
  const icon = document.createElement('span');
  icon.className = 'outline-icon';
  icon.innerHTML = outlineIcon(sym.kind);
  const name = document.createElement('span');
  name.className = 'outline-name';
  name.textContent = sym.name;
  row.append(twisty, icon, name);
  if (sym.detail) {
    const detail = document.createElement('span');
    detail.className = 'outline-detail';
    detail.textContent = sym.detail;
    row.appendChild(detail);
  }
  row.addEventListener('click', () => jumpToSymbol(sym));
  fragment.appendChild(row);
  if (hasChildren && !collapsed) {
    for (const child of sym.children) {
      appendOutlineRows(fragment, child, depth + 1);
    }
  }
}

function jumpToSymbol(sym: OutlineSymbol): void {
  const tab = openFiles.find((f) => f.path === activePath);
  if (!tab) {
    return;
  }
  const line = Math.min(Math.max(1, sym.startLine), tab.model.getLineCount());
  const column = Math.min(Math.max(1, sym.startColumn), tab.model.getLineMaxColumn(line));
  editor.setPosition({ lineNumber: line, column });
  editor.revealLineInCenter(line, monaco.editor.ScrollType.Smooth);
  editor.focus();
}

function wireOutline(): void {
  dom.outlineHeader.addEventListener('click', () => {
    settings.outlineCollapsed = !settings.outlineCollapsed;
    saveSettings();
    renderOutline();
  });
  dom.outlineResizer.addEventListener('mousedown', (e) => {
    e.preventDefault();
    const startY = e.clientY;
    const startHeight = settings.outlineHeight;
    const sidebarHeight = dom.sidebar.getBoundingClientRect().height;
    const onMove = (ev: MouseEvent): void => {
      const max = Math.max(120, Math.min(600, sidebarHeight - 120));
      const next = Math.min(Math.max(startHeight - (ev.clientY - startY), 60), max);
      settings.outlineHeight = Math.round(next);
      dom.outlinePanel.style.height = `${settings.outlineHeight}px`;
    };
    const onUp = (): void => {
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
      saveSettings();
    };
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
  });
}

function updateBreadcrumbs(): void {
  const tab = openFiles.find((f) => f.path === activePath);
  const overlayOpen = !dom.diffView.hidden || !dom.historyView.hidden || multiDiffActive;
  const visible = Boolean(tab) && !overlayOpen;
  dom.breadcrumbs.hidden = !visible;
  if (!visible || !tab) {
    breadcrumbSig = '';
    return;
  }
  const pos = editor.getPosition();
  const chain: OutlineSymbol[] = [];
  if (pos) {
    let list = outlineSymbols;
    while (list.length > 0) {
      const found = list.find((sym) => pos.lineNumber >= sym.startLine && pos.lineNumber <= sym.endLine);
      if (!found) {
        break;
      }
      chain.push(found);
      list = found.children;
    }
  }
  const sig = `${tab.path}|${chain.map((sym) => `${sym.name}@${sym.startLine}`).join('/')}`;
  if (sig === breadcrumbSig) {
    return;
  }
  breadcrumbSig = sig;
  dom.breadcrumbs.textContent = '';
  const levels: { siblings: OutlineSymbol[]; current: OutlineSymbol | null; label: string; icon: string }[] = [
    { siblings: outlineSymbols, current: null, label: tab.name, icon: fileIcon(tab.name) },
  ];
  let siblings = outlineSymbols;
  for (const sym of chain) {
    levels.push({ siblings, current: sym, label: sym.name, icon: outlineIcon(sym.kind) });
    siblings = sym.children;
  }
  const fragment = document.createDocumentFragment();
  levels.forEach((level, index) => {
    if (index > 0) {
      const sep = document.createElement('span');
      sep.className = 'breadcrumb-sep';
      sep.innerHTML = ICONS.chevronRight;
      fragment.appendChild(sep);
    }
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'breadcrumb-item';
    btn.title = level.label;
    const iconEl = document.createElement('span');
    iconEl.className = 'breadcrumb-icon';
    iconEl.innerHTML = level.icon;
    const textEl = document.createElement('span');
    textEl.className = 'breadcrumb-label';
    textEl.textContent = level.label;
    btn.append(iconEl, textEl);
    btn.addEventListener('click', () => openBreadcrumbMenu(btn, level.siblings, level.current));
    fragment.appendChild(btn);
  });
  dom.breadcrumbs.appendChild(fragment);
}

function openBreadcrumbMenu(
  anchor: HTMLElement,
  levelSiblings: OutlineSymbol[],
  current: OutlineSymbol | null,
): void {
  if (levelSiblings.length === 0) {
    return;
  }
  const rect = anchor.getBoundingClientRect();
  showContextMenu(
    rect.left,
    rect.bottom + 2,
    levelSiblings.map((sym) => ({
      label: sym.name,
      icon: outlineIcon(sym.kind),
      checked: current !== null && sym === current,
      action: () => jumpToSymbol(sym),
    })),
  );
}

function wireTabs(): void {
  dom.tabs.addEventListener('click', (e) => {
    const target = e.target as HTMLElement;
    const tabEl = target.closest('.tab') as HTMLElement | null;
    if (!tabEl) {
      return;
    }
    const path = tabEl.dataset.path as string;
    const isMulti = tabEl.classList.contains('multi-diff-tab');
    if (target.closest('.tab-close')) {
      if (isMulti) {
        multiDiff?.close();
      } else {
        void closeFile(path);
      }
    } else if (isMulti) {
      activateMultiDiffTab();
    } else {
      activateFile(path);
    }
  });

  dom.tabs.addEventListener('auxclick', (e) => {
    if (e.button !== 1) {
      return;
    }
    const tabEl = (e.target as HTMLElement).closest('.tab') as HTMLElement | null;
    if (tabEl) {
      e.preventDefault();
      if (tabEl.classList.contains('multi-diff-tab')) {
        multiDiff?.close();
      } else {
        void closeFile(tabEl.dataset.path as string);
      }
    }
  });

  // drag tabs to reorder them like vscode editor tabs
  let dragPath: string | null = null;
  const clearDropMarks = (): void => {
    for (const el of dom.tabs.querySelectorAll('.drop-left, .drop-right')) {
      el.classList.remove('drop-left', 'drop-right');
    }
  };
  const clearDragging = (): void => {
    for (const el of dom.tabs.querySelectorAll('.dragging')) {
      el.classList.remove('dragging');
    }
  };
  const computeDrop = (clientX: number): { index: number; el: HTMLElement | null; side: 'left' | 'right' } => {
    const tabs = [...dom.tabs.querySelectorAll('.tab:not(.multi-diff-tab)')] as HTMLElement[];
    if (tabs.length === 0) {
      return { index: 0, el: null, side: 'left' };
    }
    for (let i = 0; i < tabs.length; i++) {
      const rect = tabs[i].getBoundingClientRect();
      if (clientX < rect.left + rect.width / 2) {
        return { index: i, el: tabs[i], side: 'left' };
      }
    }
    return { index: tabs.length, el: tabs[tabs.length - 1], side: 'right' };
  };
  const resolveTarget = (fromIndex: number, dropIndex: number): number => {
    let to = dropIndex;
    if (fromIndex < to) {
      to -= 1;
    }
    return to;
  };

  dom.tabs.addEventListener('dragstart', (e) => {
    const tabEl = (e.target as HTMLElement).closest('.tab') as HTMLElement | null;
    if (!tabEl || tabEl.classList.contains('multi-diff-tab')) {
      e.preventDefault();
      return;
    }
    const path = tabEl.dataset.path ?? null;
    if (!path) {
      e.preventDefault();
      return;
    }
    dragPath = path;
    tabEl.classList.add('dragging');
    if (e.dataTransfer) {
      e.dataTransfer.effectAllowed = 'move';
      e.dataTransfer.setData('text/plain', path);
    }
  });

  dom.tabs.addEventListener('dragover', (e) => {
    if (!dragPath) {
      return;
    }
    e.preventDefault();
    if (e.dataTransfer) {
      e.dataTransfer.dropEffect = 'move';
    }
    clearDropMarks();
    const drop = computeDrop(e.clientX);
    const fromIndex = openFiles.findIndex((f) => f.path === dragPath);
    if (fromIndex < 0 || !drop.el) {
      return;
    }
    if (resolveTarget(fromIndex, drop.index) === fromIndex) {
      return;
    }
    drop.el.classList.add(drop.side === 'left' ? 'drop-left' : 'drop-right');
  });

  dom.tabs.addEventListener('drop', (e) => {
    if (!dragPath) {
      return;
    }
    e.preventDefault();
    const path = dragPath;
    dragPath = null;
    clearDropMarks();
    clearDragging();
    const fromIndex = openFiles.findIndex((f) => f.path === path);
    if (fromIndex < 0) {
      return;
    }
    const drop = computeDrop(e.clientX);
    let to = resolveTarget(fromIndex, drop.index);
    to = Math.max(0, Math.min(openFiles.length - 1, to));
    if (to === fromIndex) {
      return;
    }
    const [moved] = openFiles.splice(fromIndex, 1);
    openFiles.splice(to, 0, moved);
    renderTabs();
  });

  dom.tabs.addEventListener('dragend', () => {
    dragPath = null;
    clearDropMarks();
    clearDragging();
    setDragAutoScroll(0);
  });

  // auto scroll while dragging a tab near the strip edges
  let autoScrollDir = 0;
  let autoScrollRaf: number | null = null;
  const autoScrollStep = (): void => {
    autoScrollRaf = null;
    if (autoScrollDir === 0 || !dragPath) {
      return;
    }
    const before = dom.tabs.scrollLeft;
    dom.tabs.scrollLeft += autoScrollDir * 14;
    if (dom.tabs.scrollLeft !== before) {
      autoScrollRaf = window.requestAnimationFrame(autoScrollStep);
    } else {
      autoScrollDir = 0;
    }
  };
  function setDragAutoScroll(dir: number): void {
    autoScrollDir = dir;
    if (dir !== 0 && autoScrollRaf === null) {
      autoScrollRaf = window.requestAnimationFrame(autoScrollStep);
    }
  }
  dom.tabs.addEventListener('dragover', (e) => {
    if (!dragPath) {
      return;
    }
    const rect = dom.tabs.getBoundingClientRect();
    if (e.clientX < rect.left + 36) {
      setDragAutoScroll(-1);
    } else if (e.clientX > rect.right - 36) {
      setDragAutoScroll(1);
    } else {
      setDragAutoScroll(0);
    }
  });
  dom.tabs.addEventListener('drop', () => {
    setDragAutoScroll(0);
  });

  // mouse wheel scrolls the tab strip horizontally
  dom.tabs.addEventListener(
    'wheel',
    (e) => {
      if (dom.tabs.scrollWidth <= dom.tabs.clientWidth) {
        return;
      }
      const delta = Math.abs(e.deltaY) > Math.abs(e.deltaX) ? e.deltaY : e.deltaX;
      if (delta === 0) {
        return;
      }
      e.preventDefault();
      dom.tabs.scrollLeft += delta;
    },
    { passive: false },
  );

  // hold and drag (middle button anywhere, or left button on empty strip) to pan
  let panStart: { x: number; scroll: number } | null = null;
  dom.tabs.addEventListener('mousedown', (e) => {
    if (dom.tabs.scrollWidth <= dom.tabs.clientWidth) {
      return;
    }
    const onTab = (e.target as HTMLElement).closest('.tab') !== null;
    if ((e.button === 0 && !onTab) || e.button === 1) {
      e.preventDefault();
      panStart = { x: e.clientX, scroll: dom.tabs.scrollLeft };
      dom.tabs.classList.add('panning');
    }
  });
  window.addEventListener('mousemove', (e) => {
    if (!panStart) {
      return;
    }
    dom.tabs.scrollLeft = panStart.scroll - (e.clientX - panStart.x);
  });
  window.addEventListener('mouseup', () => {
    if (!panStart) {
      return;
    }
    panStart = null;
    dom.tabs.classList.remove('panning');
  });

  dom.tabs.addEventListener('scroll', () => updateTabsOverflow());
  window.addEventListener('resize', () => updateTabsOverflow());

  dom.tabsScrollLeft.innerHTML = ICONS.chevronLeft;
  dom.tabsScrollRight.innerHTML = ICONS.chevronRight;
  dom.tabsScrollLeft.addEventListener('click', () => {
    dom.tabs.scrollBy({ left: -Math.max(160, dom.tabs.clientWidth * 0.7), behavior: 'smooth' });
  });
  dom.tabsScrollRight.addEventListener('click', () => {
    dom.tabs.scrollBy({ left: Math.max(160, dom.tabs.clientWidth * 0.7), behavior: 'smooth' });
  });
}

function activateMultiDiffTab(): void {
  if (multiDiffTabTitle === null) {
    return;
  }
  closeGitDiff();
  closeHistoryView();
  multiDiffActive = true;
  multiDiff?.setVisible(true);
  renderTabs();
  updateBreadcrumbs();
}

function hideMultiDiffView(): void {
  if (!multiDiffActive) {
    return;
  }
  multiDiffActive = false;
  multiDiff?.setVisible(false);
  updateBreadcrumbs();
}

function closeMultiDiffTabState(): void {
  multiDiffTabTitle = null;
  multiDiffActive = false;
  renderTabs();
  updateWelcome();
  updateBreadcrumbs();
}

// dirty means content differs from the last saved snapshot, so undoing back to saved text clears it
async function ensureTerminal(): Promise<TerminalPanel | null> {
  if (terminalPanel) {
    return terminalPanel;
  }
  if (!bottomPanel) {
    return null;
  }
  try {
    const mod = await import('./terminal');
    terminalPanel = new mod.TerminalPanel(
      {
        getCwd: () => workspace?.root ?? null,
      },
      bottomPanel,
    );
    terminalPanel.applyTheme(getResolvedTheme());
    return terminalPanel;
  } catch {
    return null;
  }
}

async function toggleTerminalPanel(): Promise<void> {
  if (terminalPanel) {
    terminalPanel.toggle();
    return;
  }
  await ensureTerminal();
  bottomPanel.toggle('terminal');
}

function applyTheme(mode: ThemeMode): void {
  const resolved: ResolvedTheme = resolveTheme(mode);
  setResolvedTheme(resolved);
  document.documentElement.dataset.theme = resolved;
  monaco.editor.setTheme(monacoThemeId());
  terminalPanel?.applyTheme(resolved);
  void api.setWindowTheme(resolved);
}

function isTabDirty(tab: OpenFile): boolean {
  const model = tab.model;
  if (model.getAlternativeVersionId() === tab.savedVersion) {
    return false;
  }
  if (model.getValueLength() !== tab.savedContent.length) {
    return true;
  }
  return model.getValue() !== tab.savedContent;
}

async function openFile(filePath: string, reveal = true): Promise<void> {
  const existing = openFiles.find((f) => f.path === filePath);
  if (existing) {
    if (reveal) {
      activateFile(filePath);
    }
    return;
  }
  let content: string;
  let size: number;
  try {
    const result = await api.readFile(filePath);
    content = result.content;
    size = result.size;
  } catch (err) {
    showToast(friendlyError(err), 'error');
    return;
  }
  // file may have been opened while we were reading
  const again = openFiles.find((f) => f.path === filePath);
  if (again) {
    activateFile(filePath);
    return;
  }

  const large = size > LARGE_FILE_BYTES;
  const degraded = large && settings.largeFileMode;
  const language = degraded ? 'plaintext' : detectLanguage(filePath);
  const uri = monaco.Uri.file(filePath);
  let model: Mon.editor.ITextModel;
  const scanned = scanner.takeModel(filePath);
  if (scanned && scanned.getLanguageId() === language) {
    model = scanned;
    const normalize = (s: string): string => s.replace(/\r\n/g, '\n');
    if (normalize(model.getValue()) !== normalize(content)) {
      model.setValue(content);
    }
  } else {
    scanned?.dispose();
    const stale = monaco.editor.getModel(uri);
    if (stale) {
      stale.dispose();
    }
    model = monaco.editor.createModel(content, language, uri);
  }
  if (detectEol(content) === 'CRLF') {
    model.setEOL(monaco.editor.EndOfLineSequence.CRLF);
  }
  const tab: OpenFile = {
    path: filePath,
    name: baseName(filePath),
    model,
    viewState: null,
    savedVersion: model.getAlternativeVersionId(),
    savedContent: model.getValue(),
    dirty: false,
    large,
  };
  model.onDidChangeContent((e) => {
    scheduleLspChange(tab);
    scheduleAutoSave(tab);
    quickDiff?.notifyContentChanged(tab.path);
    scheduleOutlineRefresh();
    if (syncing) {
      return;
    }
    maybeAutoCloseTag(tab, e);
    const dirty = isTabDirty(tab);
    if (dirty !== tab.dirty) {
      tab.dirty = dirty;
      renderTabs();
      updateTitle();
      updateStatusbar();
    }
  });
  modelPaths.set(model.uri.toString(), filePath);
  openFiles.push(tab);
  if (reveal) {
    activateFile(filePath);
  } else {
    renderTabs();
    updateWelcome();
  }
  void api.lspOpen(filePath, model.getLanguageId(), model.getValue());
  window.setTimeout(() => {
    if (activePath === filePath) {
      void refreshOutline();
    }
  }, 1200);
  problems.refresh();
}

async function revealProblem(item: ProblemItem): Promise<void> {
  await openFile(item.path);
  const tab = openFiles.find((f) => f.path === item.path);
  if (!tab || editor.getModel() !== tab.model) {
    return;
  }
  const range = new monaco.Range(
    item.startLineNumber,
    item.startColumn,
    item.endLineNumber,
    item.endColumn,
  );
  editor.setSelection(range);
  editor.revealRangeInCenter(range, monaco.editor.ScrollType.Smooth);
  editor.focus();
}

function markerSeverity(
  severity: LspDiagnosticsPayload['diagnostics'][number]['severity'],
): Mon.MarkerSeverity {
  switch (severity) {
    case 'error':
      return monaco.MarkerSeverity.Error;
    case 'warning':
      return monaco.MarkerSeverity.Warning;
    case 'info':
      return monaco.MarkerSeverity.Info;
    default:
      return monaco.MarkerSeverity.Hint;
  }
}

function applyLspDiagnostics(payload: LspDiagnosticsPayload): void {
  const model = monaco.editor.getModel(monaco.Uri.file(payload.path));
  if (!model) {
    return;
  }
  const level = settings.problemsLevel;
  // hide hint/info diagnostics from the editor & marker store, same as the Problems panel filter
  const visible = payload.diagnostics.filter((d) => {
    if (d.severity === 'hint' && level !== 'all') {
      return false;
    }
    if (d.severity === 'info' && level === 'errorsWarnings') {
      return false;
    }
    return true;
  });
  const markers: Mon.editor.IMarkerData[] = visible.map((d) => ({
    severity: markerSeverity(d.severity),
    message: d.message,
    source: 'lsp',
    code: d.code || undefined,
    startLineNumber: d.startLine,
    startColumn: d.startCol,
    endLineNumber: d.endLine,
    endColumn: d.endCol,
  }));
  monaco.editor.setModelMarkers(model, 'lsp', markers);
}

function sendLspFiles(): void {
  const paths = new Set<string>();
  for (const f of scanner.getFiles()) {
    paths.add(f.path);
  }
  for (const f of openFiles) {
    paths.add(f.path);
  }
  void api.lspSetFiles([...paths]);
}

function scheduleLspChange(tab: OpenFile): void {
  const prev = lspChangeTimers.get(tab.path);
  if (prev !== undefined) {
    window.clearTimeout(prev);
  }
  const timer = window.setTimeout(() => {
    lspChangeTimers.delete(tab.path);
    if (openFiles.includes(tab)) {
      void api.lspChange(tab.path, tab.model.getValue());
    }
  }, 300);
  lspChangeTimers.set(tab.path, timer);
}

function releaseLspDoc(filePath: string): void {
  const timer = lspChangeTimers.get(filePath);
  if (timer !== undefined) {
    window.clearTimeout(timer);
    lspChangeTimers.delete(filePath);
  }
  void api.lspClose(filePath);
}

function scheduleAutoSave(tab: OpenFile): void {
  const prev = autoSaveTimers.get(tab.path);
  if (prev !== undefined) {
    window.clearTimeout(prev);
    autoSaveTimers.delete(tab.path);
  }
  if (!settings.autoSave || !tab.dirty) {
    return;
  }
  const timer = window.setTimeout(() => {
    autoSaveTimers.delete(tab.path);
    if (openFiles.includes(tab) && tab.dirty) {
      void saveFile(tab.path);
    }
  }, 1000);
  autoSaveTimers.set(tab.path, timer);
}

function clearAutoSave(filePath: string): void {
  const timer = autoSaveTimers.get(filePath);
  if (timer !== undefined) {
    window.clearTimeout(timer);
    autoSaveTimers.delete(filePath);
  }
}

function toggleAutoSave(): void {
  settings.autoSave = !settings.autoSave;
  saveSettings();
  if (settings.autoSave) {
    for (const tab of openFiles) {
      scheduleAutoSave(tab);
    }
  } else {
    for (const timer of autoSaveTimers.values()) {
      window.clearTimeout(timer);
    }
    autoSaveTimers.clear();
  }
  showToast(settings.autoSave ? t('toast.autoSaveOn') : t('toast.autoSaveOff'));
}

async function revealSearchMatch(match: SearchMatch): Promise<void> {
  await openFile(match.path);
  const tab = openFiles.find((f) => f.path === match.path);
  if (!tab || editor.getModel() !== tab.model) {
    return;
  }
  const start = match.column;
  const end = Math.max(start, match.endColumn);
  const range = new monaco.Range(match.line, start, match.line, end);
  editor.setSelection(range);
  editor.revealRangeInCenter(range, monaco.editor.ScrollType.Smooth);
  editor.focus();
}

function cssImageUrl(dataUrl: string): string {
  return `url("${dataUrl.replace(/"/g, '%22')}")`;
}

function applyToolbarI18n(): void {
  const mod = isMac ? '⌘' : 'Ctrl';
  dom.btnNewFile.title = `${t('sidebar.newFile')} (${mod}+N)`;
  dom.btnNewFolder.title = t('sidebar.newFolder');
  dom.btnRefresh.title = t('sidebar.refresh');
  dom.btnCollapse.title = t('sidebar.collapseAll');
  dom.btnExplorer.title = t('activity.explorer').split('Ctrl').join(mod);
  dom.btnSearch.title = t('activity.search').split('Ctrl').join(mod);
  dom.btnGit.title = t('activity.git').split('Ctrl').join(mod);
  dom.btnSettings.title = t('activity.settings');
  dom.btnTitlebarMenu.title = t('menu.title');
  setWelcomeButton(dom.welcomeOpenFile, ICONS.file, t('welcome.openFile'));
  setWelcomeButton(dom.welcomeOpenFolder, ICONS.folderOpen, t('welcome.openFolder'));
}

function applySidebarWidth(): void {
  document.documentElement.style.setProperty('--sidebar-width', `${settings.sidebarWidth}px`);
}

function wireSidebarResizer(): void {
  const resizer = dom.sidebarResizer;
  resizer.addEventListener('mousedown', (e) => {
    if (e.button !== 0) {
      return;
    }
    e.preventDefault();
    const startX = e.clientX;
    const startWidth = dom.sidebar.getBoundingClientRect().width;
    resizer.classList.add('dragging');
    document.body.style.cursor = 'col-resize';
    const onMove = (ev: MouseEvent): void => {
      const next = Math.min(640, Math.max(160, Math.round(startWidth + ev.clientX - startX)));
      settings.sidebarWidth = next;
      applySidebarWidth();
    };
    const onUp = (): void => {
      resizer.classList.remove('dragging');
      document.body.style.cursor = '';
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
      saveSettings();
    };
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
  });
}

const BG_SLOT_DEFS: { slot: BgSlot; key: string }[] = [
  { slot: 'editor', key: 'settings.bg.editor' },
  { slot: 'sidebar', key: 'settings.bg.sidebar' },
  { slot: 'panel', key: 'settings.bg.panel' },
];

function applyBackgrounds(): void {
  const rootStyle = document.documentElement.style;
  rootStyle.setProperty(
    '--bg-editor-image',
    bgImages.editor ? cssImageUrl(bgImages.editor) : 'none',
  );
  rootStyle.setProperty(
    '--bg-sidebar-image',
    bgImages.sidebar ? cssImageUrl(bgImages.sidebar) : 'none',
  );
  rootStyle.setProperty(
    '--bg-panel-image',
    bgImages.panel ? cssImageUrl(bgImages.panel) : 'none',
  );
  rootStyle.setProperty('--bg-editor-opacity', String(settings.bgOpacity.editor / 100));
  rootStyle.setProperty('--bg-sidebar-opacity', String(settings.bgOpacity.sidebar / 100));
  rootStyle.setProperty('--bg-panel-opacity', String(settings.bgOpacity.panel / 100));
  document.documentElement.classList.toggle('bg-terminal', settings.bgApplyTerminal);
  document.documentElement.classList.toggle('bg-outline', settings.bgApplyOutline);
}

function toggleBgTerminal(): void {
  settings.bgApplyTerminal = !settings.bgApplyTerminal;
  saveSettings();
  dom.settingBgTerminal.checked = settings.bgApplyTerminal;
  applyBackgrounds();
}

function toggleBgOutline(): void {
  settings.bgApplyOutline = !settings.bgApplyOutline;
  saveSettings();
  dom.settingBgOutline.checked = settings.bgApplyOutline;
  applyBackgrounds();
}

function renderBgSlots(): void {
  dom.bgSlots.textContent = '';
  for (const { slot, key } of BG_SLOT_DEFS) {
    const row = document.createElement('div');
    row.className = 'bg-slot';

    const head = document.createElement('div');
    head.className = 'bg-slot-head';
    const label = document.createElement('span');
    label.className = 'bg-slot-label';
    label.textContent = t(key);
    const preview = document.createElement('span');
    preview.className = 'bg-slot-preview';
    if (bgImages[slot]) {
      preview.style.backgroundImage = cssImageUrl(bgImages[slot] as string);
    }
    const chooseBtn = document.createElement('button');
    chooseBtn.type = 'button';
    chooseBtn.className = 'bg-slot-btn';
    chooseBtn.textContent = t('settings.bg.choose');
    chooseBtn.addEventListener('click', () => {
      void pickBackground(slot);
    });
    const clearBtn = document.createElement('button');
    clearBtn.type = 'button';
    clearBtn.className = 'bg-slot-btn';
    clearBtn.textContent = t('settings.bg.clear');
    clearBtn.disabled = !bgImages[slot];
    clearBtn.addEventListener('click', () => {
      void clearBackground(slot);
    });
    head.append(label, preview, chooseBtn, clearBtn);

    const opacityRow = document.createElement('div');
    opacityRow.className = 'bg-slot-opacity';
    const valueEl = document.createElement('span');
    valueEl.className = 'bg-slot-opacity-value';
    valueEl.textContent = t('settings.bg.opacity', { value: settings.bgOpacity[slot] });
    const slider = createSlider({
      min: 0,
      max: 100,
      value: settings.bgOpacity[slot],
      onInput: (raw) => {
        const value = clampOpacity(raw, settings.bgOpacity[slot]);
        settings.bgOpacity[slot] = value;
        valueEl.textContent = t('settings.bg.opacity', { value });
        saveSettings();
        applyBackgrounds();
      },
    });
    opacityRow.append(slider.el, valueEl);

    row.append(head, opacityRow);
    dom.bgSlots.appendChild(row);
  }
}

async function pickBackground(slot: BgSlot): Promise<void> {
  try {
    const dataUrl = await api.bgPick(slot);
    if (!dataUrl) {
      return;
    }
    bgImages[slot] = dataUrl;
    applyBackgrounds();
    renderBgSlots();
  } catch (err) {
    showToast(friendlyError(err), 'error');
  }
}

async function clearBackground(slot: BgSlot): Promise<void> {
  try {
    await api.bgClear(slot);
    bgImages[slot] = null;
    applyBackgrounds();
    renderBgSlots();
  } catch (err) {
    showToast(friendlyError(err), 'error');
  }
}

function statusCharFor(entry: GitEntry): string {
  if (entry.conflicted) {
    return 'C';
  }
  if (entry.untracked) {
    return 'U';
  }
  const ch = entry.worktreeStatus !== '.' ? entry.worktreeStatus : entry.indexStatus;
  return ch === '.' ? 'M' : ch;
}

function closeGitDiff(): void {
  diffMode = null;
  diffHunks = [];
  diffHunkIndex = 0;
  dom.diffHunkBar.hidden = true;
  if (!diffEditor || dom.diffView.hidden) {
    dom.diffView.hidden = true;
    updateBreadcrumbs();
    return;
  }
  dom.diffView.hidden = true;
  diffEditor.setModel(null);
  diffOriginalModel?.dispose();
  if (diffModifiedModel && !diffModifiedFromTab) {
    diffModifiedModel.dispose();
  }
  diffOriginalModel = null;
  diffModifiedModel = null;
  diffModifiedFromTab = false;
  updateBreadcrumbs();
}

let diffEditorReadOnly: boolean | null = null;

// standalone monaco diff editor does not reliably propagate readOnly via updateOptions,
// so recreate it whenever the read-only mode changes
function ensureDiffEditor(readOnly: boolean): Mon.editor.IStandaloneDiffEditor {
  if (diffEditor && diffEditorReadOnly === readOnly) {
    return diffEditor;
  }
  if (diffEditor) {
    diffEditor.setModel(null);
    diffEditor.dispose();
    diffEditor = null;
    dom.diffEditorHost.textContent = '';
    resetHoverDelegateFactory();
  }
  diffEditor = monaco.editor.createDiffEditor(dom.diffEditorHost, {
    automaticLayout: true,
    readOnly,
    originalEditable: false,
    renderSideBySide: true,
    theme: monacoThemeId(),
    fontSize: 13,
    minimap: { enabled: false },
    scrollBeyondLastLine: false,
  });
  diffEditorReadOnly = readOnly;
  resetHoverDelegateFactory();
  return diffEditor;
}

function showDiffContent(
  filePath: string,
  original: string | null,
  modified: string | null,
  title: string,
  mode: { path: string; staged: boolean; untracked: boolean; headBase: boolean } | null,
  modifiedOverride: Mon.editor.ITextModel | null = null,
): void {
  hideMultiDiffView();
  diffEditor?.setModel(null);
  diffOriginalModel?.dispose();
  if (diffModifiedModel && !diffModifiedFromTab) {
    diffModifiedModel.dispose();
  }
  diffModifiedFromTab = false;
  const editable = Boolean(mode && modifiedOverride);
  const diffEd = ensureDiffEditor(!editable);
  const language = detectLanguage(filePath);
  const stamp = Date.now();
  const rel = workspace ? relativeToRoot(filePath, workspace.root) : filePath;
  diffOriginalModel = monaco.editor.createModel(
    original ?? '',
    language,
    monaco.Uri.parse(`git://original/${stamp}/${encodeURIComponent(rel)}`),
  );
  if (modifiedOverride) {
    // real file model from the open tab: edits mark it dirty and update the diff live
    diffModifiedModel = modifiedOverride;
    diffModifiedFromTab = true;
  } else {
    diffModifiedModel = monaco.editor.createModel(
      modified ?? '',
      language,
      monaco.Uri.parse(`git://modified/${stamp}/${encodeURIComponent(rel)}`),
    );
  }
  diffEd.setModel({ original: diffOriginalModel, modified: diffModifiedModel });
  dom.diffTitle.textContent = title;
  dom.diffView.hidden = false;
  diffMode = mode;
  updateBreadcrumbs();
}

// open the file as a real tab so the worktree side of a diff can be edited
async function ensureEditableFile(filePath: string, reveal = true): Promise<OpenFile | null> {
  const existing = openFiles.find((f) => f.path === filePath);
  if (existing) {
    return existing;
  }
  try {
    await api.readFile(filePath);
  } catch {
    return null;
  }
  await openFile(filePath, reveal);
  return openFiles.find((f) => f.path === filePath) ?? null;
}

// focus a tab behind an overlay (multi-diff) so Ctrl+S saves the section being edited
function setActiveFileBehindOverlay(filePath: string): void {
  const tab = openFiles.find((f) => f.path === filePath);
  if (!tab || activePath === filePath) {
    return;
  }
  const prev = openFiles.find((f) => f.path === activePath);
  if (prev && editor.getModel() === prev.model) {
    prev.viewState = editor.saveViewState();
  }
  activePath = filePath;
  editor.setModel(tab.model);
  if (tab.viewState) {
    editor.restoreViewState(tab.viewState);
  }
  applyEditorOptions();
  renderTabs();
  updateTitle();
  updateStatusbar();
  quickDiff?.setActivePath(filePath);
  gitView?.refreshActiveFile();
  void refreshOutline();
  updateBreadcrumbs();
}

async function loadDiffHunks(): Promise<void> {
  const mode = diffMode;
  if (!mode) {
    diffHunks = [];
    diffHunkIndex = 0;
    dom.diffHunkBar.hidden = true;
    return;
  }
  let hunks: GitHunk[] = [];
  try {
    const diff = await api.gitDiff({ path: mode.path, staged: mode.staged });
    if (diff && !diff.isBinary) {
      hunks = diff.hunks;
    }
  } catch {
    hunks = [];
  }
  if (diffMode !== mode) {
    return;
  }
  diffHunks = hunks;
  diffHunkIndex = Math.min(diffHunkIndex, Math.max(0, hunks.length - 1));
  updateDiffHunkBar();
}

function updateDiffHunkBar(): void {
  const mode = diffMode;
  if (!mode || diffHunks.length === 0) {
    dom.diffHunkBar.hidden = true;
    return;
  }
  dom.diffHunkBar.hidden = false;
  const total = diffHunks.length;
  const current = Math.min(diffHunkIndex, total - 1) + 1;
  const single = total <= 1;
  dom.diffHunkPrev.disabled = single;
  dom.diffHunkNext.disabled = single;
  dom.diffHunkLabel.textContent =
    mode.untracked && single
      ? t('git.stageFile')
      : t('git.hunkLabel', { index: current, count: total });
  dom.diffHunkStage.textContent = mode.staged
    ? t('git.unstageHunk')
    : mode.untracked
      ? t('git.stageFile')
      : t('git.stageHunk');
  dom.diffHunkDiscard.hidden = mode.staged || mode.untracked;
  dom.diffHunkDiscard.textContent = t('git.discardHunk');
}

function revealDiffHunk(): void {
  if (!diffEditor) {
    return;
  }
  const hunk = diffHunks[diffHunkIndex];
  if (!hunk) {
    return;
  }
  const newLine = hunk.newLines > 0 ? hunk.newStart : hunk.newStart + 1;
  diffEditor.getModifiedEditor().revealLineInCenter(Math.max(1, newLine));
  diffEditor.getOriginalEditor().revealLineInCenter(Math.max(1, hunk.oldStart));
}

function moveDiffHunk(delta: number): void {
  if (diffHunks.length === 0) {
    return;
  }
  diffHunkIndex = (diffHunkIndex + delta + diffHunks.length) % diffHunks.length;
  updateDiffHunkBar();
  revealDiffHunk();
}

async function openGitDiff(entry: GitEntry): Promise<void> {
  try {
    const stagedOnly =
      !entry.untracked &&
      !entry.conflicted &&
      entry.indexStatus !== '.' &&
      entry.worktreeStatus === '.';
    let left: string | null;
    let right: string | null = null;
    let modifiedOverride: Mon.editor.ITextModel | null = null;
    let headBase = false;
    if (stagedOnly) {
      // staged-only: worktree == index, so show HEAD <-> worktree and keep the right side editable
      headBase = true;
      left = await api.gitShow('HEAD', entry.path);
      const tab = await ensureEditableFile(entry.path);
      if (tab) {
        modifiedOverride = tab.model;
      } else {
        right = await api.gitShow('index', entry.path);
      }
    } else {
      left = await api.gitShow('index', entry.path);
      if (left === null) {
        left = await api.gitShow('HEAD', entry.path);
      }
      const tab = await ensureEditableFile(entry.path);
      if (tab) {
        modifiedOverride = tab.model;
      } else {
        right = await api.gitWorktreeFile(entry.path);
      }
    }
    const rel = workspace ? relativeToRoot(entry.path, workspace.root) : entry.relPath;
    showDiffContent(
      entry.path,
      left,
      right,
      `${rel}  [${statusCharFor(entry)}]`,
      {
        path: entry.path,
        staged: false,
        untracked: entry.untracked,
        headBase,
      },
      modifiedOverride,
    );
    diffHunkIndex = 0;
    await loadDiffHunks();
  } catch (err) {
    showToast(friendlyError(err), 'error');
  }
}

async function reloadGitDiff(): Promise<void> {
  const mode = diffMode;
  if (!mode) {
    return;
  }
  let left: string | null;
  let right: string | null = null;
  let modifiedOverride: Mon.editor.ITextModel | null = null;
  if (mode.staged || mode.headBase) {
    left = await api.gitShow('HEAD', mode.path);
    if (mode.staged) {
      right = await api.gitShow('index', mode.path);
    } else {
      const tab = openFiles.find((f) => f.path === mode.path);
      if (tab) {
        modifiedOverride = tab.model;
      } else {
        right = await api.gitWorktreeFile(mode.path);
      }
    }
  } else {
    left = await api.gitShow('index', mode.path);
    if (left === null) {
      left = await api.gitShow('HEAD', mode.path);
    }
    const tab = openFiles.find((f) => f.path === mode.path);
    if (tab) {
      modifiedOverride = tab.model;
    } else {
      right = await api.gitWorktreeFile(mode.path);
    }
  }
  const diff = await api.gitDiff({ path: mode.path, staged: mode.staged });
  const hunks = diff && !diff.isBinary ? diff.hunks : [];
  if (hunks.length === 0) {
    closeGitDiff();
    return;
  }
  const title = dom.diffTitle.textContent ?? '';
  showDiffContent(mode.path, left, right, title, mode, modifiedOverride);
  diffHunks = hunks;
  if (diffHunkIndex >= hunks.length) {
    diffHunkIndex = hunks.length - 1;
  }
  updateDiffHunkBar();
  revealDiffHunk();
}

async function stageCurrentHunk(): Promise<void> {
  const mode = diffMode;
  const hunk = diffHunks[diffHunkIndex];
  if (!mode || !hunk) {
    return;
  }
  try {
    if (mode.staged) {
      await api.gitUnstageHunk(mode.path, hunk.index);
      showToast(t('git.hunkUnstaged'));
    } else {
      await api.gitStageHunk(mode.path, hunk.index);
      showToast(t('git.hunkStaged'));
    }
  } catch (err) {
    showToast(friendlyError(err), 'error');
    return;
  }
  gitView?.scheduleRefresh();
  quickDiff?.scheduleRefresh();
  if (mode.untracked) {
    await refreshFromDisk();
    closeGitDiff();
    return;
  }
  await reloadGitDiff();
}

async function discardCurrentHunk(): Promise<void> {
  const mode = diffMode;
  const hunk = diffHunks[diffHunkIndex];
  if (!mode || !hunk || mode.staged || mode.untracked) {
    return;
  }
  const ok = await confirmModal({
    title: t('git.discardHunkTitle'),
    message: t('git.discardHunkMessage'),
    confirmText: t('git.discard'),
    danger: true,
  });
  if (!ok) {
    return;
  }
  try {
    await api.gitDiscardHunk(mode.path, hunk.index);
    showToast(t('git.hunkDiscarded'));
  } catch (err) {
    showToast(friendlyError(err), 'error');
    return;
  }
  // worktree changed on disk: force reload of a dirty tab so the editor matches git
  const tab = openFiles.find((f) => f.path === mode.path);
  if (tab && tab.dirty) {
    tab.dirty = false;
  }
  await refreshFromDisk();
  await reloadGitDiff();
}

/* ---------- file history ---------- */

function closeHistoryView(): void {
  if (dom.historyView.hidden) {
    return;
  }
  dom.historyView.hidden = true;
  dom.historyList.textContent = '';
  updateBreadcrumbs();
}

async function openCommitDiff(filePath: string, commit: GitCommit): Promise<void> {
  try {
    const [original, modified] = await Promise.all([
      api.gitShow(`${commit.hash}^`, filePath),
      api.gitShow(commit.hash, filePath),
    ]);
    if (modified === null) {
      showToast(t('history.empty'), 'error');
      return;
    }
    const rel = workspace ? relativeToRoot(filePath, workspace.root) : filePath;
    showDiffContent(
      filePath,
      original,
      modified,
      `${rel}  ${commit.shortHash} ${commit.subject}`,
      null,
    );
    diffHunks = [];
    dom.diffHunkBar.hidden = true;
  } catch (err) {
    showToast(friendlyError(err), 'error');
  }
}

async function openFileHistory(filePath: string): Promise<void> {
  try {
    const commits = await api.gitFileLog(filePath, 80);
    if (commits.length === 0) {
      showToast(t('history.empty'));
      return;
    }
    const rel = workspace ? relativeToRoot(filePath, workspace.root) : filePath;
    dom.historyTitle.textContent = t('history.title', { name: rel });
    dom.historyList.textContent = '';
    const fragment = document.createDocumentFragment();
    for (const commit of commits) {
      const row = document.createElement('button');
      row.type = 'button';
      row.className = 'history-row';
      row.title = `${commit.hash}\n${commit.author} · ${commit.date}\n${commit.subject}`;
      const hash = document.createElement('span');
      hash.className = 'history-hash';
      hash.textContent = commit.shortHash;
      const subject = document.createElement('span');
      subject.className = 'history-subject';
      subject.textContent = commit.subject;
      const meta = document.createElement('span');
      meta.className = 'history-meta';
      meta.textContent = `${commit.author} · ${commit.date}`;
      row.append(hash, subject, meta);
      row.addEventListener('click', () => {
        void openCommitDiff(filePath, commit);
      });
      fragment.appendChild(row);
    }
    dom.historyList.appendChild(fragment);
    closeGitDiff();
    hideMultiDiffView();
    dom.historyView.hidden = false;
    updateBreadcrumbs();
  } catch (err) {
    showToast(friendlyError(err), 'error');
  }
}

function toggleBlame(): void {
  settings.gitBlame = !settings.gitBlame;
  saveSettings();
  quickDiff?.setBlameOn(settings.gitBlame);
  gitView?.refreshActiveFile();
  showToast(settings.gitBlame ? t('git.blameOn') : t('git.blameOff'));
}

async function openGroupMultiDiff(kind: GitChangeGroup): Promise<void> {
  try {
    const status = await api.gitStatus();
    if (!status.isRepo) {
      return;
    }
    let entries: GitEntry[];
    if (kind === 'staged') {
      entries = status.entries.filter(
        (en) => !en.untracked && !en.conflicted && en.indexStatus !== '.',
      );
    } else if (kind === 'changes') {
      entries = status.entries.filter(
        (en) => !en.untracked && !en.conflicted && en.worktreeStatus !== '.',
      );
    } else {
      entries = status.entries.filter((en) => en.untracked);
    }
    if (entries.length === 0) {
      showToast(t('git.noChanges'));
      return;
    }
    const label =
      kind === 'staged'
        ? t('git.staged')
        : kind === 'changes'
          ? t('git.changes')
          : t('git.untracked');
    const sections: MultiDiffSection[] = entries.map((entry) => {
      const name = baseName(entry.path);
      const rel = workspace ? relativeToRoot(entry.path, workspace.root) : entry.relPath;
      const char = statusCharFor(entry);
      const cls = entry.conflicted ? 'conflict' : entry.untracked ? 'U' : char;
      const editablePath =
        kind === 'staged'
          ? entry.worktreeStatus === '.'
            ? entry.path
            : undefined
          : entry.path;
      return {
        name,
        relPath: rel,
        languagePath: entry.path,
        statusChar: char,
        statusClass: cls,
        editablePath,
        load: async () => {
          const diff = await api.gitDiff({ path: entry.path, staged: kind === 'staged' });
          if (diff?.isBinary) {
            return { original: null, modified: null, binary: true };
          }
          if (kind === 'staged') {
            const original = await api.gitShow('HEAD', entry.path);
            const modified = await api.gitShow('index', entry.path);
            return { original, modified, binary: false };
          }
          if (kind === 'untracked') {
            const modified = await api.gitWorktreeFile(entry.path);
            return { original: '', modified, binary: false };
          }
          let original = await api.gitShow('index', entry.path);
          if (original === null) {
            original = await api.gitShow('HEAD', entry.path);
          }
          const modified = await api.gitWorktreeFile(entry.path);
          return { original, modified, binary: false };
        },
      };
    });
    closeGitDiff();
    closeHistoryView();
    multiDiffTabTitle = `Git: ${label}`;
    multiDiffActive = true;
    updateWelcome();
    multiDiff?.open(`${label} · ${entries.length}`, sections);
    renderTabs();
  } catch (err) {
    showToast(friendlyError(err), 'error');
  }
}

function registerGitEditorActions(): void {
  editor.addAction({
    id: 'batgcode.git.fileHistory',
    label: t('git.fileHistory'),
    contextMenuGroupId: 'navigation',
    contextMenuOrder: 8,
    run: (ed) => {
      const model = ed.getModel();
      const path = model ? modelPaths.get(model.uri.toString()) : null;
      if (path) {
        void openFileHistory(path);
      }
    },
  });
  editor.addAction({
    id: 'batgcode.git.toggleBlame',
    label: t('git.toggleBlame'),
    contextMenuGroupId: 'navigation',
    contextMenuOrder: 9,
    run: () => {
      toggleBlame();
    },
  });
}

async function handleCloseRequested(): Promise<void> {
  if (closePromptOpen) {
    return;
  }
  const dirty = openFiles.filter((f) => f.dirty);
  if (dirty.length === 0) {
    await api.confirmClose();
    return;
  }
  closePromptOpen = true;
  try {
    const choice = await closeWindowModal(dirty.map((f) => f.name));
    if (choice === 'cancel') {
      return;
    }
    if (choice === 'save') {
      for (const tab of dirty) {
        const ok = await saveFile(tab.path);
        if (!ok) {
          return;
        }
      }
    }
    await api.confirmClose();
  } finally {
    closePromptOpen = false;
  }
}

async function afterHistoryApply(result: HistoryResult): Promise<void> {
  if (result.remapOld && result.remapNew) {
    remapPaths(result.remapOld, result.remapNew);
    await renderExplorer();
  } else {
    await refreshFromDisk();
  }
}

async function undoFileOp(): Promise<void> {
  try {
    const result = await api.historyUndo();
    if (!result.ok) {
      showToast(t('toast.nothingToUndo'));
      return;
    }
    await afterHistoryApply(result);
    showToast(t('toast.undoDone', { action: t(`actions.${result.action ?? ''}`) }));
  } catch (err) {
    showToast(friendlyError(err), 'error');
  }
}

async function redoFileOp(): Promise<void> {
  try {
    const result = await api.historyRedo();
    if (!result.ok) {
      showToast(t('toast.nothingToRedo'));
      return;
    }
    await afterHistoryApply(result);
    showToast(t('toast.redoDone', { action: t(`actions.${result.action ?? ''}`) }));
  } catch (err) {
    showToast(friendlyError(err), 'error');
  }
}

function openTitlebarMenu(): void {
  const rect = dom.btnTitlebarMenu.getBoundingClientRect();
  showContextMenu(rect.left, rect.bottom + 3, [
    {
      label: t('menu.newWindow'),
      icon: ICONS.newWindow,
      action: () => {
        void api.newWindow();
      },
    },
    { separator: true },
    {
      label: t('menu.open'),
      icon: ICONS.file,
      action: () => {
        void openFileViaDialog();
      },
    },
    {
      label: t('menu.openFolder'),
      icon: ICONS.folderOpen,
      action: () => {
        void openWorkspaceDialog();
      },
    },
    {
      label: t('menu.openWorkspace'),
      icon: ICONS.workspace,
      action: () => {
        void openWorkspaceFromFileDialog();
      },
    },
    {
      label: t('menu.terminal'),
      icon: ICONS.terminal,
      action: () => {
        void toggleTerminalPanel();
      },
    },
    { separator: true },
    {
      label: t('menu.autoSave'),
      icon: ICONS.save,
      checked: settings.autoSave,
      action: () => {
        toggleAutoSave();
      },
    },
    { separator: true },
    {
      label: t('menu.closeWindow'),
      icon: ICONS.close,
      action: () => {
        void api.closeWindow();
      },
    },
  ]);
}

function activateFile(filePath: string): void {
  closeGitDiff();
  closeHistoryView();
  hideMultiDiffView();
  if (activePath === filePath) {
    editor.focus();
    return;
  }
  const prev = openFiles.find((f) => f.path === activePath);
  if (prev && editor.getModel() === prev.model) {
    prev.viewState = editor.saveViewState();
  }
  const tab = openFiles.find((f) => f.path === filePath);
  if (!tab) {
    return;
  }
  activePath = filePath;
  editor.setModel(tab.model);
  if (tab.viewState) {
    editor.restoreViewState(tab.viewState);
  }
  applyEditorOptions();
  setSelection(filePath, false);
  renderTabs();
  updateWelcome();
  updateStatusbar();
  updateTitle();
  quickDiff?.setActivePath(filePath);
  gitView?.refreshActiveFile();
  void refreshOutline();
  updateBreadcrumbs();
  editor.focus();
}

async function saveFile(filePath: string): Promise<boolean> {
  const tab = openFiles.find((f) => f.path === filePath);
  if (!tab) {
    return false;
  }
  const version = tab.model.getAlternativeVersionId();
  const content = tab.model.getValue();
  try {
    await api.writeFile(tab.path, content);
  } catch (err) {
    showToast(t('toast.saveFailed', { msg: friendlyError(err) }), 'error');
    return false;
  }
  tab.savedVersion = version;
  tab.savedContent = content;
  tab.dirty = isTabDirty(tab);
  renderTabs();
  updateTitle();
  updateStatusbar();
  quickDiff?.scheduleRefresh();
  gitView?.scheduleRefresh();
  scheduleOutlineRefresh();
  return true;
}

async function saveActive(): Promise<boolean> {
  if (!activePath) {
    return false;
  }
  return saveFile(activePath);
}

async function saveAll(): Promise<void> {
  for (const tab of [...openFiles]) {
    if (tab.dirty) {
      const ok = await saveFile(tab.path);
      if (!ok) {
        return;
      }
    }
  }
}

async function closeFile(filePath: string, force = false): Promise<boolean> {
  const tab = openFiles.find((f) => f.path === filePath);
  if (!tab) {
    return true;
  }
  if (diffMode && diffMode.path === filePath) {
    closeGitDiff();
  }
  if (!force && tab.dirty) {
    activateFile(filePath);
    const choice = await unsavedModal(tab.name);
    if (choice === 'cancel') {
      return false;
    }
    if (choice === 'save') {
      const ok = await saveFile(filePath);
      if (!ok) {
        return false;
      }
    }
  }
  const index = openFiles.indexOf(tab);
  if (index < 0) {
    return true;
  }
  const wasActive = activePath === filePath;
  openFiles.splice(index, 1);
  releaseLspDoc(filePath);
  clearAutoSave(filePath);
  modelPaths.delete(tab.model.uri.toString());
  if (wasActive) {
    activePath = null;
    editor.setModel(null);
    tab.model.dispose();
    quickDiff?.setActivePath(null);
    const next = openFiles[index] ?? openFiles[index - 1] ?? null;
    if (next) {
      activateFile(next.path);
    }
  } else {
    tab.model.dispose();
  }
  renderTabs();
  updateWelcome();
  updateStatusbar();
  updateTitle();
  gitView?.refreshActiveFile();
  scheduleOutlineRefresh();
  updateBreadcrumbs();
  problems.refresh();
  void scanner.sync();
  return true;
}

async function closeActive(): Promise<void> {
  if (multiDiffActive) {
    multiDiff?.close();
    return;
  }
  if (!activePath) {
    return;
  }
  await closeFile(activePath);
}

/* ---------- ui state ---------- */

function applyEditorOptions(): void {
  const active = openFiles.find((f) => f.path === activePath);
  const degraded = Boolean(active && active.large && settings.largeFileMode);
  editor.updateOptions({ minimap: { enabled: !degraded } });
}

function updateWelcome(): void {
  dom.editorArea.classList.toggle('has-tabs', openFiles.length > 0 || multiDiffTabTitle !== null);
}

function updateTitle(): void {
  const active = openFiles.find((f) => f.path === activePath);
  const parts: string[] = [];
  if (active) {
    parts.push(active.name);
  }
  if (workspace) {
    parts.push(workspace.name);
  }
  parts.push('BatGCode');
  const title = parts.join(' - ');
  document.title = active?.dirty ? `● ${title}` : title;
  dom.titlebarTitle.textContent = '';
  if (active?.dirty) {
    const icon = document.createElement('span');
    icon.className = 'titlebar-dirty-icon';
    icon.innerHTML = ICONS.dot;
    dom.titlebarTitle.appendChild(icon);
  }
  dom.titlebarTitle.appendChild(document.createTextNode(title));
}

function updateCursorStatus(pos: Mon.IPosition | null): void {
  dom.statusCursor.textContent = pos
    ? t('status.cursor', { line: pos.lineNumber, col: pos.column })
    : '';
}

function updateStatusbar(): void {
  dom.statusWorkspace.textContent = workspace ? workspace.name : t('status.noWorkspace');
  const active = openFiles.find((f) => f.path === activePath);
  if (!active) {
    dom.statusLanguage.textContent = '';
    dom.statusEol.style.display = 'none';
    dom.statusCursor.textContent = '';
    dom.statusDirty.hidden = true;
    return;
  }
  dom.statusDirty.hidden = !active.dirty;
  dom.statusDirty.textContent = '';
  if (active.dirty) {
    const icon = document.createElement('span');
    icon.className = 'status-dirty-icon';
    icon.innerHTML = ICONS.dot;
    dom.statusDirty.append(icon, document.createTextNode(t('status.unsaved')));
    dom.statusDirty.title = t('status.unsavedTitle');
  }
  dom.statusEol.style.display = '';
  dom.statusEol.textContent = active.model.getEOL() === '\r\n' ? 'CRLF' : 'LF';
  dom.statusLanguage.textContent = languageLabel(active.model.getLanguageId());
  updateCursorStatus(editor.getPosition());
}

function renderRecent(): void {
  dom.recentList.textContent = '';
  if (recent.length === 0) {
    const empty = document.createElement('div');
    empty.className = 'recent-empty';
    empty.textContent = t('welcome.emptyRecent');
    dom.recentList.appendChild(empty);
    return;
  }
  for (const item of recent) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'recent-item';
    btn.title = item.root;

    const icon = document.createElement('span');
    icon.className = 'recent-icon';
    icon.innerHTML = ICONS.folder;

    const text = document.createElement('span');
    text.className = 'recent-text';
    const name = document.createElement('span');
    name.className = 'recent-name';
    name.textContent = item.name;
    const pathEl = document.createElement('span');
    pathEl.className = 'recent-path';
    pathEl.textContent = item.root;
    text.append(name, pathEl);

    btn.append(icon, text);
    btn.addEventListener('click', () => {
      void openRecent(item);
    });
    dom.recentList.appendChild(btn);
  }
}

function setWelcomeButton(btn: HTMLButtonElement, icon: string, label: string): void {
  btn.textContent = '';
  const iconEl = document.createElement('span');
  iconEl.className = 'welcome-link-icon';
  iconEl.innerHTML = icon;
  const textEl = document.createElement('span');
  textEl.textContent = label;
  btn.append(iconEl, textEl);
}

function syncActivityState(): void {
  const sidebarVisible = !dom.sidebar.classList.contains('hidden');
  dom.btnExplorer.classList.toggle('active', sidebarVisible && activeView === 'explorer');
  dom.btnSearch.classList.toggle('active', sidebarVisible && activeView === 'search');
  dom.btnGit.classList.toggle('active', sidebarVisible && activeView === 'git');
  dom.btnSettings.classList.toggle('active', sidebarVisible && activeView === 'settings');
}

function applySidebarView(): void {
  const isExplorer = activeView === 'explorer';
  const isSearch = activeView === 'search';
  const isGit = activeView === 'git';
  const isSettings = activeView === 'settings';
  dom.sidebarHeader.hidden = !isExplorer;
  dom.tree.hidden = !isExplorer;
  dom.workspaceName.hidden = !isExplorer || !workspace;
  dom.searchView.hidden = !isSearch;
  dom.gitView.hidden = !isGit;
  dom.settingsView.hidden = !isSettings;
  if (isExplorer && workspace) {
    dom.workspaceName.textContent = workspace.name.toUpperCase();
    dom.workspaceName.title = workspace.root;
  }
  renderOutline();
  updateBreadcrumbs();
  syncActivityState();
}

function showSidebarView(view: 'explorer' | 'search' | 'git' | 'settings'): void {
  activeView = view;
  dom.sidebar.classList.remove('hidden');
  applySidebarView();
  if (view === 'search') {
    searchView?.focusInput();
  } else if (view === 'git') {
    void gitView.refresh();
  }
}

function openSearchView(): void {
  showSidebarView('search');
}

function openGitView(): void {
  showSidebarView('git');
}

function toggleSidebar(): void {
  dom.sidebar.classList.toggle('hidden');
  syncActivityState();
}

function focusExplorer(): void {
  showSidebarView('explorer');
  dom.btnExplorer.focus();
}

/* ---------- workspace / quick open ---------- */

async function confirmSwitchWorkspace(): Promise<boolean> {
  if (!openFiles.some((f) => f.dirty)) {
    return true;
  }
  return confirmModal({
    title: t('confirm.switchTitle'),
    message: t('confirm.switchMessage'),
    confirmText: t('confirm.switchContinue'),
    danger: true,
  });
}

async function applyWorkspace(info: WorkspaceInfo, needConfirm = true): Promise<boolean> {
  if (needConfirm && !(await confirmSwitchWorkspace())) {
    return false;
  }
  for (const f of [...openFiles]) {
    await closeFile(f.path, true);
  }
  closeGitDiff();
  closeHistoryView();
  multiDiff?.close();
  multiDiffTabTitle = null;
  multiDiffActive = false;
  quickDiff?.setActivePath(null);
  latestGitStatus = null;
  workspace = info;
  scanner.clear();
  expanded.clear();
  selectedPath = null;
  selectedIsDir = false;
  addRecent(info);
  await renderExplorer();
  void scanner.sync();
  gitView?.scheduleRefresh();
  updateStatusbar();
  updateTitle();
  return true;
}

async function openWorkspaceDialog(): Promise<void> {
  try {
    if (!(await confirmSwitchWorkspace())) {
      return;
    }
    const info = await api.openWorkspace();
    if (!info) {
      return;
    }
    await applyWorkspace(info, false);
  } catch (err) {
    showToast(friendlyError(err), 'error');
  }
}

async function openWorkspaceFromFileDialog(): Promise<void> {
  try {
    if (!(await confirmSwitchWorkspace())) {
      return;
    }
    const result = await api.openWorkspaceFromFile();
    if (!result) {
      return;
    }
    await applyWorkspace(result.workspace, false);
    if (result.folderCount > 1) {
      showToast(t('toast.workspaceMultiFolder', { count: result.folderCount }));
    }
  } catch (err) {
    showToast(friendlyError(err), 'error');
  }
}

async function openFileViaDialog(): Promise<void> {
  try {
    const filePath = await api.pickFile();
    if (!filePath) {
      return;
    }
    const inside = workspace !== null && isSameOrInside(filePath, workspace.root);
    if (!inside) {
      if (!(await confirmSwitchWorkspace())) {
        return;
      }
      const info = await api.setWorkspace(dirName(filePath));
      await applyWorkspace(info, false);
    }
    await openFile(filePath);
  } catch (err) {
    showToast(friendlyError(err), 'error');
  }
}

async function openRecent(item: WorkspaceInfo): Promise<void> {
  if (!(await confirmSwitchWorkspace())) {
    return;
  }
  try {
    const info = await api.setWorkspace(item.root);
    await applyWorkspace(info, false);
  } catch (err) {
    showToast(t('toast.cannotOpen', { msg: friendlyError(err) }), 'error');
    removeRecent(item.root);
  }
}

async function openQuickOpenDialog(): Promise<void> {
  if (!workspace) {
    showToast(t('toast.openFolderFirst'));
    return;
  }
  let files: string[];
  try {
    files = await api.listFiles();
  } catch (err) {
    showToast(friendlyError(err), 'error');
    return;
  }
  const root = workspace.root;
  const items = files.map((p) => ({ path: p, label: relativeToRoot(p, root) }));
  openQuickOpen(
    items,
    (p) => {
      void openFile(p);
    },
    () => {
      editor.focus();
    },
  );
}

/* ---------- external file changes ---------- */

function handleFsChanged(): void {
  if (fsRefreshTimer !== null) {
    window.clearTimeout(fsRefreshTimer);
  }
  fsRefreshTimer = window.setTimeout(() => {
    fsRefreshTimer = null;
    void refreshFromDisk();
  }, 200);
}

async function refreshFromDisk(): Promise<void> {
  if (!workspace) {
    return;
  }
  await renderExplorer();
  await scanner.sync();
  void api.lspRefresh();
  gitView?.scheduleRefresh();
  for (const tab of [...openFiles]) {
    if (tab.dirty) {
      continue;
    }
    let content: string;
    try {
      content = (await api.readFile(tab.path)).content;
    } catch {
      continue;
    }
    const model = tab.model;
    const normalize = (s: string): string => s.replace(/\r\n/g, '\n');
    if (normalize(content) === normalize(model.getValue())) {
      continue;
    }
    syncing = true;
    try {
      const viewState =
        activePath === tab.path ? editor.saveViewState() : tab.viewState;
      model.setValue(content);
      model.setEOL(
        detectEol(content) === 'CRLF'
          ? monaco.editor.EndOfLineSequence.CRLF
          : monaco.editor.EndOfLineSequence.LF,
      );
      tab.savedVersion = model.getAlternativeVersionId();
      tab.savedContent = model.getValue();
      tab.dirty = false;
      if (activePath === tab.path && viewState) {
        editor.restoreViewState(viewState);
      }
    } finally {
      syncing = false;
    }
    renderTabs();
    updateTitle();
    updateStatusbar();
  }
  quickDiff?.scheduleRefresh();
  scheduleOutlineRefresh();
}

/* ---------- shortcuts ---------- */

function wireShortcuts(): void {
  editor.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyCode.KeyS, () => {
    void saveActive();
  });
  editor.addCommand(
    monaco.KeyMod.CtrlCmd | monaco.KeyMod.Shift | monaco.KeyCode.KeyS,
    () => {
      void saveAll();
    },
  );
  editor.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyCode.KeyW, () => {
    void closeActive();
  });
  editor.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyCode.KeyB, () => {
    toggleSidebar();
  });
  editor.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyCode.KeyP, () => {
    void openQuickOpenDialog();
  });
  editor.addCommand(
    monaco.KeyMod.CtrlCmd | monaco.KeyMod.Shift | monaco.KeyCode.KeyE,
    () => {
      focusExplorer();
    },
  );
  editor.addCommand(
    monaco.KeyMod.CtrlCmd | monaco.KeyMod.Shift | monaco.KeyCode.KeyM,
    () => {
      problems.togglePanel();
    },
  );
  editor.addCommand(
    monaco.KeyMod.CtrlCmd | monaco.KeyMod.Shift | monaco.KeyCode.KeyF,
    () => {
      openSearchView();
    },
  );
  editor.addCommand(
    monaco.KeyMod.CtrlCmd | monaco.KeyMod.Shift | monaco.KeyCode.KeyG,
    () => {
      openGitView();
    },
  );
  editor.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyCode.Backquote, () => {
    void toggleTerminalPanel();
  });
  editor.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyMod.Alt | monaco.KeyCode.KeyT, () => {
    toggleBgTerminal();
  });
  editor.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyMod.Alt | monaco.KeyCode.KeyO, () => {
    toggleBgOutline();
  });
  editor.addCommand(
    monaco.KeyMod.CtrlCmd | monaco.KeyMod.Alt | monaco.KeyCode.KeyZ,
    () => {
      void undoFileOp();
    },
  );
  editor.addCommand(
    monaco.KeyMod.CtrlCmd | monaco.KeyMod.Alt | monaco.KeyMod.Shift | monaco.KeyCode.KeyZ,
    () => {
      void redoFileOp();
    },
  );

  window.addEventListener('keydown', (e) => {
    const mod = isMac ? e.metaKey && !e.ctrlKey : e.ctrlKey && !e.metaKey;
    if (!mod) {
      return;
    }
    const key = e.key.toLowerCase();
    if (e.altKey) {
      if (!editorHasFocus()) {
        if (key === 't' && !e.shiftKey) {
          e.preventDefault();
          toggleBgTerminal();
          return;
        }
        if (key === 'o' && !e.shiftKey) {
          e.preventDefault();
          toggleBgOutline();
          return;
        }
      }
      // global file-operation undo/redo works even while the editor is focused
      if (key === 'z' && !editorHasFocus()) {
        e.preventDefault();
        if (e.shiftKey) {
          void redoFileOp();
        } else {
          void undoFileOp();
        }
      }
      return;
    }
    // monaco commands already cover these while the editor has focus
    if (editorHasFocus()) {
      return;
    }
    if (!dom.modalBackdrop.hidden || !dom.quickOpen.hidden) {
      return;
    }
    if (key === 'z') {
      const target = e.target;
      const inInput =
        target instanceof HTMLElement &&
        target.closest('input, textarea, select, [contenteditable="true"]') !== null;
      if (inInput) {
        return;
      }
      e.preventDefault();
      if (e.shiftKey) {
        void redoFileOp();
      } else {
        void undoFileOp();
      }
      return;
    }
    if (key === 's') {
      e.preventDefault();
      if (e.shiftKey) {
        void saveAll();
      } else {
        void saveActive();
      }
    } else if (key === 'w' && !e.shiftKey) {
      e.preventDefault();
      void closeActive();
    } else if (key === 'b' && !e.shiftKey) {
      e.preventDefault();
      toggleSidebar();
    } else if (key === 'p' && !e.shiftKey) {
      e.preventDefault();
      void openQuickOpenDialog();
    } else if (key === 'e' && e.shiftKey) {
      e.preventDefault();
      focusExplorer();
    } else if (key === 'm' && e.shiftKey) {
      e.preventDefault();
      problems.togglePanel();
    } else if (key === 'f' && e.shiftKey) {
      e.preventDefault();
      openSearchView();
    } else if (key === 'g' && e.shiftKey) {
      e.preventDefault();
      openGitView();
    } else if (key === '`' && !e.shiftKey) {
      e.preventDefault();
      void toggleTerminalPanel();
    }
  });
}

function wireToolbar(): void {
  dom.btnNewFile.innerHTML = ICONS.newFile;
  dom.btnNewFolder.innerHTML = ICONS.newFolder;
  dom.btnRefresh.innerHTML = ICONS.refresh;
  dom.btnCollapse.innerHTML = ICONS.collapseAll;
  dom.btnTitlebarMenu.addEventListener('click', () => openTitlebarMenu());

  dom.btnExplorer.addEventListener('click', () => {
    if (!dom.sidebar.classList.contains('hidden') && activeView === 'explorer') {
      dom.sidebar.classList.add('hidden');
      syncActivityState();
    } else {
      showSidebarView('explorer');
    }
  });
  dom.btnSearch.addEventListener('click', () => {
    if (!dom.sidebar.classList.contains('hidden') && activeView === 'search') {
      dom.sidebar.classList.add('hidden');
      syncActivityState();
    } else {
      openSearchView();
    }
  });
  dom.btnGit.addEventListener('click', () => {
    if (!dom.sidebar.classList.contains('hidden') && activeView === 'git') {
      dom.sidebar.classList.add('hidden');
      syncActivityState();
    } else {
      openGitView();
    }
  });
  dom.diffClose.innerHTML = ICONS.close;
  dom.diffClose.addEventListener('click', () => closeGitDiff());
  wireOutline();
  dom.diffHunkPrev.innerHTML = ICONS.chevronLeft;
  dom.diffHunkNext.innerHTML = ICONS.chevronRight;
  dom.diffHunkPrev.addEventListener('click', () => moveDiffHunk(-1));
  dom.diffHunkNext.addEventListener('click', () => moveDiffHunk(1));
  dom.diffHunkStage.addEventListener('click', () => {
    void stageCurrentHunk();
  });
  dom.diffHunkDiscard.addEventListener('click', () => {
    void discardCurrentHunk();
  });
  dom.historyClose.innerHTML = ICONS.close;
  dom.historyClose.addEventListener('click', () => closeHistoryView());
  dom.btnSettings.addEventListener('click', () => {
    if (!dom.sidebar.classList.contains('hidden') && activeView === 'settings') {
      dom.sidebar.classList.add('hidden');
      syncActivityState();
    } else {
      showSidebarView('settings');
    }
  });
  dom.settingLargeFile.checked = settings.largeFileMode;
  dom.settingLargeFile.addEventListener('change', () => {
    settings.largeFileMode = dom.settingLargeFile.checked;
    saveSettings();
    applyEditorOptions();
  });
  dom.settingTsSemantic.checked = settings.tsSemantic;
  dom.settingTsSemantic.addEventListener('change', () => {
    settings.tsSemantic = dom.settingTsSemantic.checked;
    saveSettings();
    setSemanticValidation(settings.tsSemantic);
    window.setTimeout(() => problems.refresh(), 400);
  });
  let localeDropdown!: DropdownHandle;
  localeDropdown = createDropdown({
    items: [
      { value: 'en', label: 'English' },
      { value: 'zh-CN', label: '简体中文' },
      { value: 'zh-TW', label: '繁體中文' },
    ],
    value: getLocale(),
    onChange: (value) => {
      void (async () => {
        const next = value as Locale;
        if (next === getLocale()) {
          return;
        }
        if (openFiles.some((f) => f.dirty)) {
          const ok = await confirmModal({
            title: t('settings.language.reloadTitle'),
            message: t('settings.language.reloadMessage'),
            confirmText: t('settings.language.reloadContinue'),
            danger: true,
          });
          if (!ok) {
            localeDropdown.setValue(getLocale());
            return;
          }
        }
        settings.locale = next;
        saveSettings();
        location.reload();
      })();
    },
  });
  dom.settingLocaleMount.appendChild(localeDropdown.el);

  const deleteDropdown = createDropdown({
    items: [
      { value: 'trash', label: t('settings.deleteMode.trash') },
      { value: 'permanent', label: t('settings.deleteMode.permanent') },
    ],
    value: settings.deleteMode,
    onChange: (value) => {
      settings.deleteMode = value === 'permanent' ? 'permanent' : 'trash';
      saveSettings();
      void api.setDeleteMode(settings.deleteMode);
    },
  });
  dom.settingDeleteMount.appendChild(deleteDropdown.el);

  const problemsDropdown = createDropdown({
    items: [
      { value: 'vscode', label: t('settings.problemsLevel.vscode') },
      { value: 'errorsWarnings', label: t('settings.problemsLevel.errorsWarnings') },
      { value: 'all', label: t('settings.problemsLevel.all') },
    ],
    value: settings.problemsLevel,
    onChange: (value) => {
      if (value !== 'all' && value !== 'errorsWarnings' && value !== 'vscode') {
        return;
      }
      settings.problemsLevel = value;
      saveSettings();
      problems.refresh();
      // re-request lsp diagnostics so hints/info get restored or filtered again
      void api.lspRefresh();
    },
  });
  dom.settingProblemsMount.appendChild(problemsDropdown.el);

  const themeDropdown = createDropdown({
    items: [
      { value: 'dark', label: t('settings.theme.dark') },
      { value: 'light', label: t('settings.theme.light') },
      { value: 'system', label: t('settings.theme.system') },
    ],
    value: settings.theme,
    onChange: (value) => {
      if (!isThemeMode(value)) {
        return;
      }
      settings.theme = value;
      saveSettings();
      applyTheme(value);
    },
  });
  dom.settingThemeMount.appendChild(themeDropdown.el);

  const explorerSortDropdown = createDropdown({
    items: [
      { value: 'default', label: t('settings.explorerSort.default') },
      { value: 'mixed', label: t('settings.explorerSort.mixed') },
      { value: 'filesFirst', label: t('settings.explorerSort.filesFirst') },
      { value: 'type', label: t('settings.explorerSort.type') },
      { value: 'modified', label: t('settings.explorerSort.modified') },
    ],
    value: settings.explorerSort,
    onChange: (value) => {
      if (!isExplorerSortMode(value)) {
        return;
      }
      settings.explorerSort = value;
      saveSettings();
      void renderExplorer();
    },
  });
  dom.settingExplorerSortMount.appendChild(explorerSortDropdown.el);
  dom.settingExplorerReverse.checked = settings.explorerSortReverse;
  dom.settingExplorerReverse.addEventListener('change', () => {
    settings.explorerSortReverse = dom.settingExplorerReverse.checked;
    saveSettings();
    void renderExplorer();
  });
  dom.settingExplorerCompact.checked = settings.explorerCompactFolders;
  dom.settingExplorerCompact.addEventListener('change', () => {
    settings.explorerCompactFolders = dom.settingExplorerCompact.checked;
    saveSettings();
    void renderExplorer();
  });
  dom.settingExplorerDecorations.checked = settings.explorerDecorations;
  dom.settingExplorerDecorations.addEventListener('change', () => {
    settings.explorerDecorations = dom.settingExplorerDecorations.checked;
    saveSettings();
    applyTreeDecorations();
  });
  dom.settingBgTerminal.checked = settings.bgApplyTerminal;
  dom.settingBgTerminal.addEventListener('change', () => {
    settings.bgApplyTerminal = dom.settingBgTerminal.checked;
    saveSettings();
    applyBackgrounds();
  });
  dom.settingBgOutline.checked = settings.bgApplyOutline;
  dom.settingBgOutline.addEventListener('change', () => {
    settings.bgApplyOutline = dom.settingBgOutline.checked;
    saveSettings();
    applyBackgrounds();
  });
  dom.btnNewFile.addEventListener('click', () => {
    if (!workspace) {
      void openWorkspaceDialog();
      return;
    }
    const dir = targetDir();
    if (dir) {
      void newFileIn(dir);
    }
  });
  dom.btnNewFolder.addEventListener('click', () => {
    if (!workspace) {
      void openWorkspaceDialog();
      return;
    }
    const dir = targetDir();
    if (dir) {
      void newFolderIn(dir);
    }
  });
  dom.btnRefresh.addEventListener('click', () => {
    void renderExplorer();
  });
  dom.btnCollapse.addEventListener('click', () => {
    expanded.clear();
    void renderExplorer();
  });
  dom.welcomeOpenFile.addEventListener('click', () => {
    void openFileViaDialog();
  });
  dom.welcomeOpenFolder.addEventListener('click', () => {
    void openWorkspaceDialog();
  });
  dom.statusEol.addEventListener('click', () => {
    const active = openFiles.find((f) => f.path === activePath);
    if (!active) {
      return;
    }
    const target =
      active.model.getEOL() === '\r\n'
        ? monaco.editor.EndOfLineSequence.LF
        : monaco.editor.EndOfLineSequence.CRLF;
    active.model.pushEOL(target);
    updateStatusbar();
    editor.focus();
  });
}

const HTML_LIKE_LANGS = new Set([
  'html',
  'php',
  'handlebars',
  'razor',
  'xml',
  'vue',
  'svelte',
  'astro',
]);

const VOID_HTML_TAGS = new Set([
  'area',
  'base',
  'br',
  'col',
  'embed',
  'hr',
  'img',
  'input',
  'link',
  'meta',
  'param',
  'source',
  'track',
  'wbr',
  '!doctype',
]);

let autoClosingTag = false;

// vscode auto closing tags: typing '>' after an opening tag inserts the matching closing tag
function maybeAutoCloseTag(tab: OpenFile, e: Mon.editor.IModelContentChangedEvent): void {
  if (autoClosingTag || syncing || e.isUndoing || e.isRedoing || e.changes.length !== 1) {
    return;
  }
  const change = e.changes[0];
  if (change.rangeLength !== 0 || !change.text.endsWith('>')) {
    return;
  }
  const model = tab.model;
  if (!HTML_LIKE_LANGS.has(model.getLanguageId())) {
    return;
  }
  // run after monaco has moved the cursor past the typed '>'
  window.setTimeout(() => {
    if (autoClosingTag || activePath !== tab.path || editor.getModel() !== model) {
      return;
    }
    const pos = editor.getPosition();
    if (!pos) {
      return;
    }
    const line = model.getLineContent(pos.lineNumber);
    const before = line.slice(0, pos.column - 1);
    if (!before.endsWith('>')) {
      return;
    }
    const match = /<([A-Za-z][\w:.-]*)(?:\s[^<>]*)?>$/.exec(before);
    if (!match) {
      return;
    }
    const tag = match[1];
    if (VOID_HTML_TAGS.has(tag.toLowerCase()) || /\/\s*>$/.test(before)) {
      return;
    }
    const after = line.slice(pos.column - 1);
    const closeRe = new RegExp('^\\s*</' + tag.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '>', 'i');
    if (closeRe.test(after)) {
      return;
    }
    autoClosingTag = true;
    try {
      const insertAt = pos.column;
      editor.executeEdits(
        'batgcode.autoCloseTag',
        [
          {
            range: new monaco.Range(pos.lineNumber, insertAt, pos.lineNumber, insertAt),
            text: '</' + tag + '>',
          },
        ],
        [new monaco.Selection(pos.lineNumber, insertAt, pos.lineNumber, insertAt)],
      );
    } catch {
      // ignore if model changed meanwhile
    } finally {
      autoClosingTag = false;
    }
  }, 0);
}

function exposeDebugApi(): void {
  window.__batgcode = {
    getWorkspace: () => workspace,
    getOpenTabs: () =>
      openFiles.map((f) => ({
        path: f.path,
        name: f.name,
        dirty: f.dirty,
        active: f.path === activePath,
      })),
    getActivePath: () => activePath,
    getActiveContent: () => {
      const active = openFiles.find((f) => f.path === activePath);
      return active ? active.model.getValue() : null;
    },
    openFile: (p: string) => openFile(p),
    saveActive: () => saveActive(),
    closeActive: () => closeActive(),
  };
}

async function boot(): Promise<void> {
  configureLanguages();
  applyTheme(settings.theme);
  window.matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => {
    if (settings.theme === 'system') {
      applyTheme('system');
    }
  });
  editor = createEditor(dom.editorHost);
  setSemanticValidation(settings.tsSemantic);
  void api.setOfflineMode(settings.offlineMode);
  void api.setDeleteMode(settings.deleteMode);
  document.body.dataset.platform = api.platform;

  const sysLocale = await api.getAppLocale().catch(() => 'en');
  setLocale(settings.locale || resolveLocale(sysLocale));
  applyStaticI18n();

  quickDiff = new QuickDiffController(editor, {
    onInfo: (message) => showToast(message),
    onError: (message) => showToast(message, 'error'),
    onAfterStage: () => {
      gitView?.scheduleRefresh();
      void refreshFromDisk();
    },
  });
  quickDiff.setBlameOn(settings.gitBlame);
  registerGitEditorActions();

  scanner = new WorkspaceScanner(
    (p) => openFiles.some((f) => f.path === p),
    () => {
      problems.refresh();
      sendLspFiles();
    },
  );
  searchView = new SearchView({
    getRelativePath: (p) => (workspace ? relativeToRoot(p, workspace.root) : p),
    getDirtyPaths: () => openFiles.filter((f) => f.dirty).map((f) => f.path),
    getOpenPaths: () => openFiles.map((f) => f.path),
    onReveal: (match) => {
      void revealSearchMatch(match);
    },
    onAfterReplace: () => {
      void refreshFromDisk();
    },
    onInfo: (message) => showToast(message),
    onError: (message) => showToast(message, 'error'),
  });
  gitView = new GitView({
    getWorkspace: () => workspace,
    getRelativePath: (p) => (workspace ? relativeToRoot(p, workspace.root) : p),
    getActiveFile: () => activePath,
    isBlameOn: () => settings.gitBlame,
    onOpenDiff: (entry) => {
      void openGitDiff(entry);
    },
    onViewGroupChanges: (kind) => {
      void openGroupMultiDiff(kind);
    },
    onShowFileHistory: (path) => {
      void openFileHistory(path);
    },
    onToggleBlame: () => {
      toggleBlame();
    },
    onStatusChanged: (status) => {
      latestGitStatus = status;
      applyTreeDecorations();
    },
    onError: (message) => showToast(message, 'error'),
    onInfo: (message) => showToast(message),
    confirmDiscard: (name) =>
      confirmModal({
        title: t('git.discardTitle', { name }),
        message: t('git.discardMessage'),
        confirmText: t('git.discard'),
        danger: true,
      }),
    afterFilesChanged: () => {
      void refreshFromDisk();
    },
  });
  bottomPanel = new BottomPanel({
    onStage: (tab, visible) => {
      problems?.onPanelStage(tab, visible);
      if (tab === 'terminal') {
        if (terminalPanel) {
          terminalPanel.onPanelStage(tab, visible);
        } else if (visible) {
          void ensureTerminal().then((tp) => tp?.onPanelStage(tab, visible));
        }
      }
    },
  });
  problems = new ProblemsController({
    getFiles: () => [
      ...openFiles.map((f) => ({ path: f.path, name: f.name, model: f.model })),
      ...scanner.getFiles(),
    ],
    getRelativePath: (p) => (workspace ? relativeToRoot(p, workspace.root) : p),
    getLevel: () => settings.problemsLevel,
    onReveal: (item) => {
      void revealProblem(item);
    },
    onPanelClosed: () => {
      editor.focus();
    },
  }, bottomPanel);
  api.onLspDiagnostics((payload) => applyLspDiagnostics(payload));
  api.onCloseRequested(() => {
    void handleCloseRequested();
  });

  multiDiff = new MultiDiffView(
    () => {
      closeMultiDiffTabState();
      editor.focus();
    },
    {
      getEditableModel: async (filePath) => {
        const tab = await ensureEditableFile(filePath, false);
        return tab ? tab.model : null;
      },
      onEditableFocus: (filePath) => {
        setActiveFileBehindOverlay(filePath);
      },
    },
  );
  wireToolbar();
  wireTabs();
  wireExplorer();
  wireShortcuts();
  registerLspCompletions((model) => modelPaths.get(model.uri.toString()) ?? null);
  void import('./emmet').then((m) => m.registerEmmet());
  applyToolbarI18n();
  applySidebarView();
  applySidebarWidth();
  wireSidebarResizer();
  dom.welcomeLogo.src = logoUrl;
  document.getElementById('welcome-loading')?.remove();
  renderRecent();
  renderBgSlots();

  try {
    bgImages = await api.bgGetAll();
  } catch {
    bgImages = { editor: null, sidebar: null, panel: null };
  }
  applyBackgrounds();
  renderBgSlots();
  void api.setAppLocale(getLocale()).catch(() => {});

  editor.onDidChangeCursorPosition(() => {
    updateCursorStatus(editor.getPosition());
    updateBreadcrumbs();
  });


  api.onFsChanged(() => handleFsChanged());

  try {
    workspace = await api.getWorkspace();
  } catch {
    workspace = null;
  }
  expanded.clear();
  if (workspace) {
    addRecent(workspace);
  }
  await renderExplorer();
  // startup: defer workspace-wide scans / git / lsp probing until after first paint
  window.setTimeout(() => void scanner.sync(), 600);
  renderTabs();
  renderOutline();
  void refreshOutline();
  updateWelcome();
  updateStatusbar();
  updateTitle();
  exposeDebugApi();
  window.setTimeout(() => gitView.scheduleRefresh(), 800);
}

void boot();
