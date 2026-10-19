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
