// Resolve 18 hosts plugins in Electron 8/9 (Node 12), which lacks these globals and protocol.handle.
// Newer hosts already have all of them, so nothing here replaces a native implementation.
// shortcut: covers only what the main process uses; extend it when new code needs more.
import { net, protocol } from "electron";
import { EventEmitter } from "node:events";
import { PassThrough, Readable } from "node:stream";
import { deserialize, serialize } from "node:v8";

class LegacyAbortController {
  readonly signal = Object.assign(new EventEmitter().setMaxListeners(0), { aborted: false });
  abort(): void {
    if (this.signal.aborted) return;
    this.signal.aborted = true;
    this.signal.emit("abort");
  }
}

type Source = { pull(controller: unknown): Promise<void>; cancel?(): void };

class LegacyReadableStream {
  private readonly chunks: Uint8Array[] = [];
  private done = false;
  private failure: { error: unknown } | null = null;
  constructor(private readonly source: Source) {}

  getReader() {
    return { read: () => this.read(), cancel: () => this.cancel() };
  }

  async cancel(): Promise<void> {
    this.done = true;
    this.chunks.length = 0;
    this.source.cancel?.();
  }

  private async read(): Promise<{ done: boolean; value?: Uint8Array }> {
    while (!this.chunks.length && !this.done && !this.failure) {
      await this.source.pull({
        enqueue: (chunk: Uint8Array) => { this.chunks.push(chunk); },
        close: () => { this.done = true; },
        error: (error: unknown) => { this.failure = { error }; },
      });
    }
    if (this.failure) throw this.failure.error;
    return this.chunks.length ? { done: false, value: this.chunks.shift() } : { done: true };
  }
}

class LegacyHeaders {
  private readonly values: Record<string, string> = {};
  constructor(values: Record<string, string | string[]> = {}) {
    for (const [name, value] of Object.entries(values)) this.values[name.toLowerCase()] = Array.isArray(value) ? value.join(", ") : value;
  }
  get(name: string): string | null { return this.values[name.toLowerCase()] ?? null; }
  toJSON(): Record<string, string> { return { ...this.values }; }
}

class LegacyResponse {
  readonly status: number;
  readonly ok: boolean;
  readonly headers: LegacyHeaders;
  readonly body: LegacyReadableStream | null;
  constructor(body: string | Uint8Array | LegacyReadableStream | null, init: { status?: number; headers?: Record<string, string | string[]> } = {}) {
    this.status = init.status ?? 200;
    this.ok = this.status >= 200 && this.status < 300;
    this.headers = new LegacyHeaders(init.headers);
    this.body = body === null || body instanceof LegacyReadableStream ? body : streamOf(Readable.from([Buffer.from(body as Uint8Array)]));
  }

  async arrayBuffer(): Promise<ArrayBuffer> {
    const chunks: Uint8Array[] = [];
    const reader = this.body?.getReader();
    for (let part = await reader?.read(); part && !part.done; part = await reader!.read()) chunks.push(part.value!);
    return new Uint8Array(Buffer.concat(chunks)).buffer;
  }
}

const streamOf = (source: Readable, onCancel?: () => void): LegacyReadableStream => {
  const iterator = source[Symbol.asyncIterator]();
  return new LegacyReadableStream({
    async pull(controller: any) {
      const chunk = await iterator.next();
      if (chunk.done) controller.close();
      else controller.enqueue(chunk.value);
    },
    cancel() { source.destroy(); onCancel?.(); },
  });
};

type LegacyRequestInit = { headers?: Record<string, string>; redirect?: "follow" | "error" | "manual"; signal?: LegacyAbortController["signal"] };

// Electron's network stack keeps the system proxy and certificate store, like fetch in newer hosts.
const legacyFetch = (url: string, { headers = {}, redirect = "follow", signal }: LegacyRequestInit = {}): Promise<LegacyResponse> =>
  new Promise((resolve, reject) => {
    if (signal?.aborted) { reject(new Error("The request was aborted.")); return; }
    const request = net.request({ url, redirect: "manual" });
    const body = new PassThrough();
    const fail = (error: Error): void => {
      signal?.removeListener("abort", abort);
      reject(error);
      body.destroy(error);
    };
    const abort = (): void => { fail(new Error("The request was aborted.")); request.abort(); };
    // A destroyed body reports through its reader; without a listener Node would treat it as uncaught.
    body.on("error", () => undefined);
    signal?.on("abort", abort);
    for (const [name, value] of Object.entries(headers)) request.setHeader(name, value);
    request.on("redirect", (status: number, _method: string, location: string, responseHeaders: Record<string, string[]>) => {
      if (redirect === "follow") { request.followRedirect(); return; }
      if (redirect === "error") { fail(new Error("The request was redirected.")); return; }
      signal?.removeListener("abort", abort);
      resolve(new LegacyResponse(null, { status, headers: { ...responseHeaders, location } }));
    });
    request.on("response", (response: any) => {
      response.on("data", (chunk: Buffer) => body.write(chunk));
      response.on("end", () => { signal?.removeListener("abort", abort); body.end(); });
      response.on("aborted", () => fail(new Error("The connection was closed.")));
      response.on("error", fail);
      resolve(new LegacyResponse(streamOf(body, () => request.abort()), { status: response.statusCode, headers: response.headers }));
    });
    request.on("error", fail);
    request.end();
  });

// Old Chromium refuses to play <audio> from streamed responses but plays and seeks files. Only the undocumented
// registerProtocol can answer one scheme with both; it exists in Electron 8/9 and those versions no longer change.
const legacyHandle = (scheme: string, handler: (request: unknown) => Promise<LegacyResponse & { filePath?: string }>): void => {
  protocol.registerProtocol(scheme, async (request: any, callback: (type: "file" | "stream", response: unknown) => void) => {
    const response = await handler({ url: request.url, method: request.method, headers: new LegacyHeaders(request.headers) });
    const reader = response.body?.getReader();
    if (response.ok && response.filePath) {
      void reader?.cancel();
      callback("file", { path: response.filePath });
      return;
    }
    const data = new Readable({
      read() {
        if (!reader) { this.push(null); return; }
        reader.read().then(({ done, value }) => this.push(done ? null : Buffer.from(value!)), (error) => this.destroy(error));
      },
      destroy(error, done) {
        void reader?.cancel();
        done(error);
      },
    });
    callback("stream", { statusCode: response.status, headers: response.headers.toJSON(), data });
  });
};

const globals = globalThis as Record<string, unknown>;
globals.AbortController ??= LegacyAbortController;
globals.ReadableStream ??= LegacyReadableStream;
globals.Response ??= LegacyResponse;
globals.fetch ??= legacyFetch;
globals.structuredClone ??= (value: unknown) => deserialize(serialize(value));
if (!protocol.handle) protocol.handle = legacyHandle;
