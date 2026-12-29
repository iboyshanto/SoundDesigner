import assert from "node:assert/strict";
import * as childProcess from "node:child_process";
import * as fs from "node:fs";
import * as https from "node:https";
import * as os from "node:os";
import * as path from "node:path";
import { DEFAULT_SFX_LEVELS, isLongSfx, SFX_KINDS, suggestSfx, type SfxAnalysis, type SfxMoment } from "../src/js/main/sfxAssistant";
import { buildSfxChatRequest, newSfxRow } from "../src/js/main/sfxEdits";
import { earKey, hearBatch, heardScore, MAX_NEW_FILES, planListening, type SfxEarScores } from "../src/js/main/sfxEars";
import { buildSfxPlanRequest } from "../src/js/main/sfxPlanner";
import type { SoundFile } from "../src/js/main/types";
import { AiService } from "../src/js/platform/ai";
import { normalizeAiSettings } from "../src/js/platform/aiSettings";
import { EarsService } from "../src/js/platform/ears";

const code = (expected: string) => (error: any) => { assert.equal(error.code, expected, error.message); return true; };

// --- What is heard, and how it changes the ranking ---
const sound = (id: string, name: string, duration = 0.3): SoundFile => ({
  id, name, duration, path: `C:\\Secret\\${id}.wav`, folderId: "f", directoryId: "d", extension: "wav", size: 1, modifiedAt: 0,
  tags: [], waveform: new Float32Array(), accent: "graphite", source: "local",
});
const named = sound("named", "Click 1");
const better = sound("better", "Click 2");
const unnamed = sound("unnamed", "REC_0001");
const boomy = sound("boomy", "REC_0002");
const cloud = { ...sound("cloud", "Click cloud"), path: "", source: "freesound" };
const library = [named, better, unnamed, boomy, cloud];
const click: SfxMoment = { time: 1, duration: 0.2, intensity: 1, type: "click", layer: "Logo", reason: "Scale" };
const choices = suggestSfx([click], library);
assert.deepEqual(planListening(choices, library, {}).flat().map(item => item.id), ["named", "better", "unnamed", "boomy"], "Shortlist first, then unclear names, never cloud sounds");
const many = Array.from({ length: 200 }, (_, index) => sound(`x${index}`, `REC_${index}`));
assert.equal(planListening([], many, {}).flat().length, MAX_NEW_FILES);

const answers: Record<string, Record<string, number>> = {
  "a short UI click": { named: 0.5, better: 3.4, unnamed: 3.2, boomy: 2.8 },
  "a fast whoosh": { boomy: 4.5 },
};
const rank = async (query: string, files: string[]) => Object.fromEntries(files.map(file => {
  const id = path.win32.basename(file, ".wav");
  return [file, id === "named" && query !== "a short UI click" ? null : answers[query]?.[id] ?? 0];
}));
let scores: SfxEarScores = {};
for (const batch of planListening(choices, library, scores)) scores = await hearBatch(batch, scores, rank);
const heard = (item: SoundFile, kind: typeof SFX_KINDS[number]) => heardScore(scores, item, kind);
assert.deepEqual(planListening(choices, library, scores), [], "Every file is heard once");
assert.equal(planListening(choices, [{ ...unnamed, modifiedAt: 5 }], scores).flat().length, 1, "A changed file is heard again");
assert.equal(heard(cloud, "click"), undefined);
assert.equal(heard(boomy, "whoosh"), 4.5);
assert.equal(heard(boomy, "click"), 2, "A file that is clearly another kind does not count as this one");
assert.deepEqual(suggestSfx([click], library, "mixed", new Set(), "medium", heard)[0].map(item => item.id), ["better", "unnamed", "named", "cloud"]);
assert.ok(isLongSfx("click", 30) && !isLongSfx("click", 0));

// --- What the AI is told ---
const analysis: SfxAnalysis = { ok: true, message: "", compositionId: 1, compositionName: "", frameDuration: 0.04, analyzedLayers: 1, moments: [click] };
const input = { brief: "", host: "aftereffects", analysis, choices: [[better, cloud]], levels: DEFAULT_SFX_LEVELS, redactLayerNames: false };
const data = (prompt: string) => JSON.parse(prompt.slice(prompt.indexOf("Data:\n") + 6));
assert.deepEqual(data(buildSfxPlanRequest({ ...input, heard }).prompt).moments[0].heardFit, { s1: 3.4 });
assert.ok(!buildSfxPlanRequest(input).prompt.includes("heardFit"));
const chat = { ...input, message: "deeper", selected: null, history: [], timeline: "", rows: [newSfxRow("better")] };
assert.ok(!/create:|listens/.test(buildSfxChatRequest(chat).prompt), "Without the add-on the AI is not offered what it cannot do");
assert.match(buildSfxChatRequest({ ...chat, heard, canCreate: true }).prompt, /also listens[\s\S]*create: moments/);
assert.deepEqual(normalizeAiSettings({ ears: { on: "yes", path: "a\nb" } }).ears, { on: false, path: "" });
assert.deepEqual(normalizeAiSettings({ mode: "off", ears: { on: true, path: " C:/e.exe " } }).ears, { on: true, path: "C:/e.exe" });

// --- The service, with a stand-in earshot started as a real process ---
const folder = fs.mkdtempSync(path.join(os.tmpdir(), "sd ears test-"));
const windows = process.platform === "win32";
/** Answers in the form recorded from earshot 0.4.1, and `make` as earshot 1.0.0's source writes it. */
const install = (name: string, setup: { version?: string; models?: boolean; extras?: object; make?: boolean }) => {
  const directory = path.join(folder, name);
  fs.mkdirSync(directory);
  fs.writeFileSync(path.join(directory, "app.js"), `
    const fs = require("fs"); const setup = ${JSON.stringify(setup)};
    fs.appendFileSync(__dirname + "/starts", "x");
    const send = value => process.stdout.write(JSON.stringify(value) + "\\n");
    const say = (id, data, summary = "A summary with {braces}.") => send({ jsonrpc: "2.0", id, result: { content: [{ type: "text", text: summary + "\\n\\nJSON: " + JSON.stringify(data) }], isError: false } });
    let buffer = "";
    process.stdin.on("data", chunk => {
      buffer += chunk; const lines = buffer.split("\\n"); buffer = lines.pop();
      for (const line of lines) {
        const { id, method, params } = JSON.parse(line);
        if (method === "initialize") { process.stdout.write("a stray notice\\n"); send({ jsonrpc: "2.0", id, result: { serverInfo: { version: "9" } } }); }
        if (method === "tools/list") send({ jsonrpc: "2.0", id, result: { tools: ["rank", "find", "doctor", ...(setup.make ? ["make"] : [])].map(name => ({ name })) } });
        if (method !== "tools/call") continue;
        const { name, arguments: args } = params;
        if (args.full !== true) throw new Error("The short form cuts long lists");
        if (name === "doctor") say(id, { earshot: setup.version, extras: setup.extras, models_cached: { clap: true, ast: setup.models !== false }, offline: process.env.EARSHOT_OFFLINE });
        if (args.query === "CRASH") { console.error("notice\\nRuntimeError: out of memory"); process.exit(1); }
        if (args.query === "ERROR") send({ jsonrpc: "2.0", id, result: { content: [{ type: "text", text: "rank failed: bad" }], isError: true } });
        else if (name === "rank") say(id, { results: args.paths.map((path, index) => ({ path, z: 3 - index, near_silent: path.includes("silent"), sounds_most_like: "a click" })) });
        if (name === "find") say(id, { segments: args.query === "nothing" ? [{ start: 0, end: 1, z: 0.4 }] : [{ start: 0, end: 5, z: 4, cut: ["head cut"] }, { start: 7.9, end: 8.5, z: 3.1 }] });
        if (name === "make") {
          const out = args.want === "outside" ? __dirname + "/outside.wav" : args.out;
          fs.writeFileSync(out, "RIFF");
          say(id, { summary: args.want === "বাংলা শব্দ" ? "also (the pick is a guess: no job or sound word matched): x" : "also (the pick is a guess: earshot makes no dragon; lion/roar is only the nearest sound it has): fire/camp (a fire)", unknown: args.want === "Xqzv blorp" ? ["xqzv", "blorp"] : ["dragon"], takes: [{ file: out, dur_s: 0.43 }] });
        }
      }
    });`);
  const program = path.join(directory, windows ? "earshot.cmd" : "earshot");
  fs.writeFileSync(program, windows ? `@ECHO off\r\nendLocal & "%_prog%"  "%dp0%\\app.js" %*\r\n` : `#!/bin/sh\nexec node "$(dirname "$0")/app.js" "$@"\n`, { mode: 0o755 });
  return { program, starts: () => fs.readFileSync(path.join(directory, "starts"), "utf8").length };
};
const node = { childProcess, fs, https, os, path, process };
const service = new EarsService(node, new AiService(node, folder));
const created: string[] = [];
try {
  const [one, silent, missing] = ["one [1].wav", "silent.wav", "missing.wav"].map(name => path.join(folder, name));
  fs.writeFileSync(one, "x"); fs.writeFileSync(silent, "x");
  const full = install("full", { version: "1.0.0", extras: { listen: true }, make: true });
  const status = await service.status(full.program);
  assert.deepEqual(status, { path: full.program, version: "1.0.0", listening: true, creating: true, problem: "" });
  const [ranked, part, none] = await Promise.all([
    service.rank(full.program, "a click", [one, silent, missing]), service.find(full.program, "a click", one), service.find(full.program, "nothing", one),
  ]);
  assert.deepEqual(ranked, { [one]: 3, [silent]: null, [missing]: null });
  assert.deepEqual(part, { start: 7.9, end: 8.5 }, "A part that cuts into a sound is not used");
  assert.equal(none, null);
  const made = await service.create(full.program, "a soft knock / ..\\ 300 ms");
  created.push(made.path);
  const leftover = path.join(os.tmpdir(), "sounddesigner-created", `smoke-${process.pid}.wav`);
  fs.writeFileSync(leftover, "");
  fs.utimesSync(leftover, 1, 1);
  assert.equal(path.dirname(made.path), path.join(os.tmpdir(), "sounddesigner-created"));
  assert.equal(made.duration, 0.43);
  assert.equal(made.note, "earshot makes no dragon; lion/roar is only the nearest sound it has");
  const files = () => fs.readdirSync(path.dirname(made.path)).length;
  const before = files();
  created.push((await service.create(full.program, "a soft knock")).path);
  assert.ok(fs.existsSync(made.path) && !fs.existsSync(leftover), "Only old created sounds are cleared away");
  for (const strange of ["Xqzv blorp", "বাংলা শব্দ"]) await assert.rejects(service.create(full.program, strange), code("EARS_NOT_UNDERSTOOD"));
  assert.equal(files(), before, "A sound that means nothing is not kept");
  await assert.rejects(service.create(full.program, "outside"), code("EARS_FAILED"), "Only files from our own folder are accepted");
  await assert.rejects(service.rank(full.program, "ERROR", [one]), /rank failed: bad/);
  for (const bad of ["", "x".repeat(201), null]) await assert.rejects(service.rank(full.program, bad, [one]), code("EARS_INVALID"));
  await assert.rejects(service.rank(full.program, "a click", Array(201).fill(one)), code("EARS_INVALID"));
  await assert.rejects(service.find(full.program, "a click", "relative.wav"), code("EARS_INVALID"));
  assert.equal(full.starts(), 1, "One process answers every question");
  await assert.rejects(service.rank(full.program, "CRASH", [one]), /out of memory/);
  assert.equal((await service.rank(full.program, "a click", [one]))[one], 3, "It starts again after a crash");
  assert.equal(full.starts(), 2);

  const old = install("old", { version: "0.4.1" });
  assert.equal((await service.status(old.program)).listening, true, "0.4.1 reports no extras");
  await assert.rejects(service.create(old.program, "a pop"), /needs earshot 1\.0\.0[\s\S]*0\.4\.1/);
  const empty = install("empty", { version: "1.0.0", extras: { listen: true }, models: false, make: true });
  assert.match((await service.status(empty.program)).problem, /doctor --fetch/);
  await assert.rejects(service.rank(empty.program, "a click", [one]), code("EARS_NOT_READY"), "Never starts the large download");
  const bare = install("bare", { version: "1.0.0", extras: { listen: false }, make: true });
  assert.equal((await service.status(bare.program)).listening, false);
  created.push((await service.create(bare.program, "a pop")).path);
  await assert.rejects(service.status(path.join(folder, "full", "app.js")), code("AI_APP_MISSING"), "Only earshot itself may be started");
} finally {
  service.stop();
  await new Promise(done => setTimeout(done, 300));
  created.forEach(file => fs.rmSync(file, { force: true }));
  fs.rmSync(folder, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
}
console.log("SFX ears smoke passed");
