import assert from "node:assert/strict";
import { mkdir, readFile, writeFile, rm } from "node:fs/promises";
import path from "node:path";
import { spawn } from "node:child_process";

// Exercise the actual media handler in Resolve's Electron, without starting Resolve or its native addon.
const directory = path.resolve("output/performance-20261015/native-media");
const preparation = process.env.NATIVE_PREPARATION === "1";
const preparationRace = process.env.NATIVE_PREPARATION_RACE === "1";
assert.ok(!preparationRace || preparation, "The preparation race requires NATIVE_PREPARATION=1");
await mkdir(directory, { recursive: true });
const main = await readFile("resolve/src/main/main.ts", "utf8");
const register = main.match(/const registerUiProtocol = [\s\S]*?\n};/)?.[0];
const types = main.match(/const UI_CONTENT_TYPES: [\s\S]*?\n};/)?.[0];
assert.ok(register && types, "Locate the real protocol registration and MIME types");
const protocolSource = path.join(directory, "protocol.ts");
await writeFile(protocolSource, `import path from 'node:path';
import { existsSync } from 'node:fs';
import { open, readFile, stat } from 'node:fs/promises';
import * as utilities from ${JSON.stringify(path.resolve("resolve/src/main/uiProtocol.ts"))};
const { isSupportedMediaPath, resolveMediaRange, resolveUiAssetPath, createMediaResponse } = utilities as any;
const UI_SCHEME = 'sounddesigner', MEDIA_HOST = 'media';
let handler: (request: Request) => Promise<Response>;
const protocol = { handle: (_scheme: string, callback: typeof handler) => { handler = callback; } };
const getPluginRoot = () => process.env.SD_PLUGIN_ROOT!;
${types}
${register}
registerUiProtocol();
export { handler };
`);
const build = await Bun.build({ entrypoints: [protocolSource], outdir: directory, target: "node", format: "cjs", naming: "protocol.cjs" });
assert.ok(build.success, JSON.stringify(build.logs));
const fixtures = [];
for (const seconds of preparation ? [120] : [15, 120, 180]) {
  const sampleRate = 44100, blockAlign = 6;
  const bytes = Buffer.alloc(44 + seconds * sampleRate * blockAlign);
  bytes.write("RIFF", 0); bytes.writeUInt32LE(bytes.length - 8, 4); bytes.write("WAVEfmt ", 8);
  bytes.writeUInt32LE(16, 16); bytes.writeUInt16LE(1, 20); bytes.writeUInt16LE(2, 22);
  bytes.writeUInt32LE(sampleRate, 24); bytes.writeUInt32LE(sampleRate * blockAlign, 28);
  bytes.writeUInt16LE(blockAlign, 32); bytes.writeUInt16LE(24, 34); bytes.write("data", 36); bytes.writeUInt32LE(bytes.length - 44, 40);
  const filePath = path.join(directory, `stereo-${seconds}.wav`);
  await writeFile(filePath, bytes);
  fixtures.push({ seconds, filePath, url: `sounddesigner://media/${Buffer.from(filePath).toString("base64url")}` });
}
const resultPath = path.join(directory, "result.json");
await rm(resultPath, { force: true });
await writeFile(path.join(directory, "fixtures.json"), JSON.stringify(fixtures));
await writeFile(path.join(directory, "preload.cjs"), `const fs = require('node:fs');
const fixtures = require('./fixtures.json');
const preparation = ${preparation};
const ok = data => ({ ok: true, data }), noEvents = () => () => {};
const sounds = fixtures.map((fixture, index) => ({ id: 'native-' + index, folderId: 'native-folder', directoryId: 'native-folder', name: 'Native ' + fixture.seconds, path: fixture.filePath, size: fs.statSync(fixture.filePath).size, modifiedAt: 1, duration: 0, extension: 'wav', tags: [], waveform: [] }));
const tree = { id: 'native-folder', rootId: 'native-folder', name: 'Native test', path: __dirname, directFileCount: sounds.length, totalFileCount: sounds.length, children: [] };
const snapshot = { updatedAt: 1, sounds, folders: [{ id: tree.id, name: tree.name, path: tree.path, indexedAt: 1, fileCount: sounds.length, tree }] };
const preferences = { autoPreview: false, loop: true, localSourceEnabled: true, cloudLibraryEnabled: false, freesoundLibraryEnabled: false, freesoundSourceEnabled: false, insertionTarget: 'playhead', conversionPolicy: preparation ? 'always' : 'unsupported', normalization: 'preserve', normalizationTargetDb: -3, freesoundLicenseFilter: 'commercial' };
localStorage.setItem('sounddesigner.preferences.v1', JSON.stringify(preferences));
localStorage.setItem('sounddesigner.cloud-enabled.v1', 'false');
localStorage.removeItem('sounddesigner.library-metadata.v1');
let metadata = { version: 1, updatedAt: 1, sounds: {}, folders: {}, collections: [] };
window.__nativeErrors = []; window.addEventListener('error', event => window.__nativeErrors.push(event.message));
window.__nativeAudios = []; window.__nativePlaybackEvents = []; const NativeAudio = window.Audio;
window.Audio = class extends NativeAudio {
  constructor(source) {
    super(source); window.__nativeAudios.push(this);
    this.addEventListener('playing', () => { this.__playingAt = performance.now(); });
    for (const type of ['pause', 'play', 'waiting', 'stalled']) this.addEventListener(type, () => window.__nativePlaybackEvents.push({ type, time: this.currentTime }));
  }
  play() { this.__requestedAt = performance.now(); return super.play(); }
};
window.__nativeDecoders = { realtime: 0, offline: 0 };
const RealtimeContext = window.AudioContext, OfflineContext = window.OfflineAudioContext;
window.AudioContext = class extends RealtimeContext { constructor(...args) { super(...args); window.__nativeDecoders.realtime++; } };
window.OfflineAudioContext = class extends OfflineContext { constructor(...args) { super(...args); window.__nativeDecoders.offline++; } };
const { ipcRenderer } = require('electron');
let held = true, releases = []; window.__nativeBridgeReads = 0; window.__nativeMetadataWrites = 0;
Object.defineProperty(window, '__holdReads', { get: () => held, set: value => { held = value; ipcRenderer.send('native-test:hold', value); } });
window.__releaseReads = () => { window.__holdReads = false; for (const release of releases.splice(0)) release(); };
window.__nativePreparedWrites = 0; window.__nativeInserts = []; window.__nativeDrags = [];
let releasePrepared;
const preparedReady = new Promise(resolve => { releasePrepared = resolve; });
window.__releasePrepared = releasePrepared;
window.soundDesigner = {
  storage: { getInfo: async () => ok({ root: __dirname, manifestPath: __dirname + '/mock.json', audioStorageMode: 'central' }), getPreferences: async () => ok(preferences), savePreferences: async () => ok({ saved: true }), getLibraryMetadata: async () => ok(metadata), saveLibraryMetadata: async value => { window.__nativeMetadataWrites++; metadata = value; return ok({ saved: true }); }, getFreesoundApiKey: async () => ok(''), saveFreesoundApiKey: async () => ok({ saved: true }) },
  library: { getSnapshot: async () => ok(structuredClone(snapshot)), onScanProgress: noEvents },
  audio: { readFile: async filePath => { window.__nativeBridgeReads++; if (window.__holdReads) await new Promise(resolve => releases.push(resolve)); return ok(new Uint8Array(await fs.promises.readFile(filePath))); }, writePrepared: async value => { await preparedReady; const filePath = __dirname + '/prepared.wav'; await fs.promises.writeFile(filePath, value.bytes); window.__nativePreparedWrites++; return ok({ path: filePath, projectRoot: __dirname, size: value.bytes.length, modifiedAt: 2 }); }, startDrag: async value => { window.__nativeDrags.push(value); return ok({}); }, onDragError: noEvents },
  runtime: { setAlwaysOnTop: async value => ok({ alwaysOnTop: value }), getLatestRelease: async () => ok({ notModified: true }) },
  resolve: { getContext: async () => preparation ? ok({ projectId: 'fixture-project', projectName: 'Fixture project' }) : ({ ok: false, error: { code: 'NO_PROJECT', message: 'Native test has no Resolve project' } }), insertAudio: async value => { window.__nativeInserts.push(value); return ok({ trackIndex: 1 }); } },
  cloud: { onDownloadProgress: noEvents },
};
`);
const harness = path.join(directory, "harness.cjs");
await writeFile(harness, `const { app, BrowserWindow, protocol, ipcMain } = require('electron');
const fs = require('node:fs');
const path = require('node:path');
const { handler } = require('./protocol.cjs');
const fixtures = require('./fixtures.json');
const results = [], requests = []; let ui;
const resultPath = path.join(__dirname, 'result.json');
const profile = path.join(__dirname, 'profile'); fs.mkdirSync(profile, { recursive: true });
app.setPath('userData', profile); app.setPath('sessionData', profile);
let done = false;
function finish(error) { if (done) return; done = true; fs.writeFileSync(resultPath, JSON.stringify({ versions: process.versions, results, ui, requests, error: error && String(error.stack || error) }, null, 2)); app.exit(error ? 1 : 0); }
process.on('uncaughtException', finish); process.on('unhandledRejection', finish);
setTimeout(() => finish(new Error('Native media test timed out')), 45000);
app.commandLine.appendSwitch('autoplay-policy', 'no-user-gesture-required');
protocol.registerSchemesAsPrivileged([{ scheme: 'sounddesigner', privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true, stream: true } }]);
app.whenReady().then(async () => {
  let holdWaveforms = true, waveformReleases = [];
  ipcMain.on('native-test:hold', (_event, value) => { holdWaveforms = value; if (!value) for (const release of waveformReleases.splice(0)) release(); });
  protocol.handle('sounddesigner', async request => {
    if (request.url === 'sounddesigner://app/probe.html') return new Response('<html><body>Media test</body></html>', { headers: { 'content-type': 'text/html' } });
    if (new URL(request.url).host === 'media' && !request.headers.get('range') && holdWaveforms) await new Promise(resolve => waveformReleases.push(resolve));
    const response = await handler(request);
    requests.push({ url: request.url, range: request.headers.get('range'), status: response.status, length: response.headers.get('content-length'), contentRange: response.headers.get('content-range') });
    return response;
  });
  const window = new BrowserWindow({ show: false, webPreferences: { backgroundThrottling: false } });
  await window.loadURL('sounddesigner://app/probe.html');
  for (const fixture of fixtures) {
    const result = await window.webContents.executeJavaScript('(' + (async function(fixture) {
      const audio = new Audio(fixture.url);
      audio.preload = 'metadata';
      await new Promise((resolve, reject) => { audio.onloadedmetadata = resolve; audio.onerror = () => reject(new Error('Audio error ' + audio.error?.message)); });
      const duration = audio.duration;
      audio.currentTime = fixture.seconds - 2;
      await audio.play();
      await new Promise(resolve => setTimeout(resolve, 600));
      const currentTime = audio.currentTime;
      audio.pause(); audio.removeAttribute('src'); audio.load();
      return { expected: fixture.seconds, duration, currentTime };
    }).toString() + ')(' + JSON.stringify(fixture) + ')', true);
    results.push(result);
  }
  const panel = new BrowserWindow({ show: false, width: 1000, height: 700, webPreferences: { backgroundThrottling: false, contextIsolation: false, sandbox: false, preload: path.join(__dirname, 'preload.cjs') } });
  await panel.loadURL('sounddesigner://app/index.html');
  ui = await panel.webContents.executeJavaScript('(' + (async function(fixtures) {
    const wait = async predicate => { const start = Date.now(); while (!predicate()) { if (Date.now() - start > 12000) throw new Error('Panel condition timed out: ' + predicate.toString()); await new Promise(resolve => setTimeout(resolve, 20)); } };
    await wait(() => document.querySelectorAll('.sound-row').length === fixtures.length);
    const rows = [];
    for (let index = 0; index < fixtures.length; index++) {
      window.__holdReads = true;
      if (${preparationRace}) {
        document.querySelectorAll('.sound-row')[index].click();
        await wait(() => window.__nativeBridgeReads > 0);
      }
      const clickedAt = performance.now();
      document.querySelectorAll('.sound-row')[index].querySelector('.row-play').click();
      await wait(() => window.__nativeAudios[index]?.duration > 0 && !window.__nativeAudios[index].paused && window.__nativeAudios[index].__playingAt >= clickedAt);
      const audio = window.__nativeAudios[index];
      const requestMs = audio.__requestedAt - clickedAt, playingMs = audio.__playingAt - clickedAt;
      if (audio.duration !== fixtures[index].seconds) throw new Error('Panel truncated audio to ' + audio.duration);
      audio.currentTime = fixtures[index].seconds > 100 ? 30 : 10;
      await new Promise(resolve => setTimeout(resolve, 200));
      const before = audio.currentTime;
      const decodersBefore = { ...window.__nativeDecoders };
      const writesBefore = window.__nativeMetadataWrites, eventsBefore = window.__nativePlaybackEvents.length;
      const positions = []; let sampling = true;
      const transitions = [];
      const preview = document.querySelector('.channel-waveform.has-mode-controls');
      const observer = new MutationObserver(records => { for (const record of records) if (record.type === 'attributes') transitions.push({ busy: preview.getAttribute('aria-busy'), wasBusy: record.oldValue, at: performance.now() }); });
      observer.observe(preview, { attributes: true, attributeOldValue: true, attributeFilter: ['aria-busy'] });
      const sample = () => { if (sampling) { positions.push(audio.currentTime); requestAnimationFrame(sample); } }; requestAnimationFrame(sample);
      window.__releaseReads();
      await wait(() => document.querySelector('.channel-waveform.has-mode-controls')?.getAttribute('aria-busy') === 'false' && document.querySelectorAll('.channel-waveform.has-mode-controls .channel-lane').length === 2);
      if (${preparation}) {
        if (!${preparationRace}) {
          await new Promise(resolve => setTimeout(resolve, 400));
          if (window.__nativeBridgeReads) throw new Error('Automatic timeline conversion started during preview playback');
        } else {
          window.__releasePrepared();
          await wait(() => window.__nativePreparedWrites === 1);
        }
      }
      window.dispatchEvent(new Event('focus'));
      await new Promise(resolve => setTimeout(resolve, 1100));
      sampling = false;
      observer.disconnect();
      if (transitions.some(change => change.wasBusy === 'false' && change.busy === 'true')) throw new Error('Completed channel analysis started again: ' + JSON.stringify(transitions));
      if (window.__nativeAudios.length !== index + 1 || audio.paused || audio.currentTime < before - 0.1 || positions.some(time => time < before - 0.1)) throw new Error('Analysis restarted or stopped native playback');
      rows.push({ expected: fixtures[index].seconds, duration: audio.duration, requestMs, playingMs, before, after: audio.currentTime, sources: window.__nativeAudios.length, analysisRealtimeContexts: window.__nativeDecoders.realtime - decodersBefore.realtime, analysisOfflineContexts: window.__nativeDecoders.offline - decodersBefore.offline, bridgeReads: window.__nativeBridgeReads, writesDuringPlayback: window.__nativeMetadataWrites - writesBefore, events: window.__nativePlaybackEvents.slice(eventsBefore), transitions, lanes: document.querySelectorAll('.channel-waveform.has-mode-controls .channel-lane').length, label: document.querySelectorAll('.sound-row')[index].querySelector('.sound-meta span')?.textContent });
      document.querySelector('button[aria-label="Stop and return to start"]').click();
      await wait(() => window.__nativeMetadataWrites > writesBefore);
      if (${preparation}) {
        await wait(() => window.__nativeBridgeReads > 0);
        window.__releasePrepared();
        await wait(() => window.__nativePreparedWrites === 1);
        const writes = window.__nativePreparedWrites;
        document.querySelector('button[aria-label="Insert sound at the current playhead"]').click();
        await wait(() => window.__nativeInserts.length === 1);
        if (!window.__nativeInserts[0].preparedPath.endsWith('/prepared.wav') || window.__nativePreparedWrites !== writes) throw new Error('Timeline insertion must reuse the prepared copy');
        document.querySelector('.sound-row').dispatchEvent(new DragEvent('dragstart', { bubbles: true, cancelable: true, dataTransfer: new DataTransfer() }));
        await wait(() => window.__nativeDrags.length === 1);
        if (window.__nativeDrags[0].path !== window.__nativeInserts[0].preparedPath || window.__nativePreparedWrites !== writes) throw new Error('Native drag must reuse the same prepared copy');
        if (window.__nativeAudios.length !== index + 1 || preview.getAttribute('aria-busy') !== 'false') throw new Error('Idle preparation or insertion replaced the original preview');
      }
    }
    if (window.__nativeErrors.length) throw new Error(window.__nativeErrors.join('; '));
    return rows;
  }).toString() + ')(' + JSON.stringify(fixtures) + ')', true);
  finish();
}).catch(finish);
`);
const electron = process.env.RESOLVE_ELECTRON || "C:/Program Files/Blackmagic Design/DaVinci Resolve/Electron/electron.exe";
const env = { ...process.env, SD_PLUGIN_ROOT: path.resolve("resolve/dist/plugin/com.sound.designer.resolve") };
delete env.ELECTRON_RUN_AS_NODE;
const code = await new Promise<number | null>((resolve, reject) => {
  const child = spawn(electron, [harness, `--user-data-dir=${path.join(directory, "profile")}`], { env, windowsHide: true, stdio: "ignore" });
  child.once("error", reject); child.once("exit", resolve);
});
const result = JSON.parse(await readFile(resultPath, "utf8"));
await writeFile(path.join(directory, preparation ? preparationRace ? "preparation-race.json" : "preparation-deferred.json" : "waveform-continuity.json"), JSON.stringify(result, null, 2));
console.log(JSON.stringify({ electron: result.versions.electron, results: result.results, ui: result.ui, requests: result.requests.length, error: result.error }));
assert.equal(code, 0, result.error);
assert.equal(result.error, undefined);
for (const row of result.results) {
  assert.ok(Math.abs(row.duration - row.expected) < 0.05, `Native duration must be ${row.expected}s, got ${row.duration}s`);
  assert.ok(row.currentTime > row.expected - 2 && row.currentTime < row.expected, "Native playback reaches the end of the original file");
}
assert.equal(result.results.length, fixtures.length);
assert.equal(result.ui.length, fixtures.length);
for (const row of result.ui) {
  assert.equal(row.bridgeReads, preparationRace ? 1 : 0, "Automatic timeline conversion must wait until playback stops");
  assert.equal(row.writesDuringPlayback, 0, "Waveform completion must not serialize/persist library metadata during playback");
  assert.deepEqual(row.events, [], "Analysis and background preparation cannot pause/resume or starve the media element");
  assert.equal(row.analysisRealtimeContexts, preparationRace ? 1 : 0, "Only preparation already requested before playback may open a realtime decoder");
  assert.equal(row.analysisOfflineContexts, 1, "Waveform analysis uses one hardware-independent decoder per source");
}
