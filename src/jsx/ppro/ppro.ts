import { SFX_MAX_MOMENTS, sfxEditCues, sfxMarkerKey, sfxMarkerName, sfxThin } from "../../shared/sfx";
import type { SfxChangeResult, SfxEditCue, SfxEditTrack, SfxItemChange, SfxMarker, SfxNewItem, SfxPlacedItem } from "../../shared/sfx";

type InsertAudioRequest = {
  path: string;
  name: string;
  targetAudioTrack: number;
  insertionTarget?: "playhead" | "selected-clip";
  projectPath?: string;
};

type HostResult = {
  ok: boolean;
  message: string;
  host: string;
  imported?: boolean;
  trackIndex?: number;
};

type ProjectContext = {
  ok: boolean;
  host: string;
  projectPath?: string;
  projectDirectory?: string;
  projectName?: string;
  message: string;
};

declare var qe: any;

/** Returns the saved project location used for project-scoped SoundDesigner media. */
export function getProjectContext(): ProjectContext {
  var projectPath: string;
  var projectFile: File;
  var projectName: string;
  try {
    if (!app.project) {
      return { ok: false, host: "premiere", message: "Open a Premiere Pro project before downloading audio." };
    }
    projectPath = String(app.project.path || "");
    if (!projectPath) {
      return { ok: false, host: "premiere", message: "Save the Premiere Pro project before downloading project audio." };
    }
    projectFile = new File(projectPath);
    projectName = String(projectFile.displayName || projectFile.name || "Premiere Project").replace(/\.[^.]+$/, "");
    return {
      ok: true,
      host: "premiere",
      projectPath: String(projectFile.fsName),
      projectDirectory: String(projectFile.parent.fsName),
      projectName: projectName,
      message: "Project storage is available.",
    };
  } catch (error) {
    return {
      ok: false,
      host: "premiere",
      message: error && error.toString ? error.toString() : "The Premiere Pro project location could not be read.",
    };
  }
}

function normalizePath(value: string): string {
  var normalized: string = String(value || "").replace(/\\/g, "/");
  if (String($.os || "").toLowerCase().indexOf("windows") >= 0) normalized = normalized.toLowerCase();
  return normalized;
}

function requestMatchesCurrentProject(request: InsertAudioRequest): boolean {
  var context: ProjectContext;
  if (!request.projectPath) return true;
  context = getProjectContext();
  return Boolean(context.ok && context.projectPath && normalizePath(context.projectPath) === normalizePath(request.projectPath));
}

function findProjectItem(parent: ProjectItem, mediaPath: string): ProjectItem | null {
  var children: ProjectItemCollection;
  var index: number;
  var child: ProjectItem;
  var childPath: string;
  var nested: ProjectItem | null;
  try {
    children = parent.children;
    if (!children) return null;
    for (index = 0; index < children.numItems; index += 1) {
      child = children[index];
      try {
        childPath = child.getMediaPath();
        if (childPath && normalizePath(childPath) === mediaPath) return child;
      } catch (_mediaError) {
        // Bins and offline items may not expose a media path.
      }
      try {
        if (child.children && child.children.numItems > 0) {
          nested = findProjectItem(child, mediaPath);
          if (nested) return nested;
        }
      } catch (_childrenError) {
        // Leaf project items do not have traversable children in every version.
      }
    }
  } catch (_error) {
    return null;
  }
  return null;
}

function findOrCreateSoundDesignerBin(root: ProjectItem): ProjectItem {
  var children: ProjectItemCollection = root.children;
  var index: number;
  var item: ProjectItem;
  for (index = 0; index < children.numItems; index += 1) {
    item = children[index];
    if (item && item.name === "SoundDesigner") {
      try {
        if (item.children) return item;
      } catch (_error) {
        // Continue and create a real bin if a clip has the reserved name.
      }
    }
  }
  return root.createBin("SoundDesigner");
}

type ProjectItemsByPath = { [path: string]: ProjectItem[] };

function emptyItemsByPath(paths: string[]): ProjectItemsByPath {
  var found: ProjectItemsByPath = {};
  var index: number;
  for (index = 0; index < paths.length; index += 1) found[paths[index]] = [];
  return found;
}

/** Adds every item whose file is a key of `found`, in one walk. */
function collectProjectItems(parent: ProjectItem, excludedBin: ProjectItem | null, found: ProjectItemsByPath): void {
  var children: ProjectItemCollection;
  var index: number;
  var child: ProjectItem;
  var childPath: string;
  try {
    if (excludedBin && parent.nodeId === excludedBin.nodeId) return;
    children = parent.children;
    if (!children) return;
    for (index = 0; index < children.numItems; index += 1) {
      child = children[index];
      try {
        childPath = normalizePath(child.getMediaPath());
        if (childPath && found[childPath]) found[childPath].push(child);
      } catch (_mediaError) {
        // Bins and offline items may not expose a media path.
      }
      try {
        if (child.children && child.children.numItems > 0) collectProjectItems(child, excludedBin, found);
      } catch (_childrenError) {
        // Leaf project items do not have traversable children in every version.
      }
    }
  } catch (_error) {
    // Ignore project branches that Premiere cannot currently traverse.
  }
}

function moveProjectItemsToSoundDesigner(root: ProjectItem, normalizedPath: string, targetBin: ProjectItem): number {
  var found: ProjectItemsByPath = emptyItemsByPath([normalizedPath]);
  var index: number;
  collectProjectItems(root, targetBin, found);
  for (index = 0; index < found[normalizedPath].length; index += 1) found[normalizedPath][index].moveBin(targetBin);
  return found[normalizedPath].length;
}

/** Finds or imports files and makes sure their items sit in the SoundDesigner bin. The project is walked once, however many files there are. */
function importIntoSoundDesignerBin(project: Project, sourceFiles: File[]): (ProjectItem | null)[] {
  var targetBin: ProjectItem = findOrCreateSoundDesignerBin(project.rootItem);
  var paths: string[] = [];
  var results: (ProjectItem | null)[] = [];
  var inside: ProjectItemsByPath;
  var outside: ProjectItemsByPath;
  var imported: ProjectItemsByPath;
  var tried: { [path: string]: boolean } = {};
  var index: number;
  var k: number;
  var path: string;
  for (index = 0; index < sourceFiles.length; index += 1) paths.push(normalizePath(sourceFiles[index].fsName));
  inside = emptyItemsByPath(paths);
  outside = emptyItemsByPath(paths);
  imported = emptyItemsByPath(paths);
  collectProjectItems(targetBin, null, inside);
  collectProjectItems(project.rootItem, targetBin, outside);
  for (index = 0; index < paths.length; index += 1) {
    path = paths[index];
    if (tried[path]) continue;
    tried[path] = true;
    for (k = 0; k < outside[path].length; k += 1) outside[path][k].moveBin(targetBin);
    if (inside[path].length || outside[path].length) continue;
    // One damaged file must not stop the others.
    try { project.importFiles([sourceFiles[index].fsName], true, targetBin, false); } catch (_importError) {}
  }
  collectProjectItems(targetBin, null, imported);
  for (index = 0; index < paths.length; index += 1) {
    path = paths[index];
    results.push(imported[path][0] || outside[path][0] || findProjectItem(project.rootItem, path));
  }
  return results;
}

function getAudioDurationSeconds(projectItem: ProjectItem): number {
  var inPoint: Time;
  var outPoint: Time;
  var duration: number;
  try {
    inPoint = projectItem.getInPoint();
    outPoint = projectItem.getOutPoint(2);
    duration = Number(outPoint.seconds) - Number(inPoint.seconds);
    if (duration > 0) return duration;
  } catch (_audioDurationError) {
    // Fall back to point occupancy when a Premiere importer exposes no duration.
  }
  return 0.001;
}

function trackAcceptsRange(track: Track, startSeconds: number, endSeconds: number): boolean {
  var clips: TrackItemCollection;
  var index: number;
  var clip: TrackItem;
  var clipStart: number;
  var clipEnd: number;
  try {
    if (track.isLocked()) return false;
    clips = track.clips;
    for (index = 0; index < clips.numItems; index += 1) {
      clip = clips[index];
      clipStart = Number(clip.start.seconds);
      clipEnd = Number(clip.end.seconds);
      if (startSeconds < clipEnd && endSeconds > clipStart) return false;
    }
    return true;
  } catch (_trackReadError) {
    return false;
  }
}

function findAvailableAudioTrack(sequence: Sequence, requestedIndex: number, startSeconds: number, endSeconds: number): number {
  var index: number;
  if (requestedIndex >= 0 && requestedIndex < sequence.audioTracks.numTracks) {
    if (trackAcceptsRange(sequence.audioTracks[requestedIndex], startSeconds, endSeconds)) return requestedIndex;
  }
  for (index = 0; index < sequence.audioTracks.numTracks; index += 1) {
    if (index !== requestedIndex && trackAcceptsRange(sequence.audioTracks[index], startSeconds, endSeconds)) return index;
  }
  return -1;
}

function findSelectedClipStartSeconds(sequence: Sequence): number {
  var earliest: number = -1;
  var trackIndex: number;
  var clipIndex: number;
  var clips: TrackItemCollection;
  var clip: TrackItem;
  var startSeconds: number;
  var inspectTracks = function (tracks: TrackCollection): void {
    for (trackIndex = 0; trackIndex < tracks.numTracks; trackIndex += 1) {
      clips = tracks[trackIndex].clips;
      for (clipIndex = 0; clipIndex < clips.numItems; clipIndex += 1) {
        clip = clips[clipIndex];
        if (!clip.isSelected()) continue;
        startSeconds = Number(clip.start.seconds);
        if (earliest < 0 || startSeconds < earliest) earliest = startSeconds;
      }
    }
  };
  inspectTracks(sequence.videoTracks);
  inspectTracks(sequence.audioTracks);
  return earliest;
}

function createAudioTrack(sequence: Sequence): number {
  var previousCount: number = sequence.audioTracks.numTracks;
  var qeSequence: any;
  try {
    app.enableQE();
    if (typeof qe === "undefined" || !qe.project) return -1;
    qeSequence = qe.project.getActiveSequence();
    if (!qeSequence || typeof qeSequence.addTracks !== "function") return -1;
    // QE addTracks(0) adds one standard audio track and no video tracks.
    qeSequence.addTracks(0);
    if (sequence.audioTracks.numTracks > previousCount) return sequence.audioTracks.numTracks - 1;
    // The public DOM collection can stay stale until activeSequence is fetched again.
    // The caller re-reads the sequence and validates this prospective index.
    return previousCount;
  } catch (_qeTrackError) {
    return -1;
  }
}

/** Moves host-imported audio into the shared SoundDesigner Project-panel bin. */
export function organizeAudioMedia(request: InsertAudioRequest): HostResult {
  var project: Project;
  var sourceFile: File;
  var normalizedPath: string;
  var projectItem: ProjectItem | null;
  var targetBin: ProjectItem;
  var moved: boolean;
  try {
    if (!request || typeof request.path !== "string" || request.path.length === 0) {
      return { ok: false, host: "premiere", message: "No audio file path was provided." };
    }
    sourceFile = new File(request.path);
    if (!app.project) {
      return { ok: false, host: "premiere", message: "Open a Premiere Pro project before organizing audio." };
    }
    if (!requestMatchesCurrentProject(request)) {
      return { ok: false, host: "premiere", message: "The active Premiere Pro project changed before audio organization completed." };
    }
    project = app.project;
    normalizedPath = normalizePath(sourceFile.fsName);
    projectItem = findProjectItem(project.rootItem, normalizedPath);
    if (!projectItem) {
      return { ok: false, host: "premiere", message: "The audio project item is not available yet." };
    }
    targetBin = findOrCreateSoundDesignerBin(project.rootItem);
    moved = moveProjectItemsToSoundDesigner(project.rootItem, normalizedPath, targetBin) > 0;
    if (request.name) projectItem.name = request.name;
    return {
      ok: true,
      host: "premiere",
      imported: false,
      message: moved ? "Audio moved into the SoundDesigner bin." : "Audio is already in the SoundDesigner bin.",
    };
  } catch (error) {
    return {
      ok: false,
      host: "premiere",
      message: error && error.toString ? error.toString() : "Could not organize the Premiere Pro project item.",
    };
  }
}

/**
 * Premiere Pro host adapter. This TypeScript is compiled to ES3 before CEP loads it.
 * The public function accepts and returns plain JSON-compatible objects only.
 */
export function insertAudioClip(request: InsertAudioRequest): HostResult {
  var project: Project;
  var sequence: Sequence;
  var sourceFile: File;
  var normalizedPath: string;
  var projectItem: ProjectItem | null;
  var imported: boolean = false;
  var trackIndex: number;
  var playhead: Time;
  var playheadSeconds: number;
  var insertionSeconds: number;
  var clipEndSeconds: number;
  var createdTrack: boolean = false;
  var insertResult: boolean | void;

  try {
    if (!request || typeof request.path !== "string" || request.path.length === 0) {
      return { ok: false, host: "premiere", message: "No audio file path was provided." };
    }
    sourceFile = new File(request.path);
    if (!sourceFile.exists) {
      return { ok: false, host: "premiere", message: "The selected audio file no longer exists." };
    }
    if (!app.project) {
      return { ok: false, host: "premiere", message: "Open a Premiere Pro project before inserting audio." };
    }
    if (!requestMatchesCurrentProject(request)) {
      return { ok: false, host: "premiere", message: "The active Premiere Pro project changed before audio insertion started." };
    }
    project = app.project;
    sequence = project.activeSequence;
    if (!sequence) {
      return { ok: false, host: "premiere", message: "Open or activate a sequence before inserting audio." };
    }

    normalizedPath = normalizePath(sourceFile.fsName);
    imported = !findProjectItem(project.rootItem, normalizedPath);
    projectItem = importIntoSoundDesignerBin(project, [sourceFile])[0];
    if (!projectItem) {
      return { ok: false, host: "premiere", message: "Premiere Pro could not import this audio file." };
    }
    if (request.name) projectItem.name = request.name;

    playhead = sequence.getPlayerPosition();
    playheadSeconds = Number(playhead.seconds);
    insertionSeconds = playheadSeconds;
    if (request.insertionTarget === "selected-clip") {
      insertionSeconds = findSelectedClipStartSeconds(sequence);
      if (insertionSeconds < 0) {
        return { ok: false, host: "premiere", message: "Select a timeline clip before inserting at the selected clip." };
      }
    }
    clipEndSeconds = insertionSeconds + getAudioDurationSeconds(projectItem);
    trackIndex = findAvailableAudioTrack(sequence, Number(request.targetAudioTrack), insertionSeconds, clipEndSeconds);
    if (trackIndex < 0) {
      trackIndex = createAudioTrack(sequence);
      if (trackIndex >= 0) {
        sequence = project.activeSequence;
        if (!sequence || trackIndex >= sequence.audioTracks.numTracks) {
          trackIndex = -1;
        } else {
          createdTrack = true;
        }
      }
    }
    if (trackIndex < 0) {
      return { ok: false, host: "premiere", message: "Every available audio track overlaps this sound, and Premiere could not create a new audio track." };
    }
    insertResult = sequence.audioTracks[trackIndex].overwriteClip(projectItem, insertionSeconds);
    if (insertResult === false) {
      return { ok: false, host: "premiere", message: "Premiere Pro rejected the timeline insertion." };
    }
    return {
      ok: true,
      host: "premiere",
      imported: imported,
      trackIndex: trackIndex,
      message: (request.name || sourceFile.displayName) + " inserted on A" + String(trackIndex + 1) + (request.insertionTarget === "selected-clip" ? " at the selected clip" : " at the playhead") + (createdTrack ? " (new track)." : "."),
    };
  } catch (error) {
    return {
      ok: false,
      host: "premiere",
      message: error && error.toString ? error.toString() : "Unknown Premiere Pro error.",
    };
  }
}

var TICKS_PER_SECOND = 254016000000;

type SfxPlacement = { time: number; path: string; name: string; peakOffset: number; gainDb: number };
type SfxPlacementResult = { ok: boolean; message: string; placed: number; items: SfxNewItem[] };

function activeSfxSequence(compositionId: string): Sequence | null {
  var sequence: Sequence | null = app.project ? app.project.activeSequence : null;
  return sequence && String(sequence.sequenceID) === String(compositionId) ? sequence : null;
}

function sequenceFrameSeconds(sequence: Sequence): number {
  return Number(sequence.timebase) / TICKS_PER_SECOND;
}

function trackItemFile(clip: TrackItem): string {
  try { return normalizePath(clip.projectItem.getMediaPath()) || String(clip.projectItem.nodeId); }
  catch (_error) { return ""; }
}

function readSfxTrack(track: Track): SfxEditTrack {
  var result: SfxEditTrack = { clips: [], transitions: [] };
  var i: number;
  var clip: TrackItem;
  for (i = 0; i < track.clips.numItems; i += 1) {
    clip = track.clips[i];
    if (clip.disabled) continue;
    try { if (clip.isAdjustmentLayer()) continue; } catch (_error) {}
    result.clips.push({ start: Number(clip.start.seconds), end: Number(clip.end.seconds), file: trackItemFile(clip) || String(clip.name), name: String(clip.name), selected: Boolean(clip.isSelected()) });
  }
  try {
    for (i = 0; i < track.transitions.numItems; i += 1) {
      result.transitions.push({ start: Number(track.transitions[i].start.seconds), end: Number(track.transitions[i].end.seconds) });
    }
  } catch (_transitionError) {
    // Without transitions every change counts as a hard cut.
  }
  return result;
}

/** Reads cuts, graphics and sequence markers without changing the sequence. */
export function analyzeSfxMoments(options: { scope: "selected" | "comp" | "workarea"; density: "sparse" | "balanced" | "detailed" }): {
  ok: boolean; message: string; compositionId: string; compositionName: string; frameDuration: number; analyzedLayers: number; moments: SfxEditCue[];
} {
  var sequence: Sequence | null = app.project ? app.project.activeSequence : null;
  var failed = { ok: false, message: "Open a sequence before using SFX Assistant.", compositionId: "", compositionName: "", frameDuration: 0, analyzedLayers: 0, moments: [] as SfxEditCue[] };
  var tracks: SfxEditTrack[] = [];
  var markers: { time: number; name: string }[] = [];
  var marker: Marker;
  var frame: number;
  var start: number = 0;
  var end: number;
  var inPoint: number;
  var outPoint: number;
  var clips: number = 0;
  var selected: number = 0;
  var i: number;
  var k: number;
  var moments: SfxEditCue[];
  if (!sequence) return failed;
  frame = sequenceFrameSeconds(sequence);
  end = Number(sequence.end) / TICKS_PER_SECOND;
  if (options.scope === "workarea") {
    // Premiere reports a large negative number for an unset point.
    inPoint = Number(sequence.getInPoint());
    outPoint = Number(sequence.getOutPoint());
    if (inPoint >= 0) start = inPoint;
    if (outPoint > start) end = Math.min(end, outPoint);
  }
  for (i = 0; i < sequence.videoTracks.numTracks; i += 1) {
    tracks.push(readSfxTrack(sequence.videoTracks[i]));
    clips += tracks[i].clips.length;
    for (k = 0; k < tracks[i].clips.length; k += 1) if (tracks[i].clips[k].selected) selected += 1;
  }
  if (options.scope === "selected" && !selected) { failed.message = "Select video clips before analyzing."; return failed; }
  if (sequence.markers && sequence.markers.numMarkers) {
    marker = sequence.markers.getFirstMarker();
    while (marker) {
      if (!sfxMarkerKey(marker.name)) markers.push({ time: Number(marker.start.seconds), name: String(marker.name || marker.comments || "") });
      marker = sequence.markers.getNextMarker(marker);
    }
  }
  moments = sfxThin(
    sfxEditCues(tracks, markers, { frame: frame, start: start, end: end, selectedOnly: options.scope === "selected" }),
    frame * (options.density === "detailed" ? 3 : options.density === "sparse" ? 10 : 6), SFX_MAX_MOMENTS
  );
  return {
    ok: true, message: moments.length ? "Edit moments found." : "No edit moments found in this scope.",
    compositionId: String(sequence.sequenceID), compositionName: String(sequence.name), frameDuration: frame,
    analyzedLayers: options.scope === "selected" ? selected : clips, moments: moments,
  };
}

/** Effects go on empty audio tracks or tracks that only hold SoundDesigner audio, never between dialogue or music. */
function sfxTracks(sequence: Sequence): number[] {
  var result: number[] = [];
  var clips: TrackItemCollection;
  var i: number;
  var k: number;
  var ours: boolean;
  for (i = 0; i < sequence.audioTracks.numTracks; i += 1) {
    clips = sequence.audioTracks[i].clips;
    ours = true;
    for (k = 0; k < clips.numItems && ours; k += 1) {
      try { ours = /\\SoundDesigner\\/.test(String(clips[k].projectItem.treePath)); } catch (_error) { ours = false; }
    }
    if (ours) result.push(i);
  }
  return result;
}

function findPlacedClip(track: Track, start: number, tolerance: number, path: string): TrackItem | null {
  var i: number;
  for (i = 0; i < track.clips.numItems; i += 1) {
    if (Math.abs(Number(track.clips[i].start.seconds) - start) < tolerance && trackItemFile(track.clips[i]) === path) return track.clips[i];
  }
  return null;
}

function clipLevel(clip: TrackItem): any {
  var component: any = null;
  var property: any = null;
  var i: number;
  for (i = 0; i < clip.components.numItems; i += 1) if (clip.components[i].displayName === "Volume") component = clip.components[i];
  // Names are translated in other languages; Volume is the first audio component and Level its second property.
  if (!component) component = clip.components[0];
  for (i = 0; i < component.properties.numItems; i += 1) if (component.properties[i].displayName === "Level") property = component.properties[i];
  return property || component.properties[1];
}

/** Volume > Level is stored as a linear value where 1.0 means +15 dB. */
function setClipLevel(clip: TrackItem, gainDb: number): boolean {
  var value: number = gainDb <= -96 ? 0 : Math.pow(10, (Math.min(gainDb, 15) - 15) / 20);
  var property: any;
  try {
    property = clipLevel(clip);
    property.setValue(value, true);
    return Math.abs(Number(property.getValue()) - value) <= value * 0.06;
  } catch (_error) { return false; }
}

/** Places a reviewed batch. A sound without a free track is skipped and reported; nothing is overwritten. */
export function placeSfxMoments(request: { compositionId: string; placements: SfxPlacement[] }): SfxPlacementResult {
  var sequence: Sequence | null = activeSfxSequence(request.compositionId);
  var files: File[] = [];
  var items: SfxNewItem[] = [];
  var item: SfxPlacement;
  var projectItems: (ProjectItem | null)[];
  var projectItem: ProjectItem | null;
  var clip: TrackItem | null;
  var tracks: number[];
  var trackIndex: number;
  var frame: number;
  var start: number;
  var trim: number;
  var oldIn: number;
  var duration: number;
  var skipped: number = 0;
  var levelMissed: number = 0;
  var i: number;
  var k: number;
  if (!sequence) return { ok: false, message: "The active sequence changed. Analyze again before adding SFX.", placed: 0, items: [] };
  if (!request.placements || !request.placements.length || request.placements.length > 60) return { ok: false, message: "Choose between 1 and 60 sound placements.", placed: 0, items: [] };
  for (i = 0; i < request.placements.length; i += 1) {
    item = request.placements[i];
    if (!item || typeof item.path !== "string" || !isFinite(Number(item.time)) || Number(item.time) < 0
      || !isFinite(Number(item.peakOffset)) || !isFinite(Number(item.gainDb))) return { ok: false, message: "A sound or placement time is invalid.", placed: 0, items: [] };
    files[i] = new File(item.path);
    if (!files[i].exists) return { ok: false, message: "An SFX source file is missing: " + item.path, placed: 0, items: [] };
  }
  try {
    frame = sequenceFrameSeconds(sequence);
    tracks = sfxTracks(sequence);
    projectItems = importIntoSoundDesignerBin(app.project, files);
    for (i = 0; i < request.placements.length; i += 1) {
      item = request.placements[i];
      projectItem = projectItems[i];
      if (!projectItem) { skipped += 1; continue; }
      start = Math.round((Number(item.time) - Number(item.peakOffset)) / frame) * frame;
      trim = start < 0 ? -start : 0;
      start = Math.max(0, start);
      oldIn = 0;
      if (trim) {
        // The sound would begin before the sequence: cut its head so the hit still lands on the cue.
        oldIn = Number(projectItem.getInPoint().seconds);
        projectItem.setInPoint(oldIn + trim, 2);
      }
      try {
        duration = getAudioDurationSeconds(projectItem);
        trackIndex = -1;
        for (k = 0; k < tracks.length && trackIndex < 0; k += 1) {
          if (trackAcceptsRange(sequence.audioTracks[tracks[k]], start, start + duration)) trackIndex = tracks[k];
        }
        if (trackIndex < 0) {
          trackIndex = createAudioTrack(sequence);
          sequence = activeSfxSequence(request.compositionId);
          if (!sequence) throw new Error("The active sequence changed.");
          if (trackIndex >= sequence.audioTracks.numTracks) trackIndex = -1;
          // The new track's position is Premiere's choice, so check it before writing to it.
          if (trackIndex >= 0 && !trackAcceptsRange(sequence.audioTracks[trackIndex], start, start + duration)) trackIndex = -1;
          if (trackIndex >= 0) tracks.push(trackIndex);
        }
        if (trackIndex < 0) { skipped += 1; continue; }
        sequence.audioTracks[trackIndex].overwriteClip(projectItem, start);
      } finally {
        if (trim) {
          if (oldIn > 0) projectItem.setInPoint(oldIn, 2);
          else projectItem.clearInPoint();
        }
      }
      clip = findPlacedClip(sequence.audioTracks[trackIndex], start, frame / 2, normalizePath(files[i].fsName));
      if (!clip) { skipped += 1; continue; }
      items.push({ id: String(clip.nodeId), path: String(files[i].fsName), index: i, start: Number(clip.start.seconds) });
      if (!setClipLevel(clip, Number(item.gainDb))) levelMissed += 1;
    }
    return {
      ok: items.length > 0,
      message: "Added " + items.length + " SFX clips."
        + (skipped ? " Skipped " + skipped + " that had no free track or could not be placed." : "")
        + (levelMissed ? " Check the volume of " + levelMissed + ": Premiere did not accept the level." : ""),
      placed: items.length, items: items,
    };
  } catch (error) {
    return { ok: false, message: "Added " + items.length + " of " + request.placements.length + ". " + (error && error.toString ? error.toString() : "Unknown Premiere Pro error."), placed: items.length, items: items };
  }
}

/** Replaces the SoundDesigner plan markers, or only reads them when `markers` is missing. */
export function sfxMarkers(request: { compositionId: string; markers?: SfxMarker[] }): { ok: boolean; message: string; keys: number[] } {
  var sequence: Sequence | null = activeSfxSequence(request.compositionId);
  var keys: number[] = [];
  var old: Marker[] = [];
  var marker: Marker;
  var i: number;
  if (!sequence) return { ok: false, message: "Activate the analyzed sequence.", keys: [] };
  try {
    if (sequence.markers.numMarkers) {
      marker = sequence.markers.getFirstMarker();
      while (marker) {
        if (sfxMarkerKey(marker.name)) { old.push(marker); keys.push(sfxMarkerKey(marker.name)); }
        marker = sequence.markers.getNextMarker(marker);
      }
    }
    if (!request.markers) return { ok: true, message: "", keys: keys };
    keys = [];
    for (i = 0; i < old.length; i += 1) sequence.markers.deleteMarker(old[i]);
    for (i = 0; i < request.markers.length; i += 1) {
      marker = (sequence.markers as any).createMarker(Number(request.markers[i].time));
      if (!marker) continue;
      marker.name = sfxMarkerName(request.markers[i].key, request.markers[i].name);
      marker.comments = request.markers[i].comment;
      try { marker.setColorByIndex(3); } catch (_colorError) {}
      keys.push(request.markers[i].key);
    }
    return { ok: true, message: "", keys: keys };
  } catch (error) {
    return { ok: false, message: error && error.toString ? error.toString() : "The sequence markers could not be changed.", keys: [] };
  }
}

/** Changes placed clips one by one. A clip that was moved or keyframed by hand is reported and left alone. */
export function changeSfxItems(request: { compositionId: string; items: SfxItemChange[] }): SfxChangeResult {
  var sequence: Sequence | null = activeSfxSequence(request.compositionId);
  var clips: TrackItem[] = [];
  var tracks: Track[] = [];
  var results: SfxChangeResult["items"] = [];
  var change: SfxItemChange;
  var clip: TrackItem;
  var other: TrackItem;
  var level: any;
  var shift: Time;
  var frame: number;
  var start: number;
  var end: number;
  var i: number;
  var k: number;
  var n: number;
  if (!sequence) return { ok: false, message: "Open the sequence this SFX plan belongs to, then try again.", items: [] };
  frame = sequenceFrameSeconds(sequence);
  for (i = 0; i < sequence.audioTracks.numTracks; i += 1) {
    for (k = 0; k < sequence.audioTracks[i].clips.numItems; k += 1) {
      clip = sequence.audioTracks[i].clips[k];
      for (n = 0; n < request.items.length; n += 1) {
        if (String(clip.nodeId) !== request.items[n].id || trackItemFile(clip) !== normalizePath(request.items[n].path)) continue;
        clips[n] = clip;
        tracks[n] = sequence.audioTracks[i];
      }
    }
  }
  for (n = 0; n < request.items.length; n += 1) {
    change = request.items[n];
    clip = clips[n];
    results[n] = { state: "gone", start: change.start };
    if (!clip) continue;
    results[n].state = "failed";
    try {
      results[n].start = Number(clip.start.seconds);
      if (Math.abs(results[n].start - change.start) > frame / 2) { results[n].state = "moved"; continue; }
      if (!change.remove && !change.shift && !change.gain) { results[n].state = "ok"; continue; }
      if (tracks[n].isLocked()) { results[n].state = "locked"; continue; }
      if (change.remove) { if (clip.remove(false, false) !== false) results[n].state = "ok"; continue; }
      if (change.gain) {
        level = clipLevel(clip);
        if (level.isTimeVarying() || !(Number(level.getValue()) > 0)) { results[n].state = "level"; continue; }
      }
      if (change.shift) {
        start = Math.max(0, Math.round((results[n].start + change.shift) / frame) * frame);
        end = start + Number(clip.end.seconds) - results[n].start;
        for (k = 0; k < tracks[n].clips.numItems; k += 1) {
          other = tracks[n].clips[k];
          if (String(other.nodeId) !== change.id && start < Number(other.end.seconds) - frame / 2 && end > Number(other.start.seconds) + frame / 2) results[n].state = "blocked";
        }
        if (results[n].state === "blocked") continue;
        shift = new Time();
        shift.seconds = start - results[n].start;
        // Adobe documents a Time object holding the distance; the result is checked because the wording is ambiguous.
        (clip as any).move(shift);
        results[n].start = Number(clip.start.seconds);
        if (Math.abs(results[n].start - start) > frame / 2) continue;
      }
      // Relative, so a level the editor set by hand keeps its difference.
      if (change.gain && !setClipLevel(clip, 20 * Math.log(Number(level.getValue())) / Math.LN10 + 15 + change.gain)) continue;
      results[n].state = "ok";
    } catch (_error) {}
  }
  return { ok: true, message: "", items: results };
}

/** Removes the clips of one pass. A clip must match both its node ID and its source file. */
export function removeSfxItems(request: { compositionId: string; items: SfxPlacedItem[] }): { ok: boolean; message: string; removed: number } {
  var sequence: Sequence | null = null;
  var matches: TrackItem[] = [];
  var clip: TrackItem;
  var i: number;
  var k: number;
  var n: number;
  var failed: number = 0;
  if (!app.project) return { ok: false, message: "Open the Premiere Pro project first.", removed: 0 };
  for (i = 0; i < app.project.sequences.numSequences; i += 1) {
    if (String(app.project.sequences[i].sequenceID) === request.compositionId) sequence = app.project.sequences[i];
  }
  if (!sequence) return { ok: true, message: "The sequence of this pass was already gone.", removed: 0 };
  try {
    for (i = 0; i < sequence.audioTracks.numTracks; i += 1) {
      for (k = 0; k < sequence.audioTracks[i].clips.numItems; k += 1) {
        clip = sequence.audioTracks[i].clips[k];
        for (n = 0; n < request.items.length; n += 1) {
          if (String(clip.nodeId) !== request.items[n].id || trackItemFile(clip) !== normalizePath(request.items[n].path)) continue;
          if (sequence.audioTracks[i].isLocked()) failed += 1;
          else matches.push(clip);
          break;
        }
      }
    }
    k = 0;
    for (i = 0; i < matches.length; i += 1) {
      if (matches[i].remove(false, false) === false) failed += 1;
      else k += 1;
    }
    if (failed) return { ok: false, message: "Removed " + k + " SFX clips. " + failed + " could not be removed; unlock their tracks and undo again.", removed: k };
    return { ok: true, message: "Removed " + k + " SFX clips.", removed: k };
  } catch (error) {
    return { ok: false, message: error && error.toString ? error.toString() : "The SFX clips could not be removed.", removed: 0 };
  }
}
