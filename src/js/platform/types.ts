import type { HostApp, HostProjectContext, HostResult, InsertAudioRequest, LabelColor, LibraryFolder, SoundFile } from "../main/types";
import type { SfxAnalysis, SfxChangeResult, SfxDensity, SfxItemChange, SfxMarker, SfxMarkerResult, SfxPass, SfxPlacement, SfxPlacementResult, SfxRemovalResult, SfxScope } from "../main/sfxAssistant";
import type { AiAppId, AiPlanRequest, AiProviderId, AiSettings, AiStatus, CreatedSound, EarsStatus, FoundPart } from "./aiSettings";

export type PlatformMode = "adobe" | "resolve" | "browser";

export type PlatformCapabilities = {
  nativeStorage: boolean;
  nativeLibrary: boolean;
  nativeAudioPreparation: boolean;
  nativeProjectHandoff: boolean;
  nativeDrag: boolean;
  nativeCloud: boolean;
  nativeUpdates: boolean;
  nativeSfxAssistant: boolean;
};

export type PlatformError = { code: string; message: string };
export type PlatformResult<T> = { ok: true; data: T } | { ok: false; error: PlatformError };
export type PlatformLibrarySnapshot = { folders: LibraryFolder[]; sounds: SoundFile[]; updatedAt: number };
export type PlatformPreparedAudioFile = { path: string; projectRoot: string; size: number; modifiedAt: number };
export type PlatformPreparedAudioWrite = {
  sourceId: string;
  displayName: string;
  kind: "downloads" | "converted" | "processed" | "segments";
  bytes: Uint8Array;
  projectPath: string;
  metadata?: Record<string, unknown>;
};

export type PlatformDragAudio = { path: string; sourceId: string; displayName: string; projectPath?: string };

export type AudioStorageMode = "project" | "central";
export type PlatformStorageInfo = { root: string; manifestPath: string; audioStorageMode?: AudioStorageMode };
export type PlatformPortablePreferences = {
  autoPreview: boolean;
  loop: boolean;
  localSourceEnabled: boolean;
  cloudLibraryEnabled: boolean;
  freesoundLibraryEnabled: boolean;
  freesoundSourceEnabled: boolean;
  insertionTarget: "playhead" | "selected-clip";
  conversionPolicy: "unsupported" | "always" | "never";
  normalization: "preserve" | "peak-minus-one" | "manual";
  normalizationTargetDb: number;
  freesoundLicenseFilter: "commercial" | "cc0" | "all";
  sfxLevels?: Record<string, number>;
  ai?: AiSettings;
};

export type SfxPassChange = { add?: SfxPass; remove?: string };

export type AfterEffectsAudioDragState = {
  ok: boolean;
  host: string;
  compositionId?: number;
  layerCount: number;
  message: string;
};

// Opaque payloads cross this boundary only after the native adapter validates them.
// Shared feature modules own their product-level shapes and parsing.
export interface SoundDesignerPlatform {
  mode: PlatformMode;
  host: HostApp;
  capabilities: PlatformCapabilities;
  initialize(): void;
  runtime: {
    setAlwaysOnTop?(value: boolean): Promise<PlatformResult<{ alwaysOnTop: boolean }>>;
    openExternal(url: string): Promise<PlatformResult<{ opened: true }>>;
    revealFile?(filePath: string): Promise<PlatformResult<{ revealed: true }>>;
    registerKeyEventsInterest(events: { keyCode: number; ctrlKey?: boolean; altKey?: boolean; shiftKey?: boolean; metaKey?: boolean }[]): void;
  };
  storage: {
    getFreesoundApiKey(legacyKey?: string): Promise<PlatformResult<string>>;
    saveFreesoundApiKey(value: string): Promise<PlatformResult<{ saved: true }>>;
    getInfo(): Promise<PlatformResult<PlatformStorageInfo>>;
    getPreferences(): Promise<PlatformResult<PlatformPortablePreferences | null>>;
    // base: the value last read; fields unchanged from it keep the stored (possibly newer) value.
    savePreferences(value: PlatformPortablePreferences, base?: PlatformPortablePreferences | null): Promise<PlatformResult<{ saved: true }>>;
    /** JSON text, so an unchanged document is recognized without parsing it. */
    getLibraryMetadata(): Promise<PlatformResult<string | null>>;
    saveLibraryMetadata(value: unknown, base?: unknown): Promise<PlatformResult<{ saved: true }>>;
    changeLocation(): Promise<PlatformResult<PlatformStorageInfo | null>>;
    setAudioStorageMode?(mode: AudioStorageMode): Promise<PlatformResult<PlatformStorageInfo>>;
    getProjectRoot(project: HostProjectContext): Promise<PlatformResult<string>>;
    // Oldest first. `projectPath` is the one from project.getContext().
    getSfxPasses(projectPath: string): Promise<PlatformResult<SfxPass[]>>;
    updateSfxPasses(projectPath: string, change: SfxPassChange): Promise<PlatformResult<{ saved: true }>>;
  };
  library: {
    onScanProgress?(listener: (progress: { files: number; folders: number; currentPath: string }) => void): () => void;
    /** Null when nothing changed since the snapshot with this `updatedAt`. */
    getSnapshot(known?: number): Promise<PlatformResult<PlatformLibrarySnapshot | null>>;
    addFolder(): Promise<PlatformResult<PlatformLibrarySnapshot | null>>;
    chooseFolder(): Promise<PlatformResult<string | null>>;
    rescan(folderId?: string): Promise<PlatformResult<PlatformLibrarySnapshot>>;
    removeFolder(folderId: string): Promise<PlatformResult<PlatformLibrarySnapshot>>;
    removeSound(soundId: string): Promise<PlatformResult<PlatformLibrarySnapshot>>;
    setSoundFavorite(soundId: string, favorite: boolean): Promise<PlatformResult<PlatformLibrarySnapshot>>;
    setFolderPinned(nodeId: string, pinned: boolean): Promise<PlatformResult<PlatformLibrarySnapshot>>;
    setSoundLabel(soundId: string, labelColor?: LabelColor): Promise<PlatformResult<PlatformLibrarySnapshot>>;
    setFolderLabel(nodeId: string, labelColor?: LabelColor): Promise<PlatformResult<PlatformLibrarySnapshot>>;
  };
  audio: {
    readFile(path: string): Promise<PlatformResult<Uint8Array>>;
    writePrepared(value: PlatformPreparedAudioWrite): Promise<PlatformResult<PlatformPreparedAudioFile>>;
    startDrag(value: PlatformDragAudio): Promise<PlatformResult<unknown>>;
    onDragError(listener: (error: PlatformError) => void): () => void;
  };
  project: {
    getContext(): Promise<HostProjectContext>;
  };
  handoff: {
    insertAudio(request: InsertAudioRequest): Promise<HostResult>;
    organizeAudio(request: InsertAudioRequest): Promise<HostResult>;
    getAfterEffectsDragState(request: InsertAudioRequest): Promise<AfterEffectsAudioDragState>;
  };
  cloud: {
    onDownloadProgress?(listener: (progress: { operationId: string; receivedBytes: number; totalBytes?: number; progress?: number }) => void): () => void;
    searchFreesound(value: unknown): Promise<PlatformResult<unknown>>;
    readFreesoundPreview(value: unknown): Promise<PlatformResult<Uint8Array>>;
    downloadFreesound(value: unknown): Promise<PlatformResult<PlatformPreparedAudioFile>>;
    cancel(operationId: string): Promise<PlatformResult<unknown>>;
    search(value: unknown): Promise<PlatformResult<unknown>>;
    readPreview(value: unknown): Promise<PlatformResult<Uint8Array>>;
    download(value: unknown): Promise<PlatformResult<PlatformPreparedAudioFile>>;
  };
  updates: {
    getLatestRelease(etag?: string): Promise<PlatformResult<unknown>>;
  };
  sfx: {
    analyze(scope: SfxScope, density: SfxDensity): Promise<SfxAnalysis>;
    place(compositionId: number | string, placements: SfxPlacement[]): Promise<SfxPlacementResult>;
    // Replaces the plan markers, or only reads them without `markers`; returns the keys still on the timeline.
    markers(compositionId: number | string, markers?: SfxMarker[]): Promise<SfxMarkerResult>;
    remove(pass: SfxPass): Promise<SfxRemovalResult>;
    // Changes or looks up placed sounds; what the editor changed by hand is reported and left alone.
    change(compositionId: number | string, items: SfxItemChange[]): Promise<SfxChangeResult>;
  };
  ai: {
    status(customPaths?: Partial<Record<AiAppId, string>>): Promise<PlatformResult<AiStatus>>;
    // Write-only: the panel can replace or remove a key, never read it back.
    saveKey(provider: AiProviderId, value: string): Promise<PlatformResult<{ saved: true }>>;
    plan(request: AiPlanRequest): Promise<PlatformResult<unknown>>;
    cancel(operationId: string): Promise<PlatformResult<{ cancelled: boolean }>>;
  };
  // The user's own earshot. `path` is where it is installed, or empty to look for it.
  ears: {
    status(path: string): Promise<PlatformResult<EarsStatus>>;
    rank(path: string, query: string, files: string[]): Promise<PlatformResult<Record<string, number | null>>>;
    find(path: string, query: string, file: string): Promise<PlatformResult<FoundPart | null>>;
    create(path: string, want: string): Promise<PlatformResult<CreatedSound>>;
  };
}
