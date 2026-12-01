import { mock } from "node:test";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { makeScheduleContinuityWorkspace } from "./schedule-continuity.js";
import { writeJson, commitWorkspaceFiles } from "../helpers.js";
import { loadWorkspace } from "../../src/workspace.js";
import { scaffoldCollectionReview, applyCollectionReview } from "../../src/collection-review.js";
import { scaffoldObligationRuleActivation, activateObligationRule } from "../../src/obligations.js";
import { scaffoldApprovalChangeAssessment } from "../../src/approval-change-assessment.js";

export async function makeApprovalChangeWorkspace(root, { second = false, customActivity = false } = {}) {
  const f = await makeScheduleContinuityWorkspace(root, { complete: false, activateAfterLegacy: true, ...(customActivity ? { activityType: "custom", obligationOverride: { customActivity: { title: "Quarterly operating reconciliation", completionResourceTypes: ["control-activity"] } } } : {}),
    ruleOverride: { recurrence: { mode: "calendar", unit: "month", interval: 3, anchorDate: "2026-07-01", anchorMode: "activation" }, window: undefined } });
  await writeJson(join(root, "package.json"), { private: true, dependencies: { filegrc: "^0.24.0" } });
  await writeJson(join(root, "package-lock.json"), { lockfileVersion: 3, packages: { "": { dependencies: { filegrc: "^0.24.0" } }, "node_modules/filegrc": { version: "0.24.0" } } });
  await commitWorkspaceFiles(root, "Adopt the decision assessment reader before preparing source");
  const targets = [{ obligation: f.obligation, rule: f.rule, suffix: "" }];
  if (second) {
    const obligation = { ...f.obligation, id: "obligation-another-quarterly-duty", title: "Another quarterly operating duty", activeRuleId: "obligation-rule-another-quarterly-duty", ruleIds: ["obligation-rule-another-quarterly-duty"] };
    const rule = { ...f.rule, id: obligation.activeRuleId, obligationId: obligation.id, title: "Another quarterly duty rule" };
    await writeJson(join(root, "data/obligations", `${obligation.id}.json`), obligation);
    await writeJson(join(root, "data/obligation-rules", `${rule.id}.json`), rule);
    await commitWorkspaceFiles(root, "Prepare a separate quarterly duty for the same independent review");
    targets.push({ obligation, rule, suffix: "-second" });
  }
  const scaffold = await scaffoldCollectionReview(root, { resourceType: "obligation", now: "2026-08-01T15:30:00Z" });
  mock.timers.enable({ apis: ["Date"], now: new Date("2026-08-01T15:30:00Z") });
  try {
    await applyCollectionReview(root, { ...scaffold, rationale: "Independently review the quarterly duty, ownership, scope and completion proof.", now: "2026-08-01T15:30:00Z", reviewedByIds: ["person-independent-approver-example"], reviewedOn: "2026-08-01", confirmed: true,
      scheduleDecisions: scaffold.scheduleDecisions.map(decision => ({ ...decision, disposition: "adopted", rationale: "Management operates this quarterly review with the retained scope, owner and proof." })) });
    await commitWorkspaceFiles(root, "Retain the independent schedule decision before later owner choices");
  } finally { mock.timers.reset(); }
  const reviewEntry = (await loadWorkspace(root)).entries.find(({ record }) => record.type === "collection-review" && record.resourceType === "obligation" && record.status === "active");
  const approvalBytes = await readFile(reviewEntry.path, "utf8");
  for (const target of targets) {
  let prior = (await loadWorkspace(root)).resources.find(record => record.id === target.rule.id);
  for (const [baseId, on, cutoverDecision] of [["obligation-rule-calendar-alignment", "2026-08-20", "keep-open-window"], ["obligation-rule-initial-calendar-correction", "2026-08-21", "replace-initial-window"]]) {
    const id = baseId + target.suffix;
    const rule = { ...prior, id, title: "Owner calendar alignment", status: "proposed", rationale: "Retain the proven initial duty and shorten its open review before regular calendar quarters.", recurrence: { mode: "calendar", unit: "month", interval: 3, anchorDate: "2026-10-01", anchorMode: "fixed" } };
    for (const key of ["approvedByIds", "approvedOn", "effectiveAt", "retiredOn", "supersedesId", "cutoverDecision"]) delete rule[key];
    await writeJson(join(root, "data/obligation-rules", `${id}.json`), rule);
    await commitWorkspaceFiles(root, "Prepare the dated owner operating choice");
    const now = `${on}T15:00:00Z`, effectiveAt = `${on}T15:05:00Z`;
    const activation = await scaffoldObligationRuleActivation(root, { ruleId: id, now, effectiveAt });
    await activateObligationRule(root, { ...activation.payload, ruleId: id, now, effectiveAt, cutoverDecision, approvedByIds: ["person-example"], confirmedRevision: activation.review.revision });
    await commitWorkspaceFiles(root, "Retain the actual authorized schedule successor");
    prior = (await loadWorkspace(root)).resources.find(record => record.id === id);
  }
  }
  const payload = await scaffoldApprovalChangeAssessment(root, { approvalId: reviewEntry.record.id });
  Object.assign(payload.record, { reviewedByIds: ["person-example"], reviewedOn: "2026-08-22", effectiveOn: "2026-08-21", rationale: "The actual owner correction shortens the unrecorded initial review, preserving the independently reviewed duty, owner, scope, quarterly cadence and proof." });
  return { ...f, reviewEntry, approvalBytes, payload, targets };
}

