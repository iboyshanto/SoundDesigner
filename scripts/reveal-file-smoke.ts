import assert from "node:assert/strict";
import * as fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { EventEmitter } from "node:events";
import { mock } from "bun:test";

const nativeFs = { stat: fs.stat };
const nativePath = { isAbsolute: path.isAbsolute };
mock.module("../src/js/lib/cep/node", () => ({ fs: nativeFs, path: nativePath }));
const { revealAdobeFile } = await import("../src/js/hosts/adobe/revealFile");
const directory = fs.mkdtempSync(path.join(os.tmpdir(), "sounddesigner-reveal-"));
const filePath = path.join(directory, "source ' & $ (mix).wav");
fs.writeFileSync(filePath, "RIFF");
const launches: { command: string; args: string[]; options: any }[] = [];
let failLaunch = false;
let exitCode: number | null = 0;
const nativeWindow = {
  cep: {},
  cep_node: {
    process: { platform: "win32" },
    require: (name: string) => {
      assert.equal(name, "child_process");
      return { spawn: (command: string, args: string[], options: any) => {
        launches.push({ command, args, options });
        const child = new EventEmitter();
        queueMicrotask(() => {
          if (failLaunch) child.emit("error", new Error("Launch failed"));
          else { child.emit("spawn"); child.emit("close", exitCode); }
        });
        return child;
      } };
    },
  },
};
(globalThis as any).window = nativeWindow;
try {
  exitCode = 1;
  assert.deepEqual(await revealAdobeFile(filePath), { ok: true, data: { revealed: true } });
  assert.deepEqual(launches[0], { command: "explorer.exe", args: ["/select,", filePath], options: { windowsHide: false, stdio: "ignore" } }, "Explorer is the requested UI and must not be launched hidden");
  nativeWindow.cep_node.process.platform = "darwin";
  exitCode = 0;
  nativePath.isAbsolute = path.posix.isAbsolute;
  const macFiles = [
    "/Volumes/SFX Library/Hit ' & $ (mix).wav",
    "/Volumes/SFX Library/Cafe\u0301/音 Hit.wav",
    "/Volumes/CaseSensitive/Hit\\Reverse.WAV",
    "/Volumes/CaseSensitive/Hit.wav",
    "/Users/editor/Music/--intro;$(touch should-not-run).wav",
  ];
  const inspected: string[] = [];
  const macDirectory = "/Volumes/SFX Library/folder.wav";
  nativeFs.stat = ((value: string, callback: (error: Error | null, stat?: unknown) => void) => {
    inspected.push(value);
    queueMicrotask(() => macFiles.includes(value) || value === macDirectory ? callback(null, { isFile: () => value !== macDirectory }) : callback(new Error("Source unavailable")));
  }) as typeof fs.stat;
  for (const source of macFiles) {
    assert.deepEqual(await revealAdobeFile(source), { ok: true, data: { revealed: true } });
    assert.equal(inspected.at(-1), source, "Mac lookup preserves case, literal backslashes and Unicode exactly");
    assert.deepEqual(launches.at(-1), { command: "/usr/bin/open", args: ["-R", source], options: { windowsHide: true, stdio: "ignore" } });
  }
  const beforeInvalid = launches.length;
  for (const invalid of ["relative.wav", filePath, "file:///Volumes/SFX/Hit.wav", "https://example.com/audio.wav", macDirectory, "/Volumes/Disconnected/missing.wav", "/Volumes/CaseSensitive/hit.wav", "/Volumes/SFX Library/Café/音 Hit.wav", `${macFiles[0]}\0`]) {
    assert.equal((await revealAdobeFile(invalid)).ok, false);
  }
  assert.equal(launches.length, beforeInvalid, "Invalid inputs must not launch a process");
  failLaunch = true;
  assert.equal((await revealAdobeFile(macFiles[0])).ok, false, "Launch failures return a user-visible error");
  failLaunch = false;
  exitCode = 1;
  assert.equal((await revealAdobeFile(macFiles[0])).ok, false, "An unsuccessful Finder launcher exit must not report success");
  exitCode = null;
  assert.equal((await revealAdobeFile(macFiles[0])).ok, false, "A terminated Finder launcher must not report success");
  exitCode = 0;
  assert.equal((await revealAdobeFile(macFiles[0])).ok, true, "A successful retry after a Finder failure still works");
  const rowSource = fs.readFileSync(new URL("../src/js/main/components/SoundRow.svelte", import.meta.url), "utf8");
  const handlers = ["requestDragPreparation", "scheduleDragPreparation", "cancelScheduledDragPreparation", "openContextMenu"].map(name => {
    const code = rowSource.match(new RegExp(`  const ${name} = [\\s\\S]*?\\n  };`))?.[0];
    assert.ok(code, `Locate the production ${name} handler`);
    return code;
  }).join("\n");
  const handlerCode = new Bun.Transpiler({ loader: "ts", target: "browser" }).transformSync(handlers);
  let nextTimer = 0, preparations = 0;
  const timers = new Map<number, () => void>();
  const gestures = new Function("window", "onDragPrepare", `let dragPrepareTimer = 0, contextOpen = false, contextX = 0, contextY = 0; ${handlerCode}\nreturn { scheduleDragPreparation, openContextMenu };`)(
    { innerWidth: 1000, innerHeight: 700, setTimeout: (callback: () => void) => { timers.set(++nextTimer, callback); return nextTimer; }, clearTimeout: (id: number) => timers.delete(id) },
    () => { preparations++; },
  );
  gestures.scheduleDragPreparation({ button: 0, ctrlKey: true });
  gestures.scheduleDragPreparation({ button: 2, ctrlKey: false });
  assert.equal(timers.size, 0, "Mac Ctrl-click and right-click must not arm a download/conversion");
  gestures.scheduleDragPreparation({ button: 0, ctrlKey: false });
  assert.equal(timers.size, 1, "Normal drag preparation remains available");
  gestures.openContextMenu({ preventDefault() {}, stopPropagation() {}, clientX: 500, clientY: 400 });
  assert.equal(timers.size, 0, "Opening a context menu cancels pending drag preparation");
  assert.equal(preparations, 0);
  gestures.scheduleDragPreparation({ button: 0, ctrlKey: false });
  timers.values().next().value!();
  assert.equal(preparations, 1, "A genuine normal hold still prepares the sound");
  (globalThis as any).window = {};
  assert.equal((await revealAdobeFile(filePath)).ok, false, "Browser previews cannot launch native processes");
  console.log("Source reveal checks passed: Mac Ctrl-click, simulated Windows/macOS paths, Unicode/case/backslashes, missing drives, browser isolation and launcher failures.");
} finally {
  assert.equal(path.dirname(directory), path.resolve(os.tmpdir()));
  assert.ok(path.basename(directory).startsWith("sounddesigner-reveal-"));
  fs.rmSync(directory, { recursive: true, force: true });
}
