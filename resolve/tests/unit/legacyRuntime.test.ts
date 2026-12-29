import { expect, mock, test } from "bun:test";
import { EventEmitter } from "node:events";
import { PassThrough, Readable } from "node:stream";
import path from "node:path";
import { isTrustedUiSender } from "../../src/main/uiProtocol";

// Simulate Resolve 18's Electron 8/9 main process: no web globals and no protocol.handle.
const names = ["AbortController", "ReadableStream", "Response", "fetch", "structuredClone"] as const;
const scope = globalThis as Record<string, any>;
const originals = Object.fromEntries(names.map((name) => [name, scope[name]]));
let connect: (request: any) => void = () => undefined;
let registered: (request: any, callback: (type: string, response: any) => void) => void;
mock.module("electron", () => ({
  net: {
    request: () => Object.assign(new EventEmitter(), {
      aborted: false, followed: false,
      setHeader: () => undefined,
      followRedirect() { this.followed = true; },
      abort() { this.aborted = true; },
      end() { queueMicrotask(() => connect(this)); },
    }),
  },
  protocol: { registerProtocol: (_scheme: string, handler: typeof registered) => { registered = handler; } },
}));
for (const name of names) scope[name] = undefined;
let legacy: Record<string, any>;
try {
  await import("../../src/main/legacyRuntime");
  legacy = Object.fromEntries(names.map((name) => [name, scope[name]]));
} finally {
  for (const name of names) scope[name] = originals[name];
}

const respond = (request: any, chunks: string[], end = true) => {
  const response = Object.assign(new PassThrough(), { statusCode: 200, headers: { "Content-Length": ["6"] } });
  request.emit("response", response);
  for (const chunk of chunks) response.write(chunk);
  if (end) response.end();
};

test("fetch fallback streams a response and honours each redirect mode", async () => {
  connect = (request) => respond(request, ["abc", "def"]);
  const response = await legacy.fetch("https://example.test/");
  expect(response.ok).toBe(true);
  expect(response.headers.get("content-length")).toBe("6");
  expect(Buffer.from(await response.arrayBuffer()).toString()).toBe("abcdef");

  let last: any;
  connect = (request) => { last = request; request.emit("redirect", 302, "GET", "https://elsewhere.test/", {}); if (request.followed) respond(request, ["x"]); };
  await expect(legacy.fetch("https://example.test/", { redirect: "error" })).rejects.toThrow("redirected");
  expect(last.followed).toBe(false);
  const manual = await legacy.fetch("https://example.test/", { redirect: "manual" });
  expect([manual.status, manual.headers.get("location"), last.followed]).toEqual([302, "https://elsewhere.test/", false]);
  expect((await legacy.fetch("https://example.test/")).status).toBe(200);
});

test("aborting the fetch fallback rejects before and during the body", async () => {
  let last: any;
  connect = (request) => { last = request; };
  const before = new legacy.AbortController();
  const pending = legacy.fetch("https://example.test/", { signal: before.signal });
  before.abort();
  await expect(pending).rejects.toThrow("aborted");
  connect = (request) => { last = request; respond(request, ["abc"], false); };
  const during = new legacy.AbortController();
  const response = await legacy.fetch("https://example.test/", { signal: during.signal });
  const reader = response.body.getReader();
  expect((await reader.read()).done).toBe(false);
  const next = reader.read();
  during.abort();
  await expect(next).rejects.toThrow("aborted");
  expect(last.aborted).toBe(true);
});

test("protocol fallback streams UI responses and serves only successful media as files", async () => {
  const electron = await import("electron") as any;
  const file = path.resolve("sound.wav");
  electron.protocol.handle("sounddesigner", async ({ url }: { url: string }) => url.endsWith("media")
    ? Object.assign(new legacy.Response("audio"), { filePath: file })
    : url.endsWith("bad") ? Object.assign(new legacy.Response(null, { status: 416 }), { filePath: file })
      : new legacy.Response("page", { headers: { "content-type": "text/html" } }));
  const request = (url: string) => new Promise<[string, any]>((resolve) => registered({ url, method: "GET", headers: {} }, (type, value) => resolve([type, value])));
  expect(await request("sounddesigner://media")).toEqual(["file", { path: file }]);
  const [badType, bad] = await request("sounddesigner://bad");
  expect([badType, bad.statusCode]).toEqual(["stream", 416]);
  const [type, page] = await request("sounddesigner://page");
  expect([type, page.statusCode, page.headers["content-type"]]).toEqual(["stream", 200, "text/html"]);
  const chunks: Buffer[] = [];
  for await (const chunk of page.data as Readable) chunks.push(chunk);
  expect(Buffer.concat(chunks).toString()).toBe("page");
});

test("senders without frame objects are trusted only on the SoundDesigner page", () => {
  const sender = (url: string) => ({ sender: { getURL: () => url } });
  expect(isTrustedUiSender(sender("sounddesigner://app/index.html"))).toBe(true);
  expect(isTrustedUiSender(sender("https://attacker.test/"))).toBe(false);
  expect(isTrustedUiSender({ ...sender("sounddesigner://app/index.html"), senderFrame: null })).toBe(false);
  expect(isTrustedUiSender({})).toBe(false);
});
