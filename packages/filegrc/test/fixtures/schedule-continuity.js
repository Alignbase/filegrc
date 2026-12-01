import { mock } from "node:test";
import { readFile, writeFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { makeComprehensiveWorkspace } from "../fixtures.js";
import { loadWorkspace } from "../../src/workspace.js";
import { scaffoldCollectionReview, applyCollectionReview } from "../../src/collection-review.js";
import { contentRevision } from "../../src/files.js";
import { completeObligationOccurrence } from "../../src/obligations.js";
import { initializeExistingModel12Workspace, commitWorkspaceFiles, writeJson } from "../helpers.js";

export async function makeScheduleContinuityWorkspace(root, { complete = true, activationAnchor = true, activityType = "endpoint-verification", selector = null, ruleOverride = null, obligationOverride = null, activateAfterLegacy = false } = {}) {
  await makeComprehensiveWorkspace(root, "13");
  let loaded = await loadWorkspace(root);
  const oe = loaded.entries.find(({ record }) => record.type === "obligation");
  const re = loaded.entries.find(({ record }) => record.type === "obligation-rule");
  const pe = loaded.entries.find(({ record }) => record.type === "policy");
  const de = loaded.entries.find(({ record }) => record.type === "document");
  const obligation = { ...oe.record, activityType, scopeResourceIds: ["system-example"], ...obligationOverride };
  const rule = { ...re.record, recurrence: { mode: "calendar", unit: "year", interval: 1, anchorDate: activationAnchor ? "2026-07-01" : "2026-06-01", ...(activationAnchor ? { anchorMode: "activation" } : {}) },
    window: { precision: "date", startsAfter: 0, dueAfter: 30 }, effectiveAt: "2026-07-01T00:00:00-05:00" };
  if (selector) Object.assign(rule, { selector });
  else delete rule.selector;
  if (!activationAnchor) delete rule.window;
  if (ruleOverride) Object.assign(rule, ruleOverride);
  await writeJson(oe.path, obligation); await writeJson(re.path, rule);
  await writeJson(pe.path, { ...pe.record, effectiveOn: "2026-07-05" });
  await writeJson(de.path, { ...de.record, effectiveOn: "2026-07-05", activatedOn: "2026-07-05" });
  for (const entry of loaded.entries.filter(({ record }) => record.type === "obligation-occurrence")) await rm(entry.path);
  const evidence = loaded.entries.find(({ record }) => record.type === "evidence");
  await writeJson(evidence.path, { ...evidence.record, collectedOn: "2026-07-12", verifiedOn: "2026-07-12" });
  if (activateAfterLegacy) {
    const proposal = { ...rule, status: "proposed" };
    for (const field of ["approvedByIds", "approvedOn", "effectiveAt", "preparationPurpose", "completionCoverage"]) delete proposal[field];
    await writeJson(re.path, proposal);
    await writeJson(oe.path, { ...obligation, status: "proposed" });
  }
  await initializeExistingModel12Workspace(root);
  if (activateAfterLegacy) {
    await writeJson(re.path, rule); await writeJson(oe.path, obligation);
    await commitWorkspaceFiles(root, "Record the actual operating rule after current-model adoption");
  }
  const completion = { ...loaded.resources.find(({ type }) => type === "control-activity"), id: "control-activity-initial-service-review", status: "complete", obligationId: obligation.id,
    scopeResourceIds: ["system-example"], performerIds: ["person-example"], reviewerIds: ["person-example"], completedAt: "2026-07-12T15:30:00Z", reviewedOn: "2026-07-12",
    method: "Inspect the actual retained service settings and reconcile the scoped source inventory.", result: "passed" };
  let occurrence = null;
  if (complete) {
    mock.timers.enable({ apis: ["Date"], now: new Date("2026-07-12T15:30:00Z") });
    let result;
    try { result = await completeObligationOccurrence(root, { obligationId: obligation.id, expectedRevision: contentRevision(await readFile(oe.path, "utf8")), record: completion }); } finally { mock.timers.reset(); }
    occurrence = result.linked;
    await commitWorkspaceFiles(root, "Retain the completed original operating cycle");
  }
  return { root, obligation, rule, completion, occurrence, obligationPath: oe.path, rulePath: re.path, policyId: pe.record.id, documentId: de.record.id };
}

export async function addGovernedDependency(f, { successorRule = false, changedCadence = false, reordered = false, expandScope = false, recurrenceOverride = null, windowOverride = null } = {}) {
  const loaded = await loadWorkspace(f.root), document = loaded.resources.find(({ id }) => id === f.documentId);
  const id = "document-additional-service-standard", body = "# Additional service standard\n\nReview authorization and scope changes before operating the added service.\n";
  const bindings = { [`documents/${id}.md`]: contentRevision(body) };
  const added = { ...document, id, title: "Additional service standard", documentKind: "standard", programRole: "required", status: "approved", workflowScope: "program",
    approvedOn: "2026-08-20", effectiveOn: "2026-09-01", activatedOn: "2026-09-01", activationBasis: "recorded", activatedByIds: ["person-example"],
    approvedContentRevisions: bindings, activatedContentRevisions: bindings, controlIds: [...f.obligation.controlIds] };
  const pending = { ...added };
  for (const field of ["effectiveOn", "activatedOn", "activationBasis", "activatedByIds", "activatedContentRevisions"]) delete pending[field];
  await writeJson(join(f.root, "data/documents", `${id}.json`), pending);
  await writeFile(join(f.root, "data/documents", `${id}.md`), body);
  let current = { ...f.obligation, ...(expandScope ? { scopeResourceIds: ["system-example", "asset-example"] } : {}) }, next = null;
  if (successorRule) {
    const recurrence = { ...f.rule.recurrence, ...(changedCadence ? { unit: "month" } : {}), ...recurrenceOverride };
    next = { ...f.rule, ...(windowOverride ? { window: { ...f.rule.window, ...windowOverride } } : {}), id: "obligation-rule-service-review-successor", title: "Reviewed continuing service schedule", effectiveAt: "2026-09-01T00:00:00-05:00", approvedOn: "2026-08-20",
      supersedesId: f.rule.id, cutoverDecision: "keep-open-window", recurrence: reordered ? Object.fromEntries(Object.entries(recurrence).reverse()) : recurrence };
    await writeJson(f.rulePath, { ...f.rule, status: "retired", retiredOn: "2026-09-01" });
    await writeJson(join(f.root, "data/obligation-rules", `${next.id}.json`), next);
    current = { ...current, activeRuleId: next.id, ruleIds: [...new Set([...current.ruleIds, next.id])] };
  }
  await writeJson(f.obligationPath, current);
  await commitWorkspaceFiles(f.root, "Prepare the later governed dependency and reviewed schedule cutover");
  const review = await scaffoldCollectionReview(f.root, { resourceType: "obligation", now: "2026-08-20T15:30:00Z" });
  mock.timers.enable({ apis: ["Date"], now: new Date("2026-08-20T15:30:00Z") });
  const originalCommitDate = process.env.GIT_COMMITTER_DATE, originalAuthorDate = process.env.GIT_AUTHOR_DATE;
  process.env.GIT_COMMITTER_DATE = process.env.GIT_AUTHOR_DATE = "2026-08-20T15:30:00Z";
  try {
  await applyCollectionReview(f.root, { ...review, rationale: "Review the complete operating schedule and its continuing cutover decisions.",
    now: "2026-08-20T15:30:00Z", reviewedByIds: ["person-independent-approver-example"], reviewedOn: "2026-08-20", confirmed: true,
    scheduleDecisions: review.scheduleDecisions.map((decision) => ({ ...decision, disposition: "adopted", rationale: "Retain the necessary operating work and its reviewed window." })) });
  await commitWorkspaceFiles(f.root, "Independently review the complete schedule before activation");
  } finally {
    mock.timers.reset();
    if (originalCommitDate === undefined) delete process.env.GIT_COMMITTER_DATE; else process.env.GIT_COMMITTER_DATE = originalCommitDate;
    if (originalAuthorDate === undefined) delete process.env.GIT_AUTHOR_DATE; else process.env.GIT_AUTHOR_DATE = originalAuthorDate;
  }
  await writeJson(join(f.root, "data/documents", `${id}.json`), { ...added, status: "active" });
  await commitWorkspaceFiles(f.root, "Activate the reviewed later governed dependency");
  return { document: added, rule: next || f.rule, obligation: current };
}
