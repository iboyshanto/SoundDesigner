import { csi, evalTS, initBolt, openLinkInBrowser } from "../../lib/utils/bolt";
import { fs, path } from "../../lib/cep/node";
import { FreesoundCredentialStore } from "../../platform/credentials";
import { AiService, type AiNode } from "../../platform/ai";
import { EarsService } from "../../platform/ears";
import { chooseLibraryFolder } from "../../main/library";
import type { HostApp, HostProjectContext, HostResult, InsertAudioRequest, ScanProgress } from "../../main/types";
import type { SfxAnalysis, SfxChangeResult, SfxDensity, SfxItemChange, SfxMarker, SfxMarkerResult, SfxPass, SfxPlacement, SfxPlacementResult, SfxRemovalResult, SfxScope } from "../../main/sfxAssistant";
import type { AfterEffectsAudioDragState, PlatformResult, SoundDesignerPlatform } from "../../platform/types";
import { AdobeLibraryService } from "./library";
import { AdobeStorageService } from "./storage";
import { revealAdobeFile } from "./revealFile";

const errorMessage = (error: unknown, fallback: string): string =>
  error && typeof error === "object" && "message" in error
    ? String((error as { message: unknown }).message)
    : String(error || fallback);

const unsupported = async <T>(feature: string): Promise<PlatformResult<T>> => ({
  ok: false,
  error: { code: "UNSUPPORTED", message: `${feature} is provided by the shared Adobe feature module.` },
});

const detectAdobeHost = (): HostApp => {
  if (!window.cep) return "browser";
  const applicationId = String(csi.getApplicationID() || "").toUpperCase();
  if (applicationId.includes("PPRO")) return "premiere";
  if (applicationId.includes("AEFT")) return "aftereffects";
  return "unknown";
};

const getContext = async (): Promise<HostProjectContext> => {
  const host = detectAdobeHost();
  if (!window.cep || host === "browser") return { ok: false, host: "browser", message: "Project storage is available inside the installed Adobe panel." };
  try {
    return await evalTS("getProjectContext") as HostProjectContext;
  } catch (error) {
    return { ok: false, host, message: errorMessage(error, "The Adobe project location could not be read.") };
  }
};

const insertAudio = async (request: InsertAudioRequest): Promise<HostResult> => {
  if (!request.path) return { ok: false, message: "This sound has no local source file. Add or rescan its library folder." };
  if (!window.cep) return { ok: true, host: "browser", message: "Insert simulated in browser preview." };
  try {
    return await evalTS("insertAudioClip", request) as HostResult;
  } catch (error) {
    return { ok: false, message: errorMessage(error, "The host did not return a valid response.") };
  }
};

const organizeAudio = async (request: InsertAudioRequest): Promise<HostResult> => {
  if (!request.path || !window.cep) return { ok: false, host: "browser", message: "Host media organization is unavailable." };
  try {
    return await evalTS("organizeAudioMedia", request) as HostResult;
  } catch (error) {
    return { ok: false, message: errorMessage(error, "The host did not return a valid response.") };
  }
};

const getDragState = async (request: InsertAudioRequest): Promise<AfterEffectsAudioDragState> => {
  if (!window.cep || detectAdobeHost() !== "aftereffects") return { ok: false, host: "browser", layerCount: 0, message: "After Effects is not the active CEP host." };
  try {
    return await evalTS("getAudioDragState", request) as AfterEffectsAudioDragState;
  } catch (error) {
    return { ok: false, host: "aftereffects", layerCount: 0, message: errorMessage(error, "The active composition could not be inspected.") };
  }
};

const sfxHost = () => ["aftereffects", "premiere"].includes(detectAdobeHost());
const SFX_UNAVAILABLE = "SFX Assistant requires After Effects or Premiere Pro.";

const analyzeSfx = async (scope: SfxScope, density: SfxDensity): Promise<SfxAnalysis> => {
  const failed = (message: string): SfxAnalysis => ({ ok: false, message, compositionId: 0, compositionName: "", frameDuration: 0, analyzedLayers: 0, moments: [] });
  if (!sfxHost()) return failed(SFX_UNAVAILABLE);
  try {
    return await evalTS("analyzeSfxMoments", { scope, density }) as SfxAnalysis;
  } catch (error) {
    return failed(errorMessage(error, "SFX analysis failed."));
  }
};

// Each Adobe host uses its own ID type for the composition or sequence, passed back exactly as it was given.
const placeSfx = async (compositionId: number | string, placements: SfxPlacement[]): Promise<SfxPlacementResult> => {
  if (!sfxHost()) return { ok: false, message: SFX_UNAVAILABLE, placed: 0, items: [] };
  try {
    return await evalTS("placeSfxMoments", { compositionId: compositionId as never, placements }) as SfxPlacementResult;
  } catch (error) {
    return { ok: false, message: errorMessage(error, "SFX placement failed."), placed: 0, items: [] };
  }
};

const sfxMarkers = async (compositionId: number | string, markers?: SfxMarker[]): Promise<SfxMarkerResult> => {
  if (!sfxHost()) return { ok: false, message: SFX_UNAVAILABLE, keys: [] };
  try {
    return await evalTS("sfxMarkers", { compositionId: compositionId as never, markers }) as SfxMarkerResult;
  } catch (error) {
    return { ok: false, message: errorMessage(error, "The plan markers could not be changed."), keys: [] };
  }
};

const removeSfx = async (pass: SfxPass): Promise<SfxRemovalResult> => {
  if (!sfxHost()) return { ok: false, message: SFX_UNAVAILABLE, removed: 0 };
  try {
    return await evalTS("removeSfxItems", { compositionId: pass.compositionId, items: pass.items }) as SfxRemovalResult;
  } catch (error) {
    return { ok: false, message: errorMessage(error, "The SFX could not be removed."), removed: 0 };
  }
};

const changeSfx = async (compositionId: number | string, items: SfxItemChange[]): Promise<SfxChangeResult> => {
  if (!sfxHost()) return { ok: false, message: SFX_UNAVAILABLE, items: [] };
  try {
    return await evalTS("changeSfxItems", { compositionId: compositionId as never, items }) as SfxChangeResult;
  } catch (error) {
    return { ok: false, message: errorMessage(error, "The placed SFX could not be changed."), items: [] };
  }
};

export const createAdobePlatform = (): SoundDesignerPlatform => {
  const host = detectAdobeHost();
  const credentials = host === "browser" ? null : new FreesoundCredentialStore(fs, path.join(csi.getSystemPath("userData"), "SoundDesigner"));
  const storage = host === "browser" ? null : new AdobeStorageService(
    path.join(csi.getSystemPath("userData"), "SoundDesigner"),
    path.join(csi.getSystemPath("myDocuments"), "SoundDesigner"),
  );
  let reportScan: (progress: ScanProgress) => void = () => {};
  const library = storage ? new AdobeLibraryService(storage, (progress) => reportScan(progress)) : null;
  let aiService: AiService | null = null;
  let earsService: EarsService | null = null;
  const aiNode = (): AiNode => {
    if (host === "browser" || !window.cep_node) throw new Error("AI is available inside the installed Adobe panel.");
    // Load the process module on first use, not while the panel opens.
    const load = window.cep_node.require;
    return { childProcess: load("child_process"), fs: load("fs"), https: load("https"), os: load("os"), path: load("path"), process: window.cep_node.process };
  };
  const ai = (): AiService => aiService ||= new AiService(aiNode(), path.join(csi.getSystemPath("userData"), "SoundDesigner"));
  const ears = (): EarsService => {
    if (!earsService) {
      const service = earsService = new EarsService(aiNode(), ai());
      // A reloaded panel would leave the old process and its models in memory.
      window.addEventListener("pagehide", () => service.stop());
    }
    return earsService;
  };
  const storageResult = async <T>(operation: () => Promise<T>): Promise<PlatformResult<T>> => {
    try { return { ok: true, data: await operation() }; }
    catch (error) { return { ok: false, error: { code: error && typeof error === "object" && "code" in error ? String((error as { code: unknown }).code) : "STORAGE_ERROR", message: errorMessage(error, "Storage operation failed.") } }; }
  };
  const readyStorage = async () => {
    if (!storage) throw new Error("Portable storage is available inside the installed Adobe panel.");
    return storage.initialize();
  };
  return {
    mode: host === "browser" ? "browser" : "adobe",
    host,
    capabilities: {
      nativeStorage: host !== "browser",
      nativeLibrary: host !== "browser",
      nativeAudioPreparation: false,
      nativeProjectHandoff: host !== "browser",
      nativeDrag: host !== "browser",
      nativeCloud: false,
      nativeUpdates: false,
      nativeSfxAssistant: host === "aftereffects" || host === "premiere",
    },
    initialize: () => initBolt(),
    runtime: {
      openExternal: async (url) => { openLinkInBrowser(url); return { ok: true, data: { opened: true } }; },
      revealFile: host === "browser" ? undefined : revealAdobeFile,
      registerKeyEventsInterest: (events) => {
        if (window.cep) csi.registerKeyEventsInterest(JSON.stringify(events));
      },
    },
    storage: {
      getFreesoundApiKey: (legacyKey) => storageResult(async () => {
        if (!credentials) throw new Error("Shared credentials are available inside an installed host.");
        return credentials.get(legacyKey);
      }),
      saveFreesoundApiKey: (value) => storageResult(async () => {
        if (!credentials) throw new Error("Shared credentials are available inside an installed host.");
        await credentials.save(value);
        return { saved: true as const };
      }),
      getInfo: () => storageResult(async () => { await readyStorage(); return storage!.info; }),
      getPreferences: () => storageResult(async () => { await readyStorage(); return storage!.getPreferences(); }),
      savePreferences: (value, base) => storageResult(async () => { await readyStorage(); await storage!.savePreferences(value, base); return { saved: true as const }; }),
      getLibraryMetadata: () => storageResult(async () => { await readyStorage(); return storage!.getLibraryMetadata(); }),
      saveLibraryMetadata: (value, base) => storageResult(async () => { await readyStorage(); await storage!.saveLibraryMetadata(value, base); return { saved: true as const }; }),
      changeLocation: () => storageResult(async () => storage ? storage.changeLocation() : null),
      setAudioStorageMode: (mode) => storageResult(async () => { await readyStorage(); return storage!.setAudioStorageMode(mode); }),
      getProjectRoot: (project) => storageResult(async () => { await readyStorage(); return storage!.getProjectRoot(project); }),
      getSfxPasses: (projectPath) => storageResult(async () => { await readyStorage(); return storage!.getSfxPasses(projectPath); }),
      updateSfxPasses: (projectPath, change) => storageResult(async () => { await readyStorage(); await storage!.updateSfxPasses(projectPath, change); return { saved: true as const }; }),
    },
    library: {
      onScanProgress: (listener) => {
        reportScan = listener;
        return () => { reportScan = () => {}; };
      },
      getSnapshot: (known) => storageResult(async () => { await readyStorage(); return library!.getSnapshot(known); }),
      addFolder: () => storageResult(async () => { await readyStorage(); return library!.addFolder(); }),
      chooseFolder: () => storageResult(async () => { await readyStorage(); return chooseLibraryFolder(); }),
      rescan: (folderId) => storageResult(async () => { await readyStorage(); return library!.rescan(folderId); }),
      removeFolder: (folderId) => storageResult(async () => { await readyStorage(); return library!.removeFolder(folderId); }),
      removeSound: (soundId) => storageResult(async () => { await readyStorage(); return library!.removeSound(soundId); }),
      setSoundFavorite: (soundId, favorite) => storageResult(async () => { await readyStorage(); return library!.setSoundFavorite(soundId, favorite); }),
      setFolderPinned: (nodeId, pinned) => storageResult(async () => { await readyStorage(); return library!.setFolderPinned(nodeId, pinned); }),
      setSoundLabel: (soundId, labelColor) => storageResult(async () => { await readyStorage(); return library!.setSoundLabel(soundId, labelColor); }),
      setFolderLabel: (nodeId, labelColor) => storageResult(async () => { await readyStorage(); return library!.setFolderLabel(nodeId, labelColor); }),
    },
    audio: { readFile: () => unsupported("Audio reads"), writePrepared: () => unsupported("Audio preparation"), startDrag: () => unsupported("Native drag"), onDragError: () => () => undefined },
    project: { getContext },
    handoff: { insertAudio, organizeAudio, getAfterEffectsDragState: getDragState },
    cloud: { searchFreesound: () => unsupported("Freesound search"), readFreesoundPreview: () => unsupported("Freesound preview"), downloadFreesound: () => unsupported("Freesound download"), cancel: () => unsupported("Cloud cancellation"), search: () => unsupported("Cloud search"), readPreview: () => unsupported("Cloud preview"), download: () => unsupported("Cloud download") },
    updates: { getLatestRelease: () => unsupported("Native updates") },
    sfx: { analyze: analyzeSfx, place: placeSfx, markers: sfxMarkers, remove: removeSfx, change: changeSfx },
    ai: {
      status: (customPaths) => storageResult(() => ai().status(customPaths)),
      saveKey: (provider, value) => storageResult(async () => { await ai().saveKey(provider, value); return { saved: true as const }; }),
      plan: (request) => storageResult(() => ai().plan(request)),
      cancel: (operationId) => storageResult(async () => ({ cancelled: ai().cancel(operationId) })),
    },
    ears: {
      status: (location) => storageResult(() => ears().status(location)),
      rank: (location, query, files) => storageResult(() => ears().rank(location, query, files)),
      find: (location, query, file) => storageResult(() => ears().find(location, query, file)),
      create: (location, want) => storageResult(() => ears().create(location, want)),
    },
  };
};
