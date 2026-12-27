import { app } from 'electron';
import { chmodSync, existsSync, statSync } from 'node:fs';
import path from 'node:path';

let cached: string | null | undefined;

function findInPath(name: string): string | null {
  const dirs = (process.env.PATH ?? '').split(path.delimiter).filter(Boolean);
  for (const dir of dirs) {
    const candidate = path.join(dir, name);
    try {
      if (statSync(candidate).isFile()) {
        return candidate;
      }
    } catch {
      // keep looking
    }
  }
  return null;
}

// bundled ripgrep binary, works fully offline
export function getRipgrepPath(): string | null {
  if (cached !== undefined) {
    return cached;
  }
  const name = process.platform === 'win32' ? 'rg.exe' : 'rg';
  const platformDir = `${process.platform}-${process.arch}`;
  const candidates: string[] = [];
  if (process.env.BATGCODE_RG_PATH) {
    candidates.push(process.env.BATGCODE_RG_PATH);
  }
  if (app.isPackaged) {
    candidates.push(path.join(process.resourcesPath, 'rg', name));
  } else {
    candidates.push(path.join(app.getAppPath(), 'resources', 'rg', platformDir, name));
  }
  for (const candidate of candidates) {
    try {
      if (existsSync(candidate)) {
        ensureExecutable(candidate);
        cached = candidate;
        return candidate;
      }
    } catch {
      // next candidate
    }
  }
  cached = findInPath(name);
  if (cached) {
    ensureExecutable(cached);
  }
  return cached;
}

// zip/git transfers may drop the exec bit on macOS/Linux
function ensureExecutable(file: string): void {
  if (process.platform === 'win32') {
    return;
  }
  try {
    chmodSync(file, 0o755);
  } catch {
    // read-only location, rely on existing mode
  }
}
