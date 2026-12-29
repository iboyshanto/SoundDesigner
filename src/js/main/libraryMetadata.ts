import { isCloudSound } from "./cloudLibrary";
import { fs, path } from "../lib/cep/node";
import { csi } from "../lib/utils/bolt";
import { normalizeDialogPath } from "./library";
import type { LabelColor, LibraryFolder, LibraryTreeNode, SoundFile } from "./types";
import { platform } from "../platform/client";
import { nativePathKey } from "../platform/nativePaths";

type SoundMetadata = {
  favoriteCollection?: string;
  cloudSound?: Omit<SoundFile, "waveform">;
  labelColor?: LabelColor;
  favorite?: boolean;
  waveformFingerprint?: string;
  // New saves are base64 bytes (0-255); older documents hold number[].
  waveform?: number[] | string;
  duration?: number;
};

type FolderMetadata = {
  labelColor?: LabelColor;
  pinned?: boolean;
};

type MetadataDocument = {
  collections?: FavoriteCollection[];
  version: 1;
  sounds: Record<string, SoundMetadata>;
  folders: Record<string, FolderMetadata>;
  updatedAt: number;
};

export type FavoriteCollection = { id: string; name: string; parentId: string };
export const loadFavoriteCollections = (): FavoriteCollection[] => {
  const list = loadDocument().collections;
  return Array.isArray(list) ? list.filter(item => item && typeof item.id === "string" && typeof item.name === "string" && typeof item.parentId === "string") : [];
};
export const saveFavoriteCollections = (collections: FavoriteCollection[]) => {
  loadDocument().collections = collections;
  scheduleSave();
};
export const loadCloudFavorites = (): SoundFile[] => Object.values(loadDocument().sounds)
  .filter(item => item.favorite && item.cloudSound)
  .map(item => ({ ...item.cloudSound!, favorite: true, favoriteCollection: item.favoriteCollection || "", waveform: new Float32Array(0), waveformReal: false }));

const STORAGE_DIRECTORY = "SoundDesigner";
const STORAGE_FILE = "library-metadata.json";
const BROWSER_KEY = "sounddesigner.library-metadata.v1";
const LEGACY_KEY = "sounddesigner.resolve.library-metadata.v1";
const MIGRATION_KEY = "sounddesigner.resolve.library-metadata-migrated.v1";
const EMPTY_DOCUMENT = (): MetadataDocument => ({ version: 1, sounds: {}, folders: {}, updatedAt: 0 });
let documentCache: MetadataDocument | null = null;
let saveTimer = 0;
let metadataDirty = false;
let metadataRevision = 0;
let savingRevision: number | null = null;
let legacyDocument: MetadataDocument | null = null;
let portableMetadataSignature: string | undefined;
// Last portable document read or saved; passed as base so other windows' edits survive our saves.
let portableBase: unknown = undefined;

const nativeKey = (nativePath: string) => {
  const normalized = normalizeDialogPath(nativePath);
  return nativePathKey(normalized, Boolean(path && path.sep === "\\") || /^[A-Za-z]:[\\/]|^\\\\/.test(normalized));
};

const soundKey = (sound: Pick<SoundFile, "path" | "source" | "sourceId" | "id">) =>
  isCloudSound(sound)
    ? `source:${sound.source}:${sound.sourceId || sound.id}`
    : sound.path ? `file:${nativeKey(sound.path)}` : `source:${sound.source || "local"}:${sound.sourceId || sound.id}`;

const waveformFingerprint = (sound: Pick<SoundFile, "path" | "size" | "modifiedAt">) =>
  `${nativeKey(sound.path)}:${Number(sound.size) || 0}:${Number(sound.modifiedAt) || 0}`;

const metadataPath = () => {
  if (!window.cep || !fs || !path || typeof csi.getSystemPath !== "function") return "";
  try {
    const userData = csi.getSystemPath("userData");
    return userData ? path.join(userData, STORAGE_DIRECTORY, STORAGE_FILE) : "";
  } catch (_error) {
    return "";
  }
};

const sanitizeDocument = (value: unknown): MetadataDocument => {
  if (!value || typeof value !== "object") return EMPTY_DOCUMENT();
  const candidate = value as Partial<MetadataDocument>;
  const sounds: Record<string, SoundMetadata> = {};
  for (const [key, entry] of Object.entries(candidate.sounds || {})) {
    const canonical = key.startsWith("file:") ? `file:${nativeKey(key.slice(5))}`
      : /^(scorpion|freesound):/.test(key) ? `source:${key}` : key;
    sounds[canonical] = { ...sounds[canonical], ...entry, ...(canonical !== key ? candidate.sounds?.[canonical] : {}) };
    if (sounds[canonical].waveformFingerprint) sounds[canonical].waveformFingerprint = sounds[canonical].waveformFingerprint!.normalize("NFC");
  }
  return {
    version: 1,
    sounds,
    folders: candidate.folders && typeof candidate.folders === "object"
      ? Object.fromEntries(Object.entries(candidate.folders).map(([key, entry]) => [nativeKey(key), entry])) : {},
    collections: candidate.collections,
    updatedAt: Number(candidate.updatedAt) || 0,
  };
};

const loadDocument = () => {
  if (documentCache) return documentCache;
  const filePath = metadataPath();
  try {
    if (filePath && typeof fs.existsSync === "function" && fs.existsSync(filePath)) {
      documentCache = sanitizeDocument(JSON.parse(fs.readFileSync(filePath, "utf8")));
      return documentCache;
    }
  } catch (_error) {}
  try {
    documentCache = sanitizeDocument(JSON.parse(localStorage.getItem(BROWSER_KEY) || "null"));
  } catch (_error) {
    documentCache = EMPTY_DOCUMENT();
  }
  if (platform().mode === "resolve") {
    try {
      if (!localStorage.getItem(MIGRATION_KEY) && localStorage.getItem(LEGACY_KEY)) {
        legacyDocument = sanitizeDocument(JSON.parse(localStorage.getItem(LEGACY_KEY)!));
        documentCache = {
          ...documentCache,
          sounds: { ...legacyDocument.sounds, ...documentCache.sounds },
          folders: { ...legacyDocument.folders, ...documentCache.folders },
          collections: documentCache.collections || legacyDocument.collections,
        };
      }
    } catch (_error) { /* Keep malformed legacy data untouched. */ }
  }
  return documentCache;
};

export const flushLibraryMetadata = () => {
  if (saveTimer) window.clearTimeout(saveTimer);
  saveTimer = 0;
  if (!documentCache || !metadataDirty) return;
  if (savingRevision === metadataRevision) return;
  metadataDirty = false;
  documentCache.updatedAt = Date.now();
  const serialized = JSON.stringify(documentCache);
  if (platform().capabilities.nativeStorage) {
    metadataDirty = true;
    const revision = metadataRevision;
    savingRevision = revision;
    // Snapshot edits before the asynchronous storage service can observe newer ones.
    const snapshot = JSON.parse(serialized);
    void platform().storage.saveLibraryMetadata(snapshot, portableBase).then(result => {
      if (savingRevision === revision) savingRevision = null;
      if (result.ok) portableBase = snapshot;
      if (revision === metadataRevision) metadataDirty = !result.ok;
    }, () => {
      if (savingRevision === revision) savingRevision = null;
      if (revision === metadataRevision) metadataDirty = true;
    });
  }
  const filePath = metadataPath();
  if (filePath && typeof fs.writeFileSync === "function") {
    const directory = path.dirname(filePath);
    const temporary = `${filePath}.${Date.now()}-${Math.random().toString(16).slice(2)}.tmp`;
    try {
      if (!fs.existsSync(directory)) fs.mkdirSync(directory);
      fs.writeFileSync(temporary, serialized, "utf8");
      fs.renameSync(temporary, filePath);
      return;
    } catch (_error) {
      try { if (fs.existsSync(temporary)) fs.unlinkSync(temporary); } catch (_cleanupError) {}
    }
  }
  try { localStorage.setItem(BROWSER_KEY, serialized); } catch (_error) {}
};

export const loadPortableLibraryMetadata = async () => {
  if (!platform().capabilities.nativeStorage || metadataDirty) return false;
  const local = loadDocument();
  const revision = metadataRevision;
  const result = await platform().storage.getLibraryMetadata();
  if (!result.ok || metadataDirty || revision !== metadataRevision) return false;
  const signature = result.data ?? "";
  if (signature === portableMetadataSignature && !legacyDocument) return false;
  const stored = result.data ? JSON.parse(result.data) as Partial<MetadataDocument> | null : null;
  if (stored) {
    const portable = sanitizeDocument(stored);
    if (legacyDocument) {
      portable.sounds = { ...legacyDocument.sounds, ...portable.sounds };
      portable.folders = { ...legacyDocument.folders, ...portable.folders };
      portable.collections = [...new Map([...(legacyDocument.collections || []), ...(portable.collections || [])].map(item => [item.id, item])).values()];
    }
    for (const [key, entry] of Object.entries(local.sounds)) {
      if (!entry.waveform?.length) continue;
      portable.sounds[key] = { ...portable.sounds[key], waveform: entry.waveform, waveformFingerprint: entry.waveformFingerprint, duration: entry.duration };
    }
    documentCache = portable;
    portableBase = stored;
  }
  const rawSounds = stored?.sounds || {};
  if (!stored || legacyDocument || Object.keys(rawSounds).some(key => /^(scorpion|freesound):/.test(key))) {
    const snapshot = JSON.parse(JSON.stringify(documentCache!));
    const saved = await platform().storage.saveLibraryMetadata(snapshot, stored ?? undefined);
    if (!saved.ok) return false;
    portableBase = snapshot;
    if (legacyDocument) {
      try { localStorage.setItem(MIGRATION_KEY, "true"); } catch (_error) {}
      legacyDocument = null;
    }
  }
  if (metadataDirty || revision !== metadataRevision) return false;
  try { localStorage.setItem(BROWSER_KEY, JSON.stringify(documentCache)); } catch (_error) {}
  portableMetadataSignature = signature;
  return true;
};

const EDIT_SAVE_MS = 700;
// Each save rewrites the whole document. Waveforms arrive about once per second and can be made again, so they are saved in groups.
const WAVEFORM_SAVE_MS = 15_000;
let saveDue = 0;

const scheduleSave = (delay = EDIT_SAVE_MS) => {
  portableMetadataSignature = undefined;
  metadataDirty = true;
  metadataRevision += 1;
  const due = Date.now() + delay;
  // A later waveform must not push back the save of an edit that is already waiting.
  if (saveTimer && saveDue <= due && delay > EDIT_SAVE_MS) return;
  if (saveTimer) window.clearTimeout(saveTimer);
  saveDue = due;
  saveTimer = window.setTimeout(flushLibraryMetadata, delay);
};

const hydrateNode = (node: LibraryTreeNode): LibraryTreeNode => {
  const stored = loadDocument().folders[nativeKey(node.path)];
  return {
    ...node,
    labelColor: stored ? stored.labelColor : node.labelColor,
    pinned: stored ? stored.pinned === true : node.pinned,
    children: node.children.map(hydrateNode),
  };
};

const decodeWaveform = (value: SoundMetadata["waveform"]): ArrayLike<number> => {
  if (Array.isArray(value)) return value;
  if (typeof value !== "string") return [];
  try {
    return Array.from(atob(value), (character) => character.charCodeAt(0) / 255);
  } catch (_error) {
    return [];
  }
};

export const hydrateLibraryMetadata = (folders: LibraryFolder[], sounds: SoundFile[]) => ({
  folders: folders.map((folder) => ({ ...folder, tree: hydrateNode(folder.tree) })),
  sounds: sounds.map((sound) => {
    const stored = loadDocument().sounds[soundKey(sound)];
    const analyzed = Boolean(stored?.waveform?.length) && stored!.waveformFingerprint === waveformFingerprint(sound);
    const levels = analyzed ? decodeWaveform(stored!.waveform) : [];
    const cachedWaveform = levels.length > 1 ? Float32Array.from(levels, (value) => Math.max(0, Math.min(1, Number(value) || 0))) : null;
    return {
      ...sound,
      duration: sound.duration > 0 ? sound.duration : analyzed && Number(stored!.duration) > 0 ? Number(stored!.duration) : sound.duration,
      favorite: typeof stored?.favorite === "boolean" ? stored.favorite : sound.favorite,
      favoriteCollection: stored?.favoriteCollection || "",
      labelColor: stored ? stored.labelColor : sound.labelColor,
      waveform: cachedWaveform || sound.waveform,
      waveformReal: Boolean(cachedWaveform) || sound.waveformReal === true,
    };
  }),
});

export const saveSoundMetadata = (
  sound: SoundFile,
  patch: { labelColor?: LabelColor; favorite?: boolean; favoriteCollection?: string; waveform?: Float32Array; duration?: number; clearLabel?: boolean },
) => {
  const cache = loadDocument();
  const key = soundKey(sound);
  const current = cache.sounds[key] || {};
  if (patch.clearLabel) delete current.labelColor;
  else if (patch.labelColor) current.labelColor = patch.labelColor;
  if (typeof patch.favorite === "boolean") current.favorite = patch.favorite;
  if (typeof patch.favoriteCollection === "string") current.favoriteCollection = patch.favoriteCollection;
  if (isCloudSound(sound) && current.favorite) {
    const { waveform, ...snapshot } = sound;
    current.cloudSound = snapshot;
  }
  if (patch.waveform && sound.path) {
    current.waveformFingerprint = waveformFingerprint(sound);
    const bytes = Uint8Array.from(patch.waveform, (value) => Math.round(Math.max(0, Math.min(1, value)) * 255));
    current.waveform = btoa(String.fromCharCode(...bytes));
    if (Number(patch.duration) > 0) current.duration = patch.duration;
    else delete current.duration;
  }
  cache.sounds[key] = current;
  scheduleSave(Object.keys(patch).every((field) => field === "waveform" || field === "duration") ? WAVEFORM_SAVE_MS : EDIT_SAVE_MS);
};

export const saveFolderMetadata = (
  folderPath: string,
  patch: { labelColor?: LabelColor; pinned?: boolean; clearLabel?: boolean },
) => {
  const cache = loadDocument();
  const key = nativeKey(folderPath);
  const current = cache.folders[key] || {};
  if (patch.clearLabel) delete current.labelColor;
  else if (patch.labelColor) current.labelColor = patch.labelColor;
  if (typeof patch.pinned === "boolean") current.pinned = patch.pinned;
  cache.folders[key] = current;
  scheduleSave();
};
