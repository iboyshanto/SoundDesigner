import fs from "node:fs";
import path from "node:path";
import { mkdir, readFile, readdir, stat } from "node:fs/promises";
import { ResolveHostError } from "./resolveHost";
import type { SfxPassChange } from "../../shared/types";
import type { SfxPass } from "../../../../src/shared/sfx";
import { MANIFEST as manifestName, ManifestStore, emptyManifest, isObject, mergeChanges, parsePart } from "../../../../src/js/platform/manifestStore";

export type StorageInfo = {
  root: string;
  manifestPath: string;
};

export class StorageService {
  private selectedRoot = "";
  private readonly store: ManifestStore;

  constructor(
    private readonly pointerDirectory: string,
    private readonly defaultRoot: string,
    private readonly legacyPointerDirectory?: string,
  ) {
    this.store = new ManifestStore(fs, path, pointerDirectory, "resolve", (code, message) => new ResolveHostError(code, message));
  }

  get root(): string {
    if (!this.selectedRoot) throw new ResolveHostError("STORAGE_NOT_READY", "SoundDesigner storage is not initialized.");
    return this.selectedRoot;
  }

  get info(): StorageInfo {
    return { root: this.root, manifestPath: this.store.manifestPath };
  }

  private get pointerPath(): string {
    return path.join(this.pointerDirectory, "storage-location.json");
  }

  async hasConfiguredRoot(): Promise<boolean> {
    return Boolean(await this.configuredRoot(this.pointerDirectory) || await this.configuredRoot(this.legacyPointerDirectory));
  }

  private async configuredRoot(directory?: string): Promise<string | undefined> {
    if (!directory) return undefined;
    try {
      const parsed = JSON.parse(await readFile(path.join(directory, "storage-location.json"), "utf8")) as { root?: unknown };
      return typeof parsed.root === "string" && path.isAbsolute(parsed.root) ? parsed.root : undefined;
    } catch {
      return undefined;
    }
  }

  async initialize(initialRoot?: string): Promise<StorageInfo> {
    const legacyRoot = await this.configuredRoot(this.legacyPointerDirectory);
    const configuredRoot = initialRoot || await this.configuredRoot(this.pointerDirectory) || legacyRoot;
    this.selectedRoot = path.resolve(configuredRoot || this.defaultRoot);
    await this.ensureManifest();
    await this.ensureAudioRoot();
    if (this.legacyPointerDirectory && this.root === path.resolve(legacyRoot || this.defaultRoot) && await this.store.part("library") === undefined) {
      let legacy: unknown;
      try { legacy = JSON.parse(await readFile(path.join(this.legacyPointerDirectory, "library-index.json"), "utf8")); } catch { /* No legacy index. */ }
      if (isObject(legacy)) await this.store.update((part) => part("library") !== undefined ? {} : {
        library: JSON.stringify(legacy),
        migrations: JSON.stringify({ ...parsePart<object>(part("migrations")), resolveLegacyLibrary: { source: this.legacyPointerDirectory, importedAt: new Date().toISOString() } }),
      });
    }
    await this.savePointer();
    return this.info;
  }

  async hasManifest(directory: string): Promise<boolean> {
    return (await stat(path.join(directory, manifestName)).catch(() => null))?.isFile() === true;
  }

  /** The library as JSON text, so an unchanged library is recognized without parsing it. */
  async readLibraryText(): Promise<string> {
    return await this.store.part("library") ?? "null";
  }

  /** Returns the saved text, which is what `expected` must be next time. */
  async writeLibrary(value: unknown, expected?: string): Promise<string> {
    const library = JSON.stringify(value);
    await this.store.update((part) => {
      if (expected !== undefined && (part("library") ?? "null") !== expected) {
        throw new ResolveHostError("LIBRARY_CHANGED", "The sound library changed in another window. Refresh it and retry this operation.");
      }
      return { library };
    });
    return library;
  }

  async readPreferences<T>(): Promise<T | undefined> {
    return parsePart<T>(await this.store.part("preferences"));
  }

  async writePreferences(value: unknown, base?: unknown): Promise<void> {
    await this.store.update((part) => ({ preferences: JSON.stringify(mergeChanges(parsePart(part("preferences")), value, base, 1)) }));
  }

  /** JSON text; null when nothing is stored. */
  async readLibraryMetadata(): Promise<string | null> {
    return await this.store.part("libraryMetadata") ?? null;
  }

  async writeLibraryMetadata(value: unknown, base?: unknown): Promise<void> {
    await this.store.update((part) => ({ libraryMetadata: JSON.stringify(mergeChanges(parsePart(part("libraryMetadata")), value, base, 3)) }));
  }

  async readSfxPasses(projectId: string): Promise<SfxPass[]> {
    return this.store.readSfxPasses(projectId);
  }

  async updateSfxPasses(projectId: string, change: SfxPassChange): Promise<void> {
    await this.store.updateSfxPasses(projectId, change);
  }

  async changeRoot(nextRoot: string): Promise<StorageInfo> {
    if (!path.isAbsolute(nextRoot)) throw new ResolveHostError("INVALID_STORAGE_PATH", "The storage location must be an absolute folder path.");
    const resolved = path.resolve(nextRoot);
    if (resolved === this.root) return this.info;
    const relative = path.relative(this.root, resolved);
    if (relative && !relative.startsWith("..") && !path.isAbsolute(relative)) {
      throw new ResolveHostError("INVALID_STORAGE_PATH", "Choose a folder outside the current SoundDesigner storage folder.");
    }

    await this.store.pending;
    const dataRelative = path.relative(this.pointerDirectory, resolved);
    if (!dataRelative || (!dataRelative.startsWith("..") && !path.isAbsolute(dataRelative))) throw new ResolveHostError("INVALID_STORAGE_PATH", "Choose a folder outside SoundDesigner application data.");
    await mkdir(resolved, { recursive: true });
    if ((await readdir(resolved)).length && !await this.hasManifest(resolved)) throw new ResolveHostError("STORAGE_FOLDER_NOT_EMPTY", "Choose an empty folder or an existing SoundDesigner folder.");
    if (await this.hasManifest(resolved)) await this.store.read(resolved, false);

    const previousRoot = this.selectedRoot;
    this.selectedRoot = resolved;
    try {
      await this.ensureAudioRoot();
      await this.savePointer();
      return this.info;
    } catch (error) {
      this.selectedRoot = previousRoot;
      throw error;
    }
  }

  private async savePointer(): Promise<void> {
    await mkdir(this.pointerDirectory, { recursive: true });
    await this.store.withLock(async () => this.store.writeJson(this.pointerPath, { version: 1, root: this.root }));
  }

  private async ensureManifest(): Promise<void> {
    await mkdir(this.pointerDirectory, { recursive: true });
    await mkdir(path.join(this.pointerDirectory, "Backups"), { recursive: true });
    await this.store.withLock(async () => {
      const existing = await stat(this.info.manifestPath).catch(() => null);
      if (existing?.isFile()) {
        const manifest = this.store.readLocked();
        const raw = JSON.parse(await readFile(this.info.manifestPath, "utf8")) as Record<string, unknown>;
        if (raw.version !== 2) this.store.writeJson(this.info.manifestPath, manifest);
        this.store.pruneBackups();
        return;
      }
      const manifest = emptyManifest();
      const previousPath = path.join(this.root, manifestName);
      if (previousPath !== this.info.manifestPath && await this.hasManifest(this.root)) {
        this.store.writeJson(this.info.manifestPath, this.store.readLocked(this.root, false));
        this.store.pruneBackups();
        return;
      }
      try {
        const legacy = JSON.parse(await readFile(path.join(this.pointerDirectory, "library-index.json"), "utf8"));
        if (isObject(legacy)) manifest.library = legacy;
      } catch {
        // No legacy library index to import.
      }
      this.store.writeJson(this.info.manifestPath, manifest);
      this.store.pruneBackups();
    });
  }

  private async ensureAudioRoot(): Promise<void> {
    await mkdir(this.root, { recursive: true });
    if (!await this.hasManifest(this.root)) this.store.writeJson(path.join(this.root, manifestName), emptyManifest());
  }
}
