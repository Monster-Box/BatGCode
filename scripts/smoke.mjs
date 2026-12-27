import { spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import electronPath from 'electron';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const port = 9333;
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'batgcode-smoke-'));
const demo = path.join(tmpRoot, 'demo');
await fs.mkdir(path.join(demo, 'src'), { recursive: true });
await fs.writeFile(
  path.join(demo, 'hello.ts'),
  'export function greet(name: string): string {\n  return `hello ${name}`;\n}\n',
);
await fs.writeFile(path.join(demo, 'README.md'), '# demo\n\nsmoke test\n');
await fs.writeFile(path.join(demo, 'src', 'data.json'), '{\n  "ok": true\n}\n');
await fs.writeFile(path.join(demo, 'bin.dat'), Buffer.from([0, 1, 2, 3, 4]));

let logs = '';
const child = spawn(
  electronPath,
  ['.', `--remote-debugging-port=${port}`, '--remote-allow-origins=*', demo],
  { cwd: root, stdio: ['ignore', 'pipe', 'pipe'] },
);
child.stdout.on('data', (d) => {
  logs += d.toString();
});
child.stderr.on('data', (d) => {
  logs += d.toString();
});

class Cdp {
  constructor(url) {
    this.url = url;
    this.nextId = 0;
    this.pending = new Map();
  }

  async connect() {
    this.ws = new WebSocket(this.url);
    await new Promise((resolve, reject) => {
      this.ws.addEventListener('open', resolve, { once: true });
      this.ws.addEventListener('error', () => reject(new Error('ws connect failed')), {
        once: true,
      });
    });
    this.ws.addEventListener('message', (event) => {
      const msg = JSON.parse(event.data);
      if (msg.id && this.pending.has(msg.id)) {
        const handlers = this.pending.get(msg.id);
        this.pending.delete(msg.id);
        if (msg.error) {
          handlers.reject(new Error(msg.error.message));
        } else {
          handlers.resolve(msg.result);
        }
      }
    });
  }

  send(method, params = {}) {
    const id = ++this.nextId;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }

  async evaluate(expression) {
    const res = await this.send('Runtime.evaluate', {
      expression,
      awaitPromise: true,
      returnByValue: true,
    });
    if (res.exceptionDetails) {
      const desc =
        res.exceptionDetails.exception?.description ?? res.exceptionDetails.text;
      throw new Error(`evaluate failed: ${desc}`);
    }
    return res.result?.value;
  }

  close() {
    try {
      this.ws.close();
    } catch {
      // ignore
    }
  }
}

async function waitForPageTarget() {
  for (let i = 0; i < 150; i++) {
    try {
      const res = await fetch(`http://127.0.0.1:${port}/json/list`);
      const targets = await res.json();
      const page = targets.find(
        (t) => t.type === 'page' && (t.url.includes('index.html') || t.url.startsWith('file:')),
      );
      if (page) {
        return page;
      }
    } catch {
      // devtools endpoint not ready yet
    }
    await sleep(200);
  }
  throw new Error('CDP page target not found');
}

const results = [];
const cdpRef = { current: null };
let failed = false;

async function check(name, fn) {
  try {
    const detail = await fn();
    results.push({ name, ok: true, detail });
    console.log(`PASS ${name}${detail !== undefined ? ` -> ${JSON.stringify(detail)}` : ''}`);
  } catch (err) {
    failed = true;
    results.push({ name, ok: false, detail: err.message });
    console.log(`FAIL ${name} -> ${err.message}`);
  }
}

function assert(cond, message) {
  if (!cond) {
    throw new Error(message);
  }
}

try {
  const target = await waitForPageTarget();
  const cdp = new Cdp(target.webSocketDebuggerUrl);
  cdpRef.current = cdp;
  await cdp.connect();

  await cdp.send('Runtime.enable');
  await cdp.send('Page.enable');

  // wait until renderer boot finished
  let ready = false;
  for (let i = 0; i < 100; i++) {
    try {
      const ok = await cdp.evaluate(
        'typeof window.__batgcode !== "undefined" && !!window.__batgcode.getWorkspace()',
      );
      if (ok) {
        ready = true;
        break;
      }
    } catch {
      // page still loading
    }
    await sleep(200);
  }
  assert(ready, 'renderer did not become ready');

  await check('workspace opened from argv', async () => {
    const ws = await cdp.evaluate('window.__batgcode.getWorkspace()');
    assert(ws && ws.name === 'demo', `unexpected workspace: ${JSON.stringify(ws)}`);
    return ws.root;
  });

  await check('tree lists workspace files', async () => {
    const names = await cdp.evaluate(
      'Array.from(document.querySelectorAll(".tree-row .tree-name")).map((el) => el.textContent)',
    );
    for (const expected of ['hello.ts', 'README.md', 'src', 'bin.dat']) {
      assert(names.includes(expected), `missing ${expected} in ${JSON.stringify(names)}`);
    }
    return names;
  });

  await check('click tree row opens file in monaco', async () => {
    await cdp.evaluate(`(() => {
      const rows = Array.from(document.querySelectorAll('.tree-row'));
      const row = rows.find((r) => r.querySelector('.tree-name').textContent === 'hello.ts');
      row.click();
      return true;
    })()`);
    await sleep(800);
    const tabs = await cdp.evaluate('window.__batgcode.getOpenTabs()');
    assert(tabs.length === 1 && tabs[0].name === 'hello.ts' && tabs[0].active, `tabs: ${JSON.stringify(tabs)}`);
    const state = await cdp.evaluate(`({
      editors: document.querySelectorAll('.monaco-editor').length,
      text: document.querySelector('.editor-host .view-lines')?.textContent ?? '',
      lang: document.getElementById('status-language')?.textContent,
      eol: document.getElementById('status-eol')?.textContent,
    })`);
    assert(state.editors > 0, 'monaco editor not mounted');
    assert(state.text.includes('greet'), `monaco text missing content: ${state.text}`);
    assert(state.lang === 'TypeScript', `unexpected language: ${state.lang}`);
    assert(state.eol === 'LF', `unexpected eol: ${state.eol}`);
    return state;
  });

  await check('type into monaco marks tab dirty', async () => {
    await cdp.evaluate(`(() => {
      const ta = document.querySelector('.editor-host textarea.inputarea');
      ta.focus();
      return true;
    })()`);
    await cdp.send('Input.insertText', { text: '// smoke edit\n' });
    await sleep(500);
    const info = await cdp.evaluate(`({
      content: window.__batgcode.getActiveContent(),
      dirty: window.__batgcode.getOpenTabs()[0].dirty,
      tabDirtyClass: document.querySelector('.tab').classList.contains('dirty'),
      title: document.title,
    })`);
    assert(info.content.startsWith('// smoke edit'), `content not edited: ${info.content}`);
    assert(info.dirty === true, 'tab not marked dirty');
    assert(info.tabDirtyClass === true, 'dirty css class missing');
    assert(info.title.startsWith('● '), `title: ${info.title}`);
    return info.title;
  });

  await check('ctrl+s saves to disk', async () => {
    const keyParams = {
      modifiers: 2,
      key: 's',
      code: 'KeyS',
      windowsVirtualKeyCode: 83,
      nativeVirtualKeyCode: 83,
    };
    await cdp.send('Input.dispatchKeyEvent', { type: 'rawKeyDown', ...keyParams });
    await cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', ...keyParams });
    await sleep(800);
    const disk = await fs.readFile(path.join(demo, 'hello.ts'), 'utf8');
    assert(disk.startsWith('// smoke edit'), `disk content: ${disk.slice(0, 40)}`);
    const dirty = await cdp.evaluate('window.__batgcode.getOpenTabs()[0].dirty');
    assert(dirty === false, 'tab still dirty after save');
    return 'saved';
  });

  await check('binary file is rejected with toast', async () => {
    const wsRoot = await cdp.evaluate('window.__batgcode.getWorkspace().root');
    await cdp.evaluate(`window.__batgcode.openFile(${JSON.stringify(path.join(wsRoot, 'bin.dat'))})`);
    await sleep(500);
    const info = await cdp.evaluate(`({
      tabs: window.__batgcode.getOpenTabs().length,
      toast: document.getElementById('toast').hidden ? '' : document.getElementById('toast').textContent,
    })`);
    assert(info.tabs === 1, `binary file was opened: ${JSON.stringify(info)}`);
    assert(info.toast.includes('二进制'), `unexpected toast: ${info.toast}`);
    return info.toast;
  });

  await check('screenshot captured', async () => {
    const shot = await cdp.send('Page.captureScreenshot', { format: 'png' });
    const shotPath = path.join(root, 'scripts', '.smoke-shot.png');
    await fs.writeFile(shotPath, Buffer.from(shot.data, 'base64'));
    return shotPath;
  });

  await check('closing dirty tab pops unsaved dialog', async () => {
    await cdp.send('Input.insertText', { text: 'x' });
    await sleep(300);
    await cdp.evaluate(`window.__batgcode.closeActive()`);
    await sleep(400);
    const modal = await cdp.evaluate(`({
      hidden: document.getElementById('modal-backdrop').hidden,
      title: document.querySelector('.modal-title')?.textContent ?? '',
    })`);
    assert(!modal.hidden && modal.title.includes('hello.ts'), `modal: ${JSON.stringify(modal)}`);
    // cancel so tab stays open
    await cdp.evaluate(`Array.from(document.querySelectorAll('.modal-actions .btn')).find((b) => b.textContent === '取消').click()`);
    await sleep(300);
    const tabs = await cdp.evaluate('window.__batgcode.getOpenTabs().length');
    assert(tabs === 1, 'tab should remain open after cancel');
    return modal.title;
  });
} catch (err) {
  failed = true;
  console.error('SMOKE ERROR:', err.message);
} finally {
  cdpRef.current?.close();
  child.kill();
  await sleep(400);
  if (failed) {
    console.error('--- electron logs ---');
    console.error(logs.slice(-4000));
  }
  await fs.rm(demo, { recursive: true, force: true }).catch(() => {});
}

console.log(`\n${failed ? 'SMOKE FAILED' : 'SMOKE PASSED'} (${results.filter((r) => r.ok).length}/${results.length})`);
process.exit(failed ? 1 : 0);
