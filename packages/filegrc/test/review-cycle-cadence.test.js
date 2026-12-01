import assert from "node:assert/strict";
import test from "node:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { makeScheduleContinuityWorkspace, addGovernedDependency } from "./fixtures/schedule-continuity.js";
import { loadWorkspace } from "../src/workspace.js";
import { createResource } from "../src/files.js";
import { planObligations, scaffoldObligationOccurrence, saveObligationOccurrence } from "../src/obligations.js";
import { prepareEvidencePacket } from "../src/evidence-packet.js";
import { validateWorkspace } from "../src/validate.js";
import { commitWorkspaceFiles, writeJson } from "./helpers.js";

test("keep-open cadence changes preserve unrecorded overdue debt without crediting the new cadence", async (context) => {
  const root = await mkdtemp(join(tmpdir(), "filegrc-cadence-debt-"));
  context.after(() => rm(root, { recursive: true, force: true }));
  const f = await makeScheduleContinuityWorkspace(root, { complete: false });
  // Actual work was timely; its owner reconciliation has not yet happened.
  await createResource(root, f.completion);
  await commitWorkspaceFiles(root, "Retain the actual timely inspection");
  const next = await addGovernedDependency(f, { successorRule: true, changedCadence: true });
  const plan = async () => {
    const loaded = await loadWorkspace(root);
    return planObligations(loaded.resources, { loaded, root, model: loaded.model,
      asOf: "2026-09-02", through: "2026-09-02", includeComplete: true }).calendarItems
      .filter(({ obligationId }) => obligationId === f.obligation.id);
  };
  let items = await plan();
  const debt = items.find(({ ruleId }) => ruleId === f.rule.id);
  assert.equal(debt.status, "overdue");
  assert.equal(debt.dueWindowStart, "2026-07-05");
  assert.equal(debt.dueWindowEnd, "2026-08-04");
  assert.equal(debt.overdueOn, "2026-08-05");
  const current = items.find(({ ruleId }) => ruleId === next.rule.id);
  assert.equal(current.status, "due");
  assert.equal(current.dueWindowStart, "2026-09-01");
  assert.equal(current.completionResourceIds.includes(f.completion.id), false);
  const scaffold = await scaffoldObligationOccurrence(root, { obligationId: f.obligation.id,
    windowStart: "2026-07-05", asOf: "2026-09-02" });
  assert.equal(scaffold.record.ruleId, f.rule.id);
  await saveObligationOccurrence(root, { expectedRevision: scaffold.revision, record: {
    ...scaffold.record, status: "reconciled", conclusion: "complete", expectedCount: 1, completedCount: 1,
    reviewedByIds: ["person-example"], reconciledAt: "2026-09-02T15:30:00Z"
  } });
  await commitWorkspaceFiles(root, "Reconcile the original window against actual dated proof");
  const validation = await validateWorkspace(root);
  assert.equal(validation.ok, true, JSON.stringify(validation.diagnostics));
  items = await plan();
  assert.equal(items.find(({ ruleId }) => ruleId === f.rule.id).status, "complete");
  assert.notEqual(items.find(({ ruleId }) => ruleId === next.rule.id).status, "complete");
  const packet = await prepareEvidencePacket(root, { start: "2026-07-01", end: "2026-09-02" });
  const retained = packet.obligations.find(({ ruleId }) => ruleId === f.rule.id);
  assert.equal(retained.status, "complete");
  assert.equal(retained.dueWindowEnd, "2026-08-04");
  assert.notEqual(packet.obligations.find(({ ruleId }) => ruleId === next.rule.id).status, "complete");
});

test("a period starting after cadence cutover still includes the inherited open window", async (context) => {
  const root = await mkdtemp(join(tmpdir(), "filegrc-cadence-overlap-"));
  context.after(() => rm(root, { recursive: true, force: true }));
  const f = await makeScheduleContinuityWorkspace(root, { complete: false, activationAnchor: false });
  const next = await addGovernedDependency(f, { successorRule: true, changedCadence: true });
  const loaded = await loadWorkspace(root);
  const items = planObligations(loaded.resources, { loaded, root, model: loaded.model,
    asOf: "2026-09-02", from: "2026-09-02", through: "2026-09-02", includeComplete: true }).calendarItems;
  const inherited = items.find(({ obligationId, ruleId }) => obligationId === f.obligation.id && ruleId === f.rule.id);
  assert.equal(inherited.dueWindowStart, "2026-07-05");
  assert.equal(inherited.dueWindowEnd, "2027-05-31");
  assert.notEqual(inherited.status, "complete");
  assert.ok(items.some(({ ruleId }) => ruleId === next.rule.id));
  const packet = await prepareEvidencePacket(root, { start: "2026-09-02", end: "2026-09-02" });
  assert.ok(packet.obligations.some(({ ruleId, dueWindowStart }) => ruleId === f.rule.id && dueWindowStart === "2026-07-05"));
});

test("a later snapshot correction preserves debt from an earlier keep-open cadence change", async (context) => {
  const root = await mkdtemp(join(tmpdir(), "filegrc-cadence-correction-"));
  context.after(() => rm(root, { recursive: true, force: true }));
  const f = await makeScheduleContinuityWorkspace(root, { complete: false, activityType: "log-review",
    selector: { resourceType: "system", membershipMode: "as-of", cutoff: "window-start" } });
  const next = await addGovernedDependency(f, { successorRule: true, changedCadence: true });
  const correction = { ...next.rule, id: "obligation-rule-corrected-monthly-snapshot",
    title: "Corrected monthly snapshot observation", supersedesId: next.rule.id,
    cutoverDecision: "correct-open-window", completionCoverage: "point-in-time", approvedOn: "2026-09-20", effectiveAt: "2026-10-01T00:00:00-05:00",
    selector: { ...next.rule.selector, cutoff: "review-date" } };
  await writeJson(join(root, "data/obligation-rules", `${next.rule.id}.json`), { ...next.rule, status: "retired", retiredOn: "2026-10-01" });
  await writeJson(join(root, "data/obligation-rules", `${correction.id}.json`), correction);
  await writeJson(f.obligationPath, { ...next.obligation, activeRuleId: correction.id,
    ruleIds: [...next.obligation.ruleIds, correction.id] });
  await commitWorkspaceFiles(root, "Correct the monthly snapshot criterion without erasing earlier debt");
  const loaded = await loadWorkspace(root);
  const items = planObligations(loaded.resources, { loaded, root, model: loaded.model,
    asOf: "2026-10-02", through: "2026-10-02", includeComplete: true }).calendarItems;
  const debt = items.find(({ obligationId, ruleId }) => obligationId === f.obligation.id && ruleId === f.rule.id);
  assert.ok(debt, "A later correction must not hide the prior keep-open decision");
  assert.equal(debt.status, "overdue");
  assert.equal(debt.dueWindowStart, "2026-07-05");
  assert.equal(debt.overdueOn, "2026-08-05");
  const validation = await validateWorkspace(root);
  assert.equal(validation.ok, true, JSON.stringify(validation.diagnostics));
});


test("a cadence change preserves debt inherited through a compatible predecessor", async (context) => {
  const root = await mkdtemp(join(tmpdir(), "filegrc-inherited-cadence-debt-"));
  context.after(() => rm(root, { recursive: true, force: true }));
  const f = await makeScheduleContinuityWorkspace(root, { complete: false });
  const continuing = await addGovernedDependency(f, { successorRule: true });
  const monthly = { ...continuing.rule, id: "obligation-rule-later-monthly-service-review", supersedesId: continuing.rule.id,
    effectiveAt: "2026-10-01T00:00:00-05:00", recurrence: { ...continuing.rule.recurrence, unit: "month" } };
  await writeJson(join(root, "data/obligation-rules", `${continuing.rule.id}.json`), { ...continuing.rule, status: "retired", retiredOn: "2026-10-01" });
  await writeJson(join(root, "data/obligation-rules", `${monthly.id}.json`), monthly);
  await writeJson(f.obligationPath, { ...continuing.obligation, activeRuleId: monthly.id, ruleIds: [...continuing.obligation.ruleIds, monthly.id] });
  await commitWorkspaceFiles(root, "Adopt the later monthly cadence while retaining unfinished work");
  const loaded = await loadWorkspace(root);
  const items = planObligations(loaded.resources, { loaded, root, model: loaded.model, asOf: "2026-10-02", through: "2026-10-02", includeComplete: true }).calendarItems;
  const debt = items.find(({ ruleId, dueWindowStart }) => ruleId === f.rule.id && dueWindowStart === "2026-07-05");
  assert.ok(debt, "The default query must start from the predecessor's inherited operating origin");
  assert.equal(debt.status, "overdue");
  assert.equal(debt.dueWindowEnd, "2026-08-04");
  assert.equal(debt.overdueOn, "2026-08-05");
  assert.ok(items.some(({ ruleId, dueWindowStart, status }) => ruleId === monthly.id && dueWindowStart === "2026-10-01" && status !== "complete"));
});

for (const actions of ["M", "KM", "CMK", "KMC", "KKMKC"]) test(`compatible successor insertions preserve canonical predecessor debt (${actions})`, async (context) => {
  const root = await mkdtemp(join(tmpdir(), "filegrc-calendar-chain-invariant-"));
  context.after(() => rm(root, { recursive: true, force: true }));
  const f = await makeScheduleContinuityWorkspace(root, { complete: false, activityType: "log-review",
    selector: { resourceType: "system", membershipMode: "as-of", cutoff: "window-start" } });
  await addGovernedDependency(f);
  let prior = f.rule, obligation = f.obligation;
  const beforeDates = ["2026-08-01", "2026-08-15"], afterDates = ["2026-11-01", "2026-11-15"];
  let changed = false, before = 0, after = 0;
  for (const [index, action] of [...actions].entries()) {
    const on = action === "M" ? "2026-10-01" : changed ? afterDates[after++] : beforeDates[before++];
    const next = { ...prior, id: `obligation-rule-invariant-successor-${index}`, status: "active", supersedesId: prior.id,
      cutoverDecision: action === "C" ? "correct-open-window" : "keep-open-window", effectiveAt: `${on}T00:00:00-05:00` };
    delete next.retiredOn;
    if (action === "M") { next.recurrence = { ...prior.recurrence, unit: "month" }; changed = true; }
    if (action === "C") { next.completionCoverage = "point-in-time"; next.selector = { ...prior.selector, cutoff: "review-date" }; }
    await writeJson(join(root, "data/obligation-rules", `${prior.id}.json`), { ...prior, status: "retired", retiredOn: on });
    await writeJson(join(root, "data/obligation-rules", `${next.id}.json`), next);
    obligation = { ...obligation, activeRuleId: next.id, ruleIds: [...obligation.ruleIds, next.id] };
    await writeJson(f.obligationPath, obligation);
    await commitWorkspaceFiles(root, "Retain the reviewed successor chain and prior work");
    prior = next;
  }
  const loaded = await loadWorkspace(root);
  const items = planObligations(loaded.resources, { loaded, root, model: loaded.model, asOf: "2026-11-20", through: "2026-11-20", includeComplete: true }).calendarItems;
  const original = items.filter(({ ruleId }) => ruleId === f.rule.id).map(({ dueWindowStart, dueWindowEnd, overdueOn, status, completionResourceIds }) => ({ dueWindowStart, dueWindowEnd, overdueOn, status, completionResourceIds }));
  assert.deepEqual(original, [{ dueWindowStart: "2026-07-05", dueWindowEnd: "2026-08-04", overdueOn: "2026-08-05", status: "overdue", completionResourceIds: [] }]);
  assert.ok(items.some(({ ruleId, dueWindowStart, status }) => ruleId !== f.rule.id && dueWindowStart >= "2026-10-01" && status !== "complete"), "The genuine monthly cadence remains separate and incomplete");
  assert.equal((await validateWorkspace(root)).ok, true);
});
