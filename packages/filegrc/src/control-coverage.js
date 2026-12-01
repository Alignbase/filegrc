import { initialWindowReplacement, INITIAL_WINDOW_CUTOVER } from "./obligation-initial-window.js";
import { readFileSync, lstatSync } from "node:fs";
import { createHash } from "node:crypto";
import { join } from "node:path";
import { loadWorkspace } from "./workspace.js";
import { resolveProgram, recordBelongsToProgram } from "./program.js";
import { coverageBounds } from "./coverage.js";
import { markdownEntries, resourceDataPath } from "./resource-markdown.js";
import { resolveDataPath } from "./paths.js";
import { reviewHistoryContext, reviewHistoricalWorkspace } from "./historical-workspace.js";
import { getGitSummary, isDataHistoryAncestor, getFileObjectIdAtRevision, getWorkingFileObjectId } from "./git.js";
import { personWasActiveOn } from "./soc2.js";
import { periodImpactReviewersAuthorized, periodImpactReviewCurrent } from "./period-impact.js";
import { preparationEvidenceIssues } from "./preparation-evidence.js";
import { currentCalendarDate, isRfc3339Timestamp } from "./time.js";
import { parseCalendarDate } from "./recurrence.js";
import { workflowSourceRuntimeAdopted } from "./workflow-source-runtime.js";
import { createResource } from "./files.js";
import { createResourceId } from "./id.js";
import { calculationMemo, withAssessmentCache } from "./calculation-cache.js";
import { reviewedMarkdownDecisionSection } from "./retention.js";
import { governedContentBaseline, registerGovernedLookup, governedApprovalContentMatches } from "./governed-content-baseline.js";

export const CONTROL_COVERAGE_MINIMUM_VERSION = "0.22.1";
const sourceTypes = new Set(["control", "requirement", "commitment", "policy", "document", "system", "component", "information-type", "vendor", "obligation", "obligation-rule", "person", "service-account", "access-grant", "data-request", "incident", "obligation-event", "appointment"]);
const lifecycleFields = new Set(["status", "statusTransition", "retiredOn", "endsOn", "endDate", "validThrough"]);
const unique = (ids) => [...new Set(ids || [])].sort();
const same = (a, b) => JSON.stringify(canonical(a)) === JSON.stringify(canonical(b));
function canonical(value) {
  if (Array.isArray(value)) return value.map(canonical);
  return value && typeof value === "object" ? Object.fromEntries(Object.keys(value).sort().map((key) => [key, canonical(value[key])])) : value;
}
function digest(value) { return createHash("sha256").update(JSON.stringify(canonical(value))).digest("hex"); }
function date(value) { try { parseCalendarDate(value); return Boolean(value); } catch { return false; } }
function previousDay(value) { return new Date(Date.parse(`${value}T00:00:00Z`) - 86400000).toISOString().slice(0, 10); }
function nextDay(value) { return new Date(Date.parse(`${value}T00:00:00Z`) + 86400000).toISOString().slice(0, 10); }
function facts(record) {
  const value = { ...record }; delete value.tags; delete value.periodImpactReview;
  if (value.applicabilityReview) value.applicabilityReview = { decision: value.applicabilityReview.decision };
  return value;
}
function body(loaded, record) {
  return markdownEntries(loaded.model, record).map(({ path }) => ({ path,
    source: loaded.historicalFiles instanceof Map ? loaded.historicalFiles.get(`data/${path}`) ?? null
      : (() => { try { return readFileSync(resolveDataPath(loaded.root, path), "utf8"); } catch (error) { if (error.code === "ENOENT") return null; throw error; } })() }));
}
function revision(loaded, record, review = null) {
  const scope = record.type === "program" && review ? { id: record.id, type: record.type,
    timezone: loaded.workspace.timezone || "UTC",
    controlIds: unique((record.controlIds || []).filter((id) => [review.controlId, ...(review.predecessorControlIds || [])].includes(id))),
    systemIds: unique((record.systemIds || []).filter((id) => review.systemIds?.includes(id))),
    requirementApplicability: (record.requirementApplicability || []).filter(({ requirementId }) => review.requirementIds?.includes(requirementId))
      .map(({ requirementId, decision }) => ({ requirementId, decision })).sort((a, b) => a.requirementId.localeCompare(b.requirementId)) } : null;
  return calculationMemo(loaded, "control-coverage-source", [record, scope && JSON.stringify(scope)], () => digest({ record: scope || facts(record), content: body(loaded, record) }));
}
function proofRevision(loaded, evidence) {
  return calculationMemo(loaded, "control-coverage-fixed-proof", [evidence], () => digest({ record: evidence, files: (evidence.filePaths || []).map((path) => [path,
    loaded.historicalCommit ? getFileObjectIdAtRevision(loaded.root, loaded.historicalCommit, `data/${path}`)
      : getWorkingFileObjectId(loaded.root, `data/${path}`)]) }));
}
function snapshot(loaded, commit) {
  if (!/^[a-f0-9]{40}$/.test(commit || "") || !isDataHistoryAncestor(loaded, commit, loaded.historicalCommit || getGitSummary(loaded.root).commit)) return null;
  return reviewHistoricalWorkspace(reviewHistoryContext(loaded.root, loaded), commit);
}
function driverRecords(loaded, record) {
  const byId = new Map(loaded.resources.map((item) => [item.id, item]));
  const program = byId.get(record.programId), control = byId.get(record.controlId);
  const ids = new Set([record.programId, record.controlId, ...(control?.ownerIds || []), ...(record.requirementIds || []), ...(record.systemIds || []), ...(record.scopeResourceIds || []),
    ...(record.sourceResourceIds || []), ...(record.predecessorControlIds || []), ...(record.reviewedByIds || []), ...Object.keys(record.sourceRevisions || {}),
    ...unique([...(record.assertionEvidenceIds || []), ...(record.corroboratingEvidenceIds || []), ...(record.replacementEvidenceIds || [])])
      .flatMap((id) => byId.get(id)?.sourceResourceIds || [])]);
  for (const item of loaded.resources) {
    const authorityAppointment = item.type === "appointment" && (ids.has(item.id) || item.appointmentKind === "policy-owner"
      && record.reviewedByIds?.includes(item.holderId) && item.scopeResourceIds?.some((id) => [record.programId, record.controlId, loaded.workspace.id].includes(id)));
    if (!sourceTypes.has(item.type) || !authorityAppointment && !recordBelongsToProgram(item, program, byId, loaded.model)) continue;
    if (["person", "service-account", "access-grant"].includes(item.type) && record.conclusion !== "no-trigger" && !ids.has(item.id)) continue;
    if (item.type === "appointment" && !authorityAppointment) continue;
    if (item.type === "control" && item.id !== control?.id && !ids.has(item.id)) continue;
    if (item.type === "requirement" && !record.requirementIds?.includes(item.id)) continue;
    if (item.type === "document" && item.workflowScope === "engagement") continue;
    ids.add(item.id);
  }
  return [...ids].sort().map((id) => byId.get(id)).filter(Boolean);
}
function bindings(loaded, record) {
  const source = new Map(driverRecords(loaded, record).map((item) => [item.id, revision(loaded, item, record)]));
  const proofs = unique([...(record.assertionEvidenceIds || []), ...(record.corroboratingEvidenceIds || []), ...(record.replacementEvidenceIds || [])]);
  const byId = new Map(loaded.resources.map((item) => [item.id, item]));
  return { sourceRevisions: Object.fromEntries(source), proofRevisions: Object.fromEntries(proofs.map((id) => [id,
    byId.get(id)?.type === "evidence" ? proofRevision(loaded, byId.get(id)) : null])) };
}
function requireRuntime(loaded) {
  if (!workflowSourceRuntimeAdopted(loaded, loaded.historicalCommit || null, CONTROL_COVERAGE_MINIMUM_VERSION)) {
    throw new Error(`Adopt FileGRC ${CONTROL_COVERAGE_MINIMUM_VERSION} or newer in package.json and package-lock.json, and upgrade all hosted readers before recording temporal Control coverage. Existing dates, approvals and periods do not need migration.`);
  }
}
function timestampDate(value, timezone) {
  return isRfc3339Timestamp(value) ? currentCalendarDate(timezone || "UTC", new Date(value)) : null;
}
function beginsOn(record, timezone) {
  if (record.type === "access-grant") return record.provisionedOn || record.approvedOn || null;
  if (record.type === "person") return record.startDate || null;
  if (record.type === "incident") return timestampDate(record.occurredAt, timezone);
  return record.effectiveOn || record.startsOn || record.validFrom || record.receivedOn || record.occurredOn
    || timestampDate(record.effectiveAt, timezone) || timestampDate(record.occurredAt, timezone);
}
async function laterChange(loaded, original, current, end, asOf) {
  if (!current) return false;
  if (original && revision(loaded, current, original.review) === revision(original.workspace, original.record, original.review)) return true;
  if (current.type === "program" && original && loaded.workspace.timezone !== original.workspace.workspace.timezone) return false;
  const timezone = loaded.workspace.timezone || "UTC";
  const sourceStart = (context, record) => {
    if (record.cutoverDecision === INITIAL_WINDOW_CUTOVER) {
      const replacement = initialWindowReplacement(context, record);
      return !replacement.issues.length ? replacement.window?.dueWindowStart : null;
    }
    return beginsOn(record, context.workspace.timezone);
  };
  const currentStart = sourceStart(loaded, current), originalStart = original && sourceStart(original.workspace, original.record);
  if (current.type !== "control" && date(currentStart) && currentStart > end && original && (date(originalStart) && originalStart > end
    || ["planned", "proposed", "draft", "requested", "evaluating"].includes(original.record.status))) return true;
  // Exact owner impact decisions date the complete current state/history. A raw
  // timestamp on a modified source cannot make an in-window correction disappear.
  if (current.periodImpactReview?.effectiveOn > end && await periodImpactReviewCurrent(loaded, current, asOf)) return true;
  if (!original) {
    if (["planned", "proposed", "draft", "evaluating"].includes(current.status)) return true;
    const start = currentStart;
    return Boolean(start && start > end);
  }
  const before = facts(original.record), after = facts(current);
  const changed = unique([...Object.keys(before), ...Object.keys(after)]).filter((key) => !same(before[key], after[key]));
  const byId = new Map(loaded.resources.map((item) => [item.id, item]));
  const appended = (key) => (before[key] || []).every((id) => after[key]?.includes(id))
    && (after[key] || []).filter((id) => !before[key]?.includes(id));
  if (current.type === "obligation" && changed.length && changed.every((key) => key === "completionResourceIds")) {
    const added = appended("completionResourceIds");
    if (added && added.every((id) => {
      const work = byId.get(id), period = coverageBounds(work?.coverage);
      const on = period.start || work?.completedOn || timestampDate(work?.completedAt, timezone);
      return date(on) && on > end;
    })) return true;
  }
  if (current.type === "obligation" && changed.length && changed.every((key) => ["ruleIds", "activeRuleId"].includes(key))) {
    const added = appended("ruleIds");
    const active = byId.get(current.activeRuleId);
    const laterRule = (rule) => rule?.type === "obligation-rule" && rule.obligationId === current.id
      && (["proposed", "approved"].includes(rule.status) && !rule.effectiveAt
        || ["proposed", "approved", "active", "retired"].includes(rule.status) && sourceStart(loaded, rule) > end);
    if (added && added.every(id => laterRule(byId.get(id)))
      && (current.activeRuleId === original.record.activeRuleId || laterRule(active))) return true;
  }
  if (current.type === "access-grant" && ["revoked", "expired"].includes(current.status) && date(current.deprovisionedOn) && current.deprovisionedOn > end
    && changed.every((key) => ["status", "deprovisionedOn", "deprovisionedByIds", "deprovisionReason", "evidenceIds"].includes(key))
    && appended("evidenceIds") && current.deprovisionReason?.trim()
    && current.deprovisionedByIds?.length && current.deprovisionedByIds.every((id) => personWasActiveOn(byId.get(id), current.deprovisionedOn))
    && same(body(loaded, current), body(original.workspace, original.record))) return true;
  const ended = [current.retiredOn, current.endsOn, current.endDate, current.validThrough, current.statusTransition?.changedOn].filter(date).sort()[0];
  return changed.length > 0 && changed.every((key) => lifecycleFields.has(key)) && date(ended) && ended > end
    && same(body(loaded, current).map(({ source }) => source), body(original.workspace, original.record).map(({ source }) => source));
}
function activeRecord(loaded, record, asOf = null) {
  const byId = new Map(loaded.resources.map((item) => [item.id, item]));
  const superseded = new Set();
  for (const item of loaded.resources.filter((item) => item.type === "control-coverage-review" && item.status !== "planned" && (!asOf || item.reviewedOn <= asOf))) {
    const seen = new Set();
    for (let id = item.supersedesId; id && !seen.has(id); id = byId.get(id)?.supersedesId) { seen.add(id); superseded.add(id); }
  }
  return (record.status === "active" || record.status === "retired" && asOf && record.statusTransition?.changedOn > asOf) && !superseded.has(record.id);
}

function malformedCoverageFields(record) {
  const arrays = ["requirementIds", "systemIds", "scopeResourceIds", "sourceResourceIds", "predecessorControlIds", "assertionEvidenceIds", "corroboratingEvidenceIds", "replacementEvidenceIds", "reviewedByIds"];
  const maps = ["sourceSectionHeadings", "predecessorRevisions", "sourceRevisions", "proofRevisions"];
  return [...arrays.filter((key) => record[key] != null && (!Array.isArray(record[key]) || record[key].some((value) => typeof value !== "string"))),
    ...maps.filter((key) => record[key] != null && (typeof record[key] !== "object" || Array.isArray(record[key]) || Object.values(record[key]).some((value) => typeof value !== "string"))),
    ...["rationale", "evidenceLimitations"].filter((key) => record[key] != null && typeof record[key] !== "string")];
}

export async function controlCoverageReviewIssues(loaded, record, { includeStale = true, allowUncommitted = false } = {}) {
  const issues = [], fail = (message) => issues.push({ severity: "error", code: "invalid-control-coverage-review", resourceId: record.id, message });
  try { requireRuntime(loaded); } catch (error) { fail(error.message); return issues; }
  const history = reviewHistoryContext(loaded.root, loaded).index;
  const first = [...(history?.historiesById.get(record.id) || [])].reverse().find(({ commit }) => {
    const prior = reviewHistoricalWorkspace(reviewHistoryContext(loaded.root, loaded), commit)?.resources.find(({ id }) => id === record.id);
    return prior && prior.status !== "planned";
  });
  if (record.status === "planned") {
    if (first) fail("A recorded coverage decision cannot return to planned status. Preserve its historical conclusion and record a dated successor correction.");
    return issues;
  }
  const malformed = malformedCoverageFields(record);
  if (malformed.length) { fail(`Invalid coverage field shapes: ${malformed.join(", ")}. Use the model's string arrays, named string mappings and text fields.`); return issues; }
  const asOf = currentCalendarDate(loaded.workspace.timezone || "UTC");
  const { start, end } = coverageBounds(record.coverage);
  if (!record.rationale?.trim() || !record.evidenceLimitations?.trim()) fail("Record the actual applicability/continuity rationale and the proof method, boundaries and limitations.");
  const byId = new Map(loaded.resources.map((item) => [item.id, item]));
  const control = byId.get(record.controlId), program = byId.get(record.programId);
  if (record.coverage?.kind !== "range" || !date(start) || !date(end) || start > end || end >= record.reviewedOn
    || !date(record.reviewedOn) || record.reviewedOn > asOf || !date(record.discoveredOn) || record.discoveredOn > record.reviewedOn) fail("Use a closed actual coverage interval, discovery date and owner review date no later than today. A decision never waives future operation.");
  const frozen = snapshot(loaded, record.sourceCommit);
  if (!frozen) { fail("Choose an exact committed ancestor source snapshot. Commit actual source facts and fixed proof before reviewing them."); return issues; }
  if (!workflowSourceRuntimeAdopted(frozen, record.sourceCommit, CONTROL_COVERAGE_MINIMUM_VERSION)) fail("The reviewed source snapshot predates adoption of the optional temporal-coverage reader. Commit the supported dependency/lockfile first; preserve business dates and prior approvals.");
  const fById = new Map(frozen.resources.map((item) => [item.id, item]));
  const reviewedControl = fById.get(record.controlId), reviewedProgram = fById.get(record.programId);
  if (program?.type !== "program" || control?.type !== "control" || reviewedControl?.type !== "control" || reviewedProgram?.type !== "program") {
    fail("The current and committed source snapshot must contain this Program and Control. Preserve historical source records and choose their actual reviewed snapshot.");
    return issues;
  }
  if (program?.type !== "program" || control?.type !== "control" || !reviewedProgram?.controlIds?.includes(reviewedControl?.id)
    || !same(unique(record.systemIds), unique(reviewedControl?.systemIds)) || !same(unique(record.requirementIds), unique(reviewedControl?.requirementIds))
    || !record.scopeResourceIds?.length || !record.sourceResourceIds?.length) fail("Bind the exact historically selected Control, its Program, Systems and requirements, plus explicit actual duty population and sources.");
  if (!record.reviewedByIds?.length || record.reviewedByIds.some((id) => !personWasActiveOn(fById.get(id), record.reviewedOn))
    || !periodImpactReviewersAuthorized(frozen, reviewedControl, record)) fail("The actual active reviewers must include the Control owner or scoped Policy Owner on the review date.");
  const expected = bindings(frozen, record);
  if (!same(expected.sourceRevisions, record.sourceRevisions) || !same(expected.proofRevisions, record.proofRevisions)) fail("Source or proof bindings do not match the exact committed review snapshot. Preview the selected sources and retain its exact record.");
  if (first) {
    const original = reviewHistoricalWorkspace(reviewHistoryContext(loaded.root, loaded), first.commit)?.resources.find(({ id }) => id === record.id);
    const immutable = (value) => Object.fromEntries(Object.entries(value || {}).filter(([key]) => !["status", "statusTransition"].includes(key)));
    if (!same(immutable(original), immutable(record))) fail("Preserve a committed coverage decision. Record a dated successor for corrections or contradictory facts.");
  } else if (!allowUncommitted && !loaded.entries.some(({ record: item }) => item.id === record.id)) {
    // Native preview includes a candidate that has not been written yet.
  }
  if (record.supersedesId) {
    const prior = byId.get(record.supersedesId);
    const priorPeriod = coverageBounds(prior?.coverage);
    if (record.supersedesId === record.id || prior?.type !== "control-coverage-review" || prior.programId !== record.programId || prior.controlId !== record.controlId
      || record.discoveredOn < prior.reviewedOn || record.reviewedOn < prior.reviewedOn) fail("A correction must identify the prior decision for this same Program/Control and retain actual later discovery and review dates.");
    if (!priorPeriod.start || start > priorPeriod.start || end < priorPeriod.end) fail("A successor correction must cover the entire superseded interval. A later or narrower review cannot erase an earlier deficiency or uncovered interval.");
  }
  const supersededIds = new Set();
  for (let id = record.supersedesId; id && !supersededIds.has(id); id = byId.get(id)?.supersedesId) supersededIds.add(id);
  if (supersededIds.has(record.id)) fail("Coverage decision corrections cannot form a cycle.");
  for (const other of activeRecord(loaded, record) ? loaded.resources.filter((item) => item.type === "control-coverage-review" && item.id !== record.id
    && item.programId === record.programId && item.controlId === record.controlId && activeRecord(loaded, item)) : []) {
    const period = coverageBounds(other.coverage);
    if (!supersededIds.has(other.id) && period.start <= end && period.end >= start) fail("Overlapping operating decisions need an explicit successor/correction relationship. Preserve the earlier decision and actual discovery dates.");
  }
  if (record.status === "retired") {
    if (record.conclusion === "deficiency" || [...supersededIds].some((id) => byId.get(id)?.conclusion === "deficiency")) fail("Preserve the historical deficiency and its bound correction with a source- and proof-bound successor covering the entire interval. Retirement or later remediation cannot erase a past gap.");
    const transition = record.statusTransition;
    if (!date(transition?.changedOn) || transition.changedOn < record.reviewedOn || transition.changedOn > asOf
      || !transition.reason?.trim() || !periodImpactReviewersAuthorized(loaded, control, { reviewedByIds: transition.changedByIds, reviewedOn: transition.changedOn })) fail("Retirement requires the actual authorized owner, date and reason after the coverage review.");
  } else if ((history?.historiesById.get(record.id) || []).some(({ commit }) => reviewHistoricalWorkspace(reviewHistoryContext(loaded.root, loaded), commit)?.resources.find(({ id }) => id === record.id)?.status === "retired")) fail("A retired coverage decision cannot be reactivated; record a new dated review.");
  const assertion = unique(record.assertionEvidenceIds), corroboration = unique(record.corroboratingEvidenceIds);
  if (!corroboration.length) fail("Retain fixed corroborating source evidence. An explicit management statement and the actual records inspected may share one fixed reviewed artifact, but absence of records or an agreement alone is not population proof.");
  for (const id of corroboration) {
    const sourceIds = fById.get(id)?.sourceResourceIds || [];
    if (!sourceIds.some((sourceId) => record.sourceResourceIds?.includes(sourceId))
      || !sourceIds.some((sourceId) => record.scopeResourceIds?.includes(sourceId))) fail(`Corroborating artifact ${id} must identify the actual duty and scoped source records inspected. Retain its method and limitations; a management assertion alone is not corroboration.`);
  }
  for (const id of unique([...assertion, ...corroboration, ...(record.replacementEvidenceIds || [])])) {
    const proof = fById.get(id), current = byId.get(id), period = coverageBounds(proof?.coverage);
    const replacementOnly = record.replacementEvidenceIds?.includes(id) && !assertion.includes(id) && !corroboration.includes(id);
    const segmentedPredecessor = record.conclusion === "predecessor-covered" && corroboration.includes(id) && !assertion.includes(id);
    const fixedFiles = proof?.filePaths?.length > 0 && proof.filePaths.every((path) => {
      try {
        const file = lstatSync(resolveDataPath(loaded.root, path));
        const historicalObject = getFileObjectIdAtRevision(loaded.root, record.sourceCommit, `data/${path}`);
        const currentObject = loaded.historicalCommit
          ? getFileObjectIdAtRevision(loaded.root, loaded.historicalCommit, `data/${path}`)
          : getWorkingFileObjectId(loaded.root, `data/${path}`);
        return file.isFile() && file.size > 0 && Boolean(historicalObject) && historicalObject === currentObject;
      } catch { return false; }
    });
    if (proof?.type !== "evidence" || proof.status !== "verified" || !current || !fixedFiles || proof.readinessTest === true || preparationEvidenceIssues(proof, fById, record.reviewedOn).length
      || !proof.filePaths?.length || (segmentedPredecessor ? proof.collectedOn < period.end : proof.collectedOn <= end) || proof.collectedOn > record.reviewedOn || proof.verifiedOn > record.reviewedOn
      || !period.start || !replacementOnly && !segmentedPredecessor && (period.start > start || period.end < end) || (!first || includeStale && activeRecord(loaded, record)) && proofRevision(loaded, current) !== record.proofRevisions?.[id]
      || !proof.controlIds?.some((id) => [record.controlId, ...(record.predecessorControlIds || [])].includes(id))) fail(`Fixed verified proof ${id} must cover this exact past interval, name its Controls, and retain unchanged files and review facts. A rehearsal or current-only capture does not prove history.`);
  }
  if (record.conclusion === "new-scope") {
    if (!assertion.length || !date(record.requiredFrom) || record.requiredFrom <= end) fail("A new-scope conclusion requires a fixed explicit management assertion and a source-backed actual duty start after the closed interval.");
    const dated = [];
    const ancestors = new Set();
    for (let cursor = record.sourceCommit; cursor && !ancestors.has(cursor); cursor = history?.parentsByCommit.get(cursor)?.[0]) ancestors.add(cursor);
    const commitmentStates = new Map();
    for (const commit of ancestors) for (const [id, entry] of history?.recordsByCommit.get(commit) || []) {
      if (entry.record?.type !== "commitment") continue;
      if (!commitmentStates.has(id)) commitmentStates.set(id, []);
      commitmentStates.get(id).push(entry.record);
    }
    const earlierCommitment = [...commitmentStates].find(([id, states]) => {
      const current = fById.get(id);
      const ended = ["retired", "superseded"].includes(current?.status) && current.statusTransition?.changedOn;
      if (date(ended) && ended <= start) return false;
      return states.some((item) => item.status === "active" && date(item.effectiveOn) && item.effectiveOn < record.requiredFrom
        && (item.controlIds?.length ? item.controlIds.includes(record.controlId)
          : item.requirementIds?.some((id) => record.requirementIds.includes(id)) && item.systemIds?.some((id) => record.systemIds.includes(id))));
    });
    if (earlierCommitment) fail(`Existing active commitment ${earlierCommitment[0]} required this duty in the claimed earlier interval, even if it is now retired or superseded. A newly authored procedure or later remediation cannot waive that earlier requirement.`);
    for (const id of record.sourceResourceIds || []) {
      const source = fById.get(id);
      if (!source) continue;
      if (["policy", "document", "training"].includes(source.type)) {
        if (source.type !== "policy" && !["standard", "policy", "charter"].includes(source.documentKind)) continue;
        const baseline = governedContentBaseline(source, registerGovernedLookup(fById, frozen), record.reviewedOn, frozen.model);
        const actual = baseline || source;
        if (!["active", "approved"].includes(actual.status) || !governedApprovalContentMatches(frozen, actual)) continue;
        const heading = record.sourceSectionHeadings?.[id];
        // A later edition of an existing duty is remediation/replacement, not a
        // newly applicable duty. Select the actual new section or new scope fact.
        const prior = actual.supersedesId && fById.get(actual.supersedesId);
        if (prior && (!heading || body(frozen, prior).some(({ source }) => reviewedMarkdownDecisionSection(source || "", heading) !== null))) continue;
        if (heading && !body(frozen, actual).some(({ source }) => reviewedMarkdownDecisionSection(source || "", heading) !== null)) continue;
        if (date(actual.effectiveOn)) dated.push(actual.effectiveOn);
      } else if (source.type === "commitment" && source.status === "active" && date(source.effectiveOn)) dated.push(source.effectiveOn);
      else if (source.periodImpactReview?.effectiveOn && await periodImpactReviewCurrent(frozen, source, record.reviewedOn)) dated.push(source.periodImpactReview.effectiveOn);
    }
    if (!dated.length || dated.sort()[0] !== record.requiredFrom) fail("The selected actual duty/scope sources must establish the claimed required-from date. A new Control row, later approval of an existing duty, or later remediation is not new scope.");
  } else if (record.conclusion === "no-trigger") {
    if (!assertion.length) fail("No-trigger conclusions require an explicit fixed management assertion as well as corroborating source population proof; both roles may share one verified artifact.");
    if (reviewedControl?.operationPattern !== "event-driven" || reviewedControl.status !== "implemented"
      || !(reviewedControl.procedureEffectiveOn || reviewedControl.effectiveOn) || (reviewedControl.procedureEffectiveOn || reviewedControl.effectiveOn) > start) fail("No-trigger evidence does not excuse an unimplemented Control or continuous/pre-launch readiness. Keep the implemented event-driven Control in scope.");
    if (!corroboration.some((id) => { const proof = fById.get(id); return proof?.artifactKind === "population-export" && proof.populationCount === 0
      && proof.queryDescription?.trim() && proof.completenessValidation?.trim() && proof.accuracyValidation?.trim(); })) fail("A no-trigger conclusion requires a verified zero-result source population export, query, completeness and accuracy checks. Management assertion or missing Git rows alone is insufficient; the auditor corroborates separately.");
  } else if (record.conclusion === "predecessor-covered") {
    if (!record.predecessorControlIds?.length) fail("Identify actual predecessor Controls and retained proof for every claimed interval.");
    const intervals = [];
    for (const id of record.predecessorControlIds || []) {
      const priorWorkspace = snapshot(frozen, record.predecessorRevisions?.[id]);
      const prior = priorWorkspace?.resources.find((item) => item.id === id), from = prior?.procedureEffectiveOn || prior?.effectiveOn;
      const currentPrior = fById.get(id);
      const retirement = currentPrior?.retiredOn;
      const replacement = id === record.controlId ? reviewedControl.procedureEffectiveOn || reviewedControl.effectiveOn : null;
      const interval = { start: [start, from].filter(Boolean).sort().at(-1), end: [end, retirement && previousDay(retirement), replacement && previousDay(replacement)].filter(Boolean).sort()[0] };
      if (prior?.type !== "control" || prior.status !== "implemented" || !date(from)
        || prior.effectiveOn !== currentPrior?.effectiveOn
        || id !== record.controlId && from !== (currentPrior?.procedureEffectiveOn || currentPrior?.effectiveOn)
        || !same(unique(prior.systemIds), unique(record.systemIds)) || !record.requirementIds.every((key) => prior.requirementIds?.includes(key))
        || !corroboration.some((proofId) => {
          const proof = fById.get(proofId);
          const proofPeriod = coverageBounds(proof?.coverage);
          const actualWork = (proof?.sourceResourceIds || []).some((resourceId) => {
            const work = fById.get(resourceId);
            return work && !["policy", "document", "training", "control", "evidence"].includes(work.type)
              && ["complete", "completed", "passed"].includes(work.status) && work.profileId !== "control-design-review"
              && (work.controlIds || []).includes(id);
          });
          return proof?.controlIds?.includes(id) && proof.sourceCommit === record.predecessorRevisions?.[id]
            && proofPeriod.start <= interval.start && proofPeriod.end >= interval.end
            && (proof.artifactKind === "population-export" && proof.populationCount > 0 && proof.queryDescription?.trim()
              && proof.completenessValidation?.trim() && proof.accuracyValidation?.trim() || actualWork);
        })) { fail(`Predecessor ${id} needs the same reviewed objectives/System scope, exact historical procedure commit, actual dates and retained operating proof. An old procedure or design review alone does not prove operation.`); continue; }
      intervals.push(interval);
    }
    if (!covers(intervals, start, end)) fail("Predecessor operation does not cover the complete claimed interval. Preserve gaps between retirement and replacement.");
    const replacementStart = reviewedControl?.procedureEffectiveOn || reviewedControl?.effectiveOn;
    if (!record.replacementEvidenceIds?.length) fail("Retain actual operation proof for the replacement procedure as well as each predecessor interval.");
    for (const id of record.replacementEvidenceIds || []) {
      const proof = fById.get(id), current = byId.get(id), period = coverageBounds(proof?.coverage);
      const captured = proof?.sourceCommit && snapshot(frozen, proof.sourceCommit);
      const capturedControl = captured?.resources.find((item) => item.id === record.controlId);
      const actualOperation = proof?.artifactKind === "population-export" && proof.populationCount > 0 && proof.queryDescription?.trim()
        && proof.completenessValidation?.trim() && proof.accuracyValidation?.trim();
      const closedThrough = previousDay(record.reviewedOn);
      const afterCoverage = replacementStart === record.reviewedOn
        ? proof?.coverage?.kind === "as-of" && period.start === replacementStart
        : proof?.coverage?.kind === "range" && period.start <= replacementStart && period.end >= closedThrough && period.end < record.reviewedOn;
      if (!proof || proof.status !== "verified" || proof.readinessTest === true || preparationEvidenceIssues(proof, fById, record.reviewedOn).length
        || !proof.controlIds?.includes(record.controlId) || !proof.filePaths?.length || !actualOperation
        || !afterCoverage || period.end > record.reviewedOn || proof.collectedOn < period.end
        || !capturedControl || revision(captured, capturedControl) !== revision(frozen, reviewedControl)
        || (!first || includeStale && activeRecord(loaded, record)) && (!current || proofRevision(loaded, current) !== record.proofRevisions?.[id])) fail(`Replacement proof ${id} must demonstrate actual operation of the exact new procedure, with its own bounded date and retained source capture. An old procedure or configuration-only sample does not test the replacement.`);
    }
  } else if (record.conclusion !== "deficiency") fail("Choose an explicit supported coverage conclusion.");
  if (includeStale && activeRecord(loaded, record)) {
    const currentDrivers = driverRecords(loaded, record), originalIds = new Set(Object.keys(record.sourceRevisions || {}));
    for (const source of currentDrivers) {
      const old = fById.get(source.id);
      if (old && originalIds.has(source.id) && revision(loaded, source, record) === record.sourceRevisions[source.id]) continue;
      const authoritySource = record.reviewedByIds?.includes(source.id) || source.type === "appointment";
      const authorityChanged = source.id === record.controlId && old && !same(old.ownerIds, source.ownerIds);
      const limit = authoritySource || authorityChanged ? record.reviewedOn : end;
      if (!await laterChange(loaded, old && originalIds.has(source.id) ? { workspace: frozen, record: old, review: record } : null, source, limit, asOf)) fail(`Source ${source.id} changed or was added without proof that its actual effect starts after the reviewed ${authoritySource || authorityChanged ? "authority date" : "closed interval"}. Review in-window corrections with a dated successor decision.`);
    }
    for (const id of originalIds) if (!byId.has(id)) fail(`Reviewed source ${id} was removed. Preserve historical records and review the correction.`);
  }
  return issues;
}
function covers(intervals, start, end) {
  let cursor = start;
  for (const interval of intervals.sort((a, b) => a.start.localeCompare(b.start))) {
    if (interval.end < cursor) continue;
    if (interval.start > cursor) return false;
    cursor = nextDay(interval.end); if (cursor > end) return true;
  }
  return false;
}

export async function assessControlCoverage(loaded, control, { programId, start, end, asOf, auditId = null } = {}) {
  asOf ||= currentCalendarDate(loaded.workspace.timezone || "UTC");
  return calculationMemo(loaded, "temporal-control-coverage", [control, programId, start, end, asOf, auditId], async () => {
    const through = [end, asOf].filter(Boolean).sort()[0];
    const normalStart = control.procedureEffectiveOn || control.effectiveOn;
    const intervals = control.status === "implemented" && date(normalStart)
      ? [{ start: normalStart, end: control.retiredOn ? previousDay(control.retiredOn) : through, kind: "current-control", controlId: control.id }] : [];
    const decisions = [], issues = [];
    for (const record of loaded.resources.filter((record) => record.type === "control-coverage-review" && record.programId === programId
      && record.controlId === control.id && activeRecord(loaded, record, asOf))) {
      if (record.reviewedOn > asOf) continue;
      const bounds = coverageBounds(record.coverage);
      if (!bounds.start || bounds.start > through || bounds.end < start) continue;
      const invalid = await controlCoverageReviewIssues(loaded, record);
      if (invalid.length) { issues.push(...invalid); continue; }
      decisions.push({ resourceId: record.id, conclusion: record.conclusion, coverage: record.coverage,
        sourceCommit: record.sourceCommit, evidenceLimitations: record.evidenceLimitations,
        predecessorControlIds: record.predecessorControlIds || [], predecessorRevisions: record.predecessorRevisions || {}, assertionEvidenceIds: record.assertionEvidenceIds || [], corroboratingEvidenceIds: record.corroboratingEvidenceIds || [], replacementEvidenceIds: record.replacementEvidenceIds || [] });
      if (["new-scope", "predecessor-covered"].includes(record.conclusion)) intervals.push({ ...bounds, kind: record.conclusion, reviewId: record.id });
    }
    return { complete: issues.length === 0 && !decisions.some(({ conclusion }) => conclusion === "deficiency")
      && !(control.retiredOn && control.retiredOn < end) && covers(intervals, start, through), intervals, decisions, issues,
      auditorResponsibility: "Management coverage decisions do not establish auditor testing or sufficient appropriate evidence. Test relevant predecessor and replacement intervals and corroborate no-trigger assertions within the explicit engagement scope." };
  });
}

export async function scaffoldControlCoverageReview(input, { controlId, programId } = {}) {
  const loaded = await loadWorkspace(input); requireRuntime(loaded);
  const program = resolveProgram(loaded, programId), control = loaded.resources.find((item) => item.type === "control" && item.id === controlId);
  if (!control || !program.controlIds?.includes(control.id)) throw new Error("Choose a Control in the selected Program.");
  return { record: { id: createResourceId("control-coverage-review", `${control.title} coverage ${currentCalendarDate(loaded.workspace.timezone || "UTC")}`, loaded.resources.map(({ id }) => id)),
    type: "control-coverage-review", title: `${control.title} historical coverage review`, status: "active", programId: program.id, controlId,
    coverage: { kind: "range", startsOn: null, endsOn: null }, conclusion: null, requiredFrom: null,
    requirementIds: control.requirementIds || [], systemIds: control.systemIds || [], scopeResourceIds: [], sourceResourceIds: [], sourceSectionHeadings: {},
    predecessorControlIds: [], predecessorRevisions: {}, assertionEvidenceIds: [], corroboratingEvidenceIds: [], replacementEvidenceIds: [], reviewedByIds: [], reviewedOn: null, discoveredOn: null,
    rationale: null, evidenceLimitations: null, sourceCommit: null, sourceRevisions: {}, proofRevisions: {} },
    guidance: "Choose a closed historical interval and actual duty/population sources. Retain and commit fixed assertion/source-corroboration proof with its actual limits. Preview calculates exact source/proof bindings; inspect them and save that exact record. No future period, implementation date, independent approval or audit scope is changed." };
}
export async function saveControlCoverageReview(input, payload, { preview = false } = {}) {
  return withAssessmentCache(async () => {
    const loaded = await loadWorkspace(input); requireRuntime(loaded);
    if (payload?.record?.type !== "control-coverage-review") throw new Error("A Control coverage review mutation envelope is required.");
    const malformed = malformedCoverageFields(payload.record);
    if (malformed.length) throw Object.assign(new Error(`Invalid coverage field shapes: ${malformed.join(", ")}.`), { code: "FILEGRC_CONTROL_COVERAGE" });
    const record = structuredClone(payload.record), commit = getGitSummary(loaded.root).commit;
    if (record.conclusion !== "new-scope" && record.requiredFrom === null) delete record.requiredFrom;
    const frozen = snapshot(loaded, commit);
    if (!frozen) throw new Error("Commit actual source facts and fixed evidence before the coverage review.");
    const bound = bindings(loaded, record), committed = bindings(frozen, record);
    if (!same(bound, committed)) throw new Error("Selected source facts or fixed proof are not committed. Commit them and prepare a fresh review.");
    if (record.sourceCommit && record.sourceCommit !== commit) {
      const prior = snapshot(loaded, record.sourceCommit);
      if (!prior || !same(bindings(prior, record), bound)) throw new Error("Sources changed since the preview. Review a fresh exact snapshot.");
    }
    for (const key of ["sourceRevisions", "proofRevisions"]) {
      if (!preview && !same(record[key], bound[key]) || preview && Object.keys(record[key] || {}).length && !same(record[key], bound[key])) throw new Error("Preview and review the exact source/proof bindings before saving; stale bindings cannot be reused.");
      record[key] = bound[key];
    }
    record.sourceCommit ||= commit;
    const projected = { ...loaded, resources: [...loaded.resources, record] };
    const issues = await controlCoverageReviewIssues(projected, record, { allowUncommitted: true });
    if (issues.length) throw Object.assign(new Error(issues.map(({ message }) => message).join("\n")), { code: "FILEGRC_CONTROL_COVERAGE" });
    if (preview) return { operation: "review-control-coverage", record, issues, timezone: loaded.workspace.timezone || "UTC", preservesIndependentApprovals: true,
      sourceSelections: Object.keys(record.sourceRevisions).map((id) => ({ id, title: loaded.resources.find((item) => item.id === id)?.title })),
      proofSelections: unique([...(record.assertionEvidenceIds || []), ...(record.corroboratingEvidenceIds || []), ...(record.replacementEvidenceIds || [])]),
      guidance: "This is a bounded management assessment, not an auditor conclusion. Current readiness and all substantive source/approval checks remain required." };
    return createResource(input, record, { content: payload.content });
  });
}
