import type * as Mon from 'monaco-editor';
import { detectLanguage, monaco, resetHoverDelegateFactory } from './editor';
import { t } from './i18n';
import { fileIcon, ICONS } from './icons';
import { monacoThemeId } from './theme';

export interface MultiDiffContent {
  original: string | null;
  modified: string | null;
  binary: boolean;
}

export interface MultiDiffSection {
  name: string;
  relPath: string;
  languagePath: string;
  statusChar: string;
  statusClass: string;
  /** real file path whose monaco model becomes the editable right side */
  editablePath?: string;
  load(): Promise<MultiDiffContent>;
}

export interface MultiDiffOptions {
  getEditableModel(filePath: string): Promise<Mon.editor.ITextModel | null>;
  onEditableFocus(filePath: string): void;
}

interface SectionState {
  section: MultiDiffSection;
  body: HTMLElement;
  host: HTMLElement;
  collapsed: boolean;
  state: 'idle' | 'loading' | 'done';
}

// vscode-style multi-file diff view for a whole git group (staged / changes / untracked)
export class MultiDiffView {
  private readonly view: HTMLElement;
  private readonly titleEl: HTMLElement;
  private readonly listEl: HTMLElement;
  private readonly closeBtn: HTMLButtonElement;
  private readonly onClose: () => void;
  private readonly options: MultiDiffOptions;
  private editors: Mon.editor.IStandaloneDiffEditor[] = [];
  private models: Mon.editor.ITextModel[] = [];
  private observer: IntersectionObserver | null = null;
  private states: SectionState[] = [];
  private generation = 0;
  private opened = false;

  constructor(onClose: () => void, options: MultiDiffOptions) {
    this.onClose = onClose;
    this.options = options;
    this.view = document.getElementById('multi-diff-view') as HTMLElement;
    this.titleEl = document.getElementById('multi-diff-title') as HTMLElement;
    this.listEl = document.getElementById('multi-diff-list') as HTMLElement;
    this.closeBtn = document.getElementById('multi-diff-close') as HTMLButtonElement;
    this.closeBtn.innerHTML = ICONS.close;
    this.closeBtn.addEventListener('click', () => this.close());
  }

  isOpen(): boolean {
    return !this.view.hidden;
  }

  // hide without disposing the tab content (switching to a file tab)
  setVisible(visible: boolean): void {
    this.view.hidden = !visible;
    if (visible) {
      window.requestAnimationFrame(() => {
        for (const ed of this.editors) {
          ed.layout();
        }
      });
    }
  }

  open(title: string, sections: MultiDiffSection[]): void {
    this.reset();
    this.opened = true;
    this.titleEl.textContent = title;
    this.view.hidden = false;
    this.listEl.scrollTop = 0;
    const gen = this.generation;
    const observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (!entry.isIntersecting) {
            continue;
          }
          const idx = Number((entry.target as HTMLElement).dataset.section);
          const st = this.states[idx];
          if (st && st.state === 'idle' && !st.collapsed) {
            observer.unobserve(entry.target);
            this.loadSection(st, gen);
          }
        }
      },
      { root: null, rootMargin: '240px 0px' },
    );
    this.observer = observer;
    const fragment = document.createDocumentFragment();
    for (let i = 0; i < sections.length; i++) {
      const section = sections[i];
      const wrap = document.createElement('div');
      wrap.className = 'multi-diff-section';

      const header = document.createElement('div');
      header.className = 'multi-diff-header';
      header.title = section.relPath;
      const twisty = document.createElement('span');
      twisty.className = 'twisty';
      twisty.innerHTML = ICONS.chevronDown;
      const icon = document.createElement('span');
      icon.className = 'tree-icon';
      icon.innerHTML = fileIcon(section.name);
      const nameEl = document.createElement('span');
      nameEl.className = 'multi-diff-name';
      nameEl.textContent = section.name;
      const dir = section.relPath
        .slice(0, Math.max(0, section.relPath.length - section.name.length))
        .replace(/\/$/, '');
      const dirEl = document.createElement('span');
      dirEl.className = 'multi-diff-dir';
      dirEl.textContent = dir;
      const statusEl = document.createElement('span');
      statusEl.className = `git-entry-status ${section.statusClass}`;
      statusEl.textContent = section.statusChar;
      header.append(twisty, icon, nameEl, dirEl, statusEl);

      const body = document.createElement('div');
      body.className = 'multi-diff-body';
      const host = document.createElement('div');
      host.className = 'multi-diff-host';
      host.dataset.section = String(i);
      body.appendChild(host);
      wrap.append(header, body);

      const st: SectionState = { section, body, host, collapsed: false, state: 'idle' };
      this.states.push(st);
      header.addEventListener('click', () => {
        st.collapsed = !st.collapsed;
        body.hidden = st.collapsed;
        twisty.innerHTML = st.collapsed ? ICONS.chevronRight : ICONS.chevronDown;
        if (!st.collapsed && st.state === 'idle') {
          observer.observe(host);
        }
      });
      fragment.appendChild(wrap);
      observer.observe(host);
    }
    this.listEl.appendChild(fragment);
  }

  close(): void {
    if (!this.opened) {
      this.view.hidden = true;
      return;
    }
    this.reset();
    this.view.hidden = true;
    this.onClose();
  }

  private reset(): void {
    this.opened = false;
    this.generation += 1;
    this.observer?.disconnect();
    this.observer = null;
    for (const ed of this.editors) {
      ed.dispose();
    }
    this.editors = [];
    resetHoverDelegateFactory();
    for (const model of this.models) {
      model.dispose();
    }
    this.models = [];
    this.states = [];
    this.listEl.textContent = '';
  }

  private loadSection(st: SectionState, gen: number): void {
    st.state = 'loading';
    const placeholder = document.createElement('div');
    placeholder.className = 'multi-diff-placeholder';
    placeholder.textContent = t('multiDiff.loading');
    st.body.appendChild(placeholder);
    void st.section
      .load()
      .then(async (content) => {
        if (gen !== this.generation) {
          return;
        }
        placeholder.remove();
        if (content.binary) {
          st.state = 'done';
          const note = document.createElement('div');
          note.className = 'multi-diff-placeholder';
          note.textContent = t('multiDiff.binary');
          st.body.appendChild(note);
          return;
        }
        const language = detectLanguage(st.section.languagePath);
        const stamp = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
        const key = encodeURIComponent(st.section.relPath);
        const original = monaco.editor.createModel(
          content.original ?? '',
          language,
          monaco.Uri.parse(`git-multi://original/${stamp}/${key}`),
        );
        let fileModel: Mon.editor.ITextModel | null = null;
        if (st.section.editablePath) {
          try {
            fileModel = await this.options.getEditableModel(st.section.editablePath);
          } catch {
            fileModel = null;
          }
          if (gen !== this.generation) {
            original.dispose();
            return;
          }
        }
        const editable = fileModel !== null;
        const modified =
          fileModel ??
          monaco.editor.createModel(
            content.modified ?? '',
            language,
            monaco.Uri.parse(`git-multi://modified/${stamp}/${key}`),
          );
        // vscode multi-diff: each item expands to its full diff height (+/- 4 context lines),
        // hides its own scrollbars and lets the outer list handle all scrolling
        const diffEd = monaco.editor.createDiffEditor(st.host, {
          automaticLayout: true,
          readOnly: !editable,
          originalEditable: false,
          renderSideBySide: true,
          theme: monacoThemeId(),
          fontSize: 13,
          minimap: { enabled: false },
          scrollBeyondLastLine: false,
          renderOverviewRuler: false,
          overviewRulerLanes: 0,
          overviewRulerBorder: false,
          fixedOverflowWidgets: true,
          hideUnchangedRegions: {
            enabled: true,
            contextLineCount: 4,
            minimumLineCount: 5,
            revealLineCount: 20,
          },
          scrollbar: {
            vertical: 'hidden',
            horizontal: 'hidden',
            handleMouseWheel: false,
            alwaysConsumeMouseWheel: false,
            useShadows: false,
          },
        });
        resetHoverDelegateFactory();
        diffEd.setModel({ original, modified });
        st.host.style.height = '96px';
        this.editors.push(diffEd);
        this.models.push(original);
        if (!fileModel) {
          this.models.push(modified);
        }
        const origEd = diffEd.getOriginalEditor();
        const modEd = diffEd.getModifiedEditor();
        if (fileModel && st.section.editablePath) {
          const editablePath = st.section.editablePath;
          modEd.onDidFocusEditorWidget(() => {
            this.options.onEditableFocus(editablePath);
          });
        }
        const resize = (): void => {
          if (gen !== this.generation) {
            return;
          }
          const contentHeight = Math.max(origEd.getContentHeight(), modEd.getContentHeight());
          const height = Math.max(72, contentHeight + 8);
          const next = `${height}px`;
          if (st.host.style.height !== next) {
            st.host.style.height = next;
            diffEd.layout();
          }
        };
        diffEd.onDidUpdateDiff(resize);
        origEd.onDidContentSizeChange(resize);
        modEd.onDidContentSizeChange(resize);
        window.setTimeout(resize, 250);
        st.state = 'done';
      })
      .catch(() => {
        if (gen !== this.generation) {
          return;
        }
        st.state = 'done';
        placeholder.textContent = t('multiDiff.loadFailed');
      });
  }
}
