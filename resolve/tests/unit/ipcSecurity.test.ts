import { expect, mock, test } from "bun:test";
import { isTrustedUiSender } from "../../src/main/uiProtocol";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import os from "node:os";

const handlers = new Map<string, (...args: any[]) => any>();
const events = new Map<string, (...args: any[]) => any>();
const revealedFiles: string[] = [];
mock.module("electron", () => ({
  app: { getPath: () => "/unused-test-app-data" },
  net: {}, protocol: {}, // Bun shares this mock with legacyRuntime.test.ts and cannot add names later.
  BrowserWindow: {}, dialog: {}, shell: { showItemInFolder: (value: string) => revealedFiles.push(value) },
  nativeImage: { createFromDataURL: () => ({ resize: () => ({}) }) },
  ipcMain: { handle: (name: string, handler: any) => handlers.set(name, handler), on: (name: string, handler: any) => events.set(name, handler) },
}));
const { registerIpcHandlers } = await import("../../src/main/ipc/register");

test("all privileged IPC handlers and native drag reject untrusted frames", async () => {
  let touched = false;
  const factory = () => { touched = true; throw new Error("Privileged access"); };
  registerIpcHandlers(factory, factory, factory);
  const frame = { url: "sounddesigner://app/index.html" };
  const sender = { mainFrame: frame, isDestroyed: () => true };
  expect(isTrustedUiSender({ sender, senderFrame: frame })).toBe(true);
  const untrusted = [null, { url: "https://attacker.test/" }, { url: frame.url }, { url: "about:blank" }];
  expect(handlers.size).toBeGreaterThan(30);
  for (const senderFrame of untrusted) {
    for (const handler of handlers.values()) {
      const result = await handler({ sender, senderFrame });
      expect(result).toEqual({ ok: false, error: { code: "UNTRUSTED_SENDER", message: "Only the SoundDesigner window can perform this operation." } });
    }
    await events.get("audio:start-drag")!({ sender, senderFrame });
  }
  expect(touched).toBe(false);
  const storage = { info: { root: "test-root", manifestPath: "test-manifest" } };
  registerIpcHandlers(factory, factory, () => storage as any);
  expect(await handlers.get("storage:get-info")!({ sender, senderFrame: frame })).toEqual({ ok: true, data: storage.info });
});

test("source reveal accepts only an existing absolute audio file and retains sender validation", async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "sounddesigner-reveal-"));
  try {
    const source = path.join(directory, "source ' & $ (mix).wav");
    await writeFile(source, "RIFF");
    const folder = path.join(directory, "folder.wav");
    await mkdir(folder);
    const frame = { url: "sounddesigner://app/index.html" };
    const event = { sender: { mainFrame: frame }, senderFrame: frame };
    const factory = () => { throw new Error("Revealing a source must not touch Resolve or the library"); };
    registerIpcHandlers(factory, factory, factory);
    const reveal = handlers.get("runtime:reveal-file")!;
    const before = revealedFiles.length;
    expect(await reveal(event, source)).toEqual({ ok: true, data: { revealed: true } });
    expect(revealedFiles.slice(before)).toEqual([source]);
    for (const invalid of ["relative.wav", "https://example.com/source.wav", path.join(directory, "tool.exe"), path.join(directory, "missing.wav"), folder, null]) {
      expect((await reveal(event, invalid)).ok).toBe(false);
    }
    expect((await reveal({ ...event, senderFrame: { url: "https://attacker.test" } }, source)).ok).toBe(false);
    expect(revealedFiles.length).toBe(before + 1);
  } finally {
    expect(path.dirname(directory)).toBe(path.resolve(os.tmpdir()));
    expect(path.basename(directory).startsWith("sounddesigner-reveal-")).toBe(true);
    await rm(directory, { recursive: true, force: true });
  }
});

const trustedFrame = { url: "sounddesigner://app/index.html" };
const trustedEvent = { sender: { mainFrame: trustedFrame, isDestroyed: () => false, send: () => undefined }, senderFrame: trustedFrame };

const preparedFixture = async (contexts: string[]) => {
  const root = await mkdtemp(path.join(os.tmpdir(), "sounddesigner-ipc-"));
  const host = { getProjectContext: async () => ({ projectId: contexts.length > 1 ? contexts.shift()! : contexts[0], projectName: "Test" }) };
  const library = () => { throw new Error("Prepared audio must not touch the library"); };
  registerIpcHandlers(() => host as any, library, () => ({ root } as any));
  const { ProjectStorage } = await import("../../src/main/services/projectStorage");
  const locations = await new ProjectStorage(root).ensure({ projectId: "project-1", projectName: "Test" });
  return { root, locations };
};

test("audio:write-prepared rejects a project switch and reuses an existing prepared file", async () => {
  const { root, locations } = await preparedFixture(["project-1"]);
  try {
    const write = handlers.get("audio:write-prepared")!;
    const request = { sourceId: "source-1", displayName: "Hit.wav", kind: "processed", bytes: new Uint8Array([1, 2, 3]), projectId: "project-1" };
    const first = await write(trustedEvent, request);
    expect(first.ok).toBe(true);
    expect(path.dirname(first.data.path)).toBe(locations.processed);
    const second = await write(trustedEvent, { ...request, bytes: new Uint8Array([9]) });
    expect(second).toMatchObject({ ok: true, data: { path: first.data.path, size: 3 } });
    expect((await write(trustedEvent, { ...request, projectId: "project-2" })).error.code).toBe("CONTEXT_CHANGED");
  } finally { await rm(root, { recursive: true, force: true }); }
  const switched = await preparedFixture(["project-1", "project-2"]);
  try {
    const result = await handlers.get("audio:write-prepared")!(trustedEvent, { sourceId: "source-2", displayName: "Hit.wav", kind: "processed", bytes: new Uint8Array([1]), projectId: "project-1" });
    expect(result.error.code).toBe("CONTEXT_CHANGED");
  } finally { await rm(switched.root, { recursive: true, force: true }); }
});

test("cached Freesound and Cloud SFX downloads return the existing file without fetching", async () => {
  const { createHash } = await import("node:crypto");
  const stableId = (value: string) => createHash("sha1").update(value).digest("hex").slice(0, 16);
  const { root, locations } = await preparedFixture(["project-1"]);
  const original = globalThis.fetch;
  globalThis.fetch = (async () => { throw new Error("Cached downloads must not fetch"); }) as unknown as typeof fetch;
  try {
    const url = "https://cdn.freesound.org/previews/1/123_hq.mp3";
    const freesoundPath = path.join(locations.downloads, `${stableId(`123|${url}`)}-Rain.mp3`);
    const cloudPath = path.join(locations.downloads, `${stableId("cloud-sfx:456")}-Wind.mp3`);
    await writeFile(freesoundPath, "cached");
    await writeFile(cloudPath, "cached!");
    const freesound = await handlers.get("cloud:freesound-download")!(trustedEvent, { operationId: "op-1", url, sourceId: "123", displayName: "Rain" });
    expect(freesound).toMatchObject({ ok: true, data: { path: freesoundPath, size: 6 } });
    const cloud = await handlers.get("cloud:sfx-download")!(trustedEvent, { operationId: "op-2", sourceId: "456", displayName: "Wind" });
    expect(cloud).toMatchObject({ ok: true, data: { path: cloudPath, size: 7 } });
  } finally {
    globalThis.fetch = original;
    await rm(root, { recursive: true, force: true });
  }
});
