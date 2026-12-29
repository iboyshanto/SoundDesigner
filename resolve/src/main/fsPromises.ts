// Electron 8/9 (Resolve 18) has fs.promises but no "fs/promises" module; the main build aliases it here.
import { promises } from "node:fs";

export const { mkdir, open, readdir, readFile, realpath, rename, stat, unlink, writeFile } = promises;
