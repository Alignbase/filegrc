import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createPreparedValidation, validationClockKey } from "../src/prepared-validation.js";

test("prepared validation coalesces work and persists only the current result", async (context) => {
  const directory = await mkdtemp(join(tmpdir(), "filegrc-validation-cache-"));
  context.after(() => rm(directory, { recursive: true, force: true }));
  const loaded = { root: "/fixture", workspace: { timezone: "UTC" }, resources: [] };
  let runs = 0;
  const calculate = async () => ({ ok: true, diagnostics: [], counts: {}, run: ++runs });
  const options = { loaded, revision: "first", clockKey: "day", calculate };
  const start = () => createPreparedValidation({ persist: true, directory });
  const cache = start();
  const first = await Promise.all([cache.prepare(options), cache.prepare(options)]);
  assert.deepEqual(first.map(row => row.run), [1, 1]);
  await cache.save(options, first[0]);
  assert.equal((await start().prepare(options)).run, 1);
  const edited = { ...options, revision: "edit" };
  assert.equal((await cache.prepare(edited)).run, 2);
  assert.equal((await start().prepare(options)).run, 1);
  const finished = await start().prepare(edited);
  assert.equal(finished.run, 3);
  await cache.save(edited, finished);
  assert.equal((await start().prepare(edited)).run, 3);
});

test("clock-dependent validation expires at exact transitions and local midnight", () => {
  const loaded = {
    workspace: { timezone: "America/Chicago" },
    resources: [{ effectiveAt: "2026-12-29T07:00:00Z" }]
  };
  const key = (at) => validationClockKey(loaded, new Date(at));
  assert.notEqual(key("2026-12-29T05:59:59Z"), key("2026-12-29T06:00:00Z"));
  assert.equal(key("2026-12-29T06:00:00Z"), key("2026-12-29T06:59:59Z"));
  assert.notEqual(key("2026-12-29T06:59:59Z"), key("2026-12-29T07:00:00Z"));
});
