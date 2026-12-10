import assert from "node:assert/strict";
import test from "node:test";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { makeProspectiveRetentionWorkspace } from "./fixtures/prospective-retention.js";
import { adoptWorkflowRuntime } from "./fixtures/workflow-runtime.js";
import { captureCli, commitWorkspaceFiles, writeJson } from "./helpers.js";
import { loadWorkspace } from "../src/workspace.js";
import { applyResourceBatch, contentRevision } from "../src/files.js";
import { resourceReviewRevisionsSync, resourceReviewRevisionMatches, retentionReviewResourceIds, reviewedMarkdownDecisionSection } from "../src/retention.js";
import { scaffoldGovernedContentActivation, activateGovernedContent } from "../src/document-activation.js";
import { assessCollectionReview, scaffoldCollectionReview, applyCollectionReview } from "../src/collection-review.js";
import { reviewHistoricalWorkspace, reviewHistoryContext } from "../src/historical-workspace.js";
import { validateWorkspace } from "../src/validate.js";
import { runCli } from "../src/cli.js";
import { serveWorkspace } from "../src/index.js";
import { retentionRuleRevision, saveRetentionApplication, scaffoldRetentionApplication } from "../src/retention-applications.js";
import { assessOperatingPreparation } from "../src/operating-preparation.js";
import { scaffoldPeriodImpactReview, recordPeriodImpactReview } from "../src/period-impact.js";

async function fixture(context, rowCount = 35) {
  const root = await mkdtemp(join(tmpdir(), "filegrc-prospective-retention-"));
  context.after(() => rm(root, { recursive: true, force: true }));
  return { root, ...await makeProspectiveRetentionWorkspace(root, { rowCount }) };
}
const prospective = (loaded, row) => resourceReviewRevisionsSync(loaded, retentionReviewResourceIds(row, loaded), "legacy", false, null,
  { ...row, reviewSourceMode: "approved-cutover" });

test("retention section semantics preserve real ancestors and exclude preceding siblings", () => {
  const original = "# Policy\n\nParent duty.\n\n## Classification\n\nOriginal handling.\n\n## Retention\n\nKeep records for one year.\n";
  const inserted = original.replace("## Retention", "## Sensitive data\n\nAdditional handling.\n\n## Retention");
  assert.equal(reviewedMarkdownDecisionSection(original, "Retention"), reviewedMarkdownDecisionSection(inserted, "Retention"));
  assert.notEqual(reviewedMarkdownDecisionSection(original, "Retention"), reviewedMarkdownDecisionSection(original.replace("Parent duty.", "Changed parent duty."), "Retention"));
  assert.notEqual(reviewedMarkdownDecisionSection(original, "Retention"), reviewedMarkdownDecisionSection(original.replace("one year", "two days"), "Retention"));
});

test("explicit prospective owner review preserves independent approval through native successor cutover", async (context) => {
  const f = await fixture(context);
  let loaded = await loadWorkspace(f.root);
  const reviews = loaded.entries.filter(({ record }) => record.type === "collection-review");
  const approvalBytes = await Promise.all(reviews.map(({ path }) => readFile(path, "utf8")));
  const rows = loaded.resources.filter(({ type }) => type === "retention-schedule-item");
  const ruleRevisions = new Map(rows.map((row) => [row.id, retentionRuleRevision(row, loaded)]));
  const originalReview = reviews.find(({ record }) => record.resourceType === "retention-schedule-item" && record.status === "active").record;
  const originalWorkspace = reviewHistoricalWorkspace(reviewHistoryContext(f.root, loaded), originalReview.scopeRevision);
  assert.equal(rows.length, 35);
  const scaffold = await scaffoldGovernedContentActivation(f.root);
  const payload = { ...scaffold, activatedByIds: ["person-example"], confirmed: true };
  assert.ok(scaffold.policyIds.includes(f.successorId));
  await assert.rejects(activateGovernedContent(f.root, payload), /reviewedSourceRevisions|retention/i);
  const cli = await captureCli(runCli, ["review-bindings", f.rowId, "--approved-cutover", "--json", "--root", f.root]);
  assert.equal(cli.result.sourceSelections.find(({ resourceId }) => resourceId === f.policyId).sourceId, f.successorId);
  assert.deepEqual(cli.result.missingResourceIds, []);
  const update = rows.map((row) => ({ ...row, reviewedSourceRevisions: Object.fromEntries(prospective(loaded, row)) }));
  assert.notEqual(update[0].reviewedSourceRevisions[f.policyId], rows[0].reviewedSourceRevisions[f.policyId]);
  await applyResourceBatch(f.root, { update, validateWholeWorkspace: true });
  await commitWorkspaceFiles(f.root, "Owner reviewed exact approved successor sources for unchanged rules");
  loaded = await loadWorkspace(f.root);
  assert.equal(assessCollectionReview(loaded, "retention-schedule-item").complete, true);
  for (const row of loaded.resources.filter(({ type }) => type === "retention-schedule-item")) assert.equal(retentionRuleRevision(row, loaded), ruleRevisions.get(row.id), "Existing owner applications keep the same independently approved rule authority");
  assert.deepEqual(await Promise.all(reviews.map(({ path }) => readFile(path, "utf8"))), approvalBytes);
  const ready = await scaffoldGovernedContentActivation(f.root);
  await activateGovernedContent(f.root, { ...ready, activatedByIds: ["person-example"], confirmed: true });
  loaded = await loadWorkspace(f.root);
  for (const row of update) {
    const current = resourceReviewRevisionsSync(loaded, retentionReviewResourceIds(row, loaded), "legacy", false, null, row);
    assert.equal(current.get(f.policyId), row.reviewedSourceRevisions[f.policyId]);
    assert.equal(retentionRuleRevision(row, loaded), ruleRevisions.get(row.id));
  }
  const oldPolicy = loaded.entries.find(({ record }) => record.id === f.policyId);
  await writeJson(oldPolicy.path, { ...oldPolicy.record, status: "superseded", statusTransition: {
    changedOn: f.today, changedByIds: ["person-example"], reason: "The approved successor is now effective." } });
  loaded = await loadWorkspace(f.root);
  assert.equal(assessCollectionReview(loaded, "retention-schedule-item").complete, true);
  assert.deepEqual(await Promise.all(reviews.map(({ path }) => readFile(path, "utf8"))), approvalBytes);
  const validation = await validateWorkspace(f.root);
  assert.equal(validation.ok, true, JSON.stringify(validation.diagnostics));
  const controls = loaded.resources.filter(({ type }) => type === "control");
  const originalControls = controls.map((control) => ({ ...control }));
  controls[0].code = "HR-01"; controls[0].policyIds = [f.policyId];
  const acknowledgement = { ...loaded.resources.find(({ type }) => type === "attestation"), id: "attestation-successor-policy",
    subjectResourceIds: [f.successorId], completedOn: f.today,
    contentRevisions: { [`policies/${f.successorId}.md`]: contentRevision(f.successorBody) } };
  loaded.resources.push(acknowledgement);
  const acknowledgementCheck = async () => (await assessOperatingPreparation(loaded, loaded.resources.find(({ type }) => type === "program"), controls, f.today))
    .baseline.find(({ id }) => id === "baseline-workforce-acknowledgements");
  assert.equal((await acknowledgementCheck()).complete, true, "A historical Control reference resolves to the current exact acknowledged successor");
  acknowledgement.subjectResourceIds = [f.policyId];
  assert.equal((await acknowledgementCheck()).complete, false, "Acknowledging a superseded policy never acknowledges new content");
  acknowledgement.subjectResourceIds = [f.successorId]; acknowledgement.contentRevisions = {};
  assert.equal((await acknowledgementCheck()).complete, false, "Successor acknowledgement still binds exact current content");
  controls.forEach((control, index) => Object.assign(control, originalControls[index]));
  await adoptWorkflowRuntime(f.root);
  await commitWorkspaceFiles(f.root, "Complete the actual successor cutover");
  for (const resourceId of [f.policyId, f.successorId]) {
    const impact = await scaffoldPeriodImpactReview(f.root, { resourceId });
    Object.assign(impact.review, { reviewedByIds: ["person-example"], reviewedOn: f.today, effectiveOn: f.today,
      conclusion: "no-material-change", rationale: "Reviewed the unchanged operating duties and exact approved successor adoption." });
    await recordPeriodImpactReview(f.root, impact);
    await commitWorkspaceFiles(f.root, "Record the owner continuity assessment");
    loaded = await loadWorkspace(f.root);
    for (const resourceType of ["retention-schedule-item", "obligation", "control"]) {
      assert.equal(assessCollectionReview(loaded, resourceType).complete, true, `${resourceId}: ${resourceType} approval remains current`);
    }
    assert.deepEqual(await Promise.all(reviews.map(({ path }) => readFile(path, "utf8"))), approvalBytes,
      "Owner impact decisions never rewrite independent approvals");
  }
  for (const resourceId of [f.policyId, f.successorId]) {
    const entry = loaded.entries.find(({ record }) => record.id === resourceId);
    await writeJson(entry.path, { ...entry.record, version: "changed-design" });
    assert.equal(assessCollectionReview(await loadWorkspace(f.root), "obligation").complete, false,
      "Impact bookkeeping never excuses a changed predecessor or successor design");
    await writeJson(entry.path, entry.record);
  }
  const schedule = loaded.entries.find(({ record }) => record.type === "obligation" && record.recurrence?.mode === "calendar");
  await writeJson(schedule.path, { ...schedule.record, recurrence: { ...schedule.record.recurrence, interval: 2 } });
  assert.equal(assessCollectionReview(await loadWorkspace(f.root), "obligation").complete, false, "Changed cadence still requires independent review");
  await writeJson(schedule.path, schedule.record);
  const repeated = await scaffoldCollectionReview(f.root, { resourceType: "retention-schedule-item" });
  await applyCollectionReview(f.root, { ...repeated, reviewedByIds: ["person-independent-approver-example"], reviewedOn: f.today,
    rationale: "Independently reviewed the current complete schedule again.", confirmed: true });
  loaded = await loadWorkspace(f.root);
  for (const row of loaded.resources.filter(({ type }) => type === "retention-schedule-item")) {
    assert.equal(retentionRuleRevision(row, loaded, { semanticBasis: { workspace: originalWorkspace, rule: originalWorkspace.resources.find(({ id }) => id === row.id) } }), ruleRevisions.get(row.id),
      "A later whole-schedule approval does not reauthor an existing application's original authority");
  }
  const changedControl = loaded.entries.find(({ record }) => record.type === "control");
  await writeJson(changedControl.path, { ...changedControl.record, ownerIds: ["person-independent-approver-example"] });
  assert.equal(assessCollectionReview(await loadWorkspace(f.root), "obligation").complete, false,
    "Successor lifecycle continuity never excuses a changed schedule dependency");
  await writeJson(changedControl.path, changedControl.record);
  const changedRow = loaded.entries.find(({ record }) => record.id === f.rowId);
  await writeJson(changedRow.path, { ...changedRow.record, retentionPeriod: { basis: "fixed", amount: 2, unit: "year" } });
  assert.equal(assessCollectionReview(await loadWorkspace(f.root), "retention-schedule-item").complete, false,
    "A material retention rule change still requires independent schedule review");
});

test("an owner-reviewed changed whole Document still requires new independent retention approval", async (context) => {
  const f = await fixture(context, 1);
  let loaded = await loadWorkspace(f.root);
  const row = loaded.resources.find(({ id }) => id === f.rowId);
  const prior = loaded.entries.find(({ record }) => record.id === "document-example");
  const id = "document-next-response-plan";
  const body = `${await readFile(prior.path.replace(/\.json$/, ".md"), "utf8")}\n\n## Sensitive incident preservation\n\nPreserve affected copies until the incident lead releases the hold.\n`;
  const successor = { ...prior.record, id, status: "approved", supersedesId: prior.record.id, approvedOn: f.today,
    approvedContentRevisions: { [`documents/${id}.md`]: contentRevision(body) } };
  for (const key of ["effectiveOn", "activationBasis", "activatedByIds", "activatedOn", "activatedContentRevisions"]) delete successor[key];
  await writeJson(join(f.root, "data/documents", `${id}.json`), successor);
  await writeFile(join(f.root, "data/documents", `${id}.md`), body);
  loaded = await loadWorkspace(f.root);
  const updated = { ...row, reviewedSourceRevisions: Object.fromEntries(prospective(loaded, row)) };
  assert.notEqual(updated.reviewedSourceRevisions[prior.record.id], row.reviewedSourceRevisions[prior.record.id]);
  await applyResourceBatch(f.root, { update: [updated] });
  loaded = await loadWorkspace(f.root);
  assert.equal(assessCollectionReview(loaded, "retention-schedule-item").complete, false,
    "Exact owner fit review does not independently approve changed retention duties in a whole Document");
});

test("a vendor swap preserves the latest schedule approval bound to a Policy successor", async (context) => {
  const f = await fixture(context, 1);
  let loaded = await loadWorkspace(f.root);
  const row = loaded.entries.find(({ record }) => record.id === f.rowId);
  const vendorPath = join(f.root, "data/vendors/vendor-business-records.json");
  const vendor = {
    id: "vendor-business-records", type: "vendor", title: "Business records provider",
    status: "active", category: "software", criticality: "medium", ownerIds: ["person-example"],
    informationTypeIds: row.record.informationTypeIds
  };
  await adoptWorkflowRuntime(f.root);
  await writeJson(vendorPath, vendor);
  await writeJson(row.path, { ...row.record, reviewedSourceRevisions: Object.fromEntries(prospective(loaded, row.record)) });
  await commitWorkspaceFiles(f.root, "Prepare the schedule against the approved successor");
  const review = await scaffoldCollectionReview(f.root, { resourceType: "retention-schedule-item" });
  await applyCollectionReview(f.root, { ...review, reviewedByIds: ["person-independent-approver-example"], reviewedOn: f.today,
    rationale: "Reviewed the schedule with the current provider and the approved policy successor.", confirmed: true });
  await commitWorkspaceFiles(f.root, "Independently approve the successor-bound retention schedule");
  const activation = await scaffoldGovernedContentActivation(f.root);
  await activateGovernedContent(f.root, { ...activation, activatedByIds: ["person-example"], confirmed: true });
  await commitWorkspaceFiles(f.root, "Activate the approved policy successor");
  loaded = await loadWorkspace(f.root);
  const approval = loaded.entries.find(({ record }) => record.type === "collection-review"
    && record.resourceType === "retention-schedule-item" && record.status === "active");
  const approvalBytes = await readFile(approval.path, "utf8");
  await writeJson(vendorPath, { ...vendor, status: "terminated", endDate: f.today,
    statusTransition: { changedOn: f.today, changedByIds: ["person-example"], reason: "The service ended." } });
  loaded = await loadWorkspace(f.root);
  assert.equal(assessCollectionReview(loaded, "retention-schedule-item").complete, true);
  const replacement = { ...vendor, id: "vendor-replacement", title: "Replacement business records provider" };
  await writeJson(join(f.root, "data/vendors", `${replacement.id}.json`), replacement);
  assert.equal(assessCollectionReview(await loadWorkspace(f.root), "retention-schedule-item").complete, false);
  const application = await scaffoldRetentionApplication(f.root, row.record.id);
  Object.assign(application.record, {
    scopeResourceIds: [replacement.id],
    informationTypeIds: row.record.informationTypeIds,
    reviewedById: "person-example",
    authorityAppointmentId: "appointment-example",
    purpose: "Keep working business records.",
    rationale: "The same information type, cutoff, disposal and hold duties apply to the replacement service.",
    disposalImplementation: "Delete eligible expired records through the provider after checking for holds.",
    confirmations: Object.fromEntries(Object.keys(application.record.confirmations).map((key) => [key, true]))
  });
  const preview = await saveRetentionApplication(f.root, application, { preview: true });
  await saveRetentionApplication(f.root, preview);
  await commitWorkspaceFiles(f.root, "Apply the approved rule to the replacement provider");
  loaded = await loadWorkspace(f.root);
  assert.equal(assessCollectionReview(loaded, "retention-schedule-item").complete, true);
  assert.equal(await readFile(approval.path, "utf8"), approvalBytes);
  await writeJson(row.path, { ...loaded.resources.find(({ id }) => id === f.rowId),
    retentionPeriod: { basis: "fixed", amount: 2, unit: "year" } });
  assert.equal(assessCollectionReview(await loadWorkspace(f.root), "retention-schedule-item").complete, false);
});

test("cutover bindings reject unapproved, altered, owner-approved and competing sources", async (context) => {
  const f = await fixture(context, 1);
  let loaded = await loadWorkspace(f.root);
  const row = loaded.resources.find(({ id }) => id === f.rowId);
  const successor = loaded.entries.find(({ record }) => record.id === f.successorId);
  const bound = prospective(loaded, row).get(f.policyId);
  for (const change of [
    { status: "draft" },
    { approverIds: ["person-example"] },
    { approvedContentRevisions: {} }
  ]) {
    await writeJson(successor.path, { ...successor.record, ...change });
    loaded = await loadWorkspace(f.root);
    assert.equal(resourceReviewRevisionMatches(loaded, new Map(), f.policyId, bound, row), false);
  }
  await writeJson(successor.path, successor.record);
  const markdown = successor.path.replace(/\.json$/, ".md");
  await writeFile(markdown, f.successorBody.replace("approved schedule period", "two days"));
  loaded = await loadWorkspace(f.root);
  assert.equal(resourceReviewRevisionMatches(loaded, new Map(), f.policyId, bound, row), false, "Unapproved Markdown cannot supply a prospective source");
  const changedBody = f.successorBody.replace("approved schedule period", "two days");
  await writeJson(successor.path, { ...successor.record, approvedContentRevisions: { [`policies/${f.successorId}.md`]: contentRevision(changedBody) } });
  loaded = await loadWorkspace(f.root);
  assert.equal(resourceReviewRevisionMatches(loaded, new Map(), f.policyId, bound, row), false, "A genuine changed approved retention duty cannot reuse the owner's prior binding");
  await writeJson(successor.path, successor.record);
  await writeFile(markdown, f.successorBody);
  await writeJson(join(f.root, "data/policies/policy-competing.json"), { ...successor.record, id: "policy-competing",
    approvedContentRevisions: { "policies/policy-competing.md": successor.record.approvedContentRevisions[`policies/${f.successorId}.md`] } });
  await writeFile(join(f.root, "data/policies/policy-competing.md"), f.successorBody);
  loaded = await loadWorkspace(f.root);
  assert.equal(prospective(loaded, row).has(f.policyId), false);
});

test("CLI and HTTP expose the same exact approved successor binding", async (context) => {
  const f = await fixture(context, 1);
  const cli = await captureCli(runCli, ["review-bindings", f.rowId, "--approved-cutover", "--json", "--root", f.root]);
  const served = await serveWorkspace(f.root, { port: 0, allowNonAuthoritativeWrites: true });
  context.after(() => new Promise((resolve, reject) => served.server.close((error) => error ? reject(error) : resolve())));
  const query = cli.result.dependencyIds.map((id) => `id=${encodeURIComponent(id)}`).concat(
    `section=${encodeURIComponent(`${f.policyId}:Retention`)}`, "basis=approved-cutover", "reviewerType=retention-schedule-item").join("&");
  const response = await fetch(`${served.url}/api/review-revisions?${query}`);
  const result = await response.json();
  assert.equal(response.status, 200, JSON.stringify(result));
  assert.deepEqual(result.revisions, cli.result.reviewedSourceRevisions);
  assert.equal(result.sourceSelections.find(({ resourceId }) => resourceId === f.policyId).sourceId, f.successorId);
});
