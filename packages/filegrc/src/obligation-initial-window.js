import { readFileSync } from "node:fs";
import { join } from "node:path";
import { markdownEntries } from "./resource-markdown.js";
import { isDeepStrictEqual } from "node:util";
import { calculationMemo, withAssessmentCache } from "./calculation-cache.js";
import { reviewHistoryContext, reviewHistoricalWorkspace } from "./historical-workspace.js";
import { isDataHistoryAncestor, getFileAtRevision } from "./git.js";
import { registerGovernedLookup } from "./governed-content-baseline.js";
import { periodImpactReviewersAuthorized } from "./period-impact.js";
import { workflowSourceRuntimeAdopted } from "./workflow-source-runtime.js";
import { currentCalendarDate, isRfc3339Timestamp } from "./time.js";
import { addCalendarDays, calendarOccurrence, calendarOccurrenceIndex, parseCalendarDate, validCalendarRecurrence } from "./recurrence.js";
import { historicalScheduleOrigin, calendarWindow, completionDate } from "./obligations.js";

export const INITIAL_WINDOW_CUTOVER = "replace-initial-window";
export const INITIAL_WINDOW_MINIMUM_VERSION = "0.23.0";

function criterion(record) {
  const result = structuredClone(record);
  for (const key of ["id", "title", "status", "approvedByIds", "approvedOn", "effectiveAt", "timezone", "supersedesId", "cutoverDecision", "retiredOn", "rationale", "tags"]) delete result[key];
  if (result.recurrence) { delete result.recurrence.anchorDate; delete result.recurrence.anchorMode; }
  result.completionCoverage ||= "point-in-time";
  result.window = result.window ? { ...result.window, startsAfter: result.window.startsAfter ?? 0 } : null;
  return result;
}
function duty(record) {
  const result = structuredClone(record);
  for (const key of ["activeRuleId", "ruleIds", "completionResourceIds", "periodImpactReview"]) delete result[key];
  return result;
}
function dutyMarkdown(loaded, record) {
  return markdownEntries(loaded.model, record).map(({ name, path }) => {
    if (loaded.historicalCommit) return [name, loaded.historicalFiles?.get(`data/${path}`) ?? getFileAtRevision(loaded.root, loaded.historicalCommit, `data/${path}`) ?? ""];
    try { return [name, readFileSync(join(loaded.root, "data", path), "utf8")]; }
    catch (error) { if (error.code !== "ENOENT") throw error; return [name, ""]; }
  });
}
function activationContext(loaded, rule) {
  const context = reviewHistoryContext(loaded.root, loaded), history = context.index;
  for (const { commit } of [...(history?.historiesById.get(rule.id) || [])].reverse()) {
    if (loaded.historicalCommit && !isDataHistoryAncestor(loaded, commit, loaded.historicalCommit)) continue;
    const version = history.recordsByCommit.get(commit)?.get(rule.id)?.record;
    if (version?.status === "active" && version.cutoverDecision === INITIAL_WINDOW_CUTOVER) return reviewHistoricalWorkspace(context, commit);
  }
  return loaded;
}

// The owner changes a future deadline, not the historical activation date.
// Freeze eligibility at the first committed activation, before any work exists.
export function initialWindowReplacement(loaded, rule, { candidate = false, checkAuthority = true } = {}) {
  if (rule?.cutoverDecision !== INITIAL_WINDOW_CUTOVER) return null;
  return withAssessmentCache(() => calculationMemo(loaded.resources, "initial-window-replacement", [rule, loaded.model, loaded.historicalCommit || null, candidate, checkAuthority], () => {
    const source = candidate ? loaded : activationContext(loaded, rule);
    const selected = source?.resources?.find(({ id }) => id === rule.id);
    const current = !candidate && source !== loaded ? selected : rule;
    const issues = [], fail = message => issues.push(message);
    if (!source?.resources || !current) return { issues: ["The committed activation context is unavailable; retain history and review the source before correction."] };
    if (!candidate && source !== loaded) {
      const approved = value => Object.fromEntries(Object.entries(value || {}).filter(([key]) => !["status", "retiredOn", "statusTransition", "periodImpactReview"].includes(key)));
      if (!isDeepStrictEqual(approved(rule), approved(selected))) fail("The authorized replacement changed after activation. Preserve its approved facts and use a new reviewed successor.");
    }
    if (!source.model.resources["obligation-rule"]?.fields.cutoverDecision?.values?.includes(INITIAL_WINDOW_CUTOVER)) fail("Initial-window replacement requires the optional model v13 workflow.");
    if (!workflowSourceRuntimeAdopted(source, source.historicalCommit || null, INITIAL_WINDOW_MINIMUM_VERSION)) fail("Adopt FileGRC 0.23.0 or newer in the manifest and lockfile, and upgrade every reader before replacing an initial window.");
    const byId = registerGovernedLookup(new Map(source.resources.map(record => [record.id, record])), source);
    const obligation = byId.get(current.obligationId), timezone = current.timezone || source.workspace?.timezone || "UTC";
    if (obligation?.type !== "obligation" || !isRfc3339Timestamp(current.effectiveAt) || !parseCalendarDate(current.approvedOn)) {
      fail("An initial-window replacement needs the existing Obligation and actual approval/effective dates.");
      return { issues };
    }
    const on = currentCalendarDate(timezone, new Date(current.effectiveAt));
    if (current.approvedOn > currentCalendarDate(timezone)) fail("Use the actual approval date, never a future approval.");
    if (on < current.approvedOn) fail("The replacement cannot take effect before its actual approval.");
    if (checkAuthority && !periodImpactReviewersAuthorized(source, obligation, { reviewedByIds: current.approvedByIds || [], reviewedOn: current.approvedOn })) fail("An active Obligation owner or scoped Policy Owner must authorize the initial-window replacement.");
    if (!current.rationale?.trim()) fail("Record why the initial deadline and calendar alignment need correction.");
    if (current.recurrence?.mode !== "calendar" || (current.recurrence.anchorMode || "fixed") !== "fixed" || !validCalendarRecurrence(current.recurrence)) fail("The replacement needs a supported fixed future calendar anchor.");
    const anchor = current.recurrence?.anchorDate;
    if (!parseCalendarDate(anchor) || anchor <= on) fail("The first regular calendar anchor must be after the actual cutover date.");
    const chain = [], seen = new Set([current.id]);
    for (let prior = byId.get(current.supersedesId); prior; prior = byId.get(prior.supersedesId)) {
      if (seen.has(prior.id)) { fail("The predecessor chain must not contain a cycle."); break; }
      seen.add(prior.id); chain.push(prior);
      if (prior.type !== "obligation-rule" || prior.obligationId !== obligation.id) { fail("Every predecessor must govern this same Obligation."); break; }
      if (!["active", "retired"].includes(prior.status) || !parseCalendarDate(prior.approvedOn) || !isRfc3339Timestamp(prior.effectiveAt)) fail("Every predecessor needs its retained management authorization and effective date.");
      if (!isDeepStrictEqual(criterion(current), criterion(prior)) || (prior.timezone || timezone) !== timezone) fail("Keep the same cadence, scope, source IDs, preparation purpose and point-review proof; use normal prospective review for material duty changes.");
      if (prior.completionCoverage === "whole-period") fail("An initial-window replacement cannot shorten or remove a whole-period duty.");
      if (!prior.supersedesId) break;
      if (!["keep-open-window", "correct-open-window"].includes(prior.cutoverDecision)) { fail("The predecessor chain must explicitly retain its initial work; an earlier replacement or rebase needs separate review."); break; }
    }
    if (!chain.length) fail("Select the existing initial schedule through a dated successor.");
    const original = chain.at(-1);
    if (original?.supersedesId && !byId.has(original.supersedesId)) fail("The complete predecessor chain must be retained.");
    if (issues.length || !original) return { issues };
    const schedule = historicalScheduleOrigin(obligation, original, byId, source.model, timezone, on);
    if (!schedule) { fail("Committed history must prove the initial operating calendar before correction."); return { issues }; }
    const index = Math.max(0, calendarOccurrenceIndex(schedule.recurrence, schedule.activationDate));
    const initial = calendarWindow(schedule.recurrence, original.window, index);
    if (!initial || !schedule.activationDate) { fail("Committed source history must prove the original operating calendar."); return { issues }; }
    initial.dueWindowStart = [initial.dueWindowStart, schedule.activationDate].sort().at(-1);
    if (initial.dueWindowStart > on || initial.dueWindowEnd < on) fail("Only the still-open initial window can be replaced; retain future or overdue work through its normal workflow.");
    const end = addCalendarDays(anchor, -1);
    if (end < initial.dueWindowStart || end > initial.dueWindowEnd) fail("The bridge must retain its proven start and cannot postpone the original deadline.");
    if (current.window && current.window.precision !== "date") fail("Use a date-precision calendar window for the initial replacement.");
    const regular = calendarWindow(current.recurrence, current.window, 0), following = calendarWindow(current.recurrence, current.window, 1);
    if (!regular || !following || regular.dueWindowStart !== anchor || regular.dueWindowEnd >= following.dueWindowStart) fail("Regular windows must start at the fixed anchor and must not overlap.");
    if (current.window) {
      const step = current.recurrence.interval * (current.recurrence.unit === "year" ? 12 : 1);
      const gcd = (a, b) => b ? gcd(b, a % b) : a;
      const phases = ["month", "year"].includes(current.recurrence.unit) && Number.isSafeInteger(step) ? 4800 / gcd(step, 4800) : 1;
      for (let phase = 0; phase < phases; phase++) {
        const allowed = calendarWindow(current.recurrence, current.window, phase), next = calendarWindow(current.recurrence, current.window, phase + 1);
        if (!allowed || !next) break;
        if (allowed.dueWindowEnd >= next.dueWindowStart) { fail("Regular windows must not overlap in any reachable calendar cycle."); break; }
      }
    }
    const firstCommit = schedule.sourceCommit;
    if (firstCommit) {
      const originalContext = reviewHistoricalWorkspace(reviewHistoryContext(source.root, source), firstCommit);
      const historic = originalContext?.resources.find(({ id }) => id === obligation.id);
      if (!historic || !isDeepStrictEqual(duty(historic), duty(obligation))
        || !isDeepStrictEqual(dutyMarkdown(originalContext, historic), dutyMarkdown(source, obligation))) fail("The initial duty's scope or custom requirements changed; assess that change separately.");
    }
    const affectedIds = new Set(chain.map(({ id }) => id));
    if (source !== loaded && loaded.resources.some(record => record.type === "obligation-occurrence" && record.obligationId === obligation.id && affectedIds.has(record.ruleId))) fail("Work was recorded under a predecessor after authorization; preserve it instead of replacing the initial window.");
    if (source.resources.some(record => record.type === "obligation-occurrence" && record.obligationId === obligation.id && affectedIds.has(record.ruleId))) fail("This route requires unmaterialized initial work. Preserve every saved occurrence through its existing correction workflow.");
    if ((obligation.completionResourceIds || []).length || source.resources.some(record => record.obligationId === obligation.id && record.type !== "obligation-rule" && record.type !== "obligation-occurrence" && completionDate(record, timezone))) fail("Recorded completion work cannot be erased or reassigned by an initial-window replacement.");
    return { issues, sourceRuleId: original.id, sourceCommit: firstCommit || null,
      originalWindow: initial, window: { dueWindowStart: initial.dueWindowStart, dueWindowEnd: end, overdueOn: anchor },
      regularWindow: regular, followingWindow: following, predecessorRuleIds: [...affectedIds] };
  }));
}

export function initialWindowRule(loaded, selected) {
  const byId = new Map(loaded.resources.map(record => [record.id, record])), seen = new Set();
  for (let rule = selected; rule && !seen.has(rule.id); rule = byId.get(rule.supersedesId)) {
    seen.add(rule.id);
    if (rule.cutoverDecision === INITIAL_WINDOW_CUTOVER) return rule;
    if (!["keep-open-window", "correct-open-window"].includes(rule.cutoverDecision)) break;
  }
  return null;
}
