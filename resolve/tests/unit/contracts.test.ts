import { describe, expect, test } from "bun:test";
import { ContractError, parseExternalUrl, parseImportAudioRequest, parseInsertAudioRequest, parsePortablePreferences, parseResolveSfxChangeRequest, parseResolveSfxMarkersRequest, parseResolveSfxRemovalRequest, parseSfxPassChange } from "../../src/shared/contracts";

describe("IPC contracts", () => {
  test("normalizes an import request", () => {
    expect(parseImportAudioRequest({ path: " C:\\Audio\\hit.wav ", sourceId: " local:1 ", displayName: " hit.wav " })).toEqual({
      path: "C:\\Audio\\hit.wav",
      sourceId: "local:1",
      displayName: "hit.wav",
    });
  });

  test("rejects invalid insertion fields", () => {
    expect(() => parseInsertAudioRequest({ preparedPath: "x.wav", channelMode: "surround" })).toThrow(ContractError);
    expect(() => parseInsertAudioRequest({ preparedPath: "x.wav", channelMode: "mono", trackIndex: 0 })).toThrow("positive integer");
  });

  test("accepts a bounded optional track", () => {
    expect(parseInsertAudioRequest({ preparedPath: "C:\\Audio\\hit.wav", displayName: "Hit", channelMode: "stereo", trackIndex: 4 })).toEqual({
      preparedPath: "C:\\Audio\\hit.wav",
      displayName: "Hit",
      channelMode: "stereo",
      trackIndex: 4,
      mediaPoolItemId: undefined,
      target: "playhead",
    });
  });

  test("accepts the selected Fairlight track target", () => {
    expect(parseInsertAudioRequest({ preparedPath: "C:\\Audio\\hit.wav", displayName: "Hit", channelMode: "mono", target: "fairlight-selected-track" }).target)
      .toBe("fairlight-selected-track");
  });

  test("validates optional project identity at the IPC boundary", () => {
    expect(parseImportAudioRequest({ path: "C:\\Audio\\hit.wav", sourceId: "local:1", displayName: "hit.wav", projectId: " project-1 " }).projectId)
      .toBe("project-1");
    expect(() => parseInsertAudioRequest({ preparedPath: "x.wav", displayName: "Hit", channelMode: "mono", projectId: " " }))
      .toThrow("projectId is required");
  });

  test("opens only trusted product and Freesound links", () => {
    expect(parseExternalUrl("https://freesound.org/apiv2/apply/")).toBe("https://freesound.org/apiv2/apply/");
    expect(parseExternalUrl("https://github.com/iboyshanto/SoundDesigner/releases/download/v1.0.4/Setup.exe"))
      .toBe("https://github.com/iboyshanto/SoundDesigner/releases/download/v1.0.4/Setup.exe");
    expect(() => parseExternalUrl("https://github.com/iboyshanto/SoundDesigner/releases-fake/download.exe")).toThrow("untrusted external URL");
    expect(parseExternalUrl("https://github.com/its-niloy/SoundDesigner-Resolve/releases/download/v1.0/app.zip"))
      .toBe("https://github.com/its-niloy/SoundDesigner-Resolve/releases/download/v1.0/app.zip");
    expect(parseExternalUrl("https://github.com/Leonxlnx/earshot")).toBe("https://github.com/Leonxlnx/earshot");
    expect(() => parseExternalUrl("https://example.com/phishing")).toThrow("untrusted external URL");
    expect(() => parseExternalUrl("https://user:password@freesound.org/search/")).toThrow("untrusted external URL");
  });

  test("validates SFX markers, undo requests, passes and levels", () => {
    const items = [{ id: "item-1", path: "C:/hit.wav" }];
    expect(parseResolveSfxMarkersRequest({ timelineId: "t" })).toEqual({ timelineId: "t", markers: undefined });
    expect(() => parseResolveSfxMarkersRequest({ timelineId: "t", markers: [{ key: 0, time: 1, name: "a", comment: "b" }] })).toThrow("marker is invalid");
    expect(() => parseResolveSfxMarkersRequest({ timelineId: "t", markers: [{ key: 1, time: -1, name: "a", comment: "b" }] })).toThrow("marker is invalid");
    expect(parseResolveSfxRemovalRequest({ timelineId: "t", items })).toEqual({ timelineId: "t", items });
    expect(() => parseResolveSfxRemovalRequest({ timelineId: "t", items: [{ id: "item-1" }] })).toThrow("undo request");
    expect(parseResolveSfxChangeRequest({ timelineId: "t", items: [{ ...items[0], start: 5, remove: "yes" }] }).items).toEqual([{ ...items[0], start: 5, remove: false }]);
    expect(() => parseResolveSfxChangeRequest({ timelineId: "t", items: [{ ...items[0], start: 1.5 }] })).toThrow("change frame");
    expect(() => parseSfxPassChange({ add: { id: "x", items } })).toThrow("SFX pass is invalid");
    const preferences = {
      autoPreview: true, loop: false, localSourceEnabled: true, cloudLibraryEnabled: true, freesoundLibraryEnabled: true, freesoundSourceEnabled: true,
      insertionTarget: "playhead", conversionPolicy: "unsupported", normalization: "preserve", normalizationTargetDb: -3, freesoundLicenseFilter: "all",
    };
    expect(parsePortablePreferences(preferences)).not.toHaveProperty("sfxLevels");
    expect(parsePortablePreferences({ ...preferences, sfxLevels: { click: -24, impact: 9, other: 1 } }).sfxLevels).toEqual({ click: -24 });
  });

  test("keeps valid AI settings and turns damaged ones off", () => {
    const base = {
      autoPreview: true, loop: false, localSourceEnabled: true, cloudLibraryEnabled: true, freesoundLibraryEnabled: false, freesoundSourceEnabled: false,
      insertionTarget: "playhead", conversionPolicy: "unsupported", normalization: "preserve", normalizationTargetDb: -3, freesoundLicenseFilter: "commercial",
    };
    const ai = { mode: "api", local: { app: "codex", path: "", model: "" }, api: { provider: "openai", model: "gpt-6.2-sol" }, redactLayerNames: true, ears: { on: true, path: "C:/bin/earshot.exe" } };
    expect(parsePortablePreferences({ ...base, ai }).ai).toEqual(ai as never);
    expect(parsePortablePreferences({ ...base, ai: { mode: "everything", api: { key: "sk-secret" } } }).ai).toMatchObject({ mode: "off" });
    expect(JSON.stringify(parsePortablePreferences({ ...base, ai: { api: { key: "sk-secret" } } }))).not.toContain("sk-secret");
    expect(parsePortablePreferences(base).ai).toBeUndefined();
  });
});
