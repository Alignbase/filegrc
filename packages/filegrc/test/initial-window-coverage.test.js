import assert from "node:assert/strict";
import test from "node:test";
import { mkdtemp, rm, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { makeControlCoverageWorkspace } from "./fixtures/control-coverage.js";
import { commitWorkspaceFiles, writeJson } from "./helpers.js";
import { loadWorkspace } from "../src/workspace.js";
import { saveControlCoverageReview, controlCoverageReviewIssues } from "../src/control-coverage.js";
import { scaffoldObligationRuleActivation, activateObligationRule } from "../src/obligations.js";

async function fixture(context) {
  const root = await mkdtemp(join(tmpdir(), "filegrc-schedule-closed-coverage-"));
  context.after(() => rm(root, { recursive: true, force: true }));
  const f = await makeControlCoverageWorkspace(root, { rowCount: 1 });
  const preview = await saveControlCoverageReview(root, f.payload, { preview: true });
  await saveControlCoverageReview(root, { record: preview.record });
  await commitWorkspaceFiles(root, "Retain the actual closed scope assessment");
  const loaded = await loadWorkspace(root), obligation = loaded.resources.find(record => record.type === "obligation");
  const prior = loaded.resources.find(record => record.id === obligation.activeRuleId);
  return { ...f, root, record: preview.record, obligation, prior };
}

test("a later native active schedule and predecessor retirement preserve closed coverage bindings", async context => {
  const f = await fixture(context);
  const loaded = await loadWorkspace(f.root), reviewPath = loaded.entries.find(({ record }) => record.id === f.record.id).path;
  const bytes = await readFile(reviewPath, "utf8");
  const rule = { ...f.prior, id: "obligation-rule-later-operating-schedule", title: "Later operating schedule", status: "proposed" };
  for (const key of ["approvedByIds", "approvedOn", "effectiveAt", "retiredOn", "supersedesId", "cutoverDecision"]) delete rule[key];
  await writeJson(join(f.root, "data/obligation-rules", `${rule.id}.json`), rule);
  await commitWorkspaceFiles(f.root, "Prepare the later schedule without altering closed history");
  const scaffold = await scaffoldObligationRuleActivation(f.root, { ruleId: rule.id });
  await activateObligationRule(f.root, { ...scaffold.payload, approvedByIds: ["person-example"], confirmedRevision: scaffold.review.revision, cutoverDecision: "keep-open-window" });
  await commitWorkspaceFiles(f.root, "Adopt the genuinely later operating schedule");
  const current = await loadWorkspace(f.root);
  assert.deepEqual(await controlCoverageReviewIssues(current, current.resources.find(record => record.id === f.record.id)), []);
  assert.equal(await readFile(reviewPath, "utf8"), bytes);
});

test("a newly discovered in-window schedule change cannot be treated as prospective", async context => {
  const f = await fixture(context);
  const loaded = await loadWorkspace(f.root), priorEntry = loaded.entries.find(({ record }) => record.id === f.prior.id);
  const obligationEntry = loaded.entries.find(({ record }) => record.id === f.obligation.id);
  const rule = { ...f.prior, id: "obligation-rule-discovered-earlier-duty", title: "Discovered earlier schedule duty", supersedesId: f.prior.id,
    approvedOn: f.coverage.endsOn, effectiveAt: `${f.coverage.endsOn}T12:00:00Z`, cutoverDecision: "keep-open-window", status: "active" };
  await writeJson(join(f.root, "data/obligation-rules", `${rule.id}.json`), rule);
  await writeJson(priorEntry.path, { ...f.prior, status: "retired", retiredOn: f.today });
  await writeJson(obligationEntry.path, { ...f.obligation, activeRuleId: rule.id, ruleIds: [...new Set([...f.obligation.ruleIds, rule.id])] });
  await commitWorkspaceFiles(f.root, "Retain the newly discovered actual earlier schedule facts");
  const current = await loadWorkspace(f.root);
  const issues = await controlCoverageReviewIssues(current, current.resources.find(record => record.id === f.record.id));
  assert.ok(issues.some(issue => /changed|stale|source/i.test(issue.message)), JSON.stringify(issues));
});
