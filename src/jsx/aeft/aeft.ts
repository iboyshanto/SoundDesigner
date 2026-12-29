import { SFX_MAX_MOMENTS, sfxClassifyMotion, sfxMarkRisers, sfxMarkerKey, sfxMarkerName, sfxThin } from "../../shared/sfx";
import type { SfxCandidate, SfxChangeResult, SfxItemChange, SfxKind, SfxMarker, SfxNewItem, SfxPlacedItem } from "../../shared/sfx";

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
};

type AudioDragState = {
  ok: boolean;
  host: string;
  compositionId?: number;
  layerCount: number;
  message: string;
};

type ProjectContext = {
  ok: boolean;
  host: string;
  projectPath?: string;
  projectDirectory?: string;
  projectName?: string;
  message: string;
};

/** Returns the saved project location used for project-scoped SoundDesigner media. */
export function getProjectContext(): ProjectContext {
  var projectFile: File;
  var projectName: string;
  try {
    if (!app.project) {
      return { ok: false, host: "aftereffects", message: "Open an After Effects project before downloading audio." };
    }
    if (!app.project.file) {
      return { ok: false, host: "aftereffects", message: "Save the After Effects project before downloading project audio." };
    }
    projectFile = app.project.file;
    projectName = String(projectFile.displayName || projectFile.name || "After Effects Project").replace(/\.[^.]+$/, "");
    return {
      ok: true,
      host: "aftereffects",
      projectPath: String(projectFile.fsName),
      projectDirectory: String(projectFile.parent.fsName),
      projectName: projectName,
      message: "Project storage is available.",
    };
  } catch (error) {
    return {
      ok: false,
      host: "aftereffects",
      message: error && error.toString ? error.toString() : "The After Effects project location could not be read.",
    };
  }
}

function normalizedFilePath(file: File): string {
  var normalized: string = String(file.fsName || "").replace(/\\/g, "/");
  if (String($.os || "").toLowerCase().indexOf("windows") >= 0) normalized = normalized.toLowerCase();
  return normalized;
}

function requestMatchesCurrentProject(request: InsertAudioRequest): boolean {
  var context: ProjectContext;
  if (!request.projectPath) return true;
  context = getProjectContext();
  return Boolean(context.ok && context.projectPath && normalizedFilePath(new File(context.projectPath)) === normalizedFilePath(new File(request.projectPath)));
}

type FootageByPath = { [path: string]: FootageItem[] };

/** All project items for these files, by normalized path, in one walk. */
function findFootage(sourceFiles: File[]): FootageByPath {
  var found: FootageByPath = {};
  var index: number;
  var item: Item;
  var footageFile: File | null;
  var path: string;
  for (index = 0; index < sourceFiles.length; index += 1) found[normalizedFilePath(sourceFiles[index])] = [];
  for (index = 1; index <= app.project.numItems; index += 1) {
    item = app.project.item(index);
    if (!(item instanceof FootageItem)) continue;
    try {
      footageFile = (item as FootageItem).mainSource.file;
      path = footageFile ? normalizedFilePath(footageFile) : "";
      if (path && found[path]) found[path].push(item as FootageItem);
    } catch (_error) {
      // Solids and generated footage do not expose a source file.
    }
  }
  return found;
}

function findOrCreateSoundDesignerFolder(): FolderItem {
  var index: number;
  var item: Item;
  for (index = 1; index <= app.project.numItems; index += 1) {
    item = app.project.item(index);
    if (
      item instanceof FolderItem
      && item.name === "SoundDesigner"
      && item.parentFolder.id === app.project.rootFolder.id
    ) {
      return item as FolderItem;
    }
  }
  return app.project.items.addFolder("SoundDesigner");
}

function isInsideFolder(item: Item, folder: FolderItem): boolean {
  var parent: FolderItem = item.parentFolder;
  while (parent) {
    if (parent.id === folder.id) return true;
    if (parent.id === app.project.rootFolder.id) return false;
    parent = parent.parentFolder;
  }
  return false;
}

function moveFootageToSoundDesigner(items: FootageItem[]): number {
  var targetFolder: FolderItem = findOrCreateSoundDesignerFolder();
  var index: number;
  var moved: number = 0;
  for (index = 0; index < items.length; index += 1) {
    if (isInsideFolder(items[index], targetFolder)) continue;
    items[index].parentFolder = targetFolder;
    moved += 1;
  }
  return moved;
}

function countCompositionLayersByPath(composition: CompItem, sourceFile: File): number {
  var targetPath: string = normalizedFilePath(sourceFile);
  var count: number = 0;
  var index: number;
  var layer: Layer;
  var source: AVItem | null;
  var footageFile: File | null;
  for (index = 1; index <= composition.numLayers; index += 1) {
    layer = composition.layer(index);
    if (!(layer instanceof AVLayer)) continue;
    source = (layer as AVLayer).source;
    if (!(source instanceof FootageItem)) continue;
    try {
      footageFile = (source as FootageItem).mainSource.file;
      if (footageFile && normalizedFilePath(footageFile) === targetPath) count += 1;
    } catch (_error) {
      // Solids and generated footage do not expose a source file.
    }
  }
  return count;
}

/** Snapshot used to de-duplicate native CEP drops and the AE insertion fallback. */
export function getAudioDragState(request: InsertAudioRequest): AudioDragState {
  var sourceFile: File;
  var composition: CompItem;
  try {
    if (!request || typeof request.path !== "string" || request.path.length === 0) {
      return { ok: false, host: "aftereffects", layerCount: 0, message: "No audio file path was provided." };
    }
    sourceFile = new File(request.path);
    if (!sourceFile.exists) {
      return { ok: false, host: "aftereffects", layerCount: 0, message: "The selected audio file no longer exists." };
    }
    if (!app.project || !(app.project.activeItem instanceof CompItem)) {
      return { ok: false, host: "aftereffects", layerCount: 0, message: "Activate a composition before dragging audio." };
    }
    if (!requestMatchesCurrentProject(request)) {
      return { ok: false, host: "aftereffects", layerCount: 0, message: "The active After Effects project changed before the drag started." };
    }
    composition = app.project.activeItem as CompItem;
    return {
      ok: true,
      host: "aftereffects",
      compositionId: Number(composition.id),
      layerCount: countCompositionLayersByPath(composition, sourceFile),
      message: "After Effects composition is ready for audio drop.",
    };
  } catch (error) {
    return {
      ok: false,
      host: "aftereffects",
      layerCount: 0,
      message: error && error.toString ? error.toString() : "Could not inspect the active composition.",
    };
  }
}

/** Moves host-imported audio into the shared SoundDesigner Project-panel folder. */
export function organizeAudioMedia(request: InsertAudioRequest): HostResult {
  var sourceFile: File;
  var footage: FootageItem[];
  var moved: boolean;
  var undoOpen: boolean = false;
  try {
    if (!request || typeof request.path !== "string" || request.path.length === 0) {
      return { ok: false, host: "aftereffects", message: "No audio file path was provided." };
    }
    sourceFile = new File(request.path);
    if (!app.project) {
      return { ok: false, host: "aftereffects", message: "Open an After Effects project before organizing audio." };
    }
    if (!requestMatchesCurrentProject(request)) {
      return { ok: false, host: "aftereffects", message: "The active After Effects project changed before audio organization completed." };
    }
    footage = findFootage([sourceFile])[normalizedFilePath(sourceFile)];
    if (!footage.length) {
      return { ok: false, host: "aftereffects", message: "The audio project item is not available yet." };
    }
    app.beginUndoGroup("SoundDesigner: Organize Audio");
    undoOpen = true;
    if (request.name) footage[0].name = request.name;
    moved = moveFootageToSoundDesigner(footage) > 0;
    return {
      ok: true,
      host: "aftereffects",
      imported: false,
      message: moved ? "Audio moved into the SoundDesigner folder." : "Audio is already in the SoundDesigner folder.",
    };
  } catch (error) {
    return {
      ok: false,
      host: "aftereffects",
      message: error && error.toString ? error.toString() : "Could not organize the After Effects project item.",
    };
  } finally {
    if (undoOpen) app.endUndoGroup();
  }
}

/**
 * After Effects host adapter. This TypeScript is compiled to ES3 before CEP loads it.
 * The public function accepts and returns plain JSON-compatible objects only.
 */
export function insertAudioClip(request: InsertAudioRequest): HostResult {
  var sourceFile: File;
  var composition: CompItem;
  var matches: FootageItem[];
  var footage: FootageItem | null;
  var imported: boolean = false;
  var layer: AVLayer;
  var importOptions: ImportOptions;
  var undoOpen: boolean = false;
  var insertionTime: number;
  var selectedLayers: Layer[];
  var selectedIndex: number;

  try {
    if (!request || typeof request.path !== "string" || request.path.length === 0) {
      return { ok: false, host: "aftereffects", message: "No audio file path was provided." };
    }
    sourceFile = new File(request.path);
    if (!sourceFile.exists) {
      return { ok: false, host: "aftereffects", message: "The selected audio file no longer exists." };
    }
    if (!app.project) {
      return { ok: false, host: "aftereffects", message: "Open an After Effects project before inserting audio." };
    }
    if (!requestMatchesCurrentProject(request)) {
      return { ok: false, host: "aftereffects", message: "The active After Effects project changed before audio insertion started." };
    }
    if (!(app.project.activeItem instanceof CompItem)) {
      return { ok: false, host: "aftereffects", message: "Activate a composition before inserting audio." };
    }
    composition = app.project.activeItem as CompItem;
    insertionTime = composition.time;
    if (request.insertionTarget === "selected-clip") {
      selectedLayers = composition.selectedLayers;
      if (!selectedLayers || selectedLayers.length === 0) {
        return { ok: false, host: "aftereffects", message: "Select a composition layer before inserting at the selected layer." };
      }
      insertionTime = Number(selectedLayers[0].inPoint);
      for (selectedIndex = 1; selectedIndex < selectedLayers.length; selectedIndex += 1) {
        if (Number(selectedLayers[selectedIndex].inPoint) < insertionTime) {
          insertionTime = Number(selectedLayers[selectedIndex].inPoint);
        }
      }
    }

    app.beginUndoGroup("SoundDesigner: Insert Audio");
    undoOpen = true;
    matches = findFootage([sourceFile])[normalizedFilePath(sourceFile)];
    footage = matches[0];
    if (!footage) {
      importOptions = new ImportOptions(sourceFile);
      footage = app.project.importFile(importOptions) as FootageItem;
      imported = true;
    }
    if (!footage) {
      throw new Error("After Effects did not return imported footage.");
    }
    if (request.name) footage.name = request.name;
    moveFootageToSoundDesigner(matches.length ? matches : [footage]);
    layer = composition.layers.add(footage);
    if (request.name) layer.name = request.name;
    layer.startTime = insertionTime;
    return {
      ok: true,
      host: "aftereffects",
      imported: imported,
      message: (request.name || sourceFile.displayName) + (request.insertionTarget === "selected-clip" ? " added at the selected layer start." : " added at composition time."),
    };
  } catch (error) {
    return {
      ok: false,
      host: "aftereffects",
      message: error && error.toString ? error.toString() : "Unknown After Effects error.",
    };
  } finally {
    if (undoOpen) app.endUndoGroup();
  }
}

type SfxMoment = {
  time: number;
  duration: number;
  intensity: number;
  type: SfxKind;
  layer: string;
  reason: string;
};

type SfxAnalysis = {
  ok: boolean;
  message: string;
  compositionId: number;
  compositionName: string;
  frameDuration: number;
  analyzedLayers: number;
  moments: SfxMoment[];
};

type SfxPlacement = {
  time: number;
  path: string;
  name: string;
  peakOffset: number;
  gainDb: number;
};

type SfxPlacementResult = { ok: boolean; message: string; placed: number; items: SfxNewItem[] };

function sfxProperty(layer: Layer, matchName: string): Property | null {
  try {
    var transform = layer.property("ADBE Transform Group");
    return transform ? transform.property(matchName) as Property : null;
  } catch (_error) { return null; }
}

function sfxDistance(first: any, second: any): number {
  var total = 0;
  var i: number;
  var difference: number;
  if (first instanceof Array && second instanceof Array) {
    for (i = 0; i < first.length && i < second.length; i += 1) {
      difference = Number(first[i]) - Number(second[i]);
      total += difference * difference;
    }
    return Math.sqrt(total);
  }
  return Math.abs(Number(first) - Number(second));
}

function sfxPropertyDelta(property: Property | null, start: number, end: number): number {
  if (!property) return 0;
  try { return sfxDistance(property.valueAtTime(start, false), property.valueAtTime(end, false)); }
  catch (_error) { return 0; }
}

function sfxAverage(property: Property | null, time: number, fallback: number): number {
  var value: any;
  if (!property) return fallback;
  try {
    value = property.valueAtTime(time, false);
    return value instanceof Array ? (Math.abs(Number(value[0])) + Math.abs(Number(value[1]))) / 2 : Number(value);
  } catch (_error) { return fallback; }
}

/** True when the scale key at this time shoots past the value the next key settles on. */
function sfxOvershootsAt(scale: Property | null, time: number): boolean {
  var key: number;
  var before: number;
  var peak: number;
  var after: number;
  if (!scale || scale.numKeys < 3) return false;
  key = scale.nearestKeyIndex(time);
  if (key < 2 || key >= scale.numKeys || Math.abs(scale.keyTime(key) - time) > 0.001) return false;
  if (scale.keyTime(key) - scale.keyTime(key - 1) > 1 || scale.keyTime(key + 1) - scale.keyTime(key) > 1) return false;
  before = sfxAverage(scale, scale.keyTime(key - 1), 100);
  peak = sfxAverage(scale, time, 100);
  after = sfxAverage(scale, scale.keyTime(key + 1), 100);
  return peak > before && peak - after > 1 && peak - after < (peak - before) * 0.5;
}

function sfxEasedAt(props: (Property | null)[], time: number): boolean {
  var i: number;
  var key: number;
  var property: Property | null;
  for (i = 0; i < props.length; i += 1) {
    property = props[i];
    if (!property || property.numKeys < 2) continue;
    try {
      key = property.nearestKeyIndex(time);
      if (Math.abs(property.keyTime(key) - time) < 0.001 && property.keyOutInterpolationType(key) === KeyframeInterpolationType.BEZIER) return true;
    } catch (_error) {}
  }
  return false;
}

function sfxOutsideFrame(props: (Property | null)[], time: number, composition: CompItem): boolean {
  var point: any;
  try {
    if (props[0] && !props[0]!.dimensionsSeparated) point = props[0]!.valueAtTime(time, false);
    else point = [props[1]!.valueAtTime(time, false), props[2]!.valueAtTime(time, false)];
    return point[0] < 0 || point[1] < 0 || point[0] > composition.width || point[1] > composition.height;
  } catch (_error) { return false; }
}

function sfxCoverage(layer: Layer, time: number, scale: number, composition: CompItem): number {
  var area: any;
  try {
    area = (layer as AVLayer).sourceRectAtTime(time, false);
    return area.width * area.height * scale * scale / 10000 / (composition.width * composition.height);
  } catch (_error) { return 0; }
}

/** The middle of the fastest eighth of a move, where a whoosh should peak. */
function sfxFastestTime(props: (Property | null)[], start: number, end: number): number {
  var step: number = (end - start) / 8;
  var fastest: number = 3;
  var most: number = 0;
  var i: number;
  var p: number;
  var moved: number;
  for (i = 0; i < 8; i += 1) {
    moved = 0;
    for (p = 0; p < props.length; p += 1) moved += sfxPropertyDelta(props[p], start + i * step, start + (i + 1) * step);
    if (moved > most * 1.01) { most = moved; fastest = i; }
  }
  return start + (fastest + 0.5) * step;
}

/** Reads animation without modifying the composition. Comp, work area and selected layers are supported. */
export function analyzeSfxMoments(options: { scope: "selected" | "comp" | "workarea"; density: "sparse" | "balanced" | "detailed" }): SfxAnalysis {
  var empty: SfxAnalysis = { ok: false, message: "Activate an After Effects composition.", compositionId: 0, compositionName: "", frameDuration: 0, analyzedLayers: 0, moments: [] };
  var composition: CompItem;
  var layers: Layer[];
  var layer: Layer;
  var position: Property | null;
  var scale: Property | null;
  var opacity: Property | null;
  var rotation: Property | null;
  var props: (Property | null)[];
  var times: number[];
  var moments: SfxMoment[] = [];
  var candidates: SfxCandidate<SfxMoment>[] = [];
  var rangeStart: number;
  var rangeEnd: number;
  var gap: number;
  var minimum: number;
  var i: number;
  var p: number;
  var k: number;
  var n: number;
  var start: number;
  var end: number;
  var duration: number;
  var positionDelta: number;
  var scaleDelta: number;
  var opacityDelta: number;
  var rotationDelta: number;
  var strength: number;
  var type: SfxKind;
  var overshoot: boolean;
  var scaleTo: number;
  var isText: boolean;
  if (!app.project || !(app.project.activeItem instanceof CompItem)) return empty;
  composition = app.project.activeItem as CompItem;
  if (options && options.scope === "selected") {
    layers = composition.selectedLayers;
    if (!layers.length) { empty.message = "Select animated layers before analyzing."; return empty; }
  } else {
    layers = [];
    for (i = 1; i <= composition.numLayers; i += 1) layers.push(composition.layer(i));
  }
  if (layers.length > 300) { empty.message = "Select up to 300 layers for analysis."; return empty; }
  rangeStart = options && options.scope === "workarea" ? composition.workAreaStart : 0;
  rangeEnd = options && options.scope === "workarea" ? rangeStart + composition.workAreaDuration : composition.duration;
  gap = Math.max(composition.frameDuration * (options && options.density === "detailed" ? 3 : options && options.density === "sparse" ? 10 : 6), 0.035);
  minimum = options && options.density === "detailed" ? 0.025 : options && options.density === "sparse" ? 0.075 : 0.045;
  for (i = 0; i < layers.length; i += 1) {
    layer = layers[i];
    if (!layer || layer.nullLayer || String(layer.name).indexOf("SoundDesigner SFX") === 0) continue;
    if (layer instanceof AVLayer && layer.hasAudio && !layer.hasVideo) continue;
    position = sfxProperty(layer, "ADBE Position");
    scale = sfxProperty(layer, "ADBE Scale");
    opacity = sfxProperty(layer, "ADBE Opacity");
    rotation = sfxProperty(layer, "ADBE Rotate Z");
    props = [position, sfxProperty(layer, "ADBE Position_0"), sfxProperty(layer, "ADBE Position_1"), scale, opacity, rotation];
    times = [];
    for (p = 0; p < props.length; p += 1) {
      if (!props[p] || props[p]!.numKeys < 2) continue;
      if (props[p]!.numKeys > 2000) continue;
      for (k = 1; k <= props[p]!.numKeys; k += 1) {
        start = props[p]!.keyTime(k);
        if (start >= rangeStart && start <= rangeEnd && start >= layer.inPoint && start <= layer.outPoint) times.push(start);
      }
    }
    times.sort(function (a, b) { return a - b; });
    isText = false;
    try { isText = Boolean(layer.property("ADBE Text Properties")); } catch (_error) {}
    for (n = 1; n < times.length; n += 1) {
      start = times[n - 1];
      end = times[n];
      duration = end - start;
      if (duration < composition.frameDuration * 0.5 || duration > 3) continue;
      positionDelta = sfxPropertyDelta(position, start, end)
        + sfxPropertyDelta(props[1], start, end) + sfxPropertyDelta(props[2], start, end);
      scaleDelta = sfxPropertyDelta(scale, start, end);
      opacityDelta = sfxPropertyDelta(opacity, start, end);
      rotationDelta = sfxPropertyDelta(rotation, start, end);
      strength = positionDelta / Math.max(1, Math.sqrt(composition.width * composition.width + composition.height * composition.height))
        + scaleDelta / 130 + opacityDelta / 150 + rotationDelta / 180;
      if (strength < minimum) continue;
      overshoot = sfxOvershootsAt(scale, end);
      // The settle after an overshoot belongs to the same pop.
      if (!overshoot && positionDelta < 10 && sfxOvershootsAt(scale, start)) continue;
      scaleTo = sfxAverage(scale, end, 100);
      type = sfxClassifyMotion({
        duration: duration, isText: isText, position: positionDelta, width: composition.width,
        scaleFrom: sfxAverage(scale, start, 100), scaleTo: scaleTo,
        opacityFrom: sfxAverage(opacity, start, 100), opacityTo: sfxAverage(opacity, end, 100),
        overshoot: overshoot,
        // A parented layer reports its position relative to the parent, not the frame.
        leaves: positionDelta > 10 && !layer.parent && sfxOutsideFrame(props, end, composition) && !sfxOutsideFrame(props, start, composition),
        coverage: sfxCoverage(layer, end, scaleTo, composition),
      });
      candidates.push({ start: start, end: end, strength: strength, eased: sfxEasedAt(props, start), moment: {
        time: type === "pop" ? start : type === "click" || type === "impact" ? end
          : type === "whoosh" || type === "swish" ? sfxFastestTime(props, start, end) : start + duration * 0.75,
        duration: duration,
        intensity: Math.max(1, Math.min(5, Math.round(1 + strength * 7))),
        type: type,
        layer: String(layer.name),
        reason: isText ? "Text animation" : positionDelta > 10 ? "Position change" : scaleDelta > 5 ? "Scale change" : "Visual transition",
      } });
    }
    // Layer boundaries catch scene cuts and UI reveals with no transform keys.
    // Full-duration backgrounds do not generate events.
    if (layer.inPoint > rangeStart + composition.frameDuration * 2 && layer.inPoint < rangeEnd - composition.frameDuration * 2) {
      candidates.push({ start: layer.inPoint, end: layer.inPoint, strength: 0, eased: false, moment: { time: layer.inPoint, duration: 0.15, intensity: 1, type: "click", layer: String(layer.name), reason: "Layer begins" } });
    }
    if (layer.outPoint > rangeStart + composition.frameDuration * 2 && layer.outPoint < rangeEnd - composition.frameDuration * 2) {
      candidates.push({ start: layer.outPoint, end: layer.outPoint, strength: 0, eased: false, moment: { time: layer.outPoint, duration: 0.15, intensity: 1, type: "swish", layer: String(layer.name), reason: "Layer ends" } });
    }
  }
  sfxMarkRisers(candidates);
  for (i = 0; i < candidates.length; i += 1) moments.push(candidates[i].moment);
  moments = sfxThin(moments, gap, SFX_MAX_MOMENTS);
  return { ok: true, message: moments.length ? "Animation moments found." : "No animated moments found in this scope.",
    compositionId: composition.id, compositionName: composition.name, frameDuration: composition.frameDuration,
    analyzedLayers: layers.length, moments: moments };
}

/** Places a reviewed batch in one AE undo group; paths and timing are checked before mutation. */
export function placeSfxMoments(request: { compositionId: number; placements: SfxPlacement[] }): SfxPlacementResult {
  var composition: CompItem;
  var i: number;
  var item: SfxPlacement;
  var files: File[] = [];
  var found: FootageByPath;
  var matches: FootageItem[];
  var footage: FootageItem;
  var layer: AVLayer;
  var audioLevels: Property | null;
  var tried: { [path: string]: boolean } = {};
  var path: string;
  var skipped: number = 0;
  var offset: number;
  var gain: number;
  var count: number = 0;
  var items: SfxNewItem[] = [];
  var undoOpen: boolean = false;
  if (!app.project || !(app.project.activeItem instanceof CompItem)) return { ok: false, message: "Activate the analyzed composition.", placed: 0, items: [] };
  composition = app.project.activeItem as CompItem;
  if (!request || composition.id !== Number(request.compositionId)) return { ok: false, message: "The active composition changed. Analyze again before adding SFX.", placed: 0, items: [] };
  if (!request.placements || !request.placements.length || request.placements.length > 60) return { ok: false, message: "Choose between 1 and 60 sound placements.", placed: 0, items: [] };
  for (i = 0; i < request.placements.length; i += 1) {
    item = request.placements[i];
    if (!item || typeof item.path !== "string" || !isFinite(Number(item.time)) || Number(item.time) < 0
      || !isFinite(Number(item.peakOffset)) || !isFinite(Number(item.gainDb))) return { ok: false, message: "A sound or placement time is invalid.", placed: 0, items: [] };
    files[i] = new File(item.path);
    if (!files[i].exists) return { ok: false, message: "An SFX source file is missing: " + item.path, placed: 0, items: [] };
  }
  try {
    app.beginUndoGroup("SoundDesigner: Add SFX");
    undoOpen = true;
    found = findFootage(files);
    for (i = 0; i < request.placements.length; i += 1) {
      item = request.placements[i];
      path = normalizedFilePath(files[i]);
      matches = found[path];
      if (!tried[path]) {
        tried[path] = true;
        // One damaged file must not stop the others.
        if (!matches.length) try { matches.push(app.project.importFile(new ImportOptions(files[i])) as FootageItem); } catch (_importError) {}
        if (matches.length) moveFootageToSoundDesigner(matches);
      }
      footage = matches[0];
      if (!footage || Number(item.time) > composition.duration) { skipped += 1; continue; }
      layer = composition.layers.add(footage);
      // ExtendScript can misread a typed middle dot, because the built script has no encoding mark.
      layer.name = "SoundDesigner SFX " + String.fromCharCode(183) + " " + String(item.name || files[i].displayName);
      offset = Math.max(0, Math.min(Number(item.peakOffset), Math.max(0, Number(footage.duration) - composition.frameDuration)));
      layer.startTime = Number(item.time) - offset;
      if (layer.startTime < 0) layer.inPoint = 0;
      // Layer IDs need After Effects 22; older versions keep the normal undo only.
      if ((layer as any).id) items.push({ id: String((layer as any).id), path: String(files[i].fsName), index: i, start: layer.startTime });
      gain = Math.max(-48, Math.min(12, Number(item.gainDb)));
      try {
        var audioGroup = layer.property("ADBE Audio Group");
        audioLevels = audioGroup ? audioGroup.property("ADBE Audio Levels") as Property : null;
        if (audioLevels) audioLevels.setValue([gain, gain]);
      } catch (_error) {}
      count += 1;
    }
    return { ok: count > 0, message: "Added " + count + " SFX layers." + (skipped ? " Skipped " + skipped + " that could not be imported or start after the composition ends." : ""), placed: count, items: items };
  } catch (error) {
    return { ok: false, message: "Added " + count + " of " + request.placements.length + ". Undo once to remove this batch. " + (error && error.toString ? error.toString() : "Unknown AE error."), placed: count, items: items };
  } finally {
    if (undoOpen) app.endUndoGroup();
  }
}

/**
 * Replaces the SoundDesigner plan markers, or only reads them when `markers` is missing.
 * Returns the plan entries that still have a marker, so a deleted marker drops its sound.
 */
export function sfxMarkers(request: { compositionId: number; markers?: SfxMarker[] }): { ok: boolean; message: string; keys: number[] } {
  var composition: CompItem;
  var property: any;
  var keys: number[] = [];
  var i: number;
  var k: number;
  var key: number;
  var time: number;
  var marker: SfxMarker;
  var undoOpen: boolean = false;
  if (!app.project || !(app.project.activeItem instanceof CompItem) || (app.project.activeItem as CompItem).id !== Number(request.compositionId)) {
    return { ok: false, message: "Activate the analyzed composition.", keys: [] };
  }
  composition = app.project.activeItem as CompItem;
  property = composition.markerProperty;
  try {
    if (request.markers) {
      app.beginUndoGroup("SoundDesigner: SFX Plan Markers");
      undoOpen = true;
      for (k = property.numKeys; k >= 1; k -= 1) if (sfxMarkerKey(property.keyValue(k).comment)) property.removeKey(k);
      for (i = 0; i < request.markers.length; i += 1) {
        marker = request.markers[i];
        time = Number(marker.time);
        // Setting a marker on an occupied frame would replace the editor's own marker.
        while (property.numKeys && Math.abs(property.keyTime(property.nearestKeyIndex(time)) - time) < composition.frameDuration / 2) time += composition.frameDuration;
        property.setValueAtTime(time, new MarkerValue(sfxMarkerName(marker.key, marker.name) + "\n" + marker.comment));
      }
    }
    for (k = 1; k <= property.numKeys; k += 1) {
      key = sfxMarkerKey(property.keyValue(k).comment);
      if (key) keys.push(key);
    }
    return { ok: true, message: "", keys: keys };
  } catch (error) {
    return { ok: false, message: error && error.toString ? error.toString() : "The composition markers could not be changed.", keys: [] };
  } finally {
    if (undoOpen) app.endUndoGroup();
  }
}

/** Changes placed layers one by one. A layer that was moved or keyframed by hand is reported and left alone. */
export function changeSfxItems(request: { compositionId: number; items: SfxItemChange[] }): SfxChangeResult {
  var composition: CompItem;
  var change: SfxItemChange;
  var layer: any;
  var levels: any;
  var found: any[] = [];
  var results: SfxChangeResult["items"] = [];
  var gain: number;
  var i: number;
  var n: number;
  if (!app.project || !(app.project.activeItem instanceof CompItem) || (app.project.activeItem as CompItem).id !== Number(request.compositionId)) {
    return { ok: false, message: "Open the composition this SFX plan belongs to, then try again.", items: [] };
  }
  composition = app.project.activeItem as CompItem;
  for (i = 1; i <= composition.numLayers; i += 1) {
    layer = composition.layer(i);
    for (n = 0; n < request.items.length; n += 1) {
      if (String(layer.id) === request.items[n].id && layer.source instanceof FootageItem && layer.source.mainSource.file
        && normalizedFilePath(layer.source.mainSource.file) === normalizedFilePath(new File(request.items[n].path))) found[n] = layer;
    }
  }
  app.beginUndoGroup("SoundDesigner: Change SFX");
  try {
    for (n = 0; n < request.items.length; n += 1) {
      change = request.items[n];
      layer = found[n];
      results[n] = { state: "gone", start: change.start };
      if (!layer) continue;
      results[n].state = "failed";
      try {
        results[n].start = Number(layer.startTime);
        if (Math.abs(results[n].start - change.start) > composition.frameDuration / 2) { results[n].state = "moved"; continue; }
        if (!change.remove && !change.shift && !change.gain) { results[n].state = "ok"; continue; }
        if (layer.locked) { results[n].state = "locked"; continue; }
        if (change.remove) { layer.remove(); results[n].state = "ok"; continue; }
        if (change.gain) {
          levels = layer.property("ADBE Audio Group").property("ADBE Audio Levels");
          if (levels.numKeys) { results[n].state = "level"; continue; }
          gain = Number(levels.value[0]) + change.gain;
          // Relative, so a level the editor set by hand keeps its difference.
          levels.setValue([gain, Number(levels.value[1]) + change.gain]);
        }
        if (change.shift) layer.startTime = results[n].start + change.shift;
        results[n] = { state: "ok", start: Number(layer.startTime) };
      } catch (_error) {}
    }
  } finally { app.endUndoGroup(); }
  return { ok: true, message: "", items: results };
}

/** Removes the layers of one pass. A layer must match both its ID and its source file. */
export function removeSfxItems(request: { compositionId: string; items: SfxPlacedItem[] }): { ok: boolean; message: string; removed: number } {
  var composition: CompItem | null = null;
  var item: Item;
  var layer: any;
  var i: number;
  var k: number;
  var removed: number = 0;
  var locked: number = 0;
  var undoOpen: boolean = false;
  if (!app.project) return { ok: false, message: "Open the After Effects project first.", removed: 0 };
  for (i = 1; i <= app.project.numItems; i += 1) {
    item = app.project.item(i);
    if (item instanceof CompItem && item.id === Number(request.compositionId)) composition = item as CompItem;
  }
  if (!composition) return { ok: true, message: "The composition of this pass was already gone.", removed: 0 };
  try {
    app.beginUndoGroup("SoundDesigner: Undo SFX Pass");
    undoOpen = true;
    for (i = composition.numLayers; i >= 1; i -= 1) {
      layer = composition.layer(i);
      for (k = 0; k < request.items.length; k += 1) {
        if (String(layer.id) !== request.items[k].id) continue;
        if (!(layer.source instanceof FootageItem) || !layer.source.mainSource.file
          || normalizedFilePath(layer.source.mainSource.file) !== normalizedFilePath(new File(request.items[k].path))) break;
        if (layer.locked) { locked += 1; break; }
        layer.remove();
        removed += 1;
        break;
      }
    }
    if (locked) return { ok: false, message: "Removed " + removed + " SFX layers. Unlock " + locked + " more and undo again.", removed: removed };
    return { ok: true, message: "Removed " + removed + " SFX layers.", removed: removed };
  } catch (error) {
    return { ok: false, message: error && error.toString ? error.toString() : "The SFX layers could not be removed.", removed: removed };
  } finally {
    if (undoOpen) app.endUndoGroup();
  }
}
