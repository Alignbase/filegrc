import { completeObligationOccurrence } from "../src/obligations.js";
import { runCli } from "../src/cli.js";
import { serveWorkspace } from "../src/server.js";
import assert from "node:assert/strict";
import test from "node:test";
import { mkdtemp, readFile, rm, mkdir } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { makeApprovalChangeWorkspace } from "./fixtures/approval-change-assessment.js";
import { writeJson, commitWorkspaceFiles, executeCli } from "./helpers.js";
import { loadWorkspace } from "../src/workspace.js";
import { assessCollectionReview } from "../src/collection-review.js";
import { scaffoldApprovalChangeAssessment, previewApprovalChangeAssessment, recordApprovalChangeAssessment, approvalChangeAssessmentIssues } from "../src/approval-change-assessment.js";
import { prepareEvidencePacket } from "../src/evidence-packet.js";
import { contentRevision, updateResource, deleteResource } from "../src/files.js";
import { approvalDecisionRevision } from "../src/approval-change-assessment.js";
import { validateWorkspace } from "../src/validate.js";

async function fixture(context, options) {
  const root = await mkdtemp(join(tmpdir(), "filegrc-decision-assessment-"));
  context.after(() => rm(root, { recursive: true, force: true }));
  return makeApprovalChangeWorkspace(root, options);
}

test("native owner assessment preserves the original independent decision through the complete timing chain", async context => {
  const f = await fixture(context);
  assert.equal(assessCollectionReview(await loadWorkspace(f.root), "obligation").status, "stale");
  const preview = await previewApprovalChangeAssessment(f.root, f.payload);
  assert.deepEqual(preview.issues, []);
  await recordApprovalChangeAssessment(f.root, preview);
  await commitWorkspaceFiles(f.root, "Record the actual owner conformance assessment separately from independent approval");
  const loaded = await loadWorkspace(f.root), assessed = assessCollectionReview(loaded, "obligation");
  assert.equal(assessed.complete, true, JSON.stringify(assessed));
  assert.equal(assessed.review.reviewedOn, "2026-08-01");
  assert.equal(assessed.approvalChangeAssessments[0].assessment.reviewedOn, "2026-08-22");
  assert.equal(await readFile(f.reviewEntry.path, "utf8"), f.approvalBytes);
  assert.equal((await validateWorkspace(f.root)).ok, true);
  const packet = await prepareEvidencePacket(f.root, { start: "2026-07-05", end: "2026-08-23" });
  assert.equal(packet.approvalChangeAssessments[0].originalReviewedOn, "2026-08-01");
  assert.ok(packet.datedRecords.some(record => record.id === preview.record.id));
  const entry = loaded.entries.find(item => item.record.id === preview.record.id);
  await assert.rejects(updateResource(f.root, entry.record.type, entry.record.id, { ...entry.record, rationale: "Rewrite prior facts" }, { expectedRevision: contentRevision(entry.source) }), /Preserve/);
  await assert.rejects(deleteResource(f.root, entry.record.type, entry.record.id, { expectedRevision: contentRevision(entry.source) }), /Preserve|cannot be deleted|finalized/i);

});

test("unsupported changes, unauthorized reviewers and fabricated decision bindings cannot preserve approval", async context => {
  const f = await fixture(context);
  for (const patch of [{ reviewedByIds: ["person-independent-approver-example"] }, { decisionRevisions: { [f.obligation.id]: "fabricated" } }, { assessmentKind: "owner-waiver" }, { reviewedOn: "2026-07-01" }]) {
    const preview = await previewApprovalChangeAssessment(f.root, { ...f.payload, record: { ...f.payload.record, ...patch } });
    assert.ok(preview.issues.length, JSON.stringify(patch));
    await assert.rejects(recordApprovalChangeAssessment(f.root, { ...f.payload, record: { ...f.payload.record, ...patch } }));
  }
  assert.equal(await readFile(f.reviewEntry.path, "utf8"), f.approvalBytes);
});

test("currency is per approved decision; unrelated schedule changes do not erase a conforming owner assessment", async context => {
  const f = await fixture(context);
  await recordApprovalChangeAssessment(f.root, f.payload);
  await commitWorkspaceFiles(f.root, "Retain the owner assessment before a separate proposal");
  let loaded = await loadWorkspace(f.root);
  const program = loaded.resources.find(record => record.id === f.payload.record.programId);
  const revision = approvalDecisionRevision(loaded, program, f.obligation.id);
  const unrelated = { ...f.obligation, id: "obligation-separate-program-review", title: "Separate operating duty", status: "proposed" };
  delete unrelated.activeRuleId; delete unrelated.ruleIds;
  await writeJson(join(f.root, "data/obligations", `${unrelated.id}.json`), unrelated);
  await commitWorkspaceFiles(f.root, "Prepare a separate duty without rewriting the existing decision");
  loaded = await loadWorkspace(f.root);
  assert.equal(approvalDecisionRevision(loaded, program, f.obligation.id), revision);
  const assessment = assessCollectionReview(loaded, "obligation");
  assert.equal(assessment.complete, false);
  assert.equal(assessment.approvalChangeAssessments.length, 1);
  assert.equal(assessment.approvalChangeAssessments[0].decisions[0].resourceId, f.obligation.id);
  const separateControl = { ...loaded.resources.find(record => record.type === "control"), id: "control-separate-operating-duty", title: "Separate operating Control" };
  await writeJson(join(f.root, "data/controls", `${separateControl.id}.json`), separateControl);
  const programEntry = loaded.entries.find(item => item.record.id === program.id);
  await updateResource(f.root, "program", program.id, { ...programEntry.record, controlIds: [...programEntry.record.controlIds, separateControl.id] }, { expectedRevision: contentRevision(programEntry.source) });
  await commitWorkspaceFiles(f.root, "Select a separate Control without changing the already assessed duty");
  const expanded = assessCollectionReview(await loadWorkspace(f.root), "obligation");
  assert.equal(expanded.complete, false);
  assert.equal(expanded.approvalChangeAssessments.length, 1);
  assert.equal(expanded.approvalChangeAssessments[0].decisions[0].resourceId, f.obligation.id);

});

test("substantive duty corrections remain writable and stale the owner assessment without rewriting its history", async context => {
  const f = await fixture(context);
  await recordApprovalChangeAssessment(f.root, f.payload);
  await commitWorkspaceFiles(f.root, "Retain the dated owner assessment");
  let loaded = await loadWorkspace(f.root);
  const entry = loaded.entries.find(item => item.record.id === f.obligation.id);
  await updateResource(f.root, "obligation", entry.record.id, { ...entry.record, scopeResourceIds: ["system-example", "asset-example"] }, { expectedRevision: contentRevision(entry.source) });
  await commitWorkspaceFiles(f.root, "Record the actual expanded duty scope for its normal independent review");
  loaded = await loadWorkspace(f.root);
  assert.equal((await validateWorkspace(f.root)).ok, true);
  const assessment = assessCollectionReview(loaded, "obligation");
  assert.equal(assessment.complete, false);
  assert.equal(assessment.approvalChangeAssessments.length, 0);
  const fresh = await scaffoldApprovalChangeAssessment(f.root, { approvalId: f.reviewEntry.record.id });
  Object.assign(fresh.record, { reviewedByIds: ["person-example"], reviewedOn: "2026-08-23", effectiveOn: "2026-08-21", rationale: "Review the current change honestly." });
  const preview = await previewApprovalChangeAssessment(f.root, fresh);
  assert.equal(preview.conforming, false);
  assert.match(preview.issues.map(issue => issue.message).join(" "), /scope|duty/);
  assert.equal(await readFile(f.reviewEntry.path, "utf8"), f.approvalBytes);
});

test("a rolled-up assessment retains independent per-decision currency and supports a dated partial successor", async context => {
  const f = await fixture(context, { second: true });
  assert.equal(f.payload.record.resourceIds.length, 2);
  await recordApprovalChangeAssessment(f.root, f.payload);
  await commitWorkspaceFiles(f.root, "Retain one owner assessment for two conforming decisions");
  const next = await scaffoldApprovalChangeAssessment(f.root, { approvalId: f.reviewEntry.record.id, resourceIds: [f.obligation.id] });
  Object.assign(next.record, { reviewedByIds: ["person-example"], reviewedOn: "2026-08-23", effectiveOn: "2026-08-21", rationale: "Clarify the actual owner rationale while retaining the original assessment facts." });
  await assert.rejects(recordApprovalChangeAssessment(f.root, next), /supersedesId/);
  next.record.supersedesId = f.payload.record.id;
  await recordApprovalChangeAssessment(f.root, next);
  await commitWorkspaceFiles(f.root, "Retain the dated partial owner assessment successor");
  const assessed = assessCollectionReview(await loadWorkspace(f.root), "obligation");
  assert.equal(assessed.complete, true, JSON.stringify(assessed));
  assert.equal(assessed.approvalChangeAssessments.length, 2);
  const original = assessed.approvalChangeAssessments.find(item => item.assessment.id === f.payload.record.id);
  assert.deepEqual(original.decisions.map(item => item.resourceId), [f.targets[1].obligation.id]);
  const successor = assessed.approvalChangeAssessments.find(item => item.assessment.id === next.record.id);
  assert.deepEqual(successor.decisions.map(item => item.resourceId), [f.obligation.id]);
  assert.equal(await readFile(f.reviewEntry.path, "utf8"), f.approvalBytes);
});

test("CLI and HTTP expose identical constraints and preserve the independent review on native save", async context => {
  const f = await fixture(context), path = join(f.root, "owner-assessment.json");
  await writeJson(path, f.payload);
  const args = [new URL("../bin/filegrc.js", import.meta.url).pathname, "assess-approval-change", f.reviewEntry.record.id, path, "--root", f.root];
  const cli = await executeCli(runCli, process.execPath, [...args, "--preview", "--json"]);
  const served = await serveWorkspace(f.root, { port: 0, allowNonAuthoritativeWrites: true });
  context.after(() => new Promise(resolve => served.server.close(resolve)));
  const response = await fetch(`${served.url}/api/approval-change-assessments/preview`, { method: "POST", headers: { "content-type": "application/json", origin: served.url }, body: JSON.stringify(f.payload) });
  const http = await response.json(), preview = JSON.parse(cli.stdout);
  assert.equal(response.status, 200);
  assert.deepEqual(http.decisions, preview.decisions);
  assert.deepEqual(http.originalIndependentApproval, preview.originalIndependentApproval);
  assert.deepEqual(http.issues, []);
  assert.equal((await loadWorkspace(f.root)).resources.some(record => record.type === "approval-change-assessment"), false);
  await executeCli(runCli, process.execPath, [...args, "--yes", "--json"]);
  await commitWorkspaceFiles(f.root, "Retain the native CLI owner assessment");
  assert.equal(assessCollectionReview(await loadWorkspace(f.root), "obligation").complete, true);
  assert.equal(await readFile(f.reviewEntry.path, "utf8"), f.approvalBytes);
});

test("actual bridge completion and later-day reload preserve approved constraints and owner assessment", async context => {
  const f = await fixture(context);
  await recordApprovalChangeAssessment(f.root, f.payload);
  await commitWorkspaceFiles(f.root, "Retain the owner assessment before operating the reviewed duty");
  let loaded = await loadWorkspace(f.root), entry = loaded.entries.find(item => item.record.id === f.obligation.id);
  await completeObligationOccurrence(f.root, { obligationId: f.obligation.id, expectedRevision: contentRevision(entry.source), record: { ...f.completion, completedAt: "2026-09-15T15:30:00Z", reviewedOn: "2026-09-15" } });
  await commitWorkspaceFiles(f.root, "Retain actual completed work in the shortened initial window");
  loaded = await loadWorkspace(f.root);
  assert.equal((await validateWorkspace(f.root)).ok, true);
  assert.equal(assessCollectionReview(loaded, "obligation").complete, true);
  assert.deepEqual(approvalChangeAssessmentIssues(loaded, f.payload.record), []);
  assert.equal(await readFile(f.reviewEntry.path, "utf8"), f.approvalBytes);
});

test("authority corrections invalidate the actual review date while legitimate later endings preserve it", async context => {
  const f = await fixture(context);
  let loaded = await loadWorkspace(f.root);
  const person = { ...loaded.resources.find(record => record.id === "person-example"), id: "person-operating-assessor", title: "Operating Assessor" };
  const appointment = { ...loaded.resources.find(record => record.type === "appointment"), id: "appointment-scope-owner-assessor", title: "Scoped duty owner authority", status: "active", appointmentKind: "policy-owner", holderId: person.id, startsOn: "2026-08-20", scopeResourceIds: [f.obligation.id] };
  delete appointment.endsOn;
  await writeJson(join(f.root, "data/people", `${person.id}.json`), person);
  await writeJson(join(f.root, "data/appointments", `${appointment.id}.json`), appointment);
  await commitWorkspaceFiles(f.root, "Retain the actual scoped appointment before owner review");
  const payload = await scaffoldApprovalChangeAssessment(f.root, { approvalId: f.reviewEntry.record.id });
  Object.assign(payload.record, { ...f.payload.record, sourceCommit: payload.record.sourceCommit, decisionRevisions: payload.record.decisionRevisions, reviewedByIds: [person.id] });
  assert.equal((await previewApprovalChangeAssessment(f.root, payload)).conforming, true);
  await recordApprovalChangeAssessment(f.root, payload);
  await commitWorkspaceFiles(f.root, "Retain the scoped owner's actual review");
  loaded = await loadWorkspace(f.root);
  let entry = loaded.entries.find(item => item.record.id === appointment.id);
  await updateResource(f.root, "appointment", appointment.id, { ...entry.record, status: "ended", endsOn: "2026-08-23", statusTransition: { changedByIds: ["person-example"], changedOn: "2026-08-24", reason: "Record the actual authority ending after the owner review." } }, { expectedRevision: contentRevision(entry.source) });
  await commitWorkspaceFiles(f.root, "Record a legitimate authority ending after the review");
  assert.equal(assessCollectionReview(await loadWorkspace(f.root), "obligation").complete, true);
  loaded = await loadWorkspace(f.root); entry = loaded.entries.find(item => item.record.id === appointment.id);
  await updateResource(f.root, "appointment", appointment.id, { ...entry.record, endsOn: "2026-08-21" }, { expectedRevision: contentRevision(entry.source) });
  await commitWorkspaceFiles(f.root, "Correct the actual appointment ending before the review");
  loaded = await loadWorkspace(f.root);
  assert.equal((await validateWorkspace(f.root)).ok, true);
  assert.ok(approvalChangeAssessmentIssues(loaded, payload.record).some(issue => /authority/.test(issue.message)));
  assert.equal(assessCollectionReview(loaded, "obligation").complete, false);
});

test("malformed assessment field types produce diagnostics without crashing workspace validation", async context => {
  const f = await fixture(context), loaded = await loadWorkspace(f.root);
  for (const patch of [{ rationale: 123 }, { resourceIds: "not-an-array" }, { reviewedByIds: {} }, { decisionRevisions: null }, { effectiveOn: [] }]) {
    assert.ok(approvalChangeAssessmentIssues(loaded, { ...f.payload.record, ...patch }).length, JSON.stringify(patch));
    assert.equal((await previewApprovalChangeAssessment(f.root, { ...f.payload, record: { ...f.payload.record, ...patch } })).conforming, false);
  }
  await mkdir(join(f.root, "data/approval-change-assessments"), { recursive: true });
  await writeJson(join(f.root, "data/approval-change-assessments", `${f.payload.record.id}.json`), { ...f.payload.record, rationale: 123 });
  const validation = await validateWorkspace(f.root);
  assert.equal(validation.ok, false);
  assert.ok(validation.diagnostics.some(issue => issue.code === "invalid-approval-change-assessment"));
});
