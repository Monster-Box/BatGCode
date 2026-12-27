import { spawn } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import electronPath from 'electron';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const devUrl = 'http://localhost:5173';

async function buildElectron() {
  const common = {
    bundle: true,
    platform: 'node',
    format: 'cjs',
    target: 'node20',
    external: ['electron', '@lydell/node-pty'],
    sourcemap: true,
    logLevel: 'info',
    absWorkingDir: root,
  };
  await build({
    ...common,
    entryPoints: ['electron/main.ts'],
    outfile: 'dist-electron/main.cjs',
  });
  await build({
    ...common,
    entryPoints: ['electron/preload.ts'],
    outfile: 'dist-electron/preload.cjs',
  });
}

async function waitForServer(url, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(url);
      if (res.ok) {
        return true;
      }
    } catch {
      // server not ready yet
    }
    await new Promise((resolve) => setTimeout(resolve, 300));
  }
  return false;
}

await buildElectron();

const viteBin = path.join(root, 'node_modules', 'vite', 'bin', 'vite.js');
const viteProc = spawn(process.execPath, [viteBin], {
  cwd: root,
  stdio: 'inherit',
});

let electronProc = null;

function shutdown(code = 0) {
  if (electronProc && electronProc.exitCode === null) {
    electronProc.kill();
  }
  if (viteProc.exitCode === null) {
    viteProc.kill();
  }
  process.exit(code);
}

process.on('SIGINT', () => shutdown(0));
process.on('SIGTERM', () => shutdown(0));

const ready = await waitForServer(devUrl, 30000);
if (!ready) {
  console.error('[dev] vite dev server did not start in time');
  shutdown(1);
}

electronProc = spawn(electronPath, ['.', ...process.argv.slice(2)], {
  cwd: root,
  stdio: 'inherit',
  env: {
    ...process.env,
    VITE_DEV_SERVER_URL: devUrl,
  },
});

electronProc.on('exit', (code) => {
  shutdown(code ?? 0);
});
