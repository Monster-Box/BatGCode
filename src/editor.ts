import * as monaco from 'monaco-editor';
import { setHoverDelegateFactory } from 'monaco-editor/base/browser/ui/hover/hoverDelegateFactory.js';
import { StandaloneServices } from 'monaco-editor/editor/standalone/browser/standaloneServices.js';
import { WorkbenchHoverDelegate } from 'monaco-editor/platform/hover/browser/hover.js';
import { monacoThemeId } from './theme';
import EditorWorker from 'monaco-editor/editor/editor.worker?worker';
import JsonWorker from 'monaco-editor/language/json/json.worker?worker';
import CssWorker from 'monaco-editor/language/css/css.worker?worker';
import HtmlWorker from 'monaco-editor/language/html/html.worker?worker';
import TsWorker from 'monaco-editor/language/typescript/ts.worker?worker';

(self as unknown as { MonacoEnvironment: monaco.Environment }).MonacoEnvironment = {
  getWorker(_workerId: string, label: string): Worker {
    switch (label) {
      case 'json':
        return new JsonWorker();
      case 'css':
      case 'scss':
      case 'less':
        return new CssWorker();
      case 'html':
      case 'handlebars':
      case 'razor':
        return new HtmlWorker();
      case 'typescript':
      case 'javascript':
        return new TsWorker();
      default:
        return new EditorWorker();
    }
  },
};

export function configureLanguages(): void {
  // transparent editor background so the custom background image can show through
  const transparent = {
    'editor.background': '#00000000',
    'editorGutter.background': '#00000000',
    'minimap.background': '#00000000',
    'stickyScroll.background': '#00000000',
    'editorOverviewRuler.background': '#00000000',
  };
  monaco.editor.defineTheme('batgcode-dark', {
    base: 'vs-dark',
    inherit: true,
    rules: [],
    colors: transparent,
  });
  monaco.editor.defineTheme('batgcode-light', {
    base: 'vs',
    inherit: true,
    rules: [],
    colors: transparent,
  });
  // monaco >= 0.56 moved ts service to top level namespace
  monaco.typescript.typescriptDefaults.setCompilerOptions({
    target: monaco.typescript.ScriptTarget.ESNext,
    module: monaco.typescript.ModuleKind.ESNext,
    moduleResolution: monaco.typescript.ModuleResolutionKind.NodeJs,
    allowNonTsExtensions: true,
    allowJs: true,
    jsx: monaco.typescript.JsxEmit.Preserve,
    esModuleInterop: true,
  });
}

export function setSemanticValidation(enabled: boolean): void {
  // no node_modules resolution in standalone monaco, semantic errors can be noisy
  const diagnostics = {
    noSemanticValidation: !enabled,
    noSyntaxValidation: false,
  };
  monaco.typescript.typescriptDefaults.setDiagnosticsOptions(diagnostics);
  monaco.typescript.javascriptDefaults.setDiagnosticsOptions(diagnostics);
}

const EXTRA_LANGUAGES: Record<string, string> = {
  vue: 'html',
  svelte: 'html',
  astro: 'html',
  jsonc: 'json',
  json5: 'json',
  mdx: 'markdown',
  zsh: 'shell',
  env: 'shell',
  conf: 'ini',
};

export function detectLanguage(filePath: string): string {
  const base = filePath.split(/[\\/]/).pop()!.toLowerCase();
  const dot = base.lastIndexOf('.');
  const ext = dot > 0 ? base.slice(dot) : '';
  if (ext && EXTRA_LANGUAGES[ext.slice(1)]) {
    return EXTRA_LANGUAGES[ext.slice(1)];
  }
  for (const lang of monaco.languages.getLanguages()) {
    if (lang.filenames?.some((n) => n.toLowerCase() === base)) {
      return lang.id;
    }
    if (ext && lang.extensions?.some((e) => e.toLowerCase() === ext)) {
      return lang.id;
    }
  }
  return 'plaintext';
}

const LANGUAGE_LABELS: Record<string, string> = {
  plaintext: '纯文本',
  typescript: 'TypeScript',
  javascript: 'JavaScript',
  json: 'JSON',
  html: 'HTML',
  css: 'CSS',
  scss: 'SCSS',
  less: 'Less',
  markdown: 'Markdown',
  python: 'Python',
  rust: 'Rust',
  go: 'Go',
  java: 'Java',
  c: 'C',
  cpp: 'C++',
  csharp: 'C#',
  php: 'PHP',
  ruby: 'Ruby',
  shell: 'Shell Script',
  powershell: 'PowerShell',
  bat: 'Batch',
  yaml: 'YAML',
  xml: 'XML',
  sql: 'SQL',
  ini: 'INI',
  dockerfile: 'Dockerfile',
  lua: 'Lua',
  swift: 'Swift',
  kotlin: 'Kotlin',
  dart: 'Dart',
  graphql: 'GraphQL',
  r: 'R',
  perl: 'Perl',
  scala: 'Scala',
  clojure: 'Clojure',
  coffee: 'CoffeeScript',
};

export function languageLabel(id: string): string {
  if (LANGUAGE_LABELS[id]) {
    return LANGUAGE_LABELS[id];
  }
  return id.charAt(0).toUpperCase() + id.slice(1);
}

export function createEditor(host: HTMLElement): monaco.editor.IStandaloneCodeEditor {
  return monaco.editor.create(host, {
    theme: monacoThemeId(),
    automaticLayout: true,
    fontSize: 13,
    lineHeight: 20,
    fontFamily:
      '"Cascadia Code", "JetBrains Mono", "SF Mono", Menlo, Consolas, "Courier New", monospace',
    minimap: { enabled: true, renderCharacters: false },
    glyphMargin: true,
    scrollBeyondLastLine: false,
    smoothScrolling: true,
    cursorBlinking: 'smooth',
    cursorSmoothCaretAnimation: 'on',
    renderWhitespace: 'selection',
    padding: { top: 8, bottom: 8 },
    stickyScroll: { enabled: true },
    bracketPairColorization: { enabled: true },
    guides: { bracketPairs: true, indentation: true },
    tabSize: 4,
    insertSpaces: true,
    quickSuggestions: { other: true, comments: false, strings: true },
    suggestOnTriggerCharacters: true,
    acceptSuggestionOnEnter: 'on',
    tabCompletion: 'on',
    wordBasedSuggestions: 'currentDocument',
    parameterHints: { enabled: true },
    model: null,
  });
}

export { monaco };

// monaco's standalone diff editors capture their own child InstantiationService in the global
// hover delegate factory; disposing such an editor would poison hovers/suggest widgets elsewhere.
// point the factory back at the shared, never-disposed standalone services.
export function resetHoverDelegateFactory(): void {
  try {
    const instantiationService = StandaloneServices.initialize({});
    setHoverDelegateFactory((placement, enableInstantHover) =>
      instantiationService.createInstance(
        WorkbenchHoverDelegate,
        placement,
        { instantHover: enableInstantHover },
        {},
      ) as never,
    );
  } catch {
    // keep current factory
  }
}
