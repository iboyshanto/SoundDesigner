import { afterEach, expect, test } from "bun:test";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { createMediaResponse } from "../../src/main/uiProtocol";

const roots: string[] = [];
afterEach(async () => { await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true }))); });

test("streams the entire audio tail with bounded chunks and accurate range headers", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "sounddesigner-media-"));
  roots.push(root);
  const file = path.join(root, "long.wav");
  const bytes = Uint8Array.from({ length: 3 * 1024 * 1024 + 99 }, (_, index) => index % 251);
  await writeFile(file, bytes);
  for (const [range, start, end] of [["bytes=0-", 0, bytes.length - 1], ["bytes=201-499", 201, 499], ["bytes=-100", bytes.length - 100, bytes.length - 1], [null, 0, bytes.length - 1]] as const) {
    const response = createMediaResponse(new Request("https://media.test/long.wav", { headers: range ? { range } : {} }), file, bytes.length, "audio/wav");
    expect(response.status).toBe(range ? 206 : 200);
    expect(response.headers.get("content-length")).toBe(String(end - start + 1));
    expect(response.headers.get("content-range")).toBe(range ? `bytes ${start}-${end}/${bytes.length}` : null);
    const reader = response.body!.getReader();
    let position = start;
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      expect(value.length).toBeLessThanOrEqual(64 * 1024);
      expect(value).toEqual(bytes.subarray(position, position + value.length));
      position += value.length;
    }
    expect(position).toBe(end + 1);
  }
  const cancelled = createMediaResponse(new Request("https://media.test/long.wav"), file, bytes.length, "audio/wav").body!.getReader();
  await cancelled.read();
  await cancelled.cancel();
  expect((await cancelled.read()).done).toBe(true);
});

test("invalid ranges and HEAD requests do not open a media stream", async () => {
  const missing = path.resolve("nonexistent-media.wav");
  const invalid = createMediaResponse(new Request("https://media.test/x", { headers: { range: "bytes=100-" } }), missing, 100, "audio/wav");
  expect(invalid.status).toBe(416);
  expect(invalid.headers.get("content-range")).toBe("bytes */100");
  const head = createMediaResponse(new Request("https://media.test/x", { method: "HEAD", headers: { range: "bytes=20-" } }), missing, 100, "audio/wav");
  expect(head.status).toBe(206);
  expect(head.headers.get("content-length")).toBe("80");
  expect(head.body).toBeNull();
  const empty = createMediaResponse(new Request("https://media.test/x"), missing, 0, "audio/wav");
  expect(empty.headers.get("content-length")).toBe("0");
  expect(empty.body).toBeNull();
  const failed = createMediaResponse(new Request("https://media.test/x"), missing, 100, "audio/wav");
  await expect(failed.arrayBuffer()).rejects.toThrow();
});
