import type { ChildProcessWithoutNullStreams } from 'node:child_process';

interface PendingRequest {
  resolve: (value: unknown) => void;
  reject: (error: Error) => void;
}

export interface LspHandlers {
  onNotification(method: string, params: unknown): void;
  onRequest(method: string, params: unknown): unknown;
  onClose(): void;
}

interface RpcMessage {
  id?: number;
  method?: string;
  params?: unknown;
  result?: unknown;
  error?: { code?: number; message?: string };
}

// minimal JSON-RPC framing over stdio (Content-Length headers)
export class LspClient {
  private nextId = 1;
  private readonly pending = new Map<number, PendingRequest>();
  private buffer: Buffer = Buffer.alloc(0);
  private closed = false;

  constructor(
    private readonly proc: ChildProcessWithoutNullStreams,
    private readonly handlers: LspHandlers,
  ) {
    proc.stdout.on('data', (chunk: Buffer) => this.onData(chunk));
    proc.stderr.on('data', () => {
      // gopls writes logs to stderr, ignore
    });
    proc.on('exit', () => this.handleExit());
    proc.on('error', () => this.handleExit());
  }

  private onData(chunk: Buffer): void {
    this.buffer = Buffer.concat([this.buffer, chunk]);
    for (;;) {
      const headerEnd = this.buffer.indexOf('\r\n\r\n');
      if (headerEnd < 0) {
        return;
      }
      const header = this.buffer.subarray(0, headerEnd).toString('ascii');
      const match = /Content-Length:\s*(\d+)/i.exec(header);
      if (!match) {
        this.buffer = Buffer.alloc(0);
        return;
      }
      const length = Number(match[1]);
      const bodyStart = headerEnd + 4;
      if (this.buffer.length < bodyStart + length) {
        return;
      }
      const body = this.buffer.subarray(bodyStart, bodyStart + length).toString('utf8');
      this.buffer = this.buffer.subarray(bodyStart + length);
      let message: RpcMessage;
      try {
        message = JSON.parse(body) as RpcMessage;
      } catch {
        continue;
      }
      this.dispatch(message);
    }
  }

  private dispatch(message: RpcMessage): void {
    if (message.id !== undefined && message.method === undefined) {
      const pending = this.pending.get(message.id);
      if (!pending) {
        return;
      }
      this.pending.delete(message.id);
      if (message.error) {
        pending.reject(new Error(message.error.message ?? 'lsp error'));
      } else {
        pending.resolve(message.result);
      }
      return;
    }
    if (message.id !== undefined && message.method !== undefined) {
      const id = message.id;
      const method = message.method;
      let result: unknown;
      try {
        result = this.handlers.onRequest(method, message.params);
      } catch {
        result = null;
      }
      this.write({ jsonrpc: '2.0', id, result: result ?? null });
      return;
    }
    if (message.method !== undefined) {
      this.handlers.onNotification(message.method, message.params);
    }
  }

  request<T = unknown>(method: string, params: unknown): Promise<T> {
    if (this.closed) {
      return Promise.reject(new Error('lsp connection closed'));
    }
    const id = this.nextId++;
    return new Promise<T>((resolve, reject) => {
      this.pending.set(id, { resolve: resolve as (value: unknown) => void, reject });
      this.write({ jsonrpc: '2.0', id, method, params });
    });
  }

  notify(method: string, params: unknown): void {
    if (this.closed) {
      return;
    }
    this.write({ jsonrpc: '2.0', method, params });
  }

  private write(message: unknown): void {
    if (this.closed) {
      return;
    }
    try {
      const body = Buffer.from(JSON.stringify(message), 'utf8');
      this.proc.stdin.write(`Content-Length: ${body.length}\r\n\r\n`);
      this.proc.stdin.write(body);
    } catch {
      // stream already closed
    }
  }

  private handleExit(): void {
    if (this.closed) {
      return;
    }
    this.closed = true;
    for (const pending of this.pending.values()) {
      pending.reject(new Error('lsp process exited'));
    }
    this.pending.clear();
    this.handlers.onClose();
  }

  dispose(): void {
    this.handleExit();
    try {
      this.proc.kill();
    } catch {
      // already dead
    }
  }
}
