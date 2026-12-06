import type { HostApp, LibraryTreeNode } from "./types";

// precision fixes the decimals and zero-pads seconds (0:05.00); by default short sounds get 2 decimals, others 1.
export const formatDuration = (seconds: number, precision?: number) => {
  const safe = Number.isFinite(seconds) ? Math.max(0, seconds) : 0;
  const digits = precision ?? (safe < 10 ? 2 : 1);
  // Round before splitting so 59.97 s reads 1:00.0, not 0:60.0.
  const rounded = Math.round(safe * 10 ** digits) / 10 ** digits;
  const minutes = Math.floor(rounded / 60);
  return `${minutes}:${(rounded - minutes * 60).toFixed(digits).padStart(precision === undefined ? 4 : digits + 3, "0")}`;
};

export const formatSize = (bytes: number) => {
  if (!bytes) return "—";
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
};

export const relativeTime = (timestamp: number, now: number) => {
  const seconds = Math.max(0, Math.floor((now - timestamp) / 1000));
  if (seconds < 10) return "just now";
  if (seconds < 60) return `${seconds}s ago`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.floor(minutes / 60);
  return hours < 24 ? `${hours}h ago` : `${Math.floor(hours / 24)}d ago`;
};

export const hostLabel = (host: HostApp) => {
  if (host === "premiere") return "Premiere Pro";
  if (host === "aftereffects") return "After Effects";
  if (host === "resolve") return "DaVinci Resolve";
  if (host === "browser") return "Browser preview";
  return "Adobe host";
};

export const collectTreeIds = (node: LibraryTreeNode, target: Set<string>) => {
  target.add(node.id);
  for (const child of node.children) collectTreeIds(child, target);
};

export const findTreeNode = (node: LibraryTreeNode, nodeId: string): LibraryTreeNode | null => {
  if (node.id === nodeId) return node;
  for (const child of node.children) {
    const match = findTreeNode(child, nodeId);
    if (match) return match;
  }
  return null;
};

export const findTreePath = (roots: LibraryTreeNode[], nodeId: string): LibraryTreeNode[] => {
  const pending = roots.map(node => ({ node, path: [node] }));
  while (pending.length) {
    const current = pending.pop()!;
    if (current.node.id === nodeId) return current.path;
    for (const child of current.node.children) pending.push({ node: child, path: [...current.path, child] });
  }
  return [];
};

export const countTreeNodes = (node: LibraryTreeNode): number =>
  1 + node.children.reduce((count, child) => count + countTreeNodes(child), 0);

export const treeMatchesQuery = (node: LibraryTreeNode, query: string): boolean =>
  !query || node.name.toLowerCase().includes(query) || node.children.some((child) => treeMatchesQuery(child, query));

/** Folders merged into one row: follows single visible children while a folder has no sounds of its own. Labelled or pinned folders stay separate. */
export const compactChain = (node: LibraryTreeNode, query: string): LibraryTreeNode[] => {
  const nodes = [node];
  let current = node;
  while (current.directFileCount === 0 && !current.labelColor && !current.pinned) {
    const children = current.children.filter((child) => treeMatchesQuery(child, query));
    if (children.length !== 1) break;
    current = children[0];
    nodes.push(current);
  }
  return nodes;
};
