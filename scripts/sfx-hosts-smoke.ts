import assert from "node:assert/strict";

// Runs the real Premiere and After Effects scripts against small stand-ins for the host objects.
const host = globalThis as any;
host.$ = { os: "Windows" };
host.File = class { fsName: string; displayName: string; exists = true; constructor(path: string) { this.fsName = path; this.displayName = path; } };
const collection = (count: string, items: any[]) => new Proxy(items, { get: (target, key) => key === count ? target.length : (target as any)[key] });
host.Time = class { seconds = 0; };
const seconds = (value: number) => ({ seconds: value });

// --- Premiere: 25 fps, A1 holds dialogue, A2 is empty.
{
  let nextId = 1;
  const media: any[] = [];
  const binItem: any = { name: "SoundDesigner", nodeId: "bin", children: collection("numItems", media), getMediaPath: () => "" };
  const root: any = { nodeId: "root", children: collection("numItems", [binItem]) };
  const trackOf = (clips: any[]) => ({
    clips: collection("numItems", clips), transitions: collection("numItems", []), isLocked: () => false,
    overwriteClip(projectItem: any, start: number) {
      const length = projectItem.out - projectItem.in;
      assert.ok(!clips.some(clip => clip.start.seconds < start + length && clip.end.seconds > start), "Premiere must never be asked to overwrite a clip");
      const level = { displayName: "Level", value: 0.177, setValue(value: number) { this.value = value; }, getValue() { return this.value; }, animated: false, isTimeVarying() { return this.animated; } };
      const clip = {
        nodeId: `node-${nextId++}`, projectItem, start: seconds(start), end: seconds(start + length), level,
        components: collection("numItems", [{ displayName: "Volume", properties: collection("numItems", [{ displayName: "Bypass" }, level]) }]),
        remove: () => { clips.splice(clips.indexOf(clip), 1); return true; },
        move(time: any) { this.start = seconds(this.start.seconds + time.seconds); this.end = seconds(this.end.seconds + time.seconds); return 0; },
      };
      clips.push(clip);
    },
  });
  const dialogue = [{ nodeId: "voice", projectItem: { treePath: "\\Film.prproj\\Voice.wav", getMediaPath: () => "C:/voice.wav" }, start: seconds(0), end: seconds(3) }];
  const effects: any[] = [];
  const markers: any[] = [{ name: "Mine", start: seconds(1), comments: "" }];
  const audioTracks = [trackOf(dialogue), trackOf(effects)];
  const sequence = {
    sequenceID: "seq", name: "Cut", timebase: String(254016000000 / 25), end: String(254016000000 * 20),
    audioTracks: collection("numTracks", audioTracks), videoTracks: collection("numTracks", []),
    markers: Object.assign(collection("numMarkers", markers), {
      getFirstMarker: () => markers[0], getNextMarker: (marker: any) => markers[markers.indexOf(marker) + 1],
      deleteMarker: (marker: any) => markers.splice(markers.indexOf(marker), 1),
      createMarker: (time: number) => { const marker = { name: "", start: seconds(time), comments: "", setColorByIndex() {} }; markers.push(marker); return marker; },
    }),
  };
  host.app = {
    enableQE() { throw new Error("QE is unavailable"); },
    project: {
      rootItem: root, activeSequence: sequence, sequences: collection("numSequences", [sequence]),
      importFiles: ([path]: string[]) => {
        if (path.includes("damaged")) throw new Error("Damaged file");
        media.push({
          name: path, nodeId: path, treePath: `\\Film.prproj\\SoundDesigner\\${path}`, in: 0, out: 1, getMediaPath: () => path,
          getInPoint() { return seconds(this.in); }, getOutPoint() { return seconds(this.out); }, setInPoint(value: number) { this.in = value; }, clearInPoint() { this.in = 0; },
        });
        return true;
      },
    },
  };
  const ppro = await import("../src/jsx/ppro/ppro");
  const placement = (time: number, peakOffset: number, gainDb = -10) => ({ time, path: "C:\\sfx\\hit.wav", name: "Hit", peakOffset, gainDb });
  const placed = ppro.placeSfxMoments({ compositionId: "seq", placements: [placement(5.013, 0.4), placement(5.2, 0.4), placement(0.3, 0.5)] });
  assert.equal(placed.ok, true);
  assert.equal(placed.placed, 2, "A sound that overlaps another with no spare track is skipped");
  assert.match(placed.message, /Skipped 1/);
  assert.equal(dialogue.length, 1, "Tracks holding the editor's own audio are left alone");
  assert.ok(Math.abs(effects[0].start.seconds - 4.6) < 1e-9, "Clips start on a frame");
  assert.ok(Math.abs(20 * Math.log10(effects[0].level.value) + 15 - -10) < 0.5, "Level 1.0 means +15 dB");
  assert.equal(effects[1].start.seconds, 0);
  assert.ok(Math.abs(effects[1].end.seconds - 0.8) < 1e-9, "A sound that would start before the sequence loses its head");
  assert.equal(media[0].in, 0, "The bin item's in point is restored");
  assert.equal(ppro.placeSfxMoments({ compositionId: "other", placements: [placement(1, 0)] }).ok, false);
  const mixed = ppro.placeSfxMoments({ compositionId: "seq", placements: [{ ...placement(8, 0), path: "C:\\sfx\\damaged.wav" }, placement(9, 0)] });
  assert.deepEqual(mixed.items.map(item => item.index), [1], "One damaged file does not stop the others");
  assert.equal(ppro.removeSfxItems({ compositionId: "seq", items: mixed.items }).removed, 1);

  assert.deepEqual(ppro.sfxMarkers({ compositionId: "seq", markers: [{ key: 1, time: 2, name: "a", comment: "" }, { key: 2, time: 3, name: "b", comment: "" }] }).keys, [1, 2]);
  markers.splice(1, 1);
  assert.deepEqual(ppro.sfxMarkers({ compositionId: "seq" }).keys, [2], "A deleted marker drops its sound");
  ppro.sfxMarkers({ compositionId: "seq", markers: [] });
  assert.deepEqual(markers.map(marker => marker.name), ["Mine"]);

  // Clips are at 4.6-5.6 s and 0-0.8 s.
  const [hit, opening] = placed.items;
  assert.deepEqual([hit.index, opening.index], [0, 2], "Items name the placement they came from");
  const change = (...items: any[]) => ppro.changeSfxItems({ compositionId: "seq", items }).items;
  const db = () => 20 * Math.log10(effects[0].level.value) + 15;
  assert.deepEqual(change({ ...hit, shift: 0.2, gain: -3 }).map(item => item.state), ["ok"]);
  assert.ok(Math.abs(effects[0].start.seconds - 4.8) < 1e-9 && Math.abs(db() - -13) < 1e-6);
  assert.deepEqual(change({ ...hit, gain: -3 }, { ...opening, id: "nothing" }, opening).map(item => item.state), ["moved", "gone", "ok"], "A clip at another time than expected is left alone");
  assert.ok(Math.abs(db() - -13) < 1e-6);
  const moved = { ...hit, start: effects[0].start.seconds };
  assert.equal(change({ ...moved, shift: -4.2 })[0].state, "blocked");
  effects[0].level.animated = true;
  assert.equal(change({ ...moved, gain: 2 })[0].state, "level");
  audioTracks[1].isLocked = () => true;
  assert.equal(change({ ...moved, remove: true })[0].state, "locked");
  audioTracks[1].isLocked = () => false;
  assert.equal(effects[0].start.seconds, moved.start);
  assert.equal(ppro.changeSfxItems({ compositionId: "other", items: [moved] }).ok, false);

  assert.equal(ppro.removeSfxItems({ compositionId: "seq", items: [{ id: "voice", path: "C:\\sfx\\hit.wav" }] }).removed, 0, "A reused ID with another file is not removed");
  assert.equal(ppro.removeSfxItems({ compositionId: "seq", items: placed.items }).removed, 2);
  assert.equal(effects.length, 0);
}

// --- After Effects: 25 fps, 1920x1080.
{
  host.KeyframeInterpolationType = { BEZIER: 2, LINEAR: 1 };
  host.MarkerValue = class { constructor(public comment: string) {} };
  host.ImportOptions = class { constructor(public file: any) {} };
  for (const name of ["CompItem", "FootageItem", "FolderItem", "AVLayer"]) host[name] = class { constructor(values: object = {}) { Object.assign(this, values); } };
  const property = (keys: [number, any][], interpolation = 1) => ({
    numKeys: keys.length, keyTime: (index: number) => keys[index - 1][0], keyValue: (index: number) => keys[index - 1][1],
    keyOutInterpolationType: () => interpolation,
    nearestKeyIndex: (time: number) => keys.reduce((best, key, index) => Math.abs(key[0] - time) < Math.abs(keys[best][0] - time) ? index : best, 0) + 1,
    valueAtTime: (time: number) => {
      const next = keys.findIndex(key => key[0] >= time);
      if (next === 0) return keys[0][1];
      if (next < 0) return keys[keys.length - 1][1];
      const [from, to] = [keys[next - 1], keys[next]];
      const mix = (time - from[0]) / (to[0] - from[0]);
      return Array.isArray(from[1]) ? from[1].map((value: number, index: number) => value + (to[1][index] - value) * mix) : from[1] + (to[1] - from[1]) * mix;
    },
  });
  const layers: any[] = [];
  let nextId = 1;
  const layer = (name: string, properties: Record<string, any>, coverage = 0.5) => {
    const levels = { value: [0, 0], numKeys: 0, setValue(next: number[]) { this.value = next; } };
    const value: any = new host.AVLayer({
      name, id: nextId++, inPoint: 0, outPoint: 20, hasVideo: true, locked: false,
      property: (group: string) => group === "ADBE Audio Group" ? { property: () => levels } : group === "ADBE Transform Group" ? { property: (match: string) => properties[match] || null } : null,
      sourceRectAtTime: () => ({ width: 1920, height: 1080 * coverage }),
      remove: () => layers.splice(layers.indexOf(value), 1),
    });
    layers.unshift(value);
    return value;
  };
  const markerKeys: [number, any][] = [[2, { comment: "Mine" }]];
  const markerProperty: any = {
    get numKeys() { return markerKeys.length; }, keyTime: (index: number) => markerKeys[index - 1][0], keyValue: (index: number) => markerKeys[index - 1][1],
    nearestKeyIndex: (time: number) => markerKeys.reduce((best, key, index) => Math.abs(key[0] - time) < Math.abs(markerKeys[best][0] - time) ? index : best, 0) + 1,
    removeKey: (index: number) => markerKeys.splice(index - 1, 1),
    setValueAtTime: (time: number, value: any) => { markerKeys.push([time, value]); markerKeys.sort((a, b) => a[0] - b[0]); },
  };
  const composition: any = new host.CompItem({
    id: 7, name: "Main", width: 1920, height: 1080, duration: 20, frameDuration: 1 / 25, markerProperty,
    get numLayers() { return layers.length; }, layer: (index: number) => layers[index - 1],
    layers: { add: (source: any) => Object.assign(layer("new", {}), { source }) },
  });
  Object.defineProperty(composition, "numLayers", { get: () => layers.length });
  const rootFolder: any = new host.FolderItem({ id: 1 });
  const folder: any = new host.FolderItem({ id: 2, name: "SoundDesigner", parentFolder: rootFolder });
  const items: any[] = [composition, folder];
  host.app = {
    beginUndoGroup() {}, endUndoGroup() {},
    project: {
      activeItem: composition, rootFolder, item: (index: number) => items[index - 1], get numItems() { return items.length; },
      importFile: (options: any) => { if (options.file.fsName.includes("damaged")) throw new Error("Damaged file"); const footage = new host.FootageItem({ mainSource: { file: options.file }, duration: 1, parentFolder: folder }); items.push(footage); return footage; },
    },
  };
  layer("Badge", { "ADBE Scale": property([[1, [0, 0]], [1.2, [115, 115]], [1.36, [100, 100]]]) });
  layer("Title", { "ADBE Scale": property([[7, [0, 0]], [7.3, [100, 100]]]) });
  layer("Camera push", { "ADBE Position": property([[5, [900, 500]], [7, [1300, 500]]], 2) }, 0.1);
  layer("Card", { "ADBE Position": property([[10, [200, 500]], [10.6, [1200, 500]]]) }, 0.1);
  layer("Leaving", { "ADBE Position": property([[14, [900, 500]], [14.6, [2600, 500]]]) }, 0.1);
  layer("Grow", { "ADBE Scale": property([[17, [50, 50]], [17.8, [150, 150]]]) });

  const aeft = await import("../src/jsx/aeft/aeft");
  const analysis = aeft.analyzeSfxMoments({ scope: "comp", density: "balanced" });
  assert.deepEqual(analysis.moments.map(moment => `${moment.layer}: ${moment.type}`).sort(),
    ["Badge: pop", "Camera push: riser", "Card: slide", "Grow: whoosh", "Leaving: swish", "Title: impact"]);
  assert.equal(analysis.moments.find(moment => moment.type === "riser")!.time, 7.3, "The riser ends where the title lands");

  const before = layers.length;
  const placed = aeft.placeSfxMoments({ compositionId: 7, placements: [{ time: 7.3, path: "C:\\sfx\\hit.wav", name: "Hit", peakOffset: 0.1, gainDb: -6 }] });
  assert.equal(placed.items.length, 1);
  const mixed = aeft.placeSfxMoments({ compositionId: 7, placements: ["damaged", "hit"].map(name => ({ time: 9, path: `C:\\sfx\\${name}.wav`, name, peakOffset: 0, gainDb: 0 })) });
  assert.deepEqual(mixed.items.map(item => item.index), [1], "One damaged file does not stop the others");
  assert.equal(aeft.removeSfxItems({ compositionId: "7", items: mixed.items }).removed, 1);
  const hit = placed.items[0];
  const hitLayer = layers.find(item => String(item.id) === hit.id);
  const change = (...items: any[]) => aeft.changeSfxItems({ compositionId: 7, items }).items;
  const [changed] = change({ ...hit, shift: -0.08, gain: -3 });
  assert.ok(changed.state === "ok" && Math.abs(hitLayer.startTime - 7.12) < 1e-9 && changed.start === hitLayer.startTime);
  assert.deepEqual(hitLayer.property("ADBE Audio Group").property().value, [-9, -9]);
  assert.deepEqual(change({ ...hit, gain: -3 }, { ...hit, id: "999" }).map(item => item.state), ["moved", "gone"]);
  hitLayer.property("ADBE Audio Group").property().numKeys = 2;
  assert.equal(change({ ...hit, start: changed.start, gain: -3, shift: 1 })[0].state, "level");
  hitLayer.locked = true;
  assert.equal(change({ ...hit, start: changed.start, remove: true })[0].state, "locked");
  hitLayer.locked = false;
  assert.equal(hitLayer.startTime, changed.start);
  assert.deepEqual(aeft.sfxMarkers({ compositionId: 7, markers: [{ key: 4, time: 2, name: "a", comment: "" }] }).keys, [4]);
  assert.equal(markerKeys.length, 2, "A plan marker must not replace the editor's marker on the same frame");
  aeft.sfxMarkers({ compositionId: 7, markers: [] });
  assert.deepEqual(markerKeys.map(key => key[1].comment), ["Mine"]);
  assert.equal(aeft.removeSfxItems({ compositionId: "7", items: [{ id: placed.items[0].id, path: "C:\\sfx\\other.wav" }] }).removed, 0);
  assert.equal(aeft.removeSfxItems({ compositionId: "7", items: placed.items }).removed, 1);
  assert.equal(layers.length, before);
}
console.log("SFX host scripts passed: Premiere and After Effects placement, changes, plan markers and undo.");
