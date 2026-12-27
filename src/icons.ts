// fixed svg icons, only ever assigned via innerHTML with trusted constants
import { setiFileIcon } from './seti-icons';
export const ICONS = {
  chevronRight:
    '<svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"><path d="M6 4l4 4-4 4" /></svg>',
  chevronDown:
    '<svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"><path d="M4 6l4 4 4-4" /></svg>',
  chevronLeft:
    '<svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"><path d="M10 4l-4 4 4 4" /></svg>',
  history:
    '<svg viewBox="0 0 16 16" width="13" height="13" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" stroke-linejoin="round"><circle cx="8" cy="8" r="5.6" /><path d="M8 4.8V8l2.2 1.6" /></svg>',
  blame:
    '<svg viewBox="0 0 16 16" width="13" height="13" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" stroke-linejoin="round"><circle cx="8" cy="5.2" r="2.4" /><path d="M3.4 13.4c.6-2.6 2.4-3.9 4.6-3.9s4 1.3 4.6 3.9" /></svg>',
  folder:
    '<svg viewBox="0 0 16 16" width="15" height="15" fill="currentColor"><path d="M1.5 3.5A1.5 1.5 0 0 1 3 2h3.2l1.5 1.5H13A1.5 1.5 0 0 1 14.5 5v7.5A1.5 1.5 0 0 1 13 14H3a1.5 1.5 0 0 1-1.5-1.5z" /></svg>',
  folderOpen:
    '<svg viewBox="0 0 16 16" width="15" height="15" fill="currentColor"><path d="M1.5 3.5A1.5 1.5 0 0 1 3 2h3.2l1.5 1.5H13A1.5 1.5 0 0 1 14.5 5v1H3.6a1.5 1.5 0 0 0-1.45 1.1L1.5 10.5z" /><path d="M3.6 7h10.2a1 1 0 0 1 .96 1.28l-1.3 4.5a1.5 1.5 0 0 1-1.44 1.07H3a1.5 1.5 0 0 1-1.45-1.9l1.1-3.9A1.5 1.5 0 0 1 3.6 7z" /></svg>',
  close:
    '<svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round"><path d="M4 4l8 8M12 4l-8 8" /></svg>',
  newFile:
    '<svg viewBox="0 0 16 16" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" stroke-linejoin="round"><path d="M9 2H4.5A1.5 1.5 0 0 0 3 3.5v9A1.5 1.5 0 0 0 4.5 14h7a1.5 1.5 0 0 0 1.5-1.5V6z" /><path d="M9 2v4h4M8 8.5v4M6 10.5h4" /></svg>',
  newFolder:
    '<svg viewBox="0 0 16 16" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" stroke-linejoin="round"><path d="M1.8 4A1.3 1.3 0 0 1 3.1 2.7h2.7l1.4 1.5h5.7A1.3 1.3 0 0 1 14.2 5.5v6.8A1.3 1.3 0 0 1 12.9 13.6H3.1a1.3 1.3 0 0 1-1.3-1.3z" /><path d="M8 7.5v3.6M6.2 9.3h3.6" /></svg>',
  refresh:
    '<svg viewBox="0 0 16 16" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" stroke-linejoin="round"><path d="M13 8a5 5 0 1 1-1.4-3.5" /><path d="M13 2.5v3h-3" /></svg>',
  collapseAll:
    '<svg viewBox="0 0 16 16" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" stroke-linejoin="round"><path d="M4 6l4-4 4 4M4 10l4 4 4-4" /></svg>',
  file:
    '<svg viewBox="0 0 16 16" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" stroke-linejoin="round"><path d="M9 1.8H4.5A1.3 1.3 0 0 0 3.2 3.1v9.8a1.3 1.3 0 0 0 1.3 1.3h7a1.3 1.3 0 0 0 1.3-1.3V5.2z" /><path d="M9 1.8v3.4h3.8" /></svg>',
  error:
    '<svg viewBox="0 0 16 16" width="14" height="14" fill="currentColor"><path fill-rule="evenodd" d="M8 1a7 7 0 1 0 0 14A7 7 0 0 0 8 1zm0 1.5a5.5 5.5 0 1 1 0 11 5.5 5.5 0 0 1 0-11zM5.7 4.6 4.6 5.7 6.9 8l-2.3 2.3 1.1 1.1L8 9.1l2.3 2.3 1.1-1.1L9.1 8l2.3-2.3-1.1-1.1L8 6.9z" /></svg>',
  warning:
    '<svg viewBox="0 0 16 16" width="14" height="14" fill="currentColor"><path fill-rule="evenodd" d="M8 1.4 15.1 14H.9L8 1.4zm0 2.4L3 12.9h10L8 3.8zM7.3 6.1h1.4v3.7H7.3V6.1zm0 4.6h1.4v1.4H7.3V10.7z" /></svg>',
  info:
    '<svg viewBox="0 0 16 16" width="14" height="14" fill="currentColor"><path fill-rule="evenodd" d="M8 1a7 7 0 1 0 0 14A7 7 0 0 0 8 1zm0 1.5a5.5 5.5 0 1 1 0 11 5.5 5.5 0 0 1 0-11zM7.2 7h1.5v4.2H7.2V7zm0-2.3h1.5v1.4H7.2V4.7z" /></svg>',
  hint:
    '<svg viewBox="0 0 16 16" width="14" height="14" fill="currentColor"><circle cx="8" cy="8" r="3.2" /></svg>',
  newWindow:
    '<svg viewBox="0 0 16 16" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" stroke-linejoin="round"><rect x="1.8" y="2.8" width="12.4" height="10.4" rx="1.3" /><path d="M1.8 5.6h12.4M8 7.7v3.6M6.2 9.5h3.6" /></svg>',
  save:
    '<svg viewBox="0 0 16 16" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" stroke-linejoin="round"><path d="M3 2.2h8l2.8 2.8V13a.8.8 0 0 1-.8.8H3a.8.8 0 0 1-.8-.8V3a.8.8 0 0 1 .8-.8z" /><path d="M4.8 2.4v3.2h5V2.4M4.6 13.6V9.4h6.8v4.2" /></svg>',
  workspace:
    '<svg viewBox="0 0 16 16" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" stroke-linejoin="round"><rect x="2" y="2" width="5" height="5" rx="1" /><rect x="9" y="2" width="5" height="5" rx="1" /><rect x="2" y="9" width="5" height="5" rx="1" /><path d="M11.5 9v5M9 11.5h5" /></svg>',
  check:
    '<svg viewBox="0 0 16 16" width="12" height="12" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M3 8.4l3.3 3.3L13 4.6" /></svg>',
  plus:
    '<svg viewBox="0 0 16 16" width="13" height="13" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"><path d="M8 3v10M3 8h10" /></svg>',
  minus:
    '<svg viewBox="0 0 16 16" width="13" height="13" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"><path d="M3 8h10" /></svg>',
  undo:
    '<svg viewBox="0 0 16 16" width="13" height="13" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"><path d="M3 7.2a5.3 5.3 0 1 1 1.6 4.5" /><path d="M3 3v4.2h4.2" /></svg>',
  replace:
    '<svg viewBox="0 0 16 16" width="13" height="13" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"><path d="M2.8 5.6h10.4M10.2 2.8l2.8 2.8-2.8 2.8" /><path d="M13.2 10.4H2.8M5.8 7.6l-2.8 2.8 2.8 2.8" /></svg>',
  dot:
    '<svg viewBox="0 0 16 16" width="10" height="10" fill="currentColor"><circle cx="8" cy="8" r="4" /></svg>',
  branch:
    '<svg viewBox="0 0 16 16" width="13" height="13" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round"><circle cx="4.5" cy="3.5" r="1.6" /><circle cx="4.5" cy="12.5" r="1.6" /><circle cx="11.5" cy="6" r="1.6" /><path d="M4.5 5.1v5.8M11.5 7.6c0 2.2-2.8 2.6-5.5 2.9" /></svg>',
  rename:
    '<svg viewBox="0 0 16 16" width="13" height="13" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" stroke-linejoin="round"><path d="M10.6 2.6l2.8 2.8-7.6 7.6-3.4.6.6-3.4z" /><path d="M9.2 4l2.8 2.8" /></svg>',
  trash:
    '<svg viewBox="0 0 16 16" width="13" height="13" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" stroke-linejoin="round"><path d="M2.8 4.4h10.4M6.2 4.4V2.8h3.6v1.6" /><path d="M4 4.4l.6 8.6a1 1 0 0 0 1 .9h4.8a1 1 0 0 0 1-.9l.6-8.6M6.6 7v4.4M9.4 7v4.4" /></svg>',
  copy:
    '<svg viewBox="0 0 16 16" width="13" height="13" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" stroke-linejoin="round"><rect x="5.4" y="5.4" width="8" height="8" rx="1.2" /><path d="M10.6 5.4V3.8a1.2 1.2 0 0 0-1.2-1.2H3.8a1.2 1.2 0 0 0-1.2 1.2v5.6a1.2 1.2 0 0 0 1.2 1.2h1.6" /></svg>',
  diffMultiple:
    '<svg viewBox="0 0 16 16" width="13" height="13" fill="none" stroke="currentColor" stroke-width="1.2" stroke-linecap="round" stroke-linejoin="round"><rect x="1.6" y="2.6" width="8.2" height="10.8" rx="1.2" /><path d="M3.6 5.4h4.2M3.6 8h4.2M3.6 10.6h2.6" /><path d="M11.6 4.6h1.6a1.2 1.2 0 0 1 1.2 1.2v6.4a1.2 1.2 0 0 1-1.2 1.2H8.8" /></svg>',
  tag:
    '<svg viewBox="0 0 16 16" width="11" height="11" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"><path d="M2 2.4h5.2l6.6 6.6a1.1 1.1 0 0 1 0 1.6l-4.2 4.2a1.1 1.1 0 0 1-1.6 0L1.4 8.2V3a.6.6 0 0 1 .6-.6z" /><circle cx="5" cy="5" r="1" fill="currentColor" stroke="none" /></svg>',
  head:
    '<svg viewBox="0 0 16 16" width="11" height="11" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round"><circle cx="8" cy="8" r="5.4" /><circle cx="8" cy="8" r="1.6" fill="currentColor" stroke="none" /><path d="M8 0.8v3M8 12.2v3M0.8 8h3M12.2 8h3" /></svg>',
  terminal:
    '<svg viewBox="0 0 16 16" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" stroke-linejoin="round"><rect x="1.8" y="2.6" width="12.4" height="10.8" rx="1.4" /><path d="M4.4 6.2l2 1.8-2 1.8M8 10h3.4" /></svg>',
} as const;


// vscode seti file icons, generated offline in seti-icons.ts
export function fileIcon(name: string): string {
  return setiFileIcon(name);
}
