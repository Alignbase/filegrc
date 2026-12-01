import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { makeProspectiveRetentionWorkspace } from "./prospective-retention.js";
import { adoptWorkflowRuntime } from "./workflow-runtime.js";
import { commitWorkspaceFiles, writeJson } from "../helpers.js";
import { loadWorkspace } from "../../src/workspace.js";
import { applyResourceBatch } from "../../src/files.js";
import { scaffoldGovernedContentActivation, activateGovernedContent } from "../../src/document-activation.js";
import { resourceReviewRevisionsSync, retentionReviewResourceIds } from "../../src/retention.js";
import { scaffoldControlCoverageReview } from "../../src/control-coverage.js";

export async function makeControlCoverageWorkspace(root, { rowCount = 35, originalControlPattern = null } = {}) {
  const f = await makeProspectiveRetentionWorkspace(root, { rowCount, addedDuty: true, originalControlPattern });
  await adoptWorkflowRuntime(root, "0.22.0");
  let loaded = await loadWorkspace(root);
  const update = loaded.resources.filter(({ type }) => type === "retention-schedule-item").map((row) => ({ ...row,
    reviewedSourceRevisions: Object.fromEntries(resourceReviewRevisionsSync(loaded, retentionReviewResourceIds(row, loaded), "legacy", false, null,
      { ...row, reviewSourceMode: "approved-cutover" })) }));
  await applyResourceBatch(root, { update });
  await commitWorkspaceFiles(root, "Review owner source fit before approved content adoption");
  const activate = await scaffoldGovernedContentActivation(root);
  await activateGovernedContent(root, { ...activate, activatedByIds: ["person-example"], confirmed: true });
  loaded = await loadWorkspace(root);
  const old = loaded.entries.find(({ record }) => record.id === f.policyId);
  await writeJson(old.path, { ...old.record, status: "superseded", statusTransition: { changedOn: f.today,
    changedByIds: ["person-example"], reason: "The exact approved successor now governs the adopted service." } });
  await commitWorkspaceFiles(root, "Adopt the approved new service authorization duty");
  loaded = await loadWorkspace(root);
  const days = (offset) => new Date(Date.parse(`${f.today}T00:00:00Z`) + offset * 86400000).toISOString().slice(0, 10);
  const coverage = { kind: "range", startsOn: days(-7), endsOn: days(-1) };
  const original = loaded.resources.find(({ type }) => type === "evidence");
  const proofs = [];
  for (const kind of ["scope-review"]) {
    const id = `evidence-service-scope-${kind}`;
    const path = `evidence/${id}/fixed-review.json`;
    await mkdir(join(root, "data/evidence", id), { recursive: true });
    await writeFile(join(root, "data", path), JSON.stringify({ kind, coverage,
      assertion: "Management confirms that the newly adopted service scope did not operate in this closed interval.",
      reviewedRecords: [f.successorId, f.addedControlId, "system-example", "commitment-example"],
      limitations: "Fixed synthetic management review and source-register corroboration. No raw content scan or independent auditor conclusion." }, null, 2));
    const record = { ...original, id, title: `New service scope ${kind}`, artifactKind: "business-record", sourceKind: "file",
      coverage, collectedOn: f.today, verifiedOn: f.today, controlIds: [f.addedControlId], systemIds: ["system-example"],
      sourceResourceIds: [f.successorId, f.addedControlId, "commitment-example"],
      filePaths: [path], readinessTest: false };
    for (const key of ["sourceComponentId", "componentIds", "sourceSystemId", "populationCount", "generatedAt", "queryDescription", "coveredSourceFamilyIds", "retrievalMethodKey", "accessConfirmed", "retrievalResult"]) delete record[key];
    await writeJson(join(root, "data/evidence", id, "evidence.json"), record);
    proofs.push(id);
  }
  await commitWorkspaceFiles(root, "Retain the fixed management assertion and reviewed source corroboration");
  const payload = await scaffoldControlCoverageReview(root, { controlId: f.addedControlId });
  Object.assign(payload.record, { coverage, conclusion: "new-scope", requiredFrom: f.today,
    scopeResourceIds: ["commitment-example"], sourceResourceIds: [f.successorId], sourceSectionHeadings: { [f.successorId]: "New service authorization" },
    assertionEvidenceIds: [proofs[0]], corroboratingEvidenceIds: [proofs[0]], reviewedByIds: ["person-example"],
    reviewedOn: f.today, discoveredOn: f.today,
    rationale: "The approved new authorization duty began on its actual adoption date. Existing general service and security duties remained in effect throughout the earlier interval.",
    evidenceLimitations: "Management assertion corroborated against the named committed service, policy and commitment registers. No raw customer-content audit, external ticket audit, future zero-population assertion or auditor conclusion." });
  return { ...f, coverage, payload, proofs };
}
