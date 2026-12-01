import assert from "node:assert/strict";
import test from "node:test";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { makeScheduleContinuityWorkspace, addGovernedDependency } from "./fixtures/schedule-continuity.js";
import { loadWorkspace } from "../src/workspace.js";
import { planObligations, completeObligationOccurrence, scaffoldObligationOccurrence, saveObligationOccurrence } from "../src/obligations.js";
import { contentRevision, createResource } from "../src/files.js";
import { prepareEvidencePacket } from "../src/evidence-packet.js";
import { validateWorkspace } from "../src/validate.js";
import { commitWorkspaceFiles, writeJson } from "./helpers.js";

async function fixture(context, options) {
  const root = await mkdtemp(join(tmpdir(), "filegrc-cycle-continuity-"));
  context.after(() => rm(root, { recursive: true, force: true }));
  return makeScheduleContinuityWorkspace(root, options);
}
async function items(f, options = {}) {
  const loaded = await loadWorkspace(f.root);
  return planObligations(loaded.resources, { loaded, root: f.root, model: loaded.model, asOf: "2026-09-02", through: "2026-09-02", includeComplete: true, ...options }).calendarItems;
}

for (const successorRule of [false, true]) test(`a later dependency preserves the actual completed ${successorRule ? "successor-rule" : "same-rule"} cycle`, async (context) => {
  const f = await fixture(context);
  const entry = (await loadWorkspace(f.root)).entries.find(({ record }) => record.id === f.occurrence.id);
  const bytes = await readFile(entry.path, "utf8");
  await addGovernedDependency(f, { successorRule, reordered: true, expandScope: true });
  const current = (await items(f)).filter(({ obligationId }) => obligationId === f.obligation.id);
  assert.equal(current.length, 1);
  assert.equal(current[0].status, "complete");
  assert.equal(current[0].ruleId, f.rule.id);
  assert.equal(current[0].dueWindowStart, "2026-07-05");
  assert.equal(current[0].dueWindowEnd, "2026-08-04");
  assert.deepEqual(current[0].expectedMemberIds, ["system-example"], "The old review never claims the added asset was reviewed");
  assert.match(current[0].continuityNotice, /recorded population/);
  assert.equal(await readFile(entry.path, "utf8"), bytes);
  const future = (await items(f, { asOf: "2027-07-06", through: "2027-07-06" })).find(({ dueWindowStart }) => dueWindowStart === "2027-07-05");
  assert.ok(future);
  assert.notEqual(future.status, "complete");
  assert.deepEqual(new Set(future.expectedMemberIds), new Set(["system-example", "asset-example"]));
  const validation = await validateWorkspace(f.root);
  assert.equal(validation.diagnostics.some(({ code }) => code === "invalid-obligation-occurrence-schedule-binding"), false);
});

test("unfinished annual work keeps its original overdue window across a compatible cutover", async (context) => {
  const f = await fixture(context, { complete: false });
  await createResource(f.root, f.completion);
  await commitWorkspaceFiles(f.root, "Retain actual timely work before the later cutover");
  await addGovernedDependency(f, { successorRule: true });
  const current = (await items(f)).filter(({ obligationId }) => obligationId === f.obligation.id);
  assert.equal(current.length, 1);
  assert.equal(current[0].status, "overdue");
  assert.equal(current[0].ruleId, f.rule.id);
  assert.equal(current[0].dueWindowStart, "2026-07-05");
  assert.equal(current[0].overdueOn, "2026-08-05");
  const scaffold = await scaffoldObligationOccurrence(f.root, { obligationId: f.obligation.id, windowStart: "2026-07-05", asOf: "2026-09-02" });
  const record = { ...scaffold.record, status: "reconciled", conclusion: "complete", expectedCount: 1, completedCount: 1,
    reviewedByIds: ["person-example"], reconciledAt: "2026-09-02T15:30:00Z" };
  const result = await saveObligationOccurrence(f.root, { record, expectedRevision: scaffold.revision });
  await commitWorkspaceFiles(f.root, "Record the actual earlier completion without moving its calendar");
  assert.equal(result.record.ruleId, f.rule.id);
  const packet = await prepareEvidencePacket(f.root, { start: "2026-07-01", end: "2026-09-02" });
  assert.ok(packet.records.some(({ id }) => id === result.record.id));
  const validation = await validateWorkspace(f.root);
  assert.equal(validation.diagnostics.some(({ code }) => code === "invalid-obligation-occurrence-schedule-binding"), false, JSON.stringify(validation.diagnostics));
});

test("native work in an inherited open yearly window remains valid after commit and reload", async (context) => {
  const f = await fixture(context, { complete: false, activationAnchor: false });
  await addGovernedDependency(f, { successorRule: true });
  const current = { ...f.completion, id: "control-activity-later-service-review", completedAt: "2026-09-02T15:30:00Z", reviewedOn: "2026-09-02" };
  const result = await completeObligationOccurrence(f.root, { obligationId: f.obligation.id, record: current,
    expectedRevision: contentRevision(await readFile(f.obligationPath, "utf8")) });
  await commitWorkspaceFiles(f.root, "Record actual work in the inherited open window");
  assert.equal(result.linked.ruleId, f.rule.id);
  assert.equal(result.linked.coverage.startsOn, "2026-07-05");
  const validation = await validateWorkspace(f.root);
  assert.equal(validation.diagnostics.some(({ code }) => code === "invalid-obligation-occurrence-schedule-binding"), false, JSON.stringify(validation.diagnostics));
  assert.equal((await items(f)).find(({ occurrenceId }) => occurrenceId === result.linked.id).status, "complete");
  const packet = await prepareEvidencePacket(f.root, { start: "2026-07-01", end: "2026-09-02" });
  assert.ok(packet.records.some(({ id }) => id === result.linked.id));
});

test("a materially changed cadence cannot inherit the old completion or clock", async (context) => {
  const f = await fixture(context);
  const next = await addGovernedDependency(f, { successorRule: true, changedCadence: true });
  const current = await items(f);
  assert.ok(current.some(({ occurrenceId, status }) => occurrenceId === f.occurrence.id && status === "complete"));
  const added = current.find(({ ruleId }) => ruleId === next.rule.id);
  assert.equal(added.dueWindowStart, "2026-09-01");
  assert.notEqual(added.status, "complete");
  assert.equal(added.completionResourceIds.includes(f.completion.id), false);
});


test("late performance cannot make the inherited missed window timely", async (context) => {
  const f = await fixture(context, { complete: false });
  await addGovernedDependency(f, { successorRule: true });
  const late = { ...f.completion, completedAt: "2026-09-02T15:30:00Z", reviewedOn: "2026-09-02" };
  await assert.rejects(completeObligationOccurrence(f.root, { obligationId: f.obligation.id,
    windowStart: "2026-07-05", record: late,
    expectedRevision: contentRevision(await readFile(f.obligationPath, "utf8")) }));
  const original = (await items(f)).find(({ dueWindowStart }) => dueWindowStart === "2026-07-05");
  assert.equal(original.status, "overdue");
  assert.equal(original.dueWindowEnd, "2026-08-04");
  const scaffold = await scaffoldObligationOccurrence(f.root, { obligationId: f.obligation.id, windowStart: "2026-07-05", asOf: "2026-09-02" });
  const record = { ...scaffold.record, status: "reconciled", conclusion: "incomplete", expectedCount: 1, completedCount: 0,
    reviewedByIds: ["person-example"], reconciledAt: "2026-09-02T15:30:00Z" };
  await saveObligationOccurrence(f.root, { record, expectedRevision: scaffold.revision });
  await commitWorkspaceFiles(f.root, "Record the actual missed operating window without resetting its deadline");
  const missed = (await items(f)).find(({ occurrenceId }) => occurrenceId === record.id);
  assert.equal(missed.status, "overdue");
  assert.equal(missed.operatingResult, "incomplete");
  assert.match(missed.continuityNotice, /recorded cycle/);
  assert.equal((await validateWorkspace(f.root)).ok, true);
  const packet = await prepareEvidencePacket(f.root, { start: "2026-07-01", end: "2026-09-02" });
  assert.ok(packet.records.some(({ id }) => id === record.id));
});


test("a genuinely new quarterly duty starts at its own activation and receives no annual proof", async (context) => {
  const f = await fixture(context);
  await addGovernedDependency(f);
  const next = { ...f.obligation, id: "obligation-new-quarterly-duty", title: "New quarterly service duty", activeRuleId: "obligation-rule-new-quarterly-duty", ruleIds: ["obligation-rule-new-quarterly-duty"], completionResourceIds: [] };
  const rule = { ...f.rule, id: next.activeRuleId, obligationId: next.id, effectiveAt: "2026-09-01T00:00:00-05:00", recurrence: { mode: "calendar", unit: "month", interval: 3, anchorMode: "activation", anchorDate: "2026-09-01" } };
  delete rule.window;
  await writeJson(join(f.root, "data/obligations", `${next.id}.json`), next);
  await writeJson(join(f.root, "data/obligation-rules", `${rule.id}.json`), rule);
  await commitWorkspaceFiles(f.root, "Adopt a genuinely new quarterly duty");
  const work = (await items(f)).filter(({ obligationId }) => obligationId === next.id);
  assert.equal(work.length, 1);
  assert.equal(work[0].dueWindowStart, "2026-09-01");
  assert.equal(work[0].dueWindowEnd, "2026-11-30");
  assert.notEqual(work[0].status, "complete");
  assert.deepEqual(work[0].completionResourceIds, []);
  const loaded = await loadWorkspace(f.root);
  const reversed = { ...loaded, resources: [...loaded.resources].reverse() };
  const reordered = planObligations(reversed.resources, { loaded: reversed, root: f.root, model: loaded.model, asOf: "2026-09-02", through: "2026-09-02", includeComplete: true }).calendarItems;
  assert.deepEqual(reordered.map(({ key, dueWindowStart, dueWindowEnd, status }) => ({ key, dueWindowStart, dueWindowEnd, status })).sort((a,b) => a.key.localeCompare(b.key)),
    (await items(f)).map(({ key, dueWindowStart, dueWindowEnd, status }) => ({ key, dueWindowStart, dueWindowEnd, status })).sort((a,b) => a.key.localeCompare(b.key)));
});


test("making the default fixed anchor explicit cannot reopen a completed cycle", async (context) => {
  const f = await fixture(context, { activationAnchor: false });
  await addGovernedDependency(f, { successorRule: true, recurrenceOverride: { anchorMode: "fixed" } });
  const work = (await items(f)).filter(({ obligationId }) => obligationId === f.obligation.id);
  assert.equal(work.length, 1);
  assert.equal(work[0].status, "complete");
  assert.equal(work[0].ruleId, f.rule.id);
  assert.equal(work[0].dueWindowStart, "2026-07-05");
  assert.equal(work[0].dueWindowEnd, "2027-05-31");
  assert.equal((await validateWorkspace(f.root)).ok, true);
});

test("a genuinely changed fixed calendar anchor receives no prior completion credit", async (context) => {
  const f = await fixture(context, { activationAnchor: false });
  const next = await addGovernedDependency(f, { successorRule: true, recurrenceOverride: { anchorMode: "fixed", anchorDate: "2026-10-01" } });
  const work = await items(f, { asOf: "2026-10-02", through: "2026-10-02" });
  const current = work.find(({ ruleId }) => ruleId === next.rule.id);
  assert.ok(current);
  assert.equal(current.dueWindowStart, "2026-10-01");
  assert.notEqual(current.status, "complete");
  assert.equal(current.completionResourceIds.includes(f.completion.id), false);
});


test("omitting the zero calendar start offset cannot reopen a completed cycle", async (context) => {
  const f = await fixture(context);
  await addGovernedDependency(f, { successorRule: true, windowOverride: { startsAfter: undefined } });
  const work = (await items(f)).filter(({ obligationId }) => obligationId === f.obligation.id);
  assert.equal(work.length, 1);
  assert.equal(work[0].status, "complete");
  assert.equal(work[0].ruleId, f.rule.id);
  assert.equal(work[0].dueWindowStart, "2026-07-05");
  assert.equal(work[0].dueWindowEnd, "2026-08-04");
  assert.equal((await validateWorkspace(f.root)).ok, true);
});

test("a genuinely changed allowed window receives no prior completion credit", async (context) => {
  const f = await fixture(context);
  const next = await addGovernedDependency(f, { successorRule: true, windowOverride: { dueAfter: 15 } });
  const current = (await items(f)).find(({ ruleId }) => ruleId === next.rule.id);
  assert.ok(current);
  assert.equal(current.dueWindowStart, "2026-09-01");
  assert.equal(current.dueWindowEnd, "2026-09-16");
  assert.notEqual(current.status, "complete");
  assert.equal(current.completionResourceIds.includes(f.completion.id), false);
});
