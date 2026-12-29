import { afterEach, expect, spyOn, test } from "bun:test";
import fs from "node:fs";
import path from "node:path";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { StorageService } from "../../src/main/services/storageService";
import { mergeChanges } from "../../../src/js/platform/manifestStore";

const roots: string[] = [];
afterEach(async () => Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true }))));
const fixture = async () => {
  const root = await mkdtemp(path.join(tmpdir(), "sounddesigner-store-"));
  roots.push(root);
  const storage = new StorageService(path.join(root, "app-data"), path.join(root, "central"));
  await storage.initialize(path.join(root, "central"));
  return { storage, pointer: path.join(root, "app-data") };
};

test("merge keeps the stored value wherever the writer left its base unchanged", () => {
  expect(mergeChanges({ a: 1, b: 9 }, { a: 2, b: 1 }, { a: 1, b: 1 }, 1)).toEqual({ a: 2, b: 9 });
  expect(mergeChanges({ a: 1 }, { a: 1 }, null, 1)).toEqual({ a: 1 });
  expect(mergeChanges({ sounds: { x: 1, y: 2 } }, { sounds: {} }, { sounds: { x: 1 } }, 2)).toEqual({ sounds: { y: 2 } });
});

test("a window holding stale metadata cannot erase another window's collection", async () => {
  const { storage } = await fixture();
  const base = { version: 1, sounds: { a: { favorite: false } }, folders: {}, collections: [] };
  await storage.writeLibraryMetadata(base);
  await storage.writeLibraryMetadata({ ...base, collections: [{ id: "c", name: "Hits", parentId: "" }] }, base);
  await storage.writeLibraryMetadata({ ...base, sounds: { a: { favorite: true } } }, base);
  // A stale window saving only a waveform for the same sound keeps the newer favorite.
  await storage.writeLibraryMetadata({ ...base, sounds: { a: { favorite: false, waveform: "AA==" } } }, base);
  expect(JSON.parse((await storage.readLibraryMetadata())!)).toMatchObject({ sounds: { a: { favorite: true, waveform: "AA==" } }, collections: [{ id: "c" }] });
});

test("a passing read error does not roll the manifest back to a backup", async () => {
  const { storage, pointer } = await fixture();
  await storage.writePreferences({ latest: true });
  const manifest = path.join(pointer, "sounddesigner.json");
  const before = await readFile(manifest, "utf8");
  // A new window has nothing in memory, so it must read the file.
  const window = new StorageService(pointer, path.join(pointer, "../central"));
  const busy = spyOn(fs, "readFileSync").mockImplementationOnce(() => { throw Object.assign(new Error("busy"), { code: "EBUSY" }); });
  try { await expect(window.readPreferences()).rejects.toThrow("busy"); } finally { busy.mockRestore(); }
  expect(await readFile(manifest, "utf8")).toBe(before);
  await writeFile(manifest, "{broken");
  expect(await storage.readPreferences()).toBeUndefined();
});

test("an unchanged manifest is read once, and another window's save is seen", async () => {
  const { storage, pointer } = await fixture();
  const other = new StorageService(pointer, path.join(pointer, "../central"));
  await storage.writeLibrary({ sounds: ["a"] });
  await other.writePreferences({ theme: 1 });
  expect(await storage.readPreferences()).toEqual({ theme: 1 });
  const reads = spyOn(fs, "readFileSync");
  try {
    expect(await storage.readLibraryText()).toBe('{"sounds":["a"]}');
    expect(await storage.readPreferences()).toEqual({ theme: 1 });
    expect(reads).not.toHaveBeenCalled();
  } finally { reads.mockRestore(); }
  await other.writePreferences({ theme: 2 });
  await storage.updateSfxPasses("p", {});
  expect(await storage.readPreferences()).toEqual({ theme: 2 });
  expect(JSON.parse(await readFile(path.join(pointer, "sounddesigner.json"), "utf8"))).toMatchObject({ version: 2, preferences: { theme: 2 }, library: { sounds: ["a"] } });
});

test("saves keep working after the Backups folder is deleted", async () => {
  const { storage, pointer } = await fixture();
  await rm(path.join(pointer, "Backups"), { recursive: true });
  await storage.writePreferences({ saved: true });
  expect(await storage.readPreferences()).toEqual({ saved: true });
});

test("SFX passes are stored per project, capped, and removed by ID", async () => {
  const { storage } = await fixture();
  const pass = (id: string) => ({ id, createdAt: "2026-12-29T00:00:00.000Z", compositionId: "timeline-1", compositionName: "Main", items: [{ id: "item-1", path: "C:/hit.wav" }] });
  await storage.updateSfxPasses("p1", { add: pass("first") });
  await storage.updateSfxPasses("p1", { add: pass("second") });
  await storage.updateSfxPasses("p2", { add: pass("other") });
  await storage.updateSfxPasses("p1", { remove: "second" });
  expect(await storage.readSfxPasses("p1")).toEqual([pass("first")]);
  expect(await storage.readSfxPasses("p2")).toHaveLength(1);
  expect(await storage.readSfxPasses("constructor")).toEqual([]);
  for (let index = 0; index < 21; index += 1) await storage.updateSfxPasses("p2", { add: pass(`pass-${index}`) });
  const kept = await storage.readSfxPasses("p2");
  expect(kept).toHaveLength(20);
  expect(kept[19].id).toBe("pass-20");
});
