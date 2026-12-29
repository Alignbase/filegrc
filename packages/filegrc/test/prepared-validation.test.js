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
  const prepare = start();
  assert.deepEqual((await Promise.all([prepare(options), prepare(options)])).map(row => row.run), [1, 1]);
  assert.equal((await start()(options)).run, 1);
  assert.equal((await prepare({ ...options, revision: "edit", isCurrent: () => false })).run, 2);
  assert.equal((await start()(options)).run, 1);
  assert.equal((await start()({ ...options, revision: "edit" })).run, 3);
  assert.equal((await start()({ ...options, revision: "edit" })).run, 3);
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
