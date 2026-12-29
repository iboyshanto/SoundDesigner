import { isStorageLockOwnerAlive } from "./storageLock";
import { backupDue, expiredBackups, manifestBackups } from "./storageBackups";
import { parseSfxPass, type SfxPass } from "../../shared/sfx";

// Shared by the Adobe panel (CEP Node) and the Resolve main process; each passes its own fs/path.
type Fs = typeof import("fs");
type Path = typeof import("path");

export type Manifest = {
  version: 2;
  createdAt: string;
  updatedAt: string;
  library?: unknown;
  preferences?: unknown;
  libraryMetadata?: unknown;
  collections?: unknown;
  hostPreferences: { adobe?: unknown; resolve?: unknown };
  projects: Record<string, unknown>;
  migrations: Record<string, unknown>;
};

export const MANIFEST = "sounddesigner.json";
const LOCK = ".sounddesigner.lock";
const LOCK_STALE_MS = 30_000;
const LOCK_ATTEMPTS = 60;
const MAX_SFX_PASSES = 20;
const pid = () => typeof process !== "undefined" ? process.pid : 0;

export const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

export const emptyManifest = (): Manifest => {
  const now = new Date().toISOString();
  return { version: 2, createdAt: now, updatedAt: now, hostPreferences: {}, projects: {}, migrations: {} };
};

export const parseManifest = (value: unknown): Manifest => {
  if (!isObject(value) || (value.version !== 1 && value.version !== 2) || typeof value.createdAt !== "string") throw new Error("Unsupported manifest");
  return {
    ...value,
    version: 2,
    createdAt: value.createdAt,
    updatedAt: typeof value.updatedAt === "string" ? value.updatedAt : value.createdAt,
    hostPreferences: isObject(value.hostPreferences) ? value.hostPreferences : {},
    projects: isObject(value.projects) ? value.projects : {},
    migrations: isObject(value.migrations) ? value.migrations : {},
  } as Manifest;
};

const same = (first: unknown, second: unknown) => first === second || (typeof first === "object" || typeof second === "object") && JSON.stringify(first) === JSON.stringify(second);
/** Undefined for a missing part. */
export const parsePart = <T>(text: string | undefined): T | undefined => text === undefined ? undefined : JSON.parse(text) as T;

// Three-way merge: keep `stored` wherever the writer left `base` unchanged, so a window holding
// older data cannot overwrite another window's newer edits. Depth counts object levels merged key by key.
export const mergeChanges = (stored: unknown, value: unknown, base: unknown, depth: number): unknown => {
  if (depth <= 0 || !isObject(value) || !isObject(base) || !isObject(stored)) return same(value, base) ? stored : value;
  const merged: Record<string, unknown> = { ...stored };
  for (const key of new Set([...Object.keys(value), ...Object.keys(base)])) {
    const next = mergeChanges(stored[key], value[key], base[key], depth - 1);
    if (next === undefined) delete merged[key];
    else merged[key] = next;
  }
  return merged;
};

const sfxPasses = (projects: Record<string, unknown>, projectId: string): SfxPass[] => {
  const project = Object.prototype.hasOwnProperty.call(projects, projectId) ? projects[projectId] : null;
  const passes = isObject(project) && Array.isArray(project.sfxPasses) ? project.sfxPasses : [];
  return passes.flatMap((pass) => parseSfxPass(pass) ?? []);
};

class CorruptManifest extends Error {}

export class ManifestStore {
  private writes: Promise<void> = Promise.resolve();
  // The manifest as JSON text per top-level key, valid while the file on disk is still the one it was read from.
  // Text cannot be changed by a caller, and an unchanged part is neither parsed nor serialized again.
  private cache: { stamp: string; parts: Map<string, string> } | null = null;

  constructor(
    private readonly fs: Fs,
    private readonly path: Path,
    readonly directory: string,
    private readonly host: string,
    private readonly fail: (code: string, message: string) => Error = (_code, message) => new Error(message),
  ) {}

  get manifestPath(): string {
    return this.path.join(this.directory, MANIFEST);
  }

  get pending(): Promise<void> {
    return this.writes;
  }

  // Read without the lock. Only a manifest that is missing or does not parse is repaired, and only under the lock;
  // a passing I/O error (EBUSY, EMFILE) is thrown instead of rolling the file back to an older backup.
  async read(directory = this.directory, restore = true): Promise<Manifest> {
    try { return this.parse(directory); }
    catch (error) {
      if (!(error instanceof CorruptManifest)) throw error;
      return restore ? this.withLock(async () => this.readLocked(directory, true)) : this.readLocked(directory, false);
    }
  }

  // Caller must hold the lock when restore is true.
  readLocked(directory = this.directory, restore = true): Manifest {
    try { return this.parse(directory); }
    catch (error) {
      if (!(error instanceof CorruptManifest)) throw error;
      const backupDirectory = this.path.join(directory, "Backups");
      const backups = this.fs.existsSync(backupDirectory) ? manifestBackups(this.fs.readdirSync(backupDirectory)) : [];
      for (const backup of backups) {
        let recovered: Manifest;
        try { recovered = parseManifest(JSON.parse(this.fs.readFileSync(this.path.join(backupDirectory, backup), "utf8"))); }
        catch (_backupError) { continue; }
        if (restore) this.writeJson(this.path.join(directory, MANIFEST), recovered);
        return recovered;
      }
      throw this.fail("STORAGE_MANIFEST_INVALID", `SoundDesigner has an invalid manifest at ${this.path.join(directory, MANIFEST)} and no valid backup.`);
    }
  }

  private parse(directory: string): Manifest {
    let text: string;
    try { text = this.fs.readFileSync(this.path.join(directory, MANIFEST), "utf8"); }
    catch (error) {
      if ((error as { code?: unknown })?.code === "ENOENT") throw new CorruptManifest("Missing manifest");
      throw error;
    }
    try { return parseManifest(JSON.parse(text)); }
    catch (error) { throw new CorruptManifest(String(error)); }
  }

  private stamp(): string {
    try {
      const { mtimeMs, size, ino } = this.fs.statSync(this.manifestPath);
      return `${mtimeMs}:${size}:${ino}`;
    } catch (_error) { return ""; }
  }

  private remember(stamp: string, manifest: Manifest): Map<string, string> {
    const parts = new Map(Object.entries(manifest).flatMap(([key, value]): [string, string][] => value === undefined ? [] : [[key, JSON.stringify(value)]]));
    this.cache = { stamp, parts };
    return parts;
  }

  /** JSON text of one top-level part of the manifest. */
  async part(key: keyof Manifest): Promise<string | undefined> {
    const stamp = this.stamp();
    const parts = stamp && this.cache?.stamp === stamp ? this.cache.parts : this.remember(stamp, await this.read());
    return parts.get(key);
  }

  /** `change` reads parts as JSON text and returns the new text of the parts it replaces. */
  async update(change: (part: (key: keyof Manifest) => string | undefined) => Partial<Record<keyof Manifest, string>>): Promise<void> {
    const operation = this.writes.then(() => this.withLock(async () => {
      const stamp = this.stamp();
      const parts = stamp && this.cache?.stamp === stamp ? this.cache.parts : this.remember(stamp, this.readLocked());
      const changed = Object.entries(change((key) => parts.get(key))).filter(([key, text]) => text !== parts.get(key));
      if (!changed.length) return;
      const next = new Map([...parts, ...changed, ["updatedAt", JSON.stringify(new Date().toISOString())]]);
      this.backup();
      this.writeText(this.manifestPath, `{${Array.from(next, ([key, text]) => `${JSON.stringify(key)}:${text}`).join(",")}}\n`);
      this.cache = { stamp: this.stamp(), parts: next };
      this.pruneBackups();
    }));
    this.writes = operation.catch(() => undefined);
    await operation;
  }

  async readSfxPasses(projectId: string): Promise<SfxPass[]> {
    return sfxPasses(parsePart(await this.part("projects")) ?? {}, projectId);
  }

  async updateSfxPasses(projectId: string, change: { add?: SfxPass; remove?: string }): Promise<void> {
    await this.update((part) => {
      const projects = parsePart<Record<string, unknown>>(part("projects")) ?? {};
      const passes = sfxPasses(projects, projectId).filter((pass) => pass.id !== change.remove);
      if (change.add) passes.push(change.add);
      const project = projects[projectId];
      return { projects: JSON.stringify({ ...projects, [projectId]: { ...(isObject(project) ? project : {}), sfxPasses: passes.slice(-MAX_SFX_PASSES) } }) };
    });
  }

  async withLock<T>(operation: () => Promise<T>): Promise<T> {
    const lockPath = this.path.join(this.directory, LOCK);
    for (let attempt = 0; attempt < LOCK_ATTEMPTS; attempt += 1) {
      let descriptor: number | undefined;
      try {
        descriptor = this.fs.openSync(lockPath, "wx");
        this.fs.writeFileSync(descriptor, `${JSON.stringify({ pid: pid(), createdAt: new Date().toISOString(), host: this.host })}\n`, "utf8");
        try { return await operation(); }
        finally {
          this.fs.closeSync(descriptor);
          descriptor = undefined;
          try { this.fs.unlinkSync(lockPath); } catch (_error) {}
        }
      } catch (error) {
        if (descriptor !== undefined) try { this.fs.closeSync(descriptor); } catch (_closeError) {}
        if ((error as { code?: unknown })?.code !== "EEXIST") throw error;
        const first = this.fs.existsSync(lockPath) ? this.fs.statSync(lockPath) : null;
        let owner: string | undefined;
        try { owner = this.fs.readFileSync(lockPath, "utf8"); } catch (_error) {}
        if (first && owner !== undefined && Date.now() - first.mtimeMs > LOCK_STALE_MS && !isStorageLockOwnerAlive(owner)) {
          const second = this.fs.existsSync(lockPath) ? this.fs.statSync(lockPath) : null;
          if (second?.mtimeMs === first.mtimeMs) try { this.fs.unlinkSync(lockPath); } catch (_error) {}
          continue;
        }
        await new Promise((resolve) => setTimeout(resolve, 25 + attempt * 5));
      }
    }
    throw this.fail("STORAGE_LOCK_TIMEOUT", "SoundDesigner storage is busy in another host. Try again shortly.");
  }

  private backup(): void {
    if (!this.fs.existsSync(this.manifestPath)) return;
    const directory = this.path.join(this.directory, "Backups");
    // The user may delete Backups while the panel is open; recreate it rather than failing every save.
    this.fs.mkdirSync(directory, { recursive: true });
    const now = Date.now();
    if (!backupDue(this.fs.readdirSync(directory), now)) return;
    this.fs.copyFileSync(this.manifestPath, this.path.join(directory, `sounddesigner-${now}-${pid()}.json`), this.fs.constants.COPYFILE_EXCL);
  }

  pruneBackups(): void {
    try {
      const directory = this.path.join(this.directory, "Backups");
      const files = manifestBackups(this.fs.readdirSync(directory)).map((name) => ({ name, size: this.fs.statSync(this.path.join(directory, name)).size }));
      for (const name of expiredBackups(files)) this.fs.unlinkSync(this.path.join(directory, name));
    } catch (error) {
      console.warn("SoundDesigner could not prune old backups; cleanup will retry on the next save.", error);
    }
  }

  writeJson(filePath: string, value: unknown): void {
    this.writeText(filePath, `${JSON.stringify(value)}\n`);
  }

  private writeText(filePath: string, text: string): void {
    this.fs.mkdirSync(this.path.dirname(filePath), { recursive: true });
    const temporary = `${filePath}.tmp-${pid()}-${Date.now()}-${Math.random().toString(16).slice(2)}`;
    try {
      this.fs.writeFileSync(temporary, text, { encoding: "utf8", flag: "wx" });
      this.fs.renameSync(temporary, filePath);
    } finally { try { this.fs.unlinkSync(temporary); } catch (_error) {} }
  }
}
