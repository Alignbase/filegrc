import { initialWindowReplacement, initialWindowRule, INITIAL_WINDOW_CUTOVER } from "./obligation-initial-window.js";
import { isDeepStrictEqual } from "node:util";
import { withAssessmentCache, calculationMemo } from "./calculation-cache.js";
import { registerGovernedLookup, governedLookupWorkspace, governedContentBaseline, governedContentOperatingOrigin } from "./governed-content-baseline.js";
import { reviewHistoryContext, reviewHistoricalWorkspace } from "./historical-workspace.js";
import { recordedCorrectionPopulation, currentSnapshotPopulation, samePopulation } from "./obligation-snapshot.js";
import { getGitSummary, isDataHistoryAncestor } from "./git.js";
import { populationCutoffDate, populationIsFinal, wholePeriodCoverage, completionCoversRequiredPeriod, requiredPeriodIsFinal, wholePeriodOccurrenceWindowIssue } from "./obligation-timing.js";
import { occurrenceSelectorPopulation } from "./obligation-population.js";
import { occurrenceCompletionContext } from "./obligation-completion-context.js";
import { assessProgramAccessReview, providerAccessControls } from "./provider-access-completion.js";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { attestationBindingIssue } from "./attestation-integrity.js";
import { preparationEvidenceIssues } from "./preparation-evidence.js";
import { assertHistoricalRecordValid, historicalOccurrenceScheduleBindingMatches, historicalOccurrenceScheduleBasis } from "./validate.js";
import { markdownEntries, resourceDataPath } from "./resource-markdown.js";
import { resourceIndex } from "./resource-index.js";
import { scaffoldResourceMutation } from "./agent.js";
import { createResourceId } from "./id.js";
import {
  applyResourceBatch,
  createResource,
  createResourceAndLink,
  createResources,
  INTERNAL_WORKFLOW_CAPABILITIES,
  updateResource
} from "./files.js";
import { loadModel, modelSupports } from "../model/index.js";
import { coverageEnd, coverageStart } from "./coverage.js";
import {
  addCalendarDays,
  calendarDayDifference,
  calendarOccurrence,
  calendarOccurrenceIndex,
  nextCalendarOccurrence,
  parseCalendarDate,
  validCalendarRecurrence
} from "./recurrence.js";
import { currentCalendarDate, isRfc3339Timestamp, localDateTimeValue, timestampFromLocalDateTime } from "./time.js";
import { loadWorkspace } from "./workspace.js";
import { obligationRule, obligationRuleRecurrence } from "./obligation-rule.js";
import { governedContentIsOperating, obligationGovernedContent, obligationProgramStatus } from "./program-lifecycle.js";
import { recordProgramRelationships, recordBelongsToProgram, resolveProgram } from "./program.js";
import { currentPartyPeople } from "./parties.js";
import { serializeWorkspaceMutation } from "./mutation.js";
import { collectionReviewRevision, historicalCollectionReviewSnapshot } from "./collection-review-integrity.js";
import { bindAttestationReportingRouteSet, reportingRouteRevision } from "./reporting-route-integrity.js";
import { selectScopedCollectionRecords } from "./collection-scope.js";
import { occurrenceMemberIsResolved } from "./obligation-members.js";
import { calculateRevision, revisionsMatch } from "./revisions.js";

const COMPLETION_DATE_FIELDS = [
  "completedOn",
  "performedOn",
  "reviewedOn",
  "occurredOn",
  "collectedOn",
  "verifiedOn",
  "approvedOn",
  "submittedOn",
  "closedOn",
  "reportDate"
];
const COMPLETION_TIMESTAMP_FIELDS = [
  "completedAt",
  "endedAt",
  "closedAt",
  "provisionedOn",
  "deprovisionedOn"
];
const MAX_PLANNED_ITEMS = 10_000;
const CONTINUITY_RULE_PLAN = Symbol("continuity-rule-plan");
const INITIAL_WINDOW_PLAN = Symbol("initial-window-plan");
const SCAFFOLDED_COMPLETION_TYPES = new Set([
  "access-review", "attestation", "backup-test", "control-activity", "control-test",
  "evidence", "exercise", "meeting", "penetration-test", "policy-review",
  "risk-assessment", "vendor-review", "vulnerability-scan"
]);

export function planObligations(resources, options = {}) {
  return withAssessmentCache(() => planObligationsUncached(resources, options));
}

function planObligationsUncached(resources, options) {
  const records = resources.map((item) => item?.record ?? item).filter(Boolean);
  const workspace = records.find((record) => record.type === "workspace");
  const programs = records.filter((record) => record.type === "program" && record.status !== "retired");
  const legacyProgram = programs.length === 0 && workspace && (!options.programId || options.programId === workspace.id)
    ? workspace
    : null;
  let program = programs.find(({ id }) => id === options.programId) || (programs.length === 1 ? programs[0] : legacyProgram);
  if (
    options.programId
    && !programs.some(({ id }) => id === options.programId)
    && options.programId !== legacyProgram?.id
    && !(options.programId === "program-unconfigured" && programs.length === 0)
  ) {
    throw new Error(`Program "${options.programId}" was not found or is retired.`);
  }
  const declaredModelVersion = records.find((record) => record.type === "workspace")?.dataModelVersion;
  const model = options.model || (declaredModelVersion ? loadModel(declaredModelVersion) : null);
  if (!model) {
    throw new Error(
      "Obligation planning requires options.model or a Workspace record with dataModelVersion."
    );
  }
  if (programs.length && modelSupports(model, "program-scope")) {
    program = resolveProgram({ resources: records, workspace, model }, options.programId);
  }
  if (!program && programs.length > 1) {
    throw new Error("Obligation planning requires programId when more than one Program is active.");
  }
  const asOf = requireDate(options.asOf ?? currentCalendarDate(workspace?.timezone || "UTC"), "as-of date");
  const defaultNow = asOf === currentCalendarDate(workspace?.timezone || "UTC")
    ? new Date().toISOString()
    : timestampFromLocalDateTime(`${asOf}T23:59:59`, workspace?.timezone || "UTC");
  const now = requireTimestamp(options.now ?? defaultNow, "current timestamp");
  const through = requireDate(options.through ?? addCalendarDays(asOf, 90), "through date");
  const requestedFrom = options.from ? requireDate(options.from, "from date") : null;
  if (through < asOf && !requestedFrom) throw new Error("The through date must not be before the as-of date.");
  if (requestedFrom && through < requestedFrom) throw new Error("The through date must not be before the from date.");
  const byId = registerGovernedLookup(new Map(records.map((record) => [record.id, record])), options.loaded || { root: options.root, resources: records, model, workspace });
  const obligationProgram = program && options.additionalControlIds?.length
    ? { ...program, controlIds: [...new Set([...(program.controlIds || []), ...options.additionalControlIds])] }
    : program;
  const obligations = records.filter((record) => (
    record.type === "obligation"
    && ["active", "proposed"].includes(record.status)
    && obligationBelongsToProgram(record, obligationProgram, byId, model)
    && (!options[CONTINUITY_RULE_PLAN] || record.id === options[CONTINUITY_RULE_PLAN].obligationId)
    && (!options[INITIAL_WINDOW_PLAN] || record.id === options[INITIAL_WINDOW_PLAN].obligationId)
  ));
  const programStatusByObligationId = new Map(obligations.map((obligation) => [
    obligation.id, obligationProgramStatus(obligation, byId, asOf, model, now)
  ]));
  if (obligations.length > MAX_PLANNED_ITEMS) {
    throw new Error(`The obligation query must be narrowed; it includes more than ${MAX_PLANNED_ITEMS.toLocaleString("en-US")} active obligations.`);
  }
  const calendarItems = [];
  const cycleStartsByOccurrenceId = new Map();
  const cycleContinuityByOccurrenceId = new Map();
  const plannedOccurrenceKeys = new Set();
  const triggerGroups = new Map();
  let scannedCalendarOccurrences = 0;
  const scanCalendarWindow = (recurrence, window, index) => {
    if (scannedCalendarOccurrences++ >= MAX_PLANNED_ITEMS) {
      throw new Error(`The obligation query must be narrowed; it scans more than ${MAX_PLANNED_ITEMS.toLocaleString("en-US")} calendar occurrences.`);
    }
    return calendarWindow(recurrence, window, index);
  };

  for (const obligation of obligations) {
    const obligationCalendarStart = calendarItems.length;
    const selectedRule = byId.get(obligation.activeRuleId);
    const planningRule = options[INITIAL_WINDOW_PLAN] ? byId.get(options[INITIAL_WINDOW_PLAN].ruleId) : options[CONTINUITY_RULE_PLAN]
      ? byId.get(options[CONTINUITY_RULE_PLAN].ruleId)
      : obligation.scheduleMode === "rule"
      ? obligationRule(obligation, byId, { now, includeProposed: true })
        || (selectedRule?.status === "active" && selectedRule.effectiveAt
          && new Date(selectedRule.effectiveAt) > new Date(now) ? selectedRule : null)
      : null;
    let rule = planningRule;
    let schedule = rule || obligation;
    const activity = obligationActivity(model, obligation);
    const expectedCompletionTypes = activity.completionResourceTypes;
    const programStatus = programStatusByObligationId.get(obligation.id);
    const programBlocker = programStatus === "proposed" ? obligationProgramBlocker(obligation, byId, asOf, model, now) : null;
    if (schedule.recurrence?.mode === "event" && schedule.recurrence.eventType) {
      const eventType = schedule.recurrence.eventType;
      const group = triggerGroups.get(eventType) ?? {
        eventType,
        title: model.policyEvents?.[eventType]?.title || humanize(eventType),
        prompt: obligation.triggerPrompt || model.policyEvents?.[eventType]?.title || humanize(eventType),
        policyIds: [],
        obligationIds: [],
        programStatus,
        steps: []
      };
      if (programStatus === "proposed") group.programStatus = "proposed";
      group.policyIds.push(...(obligation.policyIds || []));
      group.obligationIds.push(obligation.id);
      group.steps.push({
        obligationId: obligation.id,
        ruleId: rule?.id || null,
        ruleStatus: rule?.status || null,
        programBlocker,
        title: obligation.title,
        activityType: obligation.activityType,
        ownerIds: obligation.ownerIds || [],
        policyIds: obligation.policyIds || [],
        controlIds: obligation.controlIds || [],
        scopeResourceIds: obligation.scopeResourceIds || [],
        eventRiskLevels: obligation.eventRiskLevels || [],
        templateResourceId: obligation.templateResourceId || null,
        completionResourceTypes: expectedCompletionTypes,
        completionType: preferredCompletionType(activity, obligation, byId),
        completionProfile: activity.completionProfile || null,
        programStatus,
        window: normalizedEventWindow(schedule.window)
      });
      triggerGroups.set(eventType, group);
      continue;
    }

    const configuredAnchor = schedule.recurrence?.anchorDate || schedule.startsOn;
    const { recurrence, activationDate: regularActivation, continuityPreserved } = obligationScheduleRecurrence(
      obligation, rule, byId, model, workspace?.timezone || "UTC", new Set(), asOf
    );
    const activationDate = options[INITIAL_WINDOW_PLAN]?.window.dueWindowStart || regularActivation;
    if (!validCalendarRecurrence(recurrence)) continue;
    const from = options[INITIAL_WINDOW_PLAN] ? requestedFrom || activationDate : rule
      ? [requestedFrom || recurrence.anchorDate, activationDate].filter(Boolean).sort().at(-1)
      : requestedFrom || recurrence.anchorDate;
    let index = options[INITIAL_WINDOW_PLAN] ? 0 : Math.max(0, calendarOccurrenceIndex(recurrence, from));
    while (index > 0) {
      const previousWindow = scanCalendarWindow(recurrence, schedule.window, index);
      if (!previousWindow || previousWindow.overdueOn <= from) break;
      index -= 1;
    }
    for (; ; index += 1) {
      if (options[INITIAL_WINDOW_PLAN] && index > 0) break;
      const window = options[INITIAL_WINDOW_PLAN] ? { ...options[INITIAL_WINDOW_PLAN].window } : scanCalendarWindow(recurrence, schedule.window, index);
      if (!window || window.dueWindowStart > through) break;
      const cycleWindowStart = window.dueWindowStart;
      rule = planningRule;
      if (["correct-open-window", "keep-open-window"].includes(rule?.cutoverDecision)) {
        const continuingRuleIds = new Set(calendarContinuityRules(obligation, rule, byId, workspace?.timezone || "UTC").map(({ id }) => id));
        const retained = records.find(record => record.type === "obligation-occurrence"
          && record.status !== "superseded" && record.obligationId === obligation.id
          && continuingRuleIds.has(record.ruleId)
          && record.programId === (program?.id || workspace?.id || "workspace")
          && record.coverage?.kind === "range" && record.coverage.endsOn === window.dueWindowEnd
          && record.coverage.startsOn >= window.dueWindowStart && record.coverage.startsOn <= window.dueWindowEnd);
        const retainedRule = retained && byId.get(retained.ruleId);
        if (retainedRule?.type === "obligation-rule" && retainedRule.obligationId === obligation.id) rule = retainedRule;
        const seen = new Set();
        while (["correct-open-window", "keep-open-window"].includes(rule?.cutoverDecision) && !seen.has(rule.id)) {
          seen.add(rule.id);
          const authorizedOn = currentCalendarDate(rule.timezone || workspace?.timezone || "UTC", new Date(rule.effectiveAt));
          if (retained?.ruleId === rule.id || !retained && window.dueWindowStart >= authorizedOn) break;
          const previous = byId.get(rule.supersedesId);
          if (previous?.type !== "obligation-rule" || previous.obligationId !== obligation.id) break;
          if (rule.cutoverDecision === "keep-open-window" && !sameCalendarClock(rule, previous, workspace?.timezone || "UTC")) break;
          rule = previous;
        }
      }
      schedule = rule || obligation;
      if (schedule.endsOn && window.dueWindowStart > schedule.endsOn) break;
      if (rule && modelSupports(model, "operating-preparation")) {
        // A frozen cycle keeps its original key when governing content changes
        // today's activation boundary in either direction. Schedule binding
        // validation requires its exact original committed window and context.
        const frozen = records.find((record) => record.type === "obligation-occurrence"
          && record.programId === (program?.id || workspace?.id || "workspace")
          && record.obligationId === obligation.id && record.ruleId === rule.id
          && record.status !== "superseded" && record.coverage?.kind === "range"
          && parseCalendarDate(record.coverage.startsOn)
          && record.coverage.startsOn >= window.dueWindowStart
          && record.coverage.startsOn <= window.dueWindowEnd
          && (activationDate && window.dueWindowStart < activationDate && record.coverage.startsOn <= activationDate
            || record.coverage.startsOn > window.dueWindowStart && historicalOccurrenceScheduleBindingMatches(
              { root: options.root || options.loaded?.root, resources: records, model }, record))
          && record.occurrenceKey === `${program?.id || workspace?.id || "workspace"}:${obligation.id}:${record.coverage.startsOn}`
          && record.coverage.endsOn === window.dueWindowEnd);
        if (frozen) {
          cycleStartsByOccurrenceId.set(frozen.id, cycleWindowStart);
          if (continuityPreserved || rule.id !== planningRule.id) cycleContinuityByOccurrenceId.set(frozen.id, calendarContinuityNotice(frozen));
          continue;
        }
      }
      if (rule && activationDate && window.dueWindowStart < activationDate) {
        if (!modelSupports(model, "operating-preparation")) continue;
        // Preserve the eligible remainder of an initial cycle at cutover.
        // Never allow pre-activation proof to satisfy that partial cycle.
        if (window.dueWindowEnd < activationDate) continue;
        window.dueWindowStart = activationDate;
      }
      if (window.overdueOn <= from) continue;
      const requiredCoverage = wholePeriodCoverage(rule, recurrence, window, index);
      if (requiredCoverage) window.requiredCoverage = requiredCoverage;
      const occurrenceKey = `${program?.id || workspace?.id || "workspace"}:${obligation.id}:${window.dueWindowStart}`;
      const reconciliation = currentOccurrence(records, occurrenceKey, obligation.id, rule?.id, window);
      const legacyCompletions = obligation.scheduleMode !== "rule"
        ? (obligation.completionResourceIds || [])
          .map((id) => byId.get(id))
          .filter((record) => (
            record
            && completionFallsInWindow(record, window, workspace?.timezone || "UTC", model)
            && completionMatchesObligation(record, obligation, model)
          ))
        : [];
      const completionResourceIds = reconciliation
        ? [...new Set((reconciliation.members || []).flatMap((member) => member.completionResourceIds || []))]
        : legacyCompletions.map((record) => record.id);
      const membershipFinal = membershipIsFinal(schedule.selector, window, asOf, reconciliation);
      const selectedMemberIds = schedule.selector
        ? selectScopedCollectionRecords({ resources: records, model }, schedule.selector, program).map(({ id }) => id).sort()
        : [...new Set(obligation.scopeResourceIds?.length ? obligation.scopeResourceIds : [workspace?.id].filter(Boolean))];
      const recordedMemberIds = (reconciliation?.members || []).map(({ resourceId }) => resourceId);
      const frozenSnapshotIds = reconciliation && schedule.selector?.cutoff === "review-date"
        ? recordedCorrectionPopulation({ root: options.root, resources: records, model }, reconciliation, rule)?.memberIds
          || currentSnapshotPopulation({ root: options.root, resources: records, model }, reconciliation, rule) : null;
      const expectedMemberIds = frozenSnapshotIds || (reconciliation
        ? reconciliation.status === "open" && !membershipFinal
          ? occurrenceSelectorPopulation({ resources: records, model, root: options.root }, reconciliation, schedule.selector, program, { selectedIds: selectedMemberIds }).expectedIds
          : recordedMemberIds
        : selectedMemberIds);
      const completedMemberIds = new Set((reconciliation?.members || [])
        .filter((member) => member.result === "passed" && member.disposition === "expected")
        .map((member) => member.resourceId));
      const resolvedMemberIds = new Set((reconciliation?.members || [])
        .filter((member) => occurrenceMemberIsResolved(member, reconciliation, byId, (completionId) => {
          const completion = byId.get(completionId);
          return completionMatchesObligation(completion, obligation, model)
            && completionMatchesOccurrenceMember(completion, activity.aggregate?.completionMemberField, member.resourceId, model, records, reconciliation, obligation, workspace?.timezone, options.root, byId, program?.id)
            && completionFallsInWindow(completion, window, rule?.timezone || workspace?.timezone || "UTC", reconciliation?.status === "reconciled" && !reconciliation.requiredCoverage ? undefined : model)
            && completionPassesOccurrence(completion, obligation, activity, model, records, reconciliation, asOf, workspace?.timezone, options.root, byId, program?.id);
        }))
        .map((member) => member.resourceId));
      const resolutionsComplete = !wholePeriodOccurrenceWindowIssue(window) && membershipFinal && requiredPeriodIsFinal(window, asOf)
        && expectedMemberIds.every((resourceId) => resolvedMemberIds.has(resourceId));
      const conclusionValid = ["complete", "complete-with-exceptions", "zero-population"].includes(reconciliation?.conclusion)
        && resolutionsComplete;
      const successful = reconciliation
        ? reconciliation.status === "reconciled"
          && conclusionValid
        : legacyCompletions.length > 0;
      const timingStatus = occurrenceStatus(window, asOf, successful);
      const status = timingStatus === "complete" || programStatus === "accepted" ? timingStatus : "proposed";
      if (status === "complete" && !options.includeComplete) continue;
      if (calendarItems.length >= MAX_PLANNED_ITEMS) {
        throw new Error(`The obligation query must be narrowed with a later from date; it exceeds ${MAX_PLANNED_ITEMS.toLocaleString("en-US")} calendar occurrences.`);
      }
      calendarItems.push({
        key: `${obligation.id}:${window.dueWindowStart}`,
        kind: "calendar",
        activationOn: activationDate || null,
        ...(options[INITIAL_WINDOW_PLAN] ? { continuityNotice: "This owner-corrected initial window retains its proven operating start. Regular calendar cycles follow without overlap." } : continuityPreserved || rule?.id !== planningRule?.id ? { continuityNotice: calendarContinuityNotice(reconciliation) } : {}),
        cycleWindowStart,
        configuredAnchor: configuredAnchor || null,
        initialCycleNotice: activationDate && window.dueWindowStart > activationDate
          ? `The first eligible cycle starts ${window.dueWindowStart}, after activation ${activationDate}. Check whether the approved rule needs a separate initial deadline; do not silently treat earlier cycles as completed.`
          : activationDate && configuredAnchor && configuredAnchor < activationDate
            ? `Cutover ${activationDate} limits the initial cycle; earlier proof cannot satisfy its eligible remainder.` : null,
        obligationId: obligation.id,
        ruleId: rule?.id || null,
        ruleStatus: rule?.status || null,
        programBlocker,
        occurrenceKey,
        occurrenceId: reconciliation?.id || null,
        title: obligation.title,
        activityType: obligation.activityType,
        ownerIds: obligation.ownerIds || [],
        policyIds: obligation.policyIds || [],
        controlIds: obligation.controlIds || [],
        scopeResourceIds: obligation.scopeResourceIds || [],
        completionResourceTypes: expectedCompletionTypes,
        completionType: preferredCompletionType(activity, obligation, byId),
        completionProfile: activity.completionProfile || null,
        completionResourceIds,
        expectedMemberIds,
        completedMemberIds: [...completedMemberIds],
        resolvedMemberIds: [...resolvedMemberIds],
        resolutionsComplete,
        conclusionValid,
        expectedCount: reconciliation?.status === "open" && !membershipFinal
          ? expectedMemberIds.filter((id) => !reconciliation.members.some((member) => member.resourceId === id && member.disposition !== "expected")).length
          : reconciliation?.expectedCount ?? expectedMemberIds.length,
        completedCount: reconciliation?.completedCount ?? completedMemberIds.size,
        membershipFinal,
        reconciliationStatus: reconciliation?.status || "unreconciled",
        operatingResult: reconciliation?.conclusion || null,
        legacySchedule: obligation.scheduleMode !== "rule",
        status,
        timingStatus,
        programStatus,
        ...window,
        ...relativeTiming(window, asOf)
      });
      plannedOccurrenceKeys.add(occurrenceKey);
      if (options.firstOnly) break;
    }
    if (!options[INITIAL_WINDOW_PLAN] && !options[CONTINUITY_RULE_PLAN]) {
      const loaded = options.loaded || { root: options.root, resources: records, model, workspace };
      const bridgeRule = initialWindowRule(loaded, planningRule);
      const bridge = bridgeRule && initialWindowReplacement(loaded, bridgeRule);
      if (bridge?.window && !bridge.issues.length && bridge.window.dueWindowStart <= through) {
        const inherited = planObligationsUncached(resources, { ...options,
          [INITIAL_WINDOW_PLAN]: { obligationId: obligation.id, ruleId: bridgeRule.id, window: bridge.window } }).calendarItems;
        for (const item of inherited.filter(item => item.obligationId === obligation.id && item.ruleId === bridgeRule.id && item.dueWindowStart === bridge.window.dueWindowStart)) {
          if (calendarItems.some(candidate => candidate.occurrenceKey === item.occurrenceKey)) continue;
          if (calendarItems.length >= MAX_PLANNED_ITEMS) throw new Error("Narrow the obligation query; too many calendar windows are required.");
          calendarItems.splice(obligationCalendarStart, 0, item); plannedOccurrenceKeys.add(item.occurrenceKey);
        }
      }
    }
  }

  for (const occurrence of records.filter((record) => (
    record.type === "obligation-occurrence"
    && record.status !== "superseded"
    && (!program?.id || !record.programId || record.programId === program.id)
  ))) {
    if (plannedOccurrenceKeys.has(occurrence.occurrenceKey)) continue;
    const obligation = byId.get(occurrence.obligationId);
    const rule = byId.get(occurrence.ruleId);
    if (obligation?.type !== "obligation" || rule?.type !== "obligation-rule") continue;
    const dueWindowStart = coverageStart(occurrence.coverage);
    const dueWindowEnd = coverageEnd(occurrence.coverage);
    if (!dueWindowStart || !dueWindowEnd || dueWindowStart > through) continue;
    const overdueOn = addCalendarDays(dueWindowEnd, 1);
    const window = { dueWindowStart, dueWindowEnd, overdueOn, ...(occurrence.requiredCoverage ? { requiredCoverage: occurrence.requiredCoverage } : {}) };
    const programStatus = programStatusByObligationId.get(obligation.id);
    const programBlocker = programStatus === "proposed" ? obligationProgramBlocker(obligation, byId, asOf, model, now) : null;
    const activity = obligationActivity(model, obligation);
    const membershipFinal = membershipIsFinal(rule.selector, window, asOf, occurrence);
    const recordedMemberIds = (occurrence.members || []).map(({ resourceId }) => resourceId);
    const frozenSnapshotIds = rule.selector?.cutoff === "review-date"
      ? recordedCorrectionPopulation({ root: options.root, resources: records, model }, occurrence, rule)?.memberIds
        || currentSnapshotPopulation({ root: options.root, resources: records, model }, occurrence, rule) : null;
    const expectedMemberIds = frozenSnapshotIds || (occurrence.status === "open" && !membershipFinal && rule.selector
      ? occurrenceSelectorPopulation({ resources: records, model, root: options.root }, occurrence, rule.selector, program).expectedIds
      : recordedMemberIds);
    const completedMemberIds = (occurrence.members || [])
      .filter(({ disposition, result }) => disposition === "expected" && result === "passed")
      .map(({ resourceId }) => resourceId);
    const resolvedMemberIds = (occurrence.members || [])
      .filter((member) => occurrenceMemberIsResolved(member, occurrence, byId, (completionId) => {
        const completion = byId.get(completionId);
        return completionMatchesObligation(completion, obligation, model)
          && completionMatchesOccurrenceMember(completion, activity.aggregate?.completionMemberField, member.resourceId, model, records, occurrence, obligation, workspace?.timezone, options.root, byId, program?.id)
          && completionFallsInWindow(completion, window, rule.timezone || workspace?.timezone || "UTC", occurrence.requiredCoverage ? model : undefined)
          && completionPassesOccurrence(completion, obligation, activity, model, records, occurrence, asOf, workspace?.timezone, options.root, byId, program?.id);
      }))
      .map(({ resourceId }) => resourceId);
    const resolutionsComplete = !wholePeriodOccurrenceWindowIssue(window) && membershipFinal && requiredPeriodIsFinal(window, asOf) && expectedMemberIds.every((resourceId) => resolvedMemberIds.includes(resourceId));
    const conclusionValid = ["complete", "complete-with-exceptions", "zero-population"].includes(occurrence.conclusion)
      && resolutionsComplete;
    const successful = occurrence.status === "reconciled"
      && conclusionValid;
    const timingStatus = occurrenceStatus(window, asOf, successful);
    if (timingStatus === "complete" && !options.includeComplete) continue;
    calendarItems.push({
      key: `${obligation.id}:${dueWindowStart}`,
      kind: "calendar",
      cycleWindowStart: cycleStartsByOccurrenceId.get(occurrence.id) || dueWindowStart,
      ...(cycleContinuityByOccurrenceId.has(occurrence.id) ? { continuityNotice: cycleContinuityByOccurrenceId.get(occurrence.id) } : {}),
      obligationId: obligation.id,
      ruleId: rule.id,
      ruleStatus: rule.status,
      programBlocker,
      occurrenceKey: occurrence.occurrenceKey,
      occurrenceId: occurrence.id,
      title: obligation.title,
      activityType: obligation.activityType,
      ownerIds: obligation.ownerIds || [],
      policyIds: obligation.policyIds || [],
      controlIds: obligation.controlIds || [],
      scopeResourceIds: obligation.scopeResourceIds || [],
      completionResourceTypes: activity.completionResourceTypes,
      completionType: preferredCompletionType(activity, obligation, byId),
      completionProfile: activity.completionProfile || null,
      completionResourceIds: [...new Set((occurrence.members || []).flatMap(({ completionResourceIds = [] }) => completionResourceIds))],
      expectedMemberIds,
      completedMemberIds,
      resolvedMemberIds,
      resolutionsComplete,
      conclusionValid,
      expectedCount: occurrence.status === "open" && !membershipFinal
        ? expectedMemberIds.filter((id) => !occurrence.members.some((member) => member.resourceId === id && member.disposition !== "expected")).length
        : occurrence.expectedCount,
      completedCount: occurrence.completedCount,
      membershipFinal,
      reconciliationStatus: occurrence.status,
      operatingResult: occurrence.conclusion || null,
      legacySchedule: false,
      // A frozen open occurrence remains actionable even if the current
      // program or its replacement rule later stops accepting new windows.
      status: timingStatus,
      timingStatus,
      programStatus,
      ...window,
      ...relativeTiming(window, asOf)
    });
  }

  // Keeping an old window is distinct from inheriting its recurrence clock.
  // A changed cadence may start new work, but cannot erase an unrecorded,
  // unfinished window that management explicitly chose to keep.
  if (!options[CONTINUITY_RULE_PLAN] && !options[INITIAL_WINDOW_PLAN]) for (const obligation of obligations) {
    let successor = obligationRule(obligation, byId, { now });
    const seen = new Set();
    while (["keep-open-window", "correct-open-window"].includes(successor?.cutoverDecision) && !seen.has(successor.id)) {
      seen.add(successor.id);
      const prior = byId.get(successor.supersedesId);
      if (prior?.type !== "obligation-rule" || prior.obligationId !== obligation.id) break;
      // A valid snapshot correction preserves its predecessor's clock. Walk
      // through it to retain earlier keep-open decisions, never rebase it.
      if (successor.cutoverDecision === "correct-open-window"
        && !sameCalendarClock(prior, successor, workspace?.timezone || "UTC")) break;
      if (successor.cutoverDecision === "keep-open-window"
        && prior.recurrence?.mode === "calendar" && successor.recurrence?.mode === "calendar"
        && !sameCalendarClock(prior, successor, workspace?.timezone || "UTC")) {
        const cutoff = currentCalendarDate(successor.timezone || workspace?.timezone || "UTC", new Date(successor.effectiveAt));
        const priorThrough = [through, addCalendarDays(cutoff, -1)].sort()[0];
        // A requested period may start after cutover while the inherited
        // window still overlaps it. Seek from the last pre-cutover date,
        // then retain only windows overlapping the requested period.
        const priorSchedule = obligationScheduleRecurrence(obligation, prior, byId, model, workspace?.timezone || "UTC", new Set(), asOf);
        const priorFrom = requestedFrom
          ? [requestedFrom, priorThrough].sort()[0]
          : [priorSchedule.recurrence?.anchorDate, priorSchedule.activationDate].filter(Boolean).sort().at(-1)
            || currentCalendarDate(prior.timezone || workspace?.timezone || "UTC", new Date(prior.effectiveAt));
        if (priorFrom <= priorThrough) {
          const inheritedRuleIds = new Set(calendarContinuityRules(obligation, prior, byId, workspace?.timezone || "UTC").map(({ id }) => id));
          const inherited = planObligationsUncached(resources, { ...options, asOf, now, from: priorFrom, through: priorThrough,
            [CONTINUITY_RULE_PLAN]: { obligationId: obligation.id, ruleId: prior.id } }).calendarItems;
          for (const item of inherited) {
            if (!inheritedRuleIds.has(item.ruleId) || item.dueWindowStart >= cutoff
              || requestedFrom && item.overdueOn <= requestedFrom
              || calendarItems.some((candidate) => candidate.obligationId === item.obligationId
                && candidate.ruleId === item.ruleId && candidate.dueWindowStart === item.dueWindowStart)) continue;
            if (calendarItems.length >= MAX_PLANNED_ITEMS) {
              throw new Error(`The obligation query must be narrowed; it exceeds ${MAX_PLANNED_ITEMS.toLocaleString("en-US")} planned items.`);
            }
            calendarItems.push({ ...item, continuityNotice: calendarContinuityNotice(byId.get(item.occurrenceId)) });
          }
        }
      }
      successor = prior;
    }
  }

  const events = records.filter((record) => record.type === "obligation-event");
  if (events.length > MAX_PLANNED_ITEMS) {
    throw new Error(`The obligation query must be narrowed; it includes more than ${MAX_PLANNED_ITEMS.toLocaleString("en-US")} event runs.`);
  }
  const eventIds = new Set(events.map((event) => event.id));
  const actionsBySource = new Map();
  let eventActionCount = 0;
  for (const record of records) {
    if (record.type !== "action-item" || !eventIds.has(record.sourceResourceId)) continue;
    const obligation = byId.get(record.obligationId);
    // Retirement stops new work, not a checklist already assigned to an event.
    if (obligation?.type !== "obligation" || !obligationBelongsToProgram(obligation, obligationProgram, byId, model)) continue;
    if (++eventActionCount > MAX_PLANNED_ITEMS) {
      throw new Error(`The obligation query must be narrowed; it includes more than ${MAX_PLANNED_ITEMS.toLocaleString("en-US")} event actions.`);
    }
    if (!actionsBySource.has(record.sourceResourceId)) actionsBySource.set(record.sourceResourceId, []);
    actionsBySource.get(record.sourceResourceId).push(record);
  }
  const eventRuns = events.map((event) => planEventRun(
    event,
    actionsBySource.get(event.id) || [],
    byId,
    asOf,
    now,
    model
  )).filter((run) => run.actions.length > 0);
  const eventItems = eventRuns
    .filter((run) => run.status !== "canceled")
    .flatMap((run) => run.actions)
    .filter((item) => item.status !== "complete" || options.includeComplete);
  const standaloneItems = records
    .filter((record) => record.type === "action-item" && !(eventIds.has(record.sourceResourceId) && record.obligationId))
    .map((record) => planStandaloneAction(record, byId, asOf, now))
    .filter((item) => workItemBelongsToProgram(item, obligationProgram, byId, model))
    .filter((item) => item.status !== "complete" || options.includeComplete);
  if (calendarItems.length + eventItems.length + standaloneItems.length > MAX_PLANNED_ITEMS) {
    throw new Error(`The obligation query must be narrowed; it exceeds ${MAX_PLANNED_ITEMS.toLocaleString("en-US")} planned items.`);
  }
  for (const item of calendarItems) {
    if (!item.ruleId) continue;
    const selector = byId.get(item.ruleId)?.selector;
    const occurrence = byId.get(item.occurrenceId);
    item.membershipCutoffAt = populationCutoffDate(selector, item, occurrence);
    item.timingIssue = wholePeriodOccurrenceWindowIssue(item);
    item.memberWorkComplete = item.expectedMemberIds.every((id) => item.resolvedMemberIds.includes(id));
    item.periodFinal = requiredPeriodIsFinal(item, asOf);
    item.awaitingPeriodEnd = !item.timingIssue && item.memberWorkComplete && !item.periodFinal;
    item.awaitingPopulationCutoff = !item.timingIssue && item.memberWorkComplete && !item.membershipFinal && Boolean(item.membershipCutoffAt);
    if ((item.awaitingPopulationCutoff || item.awaitingPeriodEnd) && ["due", "overdue"].includes(item.status)) item.status = "waiting";
  }
  const dateDeadlines = new Map();
  const items = [...calendarItems, ...eventItems, ...standaloneItems]
    .sort((a, b) => comparePlannedItems(a, b, workspace?.timezone || "UTC", dateDeadlines));
  const counts = { overdue: 0, blocked: 0, due: 0, waiting: 0, upcoming: 0, proposed: 0, complete: 0 };
  for (const item of items) {
    if (counts[item.status] !== undefined) counts[item.status] += 1;
  }

  return {
    dataModelVersion: String(model.modelVersion),
    asOf,
    through,
    from: requestedFrom,
    programStatuses: Object.fromEntries(programStatusByObligationId),
    effectiveRuleIds: Object.fromEntries(obligations.filter((record) => record.scheduleMode === "rule").map((record) => [record.id, obligationRule(record, byId, { now })?.id || null])),
    counts,
    items,
    calendarItems,
    eventItems,
    standaloneItems,
    triggers: [...triggerGroups.values()].map((group) => ({
      ...group,
      policyIds: [...new Set(group.policyIds)],
      obligationIds: [...new Set(group.obligationIds)]
    })).sort((a, b) => a.prompt.localeCompare(b.prompt)),
    eventRuns
  };
}

function obligationProgramBlocker(obligation, byId, asOf, model, now = `${asOf}T23:59:59Z`) {
  if (obligation.status !== "active") {
    return { type: "obligation", id: obligation.id, label: "Activate obligation" };
  }
  if (obligation.scheduleMode === "rule" && !obligationRule(obligation, byId, { now })) {
    const selectedRule = byId.get(obligation.activeRuleId);
    return {
      type: "obligation-rule", id: obligation.activeRuleId,
      label: selectedRule?.status === "active" ? "Wait for rule effective time" : "Activate rule"
    };
  }
  if (currentPartyPeople(obligation.ownerIds || [], byId).size === 0) {
    return { type: "obligation", id: obligation.id, label: "Assign current owner" };
  }
  for (const id of obligation.policyIds || []) {
    const source = byId.get(id);
    const policy = modelSupports(model, "operating-preparation")
      ? governedContentBaseline(source, byId, asOf, model) : source;
    if (policy?.type !== "policy" || policy.status !== "active" || !policy.effectiveOn || policy.effectiveOn > asOf) {
      return { type: "policy", id, label: "Activate policy" };
    }
  }
  const inactiveContent = obligationGovernedContent(obligation, byId, model, asOf)
    .find((record) => modelSupports(model, "operating-preparation")
      ? !governedContentBaseline(record, byId, asOf, model)
      : !governedContentIsOperating(record, asOf, model));
  if (inactiveContent) {
    return { type: inactiveContent.type, id: inactiveContent.id, label: `Activate ${inactiveContent.type}` };
  }
  const controls = (obligation.controlIds || []).map((id) => byId.get(id)).filter(Boolean);
  if (controls.length && !controls.some(({ status }) => status === "implemented")) {
    return { type: "control", id: controls[0].id, label: "Implement control" };
  }
  return { type: "obligation", id: obligation.id, label: "Review prerequisites" };
}

export async function createObligationEvent(input, options) {
  return serializeWorkspaceMutation(input, (root) => createObligationEventUnlocked(root, options));
}

async function createObligationEventUnlocked(input, options) {
  const loaded = await loadWorkspace(input);
  const records = loaded.resources;
  const byId = registerGovernedLookup(new Map(records.map((record) => [record.id, record])), loaded);
  const program = options?.allPrograms === true ? null : resolveProgram(loaded, options?.programId);
  const eventType = String(options?.eventType || "").trim();
  const occurredAt = options?.occurredAt ? requireTimestamp(options.occurredAt, "event timestamp") : null;
  const timestampDate = timestampCalendarDate(occurredAt, loaded.workspace.timezone);
  const occurredOn = requireDate(
    options?.occurredOn || timestampDate,
    "event date"
  );
  if (timestampDate && options?.occurredOn && occurredOn !== timestampDate) {
    throw new Error(`The event date must match the event timestamp in ${loaded.workspace.timezone}.`);
  }
  const supportsRiskLevel = Boolean(loaded.model.resources["obligation-event"]?.fields?.riskLevel);
  const riskLevel = supportsRiskLevel && eventType === "person-ended"
    ? String(options?.riskLevel || "normal")
    : null;
  if (riskLevel && !["normal", "high"].includes(riskLevel)) {
    throw new Error("A departure risk level must be normal or high.");
  }
  if (!occurredAt) {
    const intradayCutover = records.find((record) => {
      if (
        record.type !== "obligation"
        || !["active", "proposed"].includes(record.status)
        || (program && !obligationBelongsToProgram(record, program, byId, loaded.model))
        || (Array.isArray(record.eventRiskLevels) && !record.eventRiskLevels.includes(riskLevel))
      ) return false;
      const rule = byId.get(record.activeRuleId);
      return rule?.type === "obligation-rule"
        && rule.status === "active"
        && rule.recurrence?.mode === "event"
        && rule.recurrence.eventType === eventType
        && rule.effectiveAt
        && timestampCalendarDate(rule.effectiveAt, loaded.workspace.timezone) === occurredOn;
    });
    if (intradayCutover) {
      throw new Error(`Event type "${eventType}" requires occurredAt on ${occurredOn} because a linked rule takes effect during that date. Record the real event time with its timezone.`);
    }
  }
  const eventTime = occurredAt || `${occurredOn}T23:59:59Z`;
  const eventSchedules = new Map();
  const templates = records.filter((record) => {
    if (
      record.type !== "obligation"
      || record.status !== "active"
      || (program && !obligationBelongsToProgram(record, program, byId, loaded.model))
    ) return false;
    const schedule = obligationRule(record, byId, { now: eventTime }) || record;
    const matches = schedule.recurrence?.mode === "event"
      && schedule.recurrence.eventType === eventType
      && (!Array.isArray(record.eventRiskLevels) || record.eventRiskLevels.includes(riskLevel));
    if (matches) eventSchedules.set(record.id, schedule);
    return matches;
  });
  const proposed = records.find((record) => {
    if (
      record.type !== "obligation"
      || !["active", "proposed"].includes(record.status)
      || (program && !obligationBelongsToProgram(record, program, byId, loaded.model))
      || (Array.isArray(record.eventRiskLevels) && !record.eventRiskLevels.includes(riskLevel))
    ) return false;
    const rule = obligationRule(record, byId, { now: eventTime, includeProposed: true });
    const selectedRule = byId.get(record.activeRuleId);
    const futureRule = selectedRule?.status === "active" && selectedRule.effectiveAt
      && new Date(selectedRule.effectiveAt) > new Date(eventTime);
    const schedule = rule || (futureRule ? selectedRule : record);
    return schedule.recurrence?.mode === "event"
      && schedule.recurrence.eventType === eventType
      && (record.status === "proposed" || (rule && rule.status !== "active") || (futureRule && !rule));
  });
  if (!eventType || templates.length === 0 || proposed) {
    const selectedRule = byId.get(proposed?.activeRuleId);
    const futureRule = selectedRule?.status === "active" && selectedRule.effectiveAt
      && new Date(selectedRule.effectiveAt) > new Date(eventTime);
    throw new Error(futureRule
      ? `Event type "${eventType}" is dormant until rule ${selectedRule.id} takes effect at ${selectedRule.effectiveAt}. Trigger only a real event after that time.`
      : proposed
        ? `Event type "${eventType}" is still a proposed workflow (${proposed.id}). Confirm its owner, deadline, and required proof, then enable its rule in Step 3. It stays dormant until governing content is effective; trigger only a real event after cutover.`
        : `No active obligations use event type "${eventType}".`);
  }
  const dormant = templates.find((record) => obligationProgramStatus(record, byId, occurredOn, loaded.model, eventTime) === "proposed");
  if (dormant) {
    const blocker = obligationProgramBlocker(dormant, byId, occurredOn, loaded.model, eventTime);
    throw new Error(`Event type "${eventType}" is dormant until ${blocker?.label?.toLowerCase() || "its prerequisites are ready"}${blocker?.id ? ` (${blocker.id})` : ""}. Complete the cutover before starting event work; do not create a past event to prove a prospective Control.`);
  }
  if (templates.some((record) => normalizedEventWindow(eventSchedules.get(record.id)?.window).precision === "timestamp") && !occurredAt) {
    throw new Error(`Event type "${eventType}" has hour-based deadlines and requires an RFC 3339 occurredAt timestamp.`);
  }
  const subjectResourceIds = [...new Set((options.subjectResourceIds || []).map(String).filter(Boolean))];
  const existingIds = records.map((record) => record.id);
  const prompt = templates.find((record) => record.triggerPrompt)?.triggerPrompt || humanize(eventType);
  const title = String(options.title || `${prompt.replace(/\?$/, "")} · ${occurredOn}`).trim();
  const eventId = options.id || createResourceId("obligation-event", title, existingIds);
  if (existingIds.includes(eventId)) throw new Error(`Policy Event "${eventId}" already exists.`);
  existingIds.push(eventId);
  const actions = templates.map((obligation) => {
    const id = createResourceId("action-item", `${eventId} ${obligation.title}`, existingIds);
    existingIds.push(id);
    const schedule = eventSchedules.get(obligation.id) || obligation;
    const window = eventWindow(schedule, occurredOn, occurredAt, loaded.workspace.timezone);
    return {
      id,
      type: "action-item",
      title: obligation.title,
      status: "open",
      assigneeIds: obligation.ownerIds || [],
      sourceResourceId: eventId,
      obligationId: obligation.id,
      ...(schedule.type === "obligation-rule" ? { obligationRuleId: schedule.id } : {}),
      description: eventActionDescription(obligation, eventType, loaded.model),
      completionWindow: storedCompletionWindow(window, loaded.workspace.timezone)
    };
  });
  const event = {
    id: eventId,
    type: "obligation-event",
    title,
    status: "open",
    eventType,
    occurredOn,
    ...(occurredAt ? { occurredAt } : {}),
    ...(riskLevel ? { riskLevel } : {}),
    ...(options.transitionFingerprint && loaded.model.resources["obligation-event"]?.fields?.transitionFingerprint
      ? { transitionFingerprint: String(options.transitionFingerprint) }
      : {}),
    ownerIds: [...new Set(templates.flatMap((record) => record.ownerIds || []))],
    obligationIds: templates.map((record) => record.id),
    ...(subjectResourceIds.length ? { subjectResourceIds } : {})
  };
  await createResources(loaded.root, [event, ...actions]);
  return { event, actions };
}

export async function completeObligationOccurrence(input, options) {
  return serializeWorkspaceMutation(input, (root) => completeObligationOccurrenceUnlocked(root, options));
}

async function completeObligationOccurrenceUnlocked(input, options) {
  const loaded = await loadWorkspace(input);
  const obligation = loaded.resources.find((record) => (
    record.type === "obligation" && record.id === options?.obligationId
  ));
  if (!obligation) throw new Error(`Obligation "${options?.obligationId ?? ""}" was not found.`);
  const completionRecord = bindEffectiveReportingRoute(loaded, options?.record);
  assertExpectedCompletionType(obligation, completionRecord, loaded.model);
  assertAttestationCompletionScope(obligation, completionRecord, loaded.resources);
  if (obligation.scheduleMode === "rule") {
    const entry = loaded.entries.find(({ record }) => record.id === obligation.id);
    requireMutationRevision(options.expectedRevision, `Obligation "${obligation.id}"`);
    if (!revisionsMatch("content", options.expectedRevision, contentRevision(entry.source))) {
      throw new Error("The Obligation changed. Reload the Work Queue before completing it.");
    }
    const program = resolveProgram(loaded, options.programId);
    const completedOn = executionDate(completionRecord, loaded.model, loaded.workspace.timezone);
    if (!completedOn) throw new Error("An actual completion date is required.");
    const plan = planObligations(loaded.resources, { loaded,
      root: loaded.root,
      programId: program.id, asOf: completedOn, through: completedOn,
      includeComplete: true, model: loaded.model
    });
    const candidates = plan.calendarItems.filter((item) => item.obligationId === obligation.id
      && completedOn >= item.dueWindowStart && completedOn <= item.dueWindowEnd
      && (!options.windowStart || item.dueWindowStart === options.windowStart));
    if (candidates.length !== 1) throw new Error("Choose one allowed occurrence window for this actual completion date.");
    const item = candidates[0];
    if (item.programStatus !== "accepted") throw new Error("Activate the governing rule and program before completing this occurrence.");
    const previous = loaded.entries.find(({ record }) => record.id === completionRecord.id);
    if (previous && (JSON.stringify(previous.record) !== JSON.stringify(completionRecord)
      || !await completionContentMatches(loaded, previous.record, options.content))) {
      throw new Error(`Completion "${completionRecord.id}" already exists with different content. Use the normal record update workflow.`);
    }
    const existingOccurrence = loaded.resources.find(({ id }) => id === item.occurrenceId);
    if (previous && existingOccurrence?.members.some((member) => member.completionResourceIds?.includes(completionRecord.id))) {
      return { created: previous.record, linked: existingOccurrence };
    }
    if (existingOccurrence?.status === "reconciled") {
      throw new Error("This occurrence is finalized. Use a superseding reconciliation to correct it.");
    }
    const completionContext = obligationCompletionContext(loaded, item);
    if (options.completionContext && JSON.stringify(options.completionContext) !== JSON.stringify(completionContext)) {
      throw new Error("The occurrence or governing rule changed. Reload the Work Queue before completing it.");
    }
    const assessment = assessCompletionForObligation(completionRecord, obligation, loaded, {
      programId: program.id,
      window: item, asOf: currentCalendarDate(loaded.workspace.timezone)
    });
    if (!assessment.complete) throw new Error(assessment.issues.join(" "));
    const scaffold = await scaffoldObligationOccurrence(loaded.root, {
      obligationId: obligation.id, programId: program.id,
      windowStart: item.dueWindowStart, asOf: currentCalendarDate(loaded.workspace.timezone),
      populationAsOf: options.populationAsOf,
      completionRecord
    });
    const occurrence = scaffold.record;
    if (!occurrence.members.some((member) => member.completionResourceIds.includes(completionRecord.id))) {
      throw new Error("This completion does not cover any member of the occurrence population.");
    }
    const rule = loaded.resources.find(({ id }) => id === item.ruleId);
    if (!rule?.selector && scaffold.membershipFinal && scaffold.periodFinal && occurrence.members.length
      && occurrence.members.every((member) => member.disposition === "expected" && member.result === "passed"
        && member.completionResourceIds.includes(completionRecord.id))) {
      const reviewers = completionRecord.reviewerIds || completionRecord.reviewedByIds || [];
      if (reviewers.length) Object.assign(occurrence, {
        status: "reconciled", conclusion: "complete", reviewedByIds: reviewers,
        reconciledAt: options.now || new Date().toISOString()
      });
    }
    const occurrenceEntry = loaded.entries.find(({ record }) => record.id === occurrence.id);
    await applyResourceBatch(loaded.root, {
      workflowCapability: INTERNAL_WORKFLOW_CAPABILITIES.obligationOccurrenceReconciliation,
      create: [...(previous ? [] : [completionRecord]), ...(occurrenceEntry ? [] : [occurrence])],
      update: occurrenceEntry ? [occurrence] : [],
      contentUpdates: previous ? {} : { [completionRecord.id]: options.content || {} },
      expectedRevisions: occurrenceEntry ? { [occurrence.id]: scaffold.revision } : {}
    });
    return { created: completionRecord, linked: occurrence };
  }
  return createResourceAndLink(loaded.root, completionRecord, {
    type: "obligation",
    id: obligation.id,
    field: "completionResourceIds",
    expectedRevision: options.expectedRevision
  }, { content: options.content });
}

export async function scaffoldObligationCompletion(input, options = {}) {
  const loaded = await loadWorkspace(input);
  const program = resolveProgram(loaded, options.programId);
  const action = options.actionItemId
    ? loaded.resources.find((record) => record.type === "action-item" && record.id === options.actionItemId)
    : null;
  if (options.actionItemId && !action) {
    throw new Error(`Action item "${options.actionItemId}" was not found.`);
  }
  const obligationId = action?.obligationId || options.obligationId;
  const obligation = loaded.resources.find((record) => (
    record.type === "obligation" && record.id === obligationId
  ));
  if (!obligation) throw new Error(`Obligation "${obligationId ?? ""}" was not found.`);

  const completedOn = requireDate(
    options.completedOn || currentCalendarDate(loaded.workspace.timezone),
    "completion date"
  );
  const item = action
    ? plannedActionForScaffold(loaded, action, completedOn, program.id)
    : plannedOccurrenceForScaffold(loaded, obligation, options.windowStart, completedOn, program.id);
  const activity = obligationActivity(loaded.model, obligation);
  const type = item.completionType || preferredCompletionType(activity, {
    ...obligation,
    subjectResourceIds: item.subjectResourceIds || []
  }, resourceIndex(loaded.resources).byId);
  if (!type) throw new Error(`Obligation "${obligation.id}" has no configured completion resource type.`);

  const mutation = scaffoldResourceMutation(
    loaded,
    type,
    `${item.title} · ${item.dueWindowStart || completedOn}`
  );
  applyCompletionScaffoldDefaults(mutation.record, {
    loaded,
    item,
    obligation,
    completedOn,
    activity,
    program
  });
  const target = action || obligation;
  const entry = loaded.entries.find(({ record }) => record.type === target.type && record.id === target.id);
  return {
    ...mutation,
    ...(options.populationAsOf ? { populationAsOf: options.populationAsOf } : {}),
    revision: contentRevision(entry?.source || ""),
    ...(item.ruleId && !action ? { completionContext: obligationCompletionContext(loaded, item) } : {}),
    scaffold: {
      target: { type: target.type, id: target.id },
      obligationId: obligation.id,
      activityType: obligation.activityType,
      completionResourceType: type,
      completionProfile: activity.completionProfile || (type === "control-activity" ? mutation.record.profileId : null),
      workItemStatus: item.status,
      programStatus: item.programStatus || null,
      populationAsOf: options.populationAsOf || null,
      requiredCoverage: item.requiredCoverage || null,
      requiredFacts: loaded.model.completionProfiles?.[activity.completionProfile || (type === "control-activity" ? mutation.record.profileId : null)]?.requiredFacts || [],
      dueWindowStart: item.dueWindowStart || null,
      dueWindowEnd: item.dueWindowEnd || null,
      instructions: item.status === "proposed" || item.programStatus === "proposed"
        ? "This work is still a proposal. Resolve its governing Policy, Control, owner, and completion profile before recording completion."
        : "Replace every null or empty required value with the actual work performed. Keep the actual completion date and time, actors, result, scope, independent review, and supporting evidence. This revision makes the completed write safe against a stale Work Queue item."
    }
  };
}

export async function scaffoldObligationOccurrence(input, options = {}) {
  const loaded = await loadWorkspace(input);
  const byId = resourceIndex(loaded.resources).byId;
  if (!modelSupports(loaded.model, "rolled-up-obligations")) {
    throw new Error("Rolled-up occurrence reconciliation requires data model v9.");
  }
  const obligation = loaded.resources.find((record) => (
    record.type === "obligation" && record.id === options.obligationId
  ));
  if (!obligation) throw new Error(`Obligation "${options.obligationId || ""}" was not found.`);
  const program = resolveProgram(loaded, options.programId);
  const windowStart = requireDate(options.windowStart, "occurrence window start");
  const asOf = requireDate(options.asOf || currentCalendarDate(loaded.workspace.timezone), "as-of date");
  const plan = planObligations(loaded.resources, { loaded,
    root: loaded.root,
    programId: program.id,
    from: windowStart,
    asOf,
    through: windowStart,
    includeComplete: true,
    model: loaded.model
  });
  const item = plan.calendarItems.find((candidate) => (
    candidate.obligationId === obligation.id && candidate.dueWindowStart === windowStart
  ));
  if (!item || !item.ruleId) {
    throw new Error(`No rule-based ${obligation.id} occurrence starts on ${windowStart}.`);
  }
  if (item.timingIssue) throw new Error(item.timingIssue);
  if (item.programStatus !== "accepted" && !item.occurrenceId) {
    throw new Error(`Obligation "${obligation.id}" is still proposed. Activate its reviewed rule and governing program records first.`);
  }
  const current = item.occurrenceId
    ? loaded.entries.find(({ record }) => record.id === item.occurrenceId)
    : null;
  if (current && current.record.status !== "open" && options.correctFinalized !== true) {
    throw new Error(`Occurrence "${current.record.id}" is finalized. Request a superseding reconciliation to correct it.`);
  }
  const existing = current?.record.status === "open" ? current : null;
  const predecessor = current && !existing ? current : null;
  const rule = loaded.resources.find(({ id }) => id === item.ruleId);
  const cutoff = populationCutoffDate(rule?.selector, { ...item, populationAsOf: options.populationAsOf }, current?.record);
  if (!cutoff) throw new Error("Choose the actual population observation date with --population-as-of YYYY-MM-DD.");
  if (rule?.selector?.cutoff === "review-date" && (cutoff < item.dueWindowStart || cutoff > item.dueWindowEnd || cutoff > asOf)) throw new Error("The population observation date must be inside this occurrence and cannot be in the future.");
  const membershipFinal = membershipIsFinal(rule?.selector, { ...item, populationAsOf: cutoff }, asOf, current?.record);
  let historicalSnapshot = null;
  let historicalReview = null;
  const correctionBasis = existing && recordedCorrectionPopulation(loaded, existing.record, rule);
  const snapshotIds = existing && currentSnapshotPopulation(loaded, existing.record, rule);
  const needsHistoricalReview = Boolean(rule?.selector) && !correctionBasis && !snapshotIds && ((!existing && !predecessor && asOf >= cutoff)
    || (existing && !existing.record.collectionReviewId && asOf > cutoff));
  if (needsHistoricalReview) {
    const candidates = loaded.entries.flatMap((entry) => {
      if (!(entry.record.scopeResourceIds || []).includes(program.id)) return [];
      const snapshot = historicalCollectionReviewSnapshot(
        loaded.root,
        entry.record,
        loaded.model,
        loaded.workspace.timezone,
        rule?.selector?.resourceType,
        cutoff,
        rule?.selector,
        entry.relativePath
      );
      return snapshot ? [{ entry, snapshot: { ...snapshot,
        populationIds: occurrenceSelectorPopulation(loaded, current?.record, rule.selector, program, {
          selectedIds: snapshot.selectedIds, throughCommit: entry.record.scopeRevision
        }).expectedIds
      } }] : [];
    });
    const supersededIds = new Set(candidates.map(({ entry }) => entry.record.supersedesId).filter(Boolean));
    candidates.sort((left, right) => (
      Number(right.entry.record.status === "active") - Number(left.entry.record.status === "active")
      || Number(supersededIds.has(left.entry.record.id)) - Number(supersededIds.has(right.entry.record.id))
      || right.entry.record.reviewedOn.localeCompare(left.entry.record.reviewedOn)
      || right.entry.record.id.localeCompare(left.entry.record.id)
    ));
    historicalReview = candidates[0]?.entry || null;
    historicalSnapshot = candidates[0]?.snapshot || null;
  }
  if (rule?.selector && !existing && !predecessor && asOf > cutoff && !historicalReview) {
    throw new Error(
      `The ${cutoff} population can no longer be inferred from the current files. `
      + "Use a temporal Collection Review or reconstruct the population from Git history before creating this occurrence."
    );
  }
  const existingMembers = new Map(((existing || predecessor)?.record.members || []).map((member) => [member.resourceId, member]));
  const activity = obligationActivity(loaded.model, obligation);
  const completionMemberField = activity.aggregate?.completionMemberField;
  let sourceScopeRevision = existing?.record.scopeRevision;
  let freshSnapshotIds = null;
  if (rule?.selector?.cutoff === "review-date" && !existing && !predecessor && !historicalReview && cutoff === asOf) {
    sourceScopeRevision = getGitSummary(loaded.root).commit;
    const snapshotRecord = { programId: program.id, scopeRevision: sourceScopeRevision };
    freshSnapshotIds = currentSnapshotPopulation(loaded, snapshotRecord, rule);
    if (!freshSnapshotIds || !samePopulation(freshSnapshotIds, selectScopedCollectionRecords(loaded, rule.selector, program).map(r => r.id))) {
      throw new Error("Commit the actual population before capturing this review-date snapshot.");
    }
  }
  const populationIds = correctionBasis?.memberIds || snapshotIds || freshSnapshotIds || (existing
    ? historicalSnapshot?.populationIds || item.expectedMemberIds
    : predecessor
      ? predecessor.record.members.map(({ resourceId }) => resourceId)
    : historicalReview
      ? historicalSnapshot.populationIds
      : item.expectedMemberIds);
  if (existing && historicalSnapshot) {
    const frozenIds = [...existingMembers.keys()].sort();
    const reviewedIds = [...historicalSnapshot.populationIds].sort();
    if (frozenIds.some((id) => !reviewedIds.includes(id))) {
      throw new Error(
        `Open occurrence "${existing.record.id}" does not match the committed ${cutoff} Collection Review population. `
        + "Correct the open occurrence before reconciliation."
      );
    }
  }
  const members = populationIds.map((resourceId) => {
    const prior = existingMembers.get(resourceId) || {};
    const matching = [...loaded.resources, ...(options.completionRecord && !byId.has(options.completionRecord.id) ? [options.completionRecord] : [])].filter((record) => (
      completionMatchesObligation(record, obligation, loaded.model)
      && completionFallsInWindow(record, item, loaded.workspace.timezone, existing?.record.status === "reconciled" && !item.requiredCoverage ? undefined : loaded.model)
      && completionMatchesMember(record, completionMemberField, resourceId, loaded.model, byId, obligation, program.id)
    ));
    const accepted = matching.filter((record) => completionCoversRequiredPeriod(record, item.requiredCoverage, executionDate(record, loaded.model, loaded.workspace.timezone), asOf) && completionPassesActivity(record, activity, loaded.model, byId, asOf, loaded.workspace.timezone, obligation, program.id, loaded));
    return {
      ...prior,
      resourceId,
      disposition: prior.disposition || "expected",
      result: prior.disposition && prior.disposition !== "expected"
        ? prior.result || "pending"
        : accepted.length ? "passed" : matching.length ? "failed" : prior.result || "pending",
      completionResourceIds: [...new Set([
        ...matching.map(({ id }) => id)
      ])]
    };
  });
  const record = {
    ...(existing?.record || {
      id: createResourceId(
        "obligation-occurrence",
        predecessor
          ? `${predecessor.record.id} correction ${asOf}`
          : `${program.id} ${obligation.id} ${windowStart}`,
        loaded.resources.map(({ id }) => id)
      ),
      type: "obligation-occurrence",
      title: `${obligation.title} · ${windowStart}`
    }),
    status: "open",
    ...(sourceScopeRevision ? { scopeRevision: sourceScopeRevision } : {}),
    programId: program.id,
    obligationId: obligation.id,
    ruleId: item.ruleId,
    occurrenceKey: item.occurrenceKey,
    coverage: { kind: "range", startsOn: item.dueWindowStart, endsOn: item.dueWindowEnd },
    ...(item.requiredCoverage ? { requiredCoverage: item.requiredCoverage } : {}),
    membershipCutoffAt: cutoff,
    ...(historicalReview ? {
      collectionReviewId: historicalReview.record.id,
      collectionReviewCommit: historicalSnapshot.reviewCommit,
      collectionReviewRevision: collectionReviewRevision(historicalReview.record),
      collectionRevision: historicalReview.record.collectionRevision,
      scopeRevision: historicalReview.record.scopeRevision
    } : predecessor ? Object.fromEntries([
      "populationSourceRevision",
      "collectionReviewId",
      "collectionReviewCommit",
      "collectionReviewRevision",
      "collectionRevision",
      "scopeRevision"
    ].filter((field) => predecessor.record[field] !== undefined).map((field) => [field, predecessor.record[field]])) : {}),
    members,
    expectedCount: members.filter(({ disposition }) => disposition === "expected").length,
    completedCount: members.filter(({ disposition, result }) => disposition === "expected" && result === "passed").length,
    ...(predecessor ? { supersedesId: predecessor.record.id } : {}),
    ownerIds: obligation.ownerIds || []
  };
  if (predecessor) {
    delete record.conclusion;
    delete record.reviewedByIds;
    delete record.reconciledAt;
  }
  return {
    operation: existing ? "update" : predecessor ? "supersede" : "create",
    record,
    revision: existing || predecessor ? contentRevision((existing || predecessor).source) : null,
    membershipFinal,
    periodFinal: requiredPeriodIsFinal(item, asOf),
    instructions: (requiredPeriodIsFinal(item, asOf) ? "" : `The full period remains open through ${item.requiredCoverage.endsOn}. Reconcile after its inclusive final day. `) + (membershipFinal ? "" : `Population remains open through ${cutoff}. Record work now, then reconcile after the cutoff. `) + "Review the frozen population as one occurrence. Link each member's dated completion, exception, or non-applicability decision. Set reconciled status, counts, conclusion, reviewers, and reconciledAt only after membership and any required period are final. Use a superseding record to correct a finalized occurrence."
  };
}

export async function saveObligationOccurrence(input, options = {}) {
  return serializeWorkspaceMutation(input, (root) => saveObligationOccurrenceUnlocked(root, options));
}

async function saveObligationOccurrenceUnlocked(input, options) {
  const record = options.record;
  if (record?.type !== "obligation-occurrence") throw new Error("An Obligation occurrence record is required.");
  const loaded = await loadWorkspace(input);
  const program = resolveProgram(loaded, options.programId || record.programId);
  if (record.programId !== program.id) {
    throw new Error(`Occurrence "${record.id}" belongs to Program "${record.programId}", not "${program.id}".`);
  }
  const now = options.now ? new Date(options.now) : new Date();
  if (Number.isNaN(now.getTime())) throw new Error("A valid occurrence save time is required.");
  if (record.reconciledAt && new Date(record.reconciledAt) > now) {
    throw new Error("The occurrence reconciliation time cannot be in the future.");
  }
  const existing = loaded.entries.find(({ record: current }) => current.id === record.id);
  if (existing?.record.programId && existing.record.programId !== program.id) {
    throw new Error(`Existing occurrence "${record.id}" belongs to Program "${existing.record.programId}", not "${program.id}".`);
  }
  if (record.supersedesId && !existing) {
    requireMutationRevision(options.expectedRevision, `Obligation occurrence "${record.supersedesId}"`);
    if (existing) throw new Error(`Superseding occurrence "${record.id}" already exists.`);
    const predecessor = loaded.entries.find(({ record: current }) => (
      current.type === "obligation-occurrence" && current.id === record.supersedesId
    ));
    if (!predecessor) throw new Error(`Superseded occurrence "${record.supersedesId}" was not found.`);
    if (predecessor.record.programId !== program.id) {
      throw new Error(`Superseded occurrence "${predecessor.record.id}" belongs to Program "${predecessor.record.programId}", not "${program.id}".`);
    }
    if (predecessor.record.status !== "reconciled") {
      throw new Error(`Occurrence "${predecessor.record.id}" must be reconciled before it can be superseded.`);
    }
    const correction = {
      ...record,
      programId: predecessor.record.programId,
      obligationId: predecessor.record.obligationId,
      ruleId: predecessor.record.ruleId,
      occurrenceKey: predecessor.record.occurrenceKey,
      coverage: predecessor.record.coverage,
      membershipCutoffAt: predecessor.record.membershipCutoffAt
    };
    for (const field of [
      "populationSourceRevision",
      "collectionReviewId",
      "collectionReviewCommit",
      "collectionReviewRevision",
      "collectionRevision",
      "scopeRevision"
    ]) {
      if (predecessor.record[field] === undefined) delete correction[field];
      else correction[field] = predecessor.record[field];
    }
    assertOccurrenceMembersMatch(correction, predecessor.record);
    return applyResourceBatch(input, {
      workflowCapability: INTERNAL_WORKFLOW_CAPABILITIES.obligationOccurrenceSupersession,
      create: [correction],
      update: [{ ...predecessor.record, status: "superseded" }],
      contentUpdates: { [correction.id]: options.content || {} },
      expectedRevisions: { [predecessor.record.id]: options.expectedRevision }
    });
  }
  const windowStart = record.coverage?.kind === "range" ? record.coverage.startsOn : record.coverage?.on;
  const scaffold = await scaffoldObligationOccurrence(input, {
    obligationId: record.obligationId,
    programId: record.programId,
    windowStart,
    asOf: currentCalendarDate(loaded.workspace.timezone, now),
    populationAsOf: record.membershipCutoffAt
  });
  assertOccurrenceDerivedFields(record, scaffold.record);
  assertOccurrenceMembersMatch(record, scaffold.record);
  if (record.status === "reconciled" && (!scaffold.membershipFinal || !scaffold.periodFinal)) {
    throw new Error(`Occurrence "${record.id}" cannot be reconciled until its population cutoff and full required period are final.`);
  }
  if (existing) requireMutationRevision(options.expectedRevision, `Obligation occurrence "${record.id}"`);
  return existing
    ? updateResource(input, "obligation-occurrence", record.id, record, {
        workflowCapability: INTERNAL_WORKFLOW_CAPABILITIES.obligationOccurrenceReconciliation,
        expectedRevision: options.expectedRevision,
        content: options.content
      })
    : createResource(input, record, {
        workflowCapability: INTERNAL_WORKFLOW_CAPABILITIES.obligationOccurrenceReconciliation,
        content: options.content
      });
}

function assertOccurrenceDerivedFields(record, scaffold) {
  const fields = [
    "id",
    "type",
    "programId",
    "obligationId",
    "ruleId",
    "occurrenceKey",
    "coverage",
    "requiredCoverage",
    "populationSourceRevision",
    "membershipCutoffAt",
    "collectionReviewId",
    "collectionReviewCommit",
    "collectionReviewRevision",
    "collectionRevision",
    "scopeRevision",
    "ownerIds"
  ];
  if (fields.some((field) => JSON.stringify(record[field]) !== JSON.stringify(scaffold[field]))) {
    throw new Error("The Obligation occurrence identity, coverage, cutoff, or source population changed. Scaffold it again.");
  }
}

function assertOccurrenceMembersMatch(record, scaffold) {
  const memberIds = (record.members || []).map(({ resourceId }) => resourceId);
  const scaffoldMemberIds = (scaffold.members || []).map(({ resourceId }) => resourceId);
  if (JSON.stringify(memberIds) !== JSON.stringify(scaffoldMemberIds)) {
    throw new Error("The Obligation occurrence population changed. Scaffold it again before saving.");
  }
}

function requireMutationRevision(revision, target) {
  if (typeof revision !== "string" || revision.length === 0) {
    throw new Error(`A revision is required when changing ${target}. Reload the resource and try again.`);
  }
}

function obligationActivationError(message, code = "FILEGRC_OBLIGATION_RULE_ACTIVATION") {
  return Object.assign(new Error(message), { code });
}

function obligationActivationTimestamp(local, timezone) {
  try { return timestampFromLocalDateTime(local, timezone); }
  catch (error) { throw obligationActivationError(error.message); }
}

export async function scaffoldObligationRuleActivation(input, options = {}) {
  const loaded = typeof input === "object" && input.entries ? input : await loadWorkspace(input);
  if (!modelSupports(loaded.model, "rolled-up-obligations")) {
    throw obligationActivationError("Obligation rule activation requires data model v9.");
  }
  const ruleEntry = loaded.entries.find(({ record }) => (
    record.type === "obligation-rule" && record.id === options.ruleId
  ));
  if (!ruleEntry) throw obligationActivationError(`Obligation rule "${options.ruleId || ""}" was not found.`);
  if (!ruleEntry.record.recurrence || !["calendar", "event"].includes(ruleEntry.record.recurrence.mode)) throw obligationActivationError("Complete the actual recurrence before activating this schedule.");
  if (!["proposed", "approved"].includes(ruleEntry.record.status)) {
    throw obligationActivationError(`Obligation rule "${ruleEntry.record.id}" is already ${ruleEntry.record.status}.`);
  }
  const obligationEntry = loaded.entries.find(({ record }) => (
    record.type === "obligation" && record.id === ruleEntry.record.obligationId
  ));
  if (!obligationEntry) throw obligationActivationError(`Obligation "${ruleEntry.record.obligationId}" was not found.`);
  const priorEntry = obligationEntry.record.activeRuleId && obligationEntry.record.activeRuleId !== ruleEntry.record.id
    ? loaded.entries.find(({ record }) => record.id === obligationEntry.record.activeRuleId)
    : null;
  const openOccurrenceEntries = priorEntry
    ? loaded.entries.filter(({ record }) => (
        record.type === "obligation-occurrence"
        && record.obligationId === obligationEntry.record.id
        && record.ruleId === priorEntry.record.id
        && record.status === "open"
      ))
    : [];
  const now = options.now ? new Date(options.now) : new Date();
  if (Number.isNaN(now.getTime())) throw obligationActivationError("A valid activation time is required.");
  const timezone = options.timezone || ruleEntry.record.timezone || loaded.workspace.timezone;
  const date = options.approvedOn || currentCalendarDate(timezone, now);
  const suggestedInstant = new Date(now.getTime() + 5 * 60 * 1000);
  const effectiveLocal = options.effectiveLocal
    || (options.effectiveAt
      ? localDateTimeValue(options.effectiveAt, timezone)
      : localDateTimeValue(suggestedInstant, timezone).replace(/:\d{2}$/, ":00"));
  const effectiveAt = options.effectiveLocal
    ? obligationActivationTimestamp(effectiveLocal, timezone)
    : options.effectiveAt || obligationActivationTimestamp(effectiveLocal, timezone);
  const effectiveOn = currentCalendarDate(timezone, new Date(effectiveAt));
  const reviewRecurrence = ruleEntry.record.recurrence.anchorMode === "activation"
    ? obligationRuleRecurrence({ ...ruleEntry.record, effectiveAt, timezone })
    : ruleEntry.record.recurrence;
  const review = {
    revision: contentRevision(ruleEntry.source),
    recurrence: ruleEntry.record.recurrence,
    window: ruleEntry.record.window || null,
    selector: ruleEntry.record.selector || null,
    rationale: ruleEntry.record.rationale,
    sourceResourceIds: ruleEntry.record.sourceResourceIds || [],
    firstAffectedOn: ruleEntry.record.recurrence.mode === "calendar"
      ? nextCalendarOccurrence(reviewRecurrence, effectiveOn)
      : null,
    ...(priorEntry ? { initialWindowReplacement: initialWindowReplacement(loaded, { ...ruleEntry.record,
      supersedesId: priorEntry.record.id, cutoverDecision: INITIAL_WINDOW_CUTOVER, effectiveAt, approvedOn: date,
      approvedByIds: options.approvedByIds || [], timezone }, { candidate: true, checkAuthority: false }) } : {}),
    ...(priorEntry ? {
      prior: {
        id: priorEntry.record.id,
        recurrence: priorEntry.record.recurrence,
        window: priorEntry.record.window || null,
        selector: priorEntry.record.selector || null
      }
    } : {})
  };
  return {
    rule: { id: ruleEntry.record.id, title: ruleEntry.record.title },
    obligation: { id: obligationEntry.record.id, title: obligationEntry.record.title },
    priorRule: priorEntry ? { id: priorEntry.record.id, title: priorEntry.record.title } : null,
    openOccurrences: openOccurrenceEntries.map(({ record }) => ({ id: record.id, title: record.title })),
    review,
    payload: {
      ruleId: ruleEntry.record.id,
      confirmedRevision: options.confirmedRevision || null,
      approvedByIds: options.approvedByIds || [],
      approvedOn: date,
      effectiveAt,
      effectiveLocal,
      timezone,
      ...(priorEntry ? { cutoverDecision: options.cutoverDecision || ruleEntry.record.cutoverDecision || (openOccurrenceEntries.length ? "keep-open-window" : "new-windows-only") } : {}),
      expectedRevisions: {
        [ruleEntry.record.id]: contentRevision(ruleEntry.source),
        [obligationEntry.record.id]: contentRevision(obligationEntry.source),
        ...(priorEntry ? { [priorEntry.record.id]: contentRevision(priorEntry.source) } : {}),
        ...Object.fromEntries(openOccurrenceEntries.map((entry) => [entry.record.id, contentRevision(entry.source)]))
      }
    },
    reviewerCandidates: loaded.resources
      .filter((record) => record.type === "person" && record.status === "active")
      .map(({ id, title }) => ({ id, title }))
  };
}

export function planObligationRuleActivation(input, options = {}) {
  return withAssessmentCache(() => planObligationRuleActivationUncached(input, options));
}

async function planObligationRuleActivationUncached(input, options) {
  const loaded = typeof input === "object" && input.entries ? input : await loadWorkspace(input);
  const scaffold = await scaffoldObligationRuleActivation(loaded, options);
  for (const [id, revision] of Object.entries(options.expectedRevisions || {})) {
    const entry = loaded.entries.find(({ record }) => record.id === id);
    if (!entry || !revisionsMatch("content", revision, contentRevision(entry.source))) throw obligationActivationError("An Obligation activation source changed. Scaffold and review the current revisions again.", "FILEGRC_OBLIGATION_RULE_STALE");
  }
  if (!(options.approvedByIds || []).length) throw obligationActivationError("Select at least one person who approved this rule.");
  if (!revisionsMatch("content", options.confirmedRevision, scaffold.review.revision)) {
    throw obligationActivationError("Confirm the current Obligation rule revision before activation.");
  }
  const approverIds = [...new Set(options.approvedByIds || [])];
  if (approverIds.some((id) => !loaded.resources.some((record) => (
    record.type === "person" && record.id === id && record.status === "active"
  )))) {
    throw obligationActivationError("Every Obligation rule approver must be an active Person.");
  }
  const rule = loaded.resources.find((record) => record.id === scaffold.rule.id);
  const obligation = loaded.resources.find((record) => record.id === scaffold.obligation.id);
  const prior = scaffold.priorRule ? loaded.resources.find((record) => record.id === scaffold.priorRule.id) : null;
  const openOccurrences = scaffold.openOccurrences
    .map(({ id }) => loaded.resources.find((record) => record.id === id))
    .filter(Boolean);
  const approvedOn = options.approvedOn || scaffold.payload.approvedOn;
  const effectiveAt = options.effectiveLocal
    ? obligationActivationTimestamp(options.effectiveLocal, scaffold.payload.timezone)
    : options.effectiveAt || scaffold.payload.effectiveAt;
  const effectiveOn = currentCalendarDate(options.timezone || scaffold.payload.timezone, new Date(effectiveAt));
  const now = options.now ? new Date(options.now) : new Date();
  if (Number.isNaN(now.getTime())) throw obligationActivationError("A valid activation time is required.");
  const today = currentCalendarDate(options.timezone || scaffold.payload.timezone, now);
  if (approvedOn > today) throw obligationActivationError("The rule approval date cannot be in the future.");
  if (effectiveOn < approvedOn) throw obligationActivationError("The rule effective time cannot be before approval.");
  if (new Date(effectiveAt) < now) throw obligationActivationError("The rule effective time cannot be in the past.");
  const ruleModeObligation = {
    ...obligation,
    status: "active",
    scheduleMode: "rule",
    ruleIds: [...new Set([...(obligation.ruleIds || []), rule.id])],
    activeRuleId: rule.id
  };
  for (const field of ["recurrence", "window", "startsOn", "endsOn"]) {
    delete ruleModeObligation[field];
  }
  const updates = [
    {
      ...rule,
      status: "active",
      approvedByIds: approverIds,
      approvedOn,
      effectiveAt,
      timezone: options.timezone || scaffold.payload.timezone,
      ...(prior ? {
        supersedesId: prior.id,
        cutoverDecision: options.cutoverDecision || scaffold.payload.cutoverDecision
      } : {})
    },
    ruleModeObligation
  ];
  const cutoverDecision = options.cutoverDecision || scaffold.payload.cutoverDecision;
  if (cutoverDecision === INITIAL_WINDOW_CUTOVER) {
    const replacement = initialWindowReplacement(loaded, updates[0], { candidate: true });
    if (replacement?.issues.length) throw obligationActivationError(replacement.issues.join(" "));
  }
  if (prior && openOccurrences.length && cutoverDecision === "new-windows-only") {
    throw obligationActivationError("This rule has open occurrences. Keep them open or supersede them at cutover.");
  }
  if (cutoverDecision === "supersede-open-window") {
    updates.push(...openOccurrences.map((record) => ({ ...record, status: "superseded" })));
  }
  if (prior) updates.push({ ...prior, status: "retired", retiredOn: effectiveOn });
  return { review: scaffold.review, update: updates, expectedRevisions: options.expectedRevisions || scaffold.payload.expectedRevisions };
}

export async function activateObligationRule(input, options = {}) {
  const plan = await planObligationRuleActivation(input, options);
  return applyResourceBatch(input, {
    workflowCapability: INTERNAL_WORKFLOW_CAPABILITIES.obligationRuleActivation,
    update: plan.update, expectedRevisions: plan.expectedRevisions
  });
}

function occurrenceProofDate(occurrence, asOf, timezone = "UTC") {
  if (occurrence?.status !== "reconciled") return asOf;
  const date = completionDate({ completedAt: occurrence.reconciledAt }, timezone);
  return date && date <= asOf ? date : asOf;
}

function completionMatchesOccurrenceMember(record, field, memberId, model, resources, occurrence, obligation, timezone, root, currentById, programId) {
  const context = occurrenceCompletionContext(root, occurrence, record, model, resources, timezone);
  const byId = context.resources === resources ? currentById : resourceIndex(context.resources).byId;
  return completionMatchesMember(record, field, memberId, context.model, byId, byId.get(obligation.id) || obligation, programId);
}

function completionPassesOccurrence(record, obligation, activity, model, resources, occurrence, asOf, timezone, root, currentById, programId) {
  const context = occurrenceCompletionContext(root, occurrence, record, model, resources, timezone);
  const byId = context.resources === resources ? currentById : resourceIndex(context.resources).byId;
  if (!completionCoversRequiredPeriod(record, occurrence.requiredCoverage, executionDate(record, context.model, timezone), asOf)) return false;
  return completionPassesActivity(record, activity, context.model, byId, occurrenceProofDate(occurrence, asOf, timezone), timezone, byId.get(obligation.id) || obligation, programId, { ...context, root });
}

function completionPassesActivity(record, activity, model, byId, asOf, timezone = "UTC", obligation, programId, sourceContext = {}) {
  const assessmentDate = asOf || currentCalendarDate(timezone);
  if (record.type === "attestation") {
    if (record.status !== "completed" || !record.completedOn || record.completedOn > assessmentDate
      || attestationBindingIssue(record, model, byId)) return false;
    try { assertHistoricalRecordValid(record, model, resourceDataPath(model, record)); } catch { return false; }
  }
  if (model && modelSupports(model, "operating-preparation") && model.operatingPreparation?.completionRecords?.[record.type]) {
    const spec = model.operatingPreparation.completionRecords[record.type];
    if (byId && (record.type === "evidence"
      ? preparationEvidenceIssues(record, byId, assessmentDate).length
      : (record.evidenceIds || []).some((id) => preparationEvidenceIssues(byId.get(id), byId, assessmentDate).length))) return false;
    try { assertHistoricalRecordValid(record, model, resourceDataPath(model, record)); } catch { return false; }
    if (executionDate(record, model, timezone) > assessmentDate) return false;
    if (spec.reviewDateField && record[spec.reviewDateField] > assessmentDate) return false;
    if (spec.externalOperationProof && (record.readinessTest === true || record.artifactSubtype !== activity.activityType || !record.businessEventAt)) return false;
    if (!spec.statuses.includes(record.status) || spec.resultField && !spec.passingResults.includes(record[spec.resultField])) return false;
    if (activity.completionProfile && record.profileId !== activity.completionProfile) return false;
  }
  if (record.type === "access-review" && obligation && !obligation.scopeResourceIds?.length
    && !obligation.selector && !byId.get(obligation.activeRuleId)?.selector && modelSupports(model, "operating-preparation")) {
    const resources = sourceContext.resources || [...byId.values()];
    const loaded = { ...sourceContext, resources, model, workspace: resources.find(({ type }) => type === "workspace") };
    const programs = resources.filter((candidate) => candidate.type === "program" && candidate.status !== "retired"
      && (!programId || candidate.id === programId) && recordBelongsToProgram(obligation, candidate, byId, model));
    if (programs.length !== 1) return false;
    const program = programs[0];
    const controls = providerAccessControls(loaded, program);
    if (!assessProgramAccessReview(record, loaded, program, controls, assessmentDate).complete) return false;
  }
  const aggregate = activity.aggregate;
  if (model?.operatingPreparation?.completionRecords?.[record.type]?.externalOperationProof) return true;
  if (!aggregate) return true;
  if (aggregate.passingStatuses?.length && !aggregate.passingStatuses.includes(record.status)) return false;
  if (aggregate.passingResults?.length) {
    const result = record.decision ?? record.outcome ?? record.result;
    if (!aggregate.passingResults.includes(result)) return false;
  }
  return true;
}

export function completionMatchesMember(record, field, resourceId, model, byId, obligation, programId) {
  if (record?.type === "attestation") {
    const { expectedPeople, requiredSubjects } = attestationCompletionScope(obligation, byId);
    if (expectedPeople.length && !expectedPeople.includes(record.personId)) return false;
    const subjects = new Set(record.subjectResourceIds || []);
    if (!requiredSubjects.length || requiredSubjects.some((id) => !subjects.has(id))) return false;
    const memberType = byId?.get(resourceId)?.type;
    if (memberType === "person") return record.personId === resourceId;
    return Boolean(model?.resources.attestation?.fields.subjectResourceIds?.relation?.includes(memberType)
      && subjects.has(resourceId));
  }
  // The workspace is the planner sentinel for a single unscoped activity,
  // not a literal member of the native completion record's population.
  if (byId?.get(resourceId)?.type === "workspace" && !obligation?.scopeResourceIds?.length
    && obligation) {
    const programs = [...(byId?.values() || [])].filter((candidate) => candidate.type === "program" && candidate.status !== "retired"
      && (!programId || candidate.id === programId) && recordBelongsToProgram(obligation, candidate, byId, model));
    return programs.length === 0 && (record.obligationId === obligation.id || !modelSupports(model, "program-scope"))
      || programs.some((program) => recordBelongsToProgram(record, program, byId, model));
  }
  const includes = (value) => Array.isArray(value) ? value.includes(resourceId) : value === resourceId;
  if (field && includes(record[field])) return true;
  const spec = modelSupports(model, "operating-preparation") && model?.operatingPreparation?.completionRecords?.[record.type];
  if (!spec) return false;
  if (spec.scopeFields.some((name) => includes(record[name]))) return true;
  // Components carry their System membership through systemUses. A Component
  // result can cover that System, but a broad System result never proves that
  // every individual Component was tested. Explicit System scope wins over
  // inference, and a shared Component needs proof naming the intended System.
  const scopeIds = spec.scopeFields.flatMap((name) => Array.isArray(record[name]) ? record[name] : [record[name]]);
  if (byId?.get(resourceId)?.type === "system") {
    if (Array.isArray(record.systemIds) && record.systemIds.length
      || scopeIds.some((id) => byId.get(id)?.type === "system")) return false;
    const componentFields = spec.scopeFields.filter((name) =>
      model.resources[record.type]?.fields[name]?.relation?.includes("component"));
    const hasBoundedProof = (componentId) => (record.evidenceIds || []).some((id) => {
      const proof = byId.get(id);
      return proof?.type === "evidence" && proof.systemIds?.includes(resourceId)
        && proof.componentIds?.includes(componentId);
    });
    const scopedComponents = componentFields.flatMap((name) => Array.isArray(record[name]) ? record[name] : [record[name]]).filter(Boolean);
    if (scopedComponents.length) return scopedComponents.some((id) => {
      const component = byId.get(id);
      if (component?.type !== "component" || !Array.isArray(component.systemUses)) return false;
      const systemIds = [...new Set(component.systemUses.map((use) => use.systemId))];
      return systemIds.includes(resourceId) && (systemIds.length === 1 || hasBoundedProof(component.id));
    });
  }
  const proofFields = ["sourceResourceIds", ...model.operatingPreparation.completionRecords.evidence.scopeFields];
  return spec.allowProofScope === true && (record.evidenceIds || []).some((id) =>
    proofFields.some((name) => includes(byId?.get(id)?.[name])));
}

export async function completeObligationAction(input, options) {
  const loaded = await loadWorkspace(input);
  const action = loaded.resources.find((record) => (
    record.type === "action-item" && record.id === options?.actionItemId
  ));
  if (!action) throw new Error(`Action item "${options?.actionItemId ?? ""}" was not found.`);
  if (!action.obligationId) throw new Error(`Action item "${action.id}" is not linked to an obligation.`);
  if (action.status === "blocked") {
    throw new Error(`Action item "${action.id}" is blocked. Resolve its blockingResourceIds before completing it.`);
  }
  const obligation = loaded.resources.find((record) => (
    record.type === "obligation" && record.id === action.obligationId
  ));
  if (!obligation) throw new Error(`Obligation "${action.obligationId}" was not found.`);
  const completedOn = requireDate(options?.completedOn, "completion date");
  const event = loaded.resources.find((record) => record.type === "obligation-event" && record.id === action.sourceResourceId);
  const completionRecord = bindEffectiveReportingRoute(loaded, options.record);
  assertExpectedCompletionType(obligation, completionRecord, loaded.model);
  assertAttestationCompletionScope(obligation, completionRecord, loaded.resources, event);
  if (event?.occurredOn && completedOn < event.occurredOn) {
    throw new Error("The action completion date cannot be before its policy event date.");
  }
  return createResourceAndLink(loaded.root, completionRecord, {
    type: "action-item",
    id: action.id,
    field: "completionResourceIds",
    expectedRevision: options.expectedRevision,
    patch: {
      status: "done",
      completedOn
    }
  }, { content: options.content });
}

export async function completeObligationEvent(input, options) {
  const loaded = await loadWorkspace(input);
  const event = loaded.resources.find((record) => (
    record.type === "obligation-event" && record.id === options?.eventId
  ));
  if (!event) throw new Error(`Policy Event "${options?.eventId ?? ""}" was not found.`);
  const completedOn = requireDate(options?.completedOn, "completion date");
  if (completedOn < event.occurredOn) {
    throw new Error("The event completion date cannot be before its occurrence date.");
  }
  resolveProgram(loaded, options.programId);
  const actions = loaded.resources.filter((record) => (
    record.type === "action-item" && record.sourceResourceId === event.id
  ));
  if (actions.length === 0) {
    throw new Error(`Policy Event "${event.id}" has no action checklist.`);
  }
  const incomplete = actions.filter((action) => !["done", "canceled"].includes(action.status));
  if (incomplete.length) {
    throw new Error(
      `Policy Event "${event.id}" still has incomplete actions across its Programs: ${incomplete.map((action) => action.id).join(", ")}.`
    );
  }
  return updateResource(loaded.root, "obligation-event", event.id, {
    ...event,
    status: "complete",
    completedOn
  }, {
    expectedRevision: options.expectedRevision
  });
}

function assertExpectedCompletionType(obligation, record, model) {
  if (!record || typeof record !== "object" || Array.isArray(record)) {
    throw new Error("A completion resource record is required.");
  }
  const expected = obligationActivity(model, obligation).completionResourceTypes;
  if (expected.length && !expected.includes(record.type)) {
    throw new Error(
      `Obligation "${obligation.id}" expects a completion resource of type ${expected.join(" or ")}, not "${record.type ?? ""}".`
    );
  }
  if (!completionMatchesObligation(record, obligation, model)) {
    throw new Error(`Completion "${record.id || ""}" does not match the adopted activity profile, subtype, or Obligation linkage.`);
  }
}

function attestationCompletionScope(obligation = {}, byId = new Map(), event = null) {
  const eventPeople = (event?.subjectResourceIds || []).filter((id) => byId.get(id)?.type === "person");
  const expectedPeople = eventPeople.length
    ? eventPeople
    : (obligation.scopeResourceIds || []).filter((id) => byId.get(id)?.type === "person");
  const primarySubjects = [obligation.templateResourceId, ...(obligation.scopeResourceIds || [])]
    .filter((id) => ["policy", "document", "training", "action-item"].includes(byId.get(id)?.type));
  return { expectedPeople, requiredSubjects: primarySubjects.length ? primarySubjects : obligation.policyIds || [] };
}

function assertAttestationCompletionScope(obligation, record, resources, event = null) {
  if (record?.type !== "attestation") return;
  const { expectedPeople, requiredSubjects } = attestationCompletionScope(obligation, resourceIndex(resources).byId, event);
  if (expectedPeople.length && !expectedPeople.includes(record.personId)) {
    throw new Error(`Attestation personId must name the Person in scope for Obligation "${obligation.id}".`);
  }
  const actualSubjects = new Set(record.subjectResourceIds || []);
  if (!requiredSubjects.length || requiredSubjects.some((id) => !actualSubjects.has(id))) {
    throw new Error(`Attestation subjects must include every authored subject in scope for Obligation "${obligation.id}".`);
  }
}

async function completionContentMatches(loaded, record, content = {}) {
  const slots = new Map(markdownEntries(loaded.model, record).flatMap((slot) => [[slot.name, slot.path], [slot.path, slot.path]]));
  for (const [name, value] of Object.entries(content)) {
    if (!slots.has(name) || typeof value !== "string") return false;
    let stored;
    try { stored = await readFile(join(loaded.dataRoot, slots.get(name)), "utf8"); }
    catch (error) { if (error.code !== "ENOENT") throw error; stored = ""; }
    if (stored !== value && stored !== `${value.trimEnd()}\n`) return false;
  }
  return true;
}

function obligationCompletionContext(loaded, item) {
  const rule = loaded.entries.find(({ record }) => record.id === item.ruleId);
  const occurrence = loaded.entries.find(({ record }) => record.id === item.occurrenceId);
  return {
    windowStart: item.dueWindowStart,
    ruleId: item.ruleId,
    ruleRevision: rule ? contentRevision(rule.source) : null,
    occurrenceId: occurrence?.record.id || null,
    occurrenceRevision: occurrence ? contentRevision(occurrence.source) : null
  };
}

function plannedOccurrenceForScaffold(loaded, obligation, windowStart, completedOn, programId) {
  const start = requireDate(windowStart, "occurrence window start");
  const plan = planObligations(loaded.resources, { loaded,
    root: loaded.root,
    programId,
    from: start,
    asOf: completedOn,
    through: start,
    includeComplete: true,
    model: loaded.model
  });
  const item = plan.calendarItems.find((candidate) => (
    candidate.obligationId === obligation.id && candidate.dueWindowStart === start
  ));
  if (!item) {
    throw new Error(`No ${obligation.id} occurrence starts on ${start}. Run filegrc obligations --json and use its dueWindowStart.`);
  }
  return item;
}

function plannedActionForScaffold(loaded, action, completedOn, programId) {
  const plan = planObligations(loaded.resources, { loaded,
    root: loaded.root,
    programId,
    asOf: completedOn,
    through: completedOn,
    includeComplete: true,
    model: loaded.model
  });
  const item = plan.eventItems.find((candidate) => candidate.actionItemId === action.id);
  if (!item) throw new Error(`Action item "${action.id}" is not an active Work Queue item.`);
  return item;
}

function applyCompletionScaffoldDefaults(record, context) {
  const { loaded, item, obligation, completedOn, activity, program } = context;
  const byId = resourceIndex(loaded.resources).byId;
  const responsiblePeople = currentPeopleForParties(loaded.resources, item.ownerIds || []);
  if (!responsiblePeople.length) {
    throw new Error(`Obligation "${obligation.id}" needs an active owner whose Appointment or Team resolves to a current Person.`);
  }
  const reviewer = loaded.resources.find((candidate) => (
    candidate.type === "person"
    && ["active", "external"].includes(candidate.status)
    && !responsiblePeople.includes(candidate.id)
  ));
  const reviewerIds = reviewer ? [reviewer.id] : [];
  const systemIds = loaded.resources
    .filter((candidate) => (
      candidate.type === "system"
      && candidate.status !== "retired"
      && (program.systemIds || []).includes(candidate.id)
    ))
    .map(({ id }) => id);
  const vendorIds = loaded.resources
    .filter((candidate) => candidate.type === "vendor" && candidate.status !== "terminated")
    .map(({ id }) => id);
  const timestamp = completedOn === new Date().toISOString().slice(0, 10)
    ? new Date().toISOString()
    : null;
  const coverage = {
    kind: "range",
    startsOn: item.dueWindowStart || completedOn,
    endsOn: item.dueWindowEnd || completedOn
  };
  const common = { status: "complete" };
  const defaults = {
    meeting: () => {
      const team = completionTeam(loaded.resources, item.ownerIds || []);
      if (!team) throw new Error("A Meeting completion needs an active Team with an active chair.");
      return {
        ...common,
        teamId: team.id,
        chairIds: currentPeopleForParties(loaded.resources, team.chairIds || []),
        scheduledFor: completedOn,
        startedAt: timestamp,
        endedAt: timestamp,
        attendeeIds: responsiblePeople
      };
    },
    "policy-review": () => ({
      ...common,
      scopeResourceIds: obligation.scopeResourceIds || [],
      reviewerIds,
      completedOn,
      outcome: "passed",
      changesRequired: false,
      evidenceIds: [],
      coverage
    }),
    "risk-assessment": () => ({
      ...common,
      completedOn,
      assessmentKind: "enterprise-risk",
      scope: "In-scope SOC 2 systems and dependencies",
      assessorIds: responsiblePeople,
      reviewerIds,
      methodology: program.riskMethodology?.method || "Documented risk methodology",
      summary: "",
      evidenceIds: [],
      approvedOn: completedOn
    }),
    attestation: () => {
      const personId = (item.subjectResourceIds || []).find((id) => byId.get(id)?.type === "person")
        || (obligation.scopeResourceIds || []).find((id) => byId.get(id)?.type === "person");
      const primarySubjectIds = [...new Set([
        obligation.templateResourceId,
        ...(obligation.scopeResourceIds || [])
      ].filter((id) => ["policy", "document", "training", "action-item"].includes(byId.get(id)?.type)))];
      const subjectResourceIds = primarySubjectIds.length ? primarySubjectIds : [...(obligation.policyIds || [])];
      if (!personId) throw new Error("An Attestation completion needs the Person who made the acknowledgement or completed the training.");
      if (!subjectResourceIds.length) throw new Error("An Attestation completion needs the exact Policy, Document, Training, or Action Item content acknowledged.");
      return {
        status: "completed",
        ...(loaded.model.resources.attestation?.fields?.programId ? { programId: program.id } : {}),
        subjectResourceIds,
        personId,
        attestationKind: obligation.activityType || "completion",
        assignedOn: item.dueWindowStart || completedOn,
        dueOn: item.dueWindowEnd || completedOn,
        completedOn,
        attestationMethod: "git-approval"
      };
    },
    "access-review": () => {
      if (!systemIds.length) throw new Error("An Access Review completion needs an active in-scope System.");
      return {
        ...common,
        completedOn,
        reviewerIds: responsiblePeople,
        systemIds,
        scope: "Privileged, production, and important-system access",
        outcome: "passed",
        evidenceIds: [],
        approvedByIds: reviewerIds,
        approvedOn: completedOn,
        coverage
      };
    },
    "vulnerability-scan": () => ({
      ...common,
      scanKind: "vulnerability",
      scope: "In-scope systems",
      operatorIds: responsiblePeople,
      scheduledFor: completedOn,
      completedAt: timestamp,
      systemIds,
      resultSummary: "",
      evidenceIds: [],
      reviewerIds,
      reviewedOn: completedOn
    }),
    "penetration-test": () => ({
      ...common,
      testKind: "independent",
      scope: "In-scope systems and service boundary",
      coverage: { kind: "as-of", on: completedOn },
      ownerIds: responsiblePeople,
      outcome: "passed",
      evidenceIds: [],
      systemIds,
      completedOn,
      reviewerIds,
      reviewedOn: completedOn
    }),
    "control-test": () => ({
      ...common,
      controlId: obligation.controlIds?.[0] || null,
      testKinds: [obligation.activityType || "control-operation"],
      performedBy: "management",
      testerIds: responsiblePeople,
      reviewerIds,
      completedOn,
      reviewedOn: completedOn,
      outcome: "passed",
      evidenceIds: [],
      coverage
    }),
    "control-activity": () => {
      const allowedScopeTypes = new Set(
        loaded.model.resources["control-activity"].fields.scopeResourceIds.relation || []
      );
      const requestedScopeIds = item.subjectResourceIds || item.scopeResourceIds || obligation.scopeResourceIds || [];
      const validScopeIds = requestedScopeIds.filter((id) => allowedScopeTypes.has(byId.get(id)?.type));
      const fallbackScopeIds = systemIds.length
        ? systemIds
        : (item.controlIds || obligation.controlIds || []).filter((id) => allowedScopeTypes.has(byId.get(id)?.type));
      return {
        ...common,
        profileId: activity.completionProfile || obligation.activityType,
        obligationId: obligation.id,
        controlIds: item.controlIds || obligation.controlIds || [],
        scopeResourceIds: validScopeIds.length
          ? validScopeIds
          : fallbackScopeIds.length ? fallbackScopeIds : [loaded.workspace.id],
        performerIds: responsiblePeople,
        completedAt: timestamp,
        method: "",
        result: "",
        reviewerIds: [],
        reviewedOn: completedOn,
        ownerIds: item.ownerIds || obligation.ownerIds || []
      };
    },
    exercise: () => ({
      ...common,
      exerciseKind: item.title.toLowerCase().includes("continuity") ? "business-continuity" : "incident-response",
      scheduledFor: completedOn,
      facilitatorIds: responsiblePeople,
      objective: item.title,
      outcome: "passed",
      evidenceIds: [],
      systemIds,
      completedAt: timestamp
    }),
    "backup-test": () => {
      if (!systemIds.length) throw new Error("A Backup Test completion needs an active in-scope System.");
      return {
        ...common,
        systemIds,
        scheduledFor: completedOn,
        operatorIds: responsiblePeople,
        reviewerIds,
        outcome: "passed",
        evidenceIds: [],
        completedAt: timestamp
      };
    },
    "vendor-review": () => {
      const subjectVendor = (item.subjectResourceIds || []).find((id) => vendorIds.includes(id));
      if (!subjectVendor && !vendorIds.length) throw new Error("A Vendor Review completion needs an active Vendor.");
      return {
        ...common,
        vendorId: subjectVendor || vendorIds[0],
        reviewerIds: responsiblePeople,
        completedOn,
        decision: "approved",
        evidenceIds: [],
        coverage
      };
    }
  };
  const values = defaults[record.type]?.() || {
    status: "collected",
    artifactKind: "business-record",
    artifactSubtype: obligation.activityType || "control-operation",
    sourceKind: "authored-record",
    sourceDescription: "Internal control operation",
    collectedOn: completedOn,
    collectorIds: responsiblePeople,
    classificationId: defaultClassificationId(loaded),
    coverage,
    controlIds: item.controlIds || obligation.controlIds || [],
    sourceResourceIds: [obligation.id]
  };
  Object.assign(record, values);
}

function currentPeopleForParties(resources, ids = [], seen = new Set()) {
  const byId = resourceIndex(resources).byId;
  const people = [];
  for (const id of ids) {
    if (seen.has(id)) continue;
    seen.add(id);
    const party = byId.get(id);
    if (party?.type === "person" && ["active", "external"].includes(party.status)) people.push(party.id);
    if (party?.type === "team" && party.status === "active") {
      people.push(...currentPeopleForParties(resources, [...(party.memberIds || []), ...(party.chairIds || [])], seen));
    }
    if (party?.type === "appointment" && party.status === "active") {
      people.push(...currentPeopleForParties(resources, [party.holderId], seen));
    }
  }
  return [...new Set(people)];
}

function completionTeam(resources, ownerIds) {
  const owners = new Set(ownerIds);
  const teams = resources.filter((record) => record.type === "team");
  const owned = teams.filter((record) => owners.has(record.id));
  return (owned.length ? owned : teams).find((record) => (
    record.status === "active"
    && currentPeopleForParties(resources, record.chairIds || []).length
  )) || null;
}

function defaultClassificationId(loaded) {
  if (modelSupports(loaded.model, "program-scope")) {
    return loaded.resources.find(({ type, id, status }) => type === "classification" && id === "internal" && status === "active")?.id
      || loaded.resources.find(({ type, status }) => type === "classification" && status === "active")?.id
      || "";
  }
  const definitions = loaded.workspace.classificationDefinitions || {};
  return Object.hasOwn(definitions, "internal") ? "internal" : Object.keys(definitions)[0] || "";
}

function effectiveReportingRoute(loaded, purpose, asOf) {
  const cutoff = timestampFromLocalDateTime(`${asOf}T23:59:59`, loaded.workspace.timezone);
  return loaded.entries
    .filter(({ record }) => (
      record.type === "reporting-route"
      && ["active", "retired"].includes(record.status)
      && record.purpose === purpose
      && record.priority === "primary"
      && new Date(record.effectiveAt) <= new Date(cutoff)
      && (!record.endsAt || new Date(record.endsAt) > new Date(cutoff))
    ))
    .sort((left, right) => right.record.effectiveAt.localeCompare(left.record.effectiveAt))[0] || null;
}

function bindEffectiveReportingRoute(loaded, record) {
  if (
    record?.type !== "attestation"
    || (!loaded.model.resources.attestation?.fields?.reportingRouteId
      && !loaded.model.resources.attestation?.fields?.reportingRouteSetId)
  ) return record;
  const date = record.assignedOn || record.completedOn || currentCalendarDate(loaded.workspace.timezone);
  if (loaded.model.resources.attestation.fields.reportingRouteSetId) {
    return bindAttestationReportingRouteSet(loaded, record);
  }
  const route = effectiveReportingRoute(loaded, "security-reporting", date);
  const bound = { ...record };
  delete bound.reportingRouteId;
  delete bound.reportingRouteRevision;
  if (!route) return bound;
  return {
    ...bound,
    reportingRouteId: route.record.id,
    reportingRouteRevision: reportingRouteRevision(route.record)
  };
}

function contentRevision(source) {
  return calculateRevision("content", source);
}

export function calendarWindow(recurrence, configuredWindow, index) {
  const occurrence = calendarOccurrence(recurrence, index);
  const next = calendarOccurrence(recurrence, index + 1);
  if (!occurrence || !next) return null;
  const startOffset = configuredWindow?.precision === "date" && Number.isInteger(configuredWindow.startsAfter)
    ? configuredWindow.startsAfter
    : 0;
  const dueWindowStart = addCalendarDays(occurrence, startOffset);
  const dueWindowEnd = configuredWindow?.precision === "date" && Number.isInteger(configuredWindow.dueAfter)
    ? addCalendarDays(occurrence, configuredWindow.dueAfter)
    : addCalendarDays(next, -1);
  const overdueOn = dueWindowEnd ? addCalendarDays(dueWindowEnd, 1) : null;
  if (!dueWindowStart || !dueWindowEnd || !overdueOn) return null;
  return {
    dueWindowStart,
    dueWindowEnd,
    overdueOn
  };
}

function eventWindow(obligation, occurredOn, occurredAt, timezone) {
  const configuredWindow = normalizedEventWindow(obligation.window);
  if (configuredWindow.precision === "timestamp" && occurredAt) {
    const startOffset = Number.isInteger(configuredWindow.startsAfter) ? configuredWindow.startsAfter : 0;
    const dueWindowStartAt = addHours(occurredAt, startOffset);
    const dueWindowEndAt = addHours(occurredAt, configuredWindow.dueAfter);
    return {
      dueWindowStart: timestampCalendarDate(dueWindowStartAt, timezone),
      dueWindowEnd: timestampCalendarDate(dueWindowEndAt, timezone),
      overdueOn: timestampCalendarDate(dueWindowEndAt, timezone),
      dueWindowStartAt,
      dueWindowEndAt,
      overdueAt: dueWindowEndAt
    };
  }
  const startOffset = Number.isInteger(configuredWindow.startsAfter) ? configuredWindow.startsAfter : 0;
  const dueWindowStart = addCalendarDays(occurredOn, startOffset);
  const dueWindowEnd = addCalendarDays(occurredOn, configuredWindow.dueAfter);
  const overdueOn = dueWindowEnd ? addCalendarDays(dueWindowEnd, 1) : null;
  if (!dueWindowStart || !dueWindowEnd || !overdueOn) {
    throw new Error("Event deadline dates must fall within the supported calendar range.");
  }
  return {
    dueWindowStart,
    dueWindowEnd,
    overdueOn
  };
}

function planEventRun(event, actionItems, byId, asOf, now, model) {
  const actions = actionItems
    .map((record) => {
      const obligation = byId.get(record.obligationId);
      const expectedCompletionTypes = obligation?.type === "obligation"
        ? obligationActivity(model, obligation).completionResourceTypes
        : [];
      const completionProfile = obligation?.type === "obligation"
        ? obligationActivity(model, obligation).completionProfile || null
        : null;
      const completionType = obligation?.type === "obligation"
        ? preferredCompletionType(obligationActivity(model, obligation), {
            ...obligation,
            subjectResourceIds: event.subjectResourceIds || []
          }, byId)
        : null;
      const completionIds = modelSupports(model, "guided-workflow")
        ? record.completionResourceIds || []
        : [...(record.completionResourceIds || []), ...(record.evidenceIds || [])];
      const linkedCompletionIds = [...new Set(completionIds)];
      const matchingCompletionIds = linkedCompletionIds.filter((id) => obligation?.type === "obligation"
        ? completionMatchesObligation(byId.get(id), obligation, model)
        : completionTypeMatches(byId.get(id), expectedCompletionTypes));
      const completionSatisfied = expectedCompletionTypes.length === 0
        || matchingCompletionIds.length > 0;
      const complete = record.status === "done" && completionSatisfied;
      const window = plannedCompletionWindow(record.completionWindow);
      const lateCompletion = complete && completionWasLate(record, matchingCompletionIds, byId, window);
      const timelinessStatus = !complete || !window.dueWindowEndAt
        ? null
        : matchingCompletionIds.some((id) => completionTimestamp(byId.get(id)))
          ? lateCompletion ? "late" : "on-time"
          : "unknown";
      const timingStatus = complete
        ? "complete"
        : window.overdueAt && new Date(now) > new Date(window.overdueAt)
          ? "overdue"
          : window.dueWindowStartAt && new Date(now) < new Date(window.dueWindowStartAt)
            ? "upcoming"
          : !window.overdueAt && window.overdueOn && window.overdueOn <= asOf
            ? "overdue"
            : window.dueWindowStart <= asOf
              ? "due"
              : "upcoming";
      const status = record.status === "blocked" ? "blocked" : timingStatus;
      return {
        key: record.id,
        kind: "event",
        eventId: event.id,
        actionItemId: record.id,
        obligationId: record.obligationId,
        title: record.title,
        activityType: obligation?.activityType || null,
        ownerIds: record.assigneeIds || [],
        policyIds: obligation?.policyIds || [],
        controlIds: obligation?.controlIds || [],
        subjectResourceIds: event.subjectResourceIds || [],
        scopeResourceIds: obligation?.scopeResourceIds || [],
        templateResourceId: obligation?.templateResourceId || null,
        completionResourceIds: record.completionResourceIds || [],
        evidenceIds: record.evidenceIds || [],
        expectedCompletionTypes,
        completionProfile,
        completionType,
        matchingCompletionIds,
        missingCompletion: record.status === "done" && !completionSatisfied,
        lateCompletion,
        timelinessStatus,
        canceledAction: record.status === "canceled",
        recordedStatus: record.status,
        completedOn: record.completedOn || null,
        blockingResourceIds: record.blockingResourceIds || [],
        blockingReason: actionBlockingReason(record, byId),
        status,
        timingStatus,
        ...window,
        ...relativeTiming(window, asOf),
        ...relativeTimestampTiming(window, now)
      };
    });
  const derivedStatus = event.status === "canceled"
    ? "canceled"
    : actions.length > 0 && actions.every((item) => item.status === "complete")
      ? "complete"
      : actions.some((item) => item.status === "overdue")
        ? "overdue"
        : actions.some((item) => item.status === "blocked")
          ? "blocked"
        : actions.length > 0 && actions.every((item) => item.status === "upcoming")
          ? "upcoming"
          : "due";
  return {
    id: event.id,
    title: event.title,
    eventType: event.eventType,
    occurredOn: event.occurredOn,
    occurredAt: event.occurredAt || null,
    subjectResourceIds: event.subjectResourceIds || [],
    actionItemIds: actions.map((item) => item.actionItemId),
    recordedStatus: event.status,
    status: derivedStatus,
    completeCount: actions.filter((item) => item.status === "complete").length,
    actions
  };
}

function completionWasLate(action, completionIds, byId, window) {
  if (window.dueWindowEndAt) {
    const completedAt = completionIds
      .map((id) => completionTimestamp(byId.get(id)))
      .filter(Boolean)
      .sort()[0];
    if (completedAt) return new Date(completedAt) > new Date(window.dueWindowEndAt);
    return !action.completedOn || action.completedOn >= window.dueWindowEndAt.slice(0, 10);
  }
  return Boolean(window.dueWindowEnd && action.completedOn && action.completedOn > window.dueWindowEnd);
}

function completionTimestamp(record) {
  if (!record) return null;
  return record.completedAt || record.occurredAt || record.collectedAt || record.verifiedAt || null;
}

function preferredCompletionType(activity, item, byId) {
  const primary = activity.completionType;
  const hasPersonSubject = [...(item.subjectResourceIds || []), ...(item.scopeResourceIds || [])]
    .some((id) => byId.get(id)?.type === "person");
  const hasAuthoredSubject = [item.templateResourceId, ...(item.scopeResourceIds || [])]
    .some((id) => ["policy", "document", "training", "action-item"].includes(byId.get(id)?.type))
    || (item.policyIds || []).some((id) => byId.get(id)?.type === "policy");
  if (primary === "attestation" && (!hasPersonSubject || !hasAuthoredSubject) && activity.completionResourceTypes.includes("evidence")) {
    return "evidence";
  }
  if (SCAFFOLDED_COMPLETION_TYPES.has(primary)) return primary;
  if (activity.completionResourceTypes.includes("evidence")) return "evidence";
  return primary;
}

function planStandaloneAction(record, byId, asOf, now) {
  const relationships = recordProgramRelationships(byId.get(record.sourceResourceId), byId);
  const window = plannedCompletionWindow(record.completionWindow);
  const complete = ["done", "canceled"].includes(record.status);
  const timingStatus = complete
    ? "complete"
    : window.overdueAt && new Date(now) > new Date(window.overdueAt)
      ? "overdue"
      : window.dueWindowStartAt && new Date(now) < new Date(window.dueWindowStartAt)
        ? "upcoming"
        : !window.overdueAt && window.overdueOn && window.overdueOn <= asOf
          ? "overdue"
          : window.dueWindowStart && window.dueWindowStart > asOf
            ? "upcoming"
            : "due";
  const status = record.status === "blocked" ? "blocked" : timingStatus;
  return {
    key: record.id,
    kind: "action",
    actionItemId: record.id,
    sourceResourceId: record.sourceResourceId,
    title: record.title,
    ownerIds: record.assigneeIds || [],
    policyIds: relationships.policyIds,
    controlIds: relationships.controlIds,
    systemIds: relationships.systemIds,
    completionResourceIds: record.completionResourceIds || [],
    evidenceIds: record.evidenceIds || [],
    recordedStatus: record.status,
    completedOn: record.completedOn || null,
    blockingResourceIds: record.blockingResourceIds || [],
    blockingReason: actionBlockingReason(record, byId),
    status,
    timingStatus,
    ...window,
    ...relativeTiming(window, asOf),
    ...relativeTimestampTiming(window, now)
  };
}

function actionBlockingReason(record, byId) {
  if (record.status !== "blocked") return null;
  const blockers = (record.blockingResourceIds || []).map((id) => byId.get(id)?.title || id);
  return blockers.length
    ? `Blocked by ${blockers.join(", ")}.`
    : "The Action Item is marked blocked but has no blocking resource.";
}

function storedCompletionWindow(window, timezone) {
  if (window.dueWindowEndAt) {
    return {
      precision: "timestamp",
      startsAt: window.dueWindowStartAt,
      dueAt: window.dueWindowEndAt,
      overdueAt: window.overdueAt || window.dueWindowEndAt,
      timezone
    };
  }
  return {
    precision: "date",
    startsOn: window.dueWindowStart,
    dueOn: window.dueWindowEnd,
    overdueOn: window.overdueOn
  };
}

function plannedCompletionWindow(window) {
  if (window?.precision === "timestamp") {
    return {
      dueWindowStart: timestampCalendarDate(window.startsAt, window.timezone),
      dueWindowEnd: timestampCalendarDate(window.dueAt, window.timezone),
      overdueOn: timestampCalendarDate(window.overdueAt, window.timezone),
      dueWindowStartAt: window.startsAt,
      dueWindowEndAt: window.dueAt,
      overdueAt: window.overdueAt
    };
  }
  return {
    dueWindowStart: window?.startsOn || null,
    dueWindowEnd: window?.dueOn || null,
    overdueOn: window?.overdueOn || null,
    dueWindowStartAt: null,
    dueWindowEndAt: null,
    overdueAt: null
  };
}

function completionFallsInWindow(record, window, timezone = "UTC", model) {
  const date = executionDate(record, model, timezone);
  return Boolean(date && date >= window.dueWindowStart && date <= window.dueWindowEnd);
}

export function assessCompletionForObligation(record, obligation, loaded, options = {}) {
  return withAssessmentCache(() => assessCompletionForObligationUncached(record, obligation, loaded, options));
}

function assessCompletionForObligationUncached(record, obligation, loaded, options) {
  if (loaded.historicalCommit) obligation = loaded.resources.find(({ id }) => id === obligation.id) || obligation;
  const activity = obligationActivity(loaded.model, obligation);
  const byId = registerGovernedLookup(new Map(loaded.resources.map((current) => [current.id, current])), loaded);
  const date = executionDate(record, loaded.model, loaded.workspace?.timezone || "UTC");
  const issues = [];
  if (!completionMatchesObligation(record, obligation, loaded.model)) issues.push("Use the completion record type, activity profile, subtype, and Obligation linkage required by the adopted activity.");
  if (!completionPassesActivity(record, activity, loaded.model, byId, options.asOf, loaded.workspace?.timezone, obligation, options.programId, loaded)) issues.push("Finish the model-required actors, actual result, completion time, review and proof fields; a planned record or applicability decision is not test execution.");
  if (!date || options.asOf && date > options.asOf || options.notBefore && date < options.notBefore) issues.push("The actual completion date must cover the current implementation and cannot be in the future.");
  if (!completionCoversRequiredPeriod(record, options.window?.requiredCoverage || options.requiredCoverage, date, options.asOf)) issues.push("This result must prove the complete required period after that period ends; a point-in-time or partial result is insufficient.");
  if (options.window && !completionFallsInWindow(record, options.window, loaded.workspace?.timezone || "UTC", loaded.model)) issues.push("This result falls outside the adopted occurrence's allowed completion dates.");
  const memberIds = options.memberIds || [];
  const missingMemberIds = memberIds.filter((id) => !completionMatchesMember(record, activity.aggregate?.completionMemberField, id, loaded.model, byId, obligation, options.programId));
  if (missingMemberIds.length) issues.push("This result does not cover every requested population member.");
  return { complete: !issues.length, date, issues, missingMemberIds };
}

function normalizedEventWindow(configuredWindow) {
  return configuredWindow && !Array.isArray(configuredWindow) && typeof configuredWindow === "object"
    ? configuredWindow
    : {};
}

// Completion identity is distinct from a successful result: a failed execution
// belongs in the occurrence, but another activity or Obligation does not.
export function completionMatchesObligation(record, obligation, model) {
  const activity = obligationActivity(model, obligation);
  if (!completionTypeMatches(record, activity.completionResourceTypes)) return false;
  if (record.obligationId && record.obligationId !== obligation.id) return false;
  const spec = modelSupports(model, "operating-preparation")
    && model?.operatingPreparation?.completionRecords?.[record.type];
  if (spec && activity.completionProfile && record.profileId !== activity.completionProfile) return false;
  if (spec?.externalOperationProof && record.artifactSubtype !== activity.activityType) return false;
  return true;
}

function completionTypeMatches(record, expectedTypes = []) {
  return Boolean(record && (expectedTypes.length === 0 || expectedTypes.includes(record.type)));
}

function executionDate(record, model, timezone = "UTC") {
  const field = model?.operatingPreparation?.completionRecords?.[record.type]?.executionDateField;
  if (!field) return completionDate(record, timezone);
  const value = record[field];
  return isRfc3339Timestamp(value) ? currentCalendarDate(timezone, new Date(value)) : parseCalendarDate(value) ? value : null;
}

export function completionDate(record, timezone = "UTC") {
  if (record.type === "evidence" && record.operatingResult && isRfc3339Timestamp(record.businessEventAt)) return currentCalendarDate(timezone, new Date(record.businessEventAt));
  const coverageDate = coverageEnd(record.coverage);
  if (parseCalendarDate(coverageDate)) return coverageDate;
  for (const field of COMPLETION_TIMESTAMP_FIELDS) {
    if (isRfc3339Timestamp(record[field])) return currentCalendarDate(timezone, new Date(record[field]));
  }
  for (const field of COMPLETION_DATE_FIELDS) {
    if (parseCalendarDate(record[field])) return record[field];
  }
  return null;
}

function occurrenceStatus(window, asOf, complete) {
  if (complete) return "complete";
  if (window.overdueOn <= asOf) return "overdue";
  if (window.dueWindowStart <= asOf) return "due";
  return "upcoming";
}

function calendarContinuityNotice(occurrence) {
  return occurrence?.status === "reconciled"
    ? "This recorded cycle retains its original rule, window and recorded population. Later content and scope changes keep their separate readiness and change-driven work."
    : "This existing cycle keeps its original rule and deadline. Current readiness and any material scope changes still need their own assessment and proof.";
}

function sameCalendarClock(left, right, timezone) {
  const clock = (rule) => {
    const recurrence = { ...rule.recurrence, anchorMode: rule.recurrence?.anchorMode ?? "fixed" };
    if (recurrence.anchorMode === "activation") delete recurrence.anchorDate;
    // Omitted fixed mode and a zero start offset are defined calendar defaults.
    const window = rule.window ? { ...rule.window, startsAfter: rule.window.startsAfter ?? 0 } : null;
    return { recurrence, window, timezone: rule.timezone || timezone };
  };
  return isDeepStrictEqual(clock(left), clock(right));
}

function calendarContinuityRules(obligation, rule, byId, timezone) {
  const rules = [], seen = new Set();
  for (let current = rule; current?.type === "obligation-rule" && current.obligationId === obligation.id && !seen.has(current.id);) {
    rules.push(current); seen.add(current.id);
    if (!["keep-open-window", "correct-open-window"].includes(current.cutoverDecision)) break;
    const prior = byId.get(current.supersedesId);
    if (prior?.type !== "obligation-rule" || !sameCalendarClock(current, prior, timezone)) break;
    current = prior;
  }
  return rules;
}

// A later readiness dependency does not restart an already operating business
// calendar. Recover its actual initial context, never a raw date or Git time.
export function historicalScheduleOrigin(obligation, rule, byId, model, timezone, asOf) {
  const loaded = governedLookupWorkspace(byId);
  if (rule.recurrence?.mode !== "calendar" || !loaded?.root || !modelSupports(model, "operating-preparation")) return null;
  return calculationMemo(loaded.resources, "obligation-calendar-origin", [obligation, rule, model, timezone, asOf, loaded.historicalCommit || null], () => {
    const context = reviewHistoryContext(loaded.root, loaded), index = context.index;
    if (!index?.available) return null;
    const rules = calendarContinuityRules(obligation, rule, byId, timezone);
    const ids = new Set(rules.map(({ id }) => id)), base = rules.at(-1);
    const fromSnapshot = (snapshot, historicalRule) => {
      const historicalObligation = snapshot?.resources.find(({ id }) => id === obligation.id);
      if (!historicalObligation || historicalObligation.activityType !== obligation.activityType
        || !historicalRule || !ids.has(historicalRule.id) || !sameCalendarClock(base, historicalRule, timezone)) return null;
      const historicalById = registerGovernedLookup(new Map(snapshot.resources.map((record) => [record.id, record])), snapshot);
      const result = obligationScheduleRecurrence(historicalObligation, historicalRule, historicalById, model, timezone, new Set(), asOf, { historicalOrigin: false });
      if (!result.activationDate || result.activationDate > asOf) return null;
      return { ...result, sourceCommit: snapshot.historicalCommit };
    };
    const commits = loaded.historicalCommit ? index.commits.filter((commit) => isDataHistoryAncestor(loaded, commit, loaded.historicalCommit)) : index.commits;
    const positions = new Map(commits.map((commit, position) => [commit, position]));
    const recorded = [...byId.values()].filter((record) => record.type === "obligation-occurrence"
      && record.obligationId === obligation.id && ids.has(record.ruleId))
      .map((record) => ({ record, first: index.historiesById.get(record.id)?.at(-1) }))
      .filter(({ first }) => first && positions.has(first.commit) && first.commit !== loaded.historicalCommit)
      .sort((left, right) => positions.get(left.first.commit) - positions.get(right.first.commit)
        || String(left.record.coverage?.startsOn).localeCompare(String(right.record.coverage?.startsOn))
        || left.record.id.localeCompare(right.record.id));
    let recordedOrigin = null;
    for (const { record } of recorded) {
      const basis = historicalOccurrenceScheduleBasis({ root: loaded.root, resources: loaded.resources, model }, record);
      if (basis && (!recordedOrigin || basis.activationDate < recordedOrigin.activationDate)) recordedOrigin = basis;
    }
    // Unrecorded overdue work has an origin too. Only a committed operating
    // rule and its actual then-applicable governed content can establish it.
    const firstActive = [...(index.historiesById.get(base.id) || [])].reverse().find(({ commit }) => {
      const prior = index.recordsByCommit.get(commit)?.get(base.id)?.record;
      return prior?.status === "active" && sameCalendarClock(base, prior, timezone);
    });
    if (!firstActive) return recordedOrigin;
    const start = commits.indexOf(firstActive.commit);
    if (start < 0) return recordedOrigin;
    for (const commit of commits.slice(start)) {
      const snapshot = reviewHistoricalWorkspace(context, commit);
      const historicalRule = snapshot?.resources.find(({ id }) => id === base.id);
      if (historicalRule?.status !== "active") continue;
      const result = fromSnapshot(snapshot, historicalRule);
      if (!result) continue;
      const historicalObligation = snapshot.resources.find(({ id }) => id === obligation.id);
      const historicalById = registerGovernedLookup(new Map(snapshot.resources.map((record) => [record.id, record])), snapshot);
      const controls = (historicalObligation.controlIds || []).map((id) => historicalById.get(id));
      if (controls.some((control) => control?.type !== "control" || control.status !== "implemented" || !parseCalendarDate(control.effectiveOn))) continue;
      const operatingOn = [result.activationDate, ...controls.map(({ effectiveOn }) => effectiveOn)].sort().at(-1);
      if (operatingOn > asOf) continue;
      if (obligationProgramStatus(historicalObligation, historicalById, operatingOn, model,
        timestampFromLocalDateTime(`${operatingOn}T23:59:59`, timezone)) === "accepted") {
        // A later frozen cutover window remains valid history, but cannot
        // erase an earlier independently proved, still-unfinished cycle.
        if (recordedOrigin && recordedOrigin.activationDate <= operatingOn) return recordedOrigin;
        return {
          ...result, activationDate: operatingOn,
          recurrence: historicalRule.recurrence?.anchorMode === "activation" ? { ...result.recurrence, anchorDate: operatingOn } : result.recurrence
        };
      }
    }
    return recordedOrigin;
  });
}

// Current readiness gates and an existing calendar's origin are separate.
export function obligationScheduleRecurrence(obligation, rule, byId, model, timezone = "UTC", seen = new Set(), asOf = currentCalendarDate(timezone), options = {}) {
  if (rule && seen.has(rule.id)) return { recurrence: null, activationDate: null };
  if (rule) seen.add(rule.id);
  // A reviewed snapshot correction changes the population criterion, while
  // keeping the original recurrence anchor and initial activation boundary.
  if (rule?.cutoverDecision === "correct-open-window" && rule.supersedesId) {
    const prior = byId.get(rule.supersedesId);
    if (prior?.type === "obligation-rule" && prior.obligationId === obligation.id) {
      return obligationScheduleRecurrence(obligation, prior, byId, model, timezone, seen, asOf, options);
    }
  }
  const schedule = rule || obligation;
  const configuredAnchor = schedule.recurrence?.anchorDate || schedule.startsOn;
  const activationDate = !modelSupports(model, "operating-preparation")
    ? obligationActivationDate(obligation, byId, rule || model, timezone, asOf)
    : [obligationActivationDate(obligation, byId, rule || model, timezone, asOf),
      obligationActivationDate(obligation, byId, model, timezone, asOf, { rule })].filter(Boolean).sort().at(-1);
  const result = {
    activationDate,
    recurrence: {
      ...(rule ? obligationRuleRecurrence(rule, timezone) : schedule.recurrence || {}),
      anchorDate: schedule.recurrence?.anchorMode === "activation" && activationDate
        ? activationDate
        : rule
          ? configuredAnchor || activationDate
          : configuredAnchor && activationDate
            ? [configuredAnchor, activationDate].sort().at(-1)
            : configuredAnchor || activationDate
    }
  };
  const ruleStart = rule?.effectiveAt && currentCalendarDate(rule.timezone || timezone, new Date(rule.effectiveAt));
  const continuing = rule && calendarContinuityRules(obligation, rule, byId, timezone).length > 1;
  if (options.historicalOrigin !== false && rule && (continuing || activationDate > ruleStart)) {
    const origin = historicalScheduleOrigin(obligation, rule, byId, model, timezone, asOf);
    if (origin) return { ...origin, continuityPreserved: origin.activationDate !== activationDate || !isDeepStrictEqual(origin.recurrence, result.recurrence) };
  }
  return result;
}

export function obligationActivationDate(obligation, byId, ruleOrModel, timezone = "UTC", asOf = currentCalendarDate(timezone), options = {}) {
  if (ruleOrModel?.type === "obligation-rule") {
    return ruleOrModel.effectiveAt
      ? currentCalendarDate(ruleOrModel.timezone || timezone, new Date(ruleOrModel.effectiveAt))
      : null;
  }
  const model = ruleOrModel;
  const ruleStart = options.rule?.effectiveAt
    ? currentCalendarDate(options.rule.timezone || timezone, new Date(options.rule.effectiveAt)) : null;
  const operatingOrigin = (record) => {
    if (!options.rule || !modelSupports(model, "operating-preparation")) return null;
    const currentStart = [record.effectiveOn, record.activatedOn].filter(Boolean).sort().at(-1);
    // When the explicit rule began after current content, an older content
    // origin cannot change max(rule start, content start). Keep this common
    // path free of historical workspace materialization.
    if (ruleStart && currentStart && ruleStart >= currentStart) return null;
    return governedContentOperatingOrigin(record, byId, asOf, model, {
      scopeKey: options.rule.id,
      dependencyIds: obligation.policyIds || [],
      appliesOn: record.type === "policy" ? null : (on) => obligationGovernedContent(obligation, byId, model, on)
        .some((candidate) => candidate.id === record.id)
    });
  };
  const policyDates = (obligation.policyIds || [])
    .map((id) => byId.get(id))
    .map((record) => modelSupports(model, "operating-preparation")
      ? governedContentBaseline(record, byId, asOf, model) || record : record)
    .filter((policy) => policy?.type === "policy")
    .map((policy) => operatingOrigin(policy) || policy.effectiveOn)
    .filter(Boolean);
  const governedContentDates = obligationGovernedContent(obligation, byId, model, asOf)
    .flatMap((record) => {
      const origin = operatingOrigin(record);
      return origin ? [origin] : modelSupports(model, "operating-preparation") ? [record.effectiveOn, record.activatedOn] : [record.effectiveOn];
    })
    .filter(Boolean);
  return [...policyDates, ...governedContentDates].sort().at(-1) || null;
}

function relativeTiming(window, asOf) {
  return {
    daysUntilStart: window.dueWindowStart > asOf ? calendarDayDifference(asOf, window.dueWindowStart) : 0,
    daysUntilOverdue: window.overdueOn && window.overdueOn > asOf ? calendarDayDifference(asOf, window.overdueOn) : 0,
    daysOverdue: window.overdueOn && window.overdueOn <= asOf ? calendarDayDifference(window.overdueOn, asOf) : 0
  };
}

function relativeTimestampTiming(window, now) {
  const result = {};
  if (window.dueWindowStartAt) {
    const startDifference = new Date(window.dueWindowStartAt) - new Date(now);
    result.hoursUntilStart = startDifference > 0 ? Math.ceil(startDifference / 3_600_000) : 0;
  }
  if (window.overdueAt) {
    const difference = new Date(window.overdueAt) - new Date(now);
    Object.assign(result, {
    hoursUntilOverdue: difference > 0 ? Math.ceil(difference / 3_600_000) : 0,
    hoursOverdue: difference <= 0 ? Math.floor(Math.abs(difference) / 3_600_000) : 0
    });
  }
  return result;
}

function comparePlannedItems(a, b, timezone, dateDeadlines) {
  const rank = { overdue: 0, blocked: 1, due: 2, upcoming: 3, proposed: 4, complete: 5 };
  const deadline = (item) => {
    if (item.dueWindowEndAt) return Date.parse(item.dueWindowEndAt);
    if (!item.dueWindowEnd) return Number.MAX_SAFE_INTEGER;
    if (!dateDeadlines.has(item.dueWindowEnd)) {
      dateDeadlines.set(item.dueWindowEnd, Date.parse(timestampFromLocalDateTime(`${item.dueWindowEnd}T23:59:59`, timezone)));
    }
    return dateDeadlines.get(item.dueWindowEnd);
  };
  const finished = (item) => item.status === "complete" ? 1 : 0;
  return finished(a) - finished(b)
    || deadline(a) - deadline(b)
    || (rank[a.status] - rank[b.status])
    || a.title.localeCompare(b.title);
}

function eventActionDescription(obligation, eventType, model) {
  const policy = obligation.policyIds?.length ? ` Policy sources: ${obligation.policyIds.join(", ")}.` : "";
  const scope = obligation.scopeResourceIds?.length ? ` Review scoped resources: ${obligation.scopeResourceIds.join(", ")}.` : "";
  const expected = obligationActivity(model, obligation).completionResourceTypes;
  const completion = expected.length
    ? ` Link completion records of type ${expected.join(", ")} and any evidence before marking this done.`
    : " Link the completion record and evidence before marking this done.";
  return `Triggered by ${eventType}.${policy}${scope}${completion}`;
}

function obligationActivity(model, obligation) {
  const activityType = typeof obligation === "string" ? obligation : obligation?.activityType;
  const activity = model.obligationActivities?.[activityType];
  if (!activity) throw new Error(`Unknown obligation activity type "${activityType ?? ""}".`);
  if (activityType !== "custom") return { ...activity, activityType };
  return {
    ...activity,
    activityType: obligation.activityType,
    ...(obligation?.customActivity || {}),
    completionType: obligation?.customActivity?.completionResourceTypes?.[0] || activity.completionType
  };
}

export { obligationRule } from "./obligation-rule.js";

function currentOccurrence(records, occurrenceKey, obligationId, ruleId, window) {
  return records.find((record) => (
    record.type === "obligation-occurrence"
    && record.occurrenceKey === occurrenceKey
    && record.obligationId === obligationId
    && record.ruleId === ruleId
    && record.coverage?.kind === "range"
    && record.coverage.startsOn === window.dueWindowStart
    && record.coverage.endsOn === window.dueWindowEnd
    && record.status !== "superseded"
  )) || null;
}

export function membershipIsFinal(selector, window, asOf, occurrence = null) {
  return populationIsFinal(selector, window, asOf, occurrence);
}

function obligationBelongsToProgram(obligation, program, byId, model) {
  return recordBelongsToProgram(obligation, program, byId, model);
}

function workItemBelongsToProgram(item, program, byId, model) {
  return recordBelongsToProgram(byId.get(item.sourceResourceId), program, byId, model);
}

function requireDate(value, label) {
  if (!parseCalendarDate(value)) throw new Error(`A valid ${label} is required.`);
  return value;
}

function requireTimestamp(value, label) {
  if (!isRfc3339Timestamp(value)) {
    throw new Error(`A valid RFC 3339 ${label} is required.`);
  }
  return value;
}

function addHours(value, hours) {
  const date = new Date(new Date(value).getTime() + hours * 3_600_000);
  if (Number.isNaN(date.valueOf())) throw new Error("Event deadline timestamps must fall within the supported calendar range.");
  const result = date.toISOString();
  if (!isRfc3339Timestamp(result)) throw new Error("Event deadline timestamps must fall within the supported calendar range.");
  return result;
}

function timestampCalendarDate(value, timezone) {
  if (!value) return null;
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: timezone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit"
  }).formatToParts(new Date(value));
  const fields = Object.fromEntries(parts.map((part) => [part.type, part.value]));
  return `${fields.year}-${fields.month}-${fields.day}`;
}

function humanize(value) {
  return String(value).replace(/[-_]+/g, " ").replace(/\b\w/g, (letter) => letter.toUpperCase());
}
