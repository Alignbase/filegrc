import assert from "node:assert/strict";
import test from "node:test";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { tmpdir } from "node:os";
import { makeRetentionApplicationWorkspace } from "./fixtures/retention-applications.js";
import { commitWorkspaceFiles, writeJson } from "./helpers.js";
import { loadWorkspace } from "../src/workspace.js";
import { reviewHistoryContext } from "../src/historical-workspace.js";
import { currentCalendarDate } from "../src/time.js";
import { calculateRevision } from "../src/revisions.js";
import { applyCollectionReview, scaffoldCollectionReview, assessCollectionReview, retentionScheduleIsAuthoritative } from "../src/collection-review.js";
import { assessRetentionReadiness, resourceReviewRevisionsSync, retentionReviewResourceIds } from "../src/retention.js";
import { collectionRevision } from "../src/collection-revision.js";
import { scaffoldRetentionApplication, saveRetentionApplication, retentionApplicationIssues } from "../src/retention-applications.js";
import { operatingRetentionScheduleWorkspace } from "../src/retention-schedule-approval.js";

async function fixture(context) {
  const root = await mkdtemp(join(tmpdir(), "filegrc-retention-baseline-"));
  context.after(() => rm(root, { recursive: true, force: true }));
  await makeRetentionApplicationWorkspace(root);
  let loaded = await loadWorkspace(root);
  const schedule = loaded.entries.find(({ record }) => record.type === "document" && record.documentKind === "schedule");
  const today = currentCalendarDate(loaded.workspace.timezone);
  await writeJson(schedule.path, { ...schedule.record, status: "active", activationBasis: "recorded", activatedOn: today,
    effectiveOn: today, activatedByIds: ["person-example"], activatedContentRevisions: schedule.record.approvedContentRevisions });
  await commitWorkspaceFiles(root, "Activate reviewed retention schedule");
  loaded = await loadWorkspace(root);
  assert.equal(retentionScheduleIsAuthoritative(loaded, loaded.resources.find(({ type }) => type === "program")), true);
  return { root, loaded, today };
}

test("pending schedule and row successors preserve the exact operating schedule authority", async (context) => {
  const { root, loaded, today } = await fixture(context);
  const schedule = loaded.entries.find(({ record }) => record.type === "document" && record.documentKind === "schedule");
  const row = loaded.entries.find(({ record }) => record.type === "retention-schedule-item");
  const successorPath = join(root, "data/documents/document-retention-successor.json");
  const proposed = { ...schedule.record, id: "document-retention-successor", title: "Next retention schedule", status: "draft", supersedesId: schedule.record.id };
  await writeJson(successorPath, proposed);
  const rowPath = join(dirname(row.path), "retention-proposal.json");
  await writeJson(rowPath, { ...row.record, id: "retention-proposal", status: "planned", scheduleDocumentId: proposed.id });
  for (const status of ["draft", "approved"]) {
    await writeJson(successorPath, { ...proposed, status });
    const current = await loadWorkspace(root);
    const program = current.resources.find(({ type }) => type === "program");
    assert.equal(assessCollectionReview(current, "retention-schedule-item").complete, false, "successor review work stays visible");
    assert.equal(retentionScheduleIsAuthoritative(current, program), true);
    const operational = operatingRetentionScheduleWorkspace(current);
    assert.deepEqual(operational.resources.filter(({ type }) => type === "retention-schedule-item").map(({ id }) => id), [row.record.id]);
  }
  await writeJson(row.path, { ...row.record, retentionPeriod: { basis: "fixed", amount: 9, unit: "year" } });
  let current = await loadWorkspace(root);
  assert.equal(retentionScheduleIsAuthoritative(current, current.resources.find(({ type }) => type === "program")), false, "actual changed active row must retain its approval gap");
  await writeJson(row.path, { ...row.record, scheduleDocumentId: proposed.id });
  current = await loadWorkspace(root);
  assert.equal(retentionScheduleIsAuthoritative(current, current.resources.find(({ type }) => type === "program")), false, "changing an active row's schedule link cannot reuse its prior approval");
  await writeJson(row.path, row.record);
  await writeFile(schedule.path.replace(/\.json$/, ".md"), "# Unapproved retention change\n\nDelete all retained proof after one day without checking holds.\n");
  current = await loadWorkspace(root);
  assert.equal(retentionScheduleIsAuthoritative(current, current.resources.find(({ type }) => type === "program")), false, "stale active schedule content cannot support the proposal");
});

test("committed row and Markdown proposals preserve the previous operating schedule after same-ID reapproval", async (context) => {
  const { root, loaded, today } = await fixture(context);
  const schedule = loaded.entries.find(({ record }) => record.type === "document" && record.documentKind === "schedule");
  const row = loaded.entries.find(({ record }) => record.type === "retention-schedule-item");
  const program = loaded.resources.find(({ type }) => type === "program");
  const proposed = { ...row.record, retentionPeriod: { basis: "fixed", amount: 9, unit: "year" } };
  await writeJson(row.path, proposed);
  const markdownPath = schedule.path.replace(/\.json$/, ".md");
  const originalMarkdown = await readFile(markdownPath, "utf8");
  await writeFile(markdownPath, `${originalMarkdown}\nThe new retention period will apply once activated.\n`);
  const proposalWorkspace = await loadWorkspace(root);
  proposed.reviewedSourceRevisions = Object.fromEntries(resourceReviewRevisionsSync(
    proposalWorkspace, retentionReviewResourceIds(proposed, proposalWorkspace), "legacy", false, null, proposed, true
  ));
  await writeJson(row.path, proposed);
  await commitWorkspaceFiles(root, "Propose a new period against the same schedule document");
  const draft = await scaffoldCollectionReview(root, { resourceType: "retention-schedule-item" });
  await applyCollectionReview(root, { ...draft, reviewedByIds: ["person-independent-approver-example"], reviewedOn: today,
    rationale: "Independently reviewed the proposed retention period.", confirmed: true });
  await commitWorkspaceFiles(root, "Approve the proposed retention period");
  const current = await loadWorkspace(root);
  assert.equal(assessCollectionReview(current, "retention-schedule-item").complete, true);
  assert.equal(retentionScheduleIsAuthoritative(current, program), true);
  const operating = operatingRetentionScheduleWorkspace(current).resources.find(({ id }) => id === row.record.id);
  assert.deepEqual(operating.retentionPeriod, row.record.retentionPeriod);
});

test("retention source review uses the proven same-ID operating revision until actual cutover", async (context) => {
  const { root, loaded, today } = await fixture(context);
  const source = loaded.entries.find(({ record }) => record.type === "policy");
  const before = resourceReviewRevisionsSync(loaded, [source.record.id]).get(source.record.id);
  const markdownPath = source.path.replace(/\.json$/, ".md");
  const body = `${await readFile(markdownPath, "utf8")}\nA proposed new retention duty requires management review before adoption.\n`;
  await writeFile(markdownPath, body);
  const approved = { ...source.record, status: "approved", approvedOn: today,
    approvedContentRevisions: { [`policies/${source.record.id}.md`]: calculateRevision("content", body) } };
  await writeJson(source.path, approved);
  await commitWorkspaceFiles(root, "Approve proposed policy revision");
  let current = await loadWorkspace(root);
  assert.equal(resourceReviewRevisionsSync(current, [source.record.id]).get(source.record.id), before);
  const fallback = await loadWorkspace(root);
  const history = reviewHistoryContext(root, fallback);
  history.index = null;
  history.statesByCommit.clear(); history.workspacesByCommit.clear();
  assert.equal(resourceReviewRevisionsSync(fallback, [source.record.id]).get(source.record.id), before,
    "history index fallback reads the committed operating Markdown, not the current proposal");
  await writeJson(source.path, { ...approved, status: "active", effectiveOn: today });
  current = await loadWorkspace(root);
  const adoptedRevision = resourceReviewRevisionsSync(current, [source.record.id]).get(source.record.id);
  assert.notEqual(adoptedRevision, before);
  await commitWorkspaceFiles(root, "Activate reviewed policy revision");
  await writeJson(source.path, { ...approved, status: "retired", effectiveOn: today,
    statusTransition: { changedOn: today, changedByIds: ["person-example"], reason: "Policy was withdrawn." } });
  await commitWorkspaceFiles(root, "Retire policy revision");
  const laterBody = `${body}\nA later proposed replacement needs its own operational cutover.\n`;
  await writeFile(markdownPath, laterBody);
  await writeJson(source.path, { ...approved, approvedContentRevisions: { [`policies/${source.record.id}.md`]: calculateRevision("content", laterBody) } });
  current = await loadWorkspace(root);
  assert.notEqual(resourceReviewRevisionsSync(current, [source.record.id]).get(source.record.id), adoptedRevision, "a retired baseline cannot be restored by a later approval");
});

test("actual schedule cutover needs its own exact row approval and selects only the effective schedule", async (context) => {
  const { root, loaded, today } = await fixture(context);
  const schedule = loaded.entries.find(({ record }) => record.type === "document" && record.documentKind === "schedule");
  const row = loaded.entries.find(({ record }) => record.type === "retention-schedule-item");
  const review = loaded.entries.find(({ record }) => record.type === "collection-review" && record.resourceType === "retention-schedule-item" && record.status === "active");
  const next = { ...schedule.record, id: "document-retention-next", supersedesId: schedule.record.id };
  const body = await readFile(schedule.path.replace(/\.json$/, ".md"), "utf8");
  const bindings = { [`documents/${next.id}.md`]: calculateRevision("content", body) };
  next.approvedContentRevisions = bindings;
  next.activatedContentRevisions = bindings;
  await writeJson(join(dirname(schedule.path), `${next.id}.json`), next);
  await writeFile(join(dirname(schedule.path), `${next.id}.md`), body);
  await writeJson(schedule.path, { ...schedule.record, status: "superseded", statusTransition: { changedOn: today, changedByIds: ["person-example"], reason: "Successor took effect." } });
  await writeJson(row.path, { ...row.record, status: "retired" });
  const nextRow = { ...row.record, id: "retention-schedule-item-next", scheduleDocumentId: next.id };
  const nextRowPath = join(dirname(row.path), `${nextRow.id}.json`);
  await writeJson(nextRowPath, nextRow);
  let current = await loadWorkspace(root);
  nextRow.reviewedSourceRevisions = Object.fromEntries(resourceReviewRevisionsSync(current, retentionReviewResourceIds(nextRow, current), "legacy", false, null, nextRow));
  await writeJson(nextRowPath, nextRow);
  current = await loadWorkspace(root);
  const program = current.resources.find(({ type }) => type === "program");
  assert.equal(retentionScheduleIsAuthoritative(current, program), false, "activation alone cannot approve new retention rows");
  await writeJson(review.path, { ...review.record, status: "retired" });
  current = await loadWorkspace(root);
  const approved = { ...review.record, id: "collection-review-retention-next", supersedesId: review.record.id,
    populationResourceIds: [nextRow.id], collectionRevision: collectionRevision(current, "retention-schedule-item", { programId: program.id }) };
  await writeJson(join(dirname(review.path), `${approved.id}.json`), approved);
  current = await loadWorkspace(root);
  const projected = operatingRetentionScheduleWorkspace(current);
  assert.deepEqual(projected.resources.filter((record) => record.type === "document" && record.documentKind === "schedule").map(({ id }) => id), [next.id]);
  const assessment = assessCollectionReview(projected, "retention-schedule-item");
  assert.equal(assessment.complete, true, assessment.message);
  assert.equal(retentionScheduleIsAuthoritative(current, program), true);
});


test("owner prepares new service applicability while the active schedule awaits complete review", async (context) => {
  const { root, loaded } = await fixture(context);
  const vendor = loaded.resources.find(({ id }) => id === "vendor-example");
  const vendorPath = join(root, "data/vendors/vendor-new-service.json");
  await writeJson(vendorPath, { ...vendor, id: "vendor-new-service", title: "New business-record service",
    informationTypeIds: ["information-type-example"] });
  await commitWorkspaceFiles(root, "Catalog service requiring owner applicability review");
  const current = await loadWorkspace(root);
  const program = current.resources.find(({ type }) => type === "program");
  assert.equal(retentionScheduleIsAuthoritative(current, program), false);
  assert.equal(operatingRetentionScheduleWorkspace(current).resources.some(({ type }) => type === "retention-schedule-item"), false);
  const review = current.entries.find(({ record }) => record.type === "collection-review" && record.resourceType === "retention-schedule-item");
  const originalApproval = await readFile(review.path, "utf8");
  const readiness = await assessRetentionReadiness(current, program, { scheduleApproved: false });
  assert.equal(readiness.find(({ id }) => id.startsWith("retention-use-")).status, "action", "a use with no covering proposal still needs an owner decision");
  const scaffold = await scaffoldRetentionApplication(root, "retention-schedule-item-example");
  Object.assign(scaffold.record, { scopeResourceIds: ["vendor-new-service"], informationTypeIds: ["information-type-example"],
    reviewedById: "person-example", authorityAppointmentId: "appointment-example",
    purpose: "Working business records within the approved category.", rationale: "The existing cutoff, period, disposition and holds fit this use.",
    disposalImplementation: "The owner checks holds and deletes expired records in the service." });
  Object.keys(scaffold.record.confirmations).forEach((key) => scaffold.record.confirmations[key] = true);
  const preview = await saveRetentionApplication(root, scaffold, { preview: true });
  assert.equal(preview.preservesIndependentApproval, true);
  await saveRetentionApplication(root, { record: preview.record });
  const after = await loadWorkspace(root);
  assert.deepEqual(retentionApplicationIssues(after, preview.record), []);
  assert.equal(await readFile(review.path, "utf8"), originalApproval);
  assert.equal(assessCollectionReview(after, "retention-schedule-item").complete, true);
  const row = after.entries.find(({ record }) => record.type === "retention-schedule-item");
  await writeJson(row.path, { ...row.record, cutoff: { basis: "event", event: "Service retirement" } });
  await assert.rejects(scaffoldRetentionApplication(root, row.record.id), /Material rule changes need independent review/);
  assert.ok(retentionApplicationIssues(await loadWorkspace(root), preview.record).some(({ message }) => /governing source changed/.test(message)));
});
