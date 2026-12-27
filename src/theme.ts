export type ThemeMode = 'dark' | 'light' | 'system';
export type ResolvedTheme = 'dark' | 'light';

let current: ResolvedTheme = 'dark';

export function isThemeMode(value: unknown): value is ThemeMode {
  return value === 'dark' || value === 'light' || value === 'system';
}

export function resolveTheme(mode: ThemeMode): ResolvedTheme {
  if (mode === 'light' || mode === 'dark') {
    return mode;
  }
  return window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
}

export function setResolvedTheme(theme: ResolvedTheme): void {
  current = theme;
}

export function getResolvedTheme(): ResolvedTheme {
  return current;
}

export function monacoThemeId(): string {
  return current === 'light' ? 'batgcode-light' : 'batgcode-dark';
}
