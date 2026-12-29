import path from "node:path";
import { nativePathKey } from "../../../../src/js/platform/nativePaths";
import { open, stat } from "node:fs/promises";
import { SOUND_DESIGNER_BIN, type ImportAudioRequest, type ImportedAudio, type InsertAudioRequest, type InsertedAudio, type ResolveBin, type ResolveContext, type ResolveSfxAnalysis, type ResolveSfxChangeRequest, type ResolveSfxChangeResult, type ResolveSfxDensity, type ResolveSfxMarkersRequest, type ResolveSfxPlacementRequest, type ResolveSfxPlacementResult, type ResolveSfxRemovalRequest, type ResolveSfxScope } from "../../shared/types";
import { SFX_MAX_MOMENTS, sfxKindFromName, sfxMarkerKey, sfxMarkerName, sfxStrongest, type SfxKind, type SfxNewItem, type SfxPlacedItem } from "../../../../src/shared/sfx";
import { parseFrameRate, timecodeToFrames } from "../../shared/timecode";

type NativeProxy = any;
type SfxTrack = { index: number; mode: string; ranges: [number, number][] };

export interface WorkflowIntegrationModule {
  InitializePromise?(pluginId: string): Promise<boolean>;
  GetResolvePromise?(): Promise<NativeProxy> | NativeProxy;
  Initialize?(pluginId: string): boolean;
  GetResolve?(): NativeProxy;
  CleanUp(): boolean;
  SetAPITimeout?(seconds: number): boolean;
  GetInfo?(): { version?: string };
}

export interface ResolveHostAdapter {
  initialize(): Promise<void>;
  cleanup(): Promise<void>;
  getProjectContext(): Promise<ResolveContext>;
  ensureSoundDesignerBin(): Promise<ResolveBin>;
  selectSoundDesignerBin(): Promise<ResolveBin>;
  importPreparedAudio(request: ImportAudioRequest, forDrag?: boolean): Promise<ImportedAudio>;
  insertAtPlayhead(request: InsertAudioRequest): Promise<InsertedAudio>;
  analyzeSfx(scope: ResolveSfxScope, density: ResolveSfxDensity): Promise<ResolveSfxAnalysis>;
  placeSfx(request: ResolveSfxPlacementRequest): Promise<ResolveSfxPlacementResult>;
  sfxMarkers(request: ResolveSfxMarkersRequest): Promise<{ keys: number[] }>;
  removeSfx(request: ResolveSfxRemovalRequest): Promise<{ removed: number }>;
  changeSfx(request: ResolveSfxChangeRequest): Promise<ResolveSfxChangeResult>;
}

export class ResolveHostError extends Error {
  constructor(public readonly code: string, message: string) {
    super(message);
    this.name = "ResolveHostError";
  }
}

const normalizeNativePath = (value: string): string => {
  return nativePathKey(path.resolve(value), process.platform === "win32");
};

const clipFilePath = async (item: NativeProxy): Promise<string> => {
  const direct = await item.GetClipProperty("File Path");
  if (typeof direct === "string" && direct) return direct;
  const properties = await item.GetClipProperty();
  if (!properties || typeof properties !== "object") return "";
  const candidate = properties["File Path"] ?? properties.FilePath ?? properties.Path;
  return typeof candidate === "string" ? candidate : "";
};

// Returns the clip length in timeline frames, or null when Resolve does not report a usable duration.
const clipDurationFrames = async (item: NativeProxy, frameRate: number): Promise<number | null> => {
  const direct = await item.GetClipProperty("Duration");
  const duration = typeof direct === "string" && direct
    ? direct
    : String(((await item.GetClipProperty()) || {}).Duration || "");
  if (!duration) return null;
  let clipRate = frameRate;
  try { clipRate = parseFrameRate(await item.GetClipProperty("FPS")); } catch { /* Audio-only clips may omit FPS. */ }
  try {
    return Math.max(1, Math.ceil(timecodeToFrames(duration, clipRate) * frameRate / clipRate));
  } catch {
    return null;
  }
};

const wavDurationSamples = async (filePath: string): Promise<number> => {
  const handle = await open(filePath, "r");
  try {
    const details = await handle.stat();
    const bytes = Buffer.alloc(Math.min(details.size, 1024 * 1024));
    const { bytesRead } = await handle.read(bytes, 0, bytes.length, 0);
    if (bytesRead < 44 || bytes.toString("ascii", 0, 4) !== "RIFF" || bytes.toString("ascii", 8, 12) !== "WAVE") {
      throw new ResolveHostError("INVALID_WAV", "The prepared file is not a standard PCM WAV.");
    }
    let offset = 12;
    let blockAlign = 0;
    let dataSize = 0;
    while (offset + 8 <= bytesRead) {
      const chunk = bytes.toString("ascii", offset, offset + 4);
      const size = bytes.readUInt32LE(offset + 4);
      if (chunk === "fmt " && size >= 16 && offset + 8 + size <= bytesRead) blockAlign = bytes.readUInt16LE(offset + 20);
      if (chunk === "data") { dataSize = size; break; }
      offset += 8 + size + (size % 2);
    }
    const samples = blockAlign > 0 ? Math.floor(dataSize / blockAlign) : 0;
    if (!Number.isSafeInteger(samples) || samples < 1) throw new ResolveHostError("INVALID_WAV", "The WAV duration could not be determined for Fairlight insertion.");
    return samples;
  } finally {
    await handle.close();
  }
};

const sfxKind = (value: string, duration: number): SfxKind =>
  sfxKindFromName(value) || (duration <= 0.35 ? "click" : duration <= 1.2 ? "slide" : "whoosh");

const markerName = (marker: unknown): string => String((marker as { name?: unknown } | null)?.name || "");

export class NativeResolveHost implements ResolveHostAdapter {
  private initialized = false;
  private initializing: Promise<void> | null = null;
  private resolve: NativeProxy | null = null;
  private mutationTail: Promise<void> = Promise.resolve();

  constructor(
    private readonly workflow: WorkflowIntegrationModule,
    private readonly pluginId: string,
  ) {}

  async initialize(): Promise<void> {
    if (this.initialized && this.resolve) return;
    const pending = this.initializing ?? (this.initializing = this.initializeNative());
    try { await pending; }
    finally { if (this.initializing === pending) this.initializing = null; }
  }

  private async initializeNative(): Promise<void> {
    const initialize: ((pluginId: string) => boolean | Promise<boolean>) | undefined = this.workflow.InitializePromise ?? this.workflow.Initialize;
    const getResolve = this.workflow.GetResolvePromise ?? this.workflow.GetResolve;
    if (typeof initialize !== "function" || typeof getResolve !== "function") {
      throw new ResolveHostError("INCOMPATIBLE_NATIVE_MODULE", "The installed Resolve module does not provide a supported scripting interface. Reinstall SoundDesigner with a compatible WorkflowIntegration module.");
    }
    const initialized = await initialize.call(this.workflow, this.pluginId);
    if (!initialized) throw new ResolveHostError("RESOLVE_INITIALIZATION_FAILED", "Resolve rejected the Workflow Integration initialization.");
    this.workflow.SetAPITimeout?.(20);
    const resolve = await getResolve.call(this.workflow);
    if (!resolve) throw new ResolveHostError("RESOLVE_UNAVAILABLE", "Resolve did not provide a scripting interface.");
    this.resolve = resolve;
    this.initialized = true;
  }

  async cleanup(): Promise<void> {
    await this.initializing?.catch(() => undefined);
    await this.mutationTail.catch(() => undefined);
    if (this.initialized) this.workflow.CleanUp();
    this.resolve = null;
    this.initialized = false;
  }

  private async getResolve(): Promise<NativeProxy> {
    await this.initialize();
    if (!this.resolve) throw new ResolveHostError("RESOLVE_UNAVAILABLE", "Resolve is not available.");
    return this.resolve;
  }

  private async projectAndTimeline(): Promise<{ resolve: NativeProxy; project: NativeProxy; timeline: NativeProxy | null }> {
    const resolve = await this.getResolve();
    const manager = await resolve.GetProjectManager();
    const project = manager ? await manager.GetCurrentProject() : null;
    if (!project) throw new ResolveHostError("NO_PROJECT", "Open a Resolve project before using SoundDesigner.");
    const timeline = await project.GetCurrentTimeline();
    return { resolve, project, timeline: timeline || null };
  }

  async getProjectContext(): Promise<ResolveContext> {
    const { resolve, project, timeline } = await this.projectAndTimeline();
    const projectId = await project.GetUniqueId();
    const projectName = await project.GetName();
    if (!projectId || !projectName) throw new ResolveHostError("INVALID_PROJECT_CONTEXT", "Resolve returned an incomplete project context.");
    const context: ResolveContext = {
      projectId: String(projectId),
      projectName: String(projectName),
      currentPage: String((await resolve.GetCurrentPage()) || ""),
    };
    if (timeline) {
      context.timelineId = String((await timeline.GetUniqueId()) || "");
      context.timelineName = String((await timeline.GetName()) || "");
      context.playheadTimecode = String((await timeline.GetCurrentTimecode()) || "");
    }
    return context;
  }

  private enqueueMutation<T>(operation: () => Promise<T>): Promise<T> {
    const run = this.mutationTail.then(operation, operation);
    this.mutationTail = run.then(() => undefined, () => undefined);
    return run;
  }

  private async assertContext(expected: ResolveContext): Promise<void> {
    const current = await this.getProjectContext();
    if (current.projectId !== expected.projectId || current.timelineId !== expected.timelineId) {
      throw new ResolveHostError("CONTEXT_CHANGED", "The active Resolve project or timeline changed during the operation.");
    }
  }

  private assertRequestedProject(requestedProjectId: string | undefined, current: Pick<ResolveContext, "projectId">): void {
    if (requestedProjectId && requestedProjectId !== current.projectId) {
      throw new ResolveHostError("CONTEXT_CHANGED", "The active Resolve project changed before the operation started.");
    }
  }

  private async dragContext(): Promise<{ project: NativeProxy; context: Pick<ResolveContext, "projectId" | "timelineId"> }> {
    const { project, timeline } = await this.projectAndTimeline();
    const projectId = await project.GetUniqueId();
    if (!projectId) throw new ResolveHostError("INVALID_PROJECT_CONTEXT", "Resolve returned an incomplete project context.");
    return {
      project,
      context: { projectId: String(projectId), timelineId: timeline ? String((await timeline.GetUniqueId()) || "") : undefined },
    };
  }

  private async ensureBin(project: NativeProxy): Promise<{ folder: NativeProxy; result: ResolveBin }> {
    const mediaPool = await project.GetMediaPool();
    if (!mediaPool) throw new ResolveHostError("MEDIA_POOL_UNAVAILABLE", "Resolve did not provide the Media Pool.");
    const root = await mediaPool.GetRootFolder();
    const folders = (await root.GetSubFolderList()) || [];
    for (const folder of folders) {
      if ((await folder.GetName()) === SOUND_DESIGNER_BIN) {
        return { folder, result: { id: String((await folder.GetUniqueId()) || SOUND_DESIGNER_BIN), name: SOUND_DESIGNER_BIN } };
      }
    }
    const folder = await mediaPool.AddSubFolder(root, SOUND_DESIGNER_BIN);
    if (!folder) throw new ResolveHostError("BIN_CREATE_FAILED", "Resolve could not create the SoundDesigner Media Pool bin.");
    return { folder, result: { id: String((await folder.GetUniqueId()) || SOUND_DESIGNER_BIN), name: SOUND_DESIGNER_BIN } };
  }

  async ensureSoundDesignerBin(): Promise<ResolveBin> {
    return this.enqueueMutation(async () => {
      const expected = await this.getProjectContext();
      const { project } = await this.projectAndTimeline();
      const { result } = await this.ensureBin(project);
      await this.assertContext(expected);
      return result;
    });
  }

  async selectSoundDesignerBin(): Promise<ResolveBin> {
    return this.enqueueMutation(async () => {
      const expected = await this.getProjectContext();
      const { project } = await this.projectAndTimeline();
      const mediaPool = await project.GetMediaPool();
      const { folder, result } = await this.ensureBin(project);
      if (!(await mediaPool.SetCurrentFolder(folder))) {
        throw new ResolveHostError("BIN_SELECT_FAILED", "Resolve could not select the SoundDesigner Media Pool bin.");
      }
      await this.assertContext(expected);
      return result;
    });
  }

  private async validateWavPath(filePath: string): Promise<string> {
    if (!path.isAbsolute(filePath) || path.extname(filePath).toLocaleLowerCase("en-US") !== ".wav") {
      throw new ResolveHostError("INVALID_AUDIO_PATH", "Resolve handoff requires an absolute prepared WAV path.");
    }
    const details = await stat(filePath).catch(() => null);
    if (!details?.isFile()) throw new ResolveHostError("AUDIO_NOT_FOUND", "The selected WAV no longer exists.");
    return path.resolve(filePath);
  }

  private async findClip(folder: NativeProxy, filePath: string, requestedId?: string): Promise<NativeProxy | null> {
    const normalized = normalizeNativePath(filePath);
    const clips = (await folder.GetClipList()) || [];
    for (const clip of clips) {
      if (requestedId && String((await clip.GetUniqueId()) || "") === requestedId) return clip;
      const clipPath = await clipFilePath(clip);
      if (clipPath && normalizeNativePath(clipPath) === normalized) return clip;
    }
    return null;
  }

  private async findClipInTree(folder: NativeProxy, filePath: string): Promise<NativeProxy | null> {
    const clip = await this.findClip(folder, filePath);
    if (clip) return clip;
    for (const child of (await folder.GetSubFolderList()) || []) {
      const nested = await this.findClipInTree(child, filePath);
      if (nested) return nested;
    }
    return null;
  }

  private async mediaPoolIndex(folder: NativeProxy, index = new Map<string, NativeProxy>()): Promise<Map<string, NativeProxy>> {
    for (const clip of (await folder.GetClipList()) || []) {
      const clipPath = await clipFilePath(clip);
      if (clipPath && !index.has(normalizeNativePath(clipPath))) index.set(normalizeNativePath(clipPath), clip);
    }
    for (const child of (await folder.GetSubFolderList()) || []) await this.mediaPoolIndex(child, index);
    return index;
  }

  private async nameClip(item: NativeProxy, displayName: string): Promise<void> {
    if (typeof item.SetName === "function" && !(await item.SetName(displayName))) {
      throw new ResolveHostError("CLIP_RENAME_FAILED", "Resolve could not apply the audio clip name.");
    }
  }

  private async importInsideMutation(
    project: NativeProxy,
    request: ImportAudioRequest,
    forDrag = false,
    batch?: { folder: NativeProxy; bin: Map<string, NativeProxy>; index?: Map<string, NativeProxy> },
  ): Promise<{ result: ImportedAudio; item: NativeProxy }> {
    const filePath = await this.validateWavPath(request.path);
    const mediaPool = await project.GetMediaPool();
    const currentFolder = forDrag ? null : await mediaPool.GetCurrentFolder();
    const folder = batch?.folder ?? (await this.ensureBin(project)).folder;
    try {
      if (forDrag && !(await mediaPool.SetCurrentFolder(folder))) {
        throw new ResolveHostError("BIN_SELECT_FAILED", "Resolve could not select the SoundDesigner Media Pool bin.");
      }
      const existing = batch ? batch.bin.get(normalizeNativePath(filePath)) : await this.findClip(folder, filePath);
      if (existing) {
        await this.nameClip(existing, request.displayName);
        return { result: { mediaPoolItemId: String(await existing.GetUniqueId()), existing: true }, item: existing };
      }
      const root = await mediaPool.GetRootFolder();
      // A batch walks the Media Pool once instead of once per placement.
      const misplaced = batch
        ? (batch.index ??= await this.mediaPoolIndex(root)).get(normalizeNativePath(filePath)) ?? null
        : await this.findClipInTree(root, filePath);
      if (misplaced) {
        if (typeof mediaPool.MoveClips !== "function" || !(await mediaPool.MoveClips([misplaced], folder))) {
          throw new ResolveHostError("BIN_MOVE_FAILED", "Resolve could not move the audio into the SoundDesigner Media Pool bin.");
        }
        await this.nameClip(misplaced, request.displayName);
        return { result: { mediaPoolItemId: String(await misplaced.GetUniqueId()), existing: true }, item: misplaced };
      }
      if (!forDrag && !(await mediaPool.SetCurrentFolder(folder))) {
        throw new ResolveHostError("BIN_SELECT_FAILED", "Resolve could not select the SoundDesigner Media Pool bin.");
      }
      const imported = await mediaPool.ImportMedia([filePath]);
      const item = Array.isArray(imported) ? imported[0] : null;
      if (!item) throw new ResolveHostError("IMPORT_FAILED", `Resolve could not import ${request.displayName}.`);
      await this.nameClip(item, request.displayName);
      return { result: { mediaPoolItemId: String(await item.GetUniqueId()), existing: false }, item };
    } finally {
      if (currentFolder && !forDrag) await mediaPool.SetCurrentFolder(currentFolder);
    }
  }

  async importPreparedAudio(request: ImportAudioRequest, forDrag = false): Promise<ImportedAudio> {
    return this.enqueueMutation(async () => {
      if (forDrag) {
        // Drag needs identity guards, not names, page or playhead queries.
        const { project, context: expected } = await this.dragContext();
        this.assertRequestedProject(request.projectId, expected);
        const { result } = await this.importInsideMutation(project, request, true);
        const { context: current } = await this.dragContext();
        if (current.projectId !== expected.projectId || current.timelineId !== expected.timelineId) {
          throw new ResolveHostError("CONTEXT_CHANGED", "The active Resolve project or timeline changed during the operation.");
        }
        return result;
      }
      const expected = await this.getProjectContext();
      this.assertRequestedProject(request.projectId, expected);
      const { project } = await this.projectAndTimeline();
      const { result } = await this.importInsideMutation(project, request, forDrag);
      await this.assertContext(expected);
      return result;
    });
  }

  private async chooseTrack(
    timeline: NativeProxy,
    requested: number | undefined,
    channelMode: "mono" | "stereo",
    recordFrame: number,
    durationFrames: number | null,
  ): Promise<number> {
    const count = Number(await timeline.GetTrackCount("audio")) || 0;
    // Unknown duration means occupancy cannot be checked, so no existing track is reused.
    const candidates = !durationFrames ? [] : requested ? [requested] : Array.from({ length: count }, (_, index) => index + 1);
    for (const index of candidates) {
      if (index < 1 || index > count) continue;
      const enabled = await timeline.GetIsTrackEnabled("audio", index);
      const locked = await timeline.GetIsTrackLocked("audio", index);
      const subtype = String((await timeline.GetTrackSubType("audio", index)) || "").toLocaleLowerCase("en-US");
      if (!enabled || locked || subtype !== channelMode) continue;
      const insertEnd = recordFrame + durationFrames!;
      const items = (await timeline.GetItemListInTrack("audio", index)) || [];
      let occupied = false;
      for (const timelineItem of items) {
        const start = Number(await timelineItem.GetStart());
        const end = Number(await timelineItem.GetEnd());
        if (Number.isFinite(start) && Number.isFinite(end) && start < insertEnd && recordFrame < end) {
          occupied = true;
          break;
        }
      }
      if (!occupied) return index;
    }
    if (requested && !durationFrames) {
      throw new ResolveHostError("CLIP_DURATION_UNKNOWN", `Resolve did not report the clip duration, so audio track ${requested} cannot be checked for overlaps.`);
    }
    if (requested) {
      throw new ResolveHostError(
        "TRACK_UNAVAILABLE",
        `Audio track ${requested} is missing, disabled, locked, occupied at the playhead, or not ${channelMode}.`,
      );
    }
    const added = await timeline.AddTrack("audio", channelMode);
    if (!added) throw new ResolveHostError("TRACK_CREATE_FAILED", "Resolve could not create an audio track.");
    return Number(await timeline.GetTrackCount("audio"));
  }

  /** Effects go on empty tracks or tracks that only hold SoundDesigner audio, never between dialogue or music. */
  private async sfxTracks(timeline: NativeProxy, bin: NativeProxy[]): Promise<SfxTrack[]> {
    const ours = new Set<string>();
    for (const clip of bin) ours.add(String((await clip.GetUniqueId()) || ""));
    ours.delete("");
    const tracks: SfxTrack[] = [];
    const count = Number(await timeline.GetTrackCount("audio")) || 0;
    for (let index = 1; index <= count; index += 1) {
      if (!(await timeline.GetIsTrackEnabled("audio", index)) || await timeline.GetIsTrackLocked("audio", index)) continue;
      const ranges: SfxTrack["ranges"] = [];
      let foreign = false;
      for (const item of (await timeline.GetItemListInTrack("audio", index)) || []) {
        const media = await item.GetMediaPoolItem();
        if (!media || !ours.has(String((await media.GetUniqueId()) || ""))) { foreign = true; break; }
        ranges.push([Number(await item.GetStart()), Number(await item.GetEnd())]);
      }
      if (!foreign) tracks.push({ index, mode: String((await timeline.GetTrackSubType("audio", index)) || "").toLocaleLowerCase("en-US"), ranges });
    }
    return tracks;
  }

  private async confirmTimelineInsert(
    timeline: NativeProxy,
    trackIndex: number,
    mediaPoolItemId: string,
    recordFrame: number,
  ): Promise<NativeProxy | null> {
    for (let attempt = 0; attempt < 3; attempt += 1) {
      const items = (await timeline.GetItemListInTrack("audio", trackIndex)) || [];
      for (const timelineItem of items) {
        if (Number(await timelineItem.GetStart()) !== recordFrame) continue;
        const mediaItem = await timelineItem.GetMediaPoolItem();
        if (mediaItem && String((await mediaItem.GetUniqueId()) || "") === mediaPoolItemId) return timelineItem;
      }
      if (attempt < 2) await new Promise((resolve) => setTimeout(resolve, 50));
    }
    return null;
  }

  private async snapshotAudioTrackLengths(timeline: NativeProxy): Promise<number[]> {
    const count = Number(await timeline.GetTrackCount("audio")) || 0;
    const lengths = [0];
    for (let index = 1; index <= count; index += 1) {
      lengths[index] = ((await timeline.GetItemListInTrack("audio", index)) || []).length;
    }
    return lengths;
  }

  private async confirmFairlightInsert(
    timeline: NativeProxy,
    previousLengths: number[],
    filePath: string,
    recordFrame: number,
  ): Promise<number | null> {
    const normalized = normalizeNativePath(filePath);
    for (let attempt = 0; attempt < 3; attempt += 1) {
      const count = Number(await timeline.GetTrackCount("audio")) || 0;
      for (let index = 1; index <= count; index += 1) {
        const items = (await timeline.GetItemListInTrack("audio", index)) || [];
        if (items.length <= (previousLengths[index] || 0)) continue;
        for (const timelineItem of items) {
          if (Number(await timelineItem.GetStart()) !== recordFrame) continue;
          const mediaItem = await timelineItem.GetMediaPoolItem();
          if (mediaItem && normalizeNativePath(await clipFilePath(mediaItem)) === normalized) return index;
        }
      }
      if (attempt < 2) await new Promise((resolve) => setTimeout(resolve, 50));
    }
    return null;
  }

  async insertAtPlayhead(request: InsertAudioRequest): Promise<InsertedAudio> {
    return this.enqueueMutation(async () => {
      const expected = await this.getProjectContext();
      this.assertRequestedProject(request.projectId, expected);
      if (!expected.timelineId || !expected.playheadTimecode) {
        throw new ResolveHostError("NO_TIMELINE", "Open a timeline before inserting audio.");
      }
      const { project, timeline } = await this.projectAndTimeline();
      if (!timeline) throw new ResolveHostError("NO_TIMELINE", "Open a timeline before inserting audio.");
      const filePath = await this.validateWavPath(request.preparedPath);
      const mediaPool = await project.GetMediaPool();
      const { folder } = await this.ensureBin(project);
      let item = await this.findClip(folder, filePath, request.mediaPoolItemId);
      if (!item) {
        item = (await this.importInsideMutation(project, {
          path: filePath,
          sourceId: `phase0:${normalizeNativePath(filePath)}`,
          displayName: request.displayName,
        })).item;
      } else await this.nameClip(item, request.displayName);
      const frameRate = parseFrameRate(await timeline.GetSetting("timelineFrameRate"));
      const recordFrame = timecodeToFrames(expected.playheadTimecode, frameRate);
      if (
        request.target === "fairlight-selected-track"
        && expected.currentPage === "fairlight"
        && typeof project.InsertAudioToCurrentTrackAtPlayhead === "function"
      ) {
        const previousLengths = await this.snapshotAudioTrackLengths(timeline);
        const durationSamples = await wavDurationSamples(filePath).catch(() => 0);
        if (durationSamples > 0) {
          await this.assertContext(expected);
          const inserted = await project.InsertAudioToCurrentTrackAtPlayhead(filePath, 0, durationSamples);
          if (inserted) {
            const selectedTrack = await this.confirmFairlightInsert(timeline, previousLengths, filePath, recordFrame);
            if (!selectedTrack) {
              throw new ResolveHostError("INSERT_NOT_CONFIRMED", "Resolve reported a Fairlight insertion, but the WAV could not be confirmed on the selected track.");
            }
            await this.assertContext(expected);
            return { trackIndex: selectedTrack, recordFrame, timelineItemCount: 1, target: "fairlight-selected-track" };
          }
        }
      }
      const durationFrames = await clipDurationFrames(item, frameRate);
      const trackIndex = await this.chooseTrack(
        timeline,
        request.trackIndex,
        request.channelMode,
        recordFrame,
        durationFrames,
      );
      await this.assertContext(expected);
      const appended = await mediaPool.AppendToTimeline([{
        mediaPoolItem: item,
        mediaType: 2,
        trackIndex,
        recordFrame,
      }]);
      if (!Array.isArray(appended) || appended.length === 0) {
        throw new ResolveHostError("INSERT_FAILED", "Resolve did not insert the audio at the playhead.");
      }
      const itemId = String(await item.GetUniqueId());
      if (!(await this.confirmTimelineInsert(timeline, trackIndex, itemId, recordFrame))) {
        throw new ResolveHostError("INSERT_NOT_CONFIRMED", "Resolve returned an insertion result, but the WAV did not appear on the target timeline track.");
      }
      await this.assertContext(expected);
      return { trackIndex, recordFrame, timelineItemCount: appended.length, target: "timeline-track" };
    });
  }

  async analyzeSfx(scope: ResolveSfxScope, density: ResolveSfxDensity): Promise<ResolveSfxAnalysis> {
    const call = async <T>(label: string, operation: Promise<T>): Promise<T> => {
      let timer: ReturnType<typeof setTimeout>;
      try {
        return await Promise.race([
          operation,
          new Promise<T>((_resolve, reject) => {
            timer = setTimeout(() => reject(new ResolveHostError("SFX_ANALYSIS_TIMEOUT", `Resolve timed out while reading ${label}.`)), 8_000);
          }),
        ]);
      } finally {
        clearTimeout(timer!);
      }
    };
    const expected = await call("the active timeline", this.getProjectContext());
    if (!expected.timelineId) throw new ResolveHostError("NO_TIMELINE", "Open a timeline before using SFX Assistant.");
    const { timeline } = await call("the project timeline", this.projectAndTimeline());
    if (!timeline) throw new ResolveHostError("NO_TIMELINE", "Open a timeline before using SFX Assistant.");
    const frameRate = parseFrameRate(await call("the timeline frame rate", timeline.GetSetting("timelineFrameRate")));
    const startFrame = Number(await call("the timeline start frame", timeline.GetStartFrame())) || 0;
    const raw: ResolveSfxAnalysis["moments"] = [];
    let analyzedItems = 0;

    const addItem = async (item: NativeProxy, label: string) => {
      if (!item || analyzedItems >= 300) return;
      const start = Number(await call("a clip start", item.GetStart()));
      const end = Number(await call("a clip end", item.GetEnd()));
      if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start) return;
      analyzedItems += 1;
      const duration = (end - start) / frameRate;
      raw.push({
        frame: Math.round(start),
        time: Math.max(0, (start - startFrame) / frameRate),
        duration,
        intensity: Math.max(0.2, Math.min(1, 1 / Math.max(0.25, duration))),
        type: sfxKind(label, duration),
        source: label,
        reason: "Video edit boundary",
      });
    };

    if (scope === "playhead") {
      const current = typeof timeline.GetCurrentVideoItem === "function" ? await call<NativeProxy>("the clip at the playhead", timeline.GetCurrentVideoItem()) : null;
      if (current) await addItem(current, String((await call("the clip name", current.GetName())) || "Current clip"));
    } else if (scope === "timeline") {
      const trackCount = Math.min(128, Number(await call("video tracks", timeline.GetTrackCount("video"))) || 0);
      for (let track = 1; track <= trackCount && analyzedItems < 300; track += 1) {
        for (const item of (await call<NativeProxy[]>(`video track ${track}`, timeline.GetItemListInTrack("video", track))) || []) {
          await addItem(item, String((await call("the clip name", item.GetName())) || `Video ${track}`));
          if (analyzedItems >= 300) break;
        }
      }
    }

    if (scope !== "playhead" && typeof timeline.GetMarkers === "function") {
      const markers = (await call("timeline markers", timeline.GetMarkers())) || {};
      for (const [offset, marker] of Object.entries(markers)) {
        const frameOffset = Number(offset);
        if (!Number.isFinite(frameOffset)) continue;
        if (sfxMarkerKey(markerName(marker))) continue;
        const data = marker && typeof marker === "object" ? marker as Record<string, unknown> : {};
        const label = String(data.name || data.note || "Timeline marker");
        const duration = Math.max(1 / frameRate, Number(data.duration) / frameRate || 1 / frameRate);
        raw.push({
          frame: Math.round(startFrame + frameOffset),
          time: Math.max(0, frameOffset / frameRate),
          duration,
          intensity: 1,
          type: sfxKind(`${label} ${String(data.note || "")}`, duration),
          source: label,
          reason: "Timeline marker",
        });
      }
    }

    const spacing = Math.round(frameRate * (density === "sparse" ? 1.5 : density === "balanced" ? 0.65 : 0.25));
    const moments = raw.sort((a, b) => a.frame - b.frame).reduce<ResolveSfxAnalysis["moments"]>((items, moment) => {
      const previous = items[items.length - 1];
      if (!previous || moment.frame - previous.frame >= spacing) items.push(moment);
      else if (moment.reason === "Timeline marker" || moment.intensity > previous.intensity) items[items.length - 1] = moment;
      return items;
    }, []);
    await call("the final timeline context", this.assertContext(expected));
    return {
      timelineId: expected.timelineId,
      timelineName: expected.timelineName || "Timeline",
      frameRate,
      analyzedItems,
      moments: sfxStrongest(moments, SFX_MAX_MOMENTS),
    };
  }

  async placeSfx(request: ResolveSfxPlacementRequest): Promise<ResolveSfxPlacementResult> {
    return this.enqueueMutation(async () => {
      const expected = await this.getProjectContext();
      if (!expected.timelineId || expected.timelineId !== request.timelineId) {
        throw new ResolveHostError("CONTEXT_CHANGED", "The active Resolve timeline changed after SFX analysis.");
      }
      const { project, timeline } = await this.projectAndTimeline();
      if (!timeline) throw new ResolveHostError("NO_TIMELINE", "Open the analyzed timeline before adding SFX.");
      const mediaPool = await project.GetMediaPool();
      const frameRate = parseFrameRate(await timeline.GetSetting("timelineFrameRate"));
      const validatedPaths = await Promise.all(request.placements.map((placement) => this.validateWavPath(placement.preparedPath)));
      const items: SfxNewItem[] = [];
      let placed = 0;
      const { folder } = await this.ensureBin(project);
      const bin = new Map<string, NativeProxy>();
      const clips: NativeProxy[] = (await folder.GetClipList()) || [];
      for (const clip of clips) {
        const key = normalizeNativePath(await clipFilePath(clip));
        if (!bin.has(key)) bin.set(key, clip);
      }
      const batch = { folder, bin };
      const media = new Map<string, { item: NativeProxy; itemId: string; durationFrames: number | null }>();
      const tracks = await this.sfxTracks(timeline, clips);
      try {
        for (let index = 0; index < request.placements.length; index += 1) {
          const placement = request.placements[index];
          const filePath = validatedPaths[index];
          let ready = media.get(filePath);
          if (!ready) {
            const { item, result } = await this.importInsideMutation(project, {
              path: filePath,
              sourceId: placement.sourceId,
              displayName: `SoundDesigner SFX · ${placement.displayName}`,
            }, false, batch);
            media.set(filePath, ready = { item, itemId: result.mediaPoolItemId, durationFrames: await clipDurationFrames(item, frameRate) });
          }
          const { item, itemId, durationFrames } = ready;
          const { recordFrame, channelMode } = placement;
          await this.assertContext(expected);
          // Without a known duration overlaps cannot be checked, so the sound gets a track of its own.
          let track = durationFrames ? tracks.find(({ mode, ranges }) => mode === channelMode
            && ranges.every(([start, end]) => start >= recordFrame + durationFrames || end <= recordFrame)) : undefined;
          if (!track) {
            if (!(await timeline.AddTrack("audio", channelMode))) throw new ResolveHostError("TRACK_CREATE_FAILED", "Resolve could not create an audio track.");
            track = { index: Number(await timeline.GetTrackCount("audio")), mode: channelMode, ranges: [] };
            tracks.push(track);
          }
          const trackIndex = track.index;
          const appended = await mediaPool.AppendToTimeline([{
            mediaPoolItem: item,
            mediaType: 2,
            trackIndex,
            recordFrame: placement.recordFrame,
          }]);
          if (!Array.isArray(appended) || !appended.length) throw new ResolveHostError("INSERT_FAILED", `Resolve could not place ${placement.displayName}.`);
          const inserted = await this.confirmTimelineInsert(timeline, trackIndex, itemId, placement.recordFrame);
          if (!inserted) {
            throw new ResolveHostError("INSERT_NOT_CONFIRMED", `Resolve did not confirm ${placement.displayName} on the timeline.`);
          }
          placed += 1;
          track.ranges.push([recordFrame, Number(await inserted.GetEnd()) || Infinity]);
          const insertedId = typeof inserted.GetUniqueId === "function" ? String((await inserted.GetUniqueId()) || "") : "";
          if (insertedId) items.push({ id: insertedId, path: filePath, index, start: Number(await inserted.GetStart()) });
        }
        await this.assertContext(expected);
      } catch (error) {
        if (!placed) throw error;
        return { placed, items, warning: `Resolve stopped after ${placed} of ${request.placements.length} SFX: ${error instanceof Error ? error.message : String(error)}` };
      }
      return { placed, items };
    });
  }

  private async activeTimeline(timelineId: string): Promise<NativeProxy> {
    const { timeline } = await this.projectAndTimeline();
    if (!timeline || String((await timeline.GetUniqueId()) || "") !== timelineId) {
      throw new ResolveHostError("CONTEXT_CHANGED", "Open the timeline this SFX plan belongs to, then try again.");
    }
    return timeline;
  }

  // Replaces the SoundDesigner plan markers, or only reads them without `markers`.
  async sfxMarkers(request: ResolveSfxMarkersRequest): Promise<{ keys: number[] }> {
    return this.enqueueMutation(async () => {
      const timeline = await this.activeTimeline(request.timelineId);
      const existing: Record<string, unknown> = (await timeline.GetMarkers()) || {};
      if (!request.markers) return { keys: Object.values(existing).map((marker) => sfxMarkerKey(markerName(marker))).filter(Boolean) };
      const taken = new Set<number>();
      for (const [frame, marker] of Object.entries(existing)) {
        if (!sfxMarkerKey(markerName(marker))) taken.add(Number(frame));
        else if (!(await timeline.DeleteMarkerAtFrame(Number(frame)))) throw new ResolveHostError("MARKER_FAILED", "Resolve could not remove an old SFX marker.");
      }
      const frameRate = parseFrameRate(await timeline.GetSetting("timelineFrameRate"));
      const keys: number[] = [];
      for (const marker of request.markers) {
        // Resolve holds one marker per frame; the editor's own marker keeps its place.
        let frame = Math.round(marker.time * frameRate);
        while (taken.has(frame)) frame += 1;
        taken.add(frame);
        if (await timeline.AddMarker(frame, "Yellow", sfxMarkerName(marker.key, marker.name), marker.comment, 1, "")) keys.push(marker.key);
      }
      return { keys };
    });
  }

  // A clip must match both its ID and its source file.
  private async findSfx(timeline: NativeProxy, items: SfxPlacedItem[]): Promise<Map<string, NativeProxy>> {
    const paths = new Map(items.map((item) => [item.id, normalizeNativePath(item.path)]));
    const found = new Map<string, NativeProxy>();
    const count = Number(await timeline.GetTrackCount("audio")) || 0;
    for (let track = 1; track <= count; track += 1) {
      for (const item of (await timeline.GetItemListInTrack("audio", track)) || []) {
        const id = typeof item.GetUniqueId === "function" ? String((await item.GetUniqueId()) || "") : "";
        const expected = paths.get(id);
        if (!expected) continue;
        const media = await item.GetMediaPoolItem();
        if (media && normalizeNativePath(await clipFilePath(media)) === expected) found.set(id, item);
      }
    }
    return found;
  }

  // Looks up placed clips and removes the marked ones. A clip that was moved by hand is reported and left alone.
  async changeSfx(request: ResolveSfxChangeRequest): Promise<ResolveSfxChangeResult> {
    return this.enqueueMutation(async () => {
      const timeline = await this.activeTimeline(request.timelineId);
      const found = await this.findSfx(timeline, request.items);
      const items: ResolveSfxChangeResult["items"] = [];
      const doomed: SfxPlacedItem[] = [];
      for (const { start, remove, ...item } of request.items) {
        const clip = found.get(item.id);
        const actual = clip ? Number(await clip.GetStart()) : start;
        items.push({ state: !clip ? "gone" : actual !== start ? "moved" : "ok", start: actual });
        if (clip && actual === start && remove) doomed.push(item);
      }
      if (doomed.length) {
        await timeline.DeleteClips(doomed.map((item) => found.get(item.id)), false);
        const left = await this.findSfx(timeline, doomed);
        request.items.forEach((item, index) => { if (left.has(item.id)) items[index].state = "locked"; });
      }
      return { items };
    });
  }

  // Removes the clips of one pass.
  async removeSfx(request: ResolveSfxRemovalRequest): Promise<{ removed: number }> {
    return this.enqueueMutation(async () => {
      const timeline = await this.activeTimeline(request.timelineId);
      const items = [...(await this.findSfx(timeline, request.items)).values()];
      if (!items.length) return { removed: 0 };
      await timeline.DeleteClips(items, false);
      const left = (await this.findSfx(timeline, request.items)).size;
      if (left) throw new ResolveHostError("SFX_UNDO_PARTIAL", `Resolve removed ${items.length - left} of ${items.length} SFX. Unlock their tracks and undo again.`);
      return { removed: items.length };
    });
  }
}
