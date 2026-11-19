export const BACKUP_INTERVAL_MS = 15 * 60 * 1000;
export const MAX_BACKUPS = 10;
export const MAX_BACKUP_BYTES = 100 * 1024 * 1024;

export const manifestBackups = (names: string[]): string[] => names
  .filter((name) => /^sounddesigner-\d+-\d+\.json$/.test(name))
  .sort((a, b) => backupTime(b) - backupTime(a) || b.localeCompare(a));

const backupTime = (name: string): number => Number(name.split("-")[1]);

export const backupDue = (names: string[], now: number): boolean => {
  const newest = manifestBackups(names)[0];
  return !newest || now - backupTime(newest) >= BACKUP_INTERVAL_MS;
};

export const expiredBackups = (files: { name: string; size: number }[]): string[] => {
  const sizes = new Map(files.map((file) => [file.name, file.size]));
  let bytes = 0;
  return manifestBackups(files.map((file) => file.name)).filter((name, index) => {
    bytes += sizes.get(name)!;
    // Keep one recovery copy even when a single manifest exceeds the size budget.
    return index > 0 && (index >= MAX_BACKUPS || bytes > MAX_BACKUP_BYTES);
  });
};
