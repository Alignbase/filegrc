import { isDeepStrictEqual } from "node:util";
import { governedMarkdownSource } from "./governed-content-baseline.js";
import { reviewHistoricalWorkspace, reviewHistoryContext } from "./historical-workspace.js";
import { getFileObjectIdAtRevision, getWorkingFileObjectId, isDataHistoryAncestor, runGitCommandSync } from "./git.js";
import { currentCalendarDate } from "./time.js";
import { preparationEvidenceIssues } from "./preparation-evidence.js";
import { inventoryOperatingRevision, periodImpactReviewCurrent } from "./period-impact.js";
import { programComponents, recordBelongsToProgram } from "./program.js";
import { markdownEntries } from "./resource-markdown.js";

export function programRiskScope(loaded, program, byId) {
  const components = programComponents(loaded, program).filter(({ status }) => status === "active");
  const select = (type, statuses) => loaded.resources.filter((record) => record.type === type && statuses.includes(record.status)
    && recordBelongsToProgram(record, program, byId, loaded.model)).map(({ id }) => id);
  return {
    systemIds: program.systemIds || [],
    componentIds: components.map(({ id }) => id),
    vendorIds: [...new Set(components.map(({ vendorId }) => vendorId).filter(Boolean))],
    commitmentIds: select("commitment", ["active"]),
    riskIds: select("risk", ["open", "monitoring"])
  };
}

export function datedProgramRiskScope(loaded, program, assessment, asOf) {
  if (!loaded.root || loaded.historicalCommit || assessment.status !== "complete" || !assessment.approvedOn) return null;
  const context = reviewHistoryContext(loaded.root, loaded);
  const unbound = { contentMatches: false };
  if (context.index?.error?.code === "FILEGRC_INVALID_HISTORY_RECORD") return unbound;
  if (!context.riskTimeline) {
    try {
      context.riskTimeline = runGitCommandSync(loaded.root, ["log", "--first-parent", "--reverse", "--format=%H%x09%cI", "--", "data"])
        .trim().split("\n").filter(Boolean).map((line) => {
          const [commit, at] = line.split("\t");
          return { commit, date: currentCalendarDate(loaded.workspace.timezone || "UTC", new Date(at)) };
        });
    } catch (error) {
      if (error.status === 128 && !context.index?.head) return assessment.sourceCommit ? unbound : null;
      throw error;
    }
  }
  const paths = markdownEntries(loaded.model, assessment).map(({ path }) => path);
  const history = context.index?.available
    ? new Map((context.index.historiesById.get(assessment.id) || []).map(({ commit }) =>
      [commit, context.index.recordsByCommit.get(commit)?.get(assessment.id)?.record]))
    : null;
  let completedCommit, earlierApproval;
  for (const { commit, date } of context.riskTimeline) {
    if (date <= assessment.completedOn) completedCommit = commit;
    if (date > asOf || history && !history.has(commit)) continue;
    const approved = (record) => record?.status === "complete" && record.approvedOn && record.approvedOn <= date;
    if (history && !approved(history.get(commit))) continue;
    const approval = reviewHistoricalWorkspace(context, commit);
    const prior = approval?.byId.get(assessment.id);
    if (!approved(prior)) continue;
    if (prior.approvedOn !== assessment.approvedOn) {
      earlierApproval = true;
      continue;
    }
    const source = prior.sourceCommit;
    if (source && (!/^[a-f0-9]{40}$/i.test(source) || !isDataHistoryAncestor(loaded, source, commit))) {
      return unbound;
    }
    const scopeCommit = source || completedCommit;
    const effective = scopeCommit ? reviewHistoricalWorkspace(context, scopeCommit)
      || reviewHistoricalWorkspace({ ...context, index: null }, scopeCommit) : approval;
    const priorProgram = effective?.byId.get(program.id);
    if (!priorProgram) return unbound;
    const contentMatches = isDeepStrictEqual(prior, assessment)
      && paths.every((path) => governedMarkdownSource(approval, prior, path) === governedMarkdownSource(loaded, assessment, path));
    return { commit, snapshot: effective, approval, scope: programRiskScope(effective, priorProgram, effective.byId), contentMatches };
  }
  return earlierApproval || assessment.sourceCommit ? unbound : null;
}

export function datedRiskEvidenceValid(assessment, approval, byId, valid) {
  const proof = (assessment.evidenceIds || []).map((id) => approval.byId.get(id));
  if (!proof.some((record) => record && record.readinessTest !== true)) return false;
  // Later verification and an artifact's retention deadline do not change what
  // was collected. A withdrawal or replacement cannot prove the old result.
  const artifact = ({ status, expiresOn, verifiedAt, verifiedOn, verifierIds, ...facts }) => facts;
  return proof.every((record) => {
    if (!record) return false;
    const current = byId.get(record.id);
    const proofAtApproval = record.verifiedOn > assessment.approvedOn ? { ...record, status: "collected" } : record;
    return valid(record) && !preparationEvidenceIssues(proofAtApproval, approval.byId, assessment.approvedOn).length
      && valid(current) && ["collected", "verified"].includes(current.status)
      && isDeepStrictEqual(artifact(record), artifact(current))
      && (record.filePaths || []).every((path) => {
        const historical = getFileObjectIdAtRevision(approval.root, approval.historicalCommit, `data/${path}`);
        return historical && historical === getWorkingFileObjectId(approval.root, `data/${path}`);
      });
  });
}

const riskFields = {
  systemIds: ["status", "purpose", "boundary", "classificationId", "continuityObjectives", "criticality", "exclusions", "informationTypeIds", "internetExposed", "servicesProvided"],
  vendorIds: ["classificationId", "informationTypeIds", "status", "criticality", "category", "agreementDocumentId", "standardAgreement"],
  commitmentIds: ["statement", "systemIds", "requirementIds", "controlIds", "reportingRouteRequirements"],
  riskIds: ["status", "description", "inherentRating", "residualRating", "response", "acceptance", "categories", "requirementIds", "reportingRouteRequirements", "controlIds", "informationTypeIds", "componentIds", "vendorIds", "systemIds", "commitmentIds"]
};

function sameRiskScopeFacts(field, before, after) {
  if (!before || !after) return before === after;
  if (field === "componentIds") return before.environment === after.environment
    && inventoryOperatingRevision(before) === inventoryOperatingRevision(after);
  return !riskFields[field]?.some((key) => !isDeepStrictEqual(before[key], after[key]));
}

export async function unresolvedRiskScopeChanges(loaded, byId, dated, scope, assessment, asOf, scopedAssessments = []) {
  const changes = Object.entries(scope).flatMap(([field, ids]) => [
    ...ids.filter((id) => !dated.scope[field].includes(id)
      || !sameRiskScopeFacts(field, dated.snapshot.byId.get(id), byId.get(id))),
    ...dated.scope[field].filter((id) => !ids.includes(id))
  ].map((id) => ({ id, field })));
  const assessedOutputs = new Set([...(assessment.newRiskIds || []), ...(assessment.changedRiskIds || [])]);
  const checked = (field, id) => field === "riskIds" && assessedOutputs.has(id)
    && Boolean(dated.approval.byId.get(id)) && sameRiskScopeFacts(field, dated.approval.byId.get(id), byId.get(id))
    || scopedAssessments.some(({ candidate, dated: scoped }) =>
    candidate.completedOn > assessment.completedOn && candidate[field]?.includes(id)
    && sameRiskScopeFacts(field, scoped.snapshot.byId.get(id), byId.get(id))
    && Boolean(scoped.snapshot.byId.get(id)));
  const reviewedComponents = new Set((await Promise.all(changes.filter(({ field }) => field === "componentIds").map(async ({ id }) => {
    if (checked("componentIds", id)) return id;
    const component = byId.get(id);
    const review = component?.periodImpactReview;
    return review?.conclusion === "no-material-change" && review.reviewedOn >= assessment.completedOn
      && review.effectiveOn >= assessment.completedOn && await periodImpactReviewCurrent(loaded, component, asOf) ? id : null;
  }))).filter(Boolean));
  if (reviewedComponents.size && loaded.root && !loaded.historicalCommit) {
    // An inventory decision cannot override an unresolved keyed Policy Event.
    const { planReconciliation } = await import("./reconciliation.js");
    const { candidates } = await planReconciliation(loaded);
    for (const candidate of candidates) {
      if (candidate.periodImpactKey && !checked("componentIds", candidate.subject.id)) reviewedComponents.delete(candidate.subject.id);
    }
  }
  return [...new Set(changes.filter(({ id, field }) => {
    if (field === "componentIds") return !reviewedComponents.has(id);
    if (checked(field, id)) return false;
    if (field !== "vendorIds") return true;
    const stillInScope = scope.vendorIds.includes(id) && dated.scope.vendorIds.includes(id);
    if (stillInScope && riskFields.vendorIds.some((key) => !["classificationId", "informationTypeIds"].includes(key)
      && !isDeepStrictEqual(dated.snapshot.byId.get(id)?.[key], byId.get(id)?.[key]))) return true;
    const added = scope.vendorIds.includes(id);
    const source = added ? byId : dated.snapshot.byId;
    const affected = (added ? scope : dated.scope).componentIds.filter((componentId) => source.get(componentId)?.vendorId === id);
    return !affected.length || affected.some((componentId) => !reviewedComponents.has(componentId));
  }).map(({ id }) => id))];
}
