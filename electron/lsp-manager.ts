import { execFile, spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { statSync } from 'node:fs';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { translate, type Locale } from '../shared/i18n';
import type {
  DiagnosticSeverityDto,
  LspCompletionItemDto,
  LspDiagnosticDto,
  LspDiagnosticsPayload,
  LspServerStatus,
  OutlineSymbol,
} from '../shared/types';
import { LspClient } from './lsp-client';

interface BinaryCandidate {
  bin: string;
  args: string[];
}

export interface LspServerSpec {
  id: string;
  label: string;
  binaries: BinaryCandidate[];
  extensions: string[];
  languageByExt: Record<string, string>;
  installHint: string;
}

function exts(languageId: string, list: string[]): Record<string, string> {
  const map: Record<string, string> = {};
  for (const ext of list) {
    map[ext] = languageId;
  }
  return map;
}

// ts/js/json/css/html are validated by monaco's built-in workers, no server needed here
export const LSP_SERVERS: LspServerSpec[] = [
  {
    id: 'go',
    label: 'Go',
    binaries: [{ bin: 'gopls', args: [] }],
    extensions: ['.go'],
    languageByExt: exts('go', ['.go']),
    installHint: 'go install golang.org/x/tools/gopls@latest',
  },
  {
    id: 'python',
    label: 'Python',
    binaries: [
      { bin: 'pyright-langserver', args: ['--stdio'] },
      { bin: 'basedpyright-langserver', args: ['--stdio'] },
      { bin: 'pylsp', args: [] },
    ],
    extensions: ['.py', '.pyi', '.pyw'],
    languageByExt: exts('python', ['.py', '.pyi', '.pyw']),
    installHint: 'npm i -g pyright 或 pip install python-lsp-server',
  },
  {
    id: 'rust',
    label: 'Rust',
    binaries: [{ bin: 'rust-analyzer', args: [] }],
    extensions: ['.rs'],
    languageByExt: exts('rust', ['.rs']),
    installHint: 'rustup component add rust-analyzer',
  },
  {
    id: 'cpp',
    label: 'C/C++',
    binaries: [{ bin: 'clangd', args: [] }],
    extensions: ['.c', '.h', '.cc', '.cpp', '.cxx', '.hpp', '.hh', '.hxx', '.ino'],
    languageByExt: {
      ...exts('c', ['.c', '.h']),
      ...exts('cpp', ['.cc', '.cpp', '.cxx', '.hpp', '.hh', '.hxx', '.ino']),
    },
    installHint: '安装 LLVM clangd',
  },
  {
    id: 'yaml',
    label: 'YAML',
    binaries: [{ bin: 'yaml-language-server', args: ['--stdio'] }],
    extensions: ['.yaml', '.yml'],
    languageByExt: exts('yaml', ['.yaml', '.yml']),
    installHint: 'npm i -g yaml-language-server',
  },
  {
    id: 'shell',
    label: 'Shell',
    binaries: [{ bin: 'bash-language-server', args: ['start'] }],
    extensions: ['.sh', '.bash', '.zsh'],
    languageByExt: exts('shellscript', ['.sh', '.bash', '.zsh']),
    installHint: 'npm i -g bash-language-server',
  },
  {
    id: 'lua',
    label: 'Lua',
    binaries: [{ bin: 'lua-language-server', args: [] }],
    extensions: ['.lua'],
    languageByExt: exts('lua', ['.lua']),
    installHint: '安装 lua-language-server',
  },
  {
    id: 'php',
    label: 'PHP',
    binaries: [
      { bin: 'intelephense', args: ['--stdio'] },
      { bin: 'phpactor', args: ['language-server'] },
    ],
    extensions: ['.php'],
    languageByExt: exts('php', ['.php']),
    installHint: 'npm i -g intelephense',
  },
  {
    id: 'ruby',
    label: 'Ruby',
    binaries: [{ bin: 'solargraph', args: ['stdio'] }],
    extensions: ['.rb'],
    languageByExt: exts('ruby', ['.rb']),
    installHint: 'gem install solargraph',
  },
  {
    id: 'java',
    label: 'Java',
    binaries: [{ bin: 'jdtls', args: [] }],
    extensions: ['.java'],
    languageByExt: exts('java', ['.java']),
    installHint: '安装 Eclipse JDT Language Server (jdtls)',
  },
  {
    id: 'csharp',
    label: 'C#',
    binaries: [{ bin: 'omnisharp', args: ['--languageserver'] }],
    extensions: ['.cs'],
    languageByExt: exts('csharp', ['.cs']),
    installHint: '安装 OmniSharp',
  },
  {
    id: 'dart',
    label: 'Dart',
    binaries: [{ bin: 'dart', args: ['language-server'] }],
    extensions: ['.dart'],
    languageByExt: exts('dart', ['.dart']),
    installHint: '安装 Dart SDK',
  },
  {
    id: 'kotlin',
    label: 'Kotlin',
    binaries: [{ bin: 'kotlin-language-server', args: [] }],
    extensions: ['.kt', '.kts'],
    languageByExt: exts('kotlin', ['.kt', '.kts']),
    installHint: '安装 kotlin-language-server',
  },
  {
    id: 'swift',
    label: 'Swift',
    binaries: [{ bin: 'sourcekit-lsp', args: [] }],
    extensions: ['.swift'],
    languageByExt: exts('swift', ['.swift']),
    installHint: '安装 Swift 工具链',
  },
  {
    id: 'zig',
    label: 'Zig',
    binaries: [{ bin: 'zls', args: [] }],
    extensions: ['.zig'],
    languageByExt: exts('zig', ['.zig']),
    installHint: '安装 zls',
  },
  {
    id: 'toml',
    label: 'TOML',
    binaries: [{ bin: 'taplo', args: ['lsp', 'stdio'] }],
    extensions: ['.toml'],
    languageByExt: exts('toml', ['.toml']),
    installHint: 'cargo install taplo-cli',
  },
];

const MAX_TRACKED_FILE_SIZE = 512 * 1024;
const PULL_CONCURRENCY = 6;

interface RawRange {
  start: { line: number; character: number };
  end: { line: number; character: number };
}

interface RawDiagnostic {
  range?: RawRange;
  severity?: number;
  message?: string;
  source?: string;
  code?: string | number | { value?: string | number };
}

interface ServerRuntime {
  spec: LspServerSpec;
  binary: string | null;
  args: string[];
  proc: ChildProcessWithoutNullStreams | null;
  client: LspClient | null;
  ready: boolean;
  pullMode: boolean;
  state: LspServerStatus['state'];
  errKey: string;
  errDetail: string;
  pullTimer: NodeJS.Timeout | null;
  pullNotifyWatcher: boolean;
  pulling: boolean;
  pullQueued: boolean;
  pullUriTimers: Map<string, NodeJS.Timeout>;
  openReal: Set<string>;
  openVersions: Map<string, number>;
  pullDocs: Map<string, { text: string; version: number }>;
  knownFolders: Set<string>;
  pushDocs: Map<string, { text: string; version: number }>;
  deferredOpens: Map<string, { filePath: string; text: string }>;
}

function normalizeExt(filePath: string): string {
  return path.extname(filePath).toLowerCase();
}

function uriOf(filePath: string): string {
  return pathToFileURL(filePath).toString();
}

function pathOfUri(uri: string): string | null {
  try {
    return fileURLToPath(uri);
  } catch {
    return null;
  }
}

function languageOf(spec: LspServerSpec, filePath: string): string {
  return spec.languageByExt[normalizeExt(filePath)] ?? 'plaintext';
}

function toSeverity(severity: number | undefined): DiagnosticSeverityDto {
  switch (severity) {
    case 1:
      return 'error';
    case 2:
      return 'warning';
    case 3:
      return 'info';
    default:
      return 'hint';
  }
}

function codeToString(code: RawDiagnostic['code']): string {
  if (code === undefined || code === null) {
    return '';
  }
  if (typeof code === 'object') {
    return code.value === undefined ? '' : String(code.value);
  }
  return String(code);
}

interface RawCompletionItem {
  label?: string | { label?: string };
  kind?: number;
  detail?: string;
  documentation?: string | { value?: string };
  insertText?: string;
  textEdit?: { newText?: string };
  sortText?: string;
  filterText?: string;
}

function convertCompletionItem(raw: RawCompletionItem): LspCompletionItemDto {
  const label = typeof raw.label === 'string' ? raw.label : (raw.label?.label ?? '');
  const documentation =
    typeof raw.documentation === 'string'
      ? raw.documentation
      : (raw.documentation?.value ?? '');
  return {
    label,
    kind: typeof raw.kind === 'number' ? raw.kind : 1,
    detail: raw.detail ?? '',
    documentation,
    insertText: raw.textEdit?.newText ?? raw.insertText ?? label,
    sortText: raw.sortText ?? '',
    filterText: raw.filterText ?? '',
  };
}

function convertDiagnostic(raw: RawDiagnostic, fallbackSource: string): LspDiagnosticDto {
  const start = raw.range?.start ?? { line: 0, character: 0 };
  const end = raw.range?.end ?? start;
  return {
    severity: toSeverity(raw.severity),
    message: raw.message ?? '',
    source: raw.source || fallbackSource,
    code: codeToString(raw.code),
    startLine: start.line + 1,
    startCol: start.character + 1,
    endLine: end.line + 1,
    endCol: end.character + 1,
  };
}

let shellEnvLoaded = false;
let shellExtraDirs: string[] = [];
let resolvedShellEnv: Record<string, string> = {};

export function getResolvedShellEnv(): Record<string, string> {
  return resolvedShellEnv;
}

// GUI apps on macOS/Linux do not inherit the login shell environment; resolve it like vscode does
export async function loadShellBinDirs(): Promise<void> {
  if (shellEnvLoaded || process.platform === 'win32') {
    return;
  }
  shellEnvLoaded = true;
  const shell = process.env.SHELL || (process.platform === 'darwin' ? '/bin/zsh' : '/bin/bash');
  const mark = `__BAT_${Date.now().toString(36)}__`;
  const quotedExec = process.execPath.replace(/'/g, "'\\''");
  const script = `'${quotedExec}' -p '"${mark}" + JSON.stringify(process.env) + "${mark}"'`;
  const run = (args: string[], env: NodeJS.ProcessEnv): Promise<string> =>
    new Promise((resolve) => {
      execFile(
        shell,
        args,
        { timeout: 3500, maxBuffer: 4 * 1024 * 1024, env },
        (err, stdout) => {
          resolve(err && !stdout ? '' : String(stdout));
        },
      );
    });

  let parsed: Record<string, string> | null = null;
  try {
    const out = await run(['-ilc', script], {
      ...process.env,
      ELECTRON_RUN_AS_NODE: '1',
      ELECTRON_NO_ATTACH_CONSOLE: '1',
    });
    const startMark = out.indexOf(`${mark}{`);
    const endMark = out.lastIndexOf(mark);
    if (startMark >= 0 && endMark > startMark) {
      const json = out.slice(startMark + mark.length, endMark);
      const raw = JSON.parse(json) as Record<string, unknown>;
      const envObj: Record<string, string> = {};
      for (const [k, v] of Object.entries(raw)) {
        if (typeof v === 'string') {
          envObj[k] = v;
        }
      }
      delete envObj.ELECTRON_RUN_AS_NODE;
      delete envObj.ELECTRON_NO_ATTACH_CONSOLE;
      delete envObj.XDG_RUNTIME_DIR;
      parsed = envObj;
    }
  } catch {
    parsed = null;
  }

  const dirs: string[] = [];
  if (parsed) {
    resolvedShellEnv = parsed;
    if (parsed.PATH) {
      dirs.push(...parsed.PATH.split(path.delimiter).filter(Boolean));
    }
    if (parsed.GOBIN) {
      dirs.push(parsed.GOBIN);
    }
    if (parsed.GOPATH) {
      for (const gp of parsed.GOPATH.split(path.delimiter)) {
        if (gp) {
          dirs.push(path.join(gp, 'bin'));
        }
      }
    }
  } else {
    // fallback: just print the few vars we care about
    const out = await run(
      ['-ilc', 'printf "__P__%s\\n__B__%s\\n__G__%s\\n" "$PATH" "$GOBIN" "$GOPATH"'],
      process.env,
    );
    for (const line of out.split(/\r?\n/)) {
      if (line.startsWith('__P__')) {
        dirs.push(...line.slice(5).split(path.delimiter).filter(Boolean));
      } else if (line.startsWith('__B__') && line.length > 5) {
        dirs.push(line.slice(5));
      } else if (line.startsWith('__G__') && line.length > 5) {
        dirs.push(path.join(line.slice(5), 'bin'));
      }
    }
  }
  shellExtraDirs = [...new Set(dirs)];
}

function findExecutable(name: string): string | null {
  const isWin = process.platform === 'win32';
  const names = isWin ? [`${name}.exe`, `${name}.cmd`, `${name}.bat`, name] : [name];
  const dirs: string[] = [];
  const envDirs = (process.env.PATH ?? '').split(path.delimiter).filter(Boolean);
  dirs.push(...envDirs);
  dirs.push(...shellExtraDirs);
  if (process.env.GOBIN) {
    dirs.push(process.env.GOBIN);
  }
  const gopaths = (process.env.GOPATH || path.join(os.homedir(), 'go')).split(path.delimiter);
  for (const gp of gopaths) {
    if (gp) {
      dirs.push(path.join(gp, 'bin'));
    }
  }
  dirs.push(
    path.join(os.homedir(), 'go', 'bin'),
    path.join(os.homedir(), '.cargo', 'bin'),
    path.join(os.homedir(), '.local', 'bin'),
    '/usr/local/bin',
    '/opt/homebrew/bin',
  );
  const seen = new Set<string>();
  for (const dir of dirs) {
    if (seen.has(dir)) {
      continue;
    }
    seen.add(dir);
    for (const fileName of names) {
      const candidate = path.join(dir, fileName);
      try {
        if (statSync(candidate).isFile()) {
          return candidate;
        }
      } catch {
        // not here
      }
    }
  }
  return null;
}

function findBinary(spec: LspServerSpec): { path: string; args: string[] } | null {
  for (const candidate of spec.binaries) {
    const found = findExecutable(candidate.bin);
    if (found) {
      return { path: found, args: candidate.args };
    }
  }
  return null;
}

export class LspManager {
  private generation = 0;
  private root: string | null = null;
  private offline = false;
  private tracked: string[] = [];
  private trackedSignature = '';
  private servers: ServerRuntime[] = [];

  constructor(
    private readonly send: (channel: string, payload: unknown) => void,
    private readonly getLocale: () => Locale = () => 'zh-CN',
  ) {}

  private statusMessage(rt: ServerRuntime): string {
    const locale = this.getLocale();
    if (rt.state === 'missing') {
      return translate(locale, 'lsp.missing', { hint: rt.spec.installHint });
    }
    if (rt.state === 'error') {
      return translate(locale, rt.errKey || 'lsp.exited', { msg: rt.errDetail });
    }
    return '';
  }

  getStatuses(): LspServerStatus[] {
    return this.servers.map((s) => ({
      id: s.spec.id,
      label: s.spec.label,
      state: s.state,
      message: this.statusMessage(s),
    }));
  }

  notifyLocaleChanged(): void {
    this.emitStatuses();
  }

  private emitStatuses(): void {
    this.send('lsp:statuses', this.getStatuses());
  }

  private emitDiagnostics(filePath: string, raw: RawDiagnostic[], fallbackSource: string): void {
    const payload: LspDiagnosticsPayload = {
      path: filePath,
      diagnostics: raw.map((d) => convertDiagnostic(d, fallbackSource)),
    };
    this.send('lsp:diagnostics', payload);
  }

  private clearDiagnostics(filePath: string): void {
    this.send('lsp:diagnostics', { path: filePath, diagnostics: [] } satisfies LspDiagnosticsPayload);
  }

  async setWorkspace(root: string | null): Promise<void> {
    this.generation += 1;
    const gen = this.generation;
    for (const rt of this.servers) {
      this.disposeServer(rt);
    }
    this.servers = [];
    this.root = root;
    if (!root) {
      this.emitStatuses();
      return;
    }
    await loadShellBinDirs();
    for (const spec of LSP_SERVERS) {
      const found = findBinary(spec);
      const rt = this.createRuntime(spec, found);
      this.servers.push(rt);
    }
    this.emitStatuses();
    await Promise.all(
      this.servers
        .filter((rt) => rt.binary && rt.state === 'starting')
        .map((rt) => this.startServer(rt, gen, root)),
    );
  }

  // offline mode: no module/toolchain downloads, use local caches only
  setOfflineMode(enabled: boolean): void {
    if (this.offline === enabled) {
      return;
    }
    this.offline = enabled;
    if (this.root) {
      void this.setWorkspace(this.root);
    }
  }

  private createRuntime(
    spec: LspServerSpec,
    found: { path: string; args: string[] } | null,
  ): ServerRuntime {
    return {
      spec,
      binary: found ? found.path : null,
      args: found ? found.args : [],
      proc: null,
      client: null,
      ready: false,
      pullMode: false,
      state: found ? 'starting' : 'missing',
      errKey: '',
      errDetail: '',
      pullTimer: null,
      pullNotifyWatcher: false,
      pulling: false,
      pullQueued: false,
      pullUriTimers: new Map(),
      openReal: new Set(),
      openVersions: new Map(),
      pullDocs: new Map(),
      knownFolders: new Set(),
      pushDocs: new Map(),
      deferredOpens: new Map(),
    };
  }

  private disposeServer(rt: ServerRuntime): void {
    if (rt.pullTimer) {
      clearTimeout(rt.pullTimer);
      rt.pullTimer = null;
    }
    for (const timer of rt.pullUriTimers.values()) {
      clearTimeout(timer);
    }
    rt.pullUriTimers.clear();
    rt.ready = false;
    rt.client?.dispose();
    rt.client = null;
    rt.proc = null;
    rt.pullDocs.clear();
    rt.pushDocs.clear();
  }

  dispose(): void {
    this.generation += 1;
    for (const rt of this.servers) {
      this.disposeServer(rt);
    }
    this.servers = [];
  }

  private async startServer(rt: ServerRuntime, gen: number, root: string): Promise<void> {
    if (!rt.binary) {
      return;
    }
    let proc: ChildProcessWithoutNullStreams;
    const serverEnv: NodeJS.ProcessEnv = {
      ...process.env,
      ...resolvedShellEnv,
      GOTOOLCHAIN: 'local',
      ...(this.offline ? { GOPROXY: 'off', GOSUMDB: 'off' } : {}),
    };
    // GUI-launched apps have a minimal PATH: gopls must still find the go toolchain
    const extraPathDirs: string[] = [];
    const goBin = findExecutable('go');
    if (goBin) {
      extraPathDirs.push(path.dirname(goBin));
    }
    extraPathDirs.push(...shellExtraDirs);
    const currentPathKey = Object.keys(serverEnv).find((k) => k.toLowerCase() === 'path') ?? 'PATH';
    const mergedPath = [extraPathDirs.join(path.delimiter), serverEnv[currentPathKey] ?? '']
      .filter(Boolean)
      .join(path.delimiter);
    serverEnv[currentPathKey] = mergedPath;
    try {
      proc = spawn(rt.binary, rt.args, {
        cwd: root,
        env: serverEnv,
        stdio: ['pipe', 'pipe', 'pipe'],
        windowsHide: true,
      });
    } catch (err) {
      rt.state = 'error';
      rt.errKey = 'lsp.spawnFailed';
      rt.errDetail = (err as Error).message;
      this.emitStatuses();
      return;
    }
    rt.proc = proc;
    const client = new LspClient(proc, {
      onNotification: (method, params) => {
        if (gen === this.generation) {
          this.onNotification(rt, method, params);
        }
      },
      onRequest: (method, params) => this.onServerRequest(rt, method, params),
      onClose: () => {
        if (gen !== this.generation) {
          return;
        }
        rt.ready = false;
        if (rt.state === 'ready' || rt.state === 'starting') {
          rt.state = 'error';
          rt.errKey = 'lsp.exited';
          rt.errDetail = '';
          this.emitStatuses();
        }
      },
    });
    rt.client = client;

    const rootUri = uriOf(root);
    // gopls only loads modules that are workspace folders; nested go.mod dirs would otherwise
    // fail with "No active builds contain ..."
    let workspaceFolders = [{ uri: rootUri, name: path.basename(root) }];
    if (rt.spec.id === 'go') {
      const goFolders = await findGoWorkspaceFolders(root);
      if (goFolders.length > 0) {
        workspaceFolders = goFolders.map((dir) => ({
          uri: uriOf(dir),
          name: path.basename(dir) || dir,
        }));
        for (const dir of goFolders) {
          rt.knownFolders.add(path.resolve(dir));
        }
      }
    }
    try {
      const initResult = await client.request<{
        capabilities?: { diagnosticProvider?: unknown };
      }>('initialize', {
        processId: process.pid,
        rootUri,
        rootPath: root,
        workspaceFolders,
        capabilities: {
          general: { positionEncodings: ['utf-16'] },
          workspace: {
            workspaceFolders: true,
            configuration: true,
            didChangeWatchedFiles: { dynamicRegistration: false },
          },
          textDocument: {
            synchronization: { didSave: false, willSave: false, dynamicRegistration: false },
            publishDiagnostics: { relatedInformation: true, versionSupport: false },
            diagnostic: { dynamicRegistration: false, relatedDocumentSupport: false },
          },
          window: { workDoneProgress: true },
        },
        initializationOptions: {},
      });
      if (gen !== this.generation) {
        return;
      }
      client.notify('initialized', {});
      rt.ready = true;
      rt.state = 'ready';
      rt.errKey = '';
      rt.errDetail = '';
      rt.pullMode = Boolean(initResult?.capabilities?.diagnosticProvider);
      for (const deferred of rt.deferredOpens.values()) {
        this.didChange(deferred.filePath, deferred.text);
      }
      rt.deferredOpens.clear();
      this.emitStatuses();
      this.syncServerFiles(rt);
    } catch (err) {
      if (gen !== this.generation) {
        return;
      }
      rt.state = 'error';
      rt.errKey = 'lsp.initFailed';
      rt.errDetail = (err as Error).message;
      client.dispose();
      rt.client = null;
      this.emitStatuses();
    }
  }

  private onNotification(rt: ServerRuntime, method: string, params: unknown): void {
    if (method === 'textDocument/publishDiagnostics') {
      const p = params as { uri?: string; diagnostics?: RawDiagnostic[] };
      if (!p.uri) {
        return;
      }
      const filePath = pathOfUri(p.uri);
      if (!filePath || !rt.spec.extensions.includes(normalizeExt(filePath))) {
        return;
      }
      this.emitDiagnostics(filePath, p.diagnostics ?? [], rt.spec.label);
    }
  }

  private onServerRequest(rt: ServerRuntime, method: string, params: unknown): unknown {
    switch (method) {
      case 'workspace/configuration': {
        const p = params as { items?: unknown[] };
        return (p.items ?? []).map(() => null);
      }
      case 'workspace/diagnostic/refresh':
        this.schedulePullAll(rt, 200, false);
        return null;
      case 'workspace/applyEdit':
        return { applied: false };
      default:
        return null;
    }
  }

  private serverRuntimeFor(filePath: string): ServerRuntime[] {
    const ext = normalizeExt(filePath);
    return this.servers.filter(
      (rt) => rt.client && rt.spec.extensions.includes(ext),
    );
  }

  private serverFiles(rt: ServerRuntime): string[] {
    return this.tracked.filter((p) => rt.spec.extensions.includes(normalizeExt(p)));
  }

  setFiles(paths: string[]): void {
    const signature = paths.join('\n');
    if (signature === this.trackedSignature) {
      return;
    }
    this.trackedSignature = signature;
    this.tracked = paths.slice();
    for (const rt of this.servers) {
      if (rt.ready) {
        this.syncServerFiles(rt);
      }
    }
  }

  requestRefresh(): void {
    for (const rt of this.servers) {
      if (rt.ready) {
        this.schedulePullAll(rt, 250, true);
      }
    }
  }

  private syncServerFiles(rt: ServerRuntime): void {
    if (rt.pullMode) {
      this.schedulePullAll(rt, 150, false);
    } else {
      void this.syncPushDocs(rt);
    }
  }

  /* ---------- pull mode (gopls, clangd, rust-analyzer...) ---------- */

  private schedulePullAll(rt: ServerRuntime, delay: number, notifyWatcher: boolean): void {
    if (rt.pullTimer) {
      clearTimeout(rt.pullTimer);
    }
    rt.pullNotifyWatcher = notifyWatcher;
    rt.pullTimer = setTimeout(() => {
      rt.pullTimer = null;
      void this.pullAll(rt, rt.pullNotifyWatcher);
    }, delay);
  }

  private async pullAll(rt: ServerRuntime, notifyWatcher: boolean): Promise<void> {
    const client = rt.client;
    if (!client || !rt.ready || !rt.pullMode) {
      return;
    }
    if (rt.pulling) {
      rt.pullQueued = true;
      rt.pullNotifyWatcher = rt.pullNotifyWatcher || notifyWatcher;
      return;
    }
    rt.pulling = true;
    try {
      const files = this.serverFiles(rt);
      const wantedUris = new Set(files.map((p) => uriOf(p)));
      for (const uri of [...rt.pullDocs.keys()]) {
        if (!wantedUris.has(uri) && !rt.openReal.has(uri)) {
          rt.pullDocs.delete(uri);
          rt.openVersions.delete(uri);
          client.notify('textDocument/didClose', { textDocument: { uri } });
          const fp = pathOfUri(uri);
          if (fp) {
            this.clearDiagnostics(fp);
          }
        }
      }
      if (notifyWatcher && files.length > 0) {
        client.notify('workspace/didChangeWatchedFiles', {
          changes: files.map((p) => ({ uri: uriOf(p), type: 2 })),
        });
      }
      let index = 0;
      const worker = async (): Promise<void> => {
        for (;;) {
          const i = index++;
          if (i >= files.length || rt.client !== client) {
            return;
          }
          const filePath = files[i];
          if (!rt.openReal.has(uriOf(filePath))) {
            // some servers (gopls) only analyze documents that were opened
            try {
              const stat = await fs.stat(filePath);
              if (stat.size <= MAX_TRACKED_FILE_SIZE) {
                const content = await fs.readFile(filePath, 'utf8');
                this.pullModeSetText(rt, filePath, content);
              }
            } catch {
              // unreadable, skip
            }
          }
          await this.pullOne(rt, filePath);
        }
      };
      const count = Math.min(PULL_CONCURRENCY, files.length);
      await Promise.all(Array.from({ length: count }, () => worker()));
    } finally {
      rt.pulling = false;
      if (rt.pullQueued) {
        rt.pullQueued = false;
        const notify = rt.pullNotifyWatcher;
        this.schedulePullAll(rt, 150, notify);
      }
    }
  }

  private async pullOne(rt: ServerRuntime, filePath: string): Promise<void> {
    const client = rt.client;
    if (!client) {
      return;
    }
    try {
      const result = await client.request<{ kind?: string; items?: RawDiagnostic[] }>(
        'textDocument/diagnostic',
        { textDocument: { uri: uriOf(filePath) } },
      );
      if (result && (result.kind === 'full' || Array.isArray(result.items))) {
        const items = result.items ?? [];
        if (items.some((d) => (d.message ?? '').includes('No active builds contain'))) {
          const added = await this.ensureGoFolder(rt, filePath);
          if (added) {
            this.schedulePullAll(rt, 500, false);
          }
        }
        this.emitDiagnostics(filePath, items, rt.spec.label);
      }
    } catch {
      // file may be outside the build graph or server still loading
    }
  }

  private schedulePullUri(rt: ServerRuntime, filePath: string, delay: number): void {
    const uri = uriOf(filePath);
    const prev = rt.pullUriTimers.get(uri);
    if (prev) {
      clearTimeout(prev);
    }
    const timer = setTimeout(() => {
      rt.pullUriTimers.delete(uri);
      void this.pullOne(rt, filePath);
    }, delay);
    rt.pullUriTimers.set(uri, timer);
  }

  // keep a workspace file open in a pull-mode server so it gets analyzed
  private pullModeSetText(rt: ServerRuntime, filePath: string, text: string): void {
    const client = rt.client;
    if (!client) {
      return;
    }
    const uri = uriOf(filePath);
    if (rt.openReal.has(uri)) {
      return;
    }
    const existing = rt.pullDocs.get(uri);
    if (existing) {
      if (existing.text === text) {
        return;
      }
      existing.text = text;
      existing.version += 1;
      rt.openVersions.set(uri, existing.version);
      client.notify('textDocument/didChange', {
        textDocument: { uri, version: existing.version },
        contentChanges: [{ text }],
      });
      return;
    }
    const version = (rt.openVersions.get(uri) ?? 0) + 1;
    rt.openVersions.set(uri, version);
    client.notify('textDocument/didOpen', {
      textDocument: { uri, languageId: languageOf(rt.spec, filePath), version, text },
    });
    rt.pullDocs.set(uri, { text, version });
  }

  // editor opened a file that may already be held as a tracked pull doc
  private adoptPullDoc(rt: ServerRuntime, uri: string, filePath: string, text: string): void {
    const client = rt.client;
    if (!client) {
      return;
    }
    rt.openReal.add(uri);
    const tracked = rt.pullDocs.get(uri);
    if (!tracked) {
      const version = (rt.openVersions.get(uri) ?? 0) + 1;
      rt.openVersions.set(uri, version);
      client.notify('textDocument/didOpen', {
        textDocument: { uri, languageId: languageOf(rt.spec, filePath), version, text },
      });
      return;
    }
    rt.pullDocs.delete(uri);
    if (tracked.text === text) {
      rt.openVersions.set(uri, tracked.version);
      return;
    }
    tracked.text = text;
    tracked.version += 1;
    rt.openVersions.set(uri, tracked.version);
    client.notify('textDocument/didChange', {
      textDocument: { uri, version: tracked.version },
      contentChanges: [{ text }],
    });
  }

  private async revertPullDocToDisk(
    rt: ServerRuntime,
    uri: string,
    filePath: string,
  ): Promise<void> {
    let content: string;
    try {
      const stat = await fs.stat(filePath);
      if (stat.size > MAX_TRACKED_FILE_SIZE) {
        return;
      }
      content = await fs.readFile(filePath, 'utf8');
    } catch {
      return;
    }
    if (!rt.ready || !rt.client || rt.openReal.has(uri)) {
      return;
    }
    this.pullModeSetText(rt, filePath, content);
    this.schedulePullUri(rt, filePath, 200);
  }

  /* ---------- push mode (pylsp, solargraph...) ---------- */

  private async syncPushDocs(rt: ServerRuntime): Promise<void> {
    const client = rt.client;
    if (!client || !rt.ready) {
      return;
    }
    const wanted = new Set(this.serverFiles(rt).map((p) => uriOf(p)));
    for (const uri of [...rt.pushDocs.keys()]) {
      if (!wanted.has(uri) && !rt.openReal.has(uri)) {
        rt.pushDocs.delete(uri);
        client.notify('textDocument/didClose', { textDocument: { uri } });
        const filePath = pathOfUri(uri);
        if (filePath) {
          this.clearDiagnostics(filePath);
        }
      }
    }
    const list = [...wanted];
    let index = 0;
    const worker = async (): Promise<void> => {
      for (;;) {
        const i = index++;
        if (i >= list.length || rt.client !== client) {
          return;
        }
        const uri = list[i];
        if (rt.openReal.has(uri)) {
          continue;
        }
        const filePath = pathOfUri(uri);
        if (!filePath) {
          continue;
        }
        let content: string;
        try {
          const stat = await fs.stat(filePath);
          if (stat.size > MAX_TRACKED_FILE_SIZE) {
            continue;
          }
          content = await fs.readFile(filePath, 'utf8');
        } catch {
          continue;
        }
        this.pushModeSetText(rt, uri, filePath, content, false);
      }
    };
    const count = Math.min(PULL_CONCURRENCY, list.length);
    await Promise.all(Array.from({ length: count }, () => worker()));
  }

  private pushModeSetText(
    rt: ServerRuntime,
    uri: string,
    filePath: string,
    text: string,
    markOpen: boolean,
  ): void {
    const client = rt.client;
    if (!client) {
      return;
    }
    if (markOpen) {
      rt.openReal.add(uri);
    }
    const existing = rt.pushDocs.get(uri);
    if (existing) {
      if (existing.text === text) {
        return;
      }
      existing.text = text;
      existing.version += 1;
      client.notify('textDocument/didChange', {
        textDocument: { uri, version: existing.version },
        contentChanges: [{ text }],
      });
      return;
    }
    const version = (rt.openVersions.get(uri) ?? 0) + 1;
    rt.openVersions.set(uri, version);
    client.notify('textDocument/didOpen', {
      textDocument: { uri, languageId: languageOf(rt.spec, filePath), version, text },
    });
    rt.pushDocs.set(uri, { text, version });
  }

  private async revertPushDocToDisk(rt: ServerRuntime, uri: string, filePath: string): Promise<void> {
    try {
      const content = await fs.readFile(filePath, 'utf8');
      if (rt.ready) {
        this.pushModeSetText(rt, uri, filePath, content, false);
      }
    } catch {
      // file deleted while open, drop the doc
      rt.pushDocs.delete(uri);
      rt.openVersions.delete(uri);
      rt.client?.notify('textDocument/didClose', { textDocument: { uri } });
      this.clearDiagnostics(filePath);
    }
  }

  /* ---------- completion ---------- */

  async complete(
    filePath: string,
    position: { line: number; character: number },
  ): Promise<LspCompletionItemDto[]> {
    const rt = this.serverRuntimeFor(filePath).find((s) => s.ready);
    if (!rt || !rt.client) {
      return [];
    }
    try {
      const result = await Promise.race([
        rt.client.request<unknown>('textDocument/completion', {
          textDocument: { uri: uriOf(filePath) },
          position: {
            line: Math.max(0, Math.floor(position.line)),
            character: Math.max(0, Math.floor(position.character)),
          },
        }),
        new Promise<null>((resolve) => setTimeout(() => resolve(null), 4000)),
      ]);
      if (!result) {
        return [];
      }
      const raw = Array.isArray(result)
        ? (result as RawCompletionItem[])
        : ((result as { items?: RawCompletionItem[] }).items ?? []);
      return raw.slice(0, 500).map(convertCompletionItem);
    } catch {
      return [];
    }
  }

  // gopls: lazily register the nearest go.mod folder as a workspace folder when a file is orphaned
  private async ensureGoFolder(rt: ServerRuntime, filePath: string): Promise<boolean> {
    if (rt.spec.id !== 'go' || !rt.client || !rt.ready) {
      return false;
    }
    let dir = path.dirname(filePath);
    let found = false;
    for (let i = 0; i < 12; i++) {
      try {
        await fs.stat(path.join(dir, 'go.mod'));
        found = true;
        break;
      } catch {
        // keep walking up
      }
      const parent = path.dirname(dir);
      if (parent === dir) {
        break;
      }
      dir = parent;
    }
    if (!found) {
      return false;
    }
    const norm = path.resolve(dir);
    if (rt.knownFolders.has(norm)) {
      return false;
    }
    rt.knownFolders.add(norm);
    rt.client.notify('workspace/didChangeWorkspaceFolders', {
      event: { added: [{ uri: uriOf(norm), name: path.basename(norm) || norm }], removed: [] },
    });
    return true;
  }

  /* ---------- document symbols (outline / breadcrumbs) ---------- */

  async documentSymbols(filePath: string): Promise<OutlineSymbol[] | null> {
    const rt = this.serverRuntimeFor(filePath).find((s) => s.ready);
    if (!rt || !rt.client) {
      return null;
    }
    const client = rt.client;
    try {
      const result = await Promise.race([
        client.request<unknown>('textDocument/documentSymbol', {
          textDocument: { uri: uriOf(filePath) },
        }),
        new Promise<null>((resolve) => setTimeout(() => resolve(null), 3000)),
      ]);
      if (!Array.isArray(result)) {
        return null;
      }
      return convertDocumentSymbols(result);
    } catch {
      return null;
    }
  }

  /* ---------- editor document sync ---------- */

  didOpen(filePath: string, _languageId: string, text: string): void {
    for (const rt of this.serverRuntimeFor(filePath)) {
      const uri = uriOf(filePath);
      if (!rt.ready) {
        rt.deferredOpens.set(uri, { filePath, text });
        continue;
      }
      const client = rt.client;
      if (!client) {
        continue;
      }
      if (rt.pullMode) {
        if (rt.openReal.has(uri)) {
          continue;
        }
        this.adoptPullDoc(rt, uri, filePath, text);
        this.schedulePullUri(rt, filePath, 250);
      } else {
        this.pushModeSetText(rt, uri, filePath, text, true);
      }
    }
  }

  didChange(filePath: string, text: string): void {
    for (const rt of this.serverRuntimeFor(filePath)) {
      const uri = uriOf(filePath);
      if (!rt.ready) {
        const deferred = rt.deferredOpens.get(uri);
        if (deferred) {
          deferred.text = text;
        } else {
          rt.deferredOpens.set(uri, { filePath, text });
        }
        continue;
      }
      const client = rt.client;
      if (!client) {
        continue;
      }
      if (rt.pullMode) {
        if (!rt.openReal.has(uri)) {
          this.adoptPullDoc(rt, uri, filePath, text);
        } else {
          const version = (rt.openVersions.get(uri) ?? 1) + 1;
          rt.openVersions.set(uri, version);
          client.notify('textDocument/didChange', {
            textDocument: { uri, version },
            contentChanges: [{ text }],
          });
        }
        this.schedulePullUri(rt, filePath, 350);
      } else {
        rt.openReal.add(uri);
        this.pushModeSetText(rt, uri, filePath, text, true);
      }
    }
  }

  didClose(filePath: string): void {
    for (const rt of this.serverRuntimeFor(filePath)) {
      const uri = uriOf(filePath);
      rt.deferredOpens.delete(uri);
      if (!rt.ready) {
        rt.openReal.delete(uri);
        continue;
      }
      const client = rt.client;
      if (!client) {
        continue;
      }
      rt.openReal.delete(uri);
      if (rt.pullMode) {
        if (this.tracked.includes(filePath)) {
          void this.revertPullDocToDisk(rt, uri, filePath);
        } else {
          rt.openVersions.delete(uri);
          client.notify('textDocument/didClose', { textDocument: { uri } });
          this.schedulePullUri(rt, filePath, 200);
        }
      } else if (this.tracked.includes(filePath)) {
        void this.revertPushDocToDisk(rt, uri, filePath);
      } else {
        rt.pushDocs.delete(uri);
        rt.openVersions.delete(uri);
        client.notify('textDocument/didClose', { textDocument: { uri } });
        this.clearDiagnostics(filePath);
      }
    }
  }
}

function symbolKindName(kind: number): string {
  switch (kind) {
    case 2:
      return 'module';
    case 3:
      return 'namespace';
    case 4:
      return 'package';
    case 5:
      return 'class';
    case 6:
      return 'method';
    case 7:
      return 'property';
    case 8:
      return 'field';
    case 9:
      return 'constructor';
    case 10:
      return 'enum';
    case 11:
      return 'interface';
    case 12:
      return 'function';
    case 13:
      return 'variable';
    case 14:
      return 'constant';
    case 22:
      return 'enumMember';
    case 23:
      return 'struct';
    case 24:
      return 'event';
    case 25:
      return 'operator';
    case 26:
      return 'typeParameter';
    case 20:
      return 'key';
    default:
      return 'unknown';
  }
}

interface RawLspRange {
  start?: { line?: number; character?: number };
  end?: { line?: number; character?: number };
}

interface RawDocumentSymbol {
  name?: string;
  detail?: string;
  kind?: number;
  range?: RawLspRange;
  selectionRange?: RawLspRange;
  children?: RawDocumentSymbol[];
  location?: { range?: RawLspRange };
  containerName?: string;
}

function convertDocumentSymbols(raw: unknown[]): OutlineSymbol[] {
  const items = raw as RawDocumentSymbol[];
  const isFlat = items.length > 0 && items[0].location !== undefined;
  if (isFlat) {
    return items
      .map((item) => {
        const range = item.location?.range ?? {};
        const start = range.start ?? {};
        const end = range.end ?? {};
        return {
          name: item.name ?? '',
          detail: item.containerName ?? '',
          kind: symbolKindName(item.kind ?? 0),
          startLine: (start.line ?? 0) + 1,
          startColumn: (start.character ?? 0) + 1,
          endLine: (end.line ?? 0) + 1,
          endColumn: (end.character ?? 0) + 1,
          children: [],
        } satisfies OutlineSymbol;
      })
      .filter((s) => s.name)
      .sort((a, b) => a.startLine - b.startLine || a.startColumn - b.startColumn);
  }
  const convert = (item: RawDocumentSymbol): OutlineSymbol => {
    const range = item.range ?? item.selectionRange ?? {};
    const start = range.start ?? {};
    const end = range.end ?? {};
    return {
      name: item.name ?? '',
      detail: item.detail ?? '',
      kind: symbolKindName(item.kind ?? 0),
      startLine: (start.line ?? 0) + 1,
      startColumn: (start.character ?? 0) + 1,
      endLine: (end.line ?? 0) + 1,
      endColumn: (end.character ?? 0) + 1,
      children: Array.isArray(item.children) ? item.children.map(convert) : [],
    };
  };
  return items.map(convert).filter((s) => s.name);
}

async function findGoWorkspaceFolders(root: string): Promise<string[]> {
  const modules: string[] = [];
  let workDir = '';
  const skipDirs = new Set(['node_modules', 'vendor', 'dist', 'build', 'testdata', '.git']);
  const walk = async (dir: string, depth: number): Promise<void> => {
    if (depth > 5 || modules.length >= 24 || workDir) {
      return;
    }
    let entries;
    try {
      entries = await fs.readdir(dir, { withFileTypes: true });
    } catch {
      return;
    }
    const names = new Set(entries.map((e) => e.name));
    if (names.has('go.work')) {
      workDir = dir;
      return;
    }
    if (names.has('go.mod')) {
      modules.push(dir);
    }
    for (const entry of entries) {
      if (!entry.isDirectory() || skipDirs.has(entry.name) || entry.name.startsWith('.')) {
        continue;
      }
      await walk(path.join(dir, entry.name), depth + 1);
    }
  };
  await walk(root, 0);
  if (workDir) {
    return [workDir];
  }
  if (modules.length > 0) {
    return modules;
  }
  // opened a subfolder of a Go module/workspace: look in parent directories
  let parent = path.dirname(path.resolve(root));
  for (let i = 0; i < 12; i++) {
    const base = path.dirname(parent);
    if (parent === base) {
      break;
    }
    try {
      const entries = new Set(await fs.readdir(parent));
      if (entries.has('go.work') || entries.has('go.mod')) {
        return [parent];
      }
    } catch {
      // keep ascending
    }
    parent = base;
  }
  return modules;
}
