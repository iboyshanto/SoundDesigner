import path from "node:path";
import { nativePathKey, pathId } from "../../../../src/js/platform/nativePaths";
import { readdir, realpath, stat } from "node:fs/promises";
import type {
  LibraryFolder,
  LibraryScanProgress,
  LibrarySnapshot,
  LibrarySound,
  LibraryTreeNode,
} from "../../shared/types";
import { ResolveHostError } from "./resolveHost";
import type { StorageService } from "./storageService";
import { AUDIO_INPUT_EXTENSIONS } from "../../shared/audioFormats";


type SoundMetadata = { favorite?: boolean; labelColor?: LibrarySound["labelColor"] };
type FolderMetadata = { pinned?: boolean; labelColor?: LibraryTreeNode["labelColor"] };
type LibraryDocument = {
  version: 1;
  snapshot: LibrarySnapshot;
  soundMetadata: Record<string, SoundMetadata>;
  folderMetadata: Record<string, FolderMetadata>;
};

type ProgressListener = (progress: LibraryScanProgress) => void;

const emptySnapshot = (): LibrarySnapshot => ({ folders: [], sounds: [], updatedAt: 0 });
const emptyDocument = (): LibraryDocument => ({
  version: 1,
  snapshot: emptySnapshot(),
  soundMetadata: {},
  folderMetadata: {},
});

const nativeKey = (value: string): string => {
  return nativePathKey(path.resolve(value), process.platform === "win32");
};

const isInside = (parent: string, child: string): boolean => {
  const relative = path.relative(nativeKey(parent), nativeKey(child));
  return Boolean(relative) && relative !== ".." && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative);
};

const SKIPPABLE_READ_ERRORS = new Set(["EPERM", "EACCES", "ENOENT"]);

const extensionFromPath = (filePath: string): string => path.extname(filePath).slice(1).toLocaleLowerCase("en-US");

const tagsForName = (name: string): string[] => name
  .toLocaleLowerCase("en-US")
  .split(/[\s_\-.]+/)
  .filter((part) => part.length > 1)
  .slice(0, 8);

const createTreeNode = (rootId: string, name: string, nodePath: string, root = false): LibraryTreeNode => ({
  id: root ? rootId : `directory-${pathId(nativeKey(nodePath))}`,
  rootId,
  name,
  path: nodePath,
  directFileCount: 0,
  totalFileCount: 0,
  children: [],
});

const finalizeTree = (node: LibraryTreeNode): number => {
  node.children.sort((first, second) => first.name.localeCompare(second.name, undefined, { sensitivity: "base" }));
  let total = node.directFileCount;
  for (const child of node.children) total += finalizeTree(child);
  node.totalFileCount = total;
  return total;
};

const findTreeNode = (nodes: LibraryTreeNode[], id: string, by: (node: LibraryTreeNode) => string = (node) => node.id): LibraryTreeNode | null => {
  for (const node of nodes) {
    if (by(node) === id) return node;
    const child = findTreeNode(node.children, id, by);
    if (child) return child;
  }
  return null;
};

const assertNotAborted = (signal: AbortSignal): void => {
  if (signal.aborted) throw new ResolveHostError("LIBRARY_SCAN_CANCELLED", "Library indexing was cancelled.");
};

export class LibraryService {
  private document: LibraryDocument = emptyDocument();
  private loaded = false;
  // The stored text this document was read from or saved as. Empty: read it again.
  private baseline = "";
  private operations: Promise<unknown> = Promise.resolve();
  private scanController: AbortController | null = null;

  constructor(private readonly storage: StorageService) {}

  private exclusive<T>(operation: () => Promise<T>): Promise<T> {
    const pending = this.operations.then(operation);
    // A failed operation may have changed the document halfway.
    this.operations = pending.catch(() => { this.baseline = ""; });
    return pending;
  }

  private async load(force = false): Promise<void> {
    if (this.loaded && !force) return;
    this.loaded = true;
    try {
      const text = await this.storage.readLibraryText();
      if (text === this.baseline) return;
      this.document = emptyDocument();
      const parsed = JSON.parse(text) as Partial<LibraryDocument> | null;
      this.baseline = text;
      if (!parsed) return;
      if (parsed.version !== 1 || !parsed.snapshot) throw new ResolveHostError("LIBRARY_INDEX_INVALID", "The SoundDesigner library index is invalid. Restore a valid backup before changing it.");
      this.document = {
        version: 1,
        snapshot: {
          folders: Array.isArray(parsed.snapshot.folders) ? parsed.snapshot.folders : [],
          sounds: Array.isArray(parsed.snapshot.sounds) ? parsed.snapshot.sounds.map(sound => ({
            ...sound, waveform: (sound as LibrarySound & { waveformReal?: boolean }).waveformReal ? sound.waveform : [],
          })) : [],
          updatedAt: Number(parsed.snapshot.updatedAt) || 0,
        },
        soundMetadata: Object.fromEntries(Object.entries(parsed.soundMetadata || {}).map(([key, entry]) => [nativeKey(key), entry])),
        folderMetadata: Object.fromEntries(Object.entries(parsed.folderMetadata || {}).map(([key, entry]) => [nativeKey(key), entry])),
      };
    } catch (error) {
      this.loaded = false;
      throw error;
    }
  }

  private async save(): Promise<void> {
    this.baseline = await this.storage.writeLibrary(this.document, this.baseline);
  }

  private hydrateMetadata(folder: LibraryFolder, sounds: LibrarySound[]): void {
    const hydrateNode = (node: LibraryTreeNode): void => {
      const metadata = this.document.folderMetadata[nativeKey(node.path)];
      node.pinned = metadata?.pinned === true;
      node.labelColor = metadata?.labelColor;
      node.children.forEach(hydrateNode);
    };
    hydrateNode(folder.tree);
    for (const sound of sounds) {
      const metadata = this.document.soundMetadata[nativeKey(sound.path)];
      sound.favorite = metadata?.favorite === true;
      sound.labelColor = metadata?.labelColor;
    }
  }

  private async scanFolder(
    folderPath: string,
    operationId: string,
    signal: AbortSignal,
    onProgress?: ProgressListener,
    previous?: { folder: LibraryFolder; sounds: LibrarySound[] },
  ): Promise<{ folder: LibraryFolder; sounds: LibrarySound[] }> {
    const rootPath = path.resolve(folderPath);
    const rootDetails = await stat(rootPath).catch(() => null);
    if (!rootDetails?.isDirectory()) {
      throw new ResolveHostError("LIBRARY_FOLDER_UNAVAILABLE", "The selected sound-library folder is unavailable.");
    }

    const rootId = `folder-${pathId(nativeKey(rootPath))}`;
    const tree = createTreeNode(rootId, path.basename(rootPath) || rootPath, rootPath, true);
    const folder: LibraryFolder = {
      id: rootId,
      name: tree.name,
      path: rootPath,
      fileCount: 0,
      indexedAt: Date.now(),
      tree,
    };
    const sounds: LibrarySound[] = [];
    const queue: Array<{ directoryPath: string; node: LibraryTreeNode }> = [{ directoryPath: rootPath, node: tree }];
    const visited = new Set<string>();
    let queueIndex = 0;
    let processedEntries = 0;

    while (queueIndex < queue.length) {
      assertNotAborted(signal);
      const current = queue[queueIndex++];
      const canonical = nativeKey(await realpath(current.directoryPath).catch(() => current.directoryPath));
      if (visited.has(canonical)) continue;
      visited.add(canonical);
      if (visited.size > 100000) {
        throw new ResolveHostError("LIBRARY_TOO_LARGE", "The library contains too many linked directories to scan safely.");
      }

      let entries;
      try {
        entries = await readdir(current.directoryPath, { withFileTypes: true });
      } catch (error) {
        if (current.node === tree || !SKIPPABLE_READ_ERRORS.has((error as NodeJS.ErrnoException)?.code || "")) {
          throw new ResolveHostError("LIBRARY_FOLDER_UNAVAILABLE", "A library folder could not be read. The previous index has been preserved; check the disk and folder permissions before rescanning.");
        }
        // Skip the unreadable subfolder but keep what it held in the previous index, so a transient error cannot prune it.
        const key = nativeKey(current.directoryPath);
        const old = previous && findTreeNode([previous.folder.tree], key, (node) => nativeKey(node.path));
        if (old) {
          const adopt = (node: LibraryTreeNode): void => { node.rootId = rootId; node.children.forEach(adopt); };
          old.children.forEach(adopt);
          current.node.children = old.children;
          current.node.directFileCount = old.directFileCount;
          for (const sound of previous!.sounds) {
            if (isInside(key, sound.path)) sounds.push({ ...sound, folderId: rootId, directoryId: sound.directoryId === old.id ? current.node.id : sound.directoryId });
          }
        }
        continue;
      }
      for (let offset = 0; offset < entries.length; offset += 8) {
        assertNotAborted(signal);
        const batch = await Promise.all(entries.slice(offset, offset + 8).map(async (entry) => ({
          entry,
          details: entry.isSymbolicLink() || (!entry.isDirectory() && !entry.isFile())
            || (entry.isFile() && AUDIO_INPUT_EXTENSIONS.has(extensionFromPath(entry.name)))
            ? await stat(path.join(current.directoryPath, entry.name)).catch(() => null) : null,
        })));
        for (const { entry, details } of batch) {
          assertNotAborted(signal);
          const entryPath = path.join(current.directoryPath, entry.name);
          let isDirectory = entry.isDirectory();
          let isFile = entry.isFile();
          if (entry.isSymbolicLink() || (!isDirectory && !isFile)) {
            isDirectory = details?.isDirectory() === true;
            isFile = details?.isFile() === true;
          }
          if (isDirectory) {
            const child = createTreeNode(rootId, entry.name, entryPath);
            current.node.children.push(child);
            queue.push({ directoryPath: entryPath, node: child });
          } else if (isFile) {
            const extension = extensionFromPath(entryPath);
            if (!AUDIO_INPUT_EXTENSIONS.has(extension)) continue;
            const name = path.basename(entry.name, path.extname(entry.name));
            const sound: LibrarySound = {
              id: `file-${pathId(nativeKey(entryPath))}`,
              folderId: rootId,
              directoryId: current.node.id,
              name,
              path: entryPath,
              extension,
              size: Number(details?.size) || 0,
              modifiedAt: Number(details?.mtimeMs) || 0,
              duration: 0,
              tags: tagsForName(name),
              waveform: [],
            };
            sounds.push(sound);
            current.node.directFileCount += 1;
          }

          processedEntries += 1;
          if (processedEntries % 192 === 0) {
            onProgress?.({
              operationId,
              files: sounds.length,
              folders: visited.size + queue.length - queueIndex,
              currentPath: current.directoryPath,
            });
            await new Promise<void>((resolve) => setImmediate(resolve));
          }
        }
      }
      onProgress?.({
        operationId,
        files: sounds.length,
        folders: visited.size + queue.length - queueIndex,
        currentPath: current.directoryPath,
      });
    }

    folder.fileCount = finalizeTree(tree);
    this.hydrateMetadata(folder, sounds);
    return { folder, sounds };
  }

  /** Null when nothing changed since the snapshot with this `updatedAt`. */
  async getSnapshot(known?: number): Promise<LibrarySnapshot | null> {
    return this.exclusive(async () => {
      await this.load(this.scanController === null);
      return known && known === this.document.snapshot.updatedAt ? null : structuredClone(this.document.snapshot);
    });
  }

  private async replaceScannedFolder(
    folderPath: string,
    operationId: string,
    signal: AbortSignal,
    onProgress?: ProgressListener,
  ): Promise<void> {
    const oldFolder = this.document.snapshot.folders.find((folder) => nativeKey(folder.path) === nativeKey(folderPath));
    const scanned = await this.scanFolder(folderPath, operationId, signal, onProgress, oldFolder && {
      folder: oldFolder,
      sounds: this.document.snapshot.sounds.filter((sound) => sound.folderId === oldFolder.id),
    });
    this.document.snapshot.folders = [
      ...this.document.snapshot.folders.filter((folder) => folder.id !== oldFolder?.id),
      scanned.folder,
    ].sort((first, second) => first.name.localeCompare(second.name, undefined, { sensitivity: "base" }));
    this.document.snapshot.sounds = [
      ...this.document.snapshot.sounds.filter((sound) => sound.folderId !== oldFolder?.id),
      ...scanned.sounds,
    ];
    this.document.snapshot.updatedAt = Date.now();
  }

  private async runScan(operation: (operationId: string, signal: AbortSignal) => Promise<void>): Promise<LibrarySnapshot> {
    this.scanController?.abort();
    const controller = new AbortController();
    this.scanController = controller;
    const operationId = `scan-${Date.now()}-${Math.round(Math.random() * 100000)}`;
    return this.exclusive(async () => {
      let previousDocument: LibraryDocument | null = null;
      try {
        await this.load(true);
        assertNotAborted(controller.signal);
        previousDocument = structuredClone(this.document);
        await operation(operationId, controller.signal);
        assertNotAborted(controller.signal);
        await this.save();
        return structuredClone(this.document.snapshot);
      } catch (error) {
        if (previousDocument) this.document = previousDocument;
        throw error;
      } finally {
        if (this.scanController === controller) this.scanController = null;
      }
    });
  }

  async addFolder(folderPath: string, onProgress?: ProgressListener): Promise<LibrarySnapshot> {
    return this.runScan(async (operationId, signal) => {
      const overlapping = this.document.snapshot.folders.find((folder) => isInside(folder.path, folderPath) || isInside(folderPath, folder.path));
      if (overlapping) {
        throw new ResolveHostError("LIBRARY_FOLDER_OVERLAP", `This folder overlaps the indexed library folder "${overlapping.name}". Remove that folder first or choose a folder outside it.`);
      }
      await this.replaceScannedFolder(folderPath, operationId, signal, onProgress);
    });
  }

  async rescan(folderId: string | undefined, onProgress?: ProgressListener): Promise<LibrarySnapshot> {
    return this.runScan(async (operationId, signal) => {
      const folders = folderId
        ? this.document.snapshot.folders.filter((folder) => folder.id === folderId)
        : [...this.document.snapshot.folders];
      if (folderId && !folders.length) throw new ResolveHostError("LIBRARY_FOLDER_UNKNOWN", "The selected library folder no longer exists.");
      let failure: unknown;
      let refreshed = 0;
      for (const folder of folders) {
        assertNotAborted(signal);
        try {
          await this.replaceScannedFolder(folder.path, operationId, signal, onProgress);
          refreshed += 1;
        } catch (error) {
          // A failed root keeps its previous entry and sounds; other roots still refresh.
          if (folderId || signal.aborted) throw error;
          failure ??= error;
          console.warn(`SoundDesigner kept the previous index for ${folder.path}`, error);
        }
      }
      if (failure && !refreshed) throw failure;
    });
  }

  async removeFolder(folderId: string): Promise<LibrarySnapshot> {
    return this.exclusive(async () => {
      await this.load(true);
      const existing = this.document.snapshot.folders.find((folder) => folder.id === folderId);
      if (!existing) throw new ResolveHostError("LIBRARY_FOLDER_UNKNOWN", "The selected library folder no longer exists.");
      this.document.snapshot.folders = this.document.snapshot.folders.filter((folder) => folder.id !== folderId);
      this.document.snapshot.sounds = this.document.snapshot.sounds.filter((sound) => sound.folderId !== folderId);
      this.document.snapshot.updatedAt = Date.now();
      await this.save();
      return structuredClone(this.document.snapshot);
    });
  }

  async removeSound(soundId: string): Promise<LibrarySnapshot> {
    return this.exclusive(async () => {
      await this.load(true);
      const sound = this.document.snapshot.sounds.find((candidate) => candidate.id === soundId);
      if (!sound) throw new ResolveHostError("LIBRARY_SOUND_UNKNOWN", "The selected sound no longer exists in the library index.");
      this.document.snapshot.sounds = this.document.snapshot.sounds.filter((candidate) => candidate !== sound);
      const folder = this.document.snapshot.folders.find((candidate) => candidate.id === sound.folderId);
      const node = folder && findTreeNode([folder.tree], sound.directoryId);
      if (folder && node) {
        node.directFileCount = Math.max(0, node.directFileCount - 1);
        folder.fileCount = finalizeTree(folder.tree);
      }
      this.document.snapshot.updatedAt = Date.now();
      await this.save();
      return structuredClone(this.document.snapshot);
    });
  }

  cancelScan(): boolean {
    if (!this.scanController) return false;
    this.scanController.abort();
    return true;
  }

  async setSoundFavorite(soundId: string, favorite: boolean): Promise<LibrarySnapshot> {
    return this.exclusive(async () => {
      await this.load(true);
      const sound = this.document.snapshot.sounds.find((candidate) => candidate.id === soundId);
      if (!sound) throw new ResolveHostError("LIBRARY_SOUND_UNKNOWN", "The selected sound no longer exists in the library index.");
      sound.favorite = favorite;
      this.document.soundMetadata[nativeKey(sound.path)] = {
        ...this.document.soundMetadata[nativeKey(sound.path)],
        favorite,
      };
      this.document.snapshot.updatedAt = Date.now();
      await this.save();
      return structuredClone(this.document.snapshot);
    });
  }

  async setFolderPinned(nodeId: string, pinned: boolean): Promise<LibrarySnapshot> {
    return this.exclusive(async () => {
      await this.load(true);
      const node = findTreeNode(this.document.snapshot.folders.map((folder) => folder.tree), nodeId);
      if (!node) throw new ResolveHostError("LIBRARY_FOLDER_UNKNOWN", "The selected library folder no longer exists.");
      node.pinned = pinned;
      this.document.folderMetadata[nativeKey(node.path)] = {
        ...this.document.folderMetadata[nativeKey(node.path)],
        pinned,
      };
      this.document.snapshot.updatedAt = Date.now();
      await this.save();
      return structuredClone(this.document.snapshot);
    });
  }

  async setSoundLabel(soundId: string, labelColor?: LibrarySound["labelColor"]): Promise<LibrarySnapshot> {
    return this.exclusive(async () => {
      await this.load(true);
      const sound = this.document.snapshot.sounds.find((candidate) => candidate.id === soundId);
      if (!sound) throw new ResolveHostError("LIBRARY_SOUND_UNKNOWN", "The selected sound no longer exists in the library index.");
      sound.labelColor = labelColor;
      this.document.soundMetadata[nativeKey(sound.path)] = {
        ...this.document.soundMetadata[nativeKey(sound.path)],
        labelColor,
      };
      this.document.snapshot.updatedAt = Date.now();
      await this.save();
      return structuredClone(this.document.snapshot);
    });
  }

  async setFolderLabel(nodeId: string, labelColor?: LibraryTreeNode["labelColor"]): Promise<LibrarySnapshot> {
    return this.exclusive(async () => {
      await this.load(true);
      const node = findTreeNode(this.document.snapshot.folders.map((folder) => folder.tree), nodeId);
      if (!node) throw new ResolveHostError("LIBRARY_FOLDER_UNKNOWN", "The selected library folder no longer exists.");
      node.labelColor = labelColor;
      this.document.folderMetadata[nativeKey(node.path)] = {
        ...this.document.folderMetadata[nativeKey(node.path)],
        labelColor,
      };
      this.document.snapshot.updatedAt = Date.now();
      await this.save();
      return structuredClone(this.document.snapshot);
    });
  }
}
