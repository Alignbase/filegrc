import { isDeepStrictEqual } from "node:util";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { calculationMemo, withAssessmentCache } from "./calculation-cache.js";
import { calculateRevision, revisionsMatch } from "./revisions.js";
import { resourceIndex } from "./resource-index.js";
import { reviewHistoryContext, reviewHistoricalWorkspace } from "./historical-workspace.js";
import { getGitSummary, isDataHistoryAncestor } from "./git.js";
import { contentRevision, createResource } from "./files.js";
import { markdownEntries } from "./resource-markdown.js";
import { collectionRevision, collectionRevisionMatches } from "./collection-revision.js";
import { scheduleSetInputs, scheduleSetWithoutExcludedWithdrawals } from "./schedule-set.js";
import { initialWindowReplacement } from "./obligation-initial-window.js";
import { periodImpactReviewersAuthorized } from "./period-impact.js";
import { parseCalendarDate } from "./recurrence.js";
import { currentCalendarDate, isRfc3339Timestamp } from "./time.js";
import { workflowSourceRuntimeAdopted } from "./workflow-source-runtime.js";
import { loadWorkspace } from "./workspace.js";
import { serializeWorkspaceMutation } from "./mutation.js";
import { createResourceId } from "./id.js";

export const APPROVAL_CHANGE_MINIMUM_VERSION = "0.24.0";
const canonical = value => Array.isArray(value) ? value.map(canonical) : value && typeof value === "object"
  ? Object.fromEntries(Object.keys(value).sort().map(key => [key, canonical(value[key])])) : value;
function content(loaded, record) {
  return markdownEntries(loaded.model, record).map(({ name, path }) => {
    if (loaded.historicalCommit) return [name, loaded.historicalFiles?.get(`data/${path}`) ?? ""];
    try { return [name, readFileSync(join(loaded.root, "data", path), "utf8")]; }
    catch (error) { if (error.code !== "ENOENT") throw error; return [name, ""]; }
  });
}
function date(value) { try { return Boolean(value && parseCalendarDate(value)); } catch { return false; } }
function lifecycle(record) { return Object.fromEntries(Object.entries(record || {}).filter(([key]) => !["status", "retiredOn", "statusTransition", "periodImpactReview"].includes(key))); }
function duty(record) { return Object.fromEntries(Object.entries(record || {}).filter(([key]) => !["ruleIds", "activeRuleId", "completionResourceIds", "periodImpactReview"].includes(key))); }
function approvalEntry(loaded, id) { return loaded.entries.find(entry => entry.record.id === id && entry.record.type === "collection-review"); }
export function approvalDecisionRevision(loaded, program, resourceId) {
  return calculateRevision("content", JSON.stringify(canonical(scheduleSetInputs(loaded, program, { obligationIds: [resourceId] })
    .map(({ record, value }) => ({ record: value, content: content(loaded, record) })).sort((a, b) => a.record.id.localeCompare(b.record.id)))));
}

// Adapters prove an operating choice remains inside a particular approved
// decision. Unsupported kinds never acquire authority through a generic label.
function scheduleTimingDecision(loaded, historical, review, obligationId) {
  const current = resourceIndex(loaded.resources).byId, before = resourceIndex(historical.resources).byId;
  const issues = [], fail = message => issues.push({ resourceId: obligationId, message });
  const original = before.get(obligationId), obligation = current.get(obligationId);
  const decision = review.scheduleDecisions?.find(item => item.obligationId === obligationId);
  const reviewedRule = before.get(decision?.ruleId), activeRule = current.get(obligation?.activeRuleId);
  if (decision?.disposition !== "adopted" || original?.type !== "obligation" || obligation?.type !== "obligation"
    || reviewedRule?.type !== "obligation-rule" || activeRule?.type !== "obligation-rule") return { issues: [{ resourceId: obligationId, message: "Select an adopted rule-based decision in the original independent schedule review." }] };
  if (!isDeepStrictEqual(duty(original), duty(obligation)) || !isDeepStrictEqual(content(historical, original), content(loaded, obligation))) fail("The approved duty, owner, scope, source obligations or companion requirements changed; independent review is required.");
  const chain = [], seen = new Set();
  for (let rule = activeRule; rule && !seen.has(rule.id); rule = current.get(rule.supersedesId)) {
    seen.add(rule.id); chain.push(rule);
    if (rule.id === reviewedRule.id) break;
    if (rule.obligationId !== obligationId || !["active", "retired"].includes(rule.status)) break;
  }
  if (chain.at(-1)?.id !== reviewedRule.id) fail("Retain the complete authorized successor chain back to the independently reviewed rule.");
  if (!isDeepStrictEqual(lifecycle(current.get(reviewedRule.id)), lifecycle(reviewedRule))) fail("The original reviewed rule facts changed. Preserve its exact independent approval basis.");
  const added = chain.filter(rule => rule.id !== reviewedRule.id);
  if (!added.length) fail("This decision has no supported owner timing successor to assess.");
  const allowedIds = new Set([...(original.ruleIds || []), ...added.map(rule => rule.id)]);
  if ((obligation.ruleIds || []).some(id => !allowedIds.has(id)) || (original.ruleIds || []).some(id => !obligation.ruleIds?.includes(id))) fail("Unassessed rule additions or removed historical rules require separate review.");
  // The native replacement proves preserved cadence, exact proof/source scope,
  // no saved or overdue initial work, a shortened deadline and no overlap.
  // Its entire retained chain is checked, including earlier owner alignments.
  if (activeRule.cutoverDecision !== "replace-initial-window") fail("This adapter currently supports only a native, unrecorded initial-window calendar correction.");
  else {
    const proof = initialWindowReplacement(loaded, activeRule);
    for (const message of proof?.issues || ["The initial-window proof is unavailable."]) fail(message);
    if (proof && !proof.predecessorRuleIds?.includes(reviewedRule.id)) fail("The native correction does not retain the independently reviewed duty.");
  }
  for (const rule of added) {
    if (!date(rule.approvedOn) || rule.approvedOn < review.reviewedOn
      || !periodImpactReviewersAuthorized(loaded, obligation, { reviewedByIds: rule.approvedByIds, reviewedOn: rule.approvedOn })) fail("Each changed rule needs actual post-review authorization by an existing duty owner or scoped Policy Owner.");
  }
  if (!issues.length) {
    const addedIds = new Set(added.map(rule => rule.id));
    const projected = { ...loaded, resources: loaded.resources.filter(record => !addedIds.has(record.id)).map(record => record.id === obligationId
      ? { ...record, ruleIds: original.ruleIds, activeRuleId: original.activeRuleId } : record.id === reviewedRule.id ? reviewedRule : record) };
    const normalized = scheduleSetWithoutExcludedWithdrawals(projected, historical, review);
    if (!revisionsMatch("collection", collectionRevision(normalized, "obligation", { program: historical.resources.find(record => record.id === review.scopeResourceIds[0]), obligationIds: [obligationId] }),
      collectionRevision(historical, "obligation", { programId: review.scopeResourceIds[0], obligationIds: [obligationId], historicalCommit: review.scopeRevision }))) fail("Other relevant governing content, source, authority or approved design facts changed. This timing assessment cannot approve them.");
  }
  return { issues, original, obligation, reviewedRule, activeRule, added, chain: chain.map(rule => rule.id), constraints: ["same-duty-and-content", "same-owner-and-scope", "same-frequency-and-proof", "authorized-successor-chain", "preserved-existing-work", "shortened-initial-deadline", "nonoverlapping-calendar"] };
}

export function approvalChangeAssessmentIssues(loaded, record, { includeStale = true } = {}) {
  if (!record || typeof record !== "object" || Array.isArray(record)) return [{ severity: "error", code: "invalid-approval-change-assessment", message: "Supply an approval change assessment record." }];
  return withAssessmentCache(() => calculationMemo(loaded.resources, "approval-change-assessment", [record, includeStale], () => {
    const issues = [], fail = (message, resourceId = record.id) => issues.push({ severity: "error", code: "invalid-approval-change-assessment", resourceId, message });
    const entry = approvalEntry(loaded, record.approvalId), review = entry?.record;
    if (record.assessmentKind !== "schedule-timing" || review?.resourceType !== "obligation" || !["active", "retired"].includes(review.status)
      || review.decision !== "complete" || review.scopeResourceIds?.length !== 1 || review.scopeResourceIds[0] !== record.programId) { fail("Select the unchanged active independent Program schedule approval."); return issues; }
    if (review.status === "active" && !revisionsMatch("content", record.approvalRevision, contentRevision(entry.source))) fail("The original independent approval changed; assess its exact current decision, never rewrite its scope revision.");
    if (!date(record.reviewedOn) || !date(record.effectiveOn) || record.effectiveOn > record.reviewedOn
      || record.reviewedOn > currentCalendarDate(loaded.workspace.timezone || "UTC") || record.reviewedOn < review.reviewedOn || typeof record.rationale !== "string" || !record.rationale.trim()) { fail("Supply actual review/effective dates after the independent decision and a substantive owner rationale."); return issues; }
    if (!Array.isArray(record.resourceIds) || !record.resourceIds.length || record.resourceIds.some(id => typeof id !== "string" || !id.trim()) || new Set(record.resourceIds).size !== record.resourceIds.length) { fail("Name each affected approved decision once."); return issues; }
    const byId = resourceIndex(loaded.resources).byId, ancestors = new Set();
    for (let previous = record.supersedesId; previous; previous = byId.get(previous)?.supersedesId) {
      if (ancestors.has(previous) || previous === record.id) { fail("Assessment successors must retain an acyclic history."); break; }
      ancestors.add(previous);
      const prior = byId.get(previous);
      if (prior?.type !== record.type || prior.approvalId !== record.approvalId || prior.assessmentKind !== record.assessmentKind
        || !["active", "retired"].includes(prior.status) || prior.reviewedOn > record.reviewedOn) { fail("A successor must identify an earlier retained assessment of this same independent approval."); break; }
    }
    if (includeStale && loaded.resources.some(other => other.type === record.type && other.id !== record.id && other.status === "active"
      && other.approvalId === record.approvalId && Array.isArray(other.resourceIds) && other.resourceIds.some(id => record.resourceIds.includes(id)) && !ancestors.has(other.id)
      && !assessmentDescendsFrom(loaded, other, record.id))) fail("Name the prior assessment as supersedesId when reassessing the same approved decision.");
    const context = reviewHistoryContext(loaded.root, loaded), historical = reviewHistoricalWorkspace(context, review.scopeRevision);
    const source = typeof record.sourceCommit === "string" && /^[a-f0-9]{40}$/.test(record.sourceCommit) && isDataHistoryAncestor(loaded, record.sourceCommit, loaded.historicalCommit || getGitSummary(loaded.root).commit) ? reviewHistoricalWorkspace(context, record.sourceCommit) : null;
    const program = historical?.resources.find(item => item.id === record.programId && item.type === "program");
    if (!historical || !source || !program || !collectionRevisionMatches(historical, "obligation", review.collectionRevision, { program, historicalCommit: review.scopeRevision })) { fail("Complete committed history must prove the exact independent approval and assessed source snapshot."); return issues; }
    const capturedApproval = approvalEntry(source, record.approvalId);
    if (!capturedApproval || !revisionsMatch("content", record.approvalRevision, contentRevision(capturedApproval.source))
      || !isDeepStrictEqual(lifecycle(review), lifecycle(capturedApproval.record))) fail("Preserve the exact original approval facts; only normal retirement may follow this assessment.");
    if (!workflowSourceRuntimeAdopted(source, record.sourceCommit, APPROVAL_CHANGE_MINIMUM_VERSION)) fail("Adopt and commit FileGRC 0.24.0 with its lockfile before recording decision-scoped assessments.");
    if (!isDeepStrictEqual(Object.keys(record.decisionRevisions || {}).sort(), [...record.resourceIds].sort())) fail("Bind exactly the affected decisions, with no missing or unrelated revision keys.");
    for (const id of record.resourceIds) {
      const captured = source.resources.find(item => item.id === id);
      if (!captured || !periodImpactReviewersAuthorized(source, captured, record)) fail("An existing duty owner or scoped Policy Owner must assess each decision on the actual review date.", id);
      const revision = approvalDecisionRevision(source, program, id);
      if (!revisionsMatch("content", record.decisionRevisions?.[id], revision)) fail("The frozen decision binding does not match its committed source snapshot.", id);
      const conformance = scheduleTimingDecision(source, historical, review, id);
      if (isRfc3339Timestamp(conformance.activeRule?.effectiveAt)) {
        const effective = currentCalendarDate(conformance.activeRule.timezone || source.workspace.timezone || "UTC", new Date(conformance.activeRule.effectiveAt));
        if (record.effectiveOn !== effective || record.reviewedOn < effective) fail("Use the actual assessed successor cutover date and a review on or after that change.", id);
      }
      for (const issue of conformance.issues) fail(issue.message, id);
      if (includeStale && (!loaded.resources.some(item => item.id === id && item.type === "obligation") || !periodImpactReviewersAuthorized(loaded, loaded.resources.find(item => item.id === id), record))) fail("Current dated authority facts no longer establish the assessor’s authority on the actual review date.", id);
      if (includeStale && !revisionsMatch("content", revision, approvalDecisionRevision(loaded, program, id))) fail("This decision's relevant source facts changed after the owner assessment. Reassess it or obtain the required independent review.", id);
    }
    return issues;
  }));
}

function assessmentDescendsFrom(loaded, record, id) {
  const byId = resourceIndex(loaded.resources).byId, seen = new Set();
  for (let prior = record.supersedesId; prior && !seen.has(prior); prior = byId.get(prior)?.supersedesId) {
    if (prior === id) return true;
    seen.add(prior);
  }
  return false;
}

export function assessedApprovalProjection(loaded, historical, review) {
  const program = historical.resources.find(item => item.id === review.scopeResourceIds?.[0]);
  if (!program) return { loaded, assessments: [] };
  const assessments = [], replacements = new Map(), removed = new Set();
  const candidates = loaded.resources.filter(record => record.type === "approval-change-assessment" && record.status === "active" && record.approvalId === review.id);
  for (const assessment of candidates) {
    if (approvalChangeAssessmentIssues(loaded, assessment, { includeStale: false }).length) continue;
    const decisions = [];
    for (const id of assessment.resourceIds) {
      if (candidates.some(next => next.id !== assessment.id && Array.isArray(next.resourceIds) && next.resourceIds.includes(id) && assessmentDescendsFrom(loaded, next, assessment.id))) continue;
      if (candidates.some(other => other.id !== assessment.id && Array.isArray(other.resourceIds) && other.resourceIds.includes(id) && !assessmentDescendsFrom(loaded, assessment, other.id) && !assessmentDescendsFrom(loaded, other, assessment.id))) continue;
      if (!loaded.resources.some(item => item.id === id && item.type === "obligation") || !periodImpactReviewersAuthorized(loaded, loaded.resources.find(item => item.id === id), assessment)) continue;
      if (!revisionsMatch("content", assessment.decisionRevisions[id], approvalDecisionRevision(loaded, program, id))) continue;
      const proof = scheduleTimingDecision(loaded, historical, review, id);
      if (proof.issues.length) continue;
      replacements.set(id, { ...proof.obligation, ruleIds: proof.original.ruleIds, activeRuleId: proof.original.activeRuleId });
      replacements.set(proof.reviewedRule.id, proof.reviewedRule);
      for (const rule of proof.added) removed.add(rule.id);
      decisions.push({ resourceId: id, independentlyReviewedRuleId: proof.reviewedRule.id, currentOwnerAuthorizedRuleId: proof.activeRule.id, chain: proof.chain, constraints: proof.constraints });
    }
    if (decisions.length) assessments.push({ assessment, originalApprovalId: review.id, originalReviewedOn: review.reviewedOn, decisions });
  }
  if (!replacements.size) return { loaded, assessments };
  return { loaded: { ...loaded, resources: loaded.resources.filter(record => !removed.has(record.id)).map(record => replacements.get(record.id) || record) }, assessments };
}

export async function scaffoldApprovalChangeAssessment(input, { approvalId, resourceIds = [] } = {}) {
  const loaded = await loadWorkspace(input), entry = approvalEntry(loaded, approvalId);
  if (!entry) throw new Error("Select the original independent Collection Review.");
  const review = entry.record, program = loaded.resources.find(item => item.id === review.scopeResourceIds?.[0]);
  const ids = resourceIds.length ? resourceIds : (review.scheduleDecisions || []).filter(item => item.disposition === "adopted"
    && loaded.resources.find(record => record.id === item.obligationId)?.activeRuleId !== item.ruleId).map(item => item.obligationId);
  return { record: { type: "approval-change-assessment", id: createResourceId("approval-change-assessment", "Schedule timing owner assessment", loaded.resources.map(record => record.id)), title: "Schedule timing owner assessment", status: "active", assessmentKind: "schedule-timing", approvalId, approvalRevision: contentRevision(entry.source), programId: program?.id, resourceIds: ids, decisionRevisions: Object.fromEntries(ids.map(id => [id, approvalDecisionRevision(loaded, program, id)])), sourceCommit: getGitSummary(loaded.root).commit, reviewedByIds: [], reviewedOn: null, effectiveOn: null, rationale: null }, expectedCollectionRevision: collectionRevision(loaded, "obligation", { program }), instructions: "Review the original independent decision and each changed rule chain. Fill actual owner/date/rationale facts, then preview automated constraints. Commit source changes and FileGRC 0.24.0 adoption first. This preserves only proven operating choices, never approves changed duties or rewrites the original approval." };
}
export async function previewApprovalChangeAssessment(input, payload) {
  const loaded = await loadWorkspace(input), record = structuredClone(payload?.record);
  if (!record || typeof record !== "object" || Array.isArray(record) || record.type !== "approval-change-assessment") throw new Error("Supply an approval change assessment record envelope.");
  if (!workflowSourceRuntimeAdopted(loaded, null, APPROVAL_CHANGE_MINIMUM_VERSION)) throw new Error("Adopt FileGRC 0.24.0 and upgrade every reader before saving an approval change assessment.");
  if (payload.expectedCollectionRevision && !revisionsMatch("collection", payload.expectedCollectionRevision, collectionRevision(loaded, "obligation", { programId: record.programId }))) throw new Error("The schedule changed. Reload the assessment scaffold and review the current decisions.");
  const issues = approvalChangeAssessmentIssues(loaded, record);
  const review = approvalEntry(loaded, record.approvalId)?.record;
  const historical = review?.scopeRevision && reviewHistoricalWorkspace(reviewHistoryContext(loaded.root, loaded), review.scopeRevision);
  const decisions = historical ? (Array.isArray(record.resourceIds) ? record.resourceIds : []).filter(id => typeof id === "string").map(id => {
    const proof = scheduleTimingDecision(loaded, historical, review, id);
    return { resourceId: id, originalIndependentDecision: review.scheduleDecisions?.find(item => item.obligationId === id),
      currentOwnerRuleId: proof.activeRule?.id, successorChain: proof.chain, constraints: proof.constraints, issues: proof.issues };
  }) : [];
  return { ...payload, record, issues, decisions, conforming: !issues.length, independentApprovalUnchanged: true,
    originalIndependentApproval: review ? { id: review.id, reviewedByIds: review.reviewedByIds, reviewedOn: review.reviewedOn, rationale: review.rationale, scopeRevision: review.scopeRevision } : null };
}
export async function recordApprovalChangeAssessment(input, payload) {
  return serializeWorkspaceMutation(input, async root => {
    const preview = await previewApprovalChangeAssessment(root, payload);
    if (preview.issues.length) throw new Error(preview.issues.map(issue => issue.message).join(" "));
    return createResource(root, preview.record, { content: payload.content });
  });
}
