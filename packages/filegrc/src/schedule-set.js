import { assessedApprovalProjection } from "./approval-change-assessment.js";
import { reviewHistoryContext, reviewHistoricalWorkspace } from "./historical-workspace.js";
import { isDeepStrictEqual } from "node:util";
import { parseCalendarDate } from "./recurrence.js";
import { resourceIndex } from "./resource-index.js";
import { calculationMemo } from "./calculation-cache.js";
import { personWasActiveOn } from "./soc2.js";
import { currentCalendarDate } from "./time.js";
import { modelSupports } from "../model/index.js";
import { recordBelongsToProgram } from "./program.js";
import { currentPartyPeople, queueOwnerPeople } from "./parties.js";
import { obligationRule } from "./obligation-rule.js";
import { governedContentBaseline, registerGovernedLookup } from "./governed-content-baseline.js";

export function scheduleSetRecords(loaded, program) {
  return calculationMemo(loaded, "schedule-set-records", [program], () => {
    const index = resourceIndex(loaded.resources);
    return index.ofType("obligation").filter((record) => recordBelongsToProgram(record, program, index.byId, loaded.model));
  });
}

export function scheduleSetInputs(loaded, program, options = {}) {
  const obligations = scheduleSetRecords(loaded, program).filter(({ id }) => !options.obligationIds || options.obligationIds.includes(id));
  const ids = new Set(obligations.flatMap((record) => [record.id, ...(record.ruleIds || []),
    ...(record.controlIds || []), ...(record.policyIds || []), ...(record.scopeResourceIds || []), record.templateResourceId]).filter(Boolean));
  for (const rule of resourceIndex(loaded.resources).related("obligation-rule", "obligationId", obligations.map(({ id }) => id))) {
    ids.add(rule.id);
    for (const id of rule.sourceResourceIds || []) ids.add(id);
  }
  const byId = resourceIndex(loaded.resources).byId;
  const pending = [...ids];
  const seen = new Set();
  for (let position = 0; position < pending.length; position += 1) {
    const id = pending[position];
    if (seen.has(id)) continue;
    seen.add(id);
    const record = byId.get(id);
    if (!record) continue;
    const related = [...(record.ownerIds || []), ...(record.approverIds || []), ...(record.approvedByIds || []),
      ...(record.policyIds || []), ...(record.relatedDocumentIds || []), ...(record.memberIds || []), ...(record.chairIds || []), record.holderId].filter(Boolean);
    for (const relatedId of related) { ids.add(relatedId); pending.push(relatedId); }
  }
  return loaded.resources.filter(({ id }) => ids.has(id)).map((record) => {
    const value = structuredClone(record);
    // Owner impact reviews assess continuity; they do not change schedule design.
    delete value.periodImpactReview;
    if (value.type === "obligation") delete value.completionResourceIds;
    // Content adoption is the cutover after this review, not a change to its approved design.
    if (["policy", "document", "training"].includes(value.type) && ["approved", "active"].includes(value.status)) {
      value.status = "approved";
      if (!options.legacyScheduleApprovalDates) delete value.approvedOn;
      for (const name of ["effectiveOn", "proposedEffectiveOn", "activationBasis", "activatedByIds", "activatedOn", "activatedContentRevisions"]) delete value[name];
    }
    return { record, value, includeContent: true };
  });
}

// An explicitly excluded proposal never became part of the adopted design.
// Preserve its exact reviewed facts when comparing an existing approval after
// withdrawal; every other current source fact and Markdown revision still binds.
export function scheduleSetWithoutExcludedWithdrawals(loaded, historical, review) {
  const previousById = resourceIndex(historical.resources).byId;
  const currentIndex = resourceIndex(loaded.resources);
  const byId = currentIndex.byId;
  const today = currentCalendarDate(loaded.workspace?.timezone || "UTC");
  const decisions = Array.isArray(review.scheduleDecisions) ? review.scheduleDecisions : [];
  const excluded = new Map(decisions.filter((decision) => decision?.disposition === "adopted")
    .flatMap((decision) => (Array.isArray(decision.excludedRuleIds) ? decision.excludedRuleIds : []).map((id) => [id, decision.obligationId])));
  let changed = false;
  const resources = loaded.resources.map((record) => {
    const previous = previousById.get(record.id);
    // The reviewed design already includes this approved successor. Closing its
    // predecessor after exact activation does not alter an adopted schedule.
    if (["policy", "document", "training"].includes(record.type) && record.status === "superseded"
      && previous?.status === "active" && previous.type === record.type) {
      const compared = { ...record, status: previous.status };
      delete compared.statusTransition;
      delete compared.periodImpactReview;
      const original = { ...previous }; delete original.statusTransition;
      delete original.periodImpactReview;
      const baseline = governedContentBaseline(record, registerGovernedLookup(byId, loaded), today, loaded.model);
      const successor = baseline;
      const approved = successor && previousById.get(successor.id);
      const design = (value) => {
        const result = { ...value };
        for (const key of ["status", "approvedOn", "effectiveOn", "proposedEffectiveOn", "activationBasis", "activatedByIds", "activatedOn", "activatedContentRevisions", "statusTransition", "periodImpactReview"]) delete result[key];
        return result;
      };
      if (isDeepStrictEqual(compared, original) && successor?.id !== record.id
        && approved?.type === record.type && ["approved", "active"].includes(approved.status)
        && isDeepStrictEqual(design(successor), design(approved))) {
        changed = true; return previous;
      }
    }
    if (record.type !== "obligation-rule" || record.status !== "withdrawn"
      || excluded.get(record.id) !== record.obligationId
      || previous?.type !== "obligation-rule" || !["proposed", "approved"].includes(previous.status)
      || previous.effectiveAt || previous.retiredOn
      || currentIndex.related("obligation-occurrence", "ruleId", [record.id]).length
      || !parseCalendarDate(record.withdrawnOn) || record.withdrawnOn > today
      || previous.approvedOn && record.withdrawnOn < previous.approvedOn
      || !Array.isArray(record.withdrawnByIds) || !record.withdrawnByIds.length
      || new Set(record.withdrawnByIds).size !== record.withdrawnByIds.length
      || record.withdrawnByIds.some((id) => !personWasActiveOn(byId.get(id), record.withdrawnOn))
      || typeof record.withdrawalReason !== "string" || !record.withdrawalReason.trim()) return record;
    const compared = { ...record, status: previous.status };
    for (const field of ["withdrawnByIds", "withdrawnOn", "withdrawalReason"]) delete compared[field];
    if (!isDeepStrictEqual(compared, previous)) return record;
    changed = true;
    return compared;
  });
  return changed ? { ...loaded, resources } : loaded;
}

export function scheduleReviewerConflicts(loaded, program) {
  const byId = resourceIndex(loaded.resources).byId;
  const controls = resourceIndex(loaded.resources).matchingIds("control", program?.controlIds || []);
  // Review the whole schedule population, including proposals. Queue Team
  // membership identifies notification recipients, not individual operators.
  // Control ownership and named schedule assignments still establish conflicts.
  return [...new Set([
    ...controls.flatMap((record) => [...currentPartyPeople(record.ownerIds || [], byId)]),
    ...scheduleSetRecords(loaded, program).flatMap((record) => [...queueOwnerPeople(record.ownerIds || [], byId)])
  ])].sort();
}

export function scheduleSetIssues(loaded, program, review, options = {}) {
  if (review?.scopeRevision && loaded.root && loaded.resources.some(record => record.type === "approval-change-assessment" && record.approvalId === review.id)) {
    const historical = reviewHistoricalWorkspace(reviewHistoryContext(loaded.root, loaded), review.scopeRevision);
    if (historical) loaded = assessedApprovalProjection(loaded, historical, review).loaded;
  }
  if (!modelSupports(loaded.model, "schedule-set-review")) return [];
  if (!review) return [{ code: "schedule-set-approval-required", resourceId: program?.id, message: "Review and independently approve the complete Program schedule set before activation." }];
  const obligations = scheduleSetRecords(loaded, program);
  const byId = resourceIndex(loaded.resources).byId;
  const rawDecisions = review?.scheduleDecisions;
  const decisions = Array.isArray(rawDecisions) ? rawDecisions.filter((value) => value && typeof value === "object" && !Array.isArray(value)) : [];
  const issues = [];
  const add = (id, message) => issues.push({ code: "unresolved-schedule-set", resourceId: id || program?.id, message });
  if (!Array.isArray(rawDecisions) || decisions.length !== rawDecisions.length) add(program?.id, "Schedule decisions must be an array of decision objects.");
  if (review?.scopeResourceIds?.length !== 1 || review.scopeResourceIds[0] !== program?.id) add(program?.id, "Schedule-set approval must cover exactly one selected Program.");
  const population = new Set(obligations.map(({ id }) => id));
  if (decisions.length !== population.size || new Set(decisions.map(({ obligationId }) => obligationId)).size !== population.size
    || decisions.some(({ obligationId }) => !population.has(obligationId))) add(program?.id, "Review every linked Obligation, including active schedules, proposals, and retired duplicates, once in this Program's schedule set.");
  const adopted = new Map();
  for (const decision of decisions) {
    const obligation = byId.get(decision.obligationId);
    if (!population.has(decision.obligationId)) continue;
    if (typeof decision.rationale !== "string" || !decision.rationale.trim()) add(obligation.id, `${obligation.title} needs a schedule disposition rationale.`);
    const rules = rulesFor(obligation, loaded);
    if (decision.disposition === "adopted") {
      const rule = options.at ? obligationRule(obligation, byId, { now: options.at }) : byId.get(obligation.activeRuleId);
      if (obligation.status !== "active" || (obligation.scheduleMode === "rule"
        && (!rule || rule.obligationId !== obligation.id || !["active", "retired"].includes(rule.status) || decision.ruleId !== obligation.activeRuleId || !reviewedRuleChainContains(obligation, decision.ruleId, rule.id, byId) || !rule.approvedByIds?.length || !rule.approvedOn))) {
        add(obligation.id, decision.ruleId !== obligation.activeRuleId && obligation.scheduleMode === "rule"
          ? `${obligation.title}: the schedule review must name the currently adopted rule. Independently review the current Program schedule set.`
          : options.at
            ? `${obligation.title} needs its adopted, approved rule effective at cutover.`
            : `${obligation.title} needs its currently adopted, approved rule. Review the current Program schedule set.`);
      } else if (rule && (rule.approvedOn > currentCalendarDate(rule.timezone || loaded.workspace?.timezone || "UTC")
        || !Array.isArray(rule.approvedByIds) || rule.approvedByIds.some((id) => !personWasActiveOn(byId.get(id), rule.approvedOn)))) {
        add(obligation.id, `${obligation.title} needs an actual rule approval by People active on its approval date.`);
      } else adopted.set(obligation.id, obligation);
      if (options.at && obligation.endsOn && obligation.endsOn < currentCalendarDate(loaded.workspace?.timezone || "UTC", new Date(options.at))) add(obligation.id, `${obligation.title} ends before the intended cutover.`);
      const excluded = Array.isArray(decision.excludedRuleIds) ? decision.excludedRuleIds : [];
      if (decision.excludedRuleIds !== undefined && !Array.isArray(decision.excludedRuleIds)) add(obligation.id, "Excluded rule IDs must be an array.");
      if (excluded.some((id) => !rules.some((rule) => rule.id === id && ["proposed", "approved", "withdrawn"].includes(rule.status)))
        || rules.some((rule) => ["proposed", "approved"].includes(rule.status) && rule.id !== decision.ruleId && !excluded.includes(rule.id))) {
        add(obligation.id, `${obligation.title} has unresolved rule proposals. Explicitly exclude unused proposals in the schedule review.`);
      }
    } else if (decision.disposition === "retired") {
      if (obligation.status !== "retired") add(obligation.id, `${obligation.title} must be retired before it can be reviewed as a retired duplicate.`);
    } else if (["replaced", "inapplicable"].includes(decision.disposition)) {
      if (!["proposed", "retired"].includes(obligation.status)) add(obligation.id, `${obligation.title} is an adopted operating schedule. Retire it before replacing or excluding it.`);
    } else add(obligation.id, `${obligation.title} needs an adopted, replaced, retired, or inapplicable decision.`);
  }
  for (const decision of decisions.filter(({ disposition }) => disposition === "replaced")) {
    const original = byId.get(decision.obligationId);
    const replacements = (Array.isArray(decision.replacementObligationIds) ? decision.replacementObligationIds : []).map((id) => adopted.get(id));
    if (!replacements.length || replacements.some((record) => !record)
      || (original?.controlIds || []).filter((id) => program.controlIds?.includes(id)).some((id) => !replacements.some((record) => record?.controlIds?.includes(id)))) {
      add(decision.obligationId, "A replacement must name adopted schedules covering the same selected Controls in this Program.");
    }
    if (original && !replacements.some((record) => {
      if (!record) return false;
      if (record.activityType === original.activityType) return true;
      const requiredTypes = loaded.model.obligationActivities?.[original.activityType]?.completionResourceTypes || original.customActivity?.completionResourceTypes || [];
      return record.activityType === "custom" && requiredTypes.length > 0
        && requiredTypes.every((type) => record.customActivity?.completionResourceTypes?.includes(type));
    })) add(decision.obligationId, "An adopted replacement must cover the original activity's required completion proof.");
    const originalRule = byId.get(original?.activeRuleId) || rulesFor(original, loaded)[0];
    const event = originalRule?.recurrence?.eventType || original?.recurrence?.eventType;
    const matching = replacements.filter((record) => {
      if (!record) return false;
      const rule = options.at ? obligationRule(record, byId, { now: options.at })
        : byId.get(decisions.find(({ obligationId }) => obligationId === record.id)?.ruleId);
      const sameEvent = (rule?.recurrence?.eventType || record.recurrence?.eventType) === event;
      const requiredTypes = loaded.model.obligationActivities?.[original?.activityType]?.completionResourceTypes || original?.customActivity?.completionResourceTypes || [];
      const sameProof = record.activityType === original?.activityType || record.activityType === "custom" && requiredTypes.length > 0 && requiredTypes.every((type) => record.customActivity?.completionResourceTypes?.includes(type));
      return sameEvent && sameProof;
    });
    const requiredRiskLevels = original?.eventRiskLevels?.length ? original.eventRiskLevels : loaded.model.resources.obligation.fields.eventRiskLevels.values;
    if (event && requiredRiskLevels.some((level) => !matching.some((record) => !record.eventRiskLevels?.length || record.eventRiskLevels.includes(level)))) add(decision.obligationId, "Adopted replacements must cover every required event risk level for the same event and completion proof.");
    if (event && !matching.length) add(decision.obligationId, `The replacement must cover the required ${event} event; otherwise record an explicit inapplicability decision.`);
  }
  return issues;
}

function rulesFor(obligation, loaded) {
  return resourceIndex(loaded.resources).related("obligation-rule", "obligationId", [obligation?.id]);
}

function reviewedRuleChainContains(obligation, headId, targetId, byId) {
  const seen = new Set();
  let rule = byId.get(headId);
  while (rule?.type === "obligation-rule" && rule.obligationId === obligation.id
    && ["active", "retired"].includes(rule.status) && !seen.has(rule.id)) {
    seen.add(rule.id);
    if (rule.id === targetId) return true;
    rule = byId.get(rule.supersedesId);
  }
  return false;
}
