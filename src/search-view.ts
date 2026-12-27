import type { SearchMatch, SearchRunOptions, SearchRunResult } from '../shared/types';
import { t } from './i18n';
import { fileIcon, ICONS } from './icons';

export interface SearchViewOptions {
  getRelativePath(path: string): string;
  getDirtyPaths(): string[];
  getOpenPaths(): string[];
  onReveal(match: SearchMatch): void;
  onAfterReplace(): void;
  onInfo(message: string): void;
  onError(message: string): void;
}

function baseName(p: string): string {
  const idx = Math.max(p.lastIndexOf('/'), p.lastIndexOf('\\'));
  return idx >= 0 ? p.slice(idx + 1) : p;
}

function errorText(err: unknown): string {
  const raw = err instanceof Error ? err.message : String(err);
  const marker = 'Error: ';
  const idx = raw.lastIndexOf(marker);
  const msg = idx >= 0 ? raw.slice(idx + marker.length) : raw;
  return msg.startsWith('err.') ? t(msg) : msg;
}

export class SearchView {
  private readonly input: HTMLInputElement;
  private readonly replaceInput: HTMLInputElement;
  private readonly includeInput: HTMLInputElement;
  private readonly excludeInput: HTMLInputElement;
  private readonly caseBtn: HTMLButtonElement;
  private readonly wordBtn: HTMLButtonElement;
  private readonly regexBtn: HTMLButtonElement;
  private readonly preserveBtn: HTMLButtonElement;
  private readonly openOnlyBtn: HTMLButtonElement;
  private readonly replaceAllBtn: HTMLButtonElement;
  private readonly summary: HTMLElement;
  private readonly results: HTMLElement;

  private caseSensitive = false;
  private wordMode = false;
  private regexMode = false;
  private preserveCase = false;
  private onlyOpenEditors = false;
  private timer: number | null = null;
  private seq = 0;
  private lastResult: SearchRunResult | null = null;
  private readonly collapsed = new Set<string>();

  constructor(private readonly options: SearchViewOptions) {
    this.input = document.getElementById('search-input') as HTMLInputElement;
    this.replaceInput = document.getElementById('search-replace-input') as HTMLInputElement;
    this.includeInput = document.getElementById('search-include') as HTMLInputElement;
    this.excludeInput = document.getElementById('search-exclude') as HTMLInputElement;
    this.caseBtn = document.getElementById('search-case') as HTMLButtonElement;
    this.wordBtn = document.getElementById('search-word') as HTMLButtonElement;
    this.regexBtn = document.getElementById('search-regex') as HTMLButtonElement;
    this.preserveBtn = document.getElementById('search-preserve') as HTMLButtonElement;
    this.openOnlyBtn = document.getElementById('search-open-only') as HTMLButtonElement;
    this.replaceAllBtn = document.getElementById('search-replace-all') as HTMLButtonElement;
    this.summary = document.getElementById('search-summary') as HTMLElement;
    this.results = document.getElementById('search-results') as HTMLElement;
    this.wire();
  }

  private wire(): void {
    this.input.addEventListener('input', () => this.scheduleRun(300));
    this.input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        void this.run();
      }
    });
    this.includeInput.addEventListener('input', () => this.scheduleRun(400));
    this.excludeInput.addEventListener('input', () => this.scheduleRun(400));

    this.caseBtn.addEventListener('click', () => {
      this.caseSensitive = !this.caseSensitive;
      this.caseBtn.classList.toggle('active', this.caseSensitive);
      void this.run();
    });
    this.wordBtn.addEventListener('click', () => {
      this.wordMode = !this.wordMode;
      this.wordBtn.classList.toggle('active', this.wordMode);
      void this.run();
    });
    this.regexBtn.addEventListener('click', () => {
      this.regexMode = !this.regexMode;
      this.regexBtn.classList.toggle('active', this.regexMode);
      void this.run();
    });
    this.preserveBtn.addEventListener('click', () => {
      this.preserveCase = !this.preserveCase;
      this.preserveBtn.classList.toggle('active', this.preserveCase);
    });
    this.openOnlyBtn.addEventListener('click', () => {
      this.onlyOpenEditors = !this.onlyOpenEditors;
      this.openOnlyBtn.classList.toggle('active', this.onlyOpenEditors);
      void this.run();
    });
    this.replaceAllBtn.addEventListener('click', () => {
      void this.replaceAll();
    });
    this.replaceInput.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        void this.replaceAll();
      }
    });
  }

  private scheduleRun(delay: number): void {
    if (this.timer !== null) {
      window.clearTimeout(this.timer);
    }
    this.timer = window.setTimeout(() => {
      this.timer = null;
      void this.run();
    }, delay);
  }

  focusInput(): void {
    this.input.focus();
    this.input.select();
  }

  refreshLocale(): void {
    if (this.lastResult) {
      this.render();
    }
  }

  private buildOptions(): SearchRunOptions {
    return {
      query: this.input.value,
      caseSensitive: this.caseSensitive,
      regex: this.regexMode,
      wholeWord: this.wordMode,
      preserveCase: this.preserveCase,
      include: this.includeInput.value,
      exclude: this.excludeInput.value,
      onlyOpenEditors: this.onlyOpenEditors,
      openPaths: this.onlyOpenEditors ? this.options.getOpenPaths() : [],
    };
  }

  async run(): Promise<void> {
    const query = this.input.value;
    const mySeq = ++this.seq;
    if (!query) {
      this.lastResult = null;
      this.summary.textContent = '';
      this.results.textContent = '';
      return;
    }
    this.summary.textContent = t('search.searching');
    try {
      const result = await window.api.searchRun(this.buildOptions());
      if (mySeq !== this.seq) {
        return;
      }
      this.lastResult = result;
      this.render();
    } catch (err) {
      if (mySeq !== this.seq) {
        return;
      }
      this.lastResult = null;
      this.summary.textContent = '';
      this.results.textContent = '';
      const empty = document.createElement('div');
      empty.className = 'search-empty';
      empty.textContent = errorText(err);
      this.results.appendChild(empty);
    }
  }

  private render(): void {
    const result = this.lastResult;
    this.results.textContent = '';
    if (!result) {
      return;
    }
    this.summary.textContent = result.truncated
      ? t('search.summaryTruncated', {
          matches: result.matches.length,
          files: result.fileCount,
        })
      : t('search.summary', { matches: result.matches.length, files: result.fileCount });
    if (result.matches.length === 0) {
      const empty = document.createElement('div');
      empty.className = 'search-empty';
      empty.textContent = t('search.noResults');
      this.results.appendChild(empty);
      return;
    }
    const groups = new Map<string, SearchMatch[]>();
    for (const match of result.matches) {
      const group = groups.get(match.path);
      if (group) {
        group.push(match);
      } else {
        groups.set(match.path, [match]);
      }
    }
    const fragment = document.createDocumentFragment();
    for (const [path, items] of groups) {
      fragment.appendChild(this.createGroup(path, items));
    }
    this.results.appendChild(fragment);
  }

  private createGroup(path: string, items: SearchMatch[]): HTMLElement {
    const group = document.createElement('div');
    group.className = 'search-group';
    const isCollapsed = this.collapsed.has(path);
    const name = baseName(path);
    const rel = this.options.getRelativePath(path);
    const dir = rel.slice(0, Math.max(0, rel.length - name.length)).replace(/\/$/, '');

    const header = document.createElement('div');
    header.className = 'search-file';
    header.title = path;

    const twisty = document.createElement('span');
    twisty.className = 'twisty';
    twisty.innerHTML = isCollapsed ? ICONS.chevronRight : ICONS.chevronDown;

    const icon = document.createElement('span');
    icon.className = 'tree-icon';
    icon.innerHTML = fileIcon(name);

    const nameEl = document.createElement('span');
    nameEl.className = 'problem-file-name';
    nameEl.textContent = name;

    const dirEl = document.createElement('span');
    dirEl.className = 'search-file-dir';
    dirEl.textContent = dir;

    const count = document.createElement('span');
    count.className = 'search-file-count';
    count.textContent = String(items.length);

    header.append(twisty, icon, nameEl, dirEl, count);
    header.addEventListener('click', () => {
      if (this.collapsed.has(path)) {
        this.collapsed.delete(path);
      } else {
        this.collapsed.add(path);
      }
      this.render();
    });
    group.appendChild(header);

    if (!isCollapsed) {
      for (const match of items) {
        group.appendChild(this.createItem(match));
      }
    }
    return group;
  }

  private createItem(match: SearchMatch): HTMLElement {
    const row = document.createElement('div');
    row.className = 'search-item';
    row.title = match.lineText;

    const lineNo = document.createElement('span');
    lineNo.className = 'search-line-no';
    lineNo.textContent = String(match.line);

    const text = document.createElement('span');
    text.className = 'search-line-text';
    const start = Math.max(0, Math.min(match.lineText.length, match.column - 1));
    const end = Math.max(
      start,
      Math.min(match.lineText.length, start + match.matchText.length),
    );
    text.appendChild(document.createTextNode(match.lineText.slice(0, start)));
    const hl = document.createElement('span');
    hl.className = 'search-hl';
    hl.textContent = match.lineText.slice(start, end) || match.matchText;
    text.appendChild(hl);
    text.appendChild(document.createTextNode(match.lineText.slice(end)));

    const replaceBtn = document.createElement('button');
    replaceBtn.type = 'button';
    replaceBtn.className = 'search-replace-one';
    replaceBtn.title = t('search.replaceOne');
    replaceBtn.innerHTML = ICONS.replace;
    replaceBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      void this.replaceOne(match);
    });

    row.append(lineNo, text, replaceBtn);
    row.addEventListener('click', () => this.options.onReveal(match));
    return row;
  }

  private async replaceOne(match: SearchMatch): Promise<void> {
    try {
      const ok = await window.api.searchReplaceOne({
        path: match.path,
        line: match.line,
        column: match.column,
        matchText: match.matchText,
        replacement: this.replaceInput.value,
        preserveCase: this.preserveCase,
      });
      if (!ok) {
        this.options.onError(t('search.replaceFailed'));
        await this.run();
        return;
      }
      this.options.onAfterReplace();
      await this.run();
    } catch (err) {
      this.options.onError(errorText(err));
    }
  }

  private async replaceAll(): Promise<void> {
    if (!this.input.value) {
      return;
    }
    const dirty = this.options.getDirtyPaths();
    try {
      const result = await window.api.searchReplaceAll(
        this.buildOptions(),
        this.replaceInput.value,
        dirty,
      );
      let message = t('toast.replaced', {
        count: result.replacedCount,
        files: result.changedFiles,
      });
      if (dirty.length > 0) {
        message = `${message} (${t('toast.replaceSkipped', { count: dirty.length })})`;
      }
      this.options.onInfo(message);
      this.options.onAfterReplace();
      await this.run();
    } catch (err) {
      this.options.onError(errorText(err));
    }
  }
}
