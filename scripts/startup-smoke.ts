import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { runInNewContext } from "node:vm";
import { mock } from "bun:test";
import { registerPlatform } from "../src/js/platform/client";
import type { SoundDesignerPlatform } from "../src/js/platform/types";
import { afterPanelPaint } from "../src/js/main/startup";

let nextFrame = 0;
const frames = new Map<number, FrameRequestCallback>();
(globalThis as any).window = {
  requestAnimationFrame: (callback: FrameRequestCallback) => { frames.set(++nextFrame, callback); return nextFrame; },
  cancelAnimationFrame: (id: number) => { frames.delete(id); },
  setTimeout, clearTimeout,
};
const paint = () => { const queued = [...frames.values()]; frames.clear(); for (const callback of queued) callback(0); };
let started = 0;
let cleaned = 0;
const cancel = afterPanelPaint(() => { started++; return () => { cleaned++; }; });
assert.equal(started, 0);
paint();
assert.equal(started, 0, "Background initialization leaves the first frame free to paint");
paint();
assert.equal(started, 1);
cancel();
assert.equal(cleaned, 1, "Unmount retains startup work cleanup");
const cancelBeforePaint = afterPanelPaint(() => { started++; });
cancelBeforePaint(); paint(); paint();
assert.equal(started, 1, "Closing before first paint cancels startup work");
const cancelBetweenFrames = afterPanelPaint(() => { started++; });
paint(); cancelBetweenFrames(); paint();
assert.equal(started, 1, "Closing after the first frame cancels the pending second frame");
let notifyPaint!: (value: { getEntries: () => Array<{ name: string }> }) => void;
let disconnected = 0;
(globalThis as any).window.PerformanceObserver = class {
  static supportedEntryTypes = ["paint"];
  constructor(callback: typeof notifyPaint) { notifyPaint = callback; }
  observe(options: unknown) { assert.deepEqual(options, { type: "paint", buffered: true }); }
  disconnect() { disconnected++; }
};
const cancelObserved = afterPanelPaint(() => { started++; return () => { cleaned++; }; });
paint(); paint();
assert.equal(started, 1, "A busy browser must paint before background work starts");
notifyPaint({ getEntries: () => [{ name: "first-paint" }] }); paint();
assert.equal(started, 1, "Wait for visible content, not only the background color");
notifyPaint({ getEntries: () => [{ name: "first-contentful-paint" }] });
assert.equal(started, 1);
paint();
assert.equal(started, 2);
cancelObserved();
assert.equal(cleaned, 2);
assert.ok(disconnected > 0);
const cancelledObserver = afterPanelPaint(() => { started++; });
cancelledObserver();
notifyPaint({ getEntries: () => [{ name: "first-contentful-paint" }] }); paint();
assert.equal(started, 2, "A queued observer callback cannot start work after unmount");
assert.equal(frames.size, 0);
let watchdog!: () => void;
(globalThis as any).window.setTimeout = (callback: () => void) => { watchdog = callback; return 1; };
(globalThis as any).window.clearTimeout = () => {};
const cancelSilentObserver = afterPanelPaint(() => { started++; });
watchdog(); paint();
assert.equal(started, 3, "Hosts that never report paint must still initialize");
notifyPaint({ getEntries: () => [{ name: "first-contentful-paint" }] }); paint();
assert.equal(started, 3, "A late paint report cannot initialize the same subsystem twice");
cancelSilentObserver();

const source = await readFile(new URL("../src/js/lib/cep/node.ts", import.meta.url), "utf8");
const compiled = new Bun.Transpiler({ loader: "ts" }).transformSync(source).replace(/^export /gm, "");
const required: string[] = [];
runInNewContext(compiled, { window: { cep: {} }, require: (name: string) => { required.push(name); return {}; } });
runInNewContext(compiled, { window: {}, require: () => { throw new Error("Browser startup must not load Node modules"); } });

let normalizedPaths = 0;
mock.module("../src/js/lib/cep/node", () => ({ fs: {}, path: { sep: "\\" } }));
mock.module("../src/js/lib/utils/bolt", () => ({ csi: {} }));
mock.module("../src/js/main/cloudLibrary", () => ({ isCloudSound: () => false }));
mock.module("../src/js/main/library", () => ({ normalizeDialogPath: (value: string) => { normalizedPaths++; return value; } }));
(globalThis as any).window = { setTimeout, clearTimeout };
(globalThis as any).localStorage = { getItem: () => null, setItem: () => {} };
const metadataSounds = {
  "file:c:/startup/0.wav": { waveformFingerprint: "c:/startup/0.wav:44:1", waveform: [0.2, 0.8], labelColor: "red" },
  "file:c:/startup/1.wav": { waveformFingerprint: "c:/startup/1.wav:44:0", waveform: [0.2, 0.8] },
  "file:c:/startup/2.wav": { favorite: true, favoriteCollection: "saved" },
  "file:c:/startup/3.wav": { waveformFingerprint: "c:/startup/3.wav:44:1", waveform: [] },
};
registerPlatform({ mode: "adobe", capabilities: { nativeStorage: true }, storage: {
  getLibraryMetadata: async () => ({ ok: true, data: JSON.stringify({ version: 1, sounds: metadataSounds, folders: {}, updatedAt: 1 }) }),
} } as unknown as SoundDesignerPlatform);
const { hydrateLibraryMetadata, loadPortableLibraryMetadata } = await import("../src/js/main/libraryMetadata");
await loadPortableLibraryMetadata();
const sounds = Array.from({ length: 50000 }, (_, id) => ({ id: String(id), path: `C:/Startup/${id}.wav`, size: 44, modifiedAt: 1,
  favorite: false, waveform: new Float32Array(), waveformReal: false,
})) as any;
normalizedPaths = 0;
const start = performance.now();
const hydrated = hydrateLibraryMetadata([], sounds).sounds;
const elapsedMs = Math.round(performance.now() - start);
assert.equal(hydrated.length, sounds.length);
assert.equal(hydrated[0].waveformReal, true);
assert.equal(hydrated[0].labelColor, "red");
assert.equal(hydrated[1].waveformReal, false, "Changed audio must reject the cached envelope");
assert.equal(hydrated[2].favorite, true);
assert.equal(hydrated[2].favoriteCollection, "saved");
assert.equal(hydrated[3].waveformReal, false, "Empty cached data is not a waveform");
assert.equal(hydrated[49999].favorite, false);
assert.equal(normalizedPaths, sounds.length + 2, "Uncached sounds must not normalize their paths again for a waveform fingerprint");
assert.deepEqual(required.sort(), ["crypto", "fs", "https", "os", "path"], "CEP startup loads only the Node modules used by the extension");
console.log(`Startup checks passed: required Node modules, browser isolation, metadata/cache behavior; 50,000 sounds hydrated in ${elapsedMs} ms with ${normalizedPaths} path normalizations.`);
