import { ICONS } from './icons';

export interface DropdownItem {
  value: string;
  label: string;
  icon?: string;
}

interface DropdownMenuAnchor {
  rect: DOMRect;
}

function placeDropdownMenu(menu: HTMLElement, anchor: DropdownMenuAnchor): void {
  const { rect } = anchor;
  const gap = 2;
  const margin = 8;
  const spaceBelow = window.innerHeight - rect.bottom - margin;
  const spaceAbove = rect.top - margin;
  menu.style.left = `${Math.max(margin, Math.min(rect.left, window.innerWidth - rect.width - margin))}px`;
  menu.style.width = `${Math.max(rect.width, 140)}px`;
  const naturalHeight = Math.min(menu.scrollHeight, 260);
  if (spaceBelow >= naturalHeight || spaceBelow >= spaceAbove) {
    menu.style.top = `${rect.bottom + gap}px`;
    menu.style.maxHeight = `${Math.max(80, Math.min(260, spaceBelow - gap))}px`;
    menu.style.bottom = '';
  } else {
    menu.style.top = '';
    menu.style.bottom = `${window.innerHeight - rect.top + gap}px`;
    menu.style.maxHeight = `${Math.max(80, Math.min(260, spaceAbove - gap))}px`;
  }
}

export interface DropdownHandle {
  el: HTMLElement;
  setValue(value: string): void;
}

// vscode styled dropdown replacing native select
export function createDropdown(opts: {
  items: DropdownItem[];
  value: string;
  onChange(value: string): void;
}): DropdownHandle {
  const root = document.createElement('div');
  root.className = 'vs-dropdown';

  const trigger = document.createElement('button');
  trigger.type = 'button';
  trigger.className = 'vs-dropdown-trigger';
  const valueWrap = document.createElement('span');
  valueWrap.className = 'vs-dropdown-value';
  const iconEl = document.createElement('span');
  iconEl.className = 'vs-dropdown-icon';
  const label = document.createElement('span');
  label.className = 'vs-dropdown-label';
  valueWrap.append(iconEl, label);
  const chevron = document.createElement('span');
  chevron.className = 'vs-dropdown-chevron';
  chevron.innerHTML = ICONS.chevronDown;
  trigger.append(valueWrap, chevron);
  root.appendChild(trigger);

  let current = opts.value;
  const updateLabel = (): void => {
    const item = opts.items.find((i) => i.value === current);
    label.textContent = item ? item.label : current;
    iconEl.innerHTML = item?.icon ?? '';
    iconEl.hidden = !item?.icon;
  };
  updateLabel();

  let cleanup: (() => void) | null = null;
  const close = (): void => {
    cleanup?.();
    cleanup = null;
    root.classList.remove('open');
    root.querySelector('.vs-dropdown-menu')?.remove();
    document.querySelectorAll('.vs-dropdown-menu').forEach((m) => m.remove());
  };

  const open = (): void => {
    if (cleanup) {
      close();
      return;
    }
    root.classList.add('open');
    const menu = document.createElement('div');
    menu.className = 'vs-dropdown-menu';
    for (const item of opts.items) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = `vs-dropdown-option${item.value === current ? ' selected' : ''}`;
      const check = document.createElement('span');
      check.className = 'vs-dropdown-check';
      if (item.value === current) {
        check.innerHTML = ICONS.check;
      }
      if (item.icon) {
        const itemIcon = document.createElement('span');
        itemIcon.className = 'vs-dropdown-icon';
        itemIcon.innerHTML = item.icon;
        btn.append(check, itemIcon);
      } else {
        btn.append(check);
      }
      const text = document.createElement('span');
      text.textContent = item.label;
      btn.append(text);
      btn.addEventListener('click', () => {
        current = item.value;
        updateLabel();
        close();
        opts.onChange(item.value);
      });
      menu.appendChild(btn);
    }
    // portal to body so sidebar overflow / stacking never clips the menu
    document.body.appendChild(menu);
    placeDropdownMenu(menu, { rect: trigger.getBoundingClientRect() });

    const onDown = (e: MouseEvent): void => {
      const target = e.target as Node;
      if (!root.contains(target) && !menu.contains(target)) {
        close();
      }
    };
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        close();
        trigger.focus();
      }
    };
    const onScroll = (e: Event): void => {
      if (e.target instanceof Node && menu.contains(e.target)) {
        return;
      }
      close();
    };
    window.addEventListener('mousedown', onDown, true);
    window.addEventListener('keydown', onKey, true);
    window.addEventListener('resize', onScroll);
    window.addEventListener('scroll', onScroll, true);
    cleanup = () => {
      window.removeEventListener('mousedown', onDown, true);
      window.removeEventListener('keydown', onKey, true);
      window.removeEventListener('resize', onScroll);
      window.removeEventListener('scroll', onScroll, true);
    };
  };

  trigger.addEventListener('click', () => open());
  return {
    el: root,
    setValue(value: string): void {
      current = value;
      updateLabel();
    },
  };
}

export interface SliderHandle {
  el: HTMLElement;
  setValue(value: number): void;
}

// vscode styled slider replacing native range input
export function createSlider(opts: {
  min: number;
  max: number;
  value: number;
  onInput(value: number): void;
}): SliderHandle {
  const root = document.createElement('div');
  root.className = 'vs-slider';
  root.tabIndex = 0;
  root.setAttribute('role', 'slider');
  root.setAttribute('aria-valuemin', String(opts.min));
  root.setAttribute('aria-valuemax', String(opts.max));

  const track = document.createElement('div');
  track.className = 'vs-slider-track';
  const fill = document.createElement('div');
  fill.className = 'vs-slider-fill';
  const thumb = document.createElement('div');
  thumb.className = 'vs-slider-thumb';
  track.append(fill, thumb);
  root.appendChild(track);

  let value = opts.value;
  const render = (): void => {
    const pct = ((value - opts.min) / (opts.max - opts.min)) * 100;
    fill.style.width = `${pct}%`;
    thumb.style.left = `${pct}%`;
    root.setAttribute('aria-valuenow', String(value));
  };

  const setFromClientX = (clientX: number): void => {
    const rect = track.getBoundingClientRect();
    if (rect.width <= 0) {
      return;
    }
    const ratio = Math.min(1, Math.max(0, (clientX - rect.left) / rect.width));
    const next = Math.round(opts.min + ratio * (opts.max - opts.min));
    if (next !== value) {
      value = next;
      render();
      opts.onInput(value);
    }
  };

  root.addEventListener('mousedown', (e) => {
    if (e.button !== 0) {
      return;
    }
    e.preventDefault();
    root.focus();
    setFromClientX(e.clientX);
    const onMove = (ev: MouseEvent): void => setFromClientX(ev.clientX);
    const onUp = (): void => {
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
    };
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
  });

  root.addEventListener('keydown', (e) => {
    const step = e.shiftKey ? 10 : 1;
    let next = value;
    if (e.key === 'ArrowLeft' || e.key === 'ArrowDown') {
      next = Math.max(opts.min, value - step);
    } else if (e.key === 'ArrowRight' || e.key === 'ArrowUp') {
      next = Math.min(opts.max, value + step);
    } else if (e.key === 'Home') {
      next = opts.min;
    } else if (e.key === 'End') {
      next = opts.max;
    } else {
      return;
    }
    e.preventDefault();
    if (next !== value) {
      value = next;
      render();
      opts.onInput(value);
    }
  });

  render();
  return {
    el: root,
    setValue(v: number): void {
      value = Math.min(opts.max, Math.max(opts.min, v));
      render();
    },
  };
}
