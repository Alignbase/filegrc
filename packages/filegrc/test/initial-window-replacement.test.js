import assert from "node:assert/strict";
import test from "node:test";
import { mkdtemp, rm, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { makeScheduleContinuityWorkspace } from "./fixtures/schedule-continuity.js";
import { commitWorkspaceFiles, writeJson, executeCli } from "./helpers.js";
import { markdownEntries } from "../src/resource-markdown.js";
import { contentRevision, updateResource } from "../src/files.js";
import { prepareEvidencePacket } from "../src/evidence-packet.js";
import { assessRuntimeCompatibility } from "../src/runtime-version.js";
import { serveWorkspace } from "../src/server.js";
import { runCli } from "../src/cli.js";
import { loadWorkspace } from "../src/workspace.js";
import { validateWorkspace } from "../src/validate.js";
import { scaffoldObligationRuleActivation, activateObligationRule, planObligationRuleActivation, planObligations, completeObligationOccurrence, scaffoldObligationOccurrence, saveObligationOccurrence } from "../src/obligations.js";

async function successor(f, prior, id, on, cutoverDecision, options = {}) {
  const record = { ...prior, id, title: "Reviewed calendar alignment", status: "proposed", rationale: "Retain the actual initial operating start and end its review before regular calendar quarters begin.",
    recurrence: { mode: "calendar", unit: "month", interval: 3, anchorDate: "2026-10-01", anchorMode: "fixed" } };
  Object.assign(record, options.recordPatch);
  for (const key of ["approvedByIds", "approvedOn", "effectiveAt", "retiredOn", "supersedesId", "cutoverDecision"]) delete record[key];
  await writeJson(join(f.root, "data/obligation-rules", `${id}.json`), record);
  await commitWorkspaceFiles(f.root, "Prepare the actual calendar successor for owner review");
  const now = `${on}T15:00:00Z`, effectiveAt = `${on}T15:05:00Z`;
  const scaffold = await scaffoldObligationRuleActivation(f.root, { ruleId: id, now, effectiveAt });
  const payload = { ...scaffold.payload, ruleId: id, now, effectiveAt, cutoverDecision,
    approvedByIds: options.approvedByIds || ["person-example"], confirmedRevision: scaffold.review.revision };
  if (options.apply === false) return { record, scaffold, payload };
  const result = await activateObligationRule(f.root, payload);
  await commitWorkspaceFiles(f.root, "Record the actual owner schedule decision without rewriting its predecessor");
  return { record: (await loadWorkspace(f.root)).resources.find(record => record.id === id), result, scaffold };
}

test("native initial replacement retains the proven bridge and regular nonoverlapping quarters", async context => {
  const root = await mkdtemp(join(tmpdir(), "filegrc-initial-window-"));
  context.after(() => rm(root, { recursive: true, force: true }));
  const f = await makeScheduleContinuityWorkspace(root, { complete: false, ruleOverride: { recurrence: { mode: "calendar", unit: "month", interval: 3, anchorDate: "2026-07-01", anchorMode: "activation" }, window: undefined } });
  await writeJson(join(root, "package.json"), { private: true, dependencies: { filegrc: "^0.23.0" } });
  await writeJson(join(root, "package-lock.json"), { lockfileVersion: 3, packages: { "": { dependencies: { filegrc: "^0.23.0" } }, "node_modules/filegrc": { version: "0.23.0" } } });
  await commitWorkspaceFiles(root, "Adopt the supported initial-window reader before new source");
  const prior = await successor(f, f.rule, "obligation-rule-calendar-quarter", "2026-08-20", "keep-open-window");
  const corrected = await successor(f, prior.record, "obligation-rule-corrected-initial-window", "2026-08-21", "replace-initial-window");
  assert.deepEqual(corrected.scaffold.review.initialWindowReplacement.issues, []);
  assert.equal(corrected.scaffold.review.initialWindowReplacement.window.dueWindowStart, "2026-07-05");
  const validation = await validateWorkspace(root);
  assert.equal(validation.ok, true, JSON.stringify(validation.diagnostics));
  const loaded = await loadWorkspace(root);
  const plan = planObligations(loaded.resources, { loaded, root, model: loaded.model, asOf: "2026-08-22", through: "2027-04-01", includeComplete: true });
  assert.deepEqual(plan.calendarItems.filter(item => item.obligationId === f.obligation.id).map(({ dueWindowStart, dueWindowEnd }) => [dueWindowStart, dueWindowEnd]), [
    ["2026-07-05", "2026-09-30"], ["2026-10-01", "2026-12-31"], ["2027-01-01", "2027-03-31"], ["2027-04-01", "2027-06-30"]
  ]);
  const completed = await completeObligationOccurrence(root, { obligationId: f.obligation.id,
    expectedRevision: contentRevision(await readFile(f.obligationPath, "utf8")),
    record: { ...f.completion, completedAt: "2026-09-15T15:30:00Z", reviewedOn: "2026-09-15" } });
  assert.equal(completed.linked.ruleId, corrected.record.id);
  assert.deepEqual(completed.linked.coverage, { kind: "range", startsOn: "2026-07-05", endsOn: "2026-09-30" });
  await commitWorkspaceFiles(root, "Retain actual work in the authorized initial bridge");
  assert.equal((await validateWorkspace(root)).ok, true);
  const packet = await prepareEvidencePacket(root, { start: "2026-07-05", end: "2026-12-31" });
  assert.ok(packet.obligations.some(item => item.ruleId === corrected.record.id && item.dueWindowStart === "2026-07-05" && item.status === "complete"));
});


async function initialFixture(context, options = {}) {
  const root = await mkdtemp(join(tmpdir(), "filegrc-initial-guard-"));
  context.after(() => rm(root, { recursive: true, force: true }));
  const f = await makeScheduleContinuityWorkspace(root, { complete: false, activateAfterLegacy: true, ...options,
    ruleOverride: { recurrence: { mode: "calendar", unit: "month", interval: 3, anchorDate: "2026-07-01", anchorMode: "activation" }, window: undefined, ...options.ruleOverride } });
  await writeJson(join(root, "package.json"), { private: true, dependencies: { filegrc: "^0.23.0" } });
  await writeJson(join(root, "package-lock.json"), { lockfileVersion: 3, packages: { "": { dependencies: { filegrc: "^0.23.0" } }, "node_modules/filegrc": { version: "0.23.0" } } });
  await commitWorkspaceFiles(root, "Adopt the reader before reviewing an initial replacement");
  const prior = await successor(f, f.rule, "obligation-rule-calendar-quarter", "2026-08-20", "keep-open-window");
  return { ...f, prior };
}

for (const [name, options, pattern] of [
  ["unauthorized reviewer", { approvedByIds: ["person-independent-approver-example"] }, /owner/i],
  ["past calendar anchor", { recordPatch: { recurrence: { mode: "calendar", unit: "month", interval: 3, anchorDate: "2026-08-01", anchorMode: "fixed" } } }, /after the actual cutover date/],
  ["deadline extension", { recordPatch: { recurrence: { mode: "calendar", unit: "month", interval: 3, anchorDate: "2027-01-01", anchorMode: "fixed" } } }, /postpone/],
  ["material cadence change", { recordPatch: { recurrence: { mode: "calendar", unit: "month", interval: 1, anchorDate: "2026-10-01", anchorMode: "fixed" } } }, /same cadence/]
]) test(`initial replacement rejects ${name}`, async context => {
  const f = await initialFixture(context);
  const proposal = await successor(f, f.prior.record, "obligation-rule-invalid-initial-replacement", "2026-08-21", "replace-initial-window", { ...options, apply: false });
  await assert.rejects(planObligationRuleActivation(f.root, proposal.payload), pattern);
  await assert.rejects(activateObligationRule(f.root, proposal.payload), pattern);
  assert.equal((await loadWorkspace(f.root)).resources.find(record => record.id === proposal.record.id).status, "proposed");
});

test("initial replacement rejects a saved open occurrence without altering it", async context => {
  const f = await initialFixture(context);
  const scaffold = await scaffoldObligationOccurrence(f.root, { obligationId: f.obligation.id, windowStart: "2026-07-05", asOf: "2026-08-21" });
  await saveObligationOccurrence(f.root, { record: scaffold.record, expectedRevision: scaffold.revision });
  await commitWorkspaceFiles(f.root, "Retain the recorded initial population");
  const entry = (await loadWorkspace(f.root)).entries.find(({ record }) => record.id === scaffold.record.id);
  const bytes = await readFile(entry.path, "utf8");
  const proposal = await successor(f, f.prior.record, "obligation-rule-no-recorded-work-erasure", "2026-08-21", "replace-initial-window", { apply: false });
  await assert.rejects(activateObligationRule(f.root, proposal.payload), /unmaterialized/);
  assert.equal(await readFile(entry.path, "utf8"), bytes);
});

test("default point-review and an unscoped custom activity retain their requirements", async context => {
  const f = await initialFixture(context, { activityType: "custom", obligationOverride: { scopeResourceIds: [], customActivity: { title: "Quarterly service readiness review", completionResourceTypes: ["control-activity"] } }, ruleOverride: { preparationPurpose: "applicability-review" } });
  const before = (await loadWorkspace(f.root)).resources.find(record => record.id === f.obligation.id);
  const corrected = await successor(f, f.prior.record, "obligation-rule-custom-initial-window", "2026-08-21", "replace-initial-window");
  assert.equal(corrected.record.preparationPurpose, "applicability-review");
  assert.equal(Object.hasOwn(corrected.record, "completionCoverage"), Object.hasOwn(f.prior.record, "completionCoverage"));
  const after = (await loadWorkspace(f.root)).resources.find(record => record.id === f.obligation.id);
  assert.deepEqual(after.customActivity, before.customActivity);
  assert.deepEqual(after.scopeResourceIds, []);
  const validation = await validateWorkspace(f.root);
  assert.equal(validation.ok, true, JSON.stringify(validation.diagnostics));
});

test("older runtime rejects the newly adopted reader line", () => {
  assert.equal(assessRuntimeCompatibility("0.22.2", "0.23.0", { dataModelVersion: "13" }).reason, "unsupported-compatibility-line");
  assert.equal(assessRuntimeCompatibility("0.23.0", "0.22.2", { dataModelVersion: "13" }).compatible, true);
});


test("whole-period duties cannot be shortened through an initial replacement", async context => {
  const f = await initialFixture(context, { ruleOverride: { completionCoverage: "whole-period", window: { precision: "date", startsAfter: 0, dueAfter: 120 } } });
  const proposal = await successor(f, f.prior.record, "obligation-rule-no-period-waiver", "2026-08-21", "replace-initial-window", { apply: false });
  await assert.rejects(planObligationRuleActivation(f.root, proposal.payload), /whole-period/);
});

test("an overdue initial duty retains its original missed deadline", async context => {
  const f = await initialFixture(context);
  const proposal = await successor(f, f.prior.record, "obligation-rule-no-overdue-reset", "2026-10-06", "replace-initial-window", { apply: false,
    recordPatch: { recurrence: { mode: "calendar", unit: "month", interval: 3, anchorDate: "2027-01-01", anchorMode: "fixed" } } });
  await assert.rejects(planObligationRuleActivation(f.root, proposal.payload), /still-open initial window/);
  const loaded = await loadWorkspace(f.root);
  const plan = planObligations(loaded.resources, { loaded, root: f.root, model: loaded.model, asOf: "2026-10-06", through: "2026-10-06" });
  const original = plan.calendarItems.find(item => item.ruleId === f.rule.id);
  assert.equal(original.status, "overdue");
  assert.equal(original.overdueOn, "2026-10-05");
});

test("completed predecessor work remains byte-for-byte intact after rejection", async context => {
  const f = await initialFixture(context);
  const completed = await completeObligationOccurrence(f.root, { obligationId: f.obligation.id,
    expectedRevision: contentRevision(await readFile(f.obligationPath, "utf8")), record: f.completion });
  await commitWorkspaceFiles(f.root, "Retain the actually completed initial review");
  const entry = (await loadWorkspace(f.root)).entries.find(({ record }) => record.id === completed.linked.id);
  const before = await readFile(entry.path, "utf8");
  const proposal = await successor(f, f.prior.record, "obligation-rule-no-completed-work-erasure", "2026-08-21", "replace-initial-window", { apply: false });
  await assert.rejects(activateObligationRule(f.root, proposal.payload), /unmaterialized|Recorded completion/);
  assert.equal(await readFile(entry.path, "utf8"), before);
});

test("changed initial duty scope cannot borrow its former operating origin", async context => {
  const f = await initialFixture(context);
  const loaded = await loadWorkspace(f.root), entry = loaded.entries.find(({ record }) => record.id === f.obligation.id);
  await updateResource(f.root, "obligation", entry.record.id, { ...entry.record, scopeResourceIds: ["system-example", "asset-example"] }, { expectedRevision: contentRevision(entry.source) });
  await commitWorkspaceFiles(f.root, "Record the actual changed service-review scope");
  const proposal = await successor(f, f.prior.record, "obligation-rule-no-scope-waiver", "2026-08-21", "replace-initial-window", { apply: false });
  await assert.rejects(planObligationRuleActivation(f.root, proposal.payload), /scope or custom requirements changed/);
});

test("replacements require reader adoption before new source", async context => {
  const f = await initialFixture(context);
  await writeJson(join(f.root, "package.json"), { private: true, dependencies: { filegrc: "^0.22.2" } });
  await writeJson(join(f.root, "package-lock.json"), { lockfileVersion: 3, packages: { "": { dependencies: { filegrc: "^0.22.2" } }, "node_modules/filegrc": { version: "0.22.2" } } });
  await commitWorkspaceFiles(f.root, "Retain the unchanged older supported reader pin");
  const proposal = await successor(f, f.prior.record, "obligation-rule-needs-new-reader", "2026-08-21", "replace-initial-window", { apply: false });
  await assert.rejects(planObligationRuleActivation(f.root, proposal.payload), /Adopt FileGRC 0.23.0/);
});

test("post-activation changes fail while lifecycle retirement preserves the authorized bridge", async context => {
  const f = await initialFixture(context);
  const corrected = await successor(f, f.prior.record, "obligation-rule-immutable-initial-window", "2026-08-21", "replace-initial-window");
  const entry = (await loadWorkspace(f.root)).entries.find(({ record }) => record.id === corrected.record.id);
  await writeJson(entry.path, { ...entry.record, recurrence: { ...entry.record.recurrence, anchorDate: "2026-09-15" } });
  const invalid = await validateWorkspace(f.root);
  assert.ok(invalid.diagnostics.some(issue => issue.code === "invalid-initial-window-replacement" && /changed after activation/.test(issue.message)));
  await writeJson(entry.path, entry.record);
  assert.equal((await validateWorkspace(f.root)).ok, true);
  await successor(f, entry.record, "obligation-rule-later-continuing-quarter", "2026-08-22", "keep-open-window");
  const reloaded = await loadWorkspace(f.root), retired = reloaded.resources.find(record => record.id === entry.record.id);
  assert.equal(retired.status, "retired");
  assert.deepEqual(retired.approvedByIds, entry.record.approvedByIds);
  assert.equal(retired.approvedOn, entry.record.approvedOn);
  assert.equal(retired.effectiveAt, entry.record.effectiveAt);
  const plan = planObligations(reloaded.resources, { loaded: reloaded, root: f.root, model: reloaded.model, asOf: "2026-08-23", through: "2026-08-23" });
  assert.ok(plan.calendarItems.some(item => item.ruleId === entry.record.id && item.dueWindowStart === "2026-07-05" && item.dueWindowEnd === "2026-09-30"));
  assert.equal((await validateWorkspace(f.root)).ok, true);
});


test("CLI and HTTP preview share the exact bridge and never write activation", async context => {
  const f = await initialFixture(context);
  const proposal = await successor(f, f.prior.record, "obligation-rule-previewed-initial-window", "2026-08-21", "replace-initial-window", { apply: false });
  const path = join(f.root, "activation-payload.json");
  await writeFile(path, JSON.stringify(proposal.payload));
  const before = (await loadWorkspace(f.root)).resources;
  const cli = await executeCli(runCli, process.execPath, [new URL("../bin/filegrc.js", import.meta.url).pathname,
    "activate-obligation-rule", proposal.record.id, path, "--root", f.root, "--preview", "--json"]);
  const served = await serveWorkspace(f.root, { port: 0, allowNonAuthoritativeWrites: true });
  context.after(() => new Promise(resolve => served.server.close(resolve)));
  const response = await fetch(`${served.url}/api/obligation-rule-activations/preview`, { method: "POST",
    headers: { "content-type": "application/json", origin: served.url }, body: JSON.stringify(proposal.payload) });
  const http = await response.json();
  assert.equal(response.status, 200, JSON.stringify(http));
  const preview = JSON.parse(cli.stdout);
  assert.deepEqual(http.update, preview.update);
  assert.deepEqual(http.review.initialWindowReplacement, preview.review.initialWindowReplacement);
  assert.equal(http.review.initialWindowReplacement.window.dueWindowStart, "2026-07-05");
  assert.equal(http.review.initialWindowReplacement.window.dueWindowEnd, "2026-09-30");
  for (const [patch, status, message] of [
    [{ approvedOn: "2026-08-22" }, 400, /approval date cannot be in the future/],
    [{ approvedByIds: ["person-independent-approver-example"] }, 400, /owner/i],
    [{ effectiveLocal: "2027-01-02T12:00" }, 400, /after the actual cutover date/],
    [{ effectiveLocal: "2027-03-14T02:30:00", timezone: "America/Chicago" }, 400, /does not exist/],
    [{ effectiveLocal: "2026-11-01T01:30:00", timezone: "America/Chicago" }, 400, /occurs more than once/],
    [{ expectedRevisions: { ...proposal.payload.expectedRevisions, [f.obligation.id]: "0".repeat(64) } }, 409, /source changed/]
  ]) {
    const invalid = await fetch(`${served.url}/api/obligation-rule-activations/preview`, { method: "POST",
      headers: { "content-type": "application/json", origin: served.url }, body: JSON.stringify({ ...proposal.payload, ...patch }) });
    const body = await invalid.json();
    assert.equal(invalid.status, status, JSON.stringify(body));
    assert.match(body.error, message);
  }
  assert.deepEqual((await loadWorkspace(f.root)).resources, before);
});


test("changed long-form duty requirements cannot borrow the old initial scope", async context => {
  const f = await initialFixture(context), loaded = await loadWorkspace(f.root);
  const obligation = loaded.resources.find(record => record.id === f.obligation.id);
  const slot = markdownEntries(loaded.model, obligation)[0];
  await writeFile(join(f.root, "data", slot.path), "# Changed service-review duty\n\nInspect an additional subsystem and retain its complete operating proof.\n");
  await commitWorkspaceFiles(f.root, "Record the actual changed long-form review requirement");
  const proposal = await successor(f, f.prior.record, "obligation-rule-no-markdown-scope-waiver", "2026-08-21", "replace-initial-window", { apply: false });
  await assert.rejects(planObligationRuleActivation(f.root, proposal.payload), /scope or custom requirements changed/);
});
