import assert from "node:assert/strict";
import test from "node:test";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { makeScheduleContinuityWorkspace, addGovernedDependency } from "./fixtures/schedule-continuity.js";
import { loadWorkspace } from "../src/workspace.js";
import { planObligations, scaffoldObligationOccurrence } from "../src/obligations.js";
import { validateWorkspace } from "../src/validate.js";
import { commitWorkspaceFiles, writeJson } from "./helpers.js";

test("a later valid frozen cutover window cannot erase earlier unrecorded overdue work", async (context) => {
  const root = await mkdtemp(join(tmpdir(), "filegrc-earlier-calendar-debt-"));
  context.after(() => rm(root, { recursive: true, force: true }));
  const f = await makeScheduleContinuityWorkspace(root, { complete: false });
  await addGovernedDependency(f);
  const scaffold = await scaffoldObligationOccurrence(root, {
    obligationId: f.obligation.id, windowStart: "2026-07-05", asOf: "2026-09-02"
  });
  // Retain the exact source contract emitted by the older planner at cutover.
  // The new planner must preserve that row without treating it as proof that
  // the earlier July operating duty or its missed deadline disappeared.
  const later = {
    ...scaffold.record, id: "obligation-occurrence-a-later-frozen-cutover",
    coverage: { kind: "range", startsOn: "2026-09-01", endsOn: "2026-10-01" },
    membershipCutoffAt: "2026-09-01",
    occurrenceKey: `${scaffold.record.programId}:${f.obligation.id}:2026-09-01`
  };
  const path = join(root, "data/obligation-occurrences", `${later.id}.json`);
  await writeJson(path, later);
  await commitWorkspaceFiles(root, "Retain the existing later cutover occurrence");
  const bytes = await readFile(path, "utf8");
  const loaded = await loadWorkspace(root);
  const plan = planObligations(loaded.resources, {
    root, loaded, model: loaded.model, asOf: "2026-09-02", through: "2026-09-02", includeComplete: true
  });
  const earlier = plan.calendarItems.find(({ dueWindowStart }) => dueWindowStart === "2026-07-05");
  assert.ok(earlier, "An independently proved earlier operating cycle must remain visible");
  assert.equal(earlier.status, "overdue");
  assert.equal(earlier.dueWindowEnd, "2026-08-04");
  assert.equal(earlier.overdueOn, "2026-08-05");
  assert.equal(earlier.completionResourceIds.length, 0);
  assert.ok(plan.calendarItems.some(({ occurrenceId, dueWindowStart }) => occurrenceId === later.id && dueWindowStart === "2026-09-01"));
  assert.equal(await readFile(path, "utf8"), bytes);
  const validation = await validateWorkspace(root);
  assert.equal(validation.diagnostics.some(({ code }) => code === "invalid-obligation-occurrence-schedule-binding"), false,
    JSON.stringify(validation.diagnostics));
});
