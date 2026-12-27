import { FitAddon } from '@xterm/addon-fit';
import { Terminal } from '@xterm/xterm';
import '@xterm/xterm/css/xterm.css';
import type { BottomPanel, BottomTab } from './bottom-panel';
import { t } from './i18n';
import { ICONS } from './icons';
import { getResolvedTheme, type ResolvedTheme } from './theme';

export interface TerminalPanelOptions {
  getCwd(): string | null;
}

interface TerminalSession {
  id: number;
  title: string;
  shell: string;
  alive: boolean;
  term: Terminal;
  fit: FitAddon;
  container: HTMLDivElement;
  tab: HTMLDivElement;
}

const TERMINAL_THEME = {
  // transparent so the terminal panel background image can show through
  background: 'rgba(0,0,0,0)',
  foreground: '#cccccc',
  cursor: '#ffffff',
  cursorAccent: '#1e1e1e',
  selectionBackground: '#264f78',
  black: '#000000',
  red: '#cd3131',
  green: '#0dbc79',
  yellow: '#e5e510',
  blue: '#2472c8',
  magenta: '#bc3fbc',
  cyan: '#11a8cd',
  white: '#e5e5e5',
  brightBlack: '#666666',
  brightRed: '#f14c4c',
  brightGreen: '#23d18b',
  brightYellow: '#f5f543',
  brightBlue: '#3b8eea',
  brightMagenta: '#d670d6',
  brightCyan: '#29b8db',
  brightWhite: '#ffffff',
};

const TERMINAL_LIGHT_THEME = {
  background: 'rgba(0,0,0,0)',
  foreground: '#333333',
  cursor: '#000000',
  cursorAccent: '#ffffff',
  selectionBackground: '#add6ff',
  black: '#000000',
  red: '#cd3131',
  green: '#00bc00',
  yellow: '#949800',
  blue: '#0451a5',
  magenta: '#bc05bc',
  cyan: '#0598bc',
  white: '#555555',
  brightBlack: '#666666',
  brightRed: '#cd3131',
  brightGreen: '#14ce14',
  brightYellow: '#b5ba00',
  brightBlue: '#0451a5',
  brightMagenta: '#bc05bc',
  brightCyan: '#0598bc',
  brightWhite: '#a5a5a5',
};

// vscode-like integrated terminal panel (xterm.js + real pty via node-pty)
export class TerminalPanel {
  private readonly options: TerminalPanelOptions;
  private readonly bottomPanel: BottomPanel;
  private readonly tabsEl: HTMLElement;
  private readonly host: HTMLElement;
  private readonly newBtn: HTMLButtonElement;
  private readonly killBtn: HTMLButtonElement;
  private readonly closeBtn: HTMLButtonElement;
  private readonly sessions = new Map<number, TerminalSession>();
  private readonly pendingData = new Map<number, string[]>();
  private currentId: number | null = null;
  private creating = false;
  private fitRaf: number | null = null;

  constructor(options: TerminalPanelOptions, bottomPanel: BottomPanel) {
    this.options = options;
    this.bottomPanel = bottomPanel;
    this.tabsEl = document.getElementById('terminal-tabs') as HTMLElement;
    this.host = document.getElementById('terminal-host') as HTMLElement;
    this.newBtn = document.getElementById('terminal-new') as HTMLButtonElement;
    this.killBtn = document.getElementById('terminal-kill') as HTMLButtonElement;
    this.closeBtn = document.getElementById('terminal-close') as HTMLButtonElement;
    this.newBtn.innerHTML = ICONS.plus;
    this.killBtn.innerHTML = ICONS.trash;
    this.closeBtn.innerHTML = ICONS.close;
    this.wire();
    window.api.onTerminalData((id, data) => this.onData(id, data));
    window.api.onTerminalExit((id, code) => this.onExit(id, code));
    const observer = new ResizeObserver(() => this.scheduleFit());
    observer.observe(this.host);
  }

  private wire(): void {
    this.newBtn.addEventListener('click', () => {
      void this.createSession();
    });
    this.killBtn.addEventListener('click', () => {
      this.killCurrent();
    });
    this.closeBtn.addEventListener('click', () => {
      this.hide();
    });
  }

  applyTheme(theme: ResolvedTheme): void {
    const next = theme === 'light' ? TERMINAL_LIGHT_THEME : TERMINAL_THEME;
    for (const session of this.sessions.values()) {
      session.term.options.theme = next;
    }
  }

  // called by the shared bottom panel when its tab / visibility changes
  onPanelStage(tab: BottomTab, visible: boolean): void {
    if (tab !== 'terminal') {
      return;
    }
    if (!visible) {
      return;
    }
    if (this.sessions.size === 0) {
      void this.createSession();
    } else {
      const id = this.currentId ?? [...this.sessions.keys()].pop() ?? null;
      if (id !== null) {
        this.activate(id);
      }
    }
  }

  isOpen(): boolean {
    return this.bottomPanel.isOpen() && this.bottomPanel.getTab() === 'terminal';
  }

  show(): void {
    this.bottomPanel.open('terminal');
  }

  hide(): void {
    if (this.isOpen()) {
      this.bottomPanel.hide();
    }
  }

  toggle(): void {
    this.bottomPanel.toggle('terminal');
  }

  private scheduleFit(): void {
    if (this.fitRaf !== null) {
      return;
    }
    this.fitRaf = window.requestAnimationFrame(() => {
      this.fitRaf = null;
      this.fitActive();
    });
  }

  private fitActive(): void {
    if (!this.isOpen() || this.currentId === null) {
      return;
    }
    const session = this.sessions.get(this.currentId);
    if (!session) {
      return;
    }
    try {
      if (this.host.clientWidth > 0 && this.host.clientHeight > 0) {
        session.fit.fit();
      }
    } catch {
      // host not measurable yet
    }
  }

  private nextTitle(shell: string): string {
    const base = shell.replace(/\.exe$/i, '') || t('terminal.title');
    const existing = [...this.sessions.values()].filter((s) => s.shell === base).length;
    return existing === 0 ? base : `${base} (${existing + 1})`;
  }

  private async createSession(): Promise<void> {
    if (this.creating) {
      return;
    }
    this.creating = true;
    try {
      const container = document.createElement('div');
      container.className = 'terminal-instance';
      this.host.appendChild(container);

      const term = new Terminal({
        fontFamily:
          '"Cascadia Code", "JetBrains Mono", "SF Mono", Menlo, Consolas, "PingFang SC", "Hiragino Sans GB", "Heiti SC", "Microsoft YaHei", "Noto Sans CJK SC", "WenQuanYi Micro Hei", "Courier New", monospace',
        fontSize: 13,
        lineHeight: 1.15,
        cursorBlink: true,
        theme: getResolvedTheme() === 'light' ? TERMINAL_LIGHT_THEME : TERMINAL_THEME,
        scrollback: 10000,
        allowTransparency: true,
      });
      const fit = new FitAddon();
      term.loadAddon(fit);
      term.open(container);
      try {
        fit.fit();
      } catch {
        // will fit again when the panel gets a size
      }
      const cols = Math.max(2, term.cols || 80);
      const rows = Math.max(1, term.rows || 24);
      const info = await window.api
        .terminalCreate(this.options.getCwd() ?? undefined, cols, rows)
        .catch(() => null);
      if (!info) {
        term.dispose();
        container.remove();
        return;
      }
      const shellName = info.shell.replace(/\.exe$/i, '');
      const title = this.nextTitle(shellName);
      const tab = document.createElement('div');
      tab.className = 'terminal-tab';
      const nameEl = document.createElement('span');
      nameEl.className = 'terminal-tab-name';
      nameEl.textContent = title;
      const close = document.createElement('button');
      close.type = 'button';
      close.className = 'terminal-tab-close';
      close.title = t('tabs.close');
      close.innerHTML = ICONS.close;
      close.addEventListener('click', (e) => {
        e.stopPropagation();
        this.closeSession(info.id);
      });
      tab.append(nameEl, close);
      tab.addEventListener('click', () => this.activate(info.id));

      const session: TerminalSession = {
        id: info.id,
        title,
        shell: shellName,
        alive: true,
        term,
        fit,
        container,
        tab,
      };
      this.sessions.set(info.id, session);
      this.tabsEl.appendChild(tab);

      const pending = this.pendingData.get(info.id);
      if (pending) {
        for (const chunk of pending) {
          term.write(chunk);
        }
        this.pendingData.delete(info.id);
      }
      term.onData((data) => {
        void window.api.terminalWrite(info.id, data);
      });
      term.onResize(({ cols: c, rows: r }) => {
        void window.api.terminalResize(info.id, c, r);
      });
      term.attachCustomKeyEventHandler((event) => {
        const isMacOs = window.api.platform === 'darwin';
        const mod = isMacOs ? event.metaKey : event.ctrlKey;
        if (
          isMacOs &&
          event.type === 'keydown' &&
          event.metaKey &&
          !event.shiftKey &&
          event.code === 'KeyC'
        ) {
          const selection = term.getSelection();
          if (selection) {
            void window.api.clipboardWrite(selection);
            return false;
          }
        }
        if (event.type === 'keydown' && mod && event.shiftKey && event.code === 'KeyC') {
          const selection = term.getSelection();
          if (selection) {
            void window.api.clipboardWrite(selection);
          }
          return false;
        }
        if (
          event.type === 'keydown' &&
          ((mod && event.code === 'KeyV' && !event.shiftKey) ||
            (mod && event.shiftKey && event.code === 'KeyV') ||
            (event.ctrlKey && event.shiftKey && event.code === 'KeyV'))
        ) {
          void window.api.clipboardRead().then((text) => {
            if (text) {
              term.paste(text);
            }
          });
          return false;
        }
        return true;
      });
      this.activate(info.id);
      this.scheduleFit();
    } finally {
      this.creating = false;
    }
  }

  private activate(id: number): void {
    const session = this.sessions.get(id);
    if (!session) {
      return;
    }
    this.currentId = id;
    for (const [sid, s] of this.sessions) {
      s.tab.classList.toggle('active', sid === id);
      s.container.hidden = sid !== id;
    }
    this.fitActive();
    this.scheduleFit();
    session.term.focus();
  }

  private onData(id: number, data: string): void {
    const session = this.sessions.get(id);
    if (session) {
      session.term.write(data);
      return;
    }
    const pending = this.pendingData.get(id) ?? [];
    pending.push(data);
    this.pendingData.set(id, pending);
  }

  private onExit(id: number, code: number | null): void {
    const session = this.sessions.get(id);
    if (!session) {
      return;
    }
    session.alive = false;
    session.tab.classList.add('dead');
    this.killBtn.disabled = false;
    const text = t('terminal.exited', { code: code === null ? '?' : String(code) });
    session.term.write(`\r\n\x1b[90m${text}\x1b[0m\r\n`);
  }

  private killCurrent(): void {
    if (this.currentId === null) {
      return;
    }
    const session = this.sessions.get(this.currentId);
    if (session && session.alive) {
      void window.api.terminalKill(session.id);
    }
  }

  private closeSession(id: number): void {
    const session = this.sessions.get(id);
    if (!session) {
      return;
    }
    void window.api.terminalKill(id);
    this.sessions.delete(id);
    this.pendingData.delete(id);
    session.term.dispose();
    session.container.remove();
    session.tab.remove();
    if (this.currentId !== id) {
      return;
    }
    this.currentId = null;
    const remaining = [...this.sessions.keys()];
    if (remaining.length > 0) {
      this.activate(remaining[remaining.length - 1]);
    } else {
      this.bottomPanel.hide();
      this.host.textContent = '';
    }
  }
}
