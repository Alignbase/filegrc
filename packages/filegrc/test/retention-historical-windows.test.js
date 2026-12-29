import assert from "node:assert/strict";
import test from "node:test";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { makeRetentionHistoricalWindowWorkspace } from "./fixtures/retention-historical-windows.js";
import { writeJson, commitWorkspaceFiles } from "./helpers.js";
import { loadWorkspace } from "../src/workspace.js";
import { applyCollectionReview, scaffoldCollectionReview, assessCollectionReview, retentionScheduleIsAuthoritative } from "../src/collection-review.js";
import { planObligations } from "../src/obligations.js";
import { operatingRetentionScheduleWorkspace } from "../src/retention-schedule-approval.js";
import { historicalOccurrenceScheduleBindingMatches, validateWorkspace } from "../src/validate.js";
import { addCalendarDays } from "../src/recurrence.js";

async function fixture(context) {
  const root = await mkdtemp(join(tmpdir(), "filegrc-retention-historical-window-"));
  context.after(() => rm(root, { recursive: true, force: true }));
  return makeRetentionHistoricalWindowWorkspace(root);
}

test("native retention reapproval preserves committed partial calendar work without duplicate cycles", async (context) => {
  const f = await fixture(context);
  let loaded = await loadWorkspace(f.root);
  const occurrenceEntry = loaded.entries.find(({ record }) => record.id === f.occurrence.id);
  const original = await readFile(occurrenceEntry.path, "utf8");
  assert.equal(f.occurrence.coverage.startsOn, f.today);
  const scaffold = await scaffoldCollectionReview(f.root, { resourceType: "retention-schedule-item" });
  await applyCollectionReview(f.root, { ...scaffold, reviewedByIds: ["person-independent-approver-example"], reviewedOn: f.today,
    rationale: "Independently reviewed the complete updated retention schedule.", confirmed: true });
  loaded = await loadWorkspace(f.root);
  assert.equal(await readFile(occurrenceEntry.path, "utf8"), original);
  assert.equal(assessCollectionReview(loaded, "retention-schedule-item").complete, true);
  const schedule = loaded.resources.find(({ id }) => id === f.scheduleId);
  assert.equal(schedule.status, "approved");
  assert.equal(schedule.activatedOn, undefined, "Approval must not activate the proposed edition");
  assert.equal(retentionScheduleIsAuthoritative(loaded, loaded.resources.find(({ type }) => type === "program")), true,
    "The prior independently approved schedule remains authoritative until cutover");
  const operatingRow = operatingRetentionScheduleWorkspace(loaded).resources.find(({ type }) => type === "retention-schedule-item");
  assert.notEqual(operatingRow.retentionPeriod.amount, 4, "Historical completion cannot make the proposed period operative");
  const validation = await validateWorkspace(f.root);
  assert.equal(validation.ok, true, JSON.stringify(validation.diagnostics));
  const items = planObligations(loaded.resources, { loaded, model: loaded.model, asOf: f.today, through: f.today, includeComplete: true })
    .calendarItems.filter(({ obligationId }) => obligationId === f.obligation.id);
  assert.deepEqual(items.map(({ occurrenceKey }) => occurrenceKey), [f.occurrence.occurrenceKey]);
  assert.equal(items[0].dueWindowStart, f.today);
  for (const change of [
    { coverage: { ...f.occurrence.coverage, startsOn: addCalendarDays(f.today, -1) } },
    { ownerIds: ["person-independent-approver-example"] },
    { membershipCutoffAt: addCalendarDays(f.today, -1) },
    { requiredCoverage: { kind: "range", startsOn: f.today, endsOn: f.today } },
    { populationSourceRevision: "a".repeat(40) },
    { ruleId: "obligation-rule-fabricated" }
  ]) assert.equal(historicalOccurrenceScheduleBindingMatches(loaded, { ...f.occurrence, ...change }), false);
  assert.equal(historicalOccurrenceScheduleBindingMatches(loaded, { ...f.occurrence, id: "obligation-occurrence-fabricated" }), false);
});

test("committing a fabricated partial window cannot grant it historical authority", async (context) => {
  const f = await fixture(context);
  let loaded = await loadWorkspace(f.root);
  const fake = { ...f.occurrence, id: "obligation-occurrence-fabricated", coverage: {
    ...f.occurrence.coverage, startsOn: addCalendarDays(f.today, -1)
  }, membershipCutoffAt: addCalendarDays(f.today, -1),
    occurrenceKey: `${f.occurrence.programId}:${f.obligation.id}:${addCalendarDays(f.today, -1)}` };
  await writeJson(join(f.root, "data/obligation-occurrences", `${fake.id}.json`), fake);
  await commitWorkspaceFiles(f.root, "Retain an intentionally invalid test window");
  loaded = await loadWorkspace(f.root);
  assert.equal(historicalOccurrenceScheduleBindingMatches(loaded, fake), false);
  const validation = await validateWorkspace(f.root);
  assert.ok(validation.diagnostics.some(({ code, path }) => code === "invalid-obligation-occurrence-schedule-binding" && path.endsWith(`${fake.id}.json`)));
  const items = planObligations(loaded.resources, { loaded, model: loaded.model, asOf: f.today, through: f.today, includeComplete: true }).calendarItems;
  assert.ok(items.some(({ occurrenceKey }) => occurrenceKey === f.occurrence.occurrenceKey));
});
