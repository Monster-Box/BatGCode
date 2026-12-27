import { t } from './i18n';
import { ICONS } from './icons';

let toastTimer: number | null = null;

export function showToast(message: string, kind: 'info' | 'error' = 'info'): void {
  const toast = document.getElementById('toast') as HTMLElement;
  toast.textContent = message;
  toast.className = `toast${kind === 'error' ? ' error' : ''}`;
  toast.hidden = false;
  if (toastTimer !== null) {
    window.clearTimeout(toastTimer);
  }
  toastTimer = window.setTimeout(() => {
    toast.hidden = true;
  }, 3000);
}

interface ModalHandle<T> {
  finish(value: T): void;
}

function createModal<T>(
  modal: HTMLElement,
  cancelValue: T,
  onKey: (e: KeyboardEvent, handle: ModalHandle<T>) => void,
): { promise: Promise<T>; handle: ModalHandle<T> } {
  const backdrop = document.getElementById('modal-backdrop') as HTMLElement;
  backdrop.textContent = '';
  backdrop.appendChild(modal);
  backdrop.hidden = false;

  let resolveFn!: (value: T) => void;
  const promise = new Promise<T>((resolve) => {
    resolveFn = resolve;
  });

  let settled = false;
  const handle: ModalHandle<T> = {
    finish(value: T): void {
      if (settled) {
        return;
      }
      settled = true;
      window.removeEventListener('keydown', keyHandler, true);
      backdrop.removeEventListener('mousedown', backHandler);
      backdrop.hidden = true;
      backdrop.textContent = '';
      resolveFn(value);
    },
  };

  const keyHandler = (e: KeyboardEvent): void => {
    e.stopPropagation();
    if (e.key === 'Escape') {
      e.preventDefault();
      handle.finish(cancelValue);
      return;
    }
    if (e.isComposing) {
      return;
    }
    onKey(e, handle);
  };

  const backHandler = (e: MouseEvent): void => {
    if (e.target === backdrop) {
      handle.finish(cancelValue);
    }
  };

  window.addEventListener('keydown', keyHandler, true);
  backdrop.addEventListener('mousedown', backHandler);
  return { promise, handle };
}

function createButton(label: string, className: string): HTMLButtonElement {
  const btn = document.createElement('button');
  btn.type = 'button';
  btn.className = className;
  btn.textContent = label;
  return btn;
}

export interface PromptOptions {
  title: string;
  label?: string;
  initial?: string;
  placeholder?: string;
  confirmText?: string;
  selectStem?: boolean;
}

export function promptModal(opts: PromptOptions): Promise<string | null> {
  const modal = document.createElement('div');
  modal.className = 'modal';

  const title = document.createElement('h3');
  title.className = 'modal-title';
  title.textContent = opts.title;
  modal.appendChild(title);

  if (opts.label) {
    const label = document.createElement('label');
    label.className = 'modal-label';
    label.textContent = opts.label;
    modal.appendChild(label);
  }

  const input = document.createElement('input');
  input.className = 'modal-input';
  input.type = 'text';
  input.value = opts.initial ?? '';
  input.placeholder = opts.placeholder ?? '';
  input.spellcheck = false;
  modal.appendChild(input);

  const actions = document.createElement('div');
  actions.className = 'modal-actions';
  const cancelBtn = createButton(t('common.cancel'), 'btn');
  const okBtn = createButton(opts.confirmText ?? t('common.confirm'), 'btn btn-primary');
  actions.append(cancelBtn, okBtn);
  modal.appendChild(actions);

  const { promise, handle } = createModal<string | null>(modal, null, (e, h) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      const value = input.value.trim();
      if (value) {
        h.finish(value);
      } else {
        input.focus();
      }
    }
  });

  cancelBtn.addEventListener('click', () => handle.finish(null));
  okBtn.addEventListener('click', () => {
    const value = input.value.trim();
    if (value) {
      handle.finish(value);
    } else {
      input.focus();
    }
  });

  input.focus();
  if (opts.selectStem && input.value) {
    const dot = input.value.lastIndexOf('.');
    input.setSelectionRange(0, dot > 0 ? dot : input.value.length);
  } else {
    input.select();
  }
  return promise;
}

export interface ConfirmOptions {
  title: string;
  message: string;
  confirmText?: string;
  danger?: boolean;
}

export function confirmModal(opts: ConfirmOptions): Promise<boolean> {
  const modal = document.createElement('div');
  modal.className = 'modal';

  const title = document.createElement('h3');
  title.className = 'modal-title';
  title.textContent = opts.title;
  modal.appendChild(title);

  const message = document.createElement('p');
  message.className = 'modal-message';
  message.textContent = opts.message;
  modal.appendChild(message);

  const actions = document.createElement('div');
  actions.className = 'modal-actions';
  const cancelBtn = createButton(t('common.cancel'), 'btn');
  const okBtn = createButton(
    opts.confirmText ?? t('common.confirm'),
    opts.danger ? 'btn btn-danger' : 'btn btn-primary',
  );
  actions.append(cancelBtn, okBtn);
  modal.appendChild(actions);

  const { promise, handle } = createModal<boolean>(modal, false, (e, h) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      h.finish(true);
    }
  });

  cancelBtn.addEventListener('click', () => handle.finish(false));
  okBtn.addEventListener('click', () => handle.finish(true));
  okBtn.focus();
  return promise;
}

export function unsavedModal(name: string): Promise<'save' | 'discard' | 'cancel'> {
  const modal = document.createElement('div');
  modal.className = 'modal';

  const title = document.createElement('h3');
  title.className = 'modal-title';
  title.textContent = t('unsaved.title', { name });
  modal.appendChild(title);

  const message = document.createElement('p');
  message.className = 'modal-message';
  message.textContent = t('unsaved.message');
  modal.appendChild(message);

  const actions = document.createElement('div');
  actions.className = 'modal-actions';
  const discardBtn = createButton(t('unsaved.discard'), 'btn');
  const cancelBtn = createButton(t('common.cancel'), 'btn');
  const saveBtn = createButton(t('unsaved.save'), 'btn btn-primary');
  actions.append(discardBtn, cancelBtn, saveBtn);
  modal.appendChild(actions);

  const { promise, handle } = createModal<'save' | 'discard' | 'cancel'>(
    modal,
    'cancel',
    (e, h) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        h.finish('save');
      }
    },
  );

  discardBtn.addEventListener('click', () => handle.finish('discard'));
  cancelBtn.addEventListener('click', () => handle.finish('cancel'));
  saveBtn.addEventListener('click', () => handle.finish('save'));
  saveBtn.focus();
  return promise;
}

export function closeWindowModal(files: string[]): Promise<'save' | 'discard' | 'cancel'> {
  const modal = document.createElement('div');
  modal.className = 'modal';

  const title = document.createElement('h3');
  title.className = 'modal-title';
  title.textContent = t('dialog.unsavedCloseTitle');
  modal.appendChild(title);

  const message = document.createElement('p');
  message.className = 'modal-message';
  message.textContent = t('dialog.unsavedCloseMessage', { files: files.join(', ') });
  modal.appendChild(message);

  const actions = document.createElement('div');
  actions.className = 'modal-actions';
  const discardBtn = createButton(t('unsaved.discard'), 'btn');
  const cancelBtn = createButton(t('common.cancel'), 'btn');
  const saveBtn = createButton(t('dialog.saveAll'), 'btn btn-primary');
  actions.append(discardBtn, cancelBtn, saveBtn);
  modal.appendChild(actions);

  const { promise, handle } = createModal<'save' | 'discard' | 'cancel'>(
    modal,
    'cancel',
    (e, h) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        h.finish('save');
      }
    },
  );

  discardBtn.addEventListener('click', () => handle.finish('discard'));
  cancelBtn.addEventListener('click', () => handle.finish('cancel'));
  saveBtn.addEventListener('click', () => handle.finish('save'));
  saveBtn.focus();
  return promise;
}

export interface ContextMenuItem {
  label?: string;
  separator?: boolean;
  danger?: boolean;
  checked?: boolean;
  icon?: string;
  action?: () => void;
}

let activeContextCleanup: (() => void) | null = null;

export function showContextMenu(x: number, y: number, items: ContextMenuItem[]): void {
  activeContextCleanup?.();
  const menu = document.getElementById('context-menu') as HTMLElement;
  menu.textContent = '';

  for (const item of items) {
    if (item.separator) {
      const sep = document.createElement('div');
      sep.className = 'context-sep';
      menu.appendChild(sep);
      continue;
    }
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = `context-item${item.danger ? ' danger' : ''}`;
    if (item.icon) {
      const iconEl = document.createElement('span');
      iconEl.className = 'context-icon';
      iconEl.innerHTML = item.icon;
      btn.appendChild(iconEl);
    }
    btn.appendChild(document.createTextNode(item.label ?? ''));
    if (item.checked !== undefined) {
      const check = document.createElement('span');
      check.className = 'context-check';
      if (item.checked) {
        check.innerHTML = ICONS.check;
      }
      btn.appendChild(check);
    }
    btn.addEventListener('click', () => {
      cleanup();
      item.action?.();
    });
    menu.appendChild(btn);
  }

  menu.hidden = false;
  const rect = menu.getBoundingClientRect();
  const left = Math.min(x, window.innerWidth - rect.width - 4);
  const top = Math.min(y, window.innerHeight - rect.height - 4);
  menu.style.left = `${Math.max(4, left)}px`;
  menu.style.top = `${Math.max(4, top)}px`;

  const onPointerDown = (e: MouseEvent): void => {
    if (!menu.contains(e.target as Node)) {
      cleanup();
    }
  };
  const onKey = (e: KeyboardEvent): void => {
    if (e.key === 'Escape') {
      e.stopPropagation();
      cleanup();
    }
  };
  const onDismiss = (): void => cleanup();

  function cleanup(): void {
    if (activeContextCleanup !== cleanup) {
      return;
    }
    activeContextCleanup = null;
    menu.hidden = true;
    menu.textContent = '';
    window.removeEventListener('mousedown', onPointerDown, true);
    window.removeEventListener('keydown', onKey, true);
    window.removeEventListener('blur', onDismiss);
    window.removeEventListener('resize', onDismiss);
  }

  activeContextCleanup = cleanup;
  window.addEventListener('mousedown', onPointerDown, true);
  window.addEventListener('keydown', onKey, true);
  window.addEventListener('blur', onDismiss);
  window.addEventListener('resize', onDismiss);
}

export interface QuickOpenItem {
  path: string;
  label: string;
}

function fuzzyScore(query: string, target: string): number {
  if (!query) {
    return 1;
  }
  const q = query.toLowerCase();
  const t = target.toLowerCase();
  let qi = 0;
  let score = 0;
  let lastMatch = -2;
  let streak = 0;
  for (let ti = 0; ti < t.length && qi < q.length; ti++) {
    if (t[ti] !== q[qi]) {
      continue;
    }
    let bonus = 1;
    if (ti === lastMatch + 1) {
      streak += 1;
      bonus += streak * 2;
    } else {
      streak = 0;
    }
    const prev = ti > 0 ? t[ti - 1] : '';
    if (ti === 0 || prev === '/' || prev === '\\' || prev === '.' || prev === '-' || prev === '_') {
      bonus += 3;
    }
    score += bonus;
    lastMatch = ti;
    qi += 1;
  }
  if (qi < q.length) {
    return -1;
  }
  score -= Math.floor(target.length / 12);
  return score;
}

export function openQuickOpen(
  items: QuickOpenItem[],
  onPick: (path: string) => void,
  onClose?: () => void,
): void {
  const box = document.getElementById('quick-open') as HTMLElement;
  box.textContent = '';
  box.hidden = false;

  const input = document.createElement('input');
  input.className = 'quick-input';
  input.type = 'text';
  input.placeholder = t('quick.placeholder');
  input.spellcheck = false;

  const list = document.createElement('div');
  list.className = 'quick-list';
  box.append(input, list);

  let filtered: QuickOpenItem[] = [];
  let selected = 0;

  function close(): void {
    window.removeEventListener('mousedown', onOutside, true);
    box.hidden = true;
    box.textContent = '';
    onClose?.();
  }

  function onOutside(e: MouseEvent): void {
    if (!box.contains(e.target as Node)) {
      close();
    }
  }

  function updateSelection(): void {
    const rows = list.querySelectorAll<HTMLElement>('.quick-item');
    rows.forEach((row, index) => {
      row.classList.toggle('selected', index === selected);
    });
    rows[selected]?.scrollIntoView({ block: 'nearest' });
  }

  function render(): void {
    list.textContent = '';
    const fragment = document.createDocumentFragment();
    filtered.forEach((item, index) => {
      const row = document.createElement('div');
      row.className = `quick-item${index === selected ? ' selected' : ''}`;
      row.textContent = item.label;
      row.title = item.path;
      row.addEventListener('click', () => {
        close();
        onPick(item.path);
      });
      row.addEventListener('mousemove', () => {
        if (selected !== index) {
          selected = index;
          updateSelection();
        }
      });
      fragment.appendChild(row);
    });
    if (filtered.length === 0) {
      const empty = document.createElement('div');
      empty.className = 'quick-empty';
      empty.textContent = t('quick.empty');
      fragment.appendChild(empty);
    }
    list.appendChild(fragment);
    list.children[selected]?.scrollIntoView({ block: 'nearest' });
  }

  function applyFilter(): void {
    const query = input.value.trim();
    if (!query) {
      filtered = items.slice(0, 100);
    } else {
      const scored: { item: QuickOpenItem; score: number }[] = [];
      for (const item of items) {
        const score = fuzzyScore(query, item.label);
        if (score >= 0) {
          scored.push({ item, score });
        }
      }
      scored.sort((a, b) => b.score - a.score);
      filtered = scored.slice(0, 100).map((s) => s.item);
    }
    selected = 0;
    render();
  }

  input.addEventListener('input', applyFilter);
  input.addEventListener('keydown', (e) => {
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      if (filtered.length > 0) {
        selected = (selected + 1) % filtered.length;
        updateSelection();
      }
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      if (filtered.length > 0) {
        selected = (selected - 1 + filtered.length) % filtered.length;
        updateSelection();
      }
    } else if (e.key === 'Enter') {
      e.preventDefault();
      const item = filtered[selected];
      if (item) {
        close();
        onPick(item.path);
      }
    } else if (e.key === 'Escape') {
      e.preventDefault();
      close();
    }
  });

  window.addEventListener('mousedown', onOutside, true);
  applyFilter();
  input.focus();
}
