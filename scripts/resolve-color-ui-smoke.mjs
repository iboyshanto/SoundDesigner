import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import path from "node:path";

const { chromium } = await import(process.env.PLAYWRIGHT_MODULE || "playwright");
const browser = await chromium.launch({headless: true, ...(process.env.CHROME_PATH ? {executablePath: process.env.CHROME_PATH} : {})});
const errors = [];
const capture = async (page, name) => {
  if (!process.env.SCREENSHOT_DIR) return;
  await mkdir(process.env.SCREENSHOT_DIR, {recursive: true});
  await page.screenshot({path: path.join(process.env.SCREENSHOT_DIR, `${name}.png`)});
};
const color = (locator, property) => locator.evaluate((element, property) => getComputedStyle(element)[property], property);
const theme = (page, mode) => page.evaluate(async mode => (await import("/main/theme.ts")).applyHostTheme(mode), mode);

try {
  const page = await browser.newPage({viewport: {width: 1000, height: 700}});
  page.on("pageerror", error => errors.push(error.message));
  await page.goto("http://127.0.0.1:3000/main/?demo");
  await page.locator(".sound-row.is-selected").waitFor();
  await page.getByRole("textbox", {name: "Sound search", exact: true}).fill("Segment");
  await page.getByRole("tab", {name: "Segment", exact: true}).waitFor();

  for (const mode of ["adobe", "resolve"]) {
    await theme(page, mode);
    await page.getByRole("button", {name: "Open panel settings", exact: true}).click();
    const auto = page.getByRole("checkbox", {name: /Auto-preview selection/});
    const loop = page.getByRole("checkbox", {name: /Loop previews/});
    const original = await auto.isChecked();
    await auto.check();
    const switchColor = await color(page.locator(".switch-row").filter({has: auto}).locator(".switch"), "backgroundColor");
    assert.equal(switchColor, mode === "resolve" ? "rgb(66, 98, 77)" : "rgb(10, 111, 216)");
    await page.getByRole("radio", {name: /Manual peak target/}).check();
    await page.mouse.move(0, 0);
    const selected = page.locator('.choice-row.is-selected').filter({has: page.getByRole("radio", {name: /Manual peak target/})});
    assert.equal(await color(selected, "borderTopColor"), mode === "resolve" ? "rgba(238, 85, 72, 0.65)" : "rgb(48, 48, 48)");
    assert.equal(await color(page.locator(".normalization-target output"), "color"), mode === "resolve" ? "rgb(165, 215, 182)" : "rgb(229, 229, 229)");
    await page.getByRole("slider", {name: "Manual normalization target"}).fill("-6");
    assert.match(await selected.textContent(), /Manual peak target/);
    await page.getByRole("button", {name: "Selected clip", exact: true}).click();
    const active = page.locator(".segmented-control button.is-active");
    assert.equal(await color(active, "backgroundColor"), mode === "resolve" ? "rgba(238, 85, 72, 0.12)" : "rgba(10, 111, 216, 0.18)");
    for (const [width, height] of [[1000, 700], [620, 450]]) {
      await page.setViewportSize({width, height});
      await auto.scrollIntoViewIfNeeded();
      await page.waitForTimeout(200);
      const bounds = await page.locator('[role="dialog"]').boundingBox();
      assert.ok(bounds.x >= 0 && bounds.x + bounds.width <= width && bounds.y + bounds.height <= height + 1);
      await capture(page, `${mode}-settings-${width}`);
    }
    await page.getByRole("button", {name: "Cancel", exact: true}).click();
    await page.getByRole("button", {name: "Open panel settings", exact: true}).click();
    assert.equal(await auto.isChecked(), original, "Cancel preserves persisted preferences");
    await loop.check();
    await page.getByRole("button", {name: "Save changes", exact: true}).click();
    assert.equal(await page.getByRole("button", {name: "Loop preview", exact: true}).getAttribute("aria-pressed"), "true");
    assert.equal(await color(page.getByRole("button", {name: "Loop preview", exact: true}), "color"), mode === "resolve" ? "rgb(165, 215, 182)" : "rgb(229, 229, 229)");
    await page.getByRole("button", {name: /^Audio effects/}).click();
    const gain = page.getByRole("slider", {name: "Gain in decibels", exact: true});
    await gain.fill("-3");
    assert.equal(await color(page.locator(".effect-control.is-modified").filter({has: gain}).locator("output"), "color"), mode === "resolve" ? "rgb(233, 189, 101)" : "rgb(229, 229, 229)");
    await page.getByRole("button", {name: "Normalize −1 dB", exact: true}).click();
    assert.equal(await page.getByRole("button", {name: "Normalize −1 dB", exact: true}).getAttribute("aria-pressed"), "true");
    for (const [width, height] of [[1000, 700], [620, 450]]) {
      await page.setViewportSize({width, height});
      await page.waitForTimeout(200);
      await capture(page, `${mode}-player-fx-${width}`);
    }
    await page.getByRole("button", {name: "Bypass", exact: true}).click();
    assert.equal(await page.locator(".effects-rack").getAttribute("class").then(value => value.includes("is-bypassed")), true);
    if (mode === "resolve") assert.equal(await color(page.locator(".effect-control.is-modified").filter({has: gain}).locator("output"), "color"), "rgb(168, 168, 168)");
    await page.getByRole("button", {name: "Enable FX", exact: true}).click();
    await page.getByRole("button", {name: "Reset", exact: true}).click();
    assert.equal(await page.locator(".effect-control.is-modified").count(), 0);
    await page.keyboard.press("Escape");
    assert.equal(await page.getByRole("textbox", {name: "Sound search", exact: true}).inputValue(), "Segment");
  }

  // Browser-only fixtures exercise the shipped Assistant component, not native APIs.
  const assistant = await browser.newPage({viewport: {width: 1000, height: 700}});
  assistant.setDefaultTimeout(8000);
  assistant.on("pageerror", error => errors.push(error.message));
  await assistant.route("**/main/App.svelte*", async route => {
    const response = await route.fetch();
    let code = await response.text();
    assert.ok(code.includes("platform().capabilities.nativeSfxAssistant"));
    code = code.replaceAll("platform().capabilities.nativeSfxAssistant", "true")
      .replace('name: "Segment Selection Demo"', 'name: "Soft Whoosh Demo"')
      .replace('path: "",\n\t\t\textension: "wav"', 'path: "/fixture/whoosh.wav",\n\t\t\textension: "wav"');
    assert.ok(code.includes('path: "/fixture/whoosh.wav"'));
    await route.fulfill({response, body: code});
  });
  await assistant.route("**/main/components/SfxAssistantSheet.svelte*", async route => {
    const response = await route.fetch();
    let code = await response.text();
    const call = /const result = .*analyzeAfterEffectsSfx.*;/;
    assert.ok(call.test(code));
    const analysis = {ok: true, message: "Browser fixture", compositionId: 1, compositionName: "Fixture", frameDuration: 1 / 24, analyzedLayers: 2,
      moments: [1, 2].map(time => ({time, duration: 0.6, intensity: 2, type: "whoosh", layer: `Edit ${time}`, reason: "Fixture edit boundary"}))};
    code = code.replace(call, `const result = $.get(scope) === "comp" ? {ok: false, message: "Fixture: no active timeline. Open a timeline and try again."} : window.fixtureAnalysis || ${JSON.stringify(analysis)};`)
      .replace('const isResolve = $.strict_equals(detectHost(), "resolve");', "const isResolve = true;")
      // Decoding needs a real file; the chat section sets this to a stand-in.
      .replace("const prepare = async (", "const prepare = (...values) => window.fixturePrepare ? window.fixturePrepare(...values) : prepareSource(...values);\n\tconst prepareSource = async (")
      .replaceAll("if ($$props.cloudEnabled &&", () => "if (false &&");
    await route.fulfill({response, body: code});
  });
  await assistant.goto("http://127.0.0.1:3000/main/?demo");
  await assistant.locator(".sound-row.is-selected").waitFor();
  for (const mode of ["adobe", "resolve"]) {
    await theme(assistant, mode);
    await assistant.getByRole("button", {name: "Open SFX Assistant", exact: true}).click();
    await assistant.getByRole("button", {name: "Analyze", exact: true}).click();
    await assistant.locator(".sfx-moment.is-approved").first().waitFor();
    assert.equal(await assistant.locator(".sfx-moment.is-approved").count(), 2);
    const chip = assistant.getByRole("button", {name: "whoosh", exact: true});
    assert.equal(await color(chip, "borderTopColor"), mode === "resolve" ? "rgba(238, 85, 72, 0.65)" : "rgb(10, 111, 216)");
    await assistant.waitForTimeout(250); // The row fades to its approved color.
    if (mode === "resolve") assert.equal(await color(assistant.locator(".sfx-moment").first(), "backgroundColor"), "rgba(128, 180, 144, 0.14)");
    for (const [width, height] of [[1000, 700], [620, 450]]) {
      await assistant.setViewportSize({width, height});
      await assistant.locator(".sfx-moment").first().scrollIntoViewIfNeeded();
      await assistant.waitForTimeout(200);
      await capture(assistant, `${mode}-assistant-${width}`);
    }
    const include = assistant.getByRole("checkbox", {name: "Include suggestion at 1.00 seconds"});
    await include.uncheck();
    assert.equal(await assistant.locator(".sfx-moment.is-approved").count(), 1);
    assert.equal(await assistant.getByRole("button", {name: "Add 1 SFX", exact: true}).isEnabled(), true);
    await assistant.getByRole("combobox", {name: "Sound for whoosh at 2.00 seconds"}).selectOption("");
    assert.equal(await assistant.locator(".sfx-moment.is-approved").count(), 0, "Skip sound must not look approved");
    assert.equal(await assistant.getByRole("button", {name: "Add 0 SFX", exact: true}).isDisabled(), true);
    await assistant.locator('.sfx-options select').first().selectOption("comp");
    await assistant.getByRole("button", {name: "Analyze", exact: true}).click();
    await assistant.getByRole("alert").waitFor();
    if (mode === "resolve") assert.equal(await color(assistant.getByRole("alert"), "borderTopColor"), "rgba(239, 142, 134, 0.65)");
    await capture(assistant, `${mode}-assistant-error`);
    await assistant.locator('.sfx-options select').first().selectOption("selected");
    await assistant.keyboard.press("Escape");
  }

  // Without an AI the chat says how to connect one.
  await assistant.locator(".topbar").getByRole("button", {name: "AI Chat", exact: true}).click();
  await assistant.getByRole("button", {name: "Connect an AI", exact: true}).waitFor();
  await capture(assistant, "chat-connect");
  await assistant.getByRole("button", {name: "Close AI Chat", exact: true}).click();

  // AI planning with a stand-in service: settings, brief, applied answer, cancel and fallback.
  await theme(assistant, "adobe");
  await assistant.evaluate(async () => {
    const {platform} = await import("/platform/client.ts");
    window.aiCalls = [];
    window.aiPlan = async request => {
      if (!request.prompt.includes("Data:")) return {ok: true, data: {placements: []}};
      const data = JSON.parse(request.prompt.slice(request.prompt.indexOf("Data:\n") + 6));
      return {ok: true, data: {
        placements: [{moment: "m1", sound: data.moments[0].candidates[0], gainDb: -3, nudgeFrames: 1, why: "Soft lead-in."}],
        skipped: [{moment: "m2", why: "Too close to the first."}], searches: [],
      }};
    };
    let cancel;
    platform().ai = {
      status: async (custom = {}) => {
        const found = window.foundApps || [{id: "claude", path: "C:/bin/claude.exe", version: "2.1.358"}];
        return {ok: true, data: {apps: found.flatMap(app => !custom[app.id] ? [app] : custom[app.id].endsWith("claude.exe") ? [{...app, path: custom[app.id]}] : []), keys: {anthropic: "…a91f"}}};
      },
      saveKey: async (...call) => { window.aiCalls.push(["saveKey", ...call]); return {ok: true, data: {saved: true}}; },
      plan: request => { window.aiCalls.push(["plan", request]); return request.prompt.includes("WAIT") ? new Promise(done => cancel = done) : window.aiPlan(request); },
      cancel: async () => { cancel({ok: false, error: {code: "AI_CANCELLED", message: "The AI request was cancelled."}}); return {ok: true, data: {cancelled: true}}; },
    };
  });
  assert.equal(await assistant.evaluate(() => window.aiCalls.length), 0);
  await assistant.getByRole("button", {name: "Open panel settings", exact: true}).click();
  await assistant.getByRole("radio", {name: /API key/}).check();
  await assistant.getByText("Key saved: …a91f").waitFor();
  await assistant.locator('input[name="ai-api-key"]').fill("sk-new-key-0001");
  await assistant.getByRole("button", {name: "Save key", exact: true}).click();
  await assistant.getByText("Anthropic key saved.").waitFor();
  assert.equal(await assistant.locator('input[name="ai-api-key"]').inputValue(), "", "A saved key leaves the page");
  await capture(assistant, "ai-settings-api");
  await assistant.getByRole("radio", {name: /AI app on this computer/}).check();
  await assistant.getByText("Found version 2.1.358").waitFor();
  // The found location is filled in, can be edited, and a new scan brings it back.
  const appPath = assistant.locator('input[name="ai-app-path"]');
  const shows = async (input, text) => { const box = await input.elementHandle(); await assistant.waitForFunction(([node, wanted]) => node.value === wanted, [box, text]); };
  await shows(appPath, "C:/bin/claude.exe");
  await appPath.fill("D:/wrong/tool.exe");
  await appPath.press("Tab");
  await assistant.getByText("Not found at this location").waitFor();
  await appPath.fill("D:/tools/claude.exe");
  await appPath.press("Tab");
  await assistant.getByText("Entered by you.").waitFor();
  await assistant.getByText("Found version 2.1.358").waitFor();
  await shows(appPath, "D:/tools/claude.exe");
  await assistant.getByRole("button", {name: "Scan for AI apps", exact: true}).click();
  await shows(appPath, "C:/bin/claude.exe");
  await appPath.fill("");
  await appPath.press("Tab");
  await shows(appPath, "C:/bin/claude.exe");
  // Turning it on chooses an app that is installed.
  await assistant.evaluate(() => { window.foundApps = [{id: "codex", path: "C:/bin/codex.exe", version: "0.180.0"}]; });
  await assistant.getByRole("button", {name: "Scan for AI apps", exact: true}).click();
  await assistant.getByText("Not found on this computer").waitFor();
  await assistant.getByRole("radio", {name: /API key/}).check();
  await assistant.getByRole("radio", {name: /AI app on this computer/}).check();
  await shows(appPath, "C:/bin/codex.exe");
  await assistant.evaluate(() => { window.foundApps = null; });
  await assistant.locator(".settings-dependent-fields select").filter({hasText: "Claude Code"}).selectOption("claude");
  await assistant.getByRole("button", {name: "Scan for AI apps", exact: true}).click();
  await shows(appPath, "C:/bin/claude.exe");
  await assistant.getByRole("button", {name: "Test connection", exact: true}).click();
  await assistant.getByText("Connected.").waitFor();
  for (const [width, height] of [[1000, 700], [320, 500]]) {
    await assistant.setViewportSize({width, height});
    await assistant.locator('input[name="ai-app-path"]').scrollIntoViewIfNeeded();
    await capture(assistant, `ai-settings-${width}`);
  }
  await assistant.setViewportSize({width: 620, height: 650});
  await assistant.getByRole("button", {name: "Save changes", exact: true}).click();

  await assistant.getByRole("button", {name: "Open SFX Assistant", exact: true}).click();
  const brief = assistant.getByRole("textbox", {name: "Brief for the AI"});
  await brief.fill("calm product film");
  await assistant.getByRole("button", {name: "Analyze", exact: true}).click();
  await assistant.getByText("AI plan: 1 chosen, 1 skipped.").waitFor();
  assert.ok((await assistant.evaluate(() => window.aiCalls.at(-1)[1].prompt)).includes('"brief":"calm product film"'));
  await assistant.getByText("AI: Soft lead-in.").waitFor();
  const level = time => assistant.getByRole("spinbutton", {name: `Peak level for whoosh at ${time} seconds`}).inputValue();
  assert.equal(await level("1.00"), "-19");
  assert.equal(await assistant.getByRole("spinbutton", {name: "Shift whoosh at 1.00 seconds in frames"}).inputValue(), "1");
  assert.equal(await assistant.getByRole("checkbox", {name: "Include suggestion at 2.00 seconds"}).isChecked(), false);
  await assistant.getByText("AI: Soft lead-in.").scrollIntoViewIfNeeded();
  await capture(assistant, "ai-plan");
  await brief.fill("WAIT");
  await assistant.getByRole("button", {name: "Ask AI again", exact: true}).click();
  await assistant.getByRole("button", {name: "Cancel AI", exact: true}).click();
  await assistant.getByText("cancelled. The rules plan is shown instead.").waitFor();
  assert.equal(await assistant.locator(".sfx-moment.is-approved").count(), 2, "Cancelling keeps the rules plan");
  await brief.fill("");
  await assistant.evaluate(() => { window.aiPlan = async () => ({ok: true, data: {placements: [{moment: "m1", sound: "made-up"}]}}); });
  await assistant.getByRole("button", {name: "Ask AI again", exact: true}).click();
  await assistant.getByText("did not match this timeline. The rules plan is shown instead.").waitFor();
  assert.equal(await assistant.locator(".sfx-moment.is-approved").count(), 2, "A bad answer never changes the plan");
  assert.equal(await assistant.getByText(/^AI: /).count(), 0);
  await assistant.setViewportSize({width: 320, height: 500});
  await capture(assistant, "ai-fallback-320");

  // Chat: a change applies at once, before and after placing, and each message can be undone alone.
  await assistant.setViewportSize({width: 620, height: 700});
  await assistant.evaluate(async () => {
    const {platform} = await import("/platform/client.ts");
    const clips = new Map();
    let next = 1;
    window.fixtureClips = clips;
    window.fixturePrepare = async (sound, _kind, level) => ({path: `/ready/${level}.wav`, name: sound.name, peakOffset: 0.1, gainDb: level});
    platform().sfx = {
      ...platform().sfx,
      markers: async () => ({ok: true, message: "", keys: []}),
      place: async (_id, placements) => ({ok: true, message: `Added ${placements.length}.`, placed: placements.length, items: placements.map((placement, index) => {
        const item = {id: `clip-${next++}`, path: placement.path, start: placement.time - placement.peakOffset};
        clips.set(item.id, {...item});
        return {...item, index};
      })}),
      change: async (_id, items) => (await window.changeGate, window.changeFails) ? {ok: false, message: window.changeFails, items: []} : ({ok: true, message: "", items: items.map(item => {
        const clip = clips.get(item.id);
        if (!clip) return {state: "gone", start: item.start};
        if (clip.start !== item.start) return {state: "moved", start: clip.start};
        if (item.remove) clips.delete(item.id);
        return {state: "ok", start: clip.start};
      })}),
      remove: async pass => { pass.items.forEach(item => clips.delete(item.id)); return {ok: true, message: "Removed.", removed: pass.items.length}; },
    };
    const edit = (op, moments, value = 0) => ({op, moments, value, sound: "", kind: "", query: ""});
    window.aiPlan = async request => {
      const data = JSON.parse(request.prompt.slice(request.prompt.indexOf("Data:\n") + 6));
      window.chatData = data;
      if (data.message.startsWith("quieter")) return {ok: true, data: {reply: "Both whooshes are 3 dB quieter.", edits: [edit("gain", ["m1", "m2"], -3), edit("nudge", ["m1"], 40)]}};
      if (data.message.startsWith("remove")) return {ok: true, data: {reply: "Removed it.", edits: [edit("remove", [data.selected])]}};
      return {ok: true, data: {reply: "It is the shortest match.", edits: []}};
    };
  });
  const message = assistant.getByRole("textbox", {name: "Message to the AI"});
  const inPlan = async read => {
    await assistant.getByRole("button", {name: "Open plan", exact: true}).click();
    const result = await read();
    await assistant.keyboard.press("Escape");
    await assistant.locator(".sfx-sheet").waitFor({state: "detached"});
    return result;
  };
  const say = async (text, answer) => { await message.fill(text); await message.press("Enter"); await assistant.getByText(answer).last().waitFor(); await assistant.waitForFunction(() => !document.querySelector(".ai-chat-status")); };
  const levels = () => inPlan(async () => [await level("1.00"), await level("2.00")]);
  // One sound that cannot be prepared is reported and leaves the rest alone; the setup is locked meanwhile.
  await assistant.evaluate(() => {
    window.fixtureReady = window.fixturePrepare;
    window.fixturePrepare = () => new Promise((_resolve, reject) => { window.failPrepare = () => reject(new Error("Fixture file is damaged.")); });
  });
  await assistant.getByRole("button", {name: "Add 2 SFX", exact: true}).click();
  await assistant.waitForFunction(() => window.failPrepare);
  assert.equal(await assistant.locator(".sfx-options select").first().isDisabled(), true, "Settings are locked while sounds are added");
  await assistant.evaluate(() => window.failPrepare());
  await assistant.getByText("Fixture file is damaged.").first().waitFor();
  assert.equal(await assistant.locator(".sfx-options select").first().isDisabled(), false);
  await assistant.getByRole("spinbutton", {name: "Peak level for whoosh at 2.00 seconds"}).fill("-15");
  await assistant.evaluate(() => { window.fixturePrepare = async (sound, kind, level) => { if (level === -15) throw new Error("Fixture file is damaged."); return window.fixtureReady(sound, kind, level); }; });
  await assistant.getByRole("button", {name: "Add 2 SFX", exact: true}).click();
  await assistant.getByText(/1 SFX could not be prepared and were left out/).first().waitFor();
  assert.equal(await assistant.evaluate(() => window.fixtureClips.size), 1);
  await assistant.getByRole("button", {name: "Undo 1 SFX", exact: true}).click();
  await assistant.getByRole("button", {name: "Add 2 SFX", exact: true}).waitFor();
  await assistant.evaluate(() => { window.fixturePrepare = window.fixtureReady; });
  await assistant.getByRole("spinbutton", {name: "Peak level for whoosh at 2.00 seconds"}).fill("-16");
  const clipFiles = () => assistant.evaluate(() => [...window.fixtureClips.values()].map(clip => clip.path).sort());
  await assistant.locator(".sfx-sheet").getByRole("button", {name: "AI Chat", exact: true}).click();
  assert.equal(await assistant.locator(".sheet-scrim").count(), 0, "The chat does not dim the panel");
  await capture(assistant, "chat-start");
  const [panel, player] = [await assistant.locator(".ai-chat-panel").boundingBox(), await assistant.locator(".transport-bar").boundingBox()];
  assert.ok(panel.y + panel.height <= player.y, "The chat leaves the player free");
  await say("why this one?", "It is the shortest match.");
  assert.equal(await assistant.evaluate(() => window.aiCalls.at(-1)[1].chat), true);
  assert.equal(await assistant.getByRole("button", {name: "Undo", exact: true}).count(), 0, "An answer without edits has nothing to undo");
  await say("quieter", "Both whooshes are 3 dB quieter.");
  assert.deepEqual(await levels(), ["-19", "-19"]);
  await assistant.getByText("Whoosh at 1.00 s: a sound can move at most 12 frames").waitFor();
  assert.deepEqual(await clipFiles(), [], "Before adding, only the plan changes");
  await assistant.getByRole("button", {name: "Add 2 SFX", exact: true}).click();
  await assistant.getByText("2 sounds on the timeline").waitFor();
  assert.deepEqual(await clipFiles(), ["/ready/-19.wav", "/ready/-19.wav"]);
  await say("quieter again", "Both whooshes are 3 dB quieter.");
  assert.equal(await assistant.locator(".ai-chat-change").last().textContent(), "Whoosh at 2.00 s3 dB quieter");
  assert.equal(await assistant.locator(".ai-chat-changes").last().getByRole("button", {name: /^Play /}).count(), 2);
  await assistant.locator(".ai-chat-change").last().click();
  await assistant.getByRole("button", {name: "Whoosh at 2.00 s ×"}).click();
  await assistant.getByRole("button", {name: "Copy answer"}).last().click();
  await assistant.getByText("Copied").waitFor();
  await assistant.getByRole("button", {name: "Make them all a bit quieter", exact: true}).waitFor();
  assert.deepEqual(await clipFiles(), ["/ready/-22.wav", "/ready/-22.wav"], "After adding, the timeline follows at once");
  await capture(assistant, "chat-620");
  const [chatBox, notice] = [await message.boundingBox(), await assistant.locator(".toast").first().boundingBox()];
  assert.ok(notice.y + notice.height < chatBox.y, "Notices must not cover the message box");
  await inPlan(() => assistant.locator(".sfx-moment-title button").last().click());
  await assistant.getByRole("button", {name: "Whoosh at 2.00 s ×"}).waitFor();
  await say("remove this one", "Removed it.");
  assert.equal(await assistant.evaluate(() => window.chatData.selected), "m2");
  assert.equal((await clipFiles()).length, 1);
  // Undo the first message only: the second and third stay.
  await assistant.getByRole("button", {name: "Undo", exact: true}).first().click();
  await assistant.getByText("Undone.").waitFor();
  assert.deepEqual(await levels(), ["-19", "-19"]);
  assert.deepEqual(await clipFiles(), ["/ready/-19.wav"]);
  await assistant.getByRole("button", {name: "Undo", exact: true}).last().click();
  await assistant.getByText("Undone.").nth(1).waitFor();
  assert.equal((await clipFiles()).length, 2, "Undoing a removal puts the sound back");
  await assistant.evaluate(() => { window.fixtureClips.values().next().value.start += 1; });
  await say("quieter once more", "Both whooshes are 3 dB quieter.");
  assert.equal(await inPlan(() => assistant.getByText("Moved by hand, left alone").count()), 1);
  assert.deepEqual(await clipFiles(), ["/ready/-19.wav", "/ready/-22.wav"], "A clip moved by hand is left alone");
  await assistant.getByRole("button", {name: "Undo 2 SFX", exact: true}).click();
  await assistant.getByRole("button", {name: "Add 2 SFX", exact: true}).waitFor();
  assert.deepEqual(await clipFiles(), []);
  await message.fill("WAIT");
  await message.press("Enter");
  await assistant.getByRole("button", {name: "Stop", exact: true}).click();
  await assistant.locator(".ai-chat-message.is-failed").waitFor();
  // Trying again replaces the failed question; Escape stops as well.
  const failedCount = await assistant.locator(".ai-chat-message").count();
  await assistant.getByRole("button", {name: "Try again", exact: true}).click();
  await assistant.getByRole("button", {name: "Stop", exact: true}).waitFor();
  await message.press("Escape");
  await assistant.getByRole("button", {name: "Try again", exact: true}).waitFor();
  assert.equal(await assistant.locator(".ai-chat-message").count(), failedCount);
  await message.press("ArrowUp");
  assert.equal(await message.inputValue(), "WAIT", "The last message can be edited");
  await message.fill("");
  await assistant.setViewportSize({width: 320, height: 500});
  await capture(assistant, "chat-320");
  // Like the FX panel: the library stays usable, and only its own button closes it.
  await assistant.setViewportSize({width: 620, height: 700});
  const chatButton = assistant.locator(".topbar").getByRole("button", {name: "AI Chat", exact: true});
  await assistant.locator(".search-tabs, .topbar").first().click({position: {x: 5, y: 5}});
  await assistant.keyboard.press("Escape");
  assert.equal(await message.isVisible(), true, "Clicking elsewhere keeps the chat open");
  await chatButton.click();
  assert.equal(await message.count(), 0);
  await chatButton.click();
  await assistant.waitForFunction(() => document.activeElement?.getAttribute("aria-label") === "Message to the AI");
  assert.ok(await assistant.locator(".ai-chat-message").count() > 8, "The talk is still there");
  // The AI can scan, add and take back when it is asked to.
  await assistant.evaluate(() => {
    const step = (op, kind = "") => ({op, moments: [], value: 0, sound: "", kind, query: ""});
    window.aiPlan = async request => {
      const data = JSON.parse(request.prompt.slice(request.prompt.indexOf("Data:\n") + 6));
      window.chatData = data;
      if (data.message === "add them") return {ok: true, data: {reply: "I added them.", edits: [step("place")]}};
      if (data.message === "take them back") return {ok: true, data: {reply: "They are gone.", edits: [step("undo")]}};
      if (data.message === "one more") return {ok: true, data: {reply: "One more.", edits: [{...step("add", "whoosh"), value: 1.5}]}};
      if (data.message === "look at the selection" && !window.lookedClosely) { window.lookedClosely = true; return {ok: true, data: {reply: "", edits: [step("scan", "selected")]}}; }
      if (data.message === "look again" && !window.looked) { window.looked = true; return {ok: true, data: {reply: "", edits: [step("scan", "all")]}}; }
      return {ok: true, data: {reply: `I saw: ${data.timeline}`, edits: []}};
    };
  });
  await assistant.getByRole("button", {name: "New chat", exact: true}).click();
  await assistant.getByText("What should it sound like?").waitFor();
  // The editor can keep the last click, switch the AI and attach a library sound without leaving the chat.
  await assistant.getByRole("button", {name: "Chat options", exact: true}).click();
  await assistant.getByRole("checkbox", {name: /Let the AI add sounds/}).uncheck();
  await capture(assistant, "chat-options");
  await assistant.keyboard.press("Escape");
  await say("add them", "I added them.");
  assert.deepEqual(await clipFiles(), []);
  await assistant.getByText('Ready. Click "Add 2 SFX"').waitFor();
  assert.match(await assistant.evaluate(() => window.chatData.timeline), /Add button/);
  await assistant.getByRole("button", {name: "Chat options", exact: true}).click();
  await assistant.getByRole("checkbox", {name: /Let the AI add sounds/}).check();
  await assistant.keyboard.press("Escape");
  await assistant.getByRole("button", {name: "Choose the AI", exact: true}).click();
  await assistant.getByRole("button", {name: /^Anthropic/}).click();
  await capture(assistant, "chat-models");
  await assistant.keyboard.press("Escape");
  await assistant.getByRole("button", {name: /^Attach /}).click();
  await say("what is attached?", /I saw:/);
  assert.equal(await assistant.evaluate(() => window.aiCalls.at(-1)[1].settings.mode), "api");
  assert.match(await assistant.evaluate(() => window.chatData.attached), /^s\d+$/);
  await assistant.getByRole("button", {name: /^♪ /}).click();
  await assistant.getByRole("button", {name: "Choose the AI", exact: true}).click();
  await assistant.getByRole("button", {name: /^Claude Code/}).click();
  await assistant.keyboard.press("Escape");
  await say("add them", "I added them.");
  assert.equal((await clipFiles()).length, 2);
  // With another timeline open the AI still answers, and Stop during the check asks nobody and changes nothing.
  await assistant.evaluate(() => { window.changeFails = "Open the right timeline."; });
  await say("are you there?", /I saw: .*cannot be reached now: Open the right timeline/);
  const asked = await assistant.evaluate(() => { window.changeFails = ""; window.changeGate = new Promise(resolve => { window.openGate = resolve; }); return window.aiCalls.length; });
  await message.fill("one more");
  await message.press("Enter");
  await assistant.getByRole("button", {name: "Stop", exact: true}).click();
  await assistant.evaluate(() => { window.openGate(); window.changeGate = null; });
  await assistant.locator(".ai-chat-message.is-failed").waitFor();
  assert.equal(await assistant.evaluate(() => window.aiCalls.length), asked);
  // New sounds wait for the editor when the AI may not add them.
  const mayAdd = async on => {
    await assistant.getByRole("button", {name: "Chat options", exact: true}).click();
    await assistant.getByRole("checkbox", {name: /Let the AI add sounds/}).setChecked(on);
    await assistant.keyboard.press("Escape");
  };
  await mayAdd(false);
  await say("one more", "One more.");
  assert.equal((await clipFiles()).length, 2);
  await assistant.getByText('Ready. Click "Update 1 SFX"').waitFor();
  await assistant.getByRole("button", {name: "Undo", exact: true}).click();
  await assistant.getByText("Undone.", {exact: true}).waitFor();
  await mayAdd(true);
  // A new scan leaves moments alone that already have a sound.
  await say("look at the selection", /2 moments are off because/);
  await say("add them", "I added them.");
  assert.equal((await clipFiles()).length, 2, "The same moment never gets a second sound");
  await say("take them back", "They are gone.");
  assert.deepEqual(await clipFiles(), []);
  await say("look again", /I saw: No plan: Fixture: no active timeline/);
  assert.equal(await assistant.evaluate(() => window.chatData.moments.length), 0, "The AI still answers when there is nothing to scan");
  await capture(assistant, "chat-steps");
  await assistant.getByRole("button", {name: "Wide chat", exact: true}).click();
  assert.ok((await assistant.locator(".ai-chat-panel").boundingBox()).width > 500);
  await capture(assistant, "chat-wide");
  await assistant.getByRole("button", {name: "Narrow chat", exact: true}).click();
  const kept = await assistant.evaluate(() => JSON.parse(localStorage.getItem("sounddesigner.ai-chat.v1")));
  assert.equal(kept.messages.length, await assistant.locator(".ai-chat-message").count(), "The talk is there after a restart");
  await chatButton.click();
  await assistant.getByRole("button", {name: "Open SFX Assistant", exact: true}).click();
  await assistant.locator(".sfx-options select").first().selectOption("selected");
  assert.equal(await assistant.evaluate(() => window.earCalls), undefined, "earshot is never started while its switch is off");

  // The listening add-on with a stand-in earshot: settings, scores, skip, a new sound by button and by chat.
  await assistant.setViewportSize({width: 620, height: 700});
  await assistant.keyboard.press("Escape");
  await assistant.evaluate(async () => {
    const {platform} = await import("/platform/client.ts");
    window.earCalls = [];
    const ok = data => ({ok: true, data});
    let made = 0;
    platform().ears = {
      status: async path => { window.earCalls.push(["status", path]); return ok({path: "C:/bin/earshot.exe", version: "1.0.0", listening: true, creating: true, problem: ""}); },
      rank: (_path, query, files) => { window.earCalls.push(["rank", query, files]); return window.earsHang ? new Promise(() => {}) : Promise.resolve(ok(Object.fromEntries(files.map(file => [file, query.includes("whoosh") ? 3.4 : 1])))); },
      find: async () => ok(null),
      create: async (_path, want) => { window.earCalls.push(["create", want]); return want === "FAIL" ? {ok: false, error: {code: "EARS_FAILED", message: "earshot: no such sound."}} : ok({path: `/created/${++made}.wav`, size: 1, modifiedAt: made, duration: 1, note: ""}); },
    };
    const row = (time, type) => ({time, duration: 0.6, intensity: 2, type, layer: "Logo", reason: "Fixture"});
    window.fixtureAnalysis = {ok: true, message: "", compositionId: 1, compositionName: "Fixture", frameDuration: 1 / 24, analyzedLayers: 1, moments: [row(1, "whoosh"), row(2, "riser")]};
    window.aiPlan = async request => {
      const data = JSON.parse(request.prompt.slice(request.prompt.indexOf("Data:\n") + 6));
      window.chatData = data;
      if (!request.chat) return ok({placements: [], skipped: [], searches: [{moment: "m1", query: "x"}]});
      const make = query => ({op: "create", moments: ["m1"], value: 0, sound: "", kind: "", query});
      return ok({reply: "I made a new sound.", edits: [make("a deep paper whoosh"), make("FAIL")]});
    };
  });
  await assistant.getByRole("button", {name: "Open panel settings", exact: true}).click();
  await assistant.getByText("Listen to sounds", {exact: true}).click();
  await assistant.getByText("earshot 1.0.0 is ready. It can also create sounds.").waitFor();
  const earsPath = assistant.locator('input[name="ears-path"]');
  await shows(earsPath, "C:/bin/earshot.exe");
  await earsPath.fill("D:/tools/earshot.exe");
  await earsPath.press("Tab");
  await assistant.getByText("Entered by you.").waitFor();
  assert.deepEqual(await assistant.evaluate(() => window.earCalls.at(-1)), ["status", "D:/tools/earshot.exe"]);
  await assistant.getByRole("button", {name: "Scan for earshot", exact: true}).click();
  await shows(earsPath, "C:/bin/earshot.exe");
  for (const width of [620, 320]) {
    await assistant.setViewportSize({width, height: 600});
    await assistant.getByRole("button", {name: "Get earshot", exact: true}).scrollIntoViewIfNeeded();
    await capture(assistant, `ears-settings-${width}`);
  }
  await assistant.setViewportSize({width: 620, height: 700});
  await assistant.getByRole("button", {name: "Save changes", exact: true}).click();
  await assistant.getByRole("button", {name: "Open SFX Assistant", exact: true}).click();
  await assistant.evaluate(() => { window.earsHang = true; });
  await assistant.getByRole("button", {name: "Analyze", exact: true}).click();
  await assistant.getByText(/Listening to your sounds, 0 of/).waitFor();
  await assistant.getByRole("button", {name: "Skip listening", exact: true}).click();
  await assistant.getByText("Listening was skipped after 0 sounds.").waitFor();
  await assistant.getByRole("button", {name: "Ask AI again", exact: true}).waitFor();
  assert.equal(await assistant.getByText(/^Listened: /).count(), 0);
  await assistant.evaluate(() => { window.earsHang = false; });
  await assistant.getByRole("button", {name: "Analyze", exact: true}).click();
  await assistant.getByText("Listened: strong match for whoosh").waitFor();
  await assistant.getByRole("button", {name: "Ask AI again", exact: true}).waitFor();
  assert.deepEqual(await assistant.evaluate(() => window.chatData.moments[0].heardFit), {s1: 3.4});
  await assistant.getByRole("button", {name: "Create a sound", exact: true}).click();
  const riser = assistant.getByRole("combobox", {name: "Sound for riser at 2.00 seconds"});
  await riser.waitFor();
  assert.match(await riser.locator("option:checked").textContent(), /reverse cymbal swell/);
  await riser.scrollIntoViewIfNeeded();
  await capture(assistant, "ears-plan");
  await assistant.locator(".sfx-sheet").getByRole("button", {name: "AI Chat", exact: true}).click();
  await say("make a new paper whoosh", "I made a new sound.");
  const chosenSound = () => inPlan(() => assistant.getByRole("combobox", {name: "Sound for whoosh at 1.00 seconds"}).locator("option:checked").textContent());
  assert.match(await chosenSound(), /a deep paper whoosh/);
  await assistant.getByText("New sound: earshot: no such sound.").waitFor();
  await assistant.getByRole("button", {name: "Undo", exact: true}).click();
  await assistant.getByText("Undone.", {exact: true}).last().waitFor();
  assert.match(await chosenSound(), /Soft Whoosh Demo/);
  await capture(assistant, "ears-chat");
  await assistant.getByRole("button", {name: "Open plan", exact: true}).click();
  // Finding the best moment of a long file can be skipped too; the file is then used whole.
  await assistant.evaluate(async () => {
    const {platform} = await import("/platform/client.ts");
    window.fixturePrepare = null;
    platform().ears.find = () => { window.finding = true; return new Promise(() => {}); };
  });
  await assistant.getByRole("checkbox", {name: "Include suggestion at 2.00 seconds"}).uncheck();
  await assistant.getByRole("button", {name: "Add 1 SFX", exact: true}).click();
  await assistant.waitForFunction(() => window.finding);
  await assistant.getByRole("button", {name: "Skip listening", exact: true}).click();
  await assistant.getByText("Long file, used whole", {exact: true}).waitFor();
  await assistant.getByRole("button", {name: "Undo 1 SFX", exact: true}).waitFor();
  assert.deepEqual(errors, []);
  console.log("Semantic color UI passed: both hosts, settings cancel/save, enabled switches, selected choices, modified/bypassed/reset FX, Assistant approved/skipped/error states and two viewport sizes. Assistant uses browser-only analysis fixtures.");
} finally {
  await browser.close();
}
