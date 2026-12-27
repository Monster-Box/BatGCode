import type * as Mon from 'monaco-editor';
import { monaco } from './editor';

const LSP_LANGUAGES = [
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
];

const TRIGGER_CHARS = ['.', '/', ':', '"', "'", '[', '('];

function mapKind(kind: number): Mon.languages.CompletionItemKind {
  const K = monaco.languages.CompletionItemKind;
  switch (kind) {
    case 2:
      return K.Method;
    case 3:
      return K.Function;
    case 4:
      return K.Constructor;
    case 5:
      return K.Field;
    case 6:
      return K.Variable;
    case 7:
      return K.Class;
    case 8:
      return K.Interface;
    case 9:
      return K.Module;
    case 10:
      return K.Property;
    case 11:
      return K.Unit;
    case 12:
      return K.Value;
    case 13:
      return K.Enum;
    case 14:
      return K.Keyword;
    case 15:
      return K.Snippet;
    case 16:
      return K.Color;
    case 17:
      return K.File;
    case 18:
      return K.Reference;
    case 19:
      return K.Folder;
    case 20:
      return K.EnumMember;
    case 21:
      return K.Constant;
    case 22:
      return K.Struct;
    case 23:
      return K.Event;
    case 24:
      return K.Operator;
    case 25:
      return K.TypeParameter;
    default:
      return K.Text;
  }
}

// bridges external lsp servers (gopls etc) into monaco's suggest widget
export function registerLspCompletions(
  getPath: (model: Mon.editor.ITextModel) => string | null,
): Mon.IDisposable[] {
  return LSP_LANGUAGES.map((language) =>
    monaco.languages.registerCompletionItemProvider(language, {
      triggerCharacters: TRIGGER_CHARS,
      provideCompletionItems: async (model, position, _context, token) => {
        const filePath = getPath(model);
        if (!filePath) {
          return { suggestions: [] };
        }
        let items;
        try {
          items = await window.api.lspComplete(filePath, {
            line: position.lineNumber - 1,
            character: position.column - 1,
          });
        } catch {
          return { suggestions: [] };
        }
        if (token.isCancellationRequested) {
          return { suggestions: [] };
        }
        const word = model.getWordUntilPosition(position);
        const range = new monaco.Range(
          position.lineNumber,
          word.startColumn,
          position.lineNumber,
          word.endColumn,
        );
        const suggestions: Mon.languages.CompletionItem[] = items.map((item) => ({
          label: item.label,
          kind: mapKind(item.kind),
          detail: item.detail || undefined,
          documentation: item.documentation || undefined,
          insertText: item.insertText || item.label,
          sortText: item.sortText || undefined,
          filterText: item.filterText || undefined,
          range,
        }));
        return { suggestions };
      },
    }),
  );
}
