import type * as Mon from 'monaco-editor';
import type { ScanResult } from '../shared/types';
import { detectLanguage, monaco } from './editor';

// languages that can produce diagnostics: monaco workers + lsp servers
const VALIDATED_LANGUAGES = new Set([
  'typescript',
  'javascript',
  'json',
  'css',
  'scss',
  'less',
  'html',
  'go',
  'python',
  'rust',
  'c',
  'cpp',
  'yaml',
  'shell',
  'lua',
  'php',
  'ruby',
  'java',
  'csharp',
  'dart',
  'kotlin',
  'swift',
  'zig',
  'toml',
]);

export interface ScannedModel {
  path: string;
  name: string;
  model: Mon.editor.ITextModel;
}

function baseName(p: string): string {
  const idx = Math.max(p.lastIndexOf('/'), p.lastIndexOf('\\'));
  return idx >= 0 ? p.slice(idx + 1) : p;
}

// keeps headless models for workspace files so diagnostics cover the whole folder
export class WorkspaceScanner {
  private readonly files = new Map<
    string,
    { model: Mon.editor.ITextModel; mtimeMs: number; path: string }
  >();
  private syncing: Promise<void> | null = null;
  private syncAgain = false;
  private generation = 0;

  constructor(
    private readonly isOpen: (path: string) => boolean,
    private readonly onSynced: () => void,
  ) {}

  getFiles(): ScannedModel[] {
    return [...this.files.values()].map((f) => ({
      path: f.path,
      name: baseName(f.path),
      model: f.model,
    }));
  }

  // hand a headless model over to an editor tab
  takeModel(filePath: string): Mon.editor.ITextModel | null {
    const entry = this.files.get(filePath);
    if (!entry) {
      return null;
    }
    this.files.delete(filePath);
    return entry.model;
  }

  clear(): void {
    this.generation += 1;
    for (const entry of this.files.values()) {
      entry.model.dispose();
    }
    this.files.clear();
  }

  sync(): Promise<void> {
    if (this.syncing) {
      this.syncAgain = true;
      return this.syncing;
    }
    this.syncing = this.runSync().finally(() => {
      this.syncing = null;
      if (this.syncAgain) {
        this.syncAgain = false;
        void this.sync();
      }
    });
    return this.syncing;
  }

  private async runSync(): Promise<void> {
    const gen = this.generation;
    const known = [...this.files.entries()].map(([p, e]) => ({
      path: p,
      mtimeMs: e.mtimeMs,
    }));
    let res: ScanResult;
    try {
      res = await window.api.scanWorkspace(known);
    } catch {
      return;
    }
    if (gen !== this.generation) {
      return;
    }
    for (const p of res.removed) {
      const entry = this.files.get(p);
      if (!entry) {
        continue;
      }
      if (!this.isOpen(p)) {
        entry.model.dispose();
      }
      this.files.delete(p);
    }
    for (const f of res.files) {
      if (this.isOpen(f.path)) {
        continue;
      }
      const existing = this.files.get(f.path);
      if (existing) {
        existing.mtimeMs = f.mtimeMs;
        const normalize = (s: string): string => s.replace(/\r\n/g, '\n');
        if (normalize(existing.model.getValue()) !== normalize(f.content)) {
          existing.model.setValue(f.content);
        }
        continue;
      }
      const language = detectLanguage(f.path);
      if (!VALIDATED_LANGUAGES.has(language)) {
        continue;
      }
      const uri = monaco.Uri.file(f.path);
      const stale = monaco.editor.getModel(uri);
      if (stale) {
        stale.dispose();
      }
      const model = monaco.editor.createModel(f.content, language, uri);
      this.files.set(f.path, { model, mtimeMs: f.mtimeMs, path: f.path });
    }
    this.onSynced();
  }
}
