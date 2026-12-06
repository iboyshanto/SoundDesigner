import { crypto, fs, path } from "../../lib/cep/node";
import { nativePathKey } from "../../platform/nativePaths";
import { MANIFEST, ManifestStore, emptyManifest, isObject, mergeChanges } from "../../platform/manifestStore";
import { normalizeDialogPath } from "../../main/library";
import { safeName } from "../../main/projectAudio";
import type { HostProjectContext } from "../../main/types";
import type { AudioStorageMode, PlatformPortablePreferences, PlatformStorageInfo } from "../../platform/types";

const DIRECTORIES = ["Downloads", "Converted", "Processed", "Segments", "Waveforms", "Metadata", "Temp"];
const cleanName = (value: string) => safeName(value, "Adobe Project");

export class AdobeStorageService {
  private root = "";
  private audioStorageMode: AudioStorageMode = "project";
  private manifestReady: Promise<void> | null = null;
  private readonly store: ManifestStore;

  constructor(private readonly pointerDirectory: string, private readonly defaultRoot: string) {
    this.store = new ManifestStore(fs, path, pointerDirectory, "adobe");
  }

  get info(): PlatformStorageInfo {
    return { root: this.root, manifestPath: this.store.manifestPath, audioStorageMode: this.audioStorageMode };
  }

  async initialize(): Promise<PlatformStorageInfo> {
    const pointer = this.readJson(path.join(this.pointerDirectory, "storage-location.json"));
    this.root = isObject(pointer) && typeof pointer.root === "string" && path.isAbsolute(pointer.root) ? path.resolve(pointer.root) : "";
    const audioSettings = this.readJson(path.join(this.pointerDirectory, "adobe-audio-storage.json"));
    this.audioStorageMode = isObject(audioSettings) && audioSettings.version === 2 && audioSettings.mode === "central" ? "central" : "project";
    // Share first-use migration/validation; each operation still reads current shared data.
    await (this.manifestReady ??= this.ensureManifest().catch((error) => {
      this.manifestReady = null;
      throw error;
    }));
    // v1 could infer Central from Resolve's shared pointer; reset that ambiguous default once.
    if (!isObject(audioSettings) || audioSettings.version !== 2) await this.setAudioStorageMode(this.audioStorageMode);
    return this.info;
  }

  async setAudioStorageMode(mode: AudioStorageMode): Promise<PlatformStorageInfo> {
    if (mode !== "project" && mode !== "central") throw new Error("Invalid audio storage mode.");
    if (mode === "central" && !this.root) throw new Error("Choose a central audio folder first.");
    this.store.writeJson(path.join(this.pointerDirectory, "adobe-audio-storage.json"), { version: 2, mode });
    this.audioStorageMode = mode;
    return this.info;
  }

  async changeLocation(): Promise<PlatformStorageInfo | null> {
    const showDialog = window.cep.fs.showOpenDialogEx || window.cep.fs.showOpenDialog;
    const result = showDialog(false, true, "Choose or create a SoundDesigner storage folder", this.root || this.defaultRoot) as { data?: string[] };
    if (!result.data?.length) return null;
    const dialogPath = normalizeDialogPath(result.data[0]);
    if (!path.isAbsolute(dialogPath)) throw new Error("The central audio folder must be an absolute path.");
    const selected = path.resolve(dialogPath);
    if (this.root && selected === this.root) return this.info;
    if (this.root) {
      const relative = path.relative(this.root, selected);
      if (relative && !relative.startsWith("..") && !path.isAbsolute(relative)) throw new Error("Choose a folder outside the current SoundDesigner storage folder.");
    }
    const dataRelative = path.relative(this.pointerDirectory, selected);
    if (!dataRelative || (!dataRelative.startsWith("..") && !path.isAbsolute(dataRelative))) throw new Error("Choose a folder outside SoundDesigner application data.");
    fs.mkdirSync(selected, { recursive: true });
    const entries = fs.readdirSync(selected);
    const hasManifest = fs.existsSync(path.join(selected, MANIFEST));
    if (!hasManifest && entries.length) throw new Error("Choose an empty folder or an existing SoundDesigner folder.");
    await this.store.pending;
    const previous = this.root;
    this.root = selected;
    try {
      if (!hasManifest) this.store.writeJson(path.join(selected, MANIFEST), emptyManifest());
      else await this.store.read(selected, false);
      fs.mkdirSync(this.pointerDirectory, { recursive: true });
      await this.store.withLock(async () => this.store.writeJson(path.join(this.pointerDirectory, "storage-location.json"), { version: 1, root: this.root }));
      return this.info;
    } catch (error) {
      this.root = previous;
      throw error;
    }
  }

  async getPreferences(): Promise<PlatformPortablePreferences | null> {
    return ((await this.store.read()).preferences as PlatformPortablePreferences | undefined) || null;
  }

  async savePreferences(value: PlatformPortablePreferences, base?: PlatformPortablePreferences | null): Promise<void> {
    await this.store.update((manifest) => { manifest.preferences = mergeChanges(manifest.preferences, value, base, 1); });
  }

  async getLibrary<T>(): Promise<T | null> {
    return ((await this.store.read()).library as T | undefined) || null;
  }

  async saveLibrary(value: unknown, expected?: string): Promise<void> {
    await this.store.update((manifest) => {
      if (expected !== undefined && JSON.stringify(manifest.library ?? null) !== expected) {
        throw new Error("The sound library changed in another window. Refresh it and retry this operation.");
      }
      manifest.library = value;
    });
  }

  async getLibraryMetadata(): Promise<unknown | null> {
    return (await this.store.read()).libraryMetadata || null;
  }

  async saveLibraryMetadata(value: unknown, base?: unknown): Promise<void> {
    await this.store.update((manifest) => { manifest.libraryMetadata = mergeChanges(manifest.libraryMetadata, value, base, 3); });
  }

  async getProjectRoot(project: HostProjectContext): Promise<string> {
    if (!project.ok || !project.projectPath || !project.projectDirectory || !project.projectName) throw new Error(project.message || "Save the Adobe project before preparing audio.");
    if (this.audioStorageMode === "central" && !this.root) throw new Error("Choose a central audio folder in Settings before preparing audio.");
    const projectPath = nativePathKey(path.resolve(project.projectPath), path.sep === "\\");
    const normalizedPath = path.sep === "\\" ? projectPath.replace(/\\/g, "/") : projectPath;
    const projectId = crypto.createHash("sha256").update(normalizedPath).digest("hex").slice(0, 16);
    const projectRoot = this.audioStorageMode === "project"
      ? path.join(project.projectDirectory, "SoundDesigner", cleanName(project.projectName))
      : path.join(this.root, "Projects", "adobe", `${cleanName(project.projectName)}--${projectId}`);
    for (const directory of DIRECTORIES) {
      const relative = directory === "Downloads" && this.audioStorageMode === "project" ? path.join("Freesound", "Originals") : directory;
      fs.mkdirSync(path.join(projectRoot, relative), { recursive: true });
    }
    return projectRoot;
  }

  private async ensureManifest() {
    fs.mkdirSync(this.pointerDirectory, { recursive: true });
    fs.mkdirSync(path.join(this.pointerDirectory, "Backups"), { recursive: true });
    await this.store.withLock(async () => {
      if (!fs.existsSync(this.info.manifestPath)) {
        const previous = this.root && fs.existsSync(path.join(this.root, MANIFEST)) ? this.store.readLocked(this.root, false) : null;
        this.store.writeJson(this.info.manifestPath, previous || emptyManifest());
      } else this.store.readLocked();
      this.store.pruneBackups();
    });
  }

  private readJson(filePath: string): unknown {
    try { return JSON.parse(fs.readFileSync(filePath, "utf8")); } catch (_error) { return null; }
  }
}
