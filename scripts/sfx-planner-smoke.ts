import assert from "node:assert/strict";
import * as childProcess from "node:child_process";
import { EventEmitter } from "node:events";
import * as fs from "node:fs";
import * as https from "node:https";
import * as os from "node:os";
import * as path from "node:path";
import { DEFAULT_SFX_LEVELS, type SfxAnalysis } from "../src/js/main/sfxAssistant";
import { buildSfxPlanRequest, readSfxPlan, SFX_PLAN_SCHEMA } from "../src/js/main/sfxPlanner";
import { SFX_CHAT_SCHEMA } from "../src/js/main/sfxEdits";
import type { SoundFile } from "../src/js/main/types";
import { AiService, aiAppArguments, readAiApiAnswer, readAiAppOutput } from "../src/js/platform/ai";
import { normalizeAiSettings } from "../src/js/platform/aiSettings";

const code = (expected: string) => (error: any) => { assert.equal(error.code, expected, error.message); return true; };

// --- What is sent ---
const sound = (id: string, name: string): SoundFile => ({
  id, name, duration: 0.25, path: `C:\\Clients\\Secret\\${id}.wav`, folderId: "f", directoryId: "d", extension: "wav", size: 1, modifiedAt: 0,
  tags: ["ui"], waveform: new Float32Array(), accent: "graphite", source: "local",
});
const soft = sound("lib/soft", "Soft click");
const hard = sound("lib/hard", "Hard click");
const other = sound("lib/other", "Big whoosh");
const analysis: SfxAnalysis = {
  ok: true, message: "", compositionId: 7, compositionName: "Client comp", frameDuration: 1 / 25, analyzedLayers: 2,
  moments: [
    { time: 1, duration: 0.2, intensity: 2, type: "click", layer: "Acme logo", reason: "Scale change" },
    { time: 2, duration: 0.5, intensity: 3, type: "whoosh", layer: "Card", reason: "Position change" },
    { time: 3, duration: 0.2, intensity: 1, type: "click", layer: "Acme logo", reason: "Scale change" },
  ],
};
const options = { brief: "calm", host: "aftereffects", analysis, choices: [[soft, hard], [other], [soft]], levels: DEFAULT_SFX_LEVELS, redactLayerNames: false };
const request = buildSfxPlanRequest(options);
const data = JSON.parse(request.prompt.slice(request.prompt.indexOf("Data:\n") + 6));
assert.equal(data.fps, 25);
assert.deepEqual(data.moments.map((moment: any) => moment.candidates), [["s1", "s2"], ["s3"], ["s1"]]);
assert.ok(!/Secret|lib\/|wav|Client comp/.test(request.prompt), "Paths, library IDs and project names must never be sent");
const redacted = buildSfxPlanRequest({ ...options, redactLayerNames: true }).prompt;
assert.ok(!redacted.includes("Acme") && redacted.includes('"layer":"Layer 1"'), "Hidden layer names must not be sent");

// --- What is accepted ---
const plan = readSfxPlan({
  placements: [
    { moment: "m1", sound: "s2", gainDb: -99, nudgeFrames: 40, why: "a\nb" },
    { moment: "m1", sound: "s1", gainDb: 0, nudgeFrames: 0, why: "second answer for one moment" },
    { moment: "m2", sound: "s1", gainDb: 0, nudgeFrames: 0, why: "not in this moment's shortlist" },
    { moment: "m9", sound: "s1", gainDb: 0, nudgeFrames: 0, why: "unknown moment" },
    null,
  ],
  skipped: [{ moment: "m3", why: "clutter" }, { moment: "m1", why: "already placed" }],
  searches: [{ moment: "m2", query: " paper whoosh " }, { moment: "m2", query: "" }, { moment: "nope", query: "x" }],
}, request);
assert.deepEqual([...plan.picks], [[0, { soundId: "lib/hard", gainDb: -12, nudgeFrames: 3, why: "a b" }]]);
assert.deepEqual([...plan.skipped], [[2, "clutter"]]);
assert.deepEqual(plan.searches, [{ index: 1, query: "paper whoosh" }]);
assert.deepEqual(readSfxPlan({ placements: [{ moment: "m1", sound: "s1", gainDb: "loud", nudgeFrames: null }] }, request).picks.get(0), { soundId: "lib/soft", gainDb: 0, nudgeFrames: 0, why: "" });
for (const bad of [null, "text", [], {}, { placements: "x" }]) assert.throws(() => readSfxPlan(bad, request), /did not match/);

// --- Recorded app output (Claude Code 2.1.358, Codex 0.180.0, Gemini CLI 0.74.1), without IDs and usage ---
const answer = { placements: [{ moment: "m1", sound: "s1", gainDb: -6, nudgeFrames: 0, why: "Fits." }] };
const answerText = JSON.stringify(answer);
const ok = (stdout: string) => ({ code: 0, stdout, stderr: "" });
assert.deepEqual(readAiAppOutput("claude", ok(`${JSON.stringify({ type: "result", is_error: false, result: answerText, structured_output: answer })}\n`)), answer);
assert.throws(() => readAiAppOutput("claude", { code: 1, stderr: "", stdout: '[claude-code:unrecognized_model] {"model":"claude-nope-1"}\n{"is_error":true,"subtype":"success","result":"There\'s an issue with the selected model (claude-nope-1).","type":"result"}\n' }), /issue with the selected model/);
assert.throws(() => readAiAppOutput("claude", { code: 1, stderr: "", stdout: '{"is_error":true,"api_error":"no_credential","result":"Not logged in · Please run /login","type":"result"}' }), code("AI_SIGNED_OUT"));
assert.deepEqual(readAiAppOutput("codex", ok([
  '{"type":"thread.started","thread_id":"x"}', '{"type":"turn.started"}',
  '{"type":"item.completed","item":{"id":"item_0","type":"agent_message","text":"Looking at the list.","phase":"commentary"}}',
  JSON.stringify({ type: "item.completed", item: { id: "item_1", type: "agent_message", text: answerText, phase: "final_answer" } }),
  '{"type":"turn.completed","usage":{}}',
].join("\n"))), answer);
assert.throws(() => readAiAppOutput("codex", { code: 1, stderr: "WARNING: x", stdout: '{"type":"error","message":"The \'nope-1\' model is not supported."}\n{"type":"turn.failed","error":{"message":"The \'nope-1\' model is not supported."}}' }), /Codex: The 'nope-1' model/);
assert.throws(() => readAiAppOutput("codex", { code: 1, stdout: "", stderr: "Error: Not logged in. Run `codex login` or set CODEX_API_KEY." }), code("AI_SIGNED_OUT"));
assert.deepEqual(readAiAppOutput("gemini", ok(JSON.stringify({ session_id: "x", response: `\`\`\`json\n${answerText}\n\`\`\``, stats: {} }, null, 2))), answer);
assert.throws(() => readAiAppOutput("gemini", { code: 41, stderr: "", stdout: '{"session_id":"x","error":{"type":"Error","message":"Please set an Auth method in your settings.json","code":41}}' }), code("AI_SIGNED_OUT"));
assert.throws(() => readAiAppOutput("gemini", ok('{"response":"","stats":{}}')), code("AI_APP_FAILED"));

// --- API answers ---
const claudeAnswer = (stop_reason: string) => ({ stop_reason, content: [{ type: "thinking", thinking: "" }, { type: "text", text: answerText }] });
assert.deepEqual(readAiApiAnswer("anthropic", claudeAnswer("end_turn")), answer);
assert.throws(() => readAiApiAnswer("anthropic", claudeAnswer("refusal")), code("AI_REFUSED"));
assert.throws(() => readAiApiAnswer("anthropic", claudeAnswer("schema_enforcement_failed")), code("AI_BAD_ANSWER"));
const openai = (part: object, extra = {}) => ({ status: "completed", output: [{ type: "reasoning" }, { type: "message", content: [part] }], ...extra });
assert.deepEqual(readAiApiAnswer("openai", openai({ type: "output_text", text: answerText })), answer);
assert.throws(() => readAiApiAnswer("openai", openai({ type: "refusal", refusal: "no" })), code("AI_REFUSED"));
assert.throws(() => readAiApiAnswer("openai", openai({ type: "output_text", text: "{" }, { status: "incomplete", incomplete_details: { reason: "max_output_tokens" } })), /cut off/);
assert.deepEqual(readAiApiAnswer("google", { candidates: [{ finishReason: "STOP", content: { parts: [{ text: "hm", thought: true }, { text: answerText }] } }] }), answer);
assert.throws(() => readAiApiAnswer("google", { candidates: [{ finishReason: "SAFETY" }] }), code("AI_REFUSED"));

// Every provider's strict mode needs closed objects with all fields required.
const strict = (schema: any): void => {
  if (schema.type === "object") {
    assert.equal(schema.additionalProperties, false);
    assert.deepEqual(schema.required, Object.keys(schema.properties));
    Object.values(schema.properties).forEach(strict);
  } else if (schema.type === "array") strict(schema.items);
};
strict(SFX_PLAN_SCHEMA);
strict(SFX_CHAT_SCHEMA);

// --- Settings ---
assert.equal(normalizeAiSettings(undefined).mode, "off", "AI is off until the user turns it on");
assert.equal(normalizeAiSettings({ mode: "local", local: { app: "claude", model: "--dangerously-skip-permissions" } }).local.model, "", "A model name must not become an option");
assert.equal(normalizeAiSettings({ mode: "api", api: { provider: "toString" } }).api.provider, "anthropic");
for (const app of ["claude", "codex", "gemini"] as const) assert.ok(!aiAppArguments(app, "", SFX_PLAN_SCHEMA, "s", "p").some(arg => /dangerously|yolo|bypass/.test(arg)));

// --- The service, with a stand-in app started as a real process ---
const folder = fs.mkdtempSync(path.join(os.tmpdir(), "sd ai test-"));
try {
  const windows = process.platform === "win32";
  const program = path.join(folder, "app.js");
  fs.writeFileSync(program, `
    let input = ""; process.stdin.on("data", chunk => input += chunk).on("end", () => {
      if (input.includes("HANG")) return void setInterval(() => {}, 1000);
      const schema = process.argv[process.argv.indexOf("--json-schema") + 1];
      console.log(JSON.stringify({ type: "result", is_error: false, structured_output: { input, fields: Object.keys(JSON.parse(schema).properties), emptyTools: process.argv[process.argv.indexOf("--tools") + 1] === "", cwd: process.cwd() } }));
    });`);
  const app = path.join(folder, windows ? "claude.cmd" : "claude");
  fs.writeFileSync(app, windows ? `@ECHO off\r\nendLocal & "%_prog%"  "%dp0%\\app.js" %*\r\n` : `#!/bin/sh\nexec node "$(dirname "$0")/app.js" "$@"\n`, { mode: 0o755 });

  const responses: { status: number; headers?: object; body: string }[] = [];
  const sent: any[] = [];
  const fakeHttps = { request: (target: any, respond: (response: any) => void) => {
    const call = Object.assign(new EventEmitter(), { destroy: () => undefined, end: (body: string) => {
      sent.push({ ...target, body: JSON.parse(body) });
      const next = responses.shift()!;
      const response = Object.assign(new EventEmitter(), { statusCode: next.status, headers: next.headers || {}, setEncoding: () => undefined });
      respond(response);
      queueMicrotask(() => { response.emit("data", next.body); response.emit("end"); });
    } });
    return call;
  } } as unknown as typeof https;
  const service = new AiService({ childProcess, fs, https: fakeHttps, os, path, process }, path.join(folder, "data"));
  const settings = normalizeAiSettings({ mode: "local", local: { app: "claude", path: app } });
  const prompt = `“quotes” & %PATH% | "x" – বাংলা ${"long ".repeat(20_000)}`;
  const echoed = await service.plan({ operationId: "a", settings, prompt }) as any;
  assert.equal(echoed.input, prompt, "The prompt must arrive unchanged, without a shell or a length limit");
  assert.ok(echoed.fields.includes("placements") && echoed.emptyTools);
  assert.deepEqual((await service.plan({ operationId: "chat", settings, prompt: "x", chat: true }) as any).fields, ["reply", "edits"], "The chat asks for its own answer format");
  assert.ok(path.basename(echoed.cwd).startsWith("sounddesigner-ai-") && !fs.existsSync(echoed.cwd), "The app runs in its own folder, removed afterwards");

  const hanging = service.plan({ operationId: "b", settings, prompt: "HANG" });
  const appFolders = () => fs.readdirSync(os.tmpdir()).filter(name => name.startsWith("sounddesigner-ai-")).length;
  let whileRunning = 0;
  setTimeout(() => { whileRunning = appFolders(); assert.equal(service.cancel("b"), true); }, 400);
  await assert.rejects(hanging, code("AI_CANCELLED"));
  assert.equal(appFolders(), whileRunning - 1, "Cancelling removes the app's folder");
  assert.equal(service.cancel("b"), false);
  await assert.rejects(service.plan({ operationId: "c", settings: normalizeAiSettings(null), prompt: "x" }), code("AI_OFF"));
  await assert.rejects(service.plan({ operationId: "d", settings: normalizeAiSettings({ mode: "local", local: { app: "claude", path: program } }), prompt: "x" }), code("AI_APP_MISSING"), "Only the AI app itself may be started");

  const api = normalizeAiSettings({ mode: "api", api: { provider: "anthropic" } });
  await assert.rejects(service.plan({ operationId: "e", settings: api, prompt: "x" }), code("AI_KEY_MISSING"));
  // The macOS half would write to the real Keychain, so it is checked by hand there.
  if (windows) {
    const key = "sk-test-0123456789-a91f";
    await assert.rejects(service.saveKey("anthropic", 'bad"key; rm'), code("AI_INVALID"));
    await service.saveKey("anthropic", key);
    const stored = fs.readFileSync(path.join(folder, "data", "ai-keys.json"), "utf8");
    assert.ok(!stored.includes(key) && !stored.includes(btoa(key)), "Keys must be encrypted on disk");
    responses.push({ status: 529, headers: { "retry-after": "1" }, body: "" }, { status: 200, body: JSON.stringify(claudeAnswer("end_turn")) });
    assert.deepEqual(await service.plan({ operationId: "f", settings: api, prompt: "hello" }), answer);
    assert.equal(sent.length, 2, "An overloaded service is tried again");
    assert.equal(sent[1].hostname, "api.anthropic.com");
    assert.equal(sent[1].headers["x-api-key"], key);
    responses.push({ status: 401, body: '{"error":{"message":"bad"}}' });
    await assert.rejects(service.plan({ operationId: "g", settings: api, prompt: "x" }), code("AI_KEY_REJECTED"));
    assert.equal((await service.status()).keys.anthropic, "…a91f");
    await service.saveKey("anthropic", "");
    assert.deepEqual((await service.status()).keys, {});
  }
} finally { fs.rmSync(folder, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); }

console.log("SFX planner smoke passed");
