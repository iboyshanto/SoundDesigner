import { defineConfig } from "vite";
import { svelte } from "@sveltejs/vite-plugin-svelte";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.dirname(fileURLToPath(import.meta.url));
const emptyNodeModule = "\0sounddesigner-resolve-empty-node";
const emptyCepModule = "\0sounddesigner-resolve-empty-cep";
const nodeExports = ["crypto", "fs", "https", "os", "path"];

const resolveCompatibility = () => ({
  name: "sounddesigner-resolve-compatibility",
  enforce: "pre" as const,
  resolveId(source: string) {
    const normalized = source.replaceAll("\\", "/");
    if (normalized.endsWith("/lib/cep/node") || normalized.endsWith("/lib/cep/node.ts")) return emptyNodeModule;
    if (normalized.endsWith("/lib/utils/bolt") || normalized.endsWith("/lib/utils/bolt.ts")) return emptyCepModule;
    return null;
  },
  load(id: string) {
    if (id === emptyNodeModule) return nodeExports.map((name) => `export const ${name} = {};`).join("\n");
    if (id === emptyCepModule) return "export const csi = { getSystemPath: () => '' };";
    return null;
  },
});

// Resolve 18's Chromium 80-83 ignores inset-* and the two-sided logical shorthands. The panel is always left-to-right.
const insetSides: Record<string, string[]> = {
  "inset": ["top", "right", "bottom", "left"],
  "inset-inline": ["left", "right"], "inset-inline-start": ["left"], "inset-inline-end": ["right"],
  "inset-block": ["top", "bottom"], "inset-block-start": ["top"], "inset-block-end": ["bottom"],
};
const expandLogicalProperties = {
  postcssPlugin: "sounddesigner-logical-properties",
  Declaration(declaration: any) {
    const { prop, value } = declaration;
    const sides = insetSides[prop] ?? (/^(margin|padding|border)-(inline|block)$/.test(prop) ? [`${prop}-start`, `${prop}-end`] : null);
    if (!sides) return;
    // A border value applies whole to both sides; the others may list one value per side, with spaces inside calc().
    const values = prop.startsWith("border") || sides.length === 1 ? [value] : value.match(/(?:[^\s(]|\((?:[^()]|\([^()]*\))*\))+/g);
    sides.forEach((side, index) => declaration.cloneBefore({ prop: side, value: values[index] ?? values[index - 2] ?? values[0] }));
    declaration.remove();
  },
};

export default defineConfig({
  root,
  base: "./",
  plugins: [resolveCompatibility(), svelte()],
  css: { postcss: { plugins: [expandLogicalProperties] } },
  build: {
    outDir: path.join(root, "dist", "renderer"),
    emptyOutDir: true,
    sourcemap: false,
    target: "chrome80",
  },
});
