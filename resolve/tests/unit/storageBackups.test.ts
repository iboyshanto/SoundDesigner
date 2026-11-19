import { expect, test } from "bun:test";
import { BACKUP_INTERVAL_MS, MAX_BACKUP_BYTES, backupDue, expiredBackups, manifestBackups } from "../../../src/js/platform/storageBackups";

test("orders only recognized manifest backups by timestamp", () => {
  expect(manifestBackups(["notes.json", "sounddesigner-9-1.json", "sounddesigner-10-2.json", "../sounddesigner-99-1.json"]))
    .toEqual(["sounddesigner-10-2.json", "sounddesigner-9-1.json"]);
});

test("uses the shared filename timestamp, including across restarts", () => {
  const names = ["sounddesigner-1000-1.json"];
  expect(backupDue([], 1000)).toBe(true);
  expect(backupDue(names, 1000 + BACKUP_INTERVAL_MS - 1)).toBe(false);
  expect(backupDue(names, 1000 + BACKUP_INTERVAL_MS)).toBe(true);
});

test("bounds both count and bytes while keeping one oversized recovery copy", () => {
  const files = Array.from({ length: 12 }, (_, index) => ({ name: `sounddesigner-${100 + index}-1.json`, size: 1 }));
  expect(expiredBackups(files)).toEqual(["sounddesigner-101-1.json", "sounddesigner-100-1.json"]);
  expect(expiredBackups(files.map((file) => ({ ...file, size: MAX_BACKUP_BYTES / 2 })))).toHaveLength(10);
  expect(expiredBackups(files.map((file) => ({ ...file, size: MAX_BACKUP_BYTES + 1 })))).toHaveLength(11);
});
