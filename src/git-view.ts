import type { GitCommit, GitEntry, GitStatus, WorkspaceInfo } from '../shared/types';
import { renderHistoryGraph, toHistoryViewModels, type HistoryRef } from './git-graph';
import { t } from './i18n';
import { fileIcon, ICONS } from './icons';
import { createDropdown, type DropdownHandle } from './widgets';

export type GitChangeGroup = 'staged' | 'changes' | 'untracked';

export interface GitViewOptions {
  getWorkspace(): WorkspaceInfo | null;
  getRelativePath(path: string): string;
  getActiveFile(): string | null;
  isBlameOn(): boolean;
  onOpenDiff(entry: GitEntry): void;
  onViewGroupChanges(kind: GitChangeGroup): void;
  onShowFileHistory(path: string): void;
  onToggleBlame(path: string): void;
  onStatusChanged?(status: GitStatus | null): void;
  onError(message: string): void;
  onInfo(message: string): void;
  confirmDiscard(name: string): Promise<boolean>;
  afterFilesChanged(): void;
}

function baseName(p: string): string {
  const idx = Math.max(p.lastIndexOf('/'), p.lastIndexOf('\\'));
  return idx >= 0 ? p.slice(idx + 1) : p;
}

function errorText(err: unknown): string {
  const raw = err instanceof Error ? err.message : String(err);
  const marker = 'Error: ';
  const idx = raw.lastIndexOf(marker);
  return idx >= 0 ? raw.slice(idx + marker.length) : raw;
}

function isStaged(entry: GitEntry): boolean {
  return !entry.untracked && !entry.conflicted && entry.indexStatus !== '.';
}

function isUnstaged(entry: GitEntry): boolean {
  return !entry.untracked && !entry.conflicted && entry.worktreeStatus !== '.';
}

function displayStatus(entry: GitEntry, stagedGroup: boolean): { char: string; cls: string } {
  if (entry.conflicted) {
    return { char: 'C', cls: 'conflict' };
  }
  if (entry.untracked) {
    return { char: 'U', cls: 'U' };
  }
  const ch = stagedGroup
    ? entry.indexStatus
    : entry.worktreeStatus !== '.'
      ? entry.worktreeStatus
      : entry.indexStatus;
  const letter = ch === '.' ? 'M' : ch;
  return { char: letter, cls: letter };
}

type GroupKind = 'merge' | 'staged' | 'changes' | 'untracked';

export class GitView {
  private readonly options: GitViewOptions;
  private readonly branchMount: HTMLElement;
  private readonly refreshBtn: HTMLButtonElement;
  private readonly newBranchBtn: HTMLButtonElement;
  private readonly newBranchRow: HTMLElement;
  private readonly newBranchInput: HTMLInputElement;
  private readonly newBranchOk: HTMLButtonElement;
  private readonly commitInput: HTMLInputElement;
  private readonly commitBtn: HTMLButtonElement;
  private readonly fileHistoryBtn: HTMLButtonElement;
  private readonly fileBlameBtn: HTMLButtonElement;
  private readonly groupsEl: HTMLElement;
  private readonly logEl: HTMLElement;
  private readonly historyHeader: HTMLElement;
  private readonly historyTwisty: HTMLElement;

  private lastStatus: GitStatus | null = null;
  private lastCommits: GitCommit[] = [];
  private lastHead = '';
  private lastBranches: string[] = [];
  private collapsed: Record<GroupKind, boolean> = {
    merge: false,
    staged: false,
    changes: false,
    untracked: false,
  };
  private historyCollapsed = false;
  private seq = 0;
  private refreshTimer: number | null = null;

  constructor(options: GitViewOptions) {
    this.options = options;
    this.branchMount = document.getElementById('git-branch-mount') as HTMLElement;
    this.refreshBtn = document.getElementById('git-refresh') as HTMLButtonElement;
    this.newBranchBtn = document.getElementById('git-new-branch') as HTMLButtonElement;
    this.newBranchRow = document.getElementById('git-new-branch-row') as HTMLElement;
    this.newBranchInput = document.getElementById('git-new-branch-input') as HTMLInputElement;
    this.newBranchOk = document.getElementById('git-new-branch-ok') as HTMLButtonElement;
    this.commitInput = document.getElementById('git-commit-message') as HTMLInputElement;
    this.commitBtn = document.getElementById('git-commit-btn') as HTMLButtonElement;
    this.fileHistoryBtn = document.getElementById('git-file-history') as HTMLButtonElement;
    this.fileBlameBtn = document.getElementById('git-file-blame') as HTMLButtonElement;
    this.groupsEl = document.getElementById('git-groups') as HTMLElement;
    this.logEl = document.getElementById('git-log') as HTMLElement;
    this.historyHeader = document.getElementById('git-history-header') as HTMLElement;
    this.historyTwisty = document.getElementById('git-history-twisty') as HTMLElement;
    this.refreshBtn.innerHTML = ICONS.refresh;
    this.newBranchBtn.innerHTML = ICONS.plus;
    this.wire();
  }

  private wire(): void {
    this.fileHistoryBtn.addEventListener('click', () => {
      const path = this.options.getActiveFile();
      if (!path) {
        this.options.onInfo(t('git.openFileFirst'));
        return;
      }
      this.options.onShowFileHistory(path);
    });
    this.fileBlameBtn.addEventListener('click', () => {
      const path = this.options.getActiveFile();
      if (!path) {
        this.options.onInfo(t('git.openFileFirst'));
        return;
      }
      this.options.onToggleBlame(path);
    });
    this.refreshBtn.addEventListener('click', () => {
      void this.refresh();
    });
    this.newBranchBtn.addEventListener('click', () => {
      this.newBranchRow.hidden = !this.newBranchRow.hidden;
      if (!this.newBranchRow.hidden) {
        this.newBranchInput.value = '';
        this.newBranchInput.focus();
      }
    });
    this.newBranchOk.addEventListener('click', () => {
      void this.createBranch();
    });
    this.newBranchInput.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        void this.createBranch();
      } else if (e.key === 'Escape') {
        this.newBranchRow.hidden = true;
      }
    });
    this.commitBtn.addEventListener('click', () => {
      void this.commit();
    });
    this.commitInput.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        void this.commit();
      }
    });
    this.historyHeader.addEventListener('click', () => {
      this.historyCollapsed = !this.historyCollapsed;
      this.renderAll();
    });
  }

  scheduleRefresh(): void {
    if (this.refreshTimer !== null) {
      window.clearTimeout(this.refreshTimer);
    }
    this.refreshTimer = window.setTimeout(() => {
      this.refreshTimer = null;
      void this.refresh();
    }, 400);
  }

  async refresh(): Promise<void> {
    const mySeq = ++this.seq;
    if (!this.options.getWorkspace()) {
      this.lastStatus = null;
      this.lastCommits = [];
      this.lastHead = '';
      this.lastBranches = [];
      this.options.onStatusChanged?.(null);
      this.renderAll();
      return;
    }
    let status: GitStatus;
    let log: { commits: GitCommit[]; head: string };
    let branches: string[];
    try {
      [status, log, branches] = await Promise.all([
        window.api.gitStatus(),
        window.api.gitLog(80).catch(() => ({ commits: [] as GitCommit[], head: '' })),
        window.api.gitBranches().catch(() => [] as string[]),
      ]);
    } catch (err) {
      if (mySeq === this.seq) {
        this.options.onError(errorText(err));
      }
      return;
    }
    if (mySeq !== this.seq) {
      return;
    }
    this.lastStatus = status;
    this.lastCommits = log.commits;
    this.lastHead = log.head;
    this.lastBranches = branches;
    this.options.onStatusChanged?.(status);
    this.renderAll();
  }

  private renderAll(): void {
    this.renderBranch();
    this.renderFileButtons();
    this.renderGroups();
    this.renderLog();
  }

  // re-render only the active-file toolbar buttons (tab switch / blame toggle)
  refreshActiveFile(): void {
    this.renderFileButtons();
  }

  private renderFileButtons(): void {
    const hasFile = this.options.getActiveFile() !== null;
    this.setFileButton(this.fileHistoryBtn, ICONS.history, t('git.fileHistoryShort'), false);
    this.setFileButton(this.fileBlameBtn, ICONS.blame, t('git.blameShort'), this.options.isBlameOn());
    this.fileHistoryBtn.disabled = !hasFile;
    this.fileBlameBtn.disabled = !hasFile;
  }

  private setFileButton(btn: HTMLButtonElement, icon: string, label: string, active: boolean): void {
    btn.textContent = '';
    btn.classList.toggle('active', active);
    const iconEl = document.createElement('span');
    iconEl.className = 'git-file-btn-icon';
    iconEl.innerHTML = icon;
    const textEl = document.createElement('span');
    textEl.textContent = label;
    btn.append(iconEl, textEl);
  }

  private renderBranch(): void {
    this.branchMount.textContent = '';
    const status = this.lastStatus;
    if (!status || !status.isRepo) {
      return;
    }
    const names = new Set<string>(this.lastBranches);
    if (status.branch) {
      names.add(status.branch);
    }
    const items = [...names].map((name) => ({
      value: name,
      label: name,
      icon: ICONS.branch,
    }));
    if (items.length === 0) {
      items.push({ value: '__none__', label: '(no branch)', icon: ICONS.branch });
    }
    const value = status.branch || '__none__';
    let dropdown!: DropdownHandle;
    dropdown = createDropdown({
      items,
      value,
      onChange: (next) => {
        if (next === '__none__' || next === (this.lastStatus?.branch ?? '')) {
          return;
        }
        void (async () => {
          try {
            await window.api.gitCheckout(next);
            this.options.onInfo(t('git.branchSwitched', { name: next }));
            this.options.afterFilesChanged();
          } catch (err) {
            this.options.onError(errorText(err));
            dropdown.setValue(this.lastStatus?.branch || '__none__');
          }
          await this.refresh();
        })();
      },
    });
    this.branchMount.appendChild(dropdown.el);
  }

  private renderGroups(): void {
    this.groupsEl.textContent = '';
    const status = this.lastStatus;
    if (!status) {
      const empty = document.createElement('div');
      empty.className = 'git-empty';
      empty.textContent = t('status.noWorkspace');
      this.groupsEl.appendChild(empty);
      return;
    }
    if (!status.isRepo) {
      const empty = document.createElement('div');
      empty.className = 'git-empty';
      empty.textContent = t('git.notRepo');
      this.groupsEl.appendChild(empty);
      return;
    }
    const conflicts = status.entries.filter((en) => en.conflicted);
    const untracked = status.entries.filter((en) => en.untracked);
    // conflicted / untracked entries never show up in the staged or changes groups
    const staged = status.entries.filter(isStaged);
    const changes = status.entries.filter(isUnstaged);
    if (conflicts.length > 0) {
      this.groupsEl.appendChild(
        this.createGroup('merge', t('git.mergeChanges'), conflicts, false),
      );
    }
    if (staged.length > 0) {
      this.groupsEl.appendChild(
        this.createGroup('staged', t('git.staged'), staged, true),
      );
    }
    if (changes.length > 0) {
      this.groupsEl.appendChild(
        this.createGroup('changes', t('git.changes'), changes, false),
      );
    }
    if (untracked.length > 0) {
      this.groupsEl.appendChild(
        this.createGroup('untracked', t('git.untracked'), untracked, false),
      );
    }
    if (
      staged.length === 0 &&
      conflicts.length === 0 &&
      changes.length === 0 &&
      untracked.length === 0
    ) {
      const empty = document.createElement('div');
      empty.className = 'git-empty';
      empty.textContent = status.ahead > 0 || status.behind > 0
        ? `${status.upstream} +${status.ahead} -${status.behind}`
        : '';
      if (empty.textContent) {
        this.groupsEl.appendChild(empty);
      }
    }
  }

  private createGroup(
    kind: GroupKind,
    title: string,
    entries: GitEntry[],
    stagedGroup: boolean,
  ): HTMLElement {
    const group = document.createElement('div');
    group.className = 'git-group';
    const collapsed = this.collapsed[kind];

    const header = document.createElement('div');
    header.className = 'git-section-header';
    const twisty = document.createElement('span');
    twisty.className = 'twisty';
    twisty.innerHTML = collapsed ? ICONS.chevronRight : ICONS.chevronDown;
    const label = document.createElement('span');
    label.textContent = title;
    const count = document.createElement('span');
    count.className = 'git-section-count';
    count.textContent = String(entries.length);
    const actions = document.createElement('span');
    actions.className = 'git-section-actions';
    if (kind !== 'merge') {
      const viewBtn = document.createElement('button');
      viewBtn.type = 'button';
      viewBtn.className = 'git-section-action';
      viewBtn.title =
        kind === 'staged'
          ? t('git.openStagedChanges')
          : kind === 'untracked'
            ? t('git.openUntrackedChanges')
            : t('git.openChanges');
      viewBtn.innerHTML = ICONS.diffMultiple;
      viewBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        this.options.onViewGroupChanges(kind);
      });
      actions.appendChild(viewBtn);
    }
    const action = document.createElement('button');
    action.type = 'button';
    action.className = 'git-section-action';
    action.title = stagedGroup ? t('git.unstageAll') : t('git.stageAll');
    action.innerHTML = stagedGroup ? ICONS.minus : ICONS.plus;
    action.addEventListener('click', (e) => {
      e.stopPropagation();
      void this.runAction(async () => {
        const paths = entries.map((en) => en.path);
        if (stagedGroup) {
          await window.api.gitUnstage(paths);
        } else {
          await window.api.gitStage(paths);
        }
      });
    });
    actions.appendChild(action);
    header.append(twisty, label, count, actions);
    header.addEventListener('click', () => {
      this.collapsed[kind] = !this.collapsed[kind];
      this.renderGroups();
    });
    group.appendChild(header);

    if (!collapsed) {
      for (const entry of entries) {
        group.appendChild(this.createEntry(entry, kind));
      }
    }
    return group;
  }

  private createEntry(entry: GitEntry, groupKind: GroupKind): HTMLElement {
    const stagedGroup = groupKind === 'staged';
    const row = document.createElement('div');
    row.className = 'git-entry';
    row.title = entry.relPath;

    const name = baseName(entry.path);
    const rel = this.options.getRelativePath(entry.path);
    const dir = rel.slice(0, Math.max(0, rel.length - name.length)).replace(/\/$/, '');

    const icon = document.createElement('span');
    icon.className = 'tree-icon';
    icon.innerHTML = fileIcon(name);

    const nameEl = document.createElement('span');
    nameEl.className = 'git-entry-name';
    nameEl.textContent = name;

    const dirEl = document.createElement('span');
    dirEl.className = 'git-entry-dir';
    dirEl.textContent = dir;

    const status = displayStatus(entry, stagedGroup);
    const statusEl = document.createElement('span');
    statusEl.className = `git-entry-status ${status.cls}`;
    statusEl.textContent = status.char;
    if (entry.conflicted) {
      statusEl.title = t('git.conflicted');
    }

    const actions = document.createElement('span');
    actions.className = 'git-entry-actions';
    if (stagedGroup) {
      const unstageBtn = this.actionButton(ICONS.minus, t('git.unstage'), () => {
        void this.runAction(() => window.api.gitUnstage([entry.path]));
      });
      actions.appendChild(unstageBtn);
    } else {
      const stageBtn = this.actionButton(ICONS.plus, t('git.stage'), () => {
        void this.runAction(() => window.api.gitStage([entry.path]));
      });
      actions.appendChild(stageBtn);
      if (!entry.conflicted) {
        const discardBtn = this.actionButton(ICONS.undo, t('git.discard'), () => {
          void (async () => {
            const ok = await this.options.confirmDiscard(name);
            if (!ok) {
              return;
            }
            await this.runAction(() =>
              window.api.gitDiscard({ path: entry.path, untracked: entry.untracked }),
            );
          })();
        });
        actions.appendChild(discardBtn);
      }
    }

    row.append(icon, nameEl, dirEl, actions, statusEl);
    row.addEventListener('click', () => this.options.onOpenDiff(entry));
    return row;
  }

  private actionButton(icon: string, title: string, onClick: () => void): HTMLButtonElement {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'git-entry-action';
    btn.title = title;
    btn.innerHTML = icon;
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      onClick();
    });
    return btn;
  }

  private async runAction(fn: () => Promise<void>): Promise<void> {
    try {
      await fn();
    } catch (err) {
      this.options.onError(errorText(err));
    }
    await this.refresh();
  }

  private async createBranch(): Promise<void> {
    const name = this.newBranchInput.value.trim();
    if (!name) {
      return;
    }
    try {
      await window.api.gitCreateBranch(name);
      this.newBranchRow.hidden = true;
      this.newBranchInput.value = '';
      this.options.onInfo(t('git.branchCreated', { name }));
      this.options.afterFilesChanged();
      await this.refresh();
    } catch (err) {
      this.options.onError(errorText(err));
    }
  }

  private async commit(): Promise<void> {
    const message = this.commitInput.value.trim();
    if (!message) {
      this.options.onError(t('git.commitMessageRequired'));
      return;
    }
    const staged = (this.lastStatus?.entries ?? []).filter(isStaged);
    if (staged.length === 0) {
      this.options.onError(t('git.stagedEmpty'));
      return;
    }
    try {
      await window.api.gitCommit(message);
      this.commitInput.value = '';
      this.options.onInfo(t('git.committed'));
      await this.refresh();
    } catch (err) {
      this.options.onError(errorText(err));
    }
  }

  private createRefBadge(ref: HistoryRef): HTMLElement {
    const badge = document.createElement('span');
    badge.className = 'git-ref-badge';
    badge.style.backgroundColor = ref.color;
    const iconEl = document.createElement('span');
    iconEl.className = 'git-ref-badge-icon';
    iconEl.innerHTML = ref.kind === 'tag' ? ICONS.tag : ref.kind === 'head' ? ICONS.head : ICONS.branch;
    const nameEl = document.createElement('span');
    nameEl.className = 'git-ref-badge-name';
    nameEl.textContent = ref.name;
    badge.title =
      ref.kind === 'tag' ? `tag: ${ref.name}` : ref.kind === 'remote' ? `remote: ${ref.name}` : `branch: ${ref.name}`;
    badge.append(iconEl, nameEl);
    return badge;
  }

  private renderLog(): void {
    this.logEl.textContent = '';
    this.historyTwisty.innerHTML = this.historyCollapsed ? ICONS.chevronRight : ICONS.chevronDown;
    if (this.historyCollapsed) {
      return;
    }
    const commits = this.lastCommits;
    if (commits.length === 0) {
      const empty = document.createElement('div');
      empty.className = 'git-empty';
      empty.textContent = t('git.noHistory');
      this.logEl.appendChild(empty);
      return;
    }
    const status = this.lastStatus;
    const viewModels = toHistoryViewModels(
      commits,
      this.lastHead,
      status?.branch ?? '',
      status?.upstream ?? '',
    );
    const maxColumns = viewModels.reduce(
      (max, vm) => Math.max(max, vm.inputSwimlanes.length, vm.outputSwimlanes.length, 1),
      1,
    );
    const fragment = document.createDocumentFragment();
    for (const vm of viewModels) {
      const commit = vm.commit;
      const el = document.createElement('div');
      el.className = vm.kind === 'HEAD' ? 'git-log-row current' : 'git-log-row';
      const stats = commit.stats;
      const statText =
        stats.files > 0
          ? `${stats.files} files, +${stats.insertions} -${stats.deletions}`
          : '';
      const lines = [`${commit.shortHash} ${commit.subject}`, `${commit.author} · ${commit.date}`];
      if (statText) {
        lines.push(statText);
      }
      if (vm.refs.length > 0) {
        lines.push(vm.refs.map((r) => r.name).join(', '));
      }
      el.title = lines.join('\n');
      el.appendChild(renderHistoryGraph(vm, maxColumns));
      const text = document.createElement('span');
      text.className = 'git-log-text';
      text.textContent = commit.subject;
      const author = document.createElement('span');
      author.className = 'git-log-author';
      author.textContent = commit.author;
      el.append(text, author);
      if (vm.refs.length > 0) {
        const badges = document.createElement('span');
        badges.className = 'git-log-badges';
        for (const ref of vm.refs) {
          badges.appendChild(this.createRefBadge(ref));
        }
        el.appendChild(badges);
      }
      fragment.appendChild(el);
    }
    this.logEl.appendChild(fragment);
  }
}
