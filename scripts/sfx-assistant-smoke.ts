import assert from "node:assert/strict";
import { limitSfxMoments, normalizeSfxLevels, rankSfxSounds, sfxAlignOffset, sfxGain, sfxShapeFromChannels, sfxShapeFromSound, suggestSfx, type SfxMoment } from "../src/js/main/sfxAssistant";
import { sfxClassifyMotion, sfxEditCues, sfxKindFromName, sfxMarkRisers, sfxMarkerKey, sfxMarkerName, sfxStrongest, sfxThin, type SfxEditClip } from "../src/shared/sfx";
import type { SoundFile } from "../src/js/main/types";

const sound = (id: string, name: string, duration: number, favorite = false): SoundFile => ({
  id, name, duration, favorite, path: `/library/${id}.wav`, folderId: "library", directoryId: "library",
  extension: "wav", size: 1000, modifiedAt: 0, tags: [], waveform: new Float32Array([0.1, 0.8, 0.2]),
  waveformReal: true, accent: "graphite", source: "local",
});
const click: SfxMoment = { time: 1, duration: 0.15, intensity: 2, type: "click", layer: "Button", reason: "Scale change" };
const whoosh: SfxMoment = { time: 2, duration: 0.6, intensity: 3, type: "whoosh", layer: "Card", reason: "Position change" };
const library = [sound("a", "Soft UI Click", 0.2, true), sound("b", "Digital Whoosh", 0.8), sound("c", "Soft UI Click Alt", 0.25)];

assert.equal(rankSfxSounds(click, library)[0].id, "a", "Click event should match a relevant short favorite");
assert.equal(rankSfxSounds(whoosh, library)[0].id, "b", "Whoosh event should match a whoosh");
assert.equal(rankSfxSounds(click, [sound("wrong", "Ambience", 2)])[0], undefined, "Unrelated audio must not be placed automatically");
assert.equal(sfxAlignOffset("whoosh", sfxShapeFromSound(library[0])), 0.2 / 3, "Peak alignment must use the cached real waveform");
assert.equal(sfxAlignOffset("whoosh", sfxShapeFromSound({ ...library[0], waveformReal: false })), 0, "Synthetic waveforms must not control alignment");

// One second in 100 bins: silence, a quiet lead-in from 0.10, the peak (0.5) at 0.40, a tail to 0.80.
const channel = new Float32Array(200);
const level = (bin: number) => bin < 10 ? 0.001 : bin < 40 ? 0.1 : bin === 40 ? 0.5 : bin < 80 ? 0.05 : 0.001;
for (let bin = 0; bin < 100; bin += 1) { channel[bin * 2] = -level(bin); channel[bin * 2 + 1] = level(bin) / 2; }
const shape = sfxShapeFromChannels([channel], 1)!;
const near = (value: number, expected: number, message: string) => assert.ok(Math.abs(value - expected) < 1 / 60, `${message}: ${value}`);
near(sfxAlignOffset("click", shape), 0.1, "Clicks align their onset");
near(sfxAlignOffset("impact", shape), 0.1, "Impacts align their onset");
near(sfxAlignOffset("swish", shape), 0.4, "Swishes align their peak");
near(sfxAlignOffset("riser", shape), 0.8, "Risers end on the hit");
assert.equal(sfxShapeFromChannels([new Float32Array(200)], 1), null, "Silence has no hit");
assert.equal(sfxGain(-16, shape), -10, "Gain is the target minus the file's own peak");
assert.equal(sfxGain(-16, null), -16, "Unknown level counts as full scale");
assert.equal(sfxGain(0, { ...shape, peakDb: -40 }), 12, "Gain stays inside the host range");
assert.equal(normalizeSfxLevels({ click: -30, impact: 5, slide: "x" }).click, -30);
assert.equal(normalizeSfxLevels({ impact: 5 }).impact, -12, "An invalid stored level falls back to the default");

const at = (time: number, intensity: number): SfxMoment => ({ ...click, time, intensity });
assert.deepEqual(limitSfxMoments([at(1, 3), at(1.1, 1), at(1.2, 2), at(2, 1)]).map(item => item.time), [1, 1.2, 2], "The weakest of three crowded sounds is dropped");

const cloud = { ...sound("f", "Digital Whoosh", 0.8), source: "freesound" as const, path: "", waveformReal: false };
assert.deepEqual(rankSfxSounds(whoosh, [cloud, library[1]]).map(item => item.id), ["b", "f"], "Freesound is offered after an equal local sound");

const motion = { duration: 0.4, isText: false, position: 0, width: 1920, scaleFrom: 100, scaleTo: 100, opacityFrom: 100, opacityTo: 100, overshoot: false, leaves: false, coverage: 0.5 };
assert.equal(sfxClassifyMotion({ ...motion, overshoot: true }), "pop");
assert.equal(sfxClassifyMotion({ ...motion, scaleFrom: 0 }), "impact");
assert.equal(sfxClassifyMotion({ ...motion, scaleFrom: 0, coverage: 0.01 }), "pop");
assert.equal(sfxClassifyMotion({ ...motion, opacityTo: 0 }), "swish");
assert.equal(sfxClassifyMotion({ ...motion, position: 900, leaves: true }), "swish");
assert.equal(sfxClassifyMotion({ ...motion, position: 900 }), "slide");
assert.equal(sfxClassifyMotion({ ...motion, scaleTo: 160 }), "whoosh");
assert.equal(sfxClassifyMotion({ ...motion, duration: 0.1, position: 20 }), "click");

const build = { start: 0, end: 2, strength: 0.2, eased: true, moment: at(1.5, 2) };
const hit = { start: 2, end: 2.3, strength: 0.8, eased: false, moment: { ...at(2.3, 5), type: "impact" as const } };
sfxMarkRisers<SfxMoment>([build, hit]);
assert.equal(build.moment.type, "riser");
assert.equal(build.moment.time, 2.3, "A riser ends on the hit");
assert.equal(sfxThin<SfxMoment>([build.moment, hit.moment], 0.25, 60).length, 2, "A riser and its hit both stay");
assert.deepEqual(sfxThin([at(1, 1), at(1.1, 4), at(3, 1)], 0.25, 60).map(item => item.time), [1.1, 3]);

assert.equal(sfxKindFromName("Logo slide"), "slide");
assert.equal(sfxKindFromName("Logo"), "impact");
assert.equal(sfxKindFromName("Interview"), "");
assert.equal(sfxMarkerKey(sfxMarkerName(12, "whoosh: 3 Air")), 12);
assert.equal(sfxMarkerKey("SD card swap"), 0, "The editor's own markers are not ours");

// Hand-made cut at 25 fps. V1: shot A, jump cut inside A, hard cut to B, dissolve to C. V2: a graphic, a swap, a gap, a logo.
const frame = 1 / 25;
const clip = (start: number, end: number, file: string, name = file): SfxEditClip => ({ start, end, file, name, selected: file === "g2" });
const tracks = [
  { clips: [clip(0, 4, "a"), clip(4, 8, "a"), clip(8, 12, "b"), clip(12, 20, "c")], transitions: [{ start: 11.8, end: 12.2 }] },
  { clips: [clip(2, 5, "g1"), clip(5 + frame, 7, "g2"), clip(15, 20, "g3", "Logo")], transitions: [] },
];
const cues = (selectedOnly: boolean) => sfxEditCues(tracks, [{ time: 10, name: "" }, { time: 8 + frame, name: "Big whoosh" }], { frame, start: 0, end: 20, selectedOnly })
  .map(cue => `${cue.time.toFixed(2)} ${cue.type}`);
assert.deepEqual(cues(false), ["2.00 pop", "5.04 slide", "7.00 swish", "8.04 whoosh", "10.00 impact", "12.00 whoosh", "15.00 impact"],
  "Jump cuts are ignored, and a marker replaces the cut within two frames of it");
assert.deepEqual(cues(true), ["5.04 slide", "7.00 swish"], "Selected clips give only their own cues");
assert.deepEqual(suggestSfx([click, whoosh], library).map(choices => choices[0]?.id), ["a", "b"]);

// Files that were never opened have no length yet; their size tells the long ones apart.
const unopened = (id: string, size: number) => ({ ...sound(id, "Digital Whoosh", 0), size });
assert.deepEqual(rankSfxSounds(whoosh, [unopened("ambience", 34_000_000), unopened("short", 200_000), sound("known", "Digital Whoosh", 0.7)]).map(item => item.id), ["known", "short", "ambience"]);
const crowd = Array.from({ length: 30 }, (_, index) => sound(`n${index}`, `Whoosh ${String(index).padStart(2, "0")}`, 2 + ((index * 7) % 30) / 10));
assert.deepEqual(rankSfxSounds(whoosh, crowd).map(item => item.duration), crowd.map(item => item.duration).sort((a, b) => a - b).slice(0, 12), "The twelve best, in order");
const spread = sfxStrongest(Array.from({ length: 200 }, (_, index) => at(index, index === 77 ? 5 : 1)), 60).map(item => item.time);
assert.ok(spread.length === 60 && spread.includes(77) && spread[0] < 5 && spread[59] > 194, "Equal moments are kept from the whole timeline");
console.log("SFX Assistant matching tests passed.");
