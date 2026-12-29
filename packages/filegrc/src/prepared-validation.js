import { createHash, randomUUID } from "node:crypto";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { currentCalendarDate, isRfc3339Timestamp } from "./time.js";

import { installedVersion } from "./runtime-version.js";
const digest = (value) => createHash("sha256").update(JSON.stringify(value)).digest("hex");

// Validation also checks dated approvals and transitions. A saved result is
// reusable only on the same side of each clock boundary in its input.
export function validationClockKey(loaded, now = new Date()) {
  const zones = new Set(["UTC", loaded.workspace?.timezone || "UTC"]);
  let latestBoundary = 0;
  const visit = (value) => {
    if (typeof value === "string" && isRfc3339Timestamp(value)) {
      const instant = Date.parse(value);
      if (instant <= now.getTime()) latestBoundary = Math.max(latestBoundary, instant);
    } else if (value && typeof value === "object") {
      for (const [key, item] of Object.entries(value)) {
        if (key.toLowerCase() === "timezone" && typeof item === "string") zones.add(item);
        visit(item);
      }
    }
  };
  visit(loaded.resources);
  return JSON.stringify([[...zones].sort().map((zone) => {
    try { return [zone, currentCalendarDate(zone, now)]; }
    catch { return [zone, null]; }
  }), latestBoundary]);
}

export function createPreparedValidation({ persist = false, directory = join(process.env.XDG_CACHE_HOME || join(homedir(), ".cache"), "filegrc", "validation") } = {}) {
  const results = new Map();
  const keyFor = ({ loaded, revision, clockKey = validationClockKey(loaded) }) =>
    digest([installedVersion, revision, clockKey, loaded.notifications, loaded.diagnostics]);
  const pathFor = (loaded) => join(directory, digest(loaded.root) + ".json");
  function prepare(input) {
    const key = keyFor(input);
    const previous = results.get(key);
    if (previous) return previous;
    const result = (async () => {
      if (persist) {
        try {
          const saved = JSON.parse(await readFile(pathFor(input.loaded), "utf8"));
          if (saved?.key === key && typeof saved.value?.ok === "boolean" && Array.isArray(saved.value.diagnostics) && saved.value.counts) return saved.value;
        } catch { /* A missing or damaged cache is disposable. */ }
      }
      return input.calculate();
    })().catch((error) => {
      if (results.get(key) === result) results.delete(key);
      throw error;
    });
    results.set(key, result);
    if (results.size > 8) results.delete(results.keys().next().value);
    return result;
  }
  // Call after verifying that the calculated snapshot still matches live inputs.
  async function save(input, value) {
    if (!persist) return;
    const path = pathFor(input.loaded);
    const temporary = path + "." + randomUUID();
    try {
      await mkdir(directory, { recursive: true, mode: 0o700 });
      await writeFile(temporary, JSON.stringify({ key: keyFor(input), value }), { flag: "wx", mode: 0o600 });
      await rename(temporary, path);
    } catch {
      await rm(temporary, { force: true }).catch(() => {});
    }
  }
  return { prepare, save };
}
