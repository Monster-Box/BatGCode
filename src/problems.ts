import type * as Mon from 'monaco-editor';
import type { BottomPanel } from './bottom-panel';
import { monaco } from './editor';
import { t } from './i18n';
import { fileIcon, ICONS } from './icons';

export type ProblemSeverity = 'error' | 'warning' | 'info' | 'hint';

export type ProblemsLevel = 'all' | 'vscode' | 'errorsWarnings';

export interface ProblemItem {
  path: string;
  name: string;
  relPath: string;
  severity: ProblemSeverity;
  message: string;
  source: string;
  startLineNumber: number;
  startColumn: number;
  endLineNumber: number;
  endColumn: number;
}

export interface ProblemFile {
  path: string;
  name: string;
  model: Mon.editor.ITextModel;
}

export interface ProblemsOptions {
  getFiles(): ProblemFile[];
  getRelativePath(path: string): string;
  getLevel(): ProblemsLevel;
  onReveal(item: ProblemItem): void;
  onPanelClosed?(): void;
}

const SEVERITY_ORDER: Record<ProblemSeverity, number> = {
  error: 0,
  warning: 1,
  info: 2,
  hint: 3,
};

const SEVERITY_ICONS: Record<ProblemSeverity, string> = {
  error: ICONS.error,
  warning: ICONS.warning,
  info: ICONS.info,
  hint: ICONS.hint,
};

const SOURCE_SHORT: Record<string, string> = {
  typescript: 'ts',
  javascript: 'js',
};

function toSeverity(severity: Mon.MarkerSeverity): ProblemSeverity {
  switch (severity) {
    case monaco.MarkerSeverity.Error:
      return 'error';
    case monaco.MarkerSeverity.Warning:
      return 'warning';
    case monaco.MarkerSeverity.Info:
      return 'info';
    default:
      return 'hint';
  }
}

function formatSource(marker: Mon.editor.IMarker): string {
  const source = marker.source ? (SOURCE_SHORT[marker.source] ?? marker.source) : '';
  let code = '';
  const rawCode = marker.code;
  if (typeof rawCode === 'string') {
    code = rawCode;
  } else if (rawCode && typeof rawCode === 'object') {
    code = rawCode.value;
  }
  if (source && code) {
    return `${source}(${code})`;
  }
  return source || (code ? `(${code})` : '');
}

export class ProblemsController {
  private readonly options: ProblemsOptions;
  private readonly bottomPanel: BottomPanel;
  private items: ProblemItem[] = [];
  private stagedVisible = false;
  private query = '';
  private regexMode = false;
  private readonly collapsed = new Set<string>();
  private refreshTimer: number | null = null;

  private readonly statusBtn: HTMLButtonElement;
  private readonly statusErrors: HTMLElement;
  private readonly statusWarnings: HTMLElement;
  private readonly errorNum: HTMLElement;
  private readonly warningNum: HTMLElement;
  private readonly list: HTMLElement;
  private readonly filter: HTMLInputElement;
  private readonly regexBtn: HTMLButtonElement;
  private readonly badge: HTMLElement;

  constructor(options: ProblemsOptions, bottomPanel: BottomPanel) {
    this.options = options;
    this.bottomPanel = bottomPanel;
    this.statusBtn = document.getElementById('status-problems') as HTMLButtonElement;
    this.statusErrors = document.getElementById('status-errors') as HTMLElement;
    this.statusWarnings = document.getElementById('status-warnings') as HTMLElement;
    this.list = document.getElementById('problems-list') as HTMLElement;
    this.filter = document.getElementById('problems-filter') as HTMLInputElement;
    this.regexBtn = document.getElementById('problems-regex') as HTMLButtonElement;
    this.badge = document.getElementById('problems-badge') as HTMLElement;

    this.statusErrors.innerHTML = ICONS.error;
    this.errorNum = document.createElement('span');
    this.errorNum.className = 'problem-count-num';
    this.statusErrors.appendChild(this.errorNum);

    this.statusWarnings.innerHTML = ICONS.warning;
    this.warningNum = document.createElement('span');
    this.warningNum.className = 'problem-count-num';
    this.statusWarnings.appendChild(this.warningNum);

    this.wire();
    monaco.editor.onDidChangeMarkers(() => this.scheduleRefresh());
    this.refresh();
  }

  private wire(): void {
    this.statusBtn.addEventListener('click', () => this.togglePanel());

    const closeBtn = document.getElementById('panel-close') as HTMLElement;
    closeBtn.innerHTML = ICONS.close;
    closeBtn.addEventListener('click', () => this.closePanel());

    this.filter.addEventListener('input', () => {
      this.query = this.filter.value;
      this.renderList();
    });
    this.regexBtn.addEventListener('click', () => {
      this.regexMode = !this.regexMode;
      this.regexBtn.classList.toggle('active', this.regexMode);
      this.updateFilterPlaceholder();
      this.renderList();
      this.filter.focus();
    });
    this.updateFilterPlaceholder();
    this.filter.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        if (this.filter.value) {
          this.filter.value = '';
          this.query = '';
          this.renderList();
        } else {
          this.closePanel();
        }
      }
    });
  }

  private scheduleRefresh(): void {
    if (this.refreshTimer !== null) {
      return;
    }
    this.refreshTimer = window.setTimeout(() => {
      this.refreshTimer = null;
      this.refresh();
    }, 80);
  }

  refresh(): void {
    const files = this.options.getFiles();
    const level = this.options.getLevel();
    const items: ProblemItem[] = [];
    for (const file of files) {
      const markers = monaco.editor.getModelMarkers({ resource: file.model.uri });
      for (const marker of markers) {
        const severity = toSeverity(marker.severity);
        // VSCode hides Hint diagnostics in the Problems panel by default
        if (severity === 'hint' && level !== 'all') {
          continue;
        }
        if (severity === 'info' && level === 'errorsWarnings') {
          continue;
        }
        items.push({
          path: file.path,
          name: file.name,
          relPath: this.options.getRelativePath(file.path),
          severity,
          message: marker.message,
          source: formatSource(marker),
          startLineNumber: marker.startLineNumber,
          startColumn: marker.startColumn,
          endLineNumber: marker.endLineNumber,
          endColumn: marker.endColumn,
        });
      }
    }
    items.sort((a, b) => {
      if (a.path !== b.path) {
        return a.path.localeCompare(b.path, undefined, { numeric: true, sensitivity: 'base' });
      }
      if (a.startLineNumber !== b.startLineNumber) {
        return a.startLineNumber - b.startLineNumber;
      }
      if (a.startColumn !== b.startColumn) {
        return a.startColumn - b.startColumn;
      }
      return SEVERITY_ORDER[a.severity] - SEVERITY_ORDER[b.severity];
    });
    this.items = items;
    this.updateStatus();
    if (this.isPanelOpen()) {
      this.renderList();
    }
  }

  private updateStatus(): void {
    let errors = 0;
    let warnings = 0;
    for (const item of this.items) {
      if (item.severity === 'error') {
        errors += 1;
      } else if (item.severity === 'warning') {
        warnings += 1;
      }
    }
    this.errorNum.textContent = String(errors);
    this.warningNum.textContent = String(warnings);
    this.statusErrors.classList.toggle('dim', errors === 0);
    this.statusWarnings.classList.toggle('dim', warnings === 0);
    const mod = window.api.platform === 'darwin' ? '⌘' : 'Ctrl';
    this.statusBtn.title = t('status.problemsTitle', { errors, warnings, mod });
    // pick up language changes for placeholders and open list
    this.updateFilterPlaceholder();
    if (this.isPanelOpen()) {
      this.renderList();
    }
  }

  private updateFilterPlaceholder(): void {
    this.filter.placeholder = this.regexMode
      ? t('problems.filterRegexPlaceholder')
      : t('problems.filterPlaceholder');
  }

  private regexIsValid(): boolean {
    const raw = this.query.trim();
    if (!raw) {
      return true;
    }
    try {
      new RegExp(raw, 'i');
      return true;
    } catch {
      return false;
    }
  }

  private filteredItems(): ProblemItem[] {
    const raw = this.query.trim();
    if (!raw) {
      return this.items;
    }
    const haystack = (item: ProblemItem): string =>
      `${item.message}\n${item.source}\n${item.relPath}\n${item.name}`;
    if (this.regexMode) {
      if (!this.regexIsValid()) {
        return [];
      }
      const re = new RegExp(raw, 'i');
      return this.items.filter((item) => re.test(haystack(item)));
    }
    const tokens = raw.toLowerCase().split(/\s+/).filter(Boolean);
    return this.items.filter((item) => {
      const hay = haystack(item).toLowerCase();
      return tokens.every((t) => hay.includes(t));
    });
  }

  private renderList(): void {
    const invalidRegex = this.regexMode && !this.regexIsValid();
    this.filter.classList.toggle('invalid', invalidRegex);
    const items = this.filteredItems();
    this.list.textContent = '';
    this.updateBadge(items.length);

    if (this.items.length === 0) {
      this.list.appendChild(this.createEmpty(t('problems.empty')));
      return;
    }
    if (items.length === 0) {
      this.list.appendChild(
        this.createEmpty(invalidRegex ? t('problems.invalidRegex') : t('problems.noMatch')),
      );
      return;
    }

    const groups = new Map<string, ProblemItem[]>();
    for (const item of items) {
      const group = groups.get(item.path);
      if (group) {
        group.push(item);
      } else {
        groups.set(item.path, [item]);
      }
    }
    const fragment = document.createDocumentFragment();
    for (const [path, groupItems] of groups) {
      fragment.appendChild(this.createGroup(path, groupItems));
    }
    this.list.appendChild(fragment);
  }

  private updateBadge(count: number): void {
    this.badge.hidden = count === 0;
    this.badge.textContent = String(count);
  }

  private createEmpty(text: string): HTMLElement {
    const empty = document.createElement('div');
    empty.className = 'problems-empty';
    empty.textContent = text;
    return empty;
  }

  private createGroup(path: string, items: ProblemItem[]): HTMLElement {
    const group = document.createElement('div');
    group.className = 'problem-group';
    const isCollapsed = this.collapsed.has(path);

    const header = document.createElement('div');
    header.className = 'problem-file';
    header.title = path;

    const twisty = document.createElement('span');
    twisty.className = 'twisty';
    twisty.innerHTML = isCollapsed ? ICONS.chevronRight : ICONS.chevronDown;

    const icon = document.createElement('span');
    icon.className = 'tree-icon';
    icon.innerHTML = fileIcon(items[0].name);

    const name = document.createElement('span');
    name.className = 'problem-file-name';
    name.textContent = items[0].name;

    const rel = items[0].relPath;
    const dir = rel.slice(0, Math.max(0, rel.length - items[0].name.length)).replace(/\/$/, '');
    const dirEl = document.createElement('span');
    dirEl.className = 'problem-file-dir';
    dirEl.textContent = dir;

    const count = document.createElement('span');
    count.className = 'problem-file-count';
    count.textContent = String(items.length);

    header.append(twisty, icon, name, dirEl, count);
    header.addEventListener('click', () => {
      if (this.collapsed.has(path)) {
        this.collapsed.delete(path);
      } else {
        this.collapsed.add(path);
      }
      this.renderList();
    });
    group.appendChild(header);

    if (!isCollapsed) {
      for (const item of items) {
        group.appendChild(this.createItem(item));
      }
    }
    return group;
  }

  private createItem(item: ProblemItem): HTMLElement {
    const row = document.createElement('div');
    row.className = 'problem-item';
    row.tabIndex = 0;
    row.title = item.message;

    const sev = document.createElement('span');
    sev.className = `problem-severity ${item.severity}`;
    sev.innerHTML = SEVERITY_ICONS[item.severity];

    const message = document.createElement('span');
    message.className = 'problem-message';
    message.textContent = item.message;

    const source = document.createElement('span');
    source.className = 'problem-source';
    source.textContent = item.source;

    const pos = document.createElement('span');
    pos.className = 'problem-pos';
    pos.textContent = t('problems.position', {
      line: item.startLineNumber,
      col: item.startColumn,
    });

    row.append(sev, message, source, pos);
    row.addEventListener('click', () => this.options.onReveal(item));
    row.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        this.options.onReveal(item);
      }
    });
    return row;
  }

  togglePanel(): void {
    this.bottomPanel.toggle('problems');
  }

  openPanel(): void {
    this.bottomPanel.open('problems');
  }

  closePanel(): void {
    if (this.bottomPanel.isOpen() && this.bottomPanel.getTab() === 'problems') {
      this.bottomPanel.hide();
    }
  }

  isPanelOpen(): boolean {
    return this.bottomPanel.isOpen() && this.bottomPanel.getTab() === 'problems';
  }

  // called by the shared bottom panel when its tab / visibility changes
  onPanelStage(tab: 'problems' | 'terminal', visible: boolean): void {
    if (tab !== 'problems') {
      return;
    }
    const wasVisible = this.stagedVisible;
    this.stagedVisible = visible;
    this.statusBtn.classList.toggle('active', visible);
    if (visible) {
      this.renderList();
      this.filter.focus();
      this.filter.select();
    } else if (wasVisible) {
      this.options.onPanelClosed?.();
    }
  }
}
