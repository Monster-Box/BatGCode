import type { OutlineSymbol } from '../shared/types';

export interface OutlineModel {
  getLanguageId(): string;
  getLineCount(): number;
  getLineContent(lineNumber: number): string;
}

const ICON_MAP: Record<string, string> = {
  file: 'file',
  module: 'namespace',
  namespace: 'namespace',
  package: 'namespace',
  class: 'class',
  method: 'method',
  property: 'property',
  field: 'field',
  constructor: 'constructor',
  enum: 'enum',
  enumMember: 'enumMember',
  interface: 'interface',
  function: 'function',
  variable: 'variable',
  constant: 'constant',
  string: 'string',
  number: 'number',
  boolean: 'boolean',
  array: 'array',
  object: 'object',
  key: 'key',
  struct: 'struct',
  event: 'event',
  operator: 'operator',
  typeParameter: 'typeParameter',
  type: 'interface',
};

export function outlineIcon(kind: string): string {
  const cls = ICON_MAP[kind] ?? 'misc';
  return `<span class="outline-codicon outline-kind-${cls}"></span>`;
}

interface SymbolPattern {
  re: RegExp;
  kind?: string;
  kindOf?: (parent: OutlineSymbol | null, name: string) => string;
  nameGroup?: number;
  fixedName?: string;
  onlyWhen?: (parent: OutlineSymbol | null) => boolean;
}

const SKIP_NAMES = new Set([
  'if',
  'for',
  'while',
  'switch',
  'catch',
  'else',
  'do',
  'return',
  'new',
  'sizeof',
  'delete',
  'echo',
  'print',
  'case',
  'default',
  'try',
  'finally',
  'synchronized',
  'using',
  'lock',
  'foreach',
  'when',
  'throw',
  'match',
]);

function makeSymbol(
  name: string,
  kind: string,
  startLine: number,
  startColumn: number,
  endColumn: number,
  detail: string,
): OutlineSymbol {
  return {
    name,
    detail,
    kind,
    startLine,
    startColumn,
    endLine: startLine,
    endColumn,
    children: [],
  };
}

function stripLine(raw: string): string {
  return raw
    .replace(/\/\/.*$/, '')
    .replace(/\/\*.*?\*\//g, '')
    .replace(/'(?:\\.|[^'\\])*'/g, "''")
    .replace(/"(?:\\.|[^"\\])*"/g, '""')
    .replace(/`(?:\\.|[^`\\])*`/g, '``');
}

function scanBraces(model: OutlineModel, patterns: SymbolPattern[]): OutlineSymbol[] {
  const roots: OutlineSymbol[] = [];
  const stack: { sym: OutlineSymbol; depth: number }[] = [];
  let depth = 0;
  const lineCount = model.getLineCount();
  for (let lineNo = 1; lineNo <= lineCount; lineNo++) {
    const raw = model.getLineContent(lineNo);
    while (stack.length > 0 && depth <= stack[stack.length - 1].depth) {
      const closed = stack.pop()!;
      closed.sym.endLine = Math.max(closed.sym.startLine, lineNo - 1);
      closed.sym.endColumn = 1;
    }
    const trimmed = raw.trim();
    if (
      trimmed &&
      !trimmed.startsWith('//') &&
      !trimmed.startsWith('*') &&
      !trimmed.startsWith('/*')
    ) {
      const parent = stack.length > 0 ? stack[stack.length - 1].sym : null;
      for (const pat of patterns) {
        if (pat.onlyWhen && !pat.onlyWhen(parent)) {
          continue;
        }
        const m = pat.re.exec(trimmed);
        if (!m) {
          continue;
        }
        const name = pat.fixedName ?? (m[pat.nameGroup ?? 1] ?? '').trim();
        if (!name || SKIP_NAMES.has(name)) {
          continue;
        }
        const kind = pat.kindOf ? pat.kindOf(parent, name) : (pat.kind ?? 'unknown');
        const column = Math.max(1, raw.indexOf(name) + 1);
        const sym = makeSymbol(name, kind, lineNo, column, raw.length + 1, '');
        (parent ? parent.children : roots).push(sym);
        stack.push({ sym, depth });
        break;
      }
    }
    const code = stripLine(raw);
    let delta = 0;
    for (const ch of code) {
      if (ch === '{') {
        delta++;
      } else if (ch === '}') {
        delta--;
      }
    }
    depth = Math.max(0, depth + delta);
  }
  for (const item of stack) {
    item.sym.endLine = lineCount;
  }
  return roots;
}

function scanIndent(model: OutlineModel, patterns: SymbolPattern[]): OutlineSymbol[] {
  const roots: OutlineSymbol[] = [];
  const stack: { sym: OutlineSymbol; indent: number }[] = [];
  const lineCount = model.getLineCount();
  for (let lineNo = 1; lineNo <= lineCount; lineNo++) {
    const raw = model.getLineContent(lineNo);
    const trimmed = raw.trim();
    if (!trimmed || trimmed.startsWith('#')) {
      continue;
    }
    let indent = 0;
    for (const ch of raw) {
      if (ch === ' ') {
        indent++;
      } else if (ch === '\t') {
        indent += 4;
      } else {
        break;
      }
    }
    while (stack.length > 0 && indent <= stack[stack.length - 1].indent) {
      const closed = stack.pop()!;
      closed.sym.endLine = Math.max(closed.sym.startLine, lineNo - 1);
      closed.sym.endColumn = 1;
    }
    const parent = stack.length > 0 ? stack[stack.length - 1].sym : null;
    for (const pat of patterns) {
      if (pat.onlyWhen && !pat.onlyWhen(parent)) {
        continue;
      }
      const m = pat.re.exec(trimmed);
      if (!m) {
        continue;
      }
      const name = pat.fixedName ?? (m[pat.nameGroup ?? 1] ?? '').trim();
      if (!name) {
        continue;
      }
      const kind = pat.kindOf ? pat.kindOf(parent, name) : (pat.kind ?? 'unknown');
      const column = Math.max(1, raw.indexOf(name) + 1);
      const sym = makeSymbol(name, kind, lineNo, column, raw.length + 1, '');
      (parent ? parent.children : roots).push(sym);
      stack.push({ sym, indent });
      break;
    }
  }
  for (const item of stack) {
    item.sym.endLine = lineCount;
  }
  return roots;
}

const TS_PATTERNS: SymbolPattern[] = [
  { re: /^(?:export\s+)?(?:default\s+)?(?:declare\s+)?(?:abstract\s+)?class\s+([A-Za-z_$][\w$]*)/, kind: 'class' },
  { re: /^(?:export\s+)?(?:declare\s+)?interface\s+([A-Za-z_$][\w$]*)/, kind: 'interface' },
  { re: /^(?:export\s+)?(?:declare\s+)?type\s+([A-Za-z_$][\w$]*)\s*[<=(]/, kind: 'interface' },
  { re: /^(?:export\s+)?(?:declare\s+)?(?:const\s+)?enum\s+([A-Za-z_$][\w$]*)/, kind: 'enum' },
  { re: /^(?:export\s+)?(?:declare\s+)?namespace\s+([A-Za-z_$][\w$.]*)/, kind: 'namespace' },
  { re: /^(?:export\s+)?(?:declare\s+)?(?:async\s+)?function\s*\*?\s*([A-Za-z_$][\w$]*)/, kind: 'function' },
  { re: /^(?:export\s+)?(?:declare\s+)?(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*(?::[^=]+)?=\s*(?:async\s*)?(?:\([^)]*\)|[A-Za-z_$][\w$]*)\s*=>/, kind: 'function' },
  { re: /^(?:export\s+)?(?:declare\s+)?const\s+([A-Za-z_$][\w$]*)/, kind: 'constant' },
  { re: /^(?:export\s+)?(?:declare\s+)?(?:let|var)\s+([A-Za-z_$][\w$]*)/, kind: 'variable' },
  {
    re: /^(?:(?:public|private|protected)\s+)*constructor\s*\(/,
    fixedName: 'constructor',
    kind: 'constructor',
    onlyWhen: (p) => p?.kind === 'class',
  },
  {
    re: /^(?:(?:public|private|protected|static|readonly|async|override|abstract|get|set)\s+)*([A-Za-z_$][\w$]*)\s*(?:<[^>]*>)?\s*\([^)]*\)\s*(?::\s*[^{]+)?\{/,
    kind: 'method',
    onlyWhen: (p) => p?.kind === 'class',
  },
  {
    re: /^(?:(?:public|private|protected|readonly|static|declare|abstract)\s+)+([A-Za-z_$][\w$]*)\s*[?!]?\s*(?::[^=;]+)?[=;]/,
    kind: 'property',
    onlyWhen: (p) => p?.kind === 'class',
  },
];

const JSON_PATTERNS: SymbolPattern[] = [{ re: /^"([^"]+)"\s*:/, kind: 'property' }];

const GO_PATTERNS: SymbolPattern[] = [
  { re: /^func\s+\([^)]*\)\s*([A-Za-z_]\w*)\s*[\[(]/, kind: 'method' },
  { re: /^func\s+([A-Za-z_]\w*)\s*[\[(]/, kind: 'function' },
  { re: /^type\s+([A-Za-z_]\w*)\s+struct\b/, kind: 'struct' },
  { re: /^type\s+([A-Za-z_]\w*)\s+interface\b/, kind: 'interface' },
  { re: /^type\s+([A-Za-z_]\w*)\s+/, kind: 'interface' },
  { re: /^var\s+([A-Za-z_]\w*)(?:\s|,)/, kind: 'variable' },
  { re: /^const\s+([A-Za-z_]\w*)(?:\s|,)/, kind: 'constant' },
];

const isTypeContainer = (p: OutlineSymbol | null): boolean =>
  Boolean(p && (p.kind === 'class' || p.kind === 'interface' || p.kind === 'struct' || p.kind === 'enum'));

const RUST_PATTERNS: SymbolPattern[] = [
  { re: /^(?:pub(?:\([^)]*\))?\s+)?(?:default\s+)?(?:async\s+)?(?:unsafe\s+)?(?:const\s+)?(?:extern\s+"[^"]*"\s+)?fn\s+([A-Za-z_]\w*)/, kindOf: (p) => (isTypeContainer(p) ? 'method' : 'function') },
  { re: /^(?:pub(?:\([^)]*\))?\s+)?struct\s+([A-Za-z_]\w*)/, kind: 'struct' },
  { re: /^(?:pub(?:\([^)]*\))?\s+)?enum\s+([A-Za-z_]\w*)/, kind: 'enum' },
  { re: /^(?:pub(?:\([^)]*\))?\s+)?trait\s+([A-Za-z_]\w*)/, kind: 'interface' },
  { re: /^(?:unsafe\s+)?impl(?:<[^>]*>)?\s+(?:[A-Za-z_][\w:<>]*\s+for\s+)?([A-Za-z_][\w:]*)/, kind: 'class' },
  { re: /^(?:pub(?:\([^)]*\))?\s+)?mod\s+([A-Za-z_]\w*)/, kind: 'namespace' },
  { re: /^(?:pub(?:\([^)]*\))?\s+)?(?:const|static)\s+([A-Za-z_]\w*)/, kind: 'constant' },
  { re: /^(?:pub(?:\([^)]*\))?\s+)?type\s+([A-Za-z_]\w*)/, kind: 'interface' },
  { re: /^macro_rules!\s*([A-Za-z_]\w*)/, kind: 'function' },
];

const C_LIKE_PATTERNS: SymbolPattern[] = [
  { re: /^(?:(?:public|private|protected|internal|static|final|abstract|sealed|open|data|export|declare|partial)\s+)*class\s+([A-Za-z_]\w*)/, kind: 'class' },
  { re: /^(?:(?:public|private|protected|internal|static|final|abstract|sealed|open|export|declare|partial)\s+)*interface\s+([A-Za-z_]\w*)/, kind: 'interface' },
  { re: /^(?:(?:public|private|protected|internal|static|final|abstract|sealed|open|export|declare)\s+)*enum\s+([A-Za-z_]\w*)/, kind: 'enum' },
  { re: /^(?:(?:public|private|protected|internal|static|final|abstract|sealed|open|export|declare|partial)\s+)*(?:record|struct)\s+([A-Za-z_]\w*)/, kind: 'struct' },
  { re: /^(?:export\s+)?namespace\s+([A-Za-z_][\w:]*)/, kind: 'namespace' },
  { re: /^#define\s+([A-Za-z_]\w*)/, kind: 'constant' },
  {
    re: /^(?:(?:public|private|protected|internal)\s+)*([A-Za-z_]\w*)\s*\([^;{}]*\)\s*(?:const\s*)?(?:throws\s+[\w, ]+\s*)?(?::\s*[\w<>\[\]?.,:*&]+\s*)?\{/,
    kindOf: (p, name) => (isTypeContainer(p) ? (p!.name === name ? 'constructor' : 'method') : 'function'),
    onlyWhen: (p) => p === null || isTypeContainer(p),
  },
  {
    re: /^(?:(?:public|private|protected|internal|static|final|abstract|override|virtual|async|sealed|open|suspend|synchronized|native|extern|inline|constexpr|unsafe|export|declare|readonly)\s+)*(?:[\w<>\[\]?.,:*&~]+\s+)+([A-Za-z_]\w*)\s*\([^;{}]*\)\s*(?:const\s*)?(?:throws\s+[\w, ]+\s*)?(?::\s*[\w<>\[\]?.,:*&]+\s*)?(?:;|\{)/,
    kindOf: (p, name) => (isTypeContainer(p) ? (p!.name === name ? 'constructor' : 'method') : 'function'),
  },
  {
    re: /^(?:(?:public|private|protected|internal|static|readonly|virtual|override|abstract)\s+)+(?:[\w<>\[\]?.,]+\s+)+([A-Za-z_]\w*)\s*\{\s*(?:(?:get|set|init)\b|;)/,
    kind: 'property',
    onlyWhen: isTypeContainer,
  },
];

const PHP_PATTERNS: SymbolPattern[] = [
  { re: /^(?:(?:abstract|final|readonly)\s+)*class\s+([A-Za-z_]\w*)/, kind: 'class' },
  { re: /^(?:(?:abstract|final)\s+)*(?:interface|trait)\s+([A-Za-z_]\w*)/, kind: 'interface' },
  { re: /^(?:(?:public|private|protected|static|final|abstract)\s+)*function\s+&?\s*([A-Za-z_]\w*)/, kindOf: (p) => (isTypeContainer(p) ? 'method' : 'function') },
  { re: /^(?:(?:public|private|protected|static|readonly)\s+)+(?:\??[\w\\|]+\s+)?\$([A-Za-z_]\w*)/, kind: 'property', onlyWhen: (p) => p?.kind === 'class' },
];

const PYTHON_PATTERNS: SymbolPattern[] = [
  { re: /^class\s+([A-Za-z_]\w*)/, kind: 'class' },
  { re: /^(?:async\s+)?def\s+([A-Za-z_]\w*)/, kindOf: (p) => (isTypeContainer(p) ? 'method' : 'function') },
  { re: /^([A-Za-z_]\w*)\s*(?::[^=]+)?=(?!=)/, kindOf: (_p, name) => (/^[A-Z_][A-Z0-9_]*$/.test(name) ? 'constant' : 'variable'), onlyWhen: (p) => p === null },
];

const RUBY_PATTERNS: SymbolPattern[] = [
  { re: /^class\s+([A-Za-z_][\w:]*)/, kind: 'class' },
  { re: /^module\s+([A-Za-z_][\w:]*)/, kind: 'namespace' },
  { re: /^def\s+(?:self\.)?([A-Za-z_]\w*[?!=]?)/, kindOf: (p) => (p ? 'method' : 'function') },
  { re: /^([A-Z_][A-Z0-9_]*)\s*=/, kind: 'constant' },
];

const YAML_PATTERNS: SymbolPattern[] = [
  { re: /^([A-Za-z0-9_.\-/]+)\s*:(?:\s|$)/, kind: 'property' },
];

const CSS_PATTERNS: SymbolPattern[] = [
  { re: /^@(?:media|supports|layer|keyframes|mixin|function|container)\s*([^{]+)/, kind: 'namespace' },
  { re: /^([^{}@;][^{};]*?)\s*\{/, kind: 'class' },
];

function scanMarkdown(model: OutlineModel): OutlineSymbol[] {
  const roots: OutlineSymbol[] = [];
  const stack: { sym: OutlineSymbol; level: number }[] = [];
  const lineCount = model.getLineCount();
  for (let lineNo = 1; lineNo <= lineCount; lineNo++) {
    const m = /^(#{1,6})\s+(.+?)\s*#*\s*$/.exec(model.getLineContent(lineNo).trim());
    if (!m) {
      continue;
    }
    const level = m[1].length;
    while (stack.length > 0 && stack[stack.length - 1].level >= level) {
      const closed = stack.pop()!;
      closed.sym.endLine = Math.max(closed.sym.startLine, lineNo - 1);
      closed.sym.endColumn = 1;
    }
    const parent = stack.length > 0 ? stack[stack.length - 1].sym : null;
    const sym = makeSymbol(m[2].trim(), 'string', lineNo, 1, m[2].length + level + 2, '');
    (parent ? parent.children : roots).push(sym);
    stack.push({ sym, level });
  }
  for (const item of stack) {
    item.sym.endLine = lineCount;
  }
  return roots;
}

function scanHtml(model: OutlineModel): OutlineSymbol[] {
  const roots: OutlineSymbol[] = [];
  const lineCount = model.getLineCount();
  for (let lineNo = 1; lineNo <= lineCount; lineNo++) {
    const trimmed = model.getLineContent(lineNo).trim();
    const m = /^<h([1-6])[^>]*>(.*?)(?:<\/h\1>)?\s*$/i.exec(trimmed);
    if (!m) {
      continue;
    }
    const text = m[2].replace(/<[^>]*>/g, '').trim();
    if (!text) {
      continue;
    }
    roots.push(makeSymbol(text, 'string', lineNo, 1, trimmed.length + 1, `h${m[1]}`));
  }
  return roots;
}

export function extractSymbols(model: OutlineModel): OutlineSymbol[] {
  switch (model.getLanguageId()) {
    case 'typescript':
    case 'javascript':
      return scanBraces(model, TS_PATTERNS);
    case 'json':
      return scanBraces(model, JSON_PATTERNS);
    case 'go':
      return scanBraces(model, GO_PATTERNS);
    case 'rust':
      return scanBraces(model, RUST_PATTERNS);
    case 'c':
    case 'cpp':
    case 'java':
    case 'csharp':
    case 'dart':
    case 'kotlin':
    case 'swift':
    case 'scala':
    case 'zig':
      return scanBraces(model, C_LIKE_PATTERNS);
    case 'php':
      return scanBraces(model, PHP_PATTERNS);
    case 'python':
      return scanIndent(model, PYTHON_PATTERNS);
    case 'ruby':
      return scanIndent(model, RUBY_PATTERNS);
    case 'yaml':
      return scanIndent(model, YAML_PATTERNS);
    case 'css':
    case 'scss':
    case 'less':
      return scanBraces(model, CSS_PATTERNS);
    case 'markdown':
      return scanMarkdown(model);
    case 'html':
      return scanHtml(model);
    default:
      return [];
  }
}
