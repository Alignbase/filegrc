import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { makeRetentionActivationWorkspace } from "./activation-retention.js";
import { loadWorkspace } from "../../src/workspace.js";
import { activateGovernedContent, scaffoldGovernedContentActivation } from "../../src/document-activation.js";
import { contentRevision } from "../../src/files.js";
import { currentCalendarDate } from "../../src/time.js";
import { commitWorkspaceFiles, writeJson } from "../helpers.js";
import { resourceReviewRevisionsSync, retentionReviewResourceIds } from "../../src/retention.js";
import { applyCollectionReview, scaffoldCollectionReview } from "../../src/collection-review.js";
import { markdownEntries } from "../../src/resource-markdown.js";
import { planApplicabilityReview, applyApplicabilityReview } from "../../src/batch-review.js";

export async function makeProspectiveRetentionWorkspace(root, { rowCount = 35, addedDuty = false, originalControlPattern = null } = {}) {
  const body = "# Information Security Policy\n\n## Classification\n\nClassify business records before processing.\n\n## Retention\n\nKeep business records for the approved schedule period and preserve legal holds.\n";
  const fixture = await makeRetentionActivationWorkspace(root, { prepareBeforeCommit: async () => {
    const loaded = await loadWorkspace(root);
    const policy = loaded.entries.find(({ record }) => record.type === "policy");
    if (originalControlPattern) {
      const control = loaded.entries.find(({ record }) => record.type === "control");
      await writeJson(control.path, { ...control.record, operationPattern: originalControlPattern });
    }
    await writeFile(policy.path.replace(/\.json$/, ".md"), body);
    await writeJson(policy.path, { ...policy.record, approvedContentRevisions: { [`policies/${policy.record.id}.md`]: contentRevision(body) } });
  } });
  const first = await scaffoldGovernedContentActivation(root);
  await activateGovernedContent(root, { ...first, activatedByIds: ["person-example"], confirmed: true });
  await commitWorkspaceFiles(root, "Activate the reviewed initial operating content");
  let loaded = await loadWorkspace(root);
  const policy = loaded.resources.find(({ type }) => type === "policy");
  const today = currentCalendarDate(loaded.workspace.timezone);
  const successor = { ...policy, id: "policy-security-successor", title: "Information security policy successor", status: "approved", supersedesId: policy.id,
    version: "2", approvedOn: today, relatedDocumentIds: [...new Set([...(policy.relatedDocumentIds || []), "document-retention-schedule"])] };
  delete successor.effectiveOn;
  for (const key of ["activationBasis", "activatedByIds", "activatedOn", "activatedContentRevisions"]) delete successor[key];
  const successorBody = body.replace("Classify business records before processing.", "Classify business records before processing. Sensitive customer data requires written authorization.")
    + (addedDuty ? "\n## New service authorization\n\nBefore launching the newly adopted service scope, confirm its authorizations and maintain the approved gate. Record and reconcile actual service requests when that scope operates.\n" : "");
  successor.approvedContentRevisions = { [`policies/${successor.id}.md`]: contentRevision(successorBody) };
  await writeJson(join(root, "data/policies", `${successor.id}.json`), successor);
  await writeFile(join(root, "data/policies", `${successor.id}.md`), successorBody);
  await writeJson(join(root, "data/workspace.json"), { ...loaded.workspace, dataModelVersion: "13" });
  const program = loaded.entries.find(({ record }) => record.type === "program");
  const control = loaded.entries.find(({ record }) => record.type === "control");
  const component = loaded.entries.find(({ record }) => record.type === "component");
  const coverage = loaded.entries.find(({ record }) => record.type === "source-coverage");
  const evidence = loaded.resources.find(({ type }) => type === "evidence");
  const proofId = "evidence-operating-rehearsal";
  const training = loaded.resources.find(({ type }) => type === "training");
  const attestation = loaded.entries.find(({ record }) => record.type === "attestation");
  const contentRevisions = {};
  for (const { path } of markdownEntries(loaded.model, training)) contentRevisions[path] = contentRevision(await readFile(join(root, "data", path), "utf8"));
  await writeJson(join(root, "data/attestations/attestation-current-training.json"), { ...attestation.record,
    id: "attestation-current-training", subjectResourceIds: [training.id], completedOn: today, contentRevisions });
  const addedControlId = addedDuty ? "control-new-service-gate" : null;
  if (addedDuty) {
    const extra = { ...control.record, id: addedControlId, title: "New service authorization gate", code: "SERVICE-01",
      statement: "Authorize the adopted new service scope before launch.", activity: "Maintain the adopted service authorization gate.",
      policyIds: [successor.id], effectiveOn: today, procedureEffectiveOn: today, procedureRevision: "1", operationPattern: "continuous" };
    await writeJson(join(root, "data/controls", `${addedControlId}.json`), extra);
    await writeFile(join(root, "data/controls", `${addedControlId}.md`), "# New service gate\n\nThe owner checks approved authorization before enabling the new service scope. Keep the gate closed without the required approval. Reconcile actual requests with the authoritative request source and record their disposition.\n");
  }
  await writeJson(program.path, { ...program.record, ...(addedDuty ? { controlIds: [...program.record.controlIds, addedControlId] } : {}),
    operatingOwnership: { eventOwnerIds: ["person-example"], eventSourceComponentIds: [component.record.id], queueOwnerIds: ["person-example"],
      queueCheckCadence: "Each business day", reconciliationCadence: "Reconcile source counts each week", procedureResourceIds: [control.record.id], rehearsalEvidenceIds: [proofId] } });
  await writeJson(control.path, { ...control.record, code: "CHG-01", policyIds: [...new Set([...(control.record.policyIds || []), successor.id])] });
  await writeJson(component.path, { ...component.record, evidenceSourceKinds: ["production-change"] });
  await writeJson(coverage.path, { ...coverage.record, status: "active", sourceFamilyId: "production-change", coverageKind: "external-component",
    componentId: component.record.id, scopeResourceIds: [program.record.id], retrieverIds: ["person-example"], validFrom: today,
    collectionCadence: "Export each week before source expiry", reconciliationMethod: "Compare exported deployment identifiers and counts with the change feed",
    retrievalMethodKey: "change-feed-export", readinessTestEvidenceIds: [proofId], retentionScheduleItemIds: [fixture.rowId], retentionNotes: "Preserve the reviewed change result under the approved business-record rule." });
  await mkdir(join(root, "data/evidence", proofId), { recursive: true });
  await writeFile(join(root, "data/evidence", proofId, "changes.csv"), "change_id,result\n");
  await writeJson(join(root, "data/evidence", proofId, "evidence.json"), { ...evidence, id: proofId, title: "Operating source retrieval and handoff rehearsal", artifactKind: "population-export",
    readinessTest: true, accessConfirmed: true, retrievalResult: "passed", sourceComponentId: component.record.id, coveredSourceFamilyIds: ["production-change"], retrievalMethodKey: "change-feed-export",
    sourceResourceIds: [control.record.id, "obligation-example", coverage.record.id], controlIds: [control.record.id, ...(addedControlId ? [addedControlId] : [])], systemIds: ["system-example"],
    collectedOn: today, verifiedOn: today, coverage: { kind: "range", startsOn: today, endsOn: today }, generatedAt: new Date().toISOString(), timezone: "UTC", populationCount: 0,
    queryDescription: "Export scoped change identifiers and reconcile the checked zero result", filePaths: [`evidence/${proofId}/changes.csv`] });
  await commitWorkspaceFiles(root, "Approve the exact next policy edition before owner cutover review");
  if (addedDuty) {
    const applicability = { decisions: [control.record.id, addedControlId].map((id) => ({ id, decision: "applicable", rationale: "The approved proposed service scope requires this Control.", reviewedByIds: ["person-example"], reviewedOn: today })) };
    const plan = await planApplicabilityReview(root, applicability);
    await applyApplicabilityReview(root, { ...applicability, basis: plan.basis, confirmed: true });
    await commitWorkspaceFiles(root, "Review the selected Control scope");
  }
  loaded = await loadWorkspace(root);
  const schedules = await scaffoldCollectionReview(root, { resourceType: "obligation" });
  await applyCollectionReview(root, { ...schedules, reviewedByIds: ["person-independent-approver-example"], reviewedOn: today,
    rationale: "Reviewed the unchanged operating schedules.", confirmed: true,
    scheduleDecisions: schedules.scheduleDecisions.map((decision) => ({ ...decision, disposition: "adopted", rationale: "Keep the reviewed operating duty." })) });
  await commitWorkspaceFiles(root, "Review the complete operating schedule set");
  loaded = await loadWorkspace(root);
  const priorRow = loaded.resources.find(({ id }) => id === fixture.rowId);
  const row = { ...priorRow, scopeResourceIds: [program.record.id, coverage.record.id] };
  row.reviewedSourceRevisions = Object.fromEntries(resourceReviewRevisionsSync(loaded, retentionReviewResourceIds(row, loaded), "legacy", false, null, row));
  await writeJson(loaded.entries.find(({ record }) => record.id === row.id).path, { ...row, sourceSectionHeadings: { [policy.id]: "Retention" } });
  for (let index = 1; index < rowCount; index += 1) await writeJson(join(root, "data/retention-schedule-items", `retention-business-record-${index}.json`), {
    ...row, id: `retention-business-record-${index}`, title: `Business record retention ${index}`
  });
  await commitWorkspaceFiles(root, "Prepare the complete retention row population");
  for (const resourceType of ["retention-schedule-item", "control"]) {
    const scaffold = await scaffoldCollectionReview(root, { resourceType });
    await applyCollectionReview(root, { ...scaffold, reviewedByIds: ["person-independent-approver-example"], reviewedOn: today,
      rationale: "Independently reviewed the complete current proposal population.", confirmed: true });
    await commitWorkspaceFiles(root, `Review the current ${resourceType} population`);
  }
  return { ...fixture, policyId: policy.id, successorId: successor.id, successorBody, today, addedControlId };
}
