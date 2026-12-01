import assert from "node:assert/strict";
import test from "node:test";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { makeApprovalChangeWorkspace } from "./fixtures/approval-change-assessment.js";
import { executeCli, writeJson, commitWorkspaceFiles } from "./helpers.js";
import { runCli } from "../src/cli.js";
import { loadWorkspace } from "../src/workspace.js";
import { validateWorkspace } from "../src/validate.js";
import { recordApprovalChangeAssessment } from "../src/approval-change-assessment.js";
import { assessCollectionReview } from "../src/collection-review.js";
import { scaffoldObligationCompletion, completeObligationOccurrence } from "../src/obligations.js";
import { prepareEvidencePacket } from "../src/evidence-packet.js";

async function fixture(context, { adopt = true } = {}) {
  const root = await mkdtemp(join(tmpdir(), "filegrc-custom-operating-work-"));
  context.after(() => rm(root, { recursive: true, force: true }));
  const f = await makeApprovalChangeWorkspace(root, { customActivity: true });
  if (adopt) {
    await writeJson(join(root, "package.json"), { private: true, dependencies: { filegrc: "^0.24.1" } });
    await writeJson(join(root, "package-lock.json"), { lockfileVersion: 3, packages: { "": { dependencies: { filegrc: "^0.24.1" } }, "node_modules/filegrc": { version: "0.24.1" } } });
    await commitWorkspaceFiles(root, "Adopt the corrected custom operating profile reader");
  }
  await recordApprovalChangeAssessment(root, f.payload);
  await commitWorkspaceFiles(root, "Retain the owner conformance decision before operating work");
  const scaffold = await scaffoldObligationCompletion(root, { obligationId: f.obligation.id, windowStart: "2026-07-05", completedOn: "2026-09-15" });
  const payload = { ...scaffold, record: { ...scaffold.record, completedAt: "2026-09-15T15:30:00Z", performerIds: ["person-example"], reviewerIds: ["person-example"], reviewedOn: "2026-09-15", method: "Inspect and reconcile the actual scoped operating records against the approved duty.", result: "passed", evidenceIds: ["evidence-example"] } };
  return { ...f, scaffold, payload };
}

test("native custom scaffold completes and reconciles without changing the independent approval or owner assessment", async context => {
  const f = await fixture(context);
  assert.equal(f.scaffold.record.profileId, "custom");
  assert.equal(f.scaffold.scaffold.completionProfile, "custom");
  assert.ok(f.scaffold.scaffold.requiredFacts.includes("reviewerIds"));
  const path = join(f.root, "actual-custom-work.json"); await writeJson(path, f.payload);
  const output = await executeCli(runCli, process.execPath, [new URL("../bin/filegrc.js", import.meta.url).pathname, "complete", f.obligation.id, path, "--root", f.root, "--json"]);
  const result = JSON.parse(output.stdout);
  assert.equal(result.created.profileId, "custom");
  await commitWorkspaceFiles(f.root, "Retain the actual completed custom operating reconciliation");
  const loaded = await loadWorkspace(f.root), occurrence = loaded.resources.find(record => record.type === "obligation-occurrence" && record.obligationId === f.obligation.id);
  assert.equal(occurrence.status, "reconciled");
  assert.ok(occurrence.members.some(member => member.completionResourceIds.includes(result.created.id)));
  assert.equal(assessCollectionReview(loaded, "obligation").complete, true);
  assert.equal(await readFile(f.reviewEntry.path, "utf8"), f.approvalBytes);
  const validation = await validateWorkspace(f.root);
  assert.equal(validation.ok, true, JSON.stringify(validation.diagnostics));
  const packet = await prepareEvidencePacket(f.root, { start: "2026-07-05", end: "2026-09-30" });
  assert.ok(packet.obligations.some(item => item.obligationId === f.obligation.id && item.status === "complete"));
});

test("custom profile retains actor, proof, result and actual review validation with atomic rollback", async context => {
  const f = await fixture(context);
  for (const patch of [{ reviewerIds: [] }, { performerIds: [] }, { result: "" }, { evidenceIds: ["evidence-not-present"] }, { reviewedOn: "2999-09-15" }]) {
    await assert.rejects(completeObligationOccurrence(f.root, { obligationId: f.obligation.id, expectedRevision: f.scaffold.revision, record: { ...f.payload.record, ...patch } }));
    const loaded = await loadWorkspace(f.root);
    assert.equal(loaded.resources.some(record => record.id === f.payload.record.id), false);
    assert.equal(loaded.resources.some(record => record.type === "obligation-occurrence" && record.obligationId === f.obligation.id), false);
  }
});

test("a backward reader pin does not authorize saving the repaired custom profile", async context => {
  const f = await fixture(context, { adopt: false });
  await assert.rejects(completeObligationOccurrence(f.root, { obligationId: f.obligation.id, expectedRevision: f.scaffold.revision, record: f.payload.record }), /0\.24\.1/);
  assert.equal((await loadWorkspace(f.root)).resources.some(record => record.id === f.payload.record.id), false);
});
