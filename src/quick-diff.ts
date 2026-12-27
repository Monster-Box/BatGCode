import type * as Mon from 'monaco-editor';
import type { GitBlameLine, GitFileDiff, GitHunk } from '../shared/types';
import { monaco } from './editor';
import { t } from './i18n';

export interface QuickDiffOptions {
  onInfo(message: string): void;
  onError(message: string): void;
  onAfterStage(path: string): void;
}

type HunkKind = 'added' | 'modified' | 'deleted';

const KIND_COLORS: Record<HunkKind, string> = {
  added: '#2ea043b3',
  modified: '#0078d4b3',
  deleted: '#f14c4c',
};

function errorText(err: unknown): string {
  const raw = err instanceof Error ? err.message : String(err);
  const marker = 'Error: ';
  const idx = raw.lastIndexOf(marker);
  return idx >= 0 ? raw.slice(idx + marker.length) : raw;
}

// quick diff gutter on the active editor + inline blame annotations
export class QuickDiffController {
  private readonly editor: Mon.editor.IStandaloneCodeEditor;
  private readonly options: QuickDiffOptions;
  private readonly decorations: Mon.editor.IEditorDecorationsCollection;
  private readonly blameDecorations: Mon.editor.IEditorDecorationsCollection;
  private activePath: string | null = null;
  private hunks: GitHunk[] = [];
  private glyphLines = new Map<number, GitHunk>();
  private seq = 0;
  private blameSeq = 0;
  private timer: number | null = null;
  private blameOn = false;
  private staging = false;

  constructor(editor: Mon.editor.IStandaloneCodeEditor, options: QuickDiffOptions) {
    this.editor = editor;
    this.options = options;
    this.decorations = editor.createDecorationsCollection([]);
    this.blameDecorations = editor.createDecorationsCollection([]);
    editor.onMouseDown((e) => {
      this.handleMouseDown(e);
    });
  }

  setActivePath(path: string | null): void {
    if (this.activePath === path) {
      return;
    }
    this.activePath = path;
    this.blameDecorations.clear();
    void this.refresh();
  }

  getActivePath(): string | null {
    return this.activePath;
  }

  getBlameOn(): boolean {
    return this.blameOn;
  }

  setBlameOn(enabled: boolean): void {
    this.blameOn = enabled;
    if (!enabled) {
      this.blameDecorations.clear();
      return;
    }
    void this.refreshBlame();
  }

  notifyContentChanged(path: string): void {
    if (path === this.activePath) {
      // blame line mapping is only valid for the on-disk content
      this.blameDecorations.clear();
    }
  }

  scheduleRefresh(): void {
    if (this.timer !== null) {
      window.clearTimeout(this.timer);
    }
    this.timer = window.setTimeout(() => {
      this.timer = null;
      void this.refresh();
    }, 250);
  }

  async refresh(): Promise<void> {
    const path = this.activePath;
    const mySeq = ++this.seq;
    if (!path) {
      this.hunks = [];
      this.glyphLines.clear();
      this.decorations.clear();
      return;
    }
    let diff: GitFileDiff | null = null;
    try {
      diff = await window.api.gitDiff({ path });
    } catch {
      diff = null;
    }
    if (mySeq !== this.seq || this.activePath !== path) {
      return;
    }
    this.applyDiff(diff);
    if (this.blameOn) {
      void this.refreshBlame();
    }
  }

  private applyDiff(diff: GitFileDiff | null): void {
    this.hunks = [];
    this.glyphLines.clear();
    const model = this.editor.getModel();
    if (!model || !diff || diff.isBinary) {
      this.decorations.clear();
      return;
    }
    const lineCount = model.getLineCount();
    const decos: Mon.editor.IModelDeltaDecoration[] = [];
    if (diff.untracked) {
      const pseudo: GitHunk = {
        index: 0,
        oldStart: 0,
        oldLines: 0,
        newStart: 1,
        newLines: lineCount,
        header: '',
      };
      this.hunks = [pseudo];
      this.glyphLines.set(1, pseudo);
      for (let line = 1; line <= lineCount; line++) {
        decos.push(this.makeLineDeco(line, 'added', line === 1 ? pseudo : null));
      }
    } else {
      for (const hunk of diff.hunks) {
        const kind: HunkKind =
          hunk.oldLines === 0 ? 'added' : hunk.newLines === 0 ? 'deleted' : 'modified';
        this.hunks.push(hunk);
        if (hunk.newLines === 0) {
          // deletion marker sits below the last surviving line of the hunk
          const line = Math.min(Math.max(1, hunk.newStart + 1), lineCount);
          decos.push(this.makeLineDeco(line, kind, hunk));
          this.glyphLines.set(line, hunk);
          continue;
        }
        const start = Math.max(1, hunk.newStart);
        const end = Math.min(lineCount, hunk.newStart + hunk.newLines - 1);
        this.glyphLines.set(start, hunk);
        for (let line = start; line <= end; line++) {
          decos.push(this.makeLineDeco(line, kind, line === start ? hunk : null));
        }
      }
    }
    this.decorations.set(decos);
  }

  private makeLineDeco(
    line: number,
    kind: HunkKind,
    hunk: GitHunk | null,
  ): Mon.editor.IModelDeltaDecoration {
    const options: Mon.editor.IModelDecorationOptions = {
      linesDecorationsClassName: `quick-diff-line qd-${kind}`,
      overviewRuler: {
        color: KIND_COLORS[kind],
        position: monaco.editor.OverviewRulerLane.Left,
      },
    };
    if (hunk) {
      options.glyphMarginClassName = 'quick-diff-glyph';
      options.glyphMargin = { position: monaco.editor.GlyphMarginLane.Center };
      options.glyphMarginHoverMessage = { value: t('git.stageHunk') };
    }
    return {
      range: new monaco.Range(line, 1, line, 1),
      options,
    };
  }

  private isOnGlyph(e: Mon.editor.IEditorMouseEvent): boolean {
    return e.target.type === monaco.editor.MouseTargetType.GUTTER_GLYPH_MARGIN;
  }

  private handleMouseDown(e: Mon.editor.IEditorMouseEvent): void {
    if (!this.isOnGlyph(e) || this.staging) {
      return;
    }
    const line = e.target.position?.lineNumber;
    if (line === undefined) {
      return;
    }
    const hunk = this.glyphLines.get(line);
    const path = this.activePath;
    if (!hunk || !path) {
      return;
    }
    void this.stageHunk(path, hunk);
  }

  private async stageHunk(path: string, hunk: GitHunk): Promise<void> {
    this.staging = true;
    try {
      await window.api.gitStageHunk(path, hunk.index);
      this.options.onInfo(t('git.hunkStaged'));
      this.options.onAfterStage(path);
    } catch (err) {
      this.options.onError(friendly(err));
    } finally {
      this.staging = false;
    }
    void this.refresh();
  }

  async refreshBlame(): Promise<void> {
    const path = this.activePath;
    const mySeq = ++this.blameSeq;
    if (!path || !this.blameOn) {
      this.blameDecorations.clear();
      return;
    }
    let lines: GitBlameLine[] | null = null;
    try {
      lines = await window.api.gitBlame(path);
    } catch {
      lines = null;
    }
    if (mySeq !== this.blameSeq || this.activePath !== path || !this.blameOn) {
      return;
    }
    this.applyBlame(lines);
  }

  private applyBlame(lines: GitBlameLine[] | null): void {
    const model = this.editor.getModel();
    if (!model || !lines || lines.length === 0) {
      this.blameDecorations.clear();
      return;
    }
    const decos: Mon.editor.IModelDeltaDecoration[] = [];
    const max = Math.min(lines.length, model.getLineCount(), 5000);
    for (let i = 0; i < max; i++) {
      const cur = lines[i];
      // one annotation per contiguous blame block, on its last line
      const next = i + 1 < max ? lines[i + 1] : null;
      if (next && next.hash === cur.hash && next.author === cur.author && next.summary === cur.summary) {
        continue;
      }
      const summary =
        cur.summary.length > 64 ? `${cur.summary.slice(0, 61)}...` : cur.summary;
      decos.push({
        range: new monaco.Range(cur.line, 1, cur.line, 1),
        options: {
          after: {
            content: `  ${cur.author}, ${cur.date} • ${summary}`,
            inlineClassName: 'blame-inline',
          },
          hoverMessage: {
            value: `**${cur.shortHash}** ${cur.summary}\n\n${cur.author}, ${cur.date}`,
          },
        },
      });
    }
    this.blameDecorations.set(decos);
  }
}

function friendly(err: unknown): string {
  const raw = errorText(err);
  if (raw.startsWith('err.')) {
    return t(raw);
  }
  return raw || t('git.hunkFailed');
}
