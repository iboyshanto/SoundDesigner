import assert from "node:assert/strict";
import { DEFAULT_SFX_LEVELS, type SfxAnalysis, type SfxMoment } from "../src/js/main/sfxAssistant";
import { applySfxEdits, buildSfxChatRequest, diffSfxRows, newSfxRow, readSfxChat, searchSfxSounds, sfxChangeText, undoSfxChanges, type SfxPlanState } from "../src/js/main/sfxEdits";
import type { SoundFile } from "../src/js/main/types";

const sound = (id: string, name: string, tags: string[] = []): SoundFile => ({
  id, name, tags, duration: 0.5, path: `C:\\Clients\\Secret\\${id}.wav`, folderId: "f", directoryId: "d", extension: "wav", size: 1, modifiedAt: 0,
  waveform: new Float32Array(), accent: "graphite", source: "local",
});
const whooshes = [sound("a", "Air whoosh"), sound("b", "Paper whoosh", ["organic"])];
const click = sound("c", "Soft click");
const moment = (time: number, type: SfxMoment["type"]): SfxMoment => ({ time, duration: 0.4, intensity: 1, type, layer: "Acme", reason: "Cut", frame: 86400 + time * 25 });
const analysis: SfxAnalysis = { ok: true, message: "", compositionId: 1, compositionName: "Main", frameDuration: 1 / 25, analyzedLayers: 3, moments: [moment(1, "whoosh"), moment(2, "click"), moment(4, "whoosh")] };
const start = (): SfxPlanState => ({ moments: analysis.moments, choices: [whooshes, [click], whooshes], rows: [newSfxRow("a"), newSfxRow("c"), newSfxRow("b")] });
const ask = (state: SfxPlanState, extra: Partial<Parameters<typeof buildSfxChatRequest>[0]> = {}) => buildSfxChatRequest({
  brief: "", host: "aftereffects", analysis: { ...analysis, moments: state.moments }, choices: state.choices, levels: DEFAULT_SFX_LEVELS, redactLayerNames: false,
  message: "x", selected: null, history: [], rows: state.rows, timeline: "3 moments were found.", ...extra,
});
const edit = (op: string, moments: string[], extra: object = {}) => ({ op, moments, value: 0, sound: "", kind: "", query: "", ...extra });
const apply = (state: SfxPlanState, ...edits: Record<string, unknown>[]) =>
  applySfxEdits(edits, ask(state), state, { levels: DEFAULT_SFX_LEVELS, frameDuration: 1 / 25, suggest: item => item.type === "riser" ? [] : [click] });

// --- What is sent ---
const history = Array.from({ length: 15 }, (_, index) => ({ role: "editor" as const, text: `message ${index}` }));
const { prompt } = ask(start(), { selected: 1, history });
const data = JSON.parse(prompt.slice(prompt.indexOf("Data:\n") + 6));
assert.equal(data.selected, "m2");
assert.deepEqual(data.history.map((item: any) => item.text), history.slice(-12).map(item => item.text));
assert.deepEqual(data.plan[2], { moment: "m3", on: true, sound: data.sounds.find((item: any) => item.name === "Paper whoosh").id, levelDb: -16, nudgeFrames: 0, why: "" });
assert.ok(!prompt.includes("Secret"), "Paths are never sent");
const many = start();
many.choices[0] = [...Array.from({ length: 20 }, (_, index) => sound(`n${index}`, `Whoosh ${index}`)), whooshes[0]];
assert.ok(ask(many).moments.get("m1")!.sounds.size === 8 && [...ask(many).moments.get("m1")!.sounds.values()].includes("a"), "The chosen sound is always on the list");

// --- Checks: a bad edit is refused alone ---
const state = start();
const louder = apply(state, edit("gain", ["m1", "m3"], { value: -3 }), edit("gain", ["m2"], { value: 40 }), edit("gain", ["m2"], { value: -11 }), edit("gain", ["m99"], { value: -1 }));
assert.deepEqual(louder.rows.map(row => row.gainDb), [-3, 0, -3]);
assert.equal(louder.refused.length, 2);
assert.match(louder.refused[0], /^Click at 2\.00 s: the level must stay/);
assert.deepEqual(state.rows, start().rows, "The plan passed in is not changed");
const mixed = apply(state, edit("nudge", ["m1"], { value: -13 }), edit("nudge", ["m1"], { value: -2 }), edit("swap", ["m2"], { sound: "s1" }), edit("swap", ["m1"], { sound: "s2" }), edit("remove", ["m2"]), { op: "cut_video", moments: [] }, edit("remove", []));
assert.deepEqual([mixed.rows[0].nudgeFrames, mixed.rows[0].soundId, mixed.rows[1].soundId, mixed.rows[1].on], [-2, "b", "c", false]);
assert.equal(mixed.refused.length, 4);
assert.equal(apply(mixed, edit("restore", ["m2"])).rows[1].on, true);
const byHand = start();
byHand.rows[0].locked = "moved";
assert.deepEqual([apply(byHand, edit("gain", ["m1"], { value: -3 })).rows[0].gainDb, apply(byHand, edit("remove", ["m1"])).refused.length], [0, 1]);
for (const junk of [{}, { op: "gain" }, { op: "gain", moments: "m1", value: "loud" }, { op: "add", value: null, kind: "toString" }]) assert.equal(apply(state, junk).refused.length, 1);

// --- New moments ---
const added = apply(state, edit("add", [], { value: 3.013, kind: "click" }), edit("add", [], { value: 99, kind: "click" }), edit("add", [], { value: 1, kind: "riser" }), edit("add", [], { value: 1, kind: "music" }));
assert.equal(added.refused.length, 3);
assert.deepEqual([added.moments.length, added.choices.length, added.rows.length], [4, 4, 4]);
assert.ok(Math.abs(added.moments[3].time - 3) < 1e-9 && added.moments[3].frame === 86475, "New moments land on a frame, also in Resolve's count");

// --- A sound attached from the library ---
const door = sound("door", "Door slam");
const withDoor = ask(state, { attached: door });
const doorId = JSON.parse(withDoor.prompt.slice(withDoor.prompt.indexOf("Data:\n") + 6)).attached;
assert.ok(Array.from(withDoor.moments.values()).every(({ sounds }) => sounds.get(doorId) === "door"), "Every moment can use it");
const useDoor = (attached: SoundFile | null) => applySfxEdits([edit("add", [], { value: 3, kind: "click", sound: doorId }), edit("swap", ["m1"], { sound: doorId })], withDoor, state, { levels: DEFAULT_SFX_LEVELS, frameDuration: 0.04, suggest: () => [click, door], attached });
assert.deepEqual([useDoor(door).rows[3].soundId, useDoor(door).rows[0].soundId, useDoor(door).choices[3].map(item => item.id)], ["door", "door", ["door", "c"]]);
assert.equal(useDoor(null).rows[3].soundId, "c", "Without it the app chooses");
assert.match(ask(state).prompt, /"attached":""/);

// --- Undo: any message, in any order ---
const first = apply(state, edit("gain", ["m1", "m3"], { value: -3 }));
const second = apply(first, edit("gain", ["m1"], { value: -2 }), edit("swap", ["m1"], { sound: "s2" }), edit("remove", ["m3"]));
const firstChange = diffSfxRows(state.rows, first.rows);
const secondChange = diffSfxRows(first.rows, second.rows);
assert.deepEqual([firstChange.length, secondChange.length], [2, 2]);
assert.deepEqual(undoSfxChanges(second.rows, secondChange), first.rows);
const say = (changes: ReturnType<typeof diffSfxRows>) => changes.map(change => sfxChangeText(change, id => `<${id}>`));
assert.deepEqual([say(firstChange), say(secondChange)], [["3 dB quieter", "3 dB quieter"], ["Now <b>, 2 dB quieter", "Removed <b>"]]);
assert.deepEqual(say(diffSfxRows(state.rows, apply(state, edit("nudge", ["m2"], { value: 1 }), edit("add", [], { value: 3, kind: "click" })).rows)), ["1 frame later", "Added <c>"]);
const outOfOrder = undoSfxChanges(second.rows, firstChange);
assert.deepEqual([outOfOrder[0].gainDb, outOfOrder[0].soundId, outOfOrder[2].on, outOfOrder[2].gainDb], [-2, "b", false, 0], "Undoing the first message keeps the second");
assert.deepEqual(undoSfxChanges(outOfOrder, secondChange), state.rows);
const chosenLater = second.rows.map(row => ({ ...row }));
chosenLater[0].soundId = "z";
assert.equal(undoSfxChanges(chosenLater, secondChange)[0].soundId, "z", "A sound the editor chose afterwards stays");
assert.equal(undoSfxChanges(added.rows, diffSfxRows(state.rows, added.rows))[3].on, false);

// --- Answers ---
const request = ask(state);
assert.deepEqual(readSfxChat({ reply: "It is\n short. ", edits: [] }, request), { reply: "It is\n short.", edits: [], search: null, scan: null, place: false, undo: false });
const steps = readSfxChat({ reply: "x", edits: [edit("scan", [], { kind: "selected" }), edit("place", []), edit("undo", []), edit("remove", ["m1"])] }, request);
assert.deepEqual([steps.scan, steps.place, steps.undo, steps.edits.map(item => item.op)], ["selected", true, true, ["remove"]], "Steps on the timeline are kept apart from edits of the plan");
assert.equal(readSfxChat({ reply: "x", edits: [edit("scan", [])] }, request).scan, "comp");
const empty = buildSfxChatRequest({ brief: "", host: "resolve", analysis: { ...analysis, frameDuration: 0, moments: [] }, choices: [], rows: [], levels: DEFAULT_SFX_LEVELS, redactLayerNames: false, message: "hi", selected: null, history: [], timeline: "No plan: no timeline is open." });
assert.match(empty.prompt, /No plan: no timeline is open/, "The AI can answer without a plan");
assert.equal(applySfxEdits([edit("add", [], { value: 1, kind: "click" })], empty, { moments: [], choices: [], rows: [] }, { levels: DEFAULT_SFX_LEVELS, frameDuration: 0, suggest: () => [click] }).refused.length, 1);
const searching = readSfxChat({ reply: "", edits: [edit("search", ["m1", "m99"], { query: "paper whoosh" }), edit("search", ["m2"], { query: "second" })] }, request);
assert.deepEqual([searching.search, searching.edits.length], [{ indexes: [0], query: "paper whoosh" }, 0], "One search per message");
for (const bad of [null, "text", {}, { edits: "x" }]) assert.throws(() => readSfxChat(bad, request), /could not be used/);
assert.deepEqual(searchSfxSounds("organic paper", [...whooshes, click], 4).map(item => item.id), ["b"]);
console.log("SFX edits smoke passed");
