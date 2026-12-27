import { isLocale, resolveLocale, type Locale } from '../shared/i18n';

function readSavedLocale(): Locale | '' {
  try {
    const raw = window.localStorage.getItem('batgcode.settings');
    if (raw) {
      const parsed = JSON.parse(raw) as { locale?: unknown };
      if (isLocale(parsed.locale)) {
        return parsed.locale;
      }
    }
  } catch {
    // ignore broken storage
  }
  return '';
}

const locale = readSavedLocale() || resolveLocale(navigator.language);
(globalThis as { _VSCODE_NLS_LANGUAGE?: string })._VSCODE_NLS_LANGUAGE =
  locale === 'zh-TW' ? 'zh-tw' : locale === 'zh-CN' ? 'zh-cn' : 'en';

// official monaco locale bundles must load before any monaco module evaluates
if (locale === 'zh-CN') {
  await import('monaco-editor/nls/lang/zh-cn');
} else if (locale === 'zh-TW') {
  await import('monaco-editor/nls/lang/zh-tw');
}

// let the static shell (titlebar / welcome page) paint before loading the heavy editor bundle
await new Promise<void>((resolve) => {
  window.requestAnimationFrame(() => window.requestAnimationFrame(() => resolve()));
});
await import('./main');
