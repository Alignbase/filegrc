import { rm } from "node:fs/promises";
import { makeRetentionApplicationWorkspace } from "./retention-applications.js";
import { loadWorkspace } from "../../src/workspace.js";
import { applyCollectionReview, scaffoldCollectionReview } from "../../src/collection-review.js";
import { completeObligationOccurrence } from "../../src/obligations.js";
import { currentCalendarDate } from "../../src/time.js";
import { addCalendarDays } from "../../src/recurrence.js";
import { contentRevision } from "../../src/files.js";
import { readFile } from "node:fs/promises";
import { writeJson, commitWorkspaceFiles } from "../helpers.js";

// A genuinely committed initial partial calendar cycle, followed by a complete
// next retention proposal. Reapproval must preserve the old operating work.
export async function makeRetentionHistoricalWindowWorkspace(root) {
  let today, obligationEntry, obligation, rule;
  await makeRetentionApplicationWorkspace(root, { programWide: true, prepareBeforeCommit: async () => {
    const loaded = await loadWorkspace(root);
    today = currentCalendarDate(loaded.workspace.timezone);
    const schedule = loaded.entries.find(({ record }) => record.type === "document" && record.documentKind === "schedule");
    await writeJson(schedule.path, { ...schedule.record, programRole: "required" });
    obligationEntry = loaded.entries.find(({ record }) => record.type === "obligation");
    const ruleEntry = loaded.entries.find(({ record }) => record.type === "obligation-rule");
    obligation = { ...obligationEntry.record, activityType: "endpoint-verification" };
    rule = { ...ruleEntry.record, recurrence: { mode: "calendar", unit: "month", interval: 1, anchorDate: addCalendarDays(today, -10) },
      window: { precision: "date", startsAfter: 0, dueAfter: 40 }, effectiveAt: `${addCalendarDays(today, -20)}T12:00:00Z` };
    delete rule.selector;
    await writeJson(obligationEntry.path, obligation);
    await writeJson(ruleEntry.path, rule);
    for (const entry of loaded.entries.filter(({ record }) => record.type === "obligation-occurrence")) await rm(entry.path);
  } });
  let loaded = await loadWorkspace(root);
  const schedules = await scaffoldCollectionReview(root, { resourceType: "obligation" });
  await applyCollectionReview(root, { ...schedules, reviewedByIds: ["person-independent-approver-example"], reviewedOn: today,
    rationale: "Reviewed the current periodic endpoint duty.", confirmed: true,
    scheduleDecisions: schedules.scheduleDecisions.map((decision) => ({ ...decision, disposition: "adopted", rationale: "Required periodic verification." })) });
  await commitWorkspaceFiles(root, "Independently approve operating schedules");
  loaded = await loadWorkspace(root);
  const schedule = loaded.entries.find(({ record }) => record.type === "document" && record.documentKind === "schedule");
  await writeJson(schedule.path, { ...schedule.record, status: "active", activationBasis: "recorded", activatedOn: today,
    effectiveOn: today, activatedByIds: ["person-example"], activatedContentRevisions: schedule.record.approvedContentRevisions });
  await commitWorkspaceFiles(root, "Activate the approved retention schedule");
  const completion = { ...loaded.resources.find(({ type }) => type === "control-activity"), id: "control-activity-initial-endpoint-cycle", status: "complete",
    obligationId: obligation.id, scopeResourceIds: ["system-example"], performerIds: ["person-example"], reviewerIds: ["person-example"],
    completedAt: new Date(Date.now() - 60_000).toISOString(), reviewedOn: today,
    method: "Inspect retained endpoint settings against the fixed service scope.", result: "passed" };
  const revision = contentRevision(await readFile(obligationEntry.path, "utf8"));
  const result = await completeObligationOccurrence(root, { obligationId: obligation.id, expectedRevision: revision, record: completion });
  await commitWorkspaceFiles(root, "Retain completed initial partial cycle");
  loaded = await loadWorkspace(root);
  const row = loaded.entries.find(({ record }) => record.type === "retention-schedule-item");
  await writeJson(row.path, { ...row.record, retentionPeriod: { basis: "fixed", amount: 4, unit: "year" } });
  await commitWorkspaceFiles(root, "Prepare the next retention decision for independent review");
  return { root, today, occurrence: result.linked, obligation, rule, scheduleId: schedule.record.id };
}
