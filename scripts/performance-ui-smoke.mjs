import assert from "node:assert/strict";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
const { chromium } = await import(process.env.PLAYWRIGHT_MODULE || "playwright");
const browser = await chromium.launch({ headless: true, ...(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : {}) });
const baseline = process.env.PERFORMANCE_BASELINE === "1";
const soundCount = Number(process.env.PERFORMANCE_SOUNDS || 10000);
const compactIndex = process.env.PERFORMANCE_COMPACT === "1";
const cachedWaveformCheck = process.env.PERFORMANCE_CACHED_WAVEFORM === "1";
const slowStartup = process.env.PERFORMANCE_SLOW_STARTUP === "1";
const largeWaveform = process.env.PERFORMANCE_LARGE_WAVEFORM === "1";
const analysisContinuity = process.env.PERFORMANCE_ANALYSIS_CONTINUITY === "1";
const longMusic = analysisContinuity || largeWaveform || process.env.PERFORMANCE_MUSIC === "1";
const savedFavoriteCheck = process.env.PERFORMANCE_SAVED_FAVORITE === "1";
const macReveal = process.env.PERFORMANCE_REVEAL_MAC === "1";
const revealCheck = macReveal || process.env.PERFORMANCE_REVEAL === "1";
const latencyCheck = process.env.PERFORMANCE_LATENCY === "1";
const playbackCheck = latencyCheck || revealCheck || cachedWaveformCheck || longMusic || savedFavoriteCheck || process.env.PERFORMANCE_PLAYBACK === "1";
const fixtureAudio = process.env.PERFORMANCE_AUDIO_FILE ? (await readFile(process.env.PERFORMANCE_AUDIO_FILE)).toString("base64") : null;
const results = [];
try {
  const modes = process.env.PERFORMANCE_HOST ? [process.env.PERFORMANCE_HOST] : ["adobe", "resolve"];
  for (const mode of Array.from({ length: Number(process.env.PERFORMANCE_RUNS || 1) }, () => modes).flat()) {
    assert.ok(mode === "adobe" || mode === "resolve", "Performance host must be adobe or resolve");
    const page = await browser.newPage({ viewport: { width: 1000, height: 700 } });
    const cdp = await page.context().newCDPSession(page);
    await cdp.send("Performance.enable");
    if (process.env.PERFORMANCE_CPU_RATE) await cdp.send("Emulation.setCPUThrottlingRate", { rate: Number(process.env.PERFORMANCE_CPU_RATE) });
    const taskTime = async () => (await cdp.send("Performance.getMetrics")).metrics.find(metric => metric.name === "TaskDuration").value;
    const errors = [];
    page.on("pageerror", error => errors.push(error.stack || error.message));
    if (baseline) {
      await page.route(/\/main\/App\.svelte(?:\?.*)?$/, async route => {
        const url = route.request().url().replace("/App.svelte", "/.performance-baseline-App.svelte");
        await route.fulfill({ response: await route.fetch({ url }) });
      });
    }
    if (mode === "adobe") {
      await page.route(/\/hosts\/adobe\/platform\.ts(?:\?.*)?$/, route => route.fulfill({ contentType: "text/javascript", body: "export const createAdobePlatform = () => window.__performancePlatform;" }));
    }
    await page.addInitScript(({ mode, baseline, soundCount, compactIndex, playbackCheck, longMusic, largeWaveform, savedFavoriteCheck, fixtureAudio, cachedWaveformCheck, slowStartup, analysisContinuity, revealCheck, macReveal, latencyCheck }) => {
      const ok = data => ({ ok: true, data });
      const noEvents = () => () => {};
      const count = soundCount;
      const sounds = Array.from({ length: count }, (_, index) => ({
        id: `file-${index}`, folderId: "folder-perf", directoryId: "folder-perf",
        name: `${longMusic ? "Music " : ""}Whoosh ${String(index).padStart(5, "0")} Group${index % 20}`, path: `C:/Performance/${index}.wav`,
        size: 16044, modifiedAt: 1, duration: latencyCheck ? (index % 2 ? 0 : 1) : playbackCheck ? 0 : 1, extension: "wav", tags: ["whoosh"],
        waveform: compactIndex ? [] : Array(96).fill(0.4), favorite: index % 5 === 0,
      }));
      const metadata = { version: 1, updatedAt: 1, folders: {}, sounds: {},
        collections: Array.from({ length: 100 }, (_, i) => ({ id: `collection-${i}`, name: `Collection ${i}`, parentId: "" })) };
      for (let i = 0; i < count; i += 5) metadata.sounds[`file:c:/performance/${i}.wav`] = { favorite: true, favoriteCollection: `collection-${(i / 5) % 100}` };
      if (savedFavoriteCheck) metadata.sounds["source:freesound:saved-only"] = { favorite: true, cloudSound: {
        id: "saved-only", source: "freesound", sourceId: "saved-only", folderId: "cloud", directoryId: "cloud", name: "Saved Cloud Only",
        path: "C:/Performance/saved.wav", extension: "wav", size: 16044, modifiedAt: 1, duration: 0, tags: [], accent: "graphite",
      } };
      const tree = { id: "folder-perf", rootId: "folder-perf", name: "Performance", path: "C:/Performance", directFileCount: count, totalFileCount: count, children: [] };
      if (revealCheck) {
        const sound = sounds[count - 5];
        sound.originalPath = macReveal ? "/Volumes/Original SFX/Cafe\u0301/音 Hit\\Reverse.wav" : "C:/Original Library/source ' & (mix).wav";
        if (macReveal) {
          const parentPath = "/Volumes/SFX Library/Cafe\u0301";
          sound.path = `${parentPath}/Hits\\FX/prepared.wav`;
          sound.directoryId = "mac-leaf";
          tree.directFileCount--;
          tree.children.push({ id: "mac-parent", rootId: tree.id, name: "Café", path: parentPath, directFileCount: 0, totalFileCount: 1, children: [
            { id: "mac-leaf", rootId: tree.id, name: "Hits\\FX", path: `${parentPath}/Hits\\FX`, directFileCount: 1, totalFileCount: 1, children: [] },
          ] });
        }
        const key = `file:${macReveal ? sound.path.normalize("NFC") : sound.path.toLowerCase()}`;
        metadata.sounds[key] = { ...metadata.sounds[key], favorite: true, labelColor: "purple" };
      }
      const snapshot = { updatedAt: 1, sounds, folders: [{ id: tree.id, name: tree.name, path: tree.path, indexedAt: 1, fileCount: count, tree }] };
      window.__performanceReplaceSelectedFile = () => {
        const name = document.querySelector(".sound-row.is-selected .sound-title-line strong")?.textContent;
        const sound = snapshot.sounds.find(sound => sound.name === name);
        if (!sound) throw new Error("No selected fixture file");
        sound.modifiedAt++;
        snapshot.updatedAt++;
        window.dispatchEvent(new Event("focus"));
      };
      const preferences = { autoPreview: false, loop: true, localSourceEnabled: true, cloudLibraryEnabled: false, freesoundLibraryEnabled: false,
        freesoundSourceEnabled: false, insertionTarget: "playhead", conversionPolicy: "unsupported", normalization: "preserve", normalizationTargetDb: -3, freesoundLicenseFilter: "commercial" };
      localStorage.setItem("sounddesigner.preferences.v1", JSON.stringify(preferences));
      localStorage.setItem("sounddesigner.cloud-enabled.v1", "false");
      localStorage.setItem("sounddesigner.sidebar-pin.v1", "true");
      window.__performanceStats = { reads: [], decodes: [], contexts: 0, closes: 0, offlineContexts: 0, offlineCompleted: 0, audioSources: 0, hiddenTimers: 0, metadataWrites: 0, preferencesWrites: 0, snapshots: 0, events: [], startedAt: performance.now() };
      const backgroundStarted = type => window.__performanceStats.events.push({ type, at: performance.now(), painted: performance.getEntriesByName("first-contentful-paint").length > 0 });
      const getItem = Storage.prototype.getItem;
      Storage.prototype.getItem = function(key) {
        if (key === "sounddesigner.library-metadata.v1") backgroundStarted("metadata-cache");
        return getItem.call(this, key);
      };
      for (const [target, type] of [[window, "focus"], [document, "visibilitychange"]]) target.addEventListener(type, () => window.__performanceStats.events.push({ type, at: performance.now() }));
      let hidden = false;
      Object.defineProperty(document, "hidden", { configurable: true, get: () => hidden });
      window.__performanceHidden = value => { hidden = value; document.dispatchEvent(new Event("visibilitychange")); };
      const originalTimeout = window.setTimeout;
      window.setTimeout = (callback, delay, ...args) => originalTimeout(() => {
        if (hidden) window.__performanceStats.hiddenTimers++;
        callback(...args);
      }, delay);
      // Emulate the minimum CEP browser's missing Array.at without changing array contents.
      if (!baseline) delete Array.prototype.at;
      const AudioContext = window.AudioContext;
      window.AudioContext = class extends AudioContext {
        constructor(...args) { super(...args); window.__performanceStats.contexts++; }
        async decodeAudioData(...args) {
          const start = performance.now();
          const decoded = await super.decodeAudioData(...args);
          window.__performanceStats.decodes.push({ ms: Math.round(performance.now() - start), duration: decoded.duration, sampleRate: decoded.sampleRate, channels: decoded.numberOfChannels, pcmBytes: decoded.length * decoded.numberOfChannels * 4 });
          return decoded;
        }
        close() { window.__performanceStats.closes++; return super.close(); }
      };
      const OfflineAudioContext = window.OfflineAudioContext;
      window.OfflineAudioContext = class extends OfflineAudioContext {
        constructor(...args) { super(...args); window.__performanceStats.offlineContexts++; }
        async decodeAudioData(...args) {
          const start = performance.now();
          try {
            const decoded = await super.decodeAudioData(...args);
            window.__performanceStats.decodes.push({ ms: Math.round(performance.now() - start), duration: decoded.duration, sampleRate: decoded.sampleRate, channels: decoded.numberOfChannels, pcmBytes: decoded.length * decoded.numberOfChannels * 4 });
            return decoded;
          } finally { window.__performanceStats.offlineCompleted++; }
        }
      };
      const seconds = largeWaveform ? 144.1 : longMusic ? 180 : 1;
      const sampleRate = largeWaveform ? 48000 : 8000;
      const channels = analysisContinuity || largeWaveform || cachedWaveformCheck ? 2 : 1;
      const sampleBytes = largeWaveform ? 3 : 2;
      const blockAlign = channels * sampleBytes;
      let wav = new Uint8Array(44 + Math.round(sampleRate * seconds) * blockAlign);
      const view = new DataView(wav.buffer);
      for (const [offset, text] of [[0, "RIFF"], [8, "WAVE"], [12, "fmt "], [36, "data"]]) {
        for (let i = 0; i < text.length; i++) view.setUint8(offset + i, text.charCodeAt(i));
      }
      view.setUint32(4, wav.length - 8, true); view.setUint32(16, 16, true); view.setUint16(20, 1, true);
      view.setUint16(22, channels, true); view.setUint32(24, sampleRate, true); view.setUint32(28, sampleRate * blockAlign, true);
      view.setUint16(32, blockAlign, true); view.setUint16(34, sampleBytes * 8, true); view.setUint32(40, wav.length - 44, true);
      for (let frame = 0; frame < (wav.length - 44) / blockAlign; frame++) {
        const sample = Math.round(Math.sin(frame * 440 * Math.PI * 2 / sampleRate) * (sampleBytes === 3 ? 4000000 : 16000));
        for (let channel = 0; channel < channels; channel++) {
          const offset = 44 + frame * blockAlign + channel * sampleBytes;
          if (sampleBytes === 2) view.setInt16(offset, sample, true);
          else { view.setUint8(offset, sample & 255); view.setUint8(offset + 1, (sample >> 8) & 255); view.setUint8(offset + 2, (sample >> 16) & 255); }
        }
      }
      if (fixtureAudio) wav = Uint8Array.from(atob(fixtureAudio), character => character.charCodeAt(0));
      if (latencyCheck) window.__latencyBytes = Array.from(wav);
      for (const sound of sounds) sound.size = wav.length;
      if (cachedWaveformCheck) {
        for (const index of [0, 2, 3]) {
          const sound = sounds[index];
          const key = sound.path.toLowerCase();
          metadata.sounds[`file:${key}`] = { ...metadata.sounds[`file:${key}`],
            waveformFingerprint: `${key}:${sound.size}:${index === 2 ? 0 : sound.modifiedAt}`,
            waveform: Array.from({ length: 96 }, (_, bar) => index === 3 ? 0 : 0.2 + (bar % 12) / 20),
          };
        }
        sounds[1].waveform = Array(96).fill(0.7); // Legacy placeholder must not pass as a real cache.
        sounds[4].waveformReal = true; // Empty data must still wait for analysis.
      }
      if (playbackCheck) {
        const url = URL.createObjectURL(new Blob([wav], { type: fixtureAudio ? "audio/ogg" : "audio/wav" }));
        const NativeAudio = window.Audio;
        window.Audio = class extends NativeAudio {
          constructor(source) {
            super(source?.startsWith("file:") || source?.startsWith("sounddesigner:") ? window.__latencyHeldUrl || url : source);
            window.__performanceStats.audioSources++;
            window.__performanceAudio = this;
            this.addEventListener("playing", () => {
              if (window.__latencySample?.audio === this) window.__latencySample.playingMs = performance.now() - window.__latencySample.at;
            });
          }
          play() {
            if (window.__latencySample) {
              window.__latencySample.audio = this;
              window.__latencySample.requestMs = performance.now() - window.__latencySample.at;
            }
            return super.play();
          }
        };
      }
      const startupReady = slowStartup ? new Promise(resolve => { window.__performanceFinishStartup = resolve; }) : Promise.resolve();
      const storage = {
        getInfo: async () => { backgroundStarted("storage"); return ok({ root: "C:/SoundDesigner", manifestPath: "C:/Data/sounddesigner.json", audioStorageMode: mode === "adobe" ? "project" : "central" }); },
        getPreferences: async () => { await startupReady; if (window.__performanceRejectPreferences) { window.__performanceRejectPreferences = false; throw new Error("Fixture settings temporarily unavailable"); } return ok({ ...preferences, ...(slowStartup ? { normalizationTargetDb: -6 } : {}) }); }, savePreferences: async value => { window.__performanceStats.preferencesWrites++; window.__performanceStats.savedPreferences = structuredClone(value); return ok({ saved: true }); },
        getLibraryMetadata: async () => { await startupReady; return ok(structuredClone(metadata)); },
        saveLibraryMetadata: async value => { window.__performanceStats.metadataWrites++; Object.assign(metadata, structuredClone(value)); return ok({ saved: true }); },
        getFreesoundApiKey: async () => ok(""), saveFreesoundApiKey: async () => ok({ saved: true }),
      };
      let holdReads = cachedWaveformCheck || analysisContinuity;
      const heldReads = [];
      window.__performanceHoldReads = () => { holdReads = true; };
      window.__performanceReleaseReads = () => { holdReads = false; for (const release of heldReads.splice(0)) release(); };
      const audio = { readFile: async filePath => {
        if (window.__latencySample && window.__latencySample.playingMs === undefined) window.__latencySample.readBeforePlaying = true;
        window.__performanceStats.reads.push(filePath);
        if (holdReads) await new Promise(resolve => heldReads.push(resolve));
        return ok(wav.slice());
      }, onDragError: noEvents };
      const originalFetch = window.fetch;
      window.fetch = async (input, init) => {
        const url = typeof input === "string" ? input : input.url;
        if (mode === "resolve" && url.startsWith("sounddesigner://media/")) {
          const encoded = new URL(url).pathname.slice(1).replace(/-/g, "+").replace(/_/g, "/");
          const filePath = new TextDecoder().decode(Uint8Array.from(atob(encoded), character => character.charCodeAt(0)));
          const result = await audio.readFile(filePath);
          return new Response(result.data, { headers: { "content-length": String(result.data.length) } });
        }
        return originalFetch(input, init);
      };
      const library = { getSnapshot: async () => {
        window.__performanceStats.snapshots++;
        backgroundStarted("snapshot");
        if (window.__performanceRejectSnapshot) { window.__performanceRejectSnapshot = false; throw new Error("Fixture disk temporarily unavailable"); }
        await startupReady;
        return ok(structuredClone(snapshot));
      }, setSoundLabel: async () => ok(snapshot), onScanProgress: noEvents };
      const runtime = { setAlwaysOnTop: async value => ok({ alwaysOnTop: value }), getLatestRelease: async () => ok({ notModified: false, release: { tag_name: "v1.0.4", html_url: "https://github.com/iboyshanto/SoundDesigner/releases/tag/v1.0.4", assets: [] } }), registerKeyEventsInterest: () => {} };
      runtime.revealFile = async filePath => {
        window.__performanceStats.revealedPath = filePath;
        return window.__performanceRejectReveal ? { ok: false, error: { code: "SOURCE_UNAVAILABLE", message: "Fixture source drive is disconnected" } } : ok({ revealed: true });
      };
      window.soundDesigner = { storage, library, audio, runtime, resolve: { getContext: async () => ({ ok: false, error: { code: "NO_PROJECT", message: "No project in browser fixture" } }) }, cloud: { onDownloadProgress: noEvents } };
      window.__performancePlatform = {
        mode: "adobe", host: "aftereffects", initialize: () => {}, storage, library, audio, runtime,
        capabilities: { nativeStorage: true, nativeLibrary: true, nativeAudioPreparation: true, nativeUpdates: true, nativeProjectHandoff: true },
        project: { getContext: async () => ({ ok: false, host: "aftereffects", message: "No project in browser fixture" }) },
        updates: { getLatestRelease: runtime.getLatestRelease },
        cloud: { onDownloadProgress: noEvents },
      };
    }, { mode, baseline, soundCount, compactIndex, playbackCheck, longMusic, largeWaveform, savedFavoriteCheck, fixtureAudio, cachedWaveformCheck, slowStartup, analysisContinuity, revealCheck, macReveal, latencyCheck });
    await page.goto(mode === "adobe" ? "http://127.0.0.1:3000/main/" : process.env.PERFORMANCE_RESOLVE_URL || "http://127.0.0.1:3002/");
    if (revealCheck) {
      await page.locator(".sound-row").first().waitFor();
      const search = page.getByRole("textbox", { name: "Sound search", exact: true });
      await search.fill(String(soundCount - 5).padStart(5, "0"));
      await page.getByRole("group", { name: "Sound filters", exact: true }).getByRole("button", { name: /Favorites/ }).click();
      await page.getByRole("button", { name: "Browse options", exact: true }).click();
      await page.getByRole("button", { name: /^Filter by color label:/ }).click();
      await page.getByRole("button", { name: "Set Purple label", exact: true }).click();
      await page.keyboard.press("Escape");
      await page.getByRole("textbox", { name: "Search library folders", exact: true }).fill("hidden-folder-filter");
      const target = page.locator(`[data-sound-id="file-${soundCount - 5}"]`);
      await target.click({ button: "right" });
      const menu = page.getByRole("menu");
      await menu.getByRole("menuitem", { name: "Reveal in library", exact: true }).waitFor();
      assert.equal(await menu.getByRole("menuitem", { name: "Reveal in the source folder", exact: true }).isEnabled(), true);
      if (process.env.PERFORMANCE_SCREENSHOT) await menu.screenshot({ path: process.env.PERFORMANCE_SCREENSHOT });
      await menu.getByRole("menuitem", { name: "Reveal in library", exact: true }).click();
      assert.equal(await search.inputValue(), "");
      assert.equal(await page.getByRole("textbox", { name: "Search library folders", exact: true }).inputValue(), "");
      assert.equal(await page.getByRole("group", { name: "Sound filters", exact: true }).getByRole("button", { name: "All", exact: true }).getAttribute("aria-pressed"), "true");
      await target.waitFor();
      assert.ok((await page.locator(".app-shell").getAttribute("class")).includes("sidebar-open"));
      assert.equal(await page.locator(".library-tree-row.is-selected").count(), 1);
      if (macReveal) assert.ok((await page.locator(".library-tree-row.is-selected").getAttribute("data-library-node")).includes("mac-leaf"), `${mode}: reveal expands and selects the nested Mac folder`);
      assert.ok((await target.getAttribute("class")).includes("is-selected"));
      assert.equal(await target.evaluate(element => document.activeElement === element), true, `${mode}: the revealed sound is scrolled into view and focused after virtualizing a large library`);
      assert.ok(await page.locator(".sound-row").count() < 100);
      await target.click({ button: "right" });
      await menu.getByRole("menuitem", { name: "Reveal in the source folder", exact: true }).click();
      assert.equal(await page.evaluate(() => window.__performanceStats.revealedPath), macReveal ? "/Volumes/Original SFX/Cafe\u0301/音 Hit\\Reverse.wav" : "C:/Original Library/source ' & (mix).wav", `${mode}: reveal uses the exact original file path instead of its prepared copy`);
      await page.evaluate(() => { window.__performanceRejectReveal = true; });
      await target.click({ button: "right" });
      await menu.getByRole("menuitem", { name: "Reveal in the source folder", exact: true }).click();
      await page.locator(".toast", { hasText: "Fixture source drive is disconnected" }).waitFor();
      await page.setViewportSize({ width: 400, height: 360 });
      await search.fill(String(soundCount - 5).padStart(5, "0"));
      await target.click({ button: "right" });
      const bounds = await menu.boundingBox();
      assert.ok(bounds && bounds.x >= 0 && bounds.y >= 0 && bounds.x + bounds.width <= 400 && bounds.y + bounds.height <= 360, `${mode}: the taller context menu stays inside compact panels`);
      assert.deepEqual(errors, []);
      results.push({ mode, sounds: soundCount, macPaths: macReveal, revealInLibrary: true, originalSourcePath: true, disconnectedDriveError: true });
      await page.close();
      continue;
    }
    if (slowStartup) {
      const search = page.getByRole("textbox", { name: "Sound search", exact: true });
      await search.fill("Group7");
      await page.getByRole("button", { name: "Open panel settings", exact: true }).click();
      const loop = page.locator(".switch-row", { hasText: "Loop previews" });
      await loop.click();
      assert.equal(await loop.locator("input").isChecked(), false);
      await page.getByRole("button", { name: "Save changes", exact: true }).click();
      assert.equal(await page.locator(".sound-row").count(), 0, `${mode}: the library remains pending while the shell is usable`);
      await page.getByText("Loading your sound library…", { exact: true }).waitFor();
      if (process.env.PERFORMANCE_SCREENSHOT) await page.screenshot({ path: process.env.PERFORMANCE_SCREENSHOT });
      await page.evaluate(() => window.__performanceFinishStartup());
    }
    await page.locator(".sound-row").first().waitFor({ timeout: 30000 }).catch(async error => { throw new Error(`${mode}: ${error.message}; page errors: ${errors.join("; ")}; body: ${(await page.locator("body").innerText()).slice(0, 1800)}`); });
    const startupMs = await page.evaluate(() => performance.now() - window.__performanceStats.startedAt);
    const maxRows = await page.locator(".sound-row").count();
    assert.ok(maxRows < 80, `${mode}: 10,000 results must stay virtualized`);
    if (latencyCheck) {
      await page.evaluate(() => window.__performanceHidden(true));
      const samples = [];
      for (const index of [0, 1, 2, 0]) {
        await page.evaluate(index => {
          window.__latencySample = { at: performance.now() };
          document.querySelectorAll(".sound-row")[index].querySelector(".row-play").click();
        }, index);
        await page.waitForFunction(() => window.__latencySample.playingMs !== undefined);
        samples.push(await page.evaluate(() => {
          const { at, audio, ...sample } = window.__latencySample;
          window.__latencySample = null;
          return sample;
        }));
      }
      console.log(JSON.stringify({ mode, latency: samples }));
      assert.ok(samples.every(sample => !sample.readBeforePlaying), `${mode}: waveform reads must wait until playback is actually running`);
      assert.ok(samples.every(sample => sample.requestMs < 100), `${mode}: Play is requested promptly even with ${soundCount} sounds`);
      const heldUrl = new URL("/__latency-held.wav", page.url()).href;
      const bytes = Buffer.from(await page.evaluate(() => window.__latencyBytes));
      let releaseMedia;
      const mediaReady = new Promise(resolve => { releaseMedia = resolve; });
      let markRequested;
      const requested = new Promise(resolve => { markRequested = resolve; });
      await page.route(heldUrl, async route => {
        markRequested();
        await mediaReady;
        await route.fulfill({ contentType: "audio/wav", body: bytes }).catch(() => {});
      });
      const reads = await page.evaluate(heldUrl => {
        window.__latencyHeldUrl = heldUrl;
        document.querySelectorAll(".sound-row")[3].querySelector(".row-play").click();
        return window.__performanceStats.reads.length;
      }, heldUrl);
      await requested;
      await page.waitForTimeout(200);
      assert.equal(await page.evaluate(() => window.__performanceStats.reads.length), reads, `${mode}: slow media must not compete with waveform reads while buffering`);
      await page.getByRole("button", { name: "Stop and return to start", exact: true }).click();
      releaseMedia();
      await page.waitForTimeout(200);
      assert.equal(await page.evaluate(() => window.__performanceAudio.paused), true, `${mode}: cancelling a buffered play must not resume when data arrives`);
      assert.equal(await page.locator(".toast--error").count(), 0, `${mode}: an intentionally cancelled play is not an error`);
      await page.evaluate(() => { window.__latencyHeldUrl = null; document.querySelectorAll(".sound-row")[4].querySelector(".row-play").click(); });
      await page.waitForFunction(() => window.__performanceAudio.currentTime > 0);
      await page.evaluate(() => {
        document.querySelectorAll(".sound-row")[5].querySelector(".row-play").click();
        document.querySelectorAll(".sound-row")[6].querySelector(".row-play").click();
      });
      await page.waitForFunction(() => document.querySelector(".sound-row.is-selected")?.dataset.soundId === "file-6" && window.__performanceAudio.currentTime > 0);
      assert.equal(await page.locator(".toast--error").count(), 0, `${mode}: rapid selection must not report retired play failures`);
      assert.deepEqual(errors, []);
      results.push({ mode, sounds: soundCount, latency: samples, bufferingCancellation: true, rapidSwitch: true });
      await page.close();
      continue;
    }
    if (analysisContinuity) {
      await page.evaluate(() => window.__performanceHidden(true));
      await page.locator(".sound-row").first().locator(".row-play").click();
      const preview = page.locator(".channel-waveform.has-mode-controls");
      await page.getByRole("button", { name: "Pause preview", exact: true }).waitFor();
      await preview.locator(".channel-analysis").waitFor();
      await page.waitForFunction(() => window.__performanceStats.reads.length > 0);
      await page.evaluate(() => {
        window.__performanceAudio.currentTime = 30;
        window.__continuitySamples = [];
        window.__continuityWatch = true;
        const sample = () => {
          if (!window.__continuityWatch) return;
          const preview = document.querySelector(".channel-waveform.has-mode-controls");
          window.__continuitySamples.push({ time: window.__performanceAudio.currentTime, lanes: preview?.querySelectorAll(".channel-lane").length, busy: preview?.getAttribute("aria-busy") });
          requestAnimationFrame(sample);
        };
        requestAnimationFrame(sample);
      });
      await page.waitForTimeout(300);
      if (process.env.PERFORMANCE_ANALYSIS_PAUSED === "1") await page.getByRole("button", { name: "Pause preview", exact: true }).click();
      const before = await page.evaluate(() => ({ time: window.__performanceAudio.currentTime, sources: window.__performanceStats.audioSources, metadataWrites: window.__performanceStats.metadataWrites }));
      await page.evaluate(() => window.__performanceReleaseReads());
      await page.waitForFunction(() => document.querySelector(".channel-waveform.has-mode-controls")?.getAttribute("aria-busy") === "false");
      await page.evaluate(() => { window.__performanceHidden(false); window.dispatchEvent(new Event("focus")); });
      await page.waitForTimeout(1000);
      const after = await page.evaluate(() => { window.__continuityWatch = false; return { time: window.__performanceAudio.currentTime, paused: window.__performanceAudio.paused, sources: window.__performanceStats.audioSources, metadataWrites: window.__performanceStats.metadataWrites, samples: window.__continuitySamples }; });
      assert.ok(after.samples.every((sample, index) => sample.time >= 29.9 && (!index || sample.time >= after.samples[index - 1].time - 0.05)), `${mode}: channel analysis must never rewind playback: ${JSON.stringify({ before, after })}`);
      assert.equal(after.sources, before.sources, `${mode}: analysis cannot replace the audio element`);
      if (process.env.PERFORMANCE_ANALYSIS_PAUSED !== "1") assert.equal(after.metadataWrites, before.metadataWrites, `${mode}: waveform completion cannot write metadata while playing`);
      assert.equal(after.paused, process.env.PERFORMANCE_ANALYSIS_PAUSED === "1", `${mode}: analysis preserves whether the user paused playback`);
      await page.evaluate(() => window.dispatchEvent(new Event("blur")));
      assert.ok(await page.evaluate(() => window.__performanceAudio.paused && window.__performanceAudio.currentTime >= 29.9), `${mode}: handing focus to the host pauses without rewinding`);
      await page.getByRole("button", { name: "Play preview", exact: true }).click();
      await page.getByRole("button", { name: "Pause preview", exact: true }).waitFor();
      assert.ok(await page.evaluate(() => window.__performanceAudio.currentTime >= 29.9), `${mode}: resuming after analysis keeps the playback position`);
      const readyIndex = after.samples.findIndex(sample => sample.lanes === 2 && sample.busy === "false");
      assert.ok(readyIndex >= 0, `${mode}: actual stereo waveform completes`);
      assert.ok(after.samples.slice(readyIndex).every(sample => sample.lanes === 2 && sample.busy === "false"), `${mode}: completed stereo cannot flash back to a pending/mono view`);
      assert.equal(await page.locator(".preview-pane .time-ruler i").last().textContent(), "3:00.0", `${mode}: refreshing the index must preserve the discovered preview duration`);
      await page.getByRole("button", { name: "Stop and return to start", exact: true }).click();
      assert.equal(await page.evaluate(() => window.__performanceAudio.currentTime), 0, `${mode}: the explicit Stop button still rewinds`);
      await page.evaluate(() => window.__performanceHidden(true));
      await page.waitForFunction(() => window.__performanceStats.contexts === window.__performanceStats.closes && window.__performanceStats.offlineContexts === window.__performanceStats.offlineCompleted);
      assert.deepEqual(errors, []);
      results.push({ mode, analysisContinuity: true, before, after });
      await page.close();
      continue;
    }
    if (process.env.PERFORMANCE_PREFERENCES_FAILURE === "1") {
      await page.waitForTimeout(1000);
      await page.evaluate(() => { window.__performanceRejectPreferences = true; window.dispatchEvent(new Event("focus")); });
      await page.locator(".toast", { hasText: "Fixture settings temporarily unavailable" }).waitFor();
      await page.getByRole("button", { name: "Open panel settings", exact: true }).click();
      await page.locator(".switch-row", { hasText: "Loop previews" }).click();
      await page.getByRole("button", { name: "Save changes", exact: true }).click();
      await page.waitForFunction(() => window.__performanceStats.savedPreferences?.loop === false, null, { timeout: 5000 });
      assert.deepEqual(errors, []);
      results.push({ mode, preferencesRecoveredAfterRejectedRefresh: true });
      await page.close();
      continue;
    }
    if (process.env.PERFORMANCE_STARTUP_ONLY === "1") {
      await page.getByRole("button", { name: "Expand Favorites collections" }).click();
      const collection = page.locator(".favorite-library-row", { hasText: "Collection 99" });
      await collection.waitFor();
      assert.equal(await collection.locator("small").textContent(), String(Math.max(0, Math.ceil((soundCount - 495) / 500))));
      const readyMs = await page.evaluate(() => performance.now() - window.__performanceStats.startedAt);
      await page.getByRole("textbox", { name: "Sound search", exact: true }).fill("Group7");
      await page.locator(".sound-row").first().waitFor();
      assert.ok((await page.locator(".sound-row strong").allTextContents()).every(name => name.includes("Group7")));
      const metrics = (await cdp.send("Performance.getMetrics")).metrics;
      const heapBeforeGc = metrics.find(metric => metric.name === "JSHeapUsedSize").value;
      await page.evaluate(() => window.__performanceHidden(true));
      await page.waitForFunction(() => window.__performanceStats.contexts === window.__performanceStats.closes && window.__performanceStats.offlineContexts === window.__performanceStats.offlineCompleted);
      await cdp.send("HeapProfiler.collectGarbage");
      const heapBytes = (await cdp.send("Performance.getMetrics")).metrics.find(metric => metric.name === "JSHeapUsedSize").value;
      let stats = await page.evaluate(() => window.__performanceStats);
      assert.deepEqual(errors, []);
      if (slowStartup) {
        await page.waitForFunction(() => window.__performanceStats.savedPreferences?.loop === false);
        await page.getByRole("button", { name: "Open panel settings", exact: true }).click();
        assert.equal(await page.locator(".switch-row", { hasText: "Loop previews" }).locator("input").isChecked(), false, `${mode}: late preferences cannot overwrite an early user edit`);
        await page.getByRole("button", { name: "Cancel", exact: true }).click();
        assert.equal(await page.getByRole("textbox", { name: "Sound search", exact: true }).inputValue(), "Group7");
        stats = await page.evaluate(() => window.__performanceStats);
        assert.equal(stats.savedPreferences.normalizationTargetDb, -6, `${mode}: untouched preferences still load from storage when another setting was edited early`);
      } else assert.equal(stats.preferencesWrites, 0, `${mode}: startup must not rewrite preferences`);
      const background = stats.events.filter(event => ["metadata-cache", "storage", "snapshot"].includes(event.type));
      const firstPaintMs = await page.evaluate(() => performance.getEntriesByName("first-contentful-paint")[0]?.startTime);
      if (process.env.PERFORMANCE_PAINT_FIRST === "1") assert.ok(background.length >= 3 && background.every(event => event.at >= firstPaintMs), `${mode}: metadata/storage/library work must wait for the shell's first paint (${firstPaintMs}): ${JSON.stringify(background)}`);
      results.push({ mode, sounds: soundCount, startupMs: Math.round(startupMs), readyMs: Math.round(readyMs), firstPaintMs, shellPaintMs: Math.round(firstPaintMs - stats.startedAt), background, mountedRows: maxRows, heapBytes, heapBeforeGc, snapshots: stats.snapshots, preferencesWrites: stats.preferencesWrites });
      await page.close();
      continue;
    }
    if (cachedWaveformCheck) {
      await page.evaluate(() => window.__performanceHidden(true));
      const preview = page.locator(".channel-waveform.has-mode-controls");
      const select = async index => {
        await page.locator(".sound-row", { has: page.locator("strong", { hasText: `Whoosh ${String(index).padStart(5, "0")} ` }) }).locator(".row-play").click();
        await page.getByRole("button", { name: "Pause preview", exact: true }).waitFor();
        await preview.locator(".channel-analysis").waitFor();
        assert.equal(await preview.getAttribute("aria-busy"), "true");
      };
      const assertPending = async index => {
        await select(index);
        assert.equal(await preview.locator(".channel-lanes--pending").count(), 1, `${mode}: ${index} must not display invalid or missing cached data`);
        assert.equal(await preview.locator(".channel-lane path").count(), 0);
      };
      await select(0);
      await preview.locator(".channel-lane path").first().waitFor({ state: "visible", timeout: 1500 });
      assert.equal(await preview.locator(".channel-lanes--pending").count(), 0, `${mode}: a validated cache is visible before decoding finishes`);
      assert.equal(await preview.getByRole("button").count(), 0, `${mode}: channel controls still wait for actual analysis`);
      assert.equal(await page.evaluate(() => window.__performanceStats.decodes.length), 0, `${mode}: cached preview needs no completed decoder`);
      if (process.env.PERFORMANCE_SCREENSHOT) await page.screenshot({ path: process.env.PERFORMANCE_SCREENSHOT });
      await assertPending(1);
      await assertPending(2);
      await select(3);
      assert.equal(await preview.locator(".channel-lanes--pending").count(), 0, `${mode}: a validated silent cache also renders immediately`);
      assert.equal(await preview.locator(".channel-lane path").count(), 1);
      assert.ok(!(await preview.locator("path").first().getAttribute("d")).includes("NaN"));
      await assertPending(4);
      await select(0);
      const cachedPath = await preview.locator(".channel-lane path").first().getAttribute("d");
      const audioSources = await page.evaluate(() => window.__performanceStats.audioSources);
      await page.evaluate(() => window.__performanceReleaseReads());
      await page.waitForFunction(() => document.querySelector(".channel-waveform.has-mode-controls")?.getAttribute("aria-busy") === "false");
      assert.equal(await preview.locator(".channel-lane path").count(), 2, `${mode}: real stereo lanes replace the cached mono envelope`);
      assert.notEqual(await preview.locator(".channel-lane path").first().getAttribute("d"), cachedPath);
      assert.equal(await preview.getByRole("button", { name: "Show stereo waveform", exact: true }).isEnabled(), true);
      assert.equal(await page.evaluate(() => window.__performanceStats.audioSources), audioSources, `${mode}: completing analysis never restarts playback`);
      await page.getByRole("button", { name: "Pause preview", exact: true }).waitFor();
      await page.evaluate(() => {
        window.__performanceHoldReads();
        window.__performanceHidden(false);
        window.__performanceReplaceSelectedFile();
      });
      await page.waitForFunction(before => window.__performanceStats.audioSources > before, audioSources);
      await preview.locator(".channel-analysis").waitFor();
      assert.equal(await preview.locator(".channel-lanes--pending").count(), 1, `${mode}: replacing the file invalidates its old cached envelope`);
      assert.equal(await preview.locator(".channel-lane path").count(), 0);
      await page.evaluate(() => window.__performanceReleaseReads());
      await page.waitForFunction(() => document.querySelector(".channel-waveform.has-mode-controls")?.getAttribute("aria-busy") === "false");
      await page.getByRole("button", { name: "Pause preview", exact: true }).waitFor();
      assert.equal(await page.locator('path[d*="NaN"]').count(), 0);
      await page.getByRole("button", { name: "Stop and return to start", exact: true }).click();
      await page.evaluate(() => window.__performanceHidden(true));
      await page.waitForFunction(() => window.__performanceStats.contexts === window.__performanceStats.closes && window.__performanceStats.offlineContexts === window.__performanceStats.offlineCompleted);
      assert.deepEqual(errors, []);
      const stats = await page.evaluate(() => window.__performanceStats);
      assert.equal(stats.contexts, 0, `${mode}: waveform analysis must not open realtime audio output`);
      results.push({ mode, cachedWaveform: true, cases: ["valid", "legacy placeholder", "stale fingerprint", "silent", "empty", "rapid selection", "stereo completion", "file replacement", "continuous playback"], contexts: stats.contexts, closes: stats.closes, offlineContexts: stats.offlineContexts, offlineCompleted: stats.offlineCompleted });
      await page.close();
      continue;
    }
    await page.getByRole("button", { name: "Expand Favorites collections" }).click();
    await page.locator(".favorite-library-row", { hasText: "Collection 99" }).waitFor();
    assert.equal(await page.locator(".favorite-library-row", { hasText: "Collection 99" }).locator("small").textContent(), String(Math.max(0, Math.ceil((soundCount - 495) / 500))));
    const searchMs = [];
    for (const query of [longMusic ? "Music" : "Whoosh", "Group7", "9999", "NoSuchSound", ""]) {
      const start = performance.now();
      await page.getByRole("textbox", { name: "Sound search", exact: true }).fill(query);
      await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
      searchMs.push(Math.round(performance.now() - start));
    }
    assert.ok(await page.locator(".sound-row").count() < 80);
    for (const offset of [20000, 80000, 240000, 460000]) {
      await page.locator(".results-list").evaluate((element, top) => element.scrollTop = top, offset);
      await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    }
    const currentPaths = await page.locator(".sound-row").evaluateAll(rows => rows.map(row => `C:/Performance/${Number(row.querySelector(".sound-title-line strong").textContent.match(/Whoosh (\d+)/)[1])}.wav`));
    const beforeIdle = await page.evaluate(() => window.__performanceStats.reads.length);
    const idleTaskStart = await taskTime();
    await page.waitForTimeout(1800);
    const idleTaskMs = Math.round(((await taskTime()) - idleTaskStart) * 1000);
    const idle = await page.evaluate(start => window.__performanceStats.reads.slice(start), beforeIdle);
    if (!baseline) assert.ok(idle.every(filePath => currentPaths.includes(filePath)), `${mode}: no stale off-screen waveform work`);
    await page.evaluate(() => window.__performanceHidden(true));
    const beforeHidden = await page.evaluate(() => ({ reads: window.__performanceStats.reads.length, timers: window.__performanceStats.hiddenTimers }));
    const hiddenTaskStart = await taskTime();
    await page.waitForTimeout(2800);
    const hiddenTaskMs = Math.round(((await taskTime()) - hiddenTaskStart) * 1000);
    const hidden = await page.evaluate(before => ({ reads: window.__performanceStats.reads.length - before.reads, timers: window.__performanceStats.hiddenTimers - before.timers }), beforeHidden);
    if (!baseline) { assert.equal(hidden.reads, 0); assert.equal(hidden.timers, 0, `${mode}: hidden panels must not poll waveform jobs`); }
    await page.evaluate(() => window.__performanceHidden(false));
    await page.waitForTimeout(400);
    let refreshSnapshots;
    if (process.env.PERFORMANCE_REFRESH === "1") {
      const beforeRefresh = await page.evaluate(() => {
        const before = window.__performanceStats.snapshots;
        window.dispatchEvent(new Event("focus"));
        document.dispatchEvent(new Event("visibilitychange"));
        window.dispatchEvent(new Event("focus"));
        return before;
      });
      await page.waitForTimeout(450);
      refreshSnapshots = await page.evaluate(before => window.__performanceStats.snapshots - before, beforeRefresh);
      assert.equal(refreshSnapshots, 1, `${mode}: a focus/visibility burst loads the library once; ${JSON.stringify(await page.evaluate(() => window.__performanceStats.events))}`);
      await page.evaluate(() => { window.__performanceRejectSnapshot = true; window.dispatchEvent(new Event("focus")); });
      await page.locator(".toast", { hasText: "Fixture disk temporarily unavailable" }).waitFor();
      const beforeRetry = await page.evaluate(() => {
        const before = window.__performanceStats.snapshots;
        window.dispatchEvent(new Event("focus"));
        return before;
      });
      await page.waitForFunction(before => window.__performanceStats.snapshots > before, beforeRetry);
      assert.ok(await page.locator(".sound-row").count() > 0, `${mode}: a rejected refresh preserves results and allows retry`);
    }
    let playbackReads;
    let waveformMs;
    if (playbackCheck) {
      const waveformStart = performance.now();
      await page.locator(".sound-row").first().locator(".row-play").click();
      await page.getByRole("button", { name: "Pause preview", exact: true }).waitFor();
      await page.waitForFunction(() => document.querySelector(".sound-row.is-selected .sound-meta span")?.textContent !== "—:—");
      await page.locator(".channel-analysis").waitFor({ state: "hidden", timeout: 15000 });
      await page.locator(".sound-row.is-selected .waveform path").first().waitFor({ state: "attached", timeout: 15000 });
      waveformMs = Math.round(performance.now() - waveformStart);
      assert.ok(await page.locator(".waveform-layer--base path").count() > 0, `${mode}: selected music has a full preview waveform during playback`);
      if (largeWaveform) assert.equal(await page.getByRole("button", { name: "Show stereo waveform", exact: true }).isEnabled(), true, `${mode}: large WAV retains both waveform channels`);
      if (process.env.PERFORMANCE_SCREENSHOT) await page.screenshot({ path: process.env.PERFORMANCE_SCREENSHOT });
      const readsBeforePlayback = await page.evaluate(() => window.__performanceStats.reads.length);
      await page.locator(".sound-row.is-selected").click({ button: "right" });
      await page.getByRole("button", { name: "Set Red label", exact: true }).click();
      await page.locator(".sound-row.is-selected.label-red").waitFor();
      await page.waitForTimeout(longMusic ? 2400 : 1200);
      playbackReads = await page.evaluate(before => window.__performanceStats.reads.length - before, readsBeforePlayback);
      if (longMusic) assert.equal(playbackReads, 0, `${mode}: music playback starts no background waveform reads`);
      assert.equal(await page.getByRole("button", { name: "Pause preview", exact: true }).count(), 1, `${mode}: duration, waveform and label updates preserve playback through the loop boundary`);
      assert.equal(await page.evaluate(() => window.__performanceStats.audioSources), 1, `${mode}: metadata updates never recreate the playing audio element`);
      if (process.env.PERFORMANCE_REPLACE === "1") {
        await page.evaluate(() => window.__performanceReplaceSelectedFile());
        await page.waitForFunction(() => window.__performanceStats.audioSources > 1, undefined, { timeout: 5000 });
        await page.getByRole("button", { name: "Pause preview", exact: true }).waitFor();
      }
      if (process.env.PERFORMANCE_EFFECTS === "1") {
        const beforeFx = await page.evaluate(() => window.__performanceStats.audioSources);
        await page.getByRole("button", { name: "Audio effects", exact: true }).click();
        await page.getByRole("slider", { name: "Gain in decibels", exact: true }).fill("3");
        await page.waitForFunction(before => window.__performanceStats.audioSources > before, beforeFx);
        await page.getByRole("button", { name: "Pause preview", exact: true }).waitFor();
        const beforeLabel = await page.evaluate(() => window.__performanceStats.audioSources);
        await page.locator(".sound-row.is-selected").click({ button: "right" });
        await page.getByRole("button", { name: "Set Blue label", exact: true }).click();
        await page.waitForTimeout(600);
        assert.equal(await page.evaluate(() => window.__performanceStats.audioSources), beforeLabel, `${mode}: labels never regenerate or replace an active FX preview`);
      }
      assert.ok(await page.locator(".sound-row.is-selected .waveform path").count() > 0);
      assert.equal(await page.locator('path[d*="NaN"]').count(), 0, `${mode}: empty/real waveform paths stay finite`);
      const beforeStop = await page.evaluate(() => window.__performanceStats.reads.length);
      await page.getByRole("button", { name: "Stop and return to start", exact: true }).click();
      if (longMusic) await page.waitForFunction(before => window.__performanceStats.reads.length > before, beforeStop);
    }
    if (process.env.PERFORMANCE_TABS === "1") {
      await page.locator('[data-library-node*="folder-perf"] .library-tree-select').click();
      await page.getByRole("textbox", { name: "Sound search", exact: true }).fill("Group7");
      await page.getByRole("group", { name: "Sound filters", exact: true }).getByRole("button", { name: /Favorites/ }).click();
      await page.getByRole("button", { name: "Open a new search tab", exact: true }).click();
      assert.equal(await page.getByRole("textbox", { name: "Sound search", exact: true }).inputValue(), "");
      assert.equal(await page.getByRole("tab", { name: "All sounds", exact: true }).getAttribute("aria-selected"), "true");
      assert.equal(await page.locator(".library-item--all.is-selected").count(), 1, `${mode}: new tabs search all folders`);
      assert.equal(await page.getByRole("group", { name: "Sound filters", exact: true }).getByRole("button", { name: "All", exact: true }).getAttribute("aria-pressed"), "true");
      assert.ok(await page.locator(".sound-row").count() > 0);
      if (playbackCheck) {
        await page.locator(".sound-row").first().locator(".row-play").click();
        await page.getByRole("button", { name: "Pause preview", exact: true }).waitFor();
        await page.getByRole("button", { name: "Open a new search tab", exact: true }).click();
        assert.equal(await page.getByRole("button", { name: "Pause preview", exact: true }).count(), 0, `${mode}: a fresh tab stops the previous preview`);
        assert.equal(await page.locator(".sound-row.is-selected").count(), 0, `${mode}: a fresh tab clears the old selection`);
      }
      await page.getByRole("tab", { name: "Group7", exact: true }).click();
      assert.equal(await page.getByRole("textbox", { name: "Sound search", exact: true }).inputValue(), "Group7");
      const filters = page.getByRole("group", { name: "Sound filters", exact: true });
      assert.equal(await filters.getByRole("button", { name: /Favorites/ }).getAttribute("aria-pressed"), "true", `${mode}: the previous tab retains its Favorites filter`);
      await filters.getByRole("button", { name: "All", exact: true }).click();
      assert.equal(await page.locator(".library-tree-row.is-selected").count(), 1, `${mode}: the previous tab retains its folder scope`);
      await filters.getByRole("button", { name: /Favorites/ }).click();
      await page.getByRole("tab", { name: "All sounds", exact: true }).first().click();
      assert.equal(await filters.getByRole("button", { name: "All", exact: true }).getAttribute("aria-pressed"), "true", `${mode}: returning to a fresh tab cannot inherit Favorites from another tab`);
      await page.getByRole("tab", { name: "Group7", exact: true }).click();
      assert.equal(await filters.getByRole("button", { name: /Favorites/ }).getAttribute("aria-pressed"), "true", `${mode}: switching back restores the original tab's Favorites filter`);
      await page.getByRole("button", { name: "Close Group7 search", exact: true }).click();
      assert.equal(await filters.getByRole("button", { name: "All", exact: true }).getAttribute("aria-pressed"), "true", `${mode}: closing the active Favorites tab restores the adjacent tab's filter`);
      await page.getByRole("button", { name: "Open a new search tab", exact: true }).click();
      await page.setViewportSize({ width: 400, height: 700 });
      const compactFilters = page.getByRole("combobox", { name: "Sound filters", exact: true });
      await compactFilters.selectOption("favorites");
      await page.getByRole("tab", { name: "All sounds", exact: true }).first().click();
      assert.equal(await compactFilters.inputValue(), "all", `${mode}: compact filters are isolated between tabs`);
      await page.getByRole("tab", { name: "All sounds", exact: true }).last().click();
      assert.equal(await compactFilters.inputValue(), "favorites", `${mode}: compact Favorites is restored only in its own tab`);
      await compactFilters.selectOption("one-shot");
      await page.getByRole("button", { name: "Open a new search tab", exact: true }).click();
      assert.equal(await compactFilters.inputValue(), "all", `${mode}: a new compact tab defaults to All instead of inheriting One shots`);
      await page.setViewportSize({ width: 1000, height: 700 });
    }
    if (savedFavoriteCheck) {
      await page.getByRole("textbox", { name: "Sound search", exact: true }).fill("");
      const cloudSource = page.locator(".library-source-row", { hasText: "Cloud SFX" });
      await cloudSource.click();
      assert.equal(await cloudSource.getByRole("checkbox").isChecked(), true);
      await page.locator(".favorite-library-row", { hasText: /^Favorites/ }).click();
      await page.locator(".results-list").evaluate(element => { element.scrollTop = element.scrollHeight; });
      const saved = page.locator(".sound-row", { hasText: "Saved Cloud Only" });
      await saved.locator(".row-play").click();
      await page.getByRole("button", { name: "Pause preview", exact: true }).waitFor();
      await page.waitForFunction(() => document.querySelector(".sound-row.is-selected .sound-meta span")?.textContent !== "—:—");
      if (!longMusic) await saved.locator(".waveform-layer--base path").waitFor({ state: "attached" });
      const beforeLabel = await page.evaluate(() => window.__performanceStats.audioSources);
      await saved.click({ button: "right" });
      await page.getByRole("button", { name: "Set Purple label", exact: true }).click();
      await page.waitForTimeout(500);
      assert.equal(await page.evaluate(() => window.__performanceStats.audioSources), beforeLabel, `${mode}: saved-only cloud favorites preserve playback during metadata updates`);
      await page.getByRole("button", { name: "Stop and return to start", exact: true }).click();
    }
    await page.evaluate(() => window.__performanceHidden(true));
    await page.waitForFunction(() => window.__performanceStats.contexts === window.__performanceStats.closes && window.__performanceStats.offlineContexts === window.__performanceStats.offlineCompleted);
    const stats = await page.evaluate(() => window.__performanceStats);
    assert.equal(stats.contexts, stats.closes, `${mode}: all waveform AudioContexts close`);
    assert.equal(stats.offlineContexts, stats.offlineCompleted, `${mode}: all offline decodes settle`);
    assert.deepEqual(errors, []);
    if (!baseline) assert.equal(stats.preferencesWrites, savedFavoriteCheck ? 1 : 0, `${mode}: only an explicit source-toggle edit may write preferences`);
    else assert.ok(stats.preferencesWrites > 0 && hidden.timers > 0, "Baseline comparison must actually load the preserved old renderer");
    results.push({ mode, sounds: soundCount, compactIndex, cpuRate: Number(process.env.PERFORMANCE_CPU_RATE || 1), fixtureAudio: process.env.PERFORMANCE_AUDIO_FILE, musicSeconds: stats.decodes[0]?.duration, waveformMs, waveformDecodes: stats.decodes, newTabDefaults: process.env.PERFORMANCE_TABS === "1", playbackReads, collections: 100, startupMs: Math.round(startupMs), mountedRows: maxRows, searchMs, idleReads: idle.length, idleTaskMs, hidden, hiddenTaskMs, contexts: stats.contexts, closedContexts: stats.closes, metadataWrites: stats.metadataWrites, preferencesWrites: stats.preferencesWrites, refreshSnapshots });
    await page.close();
  }
  if (process.env.PERFORMANCE_OUTPUT) {
    await mkdir(path.dirname(process.env.PERFORMANCE_OUTPUT), { recursive: true });
    await writeFile(process.env.PERFORMANCE_OUTPUT, JSON.stringify({ browser: browser.version(), baseline, fixture: "Mocked native I/O, real shared Svelte renderer and Resolve adapter; no native host certification", results }, null, 2));
  }
  console.log(JSON.stringify(results));
} finally { await browser.close(); }
