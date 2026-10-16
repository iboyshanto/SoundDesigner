import assert from "node:assert/strict";
import { mock } from "bun:test";
import { registerPlatform } from "../src/js/platform/client";
import type { SoundDesignerPlatform } from "../src/js/platform/types";

mock.module("../src/js/lib/cep/node", () => ({ fs: {}, https: {}, path: {} }));
mock.module("../src/js/lib/utils/bolt", () => ({ csi: {} }));
let reads = 0;
let closes = 0;
let decodes = 0;
let bytes = new Uint8Array([1, 2, 3]);
let decodedBytes: ArrayBuffer | undefined;
let decodedDuration = 1;
let decodedLength = 4;
let failDecode = false;
let activeDecodes = 0;
let maxActiveDecodes = 0;
let holdDecode: (() => Promise<void>) | undefined;
let holdClose: (() => Promise<void>) | undefined;
let waveformSampleRate = 0;
const samples = new Float32Array([-0.5, 0.2, -0.1, 0.75]);
(globalThis as any).window = {
  AudioContext: class {
    constructor(options: AudioContextOptions) { waveformSampleRate = options.sampleRate || 0; }
    async decodeAudioData(value: ArrayBuffer) {
      decodes++;
      decodedBytes = value;
      activeDecodes++;
      maxActiveDecodes = Math.max(maxActiveDecodes, activeDecodes);
      try {
        if (holdDecode) await holdDecode();
        if (failDecode) throw new Error("Unsupported format");
        return { duration: decodedDuration, length: decodedLength, numberOfChannels: 1, getChannelData: () => samples };
      } finally { activeDecodes--; }
    }
    async close() { closes++; if (holdClose) await holdClose(); }
  },
};
registerPlatform({ capabilities: { nativeAudioPreparation: true, nativeCloud: true },
  audio: { readFile: async () => { reads++; return { ok: true, data: bytes }; } },
  cloud: { readFreesoundPreview: async () => { reads++; return { ok: true, data: bytes }; } },
} as unknown as SoundDesignerPlatform);
const { decodeAudioWaveformChannels, decodeRemoteAudioWaveformChannels, compactWaveformFromChannels, renderProcessedPreview } = await import("../src/js/main/audioWaveform");
const initial = await decodeAudioWaveformChannels("full.wav", 3, 1, 1);
assert.equal(decodedBytes, bytes.buffer, "Full-span native bytes are decoded without another buffer copy");
assert.equal(initial.length, 1);
assert.equal(initial[0].length, 3072, "Peak detail is preserved");
assert.equal(waveformSampleRate, 12000, "Waveform decoding uses bounded-rate PCM, independent of playback/FX");
assert.ok(compactWaveformFromChannels(initial).some(value => value > 0));
const beforeCached = reads;
assert.equal(await decodeAudioWaveformChannels("full.wav", 3, 1, 1), initial);
assert.equal(reads, beforeCached, "Cached waveforms perform no native reads");
bytes = new Uint8Array([99, 1, 2, 3, 99]).subarray(1, 4);
await decodeAudioWaveformChannels("view.wav", 3, 1, 1);
assert.deepEqual([...new Uint8Array(decodedBytes!)], [1, 2, 3], "Native subviews exclude unrelated buffer bytes");
assert.notEqual(decodedBytes, bytes.buffer);
bytes = new Uint8Array([4, 5, 6]);
await decodeRemoteAudioWaveformChannels("https://cdn.freesound.org/test.mp3", 1);
assert.equal(decodedBytes, bytes.buffer, "Native remote preview bytes also avoid a duplicate copy");
const beforeRejected = reads;
assert.deepEqual(await decodeAudioWaveformChannels("large.wav", 129 * 1024 * 1024, 1, 1), []);
assert.deepEqual(await decodeAudioWaveformChannels("cancelled.wav", 3, 1, 1, () => false), []);
assert.equal(reads, beforeRejected, "Oversized and cancelled requests do no I/O");
await assert.rejects(renderProcessedPreview({ path: "music.wav", duration: 144.1, size: 40 * 1024 * 1024 } as any, null, {}), /two-minute/, "Waveform support does not raise the live FX duration limit");
await assert.rejects(renderProcessedPreview({ path: "large.wav", duration: 1, size: 40 * 1024 * 1024 } as any, null, {}), /too large/, "Waveform support does not raise the live FX byte limit");
decodedDuration = 144.1;
assert.equal((await decodeAudioWaveformChannels("reported-music.wav", 40 * 1024 * 1024, 1, decodedDuration)).length, 1, "Reported 40 MB music produces peaks beyond the old two-minute/32 MB limits");
decodedDuration = 969;
assert.equal((await decodeAudioWaveformChannels("long-music.opus", 17 * 1024 * 1024, 1, decodedDuration)).length, 1, "Sixteen-minute compressed music produces peaks");
assert.equal((await decodeRemoteAudioWaveformChannels("https://cdn.freesound.org/long-music.mp3", decodedDuration)).length, 1, "Remote music uses the waveform duration limit too");
decodedDuration = 1801;
assert.deepEqual(await decodeAudioWaveformChannels("unknown-long.wav", 3, 1, 0), []);
decodedDuration = 1;
decodedLength = 30 * 1024 * 1024;
assert.deepEqual(await decodeAudioWaveformChannels("unknown-large-pcm.wav", 3, 1, 0), []);
decodedLength = 4;
failDecode = true;
assert.deepEqual(await decodeAudioWaveformChannels("unsupported.wav", 3, 1, 0), []);
failDecode = false;
for (let i = 0; i < 10; i++) await decodeAudioWaveformChannels(`bounded-${i}.wav`, 3, 1, 1);
const beforeEvicted = reads;
await decodeAudioWaveformChannels("bounded-0.wav", 3, 1, 1);
assert.equal(reads, beforeEvicted + 1, "The waveform cache evicts old entries rather than growing indefinitely");
await decodeAudioWaveformChannels("bounded-9.wav", 3, 1, 1);
assert.equal(reads, beforeEvicted + 1, "Recently decoded waveforms remain cached");

let releaseDecode!: () => void;
holdDecode = () => new Promise(resolve => { releaseDecode = resolve; });
let firstInterested = true;
const beforeConcurrent = reads;
const firstRequest = decodeAudioWaveformChannels("shared.wav", 3, 1, 1, () => firstInterested);
const secondRequest = decodeAudioWaveformChannels("shared.wav", 3, 1, 1);
while (!releaseDecode) await new Promise(resolve => setTimeout(resolve, 0));
firstInterested = false;
holdDecode = undefined;
releaseDecode();
assert.deepEqual(await firstRequest, [], "Cancelled consumers do not receive stale results");
assert.equal((await secondRequest).length, 1, "Cancelling one consumer does not cancel another consumer's waveform");
assert.equal(reads, beforeConcurrent + 1, "Concurrent requests for the same file share one native read and decode");

holdDecode = () => new Promise(resolve => setTimeout(resolve, 5));
let queuedInterested = true;
const beforeQueue = reads;
const jobs = [
  decodeAudioWaveformChannels("queue-first.wav", 3, 1, 1),
  decodeAudioWaveformChannels("queue-cancelled.wav", 3, 1, 1, () => queuedInterested),
  decodeAudioWaveformChannels("queue-last.wav", 3, 1, 1),
];
queuedInterested = false;
await Promise.all(jobs);
holdDecode = undefined;
assert.equal(reads, beforeQueue + 2, "Requests cancelled while queued never read the file");
assert.equal(maxActiveDecodes, 1, "Rapid selection never starts concurrent waveform decoders");
failDecode = true;
await decodeAudioWaveformChannels("retry.wav", 3, 1, 1);
failDecode = false;
assert.equal((await decodeAudioWaveformChannels("retry.wav", 3, 1, 1)).length, 1, "Transient decoder failures remain retryable");
const originalNow = Date.now;
let clock = 0;
let extractionInterested = true;
const cancelExtraction = setTimeout(() => { extractionInterested = false; }, 0);
try {
  // Force the extraction budget to expire so cancellation must run between chunks.
  Date.now = () => { clock += 8; return clock; };
  assert.deepEqual(await decodeAudioWaveformChannels("chunked.wav", 3, 1, 1, () => extractionInterested), []);
  assert.equal(extractionInterested, false, "Peak extraction yields the event loop before completing");
} finally { Date.now = originalNow; clearTimeout(cancelExtraction); }
assert.equal((await decodeAudioWaveformChannels("chunked.wav", 3, 1, 1)).length, 1, "Cancelled partial peaks never enter the cache");
let interestChecks = 0;
const disposedConsumer = () => { if (++interestChecks > 1) throw new Error("Disposed viewport"); return true; };
const disposed = decodeAudioWaveformChannels("disposed.wav", 3, 1, 1, disposedConsumer);
const stillMounted = decodeAudioWaveformChannels("disposed.wav", 3, 1, 1);
assert.deepEqual(await disposed, [], "A disposed consumer cannot reject the shared waveform job");
assert.equal((await stillMounted).length, 1, "A disposed consumer cannot block a healthy consumer");
assert.equal((await decodeAudioWaveformChannels("after-disposed.wav", 3, 1, 1)).length, 1, "A failed interest check cannot poison later waveform jobs");
let releaseFinishingDecode!: () => void;
let releaseClosingContext!: () => void;
holdDecode = () => new Promise(resolve => { releaseFinishingDecode = resolve; });
holdClose = () => new Promise(resolve => { releaseClosingContext = resolve; });
let returningInterest = true;
const departed = decodeAudioWaveformChannels("return-during-close.wav", 3, 1, 1, () => returningInterest);
while (!releaseFinishingDecode) await new Promise(resolve => setTimeout(resolve, 0));
returningInterest = false;
holdDecode = undefined;
releaseFinishingDecode();
while (!releaseClosingContext) await new Promise(resolve => setTimeout(resolve, 0));
const returned = decodeAudioWaveformChannels("return-during-close.wav", 3, 1, 1);
holdClose = undefined;
releaseClosingContext();
assert.deepEqual(await departed, []);
assert.equal((await returned).length, 1, "Returning during cancelled decoder cleanup must not cache a blank waveform");
const beforeActualSize = decodes;
bytes = new Uint8Array(129 * 1024 * 1024);
assert.deepEqual(await decodeAudioWaveformChannels("grew-on-disk.wav", 3, 1, 1), []);
assert.equal(decodes, beforeActualSize, "Actual oversized file bytes are rejected even if index metadata is stale");
assert.equal(decodes, closes, "AudioContexts close on success, oversized PCM and decoder failures");
const realtimeBeforeOffline = decodes;
let offlineDecodes = 0;
let offlineFailure = false;
bytes = new Uint8Array([4, 5, 6]);
(window as any).OfflineAudioContext = class {
  constructor(channels: number, length: number, rate: number) {
    assert.deepEqual([channels, length, rate], [1, 1, 12000], "The offline decoder needs only a minimal render target");
  }
  async decodeAudioData(value: ArrayBuffer) {
    offlineDecodes++;
    assert.equal(value, bytes.buffer);
    if (offlineFailure) throw new Error("Unsupported offline format");
    return { duration: 1, length: samples.length, numberOfChannels: 1, getChannelData: () => samples };
  }
};
assert.equal((await decodeAudioWaveformChannels("offline.wav", 3, 1, 1)).length, 1);
offlineFailure = true;
assert.deepEqual(await decodeAudioWaveformChannels("offline-retry.wav", 3, 1, 1), []);
offlineFailure = false;
const realtimeContext = window.AudioContext;
delete (window as any).AudioContext;
assert.equal((await decodeAudioWaveformChannels("offline-retry.wav", 3, 1, 1)).length, 1, "Offline decoding works without an output AudioContext and failed decodes remain retryable");
(window as any).AudioContext = realtimeContext;
assert.equal(offlineDecodes, 3);
assert.equal(decodes, realtimeBeforeOffline, "Waveform decoding never touches realtime output when offline decoding is available");
const originalFetch = globalThis.fetch;
const readsBeforeStream = reads;
let cancelledOversizedStream = false;
registerPlatform({ mode: "resolve", capabilities: { nativeAudioPreparation: true }, audio: {
  readFile: async () => { throw new Error("Waveform reads must not use bulk IPC"); },
} } as unknown as SoundDesignerPlatform);
try {
  globalThis.fetch = (async (url, options) => {
    assert.ok(String(url).startsWith("sounddesigner://media/"));
    assert.equal(options?.cache, "no-store");
    return { ok: true, headers: new Headers({ "content-length": "3" }), arrayBuffer: async () => bytes.buffer } as Response;
  }) as typeof fetch;
  assert.equal((await decodeAudioWaveformChannels("C:/native-stream.wav", 3, 1, 1)).length, 1);
  assert.equal(reads, readsBeforeStream, "Resolve waveform bytes arrive through the media protocol instead of the audio IPC bridge");
  globalThis.fetch = (async () => ({ ok: true, headers: new Headers({ "content-length": String(129 * 1024 * 1024) }), body: { cancel: async () => { cancelledOversizedStream = true; } }, arrayBuffer: async () => { throw new Error("Oversized body must not be allocated"); } }) as unknown as Response) as typeof fetch;
  assert.deepEqual(await decodeAudioWaveformChannels("C:/grew-native-stream.wav", 3, 1, 1), []);
  assert.equal(cancelledOversizedStream, true, "A grown native source is cancelled before allocating its body");
} finally { globalThis.fetch = originalFetch; }
console.log("Waveform checks passed: native buffer ownership/subviews, peak detail, cache bounds, cancellation, PCM limits and decoder cleanup.");
