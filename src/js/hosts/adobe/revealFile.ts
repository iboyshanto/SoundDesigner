import { fs, path } from "../../lib/cep/node";
import type { PlatformResult } from "../../platform/types";

export const revealAdobeFile = async (filePath: string): Promise<PlatformResult<{ revealed: true }>> => {
  try {
    if (!window.cep || !window.cep_node || typeof filePath !== "string" || !path.isAbsolute(filePath) || filePath.includes("\0")) {
      throw new Error("Revealing source files is available inside an installed Adobe panel.");
    }
    const details = await new Promise<import("fs").Stats>((resolve, reject) => fs.stat(filePath, (error, value) => error ? reject(error) : resolve(value)));
    if (!details.isFile()) throw new Error("The source audio file is unavailable.");
    const system = window.cep_node.process.platform;
    if (system !== "win32" && system !== "darwin") throw new Error("This platform does not support revealing source files.");
    // Load the process module only on an explicit reveal; never pass file paths through a shell.
    const { spawn } = window.cep_node.require("child_process") as typeof import("child_process");
    await new Promise<void>((resolve, reject) => {
      // Explorer is the requested UI; hiding its process also hides the folder window.
      const child = spawn(system === "win32" ? "explorer.exe" : "/usr/bin/open", system === "win32" ? ["/select,", filePath] : ["-R", filePath], { windowsHide: system !== "win32", stdio: "ignore" });
      child.once("error", reject);
      if (system === "darwin") {
        child.once("close", (code) => code === 0 ? resolve() : reject(new Error("Finder could not reveal the source file.")));
      } else {
        // Explorer can exit nonzero after handing off to an existing window.
        child.once("spawn", () => resolve());
      }
    });
    return { ok: true, data: { revealed: true } };
  } catch (_error) {
    return { ok: false, error: { code: "REVEAL_FAILED", message: "The source file could not be revealed. Check that it still exists and its drive is connected." } };
  }
};
