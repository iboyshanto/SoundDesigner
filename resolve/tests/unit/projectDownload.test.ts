import { afterAll, afterEach, expect, spyOn, test } from "bun:test";
import https from "node:https";
import fs from "node:fs";
import path from "node:path";
import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";

(globalThis as unknown as { window: unknown }).window = { cep: {} };
let body = Buffer.alloc(0);
let declaredLength = 0;
let abort = false;
// lib/cep/node requires the same https module, whichever test file loads it first.
const get = spyOn(https, "get").mockImplementation(((_url: string, _options: unknown, callback: (response: unknown) => void) => {
    const request = Object.assign(new EventEmitter(), { abort: () => undefined, setTimeout: () => undefined });
    const response = Object.assign(new PassThrough(), { statusCode: 200, headers: { "content-length": String(declaredLength) } });
    queueMicrotask(() => {
      callback(response);
      response.write(body);
      if (abort) response.emit("aborted");
      response.end();
    });
    return request;
}) as never);
afterAll(() => get.mockRestore());
const { downloadFile } = await import("../../../src/js/main/projectAudio");

const roots: string[] = [];
afterEach(async () => Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true }))));

for (const [name, setup] of [
  ["a body shorter than Content-Length", () => { body = Buffer.alloc(60, 1); declaredLength = 100; abort = false; }],
  ["an aborted response", () => { body = Buffer.alloc(60, 1); declaredLength = 0; abort = true; }],
] as const) {
  test(`${name} never leaves a file under the final name`, async () => {
    const root = await mkdtemp(path.join(tmpdir(), "sounddesigner-download-"));
    roots.push(root);
    setup();
    const destination = path.join(root, "sound.mp3");
    await expect(downloadFile("https://cdn.freesound.org/x.mp3", destination)).rejects.toThrow("interrupted");
    expect(await readdir(root)).toEqual([]);
  });
}

test("a complete body is kept", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "sounddesigner-download-"));
  roots.push(root);
  body = Buffer.alloc(100, 1); declaredLength = 100; abort = false;
  const destination = path.join(root, "sound.mp3");
  await downloadFile("https://cdn.freesound.org/x.mp3", destination);
  expect(fs.statSync(destination).size).toBe(100);
});
