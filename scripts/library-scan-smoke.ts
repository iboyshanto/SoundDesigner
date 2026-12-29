import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { tmpdir } from "node:os";
import { createRequire } from "node:module";
import { mock, spyOn } from "bun:test";

const root = fs.mkdtempSync(path.join(tmpdir(), "sounddesigner-scan-"));
(globalThis as any).window = { cep: {}, setTimeout };
(globalThis as any).require = createRequire(import.meta.url);
(globalThis as any).localStorage = { getItem: () => null, setItem: () => {} };
mock.module("../src/js/lib/utils/bolt", () => ({ csi: {} }));
const { scanFolder } = await import("../src/js/main/library");
const { AdobeLibraryService } = await import("../src/js/hosts/adobe/library");
const subfolder = path.join(root, "Nested.wav");
fs.mkdirSync(subfolder);
fs.writeFileSync(path.join(root, "Root.wav"), "123");
fs.writeFileSync(path.join(root, "Other.wav"), "1234");
fs.writeFileSync(path.join(subfolder, "Child.flac"), "12345");
for (let index = 0; index < 600; index++) fs.writeFileSync(path.join(root, `${index}.txt`), "");
fs.symlinkSync(root, path.join(subfolder, "Cycle"), process.platform === "win32" ? "junction" : "dir");
const originalStat = fs.promises.stat.bind(fs.promises);
const originalReaddir = fs.promises.readdir.bind(fs.promises);
const syncStats = spyOn(fs, "statSync");
const syncReads = spyOn(fs, "readdirSync");
const stats: string[] = [];
let activeStats = 0;
let maxActiveStats = 0;
let blockSubfolder = false;
const asyncStat = spyOn(fs.promises, "stat").mockImplementation((async (value: any, ...args: any[]) => {
  stats.push(String(value));
  activeStats++;
  maxActiveStats = Math.max(maxActiveStats, activeStats);
  try {
    await new Promise(resolve => setTimeout(resolve, String(value) === root ? 30 : 3));
    return await (originalStat as any)(value, ...args);
  } finally { activeStats--; }
}) as any);
const asyncRead = spyOn(fs.promises, "readdir").mockImplementation((async (value: any, ...args: any[]) => {
  if (blockSubfolder && path.basename(String(value)) === path.basename(subfolder)) throw new Error("Permission denied");
  return (originalReaddir as any)(value, ...args);
}) as any);
let heartbeats = 0;
const heartbeat = setInterval(() => { heartbeats++; }, 5);
try {
  const result = await scanFolder(root, "graphite");
  assert.equal(result.diagnostics.scanner, "node");
  assert.equal(result.sounds.length, 3);
  assert.equal(result.folder.tree.totalFileCount, 3);
  assert.ok(result.sounds.some(sound => sound.name === "Child" && sound.size === 5));
  assert.equal(result.folder.tree.children[0].name, "Nested.wav", "Audio-like directory names remain directories");
  assert.ok(result.diagnostics.skippedCycles > 0, "Linked-folder cycles are still stopped");
  assert.equal(stats.filter(value => value.endsWith(".txt")).length, 0, "Unrelated files need no stat calls");
  assert.equal(syncStats.mock.calls.length, 0, "Scanning never uses synchronous stat");
  assert.equal(syncReads.mock.calls.length, 0, "Scanning never uses synchronous readdir");
  assert.ok(heartbeats > 0, "The panel event loop stays available while disk operations wait");
  assert.ok(maxActiveStats > 1 && maxActiveStats <= 8, "Disk metadata reads overlap in bounded batches");
  assert.ok(result.sounds.every(sound => sound.waveform.length === 0), "Unanalyzed sounds store no random waveform data");
  let saves = 0;
  const document = { version: 1, snapshot: { folders: [result.folder], sounds: result.sounds.map((sound, index) => ({ ...sound, waveform: Array(72).fill(0.4), ...(index === 0 ? { waveformReal: true } : {}) })), updatedAt: 1 }, soundMetadata: {}, folderMetadata: {} };
  const service = new AdobeLibraryService({ getLibraryText: async () => JSON.stringify(document), saveLibrary: async (value: unknown) => { saves++; return JSON.stringify(value); } } as any);
  const compacted = (await service.getSnapshot())!;
  assert.equal(await service.getSnapshot(1), null, "An unchanged library is not sent again");
  assert.equal(compacted.sounds[0].waveform.length, 72, "Real saved peaks are retained");
  assert.ok(compacted.sounds.slice(1).every(sound => sound.waveform.length === 0), "Legacy placeholders are compacted on load");
  blockSubfolder = true;
  await assert.rejects(() => service.rescan(), /previous index has been preserved/);
  assert.equal(saves, 0, "Unreadable folders cannot overwrite the saved index");
  console.log(`Adobe scan checks passed: 600 unrelated files skipped without stat, 3 audio files, linked cycle, ${maxActiveStats} concurrent stats, async I/O, ${heartbeats} panel heartbeats, failed-rescan safety.`);
} finally {
  clearInterval(heartbeat);
  asyncStat.mockRestore();
  asyncRead.mockRestore();
  syncStats.mockRestore();
  syncReads.mockRestore();
  fs.rmSync(root, { recursive: true, force: true });
}
