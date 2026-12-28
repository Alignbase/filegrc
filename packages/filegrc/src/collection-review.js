import { assessedApprovalProjection } from "./approval-change-assessment.js";
import { reviewHistoryContext, reviewHistoricalWorkspace } from "./historical-workspace.js";
import { reviewPayloadPath } from "./collection-review-handoff.js";
import { scheduleReviewPacket, expandedScheduleDecisions } from "./schedule-review-packet.js";
import { firstOperatingTasks } from "./operating-preparation.js";
import { resourceIndex } from "./resource-index.js";
import { scheduleSetIssues, scheduleReviewerConflicts } from "./schedule-set.js";
import { calculationMemo, withAssessmentCache } from "./calculation-cache.js";
import { readFile } from "node:fs/promises";
import { modelSupports } from "../model/index.js";
import {
  collectionRevision,
  collectionReviewDecisionMatches,
  controlReviewerConflictIds,
  reviewedControlConflictIds
} from "./collection-revision.js";
import { collectionRecordProposals, retentionScheduleReviewScope, scopedCollectionRecords } from "./collection-scope.js";
import { applyResourceBatch, applyRetentionScheduleReviewBatch, contentRevision, INTERNAL_WORKFLOW_CAPABILITIES } from "./files.js";
import { getGitSummary } from "./git.js";
import { createResourceId } from "./id.js";
import { loadWorkspace } from "./workspace.js";
import { resolveProgram } from "./program.js";
import { currentCalendarDate } from "./time.js";
import { currentPartyPeople } from "./parties.js";
import { retentionScheduleApprovalIssues, operatingRetentionScheduleWorkspace } from "./retention-schedule-approval.js";
import { markdownEntries } from "./resource-markdown.js";
import { resolveDataPath } from "./paths.js";
import { calculateRevision, calculatedRevisionDiagnostic, displayRevision, revisionsMatch } from "./revisions.js";
import { personWasActiveOn } from "./soc2.js";
import { collectionChangesSinceReview } from "./collection-changes.js";

export { collectionRevision };

export function assessCollectionReviews(input, options = {}) {
  const loaded = input?.resources && input?.model && input?.entries
    ? input
    : null;
  if (!loaded) throw new Error("Collection review assessment requires a loaded workspace.");
  return withAssessmentCache(() => Object.keys(loaded.model.collectionReviews || {})
    .map((resourceType) => assessCollectionReview(loaded, resourceType, options)));
}

export function assessCollectionReview(loaded, resourceType, options = {}) {
  return withAssessmentCache(() => calculationMemo(loaded, "collection-review", [resourceType, options.programId], () =>
    assessCollectionReviewUncached(loaded, resourceType, options)));
}

export function collectionReviewIsComplete(loaded, resourceType, programId) {
  return withAssessmentCache(() => calculationMemo(loaded, "collection-review-complete", [resourceType, programId], () =>
    assessCollectionReviewUncached(loaded, resourceType, { programId, completeOnly: true }).complete));
}

function assessCollectionReviewUncached(loaded, resourceType, options) {
  const configuration = loaded.model.collectionReviews?.[resourceType];
  if (!configuration) return null;
  const program = resolveProgram(loaded, options.programId);
  const workspaceWideRetentionReview = resourceType === "retention-schedule-item"
    && modelSupports(loaded.model, "retention-schedule-approval");
  const retentionScope = workspaceWideRetentionReview ? retentionScheduleReviewScope(loaded) : null;
  const records = scopedCollectionRecords(loaded, resourceType, program);
  const reviewEntries = loaded.entries.filter(({ record }) => (
    record.type === "collection-review"
    && record.resourceType === resourceType
    && record.status !== "retired"
    && (workspaceWideRetentionReview
      || !modelSupports(loaded.model, "program-scope")
      || (record.scopeResourceIds || []).includes(program.id))
  ));
  const reviewEntry = workspaceWideRetentionReview
    ? reviewEntries.find(({ record }) => sameIds(record.scopeResourceIds, retentionScope.programIds)) || reviewEntries[0]
    : reviewEntries[0];
  const review = reviewEntry?.record || null;
  const authoritativeSourceId = review?.decision === "externally-managed"
    ? review.authoritativeComponentId || review.authoritativeSystemId
    : null;
  const allowedDecisions = configuration.decisions || ["complete"];
  const temporalReview = !modelSupports(loaded.model, "temporal-collection-reviews") || Boolean(
    review?.coverage?.kind === "as-of"
    && review.coverage.on === review.reviewedOn
    && review.knowledgeCutoffAt
    && Array.isArray(review.populationResourceIds)
    && (resourceType !== "retention-schedule-item" && Number(loaded.model.modelVersion) >= 11
      || sameIds(review.populationResourceIds, records.map(({ id }) => id)))
  );
  const scheduleTemporalReview = resourceType !== "obligation" || Boolean(
    review?.knowledgeCutoffAt && !Number.isNaN(new Date(review.knowledgeCutoffAt).getTime())
    && new Date(review.knowledgeCutoffAt) <= new Date()
    && currentCalendarDate(loaded.workspace?.timezone || "UTC", new Date(review.knowledgeCutoffAt)) === review.reviewedOn
  );
  const allowsEmptyCollection = allowedDecisions.some((decision) => (
    decision === "zero-population" || decision === "externally-managed"
  ));
  const scheduleConflicts = resourceType === "obligation" ? scheduleReviewerConflicts(loaded, program) : [];
  const scheduleConflictIds = new Set(scheduleConflicts);
  const reviewerEligibility = resourceType === "obligation"
    ? { reviewerConflictIds: scheduleConflicts, eligibleReviewerIds: resourceIndex(loaded.resources).ofType("person").filter(({ status }) => status === "active").map(({ id }) => id).filter((id) => !scheduleConflictIds.has(id)) }
    : resourceType === "control"
    ? assessControlReviewers(loaded, records)
    : resourceType === "retention-schedule-item" && modelSupports(loaded.model, "retention-schedule-approval")
      ? assessRetentionScheduleReviewers(loaded, records)
      : null;
  const reviewerConflicts = resourceType === "control" && Number(loaded.model.modelVersion) >= 11 && review
    ? reviewedControlConflictIds(loaded, review)
    : reviewerEligibility?.reviewerConflictIds || [];
  const reviewersEligible = !reviewerEligibility || Boolean(
    review?.reviewedByIds?.length
    && review.reviewedByIds.every((id) => (
      personWasActiveOn(loaded.resources.find((record) => record.id === id), review.reviewedOn)
      && !reviewerConflicts.includes(id)
    ))
  );
  const reviewScopeMatches = !workspaceWideRetentionReview
    || sameIds(review?.scopeResourceIds, retentionScope.programIds);
  if (options.completeOnly && !(review?.status === "active" && allowedDecisions.includes(review.decision)
    && temporalReview && scheduleTemporalReview && reviewScopeMatches && reviewersEligible)) return { complete: false };
  const currentRevision = collectionRevision(loaded, resourceType, {
    programId: program.id,
    authoritativeSourceId
  });
  const revisionMatches = collectionReviewDecisionMatches(
    loaded,
    resourceType,
    review,
    records,
    {
      programId: program.id,
      authoritativeSourceId,
      currentRevision
    }
  );
  if (options.completeOnly && !revisionMatches) return { complete: false };
  const approvalBasis = resourceType === "obligation" && review?.scopeRevision
    ? reviewHistoricalWorkspace(reviewHistoryContext(loaded.root, loaded), review.scopeRevision) : null;
  const changeAssessment = approvalBasis ? assessedApprovalProjection(loaded, approvalBasis, review) : { loaded, assessments: [] };
  const approvalIssues = resourceType === "obligation"
    ? scheduleSetIssues(changeAssessment.loaded, program, review)
    : resourceType === "retention-schedule-item" && modelSupports(loaded.model, "retention-schedule-approval")
    ? retentionScheduleApprovalIssues(loaded, retentionScope, records, {
        informationTypesReviewed: retentionScope.programIds.every((id) => (
          assessCollectionReview(loaded, "information-type", { programId: id }).complete
        )),
        approvalReview: review?.status === "active" ? review : null
      })
    : [];
  const proposalIssues = !options.completeOnly && resourceType === "retention-schedule-item" && modelSupports(loaded.model, "retention-schedule-approval")
    ? retentionScheduleApprovalIssues(loaded, retentionScope, records, {
        informationTypesReviewed: retentionScope.programIds.every((id) => assessCollectionReview(loaded, "information-type", { programId: id }).complete)
      }) : null;
  const recordProposals = collectionRecordProposals(loaded, resourceType, records, program);
  const incompleteRecordProposals = recordProposals.filter(({ complete: ready }) => !ready);
  const complete = Boolean(
    review?.status === "active"
    && allowedDecisions.includes(review.decision)
    && revisionMatches
    && temporalReview
    && scheduleTemporalReview
    && reviewScopeMatches
    && reviewersEligible
    && (resourceType !== "retention-schedule-item" && Number(loaded.model.modelVersion) >= 11
      || !incompleteRecordProposals.length)
    && !approvalIssues.length
  );
  if (options.completeOnly) return { complete };
  const stale = Boolean(
    review?.status === "active"
    && review.collectionRevision
    && (!revisionMatches || !reviewScopeMatches)
  );
  const changesSinceReview = stale
    ? collectionChangesSinceReview(loaded, resourceType, review, program.id)
    : null;
  const reviewRevision = reviewEntry ? calculateRevision("content", reviewEntry.source) : null;
  return {
    resourceType,
    programId: program.id,
    reviewPayloadPath: reviewPayloadPath(loaded.root, program.id, resourceType, currentRevision, reviewRevision),
    configuration,
    records,
    recordCount: records.length,
    ...(resourceType === "retention-schedule-item" ? { retentionApplications: loaded.resources.filter((item) => item.type === "retention-application" && item.status === "active").map((item) => ({ id: item.id, title: item.title, ruleId: item.ruleId, scopeResourceIds: item.scopeResourceIds, reviewedById: item.reviewedById, reviewedOn: item.reviewedOn })) } : {}),
    review,
    reviewRevision,
    approvalChangeAssessments: changeAssessment.assessments,
    reviewEntries,
    collectionRevision: currentRevision,
    changesSinceReview,
    revisionDiagnostic: calculatedRevisionDiagnostic("collection", review?.collectionRevision, currentRevision),
    status: complete ? "current" : stale ? "stale" : "review-required",
    complete,
    ...(reviewerEligibility || {}),
    ...(resourceType === "obligation" ? { scheduleReview: scheduleReviewPacket(loaded, program, review, reviewRevision) } : {}),
    ...(recordProposals.length ? { recordProposals, incompleteRecordProposals } : {}),
    ...(approvalIssues.length ? { approvalIssues } : {}),
    ...(proposalIssues ? { proposalIssues } : {}),
    message: complete
      ? `${configuration.title} were reviewed on ${review.reviewedOn}.`
      : proposalIssues && !proposalIssues.length && approvalIssues.length
        ? `The current retention proposals are ready for independent whole-schedule review. The prior whole-schedule approval does not approve this revision.${changesSinceReview ? ` ${changesSinceReview.summary}` : ""}`
      : approvalIssues.length
        ? `${approvalIssues[0].message}${changesSinceReview ? ` ${changesSinceReview.summary}` : ""}`
      : incompleteRecordProposals.length
        ? `Complete ${incompleteRecordProposals.length} ${configuration.title.toLowerCase()} ${incompleteRecordProposals.length === 1 ? "record proposal" : "record proposals"} before the collection review.`
      : revisionMatches && review?.status === "active" && !reviewersEligible
        ? resourceType === "retention-schedule-item"
          ? "Review the Data Retention Schedule again with a reviewer who does not own its governing document or an included schedule row."
          : "Review the Control collection again with a reviewer who does not own an included Control or its enabled Obligation."
      : stale
        ? `${configuration.title} changed after the last confirmation. ${changesSinceReview.summary} Stored revision: ${displayRevision(review.collectionRevision)}. Current revision: ${displayRevision(currentRevision)}. Review the current records again.`
        : !records.length && !allowsEmptyCollection
          ? `Add at least one ${loaded.model.resources[resourceType].title.toLowerCase()} before confirming this collection.`
        : `Review ${configuration.title.toLowerCase()} before this page can be ready.`
  };
}

export function retentionScheduleIsAuthoritative(loaded, program) {
  return !modelSupports(loaded.model, "retention-schedule-approval")
    || assessCollectionReview(operatingRetentionScheduleWorkspace(loaded), "retention-schedule-item", { programId: program?.id }).complete;
}

export async function scaffoldCollectionReview(input = process.cwd(), options = {}) {
  return withAssessmentCache(() => scaffoldCollectionReviewUncached(input, options));
}

async function scaffoldCollectionReviewUncached(input, options) {
  const loaded = await loadWorkspace(input);
  const program = resolveProgram(loaded, options.programId);
  const resourceType = requiredType(loaded, options.resourceType);
  const assessment = assessCollectionReview(loaded, resourceType, { programId: program.id });
  await requireControlReviewReady(loaded, resourceType, program.id);
  const allowedDecisions = assessment.configuration.decisions || ["complete"];
  const now = options.now ? new Date(options.now) : new Date();
  if (Number.isNaN(now.getTime())) throw new Error("A valid Collection Review time is required.");
  const priorReview = assessment.review;
  const v4 = modelSupports(loaded.model, "program-scope");
  const priorAuthoritativeSourceId = priorReview?.authoritativeComponentId || priorReview?.authoritativeSystemId || null;
  const priorAuthoritativeSourceActive = priorReview?.decision !== "externally-managed" || loaded.resources.some((record) => (
    record.type === (v4 ? "component" : "system")
    && record.id === priorAuthoritativeSourceId
    && record.status === "active"
  ));
  const priorDecisionStillValid = allowedDecisions.includes(priorReview?.decision)
    && priorAuthoritativeSourceActive
    && (assessment.records.length
      ? priorReview.decision !== "zero-population"
      : priorReview.decision !== "complete");
  const preservedAuthoritativeSourceId = priorDecisionStillValid && priorReview.decision === "externally-managed"
    ? priorAuthoritativeSourceId
    : null;
  return {
    resourceType,
    ...(resourceType === "obligation" ? { programId: program.id, ...(options.includeOperatingPreview !== false ? { firstOperatingTasks: firstOperatingTasks(loaded, program) } : {}), scheduleReview: assessment.scheduleReview, confirmUnchangedSchedules: false, expectedPriorReviewRevision: assessment.reviewRevision } : {}),
    ...(resourceType === "obligation" ? { scheduleDecisions: assessment.records.map((record) => ({ obligationId: record.id, disposition: null, ...(record.activeRuleId ? { ruleId: record.activeRuleId } : {}), rationale: null })) } : {}),
    ...(assessment.changesSinceReview ? { changesSinceReview: assessment.changesSinceReview } : {}),
    ...(resourceType === "retention-schedule-item" ? { retentionApplications: assessment.retentionApplications, applicationOversight: "Review current owner applications during periodic independent schedule oversight. These decisions preserve unchanged approved rules and do not create a new approval request for each service." } : {}),
    decision: priorDecisionStillValid ? priorReview.decision : (assessment.records.length
      ? "complete"
      : allowedDecisions.includes("zero-population") ? "zero-population" : null),
    rationale: null,
    ...(priorReview?.status === "active" && priorReview.reviewedOn && priorReview.reviewedByIds?.length && resourceType !== "obligation" ? { priorReview: { id: priorReview.id, rationale: priorReview.rationale, reviewedByIds: priorReview.reviewedByIds, reviewedOn: priorReview.reviewedOn } } : {}),
    reviewedByIds: [],
    reviewedOn: null,
    ...(resourceType === "obligation" || resourceType === "retention-schedule-item" && modelSupports(loaded.model, "retention-schedule-approval")
      ? { expectedCollectionRevision: assessment.collectionRevision }
      : {}),
    ...(v4
      ? { authoritativeComponentId: preservedAuthoritativeSourceId }
      : { authoritativeSystemId: preservedAuthoritativeSourceId })
  };
}

export async function planCollectionReview(input = process.cwd(), options = {}) {
  return withAssessmentCache(() => planCollectionReviewUncached(input, options));
}

async function planCollectionReviewUncached(input, options) {
  const loaded = await loadWorkspace(input);
  const program = resolveProgram(loaded, options.programId);
  const resourceType = requiredType(loaded, options.resourceType);
  const workspaceWideRetentionReview = resourceType === "retention-schedule-item"
    && modelSupports(loaded.model, "retention-schedule-approval");
  const retentionScope = workspaceWideRetentionReview ? retentionScheduleReviewScope(loaded) : null;
  const assessment = assessCollectionReview(loaded, resourceType, { programId: program.id });
  if (options.expectedCollectionRevision && !revisionsMatch("collection", options.expectedCollectionRevision, assessment.collectionRevision)) {
    throw new Error(`${assessment.configuration.title} changed after it was displayed. Reload and review the current revision before approving it.`);
  }
  if (resourceType === "retention-schedule-item" && modelSupports(loaded.model, "retention-schedule-approval") && !options.expectedCollectionRevision) {
    throw new Error("Data Retention Schedule approval requires the displayed collection revision. Reload or scaffold the current review before approving it.");
  }
  let reaffirmedScheduleDecisions = 0;
  if (resourceType === "obligation") {
    if (!options.expectedCollectionRevision) throw new Error("Schedule-set approval requires the displayed exact collection revision.");
    const explicitIds = new Set((Array.isArray(options.scheduleDecisions) ? options.scheduleDecisions : [])
      .filter((decision) => decision?.disposition).map(({ obligationId }) => obligationId));
    options = { ...options, scheduleDecisions: expandedScheduleDecisions(loaded, program, assessment, options) };
    reaffirmedScheduleDecisions = options.confirmUnchangedSchedules === true && Array.isArray(options.scheduleDecisions)
      ? options.scheduleDecisions.filter((decision) => !explicitIds.has(decision?.obligationId)).length : 0;
    const issues = scheduleSetIssues(loaded, program, { scopeResourceIds: [program.id], scheduleDecisions: options.scheduleDecisions });
    if (issues.length) {
      const compactHint = options.confirmUnchangedSchedules !== true && assessment.scheduleReview.counts.unchanged > 0
        && Array.isArray(options.scheduleDecisions) && options.scheduleDecisions.length < assessment.records.length
        ? " This compact review omits unchanged rows. After reviewing them, set confirmUnchangedSchedules to true and retain expectedPriorReviewRevision and expectedCollectionRevision, or supply an explicit decision for every schedule." : "";
      throw new Error(issues[0].message + compactHint);
    }
    if (!(options.reviewedByIds || []).length || options.reviewedByIds.some((id) => !assessment.eligibleReviewerIds.includes(id))) throw new Error("Schedule-set approval needs an independent active Person who does not own the selected Controls or schedules.");
  }
  await requireControlReviewReady(loaded, resourceType, program.id);
  await requireRetentionScheduleReady(loaded, resourceType, program, retentionScope);
  requireCollectionRecordProposalsReady(assessment);
  const configuration = assessment.configuration;
  const decision = String(options.decision || "").trim();
  const rationale = String(options.rationale || "").trim();
  const reviewedByIds = [...new Set((options.reviewedByIds || []).map(String).filter(Boolean))];
  const reviewedOn = String(options.reviewedOn || "").trim();
  const temporalReviews = modelSupports(loaded.model, "temporal-collection-reviews");
  const now = options.now ? new Date(options.now) : new Date();
  if (Number.isNaN(now.getTime())) throw new Error("A valid Collection Review time is required.");
  const today = currentCalendarDate(loaded.workspace.timezone, now);
  const gitSummary = getGitSummary(loaded.root);
  if (temporalReviews && (!gitSummary.available || !gitSummary.clean || !gitSummary.commit)) {
    throw new Error("Commit the current workspace before recording a Collection Review so its scope revision is retrievable from Git.");
  }
  const scopeRevision = temporalReviews
    ? gitSummary.commit
    : String(options.scopeRevision || gitSummary.commit || "uncommitted").trim();
  const v4 = modelSupports(loaded.model, "program-scope");
  const authoritativeSourceId = String(v4 ? options.authoritativeComponentId : options.authoritativeSystemId || "").trim();
  if (!(configuration.decisions || ["complete"]).includes(decision)) {
    throw new Error(
      `${configuration.title} review must use one of: ${(configuration.decisions || ["complete"]).join(", ")}.`
    );
  }
  if (!assessment.records.length && decision === "complete") {
    const emptyDecisions = (configuration.decisions || []).filter((value) => (
      value === "zero-population" || value === "externally-managed"
    ));
    throw new Error(emptyDecisions.length
      ? `${configuration.title} has no records. Use one of the allowed empty-collection conclusions: ${emptyDecisions.join(", ")}.`
      : `${configuration.title} has no records. Add the required records before confirming this collection.`);
  }
  if (assessment.records.length && decision === "zero-population") {
    throw new Error(`${configuration.title} has ${assessment.records.length} records and cannot be confirmed as a zero population.`);
  }
  if (!rationale || !reviewedByIds.length || !reviewedOn) {
    throw new Error(`${configuration.title} review needs review notes, a reviewer, and a review date.`);
  }
  if (resourceType === "control") {
    const eligible = new Set(assessment.eligibleReviewerIds || []);
    const conflicts = reviewedByIds.filter((id) => !eligible.has(id));
    if (conflicts.length) {
      throw new Error(`Control collection review needs a reviewer who does not own an included Control or its enabled Obligation: ${conflicts.join(", ")}.`);
    }
  }
  if (resourceType === "retention-schedule-item" && modelSupports(loaded.model, "retention-schedule-approval")) {
    const eligible = new Set(assessment.eligibleReviewerIds || []);
    const conflicts = reviewedByIds.filter((id) => !eligible.has(id));
    if (conflicts.length) {
      throw new Error(`Data Retention Schedule approval needs a reviewer who does not own its governing document or an included schedule row: ${conflicts.join(", ")}.`);
    }
  }
  if (temporalReviews) {
    if (reviewedOn !== today) {
      throw new Error("A current Collection Review must use today's workspace-local review date. Reconstruct an older population from Git history instead of backdating today's files.");
    }
    if (options.scopeRevision && options.scopeRevision !== scopeRevision) {
      throw new Error("Collection Review scope revision is derived from Git and cannot be supplied.");
    }
  }
  if (decision === "externally-managed") {
    const system = loaded.resources.find((record) => (
      record.type === (v4 ? "component" : "system")
      && record.id === authoritativeSourceId
      && record.status === "active"
    ));
    if (!system) throw new Error(`${configuration.title} review needs an active authoritative ${v4 ? "Component" : "System"}.`);
  }
  const currentRevision = collectionRevision(loaded, resourceType, {
    programId: program.id,
    authoritativeSourceId: decision === "externally-managed" ? authoritativeSourceId : null
  });
  const existing = assessment.review;
  const existingEntries = workspaceWideRetentionReview
    ? assessment.reviewEntries
    : assessment.reviewEntries.filter(({ record }) => record.id === existing?.id);
  const preservesReviewHistory = temporalReviews;
  const record = {
    ...(!existing ? {
      id: modelSupports(loaded.model, "program-scope")
        ? createResourceId(
            "collection-review",
            `${program.id} ${configuration.title} review`,
            loaded.resources.map(({ id }) => id)
          )
        : `collection-review-${resourceType}`,
      type: "collection-review",
      title: `${configuration.title} review`,
      resourceType,
      scopeResourceIds: workspaceWideRetentionReview ? retentionScope.programIds : [program.id]
    } : preservesReviewHistory ? {
      ...existing,
      id: createResourceId(
        "collection-review",
        `${configuration.title} review ${reviewedOn}`,
        loaded.resources.map(({ id }) => id)
      ),
      supersedesId: existing.id
    } : existing),
    status: "active",
    decision,
    rationale,
    reviewedByIds,
    reviewedOn,
    ...(resourceType === "obligation" ? { scheduleDecisions: structuredClone(options.scheduleDecisions || []) } : {}),
    collectionRevision: currentRevision,
    scopeRevision,
    ...(workspaceWideRetentionReview ? { scopeResourceIds: retentionScope.programIds } : {}),
    ...(temporalReviews ? {
      coverage: { kind: "as-of", on: reviewedOn },
      knowledgeCutoffAt: now.toISOString(),
      populationResourceIds: assessment.records.map(({ id }) => id).sort()
    } : {}),
    ...(decision === "externally-managed"
      ? { [v4 ? "authoritativeComponentId" : "authoritativeSystemId"]: authoritativeSourceId }
      : {})
  };
  if (decision !== "externally-managed") {
    delete record.authoritativeSystemId;
    delete record.authoritativeComponentId;
  }
  const creates = !existing || preservesReviewHistory ? [record] : [];
  const updates = !existing || preservesReviewHistory ? [] : [record];
  const expectedRevisions = Object.fromEntries(existingEntries.map((entry) => [
    entry.record.id,
    entry.record.id === existing?.id && options.expectedRevision
      ? options.expectedRevision
      : calculateRevision("content", entry.source)
  ]));
  if (existingEntries.length && preservesReviewHistory) {
    for (const entry of existingEntries) {
      updates.push({
        ...entry.record,
        status: "retired",
        statusTransition: {
          changedByIds: reviewedByIds,
          changedOn: reviewedOn,
          reason: `Superseded by ${record.id}.`
        }
      });
    }
  }
  if (resourceType === "retention-schedule-item" && modelSupports(loaded.model, "retention-schedule-approval")) {
    const scheduleEntry = loaded.entries.find(({ record: candidate }) => (
      candidate.type === "document"
      && candidate.documentKind === "schedule"
      && candidate.workflowScope === "program"
      && !["superseded", "retired"].includes(candidate.status)
    ));
    if (scheduleEntry && ["draft", "approved", "active"].includes(scheduleEntry.record.status)) {
      const currentContentRevisions = await contentRevisions(loaded, scheduleEntry.record);
      const approvedSchedule = {
        ...scheduleEntry.record,
        status: "approved",
        approverIds: reviewedByIds,
        approvedOn: reviewedOn,
        approvedContentRevisions: currentContentRevisions
      };
      for (const field of [
        "activationBasis",
        "activatedByIds",
        "activatedOn",
        "activatedContentRevisions",
        "effectiveOn",
        "statusTransition"
      ]) delete approvedSchedule[field];
      updates.push(approvedSchedule);
      expectedRevisions[scheduleEntry.record.id] = scheduleEntry.revision;
    }
  }
  return {
    operation: "collection-review",
    reviewSummary: { programId: program.id, priorReviewId: assessment.review?.id || null, expectedPriorReviewRevision: assessment.reviewRevision,
      expectedCollectionRevision: currentRevision, populationCount: assessment.records.length,
      ...(resourceType === "obligation" ? { decisionCounts: { ...assessment.scheduleReview.counts,
        reaffirmed: reaffirmedScheduleDecisions,
        explicit: record.scheduleDecisions.length - reaffirmedScheduleDecisions } } : {}) },
    ...(resourceType === "obligation" && options.includeOperatingPreview !== false ? { firstOperatingTasks: firstOperatingTasks(loaded, program) } : {}),
    resourceType,
    assessment,
    changes: {
      ...(creates.length ? { create: creates } : {}),
      ...(updates.length ? { update: updates } : {}),
      ...(Object.keys(expectedRevisions).length ? { expectedRevisions } : {}),
      validateWholeWorkspace: true,
      workflowCapability: INTERNAL_WORKFLOW_CAPABILITIES.collectionReviewReassessment
    }
  };
}

function requireCollectionRecordProposalsReady(assessment) {
  const incomplete = assessment.incompleteRecordProposals || [];
  if (!incomplete.length) return;
  throw new Error(
    `Complete every ${assessment.configuration.title.toLowerCase()} record proposal before the collection review. Remaining: ${incomplete.map(({ title }) => title).join(", ")}.`
  );
}

async function contentRevisions(loaded, record) {
  const revisions = {};
  for (const markdown of markdownEntries(loaded.model, record)) {
    const source = await readFile(resolveDataPath(loaded.root, markdown.path), "utf8");
    revisions[markdown.path] = contentRevision(source);
  }
  return revisions;
}

async function requireControlReviewReady(loaded, resourceType, programId) {
  if (resourceType !== "control") return;
  const { assessProgramReadiness } = await import("./program-readiness.js");
  const readiness = await assessProgramReadiness(loaded, { programId });
  if (!readiness.controlReviewReady) {
    throw new Error("Complete the Step 3 implementation work before recording the Control collection review. Program content activation follows this review.");
  }
}

async function requireRetentionScheduleReady(loaded, resourceType, program, retentionScope) {
  if (resourceType !== "retention-schedule-item" || !modelSupports(loaded.model, "retention-schedule-approval")) return;
  const rows = scopedCollectionRecords(loaded, resourceType, program);
  const approvalIssues = retentionScheduleApprovalIssues(loaded, retentionScope || program, rows, {
    informationTypesReviewed: (retentionScope?.programIds || [program.id]).every((id) => (
      assessCollectionReview(loaded, "information-type", { programId: id }).complete
    ))
  });
  if (approvalIssues.length) throw new Error(approvalIssues[0].message);
}

function assessControlReviewers(loaded, controls) {
  const conflictIds = new Set(controlReviewerConflictIds(loaded, controls));
  const people = resourceIndex(loaded.resources).ofType("person").filter(({ status }) => status === "active");
  return {
    eligibleReviewerIds: people.map(({ id }) => id).filter((id) => !conflictIds.has(id)),
    reviewerConflictIds: [...conflictIds].sort()
  };
}

function assessRetentionScheduleReviewers(loaded, rows) {
  const byId = resourceIndex(loaded.resources).byId;
  const conflictIds = new Set();
  const schedules = resourceIndex(loaded.resources).ofType("document").filter((record) => (
    record.documentKind === "schedule"
    && record.workflowScope === "program"
    && !["superseded", "retired"].includes(record.status)
  ));
  for (const record of [...schedules, ...rows]) {
    for (const id of currentPartyPeople(record.ownerIds || [], byId)) conflictIds.add(id);
  }
  const people = resourceIndex(loaded.resources).ofType("person").filter(({ status }) => status === "active");
  return {
    eligibleReviewerIds: people.map(({ id }) => id).filter((id) => !conflictIds.has(id)),
    reviewerConflictIds: [...conflictIds].sort()
  };
}

function sameIds(left = [], right = []) {
  return JSON.stringify([...left].sort()) === JSON.stringify([...right].sort());
}

export async function applyCollectionReview(input = process.cwd(), options = {}) {
  if (options.confirmed !== true) {
    throw new Error("Preview the collection review and confirm the write.");
  }
  const plan = await planCollectionReview(input, options);
  const result = plan.resourceType === "retention-schedule-item"
    ? await applyRetentionScheduleReviewBatch(input, plan.changes)
    : await applyResourceBatch(input, plan.changes);
  const loaded = await loadWorkspace(input);
  return {
    ...plan,
    result,
    assessment: assessCollectionReview(loaded, plan.resourceType, { programId: options.programId })
  };
}

function requiredType(loaded, value) {
  const resourceType = String(value || "").trim();
  if (!loaded.model.collectionReviews?.[resourceType]) {
    throw new Error(
      `Collection review type must be one of: ${Object.keys(loaded.model.collectionReviews || {}).join(", ")}.`
    );
  }
  return resourceType;
}
