import { expect, test } from "bun:test";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { AUDIO_INPUT_EXTENSIONS } from "../../src/shared/audioFormats";
import { ContractError, parseDragPath } from "../../src/shared/contracts";

test("Resolve source reveal preserves POSIX paths, Unicode, case and literal backslashes", async () => {
  const source = await readFile(new URL("../../src/main/ipc/register.ts", import.meta.url), "utf8");
  const validate = source.match(/const requireAudioPath = [\s\S]*?\n};/)?.[0];
  const registration = source.match(/  handle\("runtime:reveal-file",[\s\S]*?\n  }\)\);/)?.[0];
  expect(validate && registration).toBeTruthy();
  const code = new Bun.Transpiler({ loader: "ts", target: "browser" }).transformSync(`${validate}\n${registration}`);
  const files = new Set([
    "/Volumes/SFX Library/Hit ' & $ (mix).wav",
    "/Volumes/SFX Library/Cafe\u0301/音 Hit.wav",
    "/Volumes/CaseSensitive/Hit\\Reverse.WAV",
    "/Volumes/CaseSensitive/Hit.wav",
  ]);
  const revealed: string[] = [];
  let reveal!: (event: unknown, value: unknown) => Promise<any>;
  // Run the production callback with POSIX APIs; ipcSecurity.test.ts checks the actual sender guard.
  new Function("path", "parseDragPath", "AUDIO_INPUT_EXTENSIONS", "ContractError", "handle", "safe", "stat", "shell", code)(
    path.posix, parseDragPath, AUDIO_INPUT_EXTENSIONS, ContractError,
    (_channel: string, callback: typeof reveal) => { reveal = callback; },
    async (operation: () => Promise<unknown>) => { try { return { ok: true, data: await operation() }; } catch { return { ok: false }; } },
    async (value: string) => ({ isFile: () => files.has(value) }),
    { showItemInFolder: (value: string) => revealed.push(value) },
  );
  for (const file of files) {
    expect(await reveal(null, file)).toEqual({ ok: true, data: { revealed: true } });
    expect(revealed.at(-1)).toBe(file);
  }
  for (const invalid of ["relative.wav", "C:\\SFX\\Hit.wav", "file:///Volumes/SFX/Hit.wav", "/Volumes/Disconnected/missing.wav", "/Volumes/CaseSensitive/hit.wav", "/Volumes/SFX Library/Café/音 Hit.wav", "/Volumes/SFX/tool.exe", "/Volumes/SFX/a\0.wav"]) {
    expect((await reveal(null, invalid)).ok).toBe(false);
  }
  expect(revealed).toEqual([...files]);
});
