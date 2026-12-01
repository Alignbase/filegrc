import assert from "node:assert/strict";
import test from "node:test";
import { mkdtemp, readFile, rm, writeFile, mkdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { makeControlCoverageWorkspace } from "./fixtures/control-coverage.js";
import { adoptWorkflowRuntime } from "./fixtures/workflow-runtime.js";
import { loadWorkspace } from "../src/workspace.js";
import { saveControlCoverageReview, assessControlCoverage, controlCoverageReviewIssues } from "../src/control-coverage.js";
import { assessCollectionReview } from "../src/collection-review.js";
import { validateWorkspace } from "../src/validate.js";
import { commitWorkspaceFiles, writeJson } from "./helpers.js";
import { contentRevision, updateResource, deleteResource } from "../src/files.js";
import { getGitSummary } from "../src/git.js";
import { assessRuntimeCompatibility } from "../src/runtime-version.js";
import { createFilegrcServer } from "../src/server.js";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { fileURLToPath } from "node:url";
import { prepareEvidencePacket } from "../src/evidence-packet.js";

async function fixture(context, rowCount = 1, options = {}) {
  const root = await mkdtemp(join(tmpdir(), "filegrc-control-coverage-"));
  context.after(() => rm(root, { recursive: true, force: true }));
  return { root, ...await makeControlCoverageWorkspace(root, { rowCount, ...options }) };
}
async function assessment(f) {
  const loaded = await loadWorkspace(f.root);
  return assessControlCoverage(loaded, loaded.resources.find(({ id }) => id === f.addedControlId), {
    programId: f.payload.record.programId, start: f.coverage.startsOn, end: f.today, asOf: f.today
  });
}
async function save(f, record = f.payload.record) {
  const preview = await saveControlCoverageReview(f.root, { record }, { preview: true });
  await saveControlCoverageReview(f.root, { record: preview.record });
  await commitWorkspaceFiles(f.root, "Record the bounded actual owner assessment");
  return preview.record;
}
async function operationProof(f, { id, controlId, sourceCommit, coverage, count = 1 }) {
  const loaded = await loadWorkspace(f.root);
  const sample = loaded.resources.find(({ type }) => type === "evidence");
  const filePaths = [`evidence/${id}/fixed-export.json`];
  await mkdir(join(f.root, "data/evidence", id), { recursive: true });
  await writeFile(join(f.root, "data", filePaths[0]), JSON.stringify({ managementStatement: count ? "Reviewed the actual complete source operation population." : "Management confirms no qualifying events, corroborated against the complete checked source export.",
    coverage, population: count ? [{ id: "actual-operation", result: "authorized" }] : [], limitations: "Synthetic source proof; independent auditor testing remains separate." }));
  const record = { ...sample, id, title: id, status: "verified", artifactKind: "population-export", sourceKind: "component",
    sourceComponentId: "component-example", sourceCommit, controlIds: [controlId], systemIds: ["system-example"],
    sourceResourceIds: [controlId, "commitment-example"], filePaths, coverage, collectedOn: f.today, verifiedOn: f.today,
    generatedAt: new Date().toISOString(), timezone: "UTC", populationCount: count, readinessTest: false,
    queryDescription: "Every qualifying authorization event in the stated scope and exact interval", completenessValidation: "Reconciled every scoped source identifier and total.",
    accuracyValidation: "Verified the date, procedure and disposition against the source records." };
  await writeJson(join(f.root, "data/evidence", id, "evidence.json"), record);
  return record;
}

test("a native bounded new-duty review preserves all independent approvals, actual dates and 35 retention rows", async (context) => {
  const f = await fixture(context, 35);
  const before = await loadWorkspace(f.root);
  assert.equal((await assessment(f)).complete, false, "Missing historical applicability evidence keeps the legacy gap");
  const beforePacket = await prepareEvidencePacket(f.root, { start: f.coverage.startsOn, end: f.today });
  assert.ok(beforePacket.gaps.some(({ code, resourceId }) => code === "control-not-effective-for-period" && resourceId === f.addedControlId));
  const payloadPath = join(f.root, "coverage-input.json");
  await writeJson(payloadPath, f.payload);
  const cli = fileURLToPath(new URL("../bin/filegrc.js", import.meta.url));
  const result = await promisify(execFile)(process.execPath, [cli, "review-control-coverage", f.addedControlId, payloadPath, "--preview", "--json", "--root", f.root], { maxBuffer: 4 * 1024 * 1024 });
  const cliPreview = JSON.parse(result.stdout);
  const server = await createFilegrcServer(f.root);
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  try {
    const endpoint = `http://127.0.0.1:${server.address().port}/api/control-coverage-reviews/preview`;
    const request = (record) => fetch(endpoint, { method: "POST", headers: { "Content-Type": "application/json", Origin: `http://127.0.0.1:${server.address().port}` }, body: JSON.stringify({ record }) });
    const response = await request(f.payload.record);
    assert.equal(response.status, 200);
    assert.deepEqual((await response.json()).record, cliPreview.record, "CLI and HTTP bind the identical exact reviewed snapshot");
    const rejected = await request({ ...f.payload.record, coverage: { ...f.coverage, endsOn: f.today } });
    assert.equal(rejected.status, 400);
    assert.match((await rejected.json()).error, /closed actual coverage interval/);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
  const original = await Promise.all(before.entries.map(async ({ path, record }) => [record.id, path, await readFile(path, "utf8")]));
  const recorded = await save(f);
  assert.equal(new Set([...recorded.assertionEvidenceIds, ...recorded.corroboratingEvidenceIds]).size, 1, "One fixed artifact can distinguish assertion and actual register corroboration without claiming auditor corroboration");
  assert.equal((await assessment(f)).complete, true);
  const packet = await prepareEvidencePacket(f.root, { start: f.coverage.startsOn, end: f.today });
  assert.equal(packet.controlCoverage.find(({ id }) => id === f.addedControlId).temporalCoverage.complete, true);
  assert.equal(packet.gaps.some(({ code, resourceId }) => code === "control-not-effective-for-period" && resourceId === f.addedControlId), false);
  const after = await loadWorkspace(f.root);
  const past = await assessControlCoverage(after, after.resources.find(({ id }) => id === f.addedControlId), {
    programId: f.payload.record.programId, start: f.coverage.startsOn, end: f.today, asOf: f.coverage.endsOn
  });
  assert.equal(past.complete, false, "A later actual review cannot appear known before its review date");
  for (const type of ["retention-schedule-item", "obligation", "control"]) assert.equal(assessCollectionReview(after, type).complete, true, type);
  for (const [id, path, bytes] of original) assert.equal(await readFile(path, "utf8"), bytes, id);
  assert.equal(after.resources.filter(({ type }) => type === "retention-schedule-item").length, 35);
  assert.equal(after.resources.find(({ id }) => id === f.addedControlId).procedureEffectiveOn, f.today);
  const validation = await validateWorkspace(f.root);
  assert.equal(validation.ok, true, JSON.stringify(validation.diagnostics));
});

test("unsupported assertions, future zero windows, stale bindings and later procedures cannot waive earlier duties", async (context) => {
  const f = await fixture(context);
  const mutate = async (change, pattern) => {
    const record = structuredClone(f.payload.record); change(record);
    await assert.rejects(saveControlCoverageReview(f.root, { record }, { preview: true }), pattern);
  };
  await mutate((r) => { r.assertionEvidenceIds = []; }, /assertion/i);
  await mutate((r) => { r.corroboratingEvidenceIds = []; }, /corroborat/i);
  await mutate((r) => { r.coverage.endsOn = f.today; }, /closed|future|interval/i);
  await mutate((r) => { r.reviewedByIds = ["person-independent-approver-example"]; }, /owner/i);
  await mutate((r) => { r.requiredFrom = f.coverage.startsOn; }, /actual duty|closed interval|source.*date/i);
  await mutate((r) => { r.sourceResourceIds = [f.addedControlId]; }, /sources.*establish|duty.*sources/i);
  await mutate((r) => { r.reviewedByIds = "person-example"; }, /Invalid coverage field shapes/);
  assert.ok((await controlCoverageReviewIssues(await loadWorkspace(f.root), { ...f.payload.record, rationale: 1 })).some(({ message }) => /Invalid coverage field shapes/.test(message)));
  const preview = await saveControlCoverageReview(f.root, f.payload, { preview: true });
  preview.record.sourceRevisions[f.addedControlId] = "fabricated";
  await assert.rejects(saveControlCoverageReview(f.root, { record: preview.record }), /stale|bindings/i);
  let loaded = await loadWorkspace(f.root);
  const procedure = loaded.entries.find(({ record }) => record.id === "document-example");
  await writeJson(procedure.path, { ...procedure.record, documentKind: "procedure" });
  const originalProof = loaded.resources.find(({ id }) => id === f.proofs[0]);
  const procedureProof = { ...originalProof, id: "evidence-procedure-review", sourceResourceIds: ["document-example", f.addedControlId, "commitment-example"],
    filePaths: ["evidence/evidence-procedure-review/fixed.json"] };
  await mkdir(join(f.root, "data/evidence/evidence-procedure-review"), { recursive: true });
  await writeFile(join(f.root, "data/evidence/evidence-procedure-review/fixed.json"), JSON.stringify({ reviewedProcedure: "document-example", coverage: f.coverage,
    limitations: "A later implementation procedure is not evidence that the underlying service duty was previously inapplicable." }));
  await writeJson(join(f.root, "data/evidence/evidence-procedure-review/evidence.json"), procedureProof);
  await commitWorkspaceFiles(f.root, "Retain actual procedure review inputs without claiming new normative scope");
  await assert.rejects(saveControlCoverageReview(f.root, { record: { ...f.payload.record, sourceResourceIds: ["document-example"], sourceSectionHeadings: {},
    assertionEvidenceIds: [procedureProof.id], corroboratingEvidenceIds: [procedureProof.id] } }, { preview: true }), /sources.*establish|duty.*sources/i);
  loaded = await loadWorkspace(f.root);
  const source = loaded.entries.find(({ record }) => record.type === "commitment");
  await writeJson(source.path, { ...source.record, controlIds: [f.addedControlId], effectiveOn: f.coverage.startsOn });
  await commitWorkspaceFiles(f.root, "Retain the actual preexisting service duty");
  await assert.rejects(saveControlCoverageReview(f.root, f.payload, { preview: true }), /existing active commitment|earlier requirement/i);
  await writeJson(source.path, { ...source.record, controlIds: [f.addedControlId], effectiveOn: f.coverage.startsOn, status: "retired",
    statusTransition: { changedOn: f.today, changedByIds: ["person-example"], reason: "The earlier actual contract ended after the reviewed interval." } });
  await commitWorkspaceFiles(f.root, "Preserve the retired earlier duty and its real ending date");
  await assert.rejects(saveControlCoverageReview(f.root, f.payload, { preview: true }), /retired|superseded|earlier requirement/i);
});

test("later dated scope is distinct from an in-window contradiction, and native successor corrections preserve history", async (context) => {
  const f = await fixture(context);
  const original = await save(f);
  let loaded = await loadWorkspace(f.root);
  const existing = loaded.resources.find(({ type }) => type === "commitment");
  const later = { ...existing, id: "commitment-later-service", title: "Later service scope", controlIds: [f.addedControlId], effectiveOn: f.today };
  await writeJson(join(f.root, "data/commitments", `${later.id}.json`), later);
  await commitWorkspaceFiles(f.root, "Record the actual later service scope");
  assert.equal((await assessment(f)).complete, true, "A proven later scope cannot retroactively alter a closed window");
  const malformed = { ...original, controlId: "control-missing" };
  assert.ok((await controlCoverageReviewIssues(await loadWorkspace(f.root), malformed)).some(({ message }) => /Program and Control/.test(message)), "Malformed historical bindings return diagnostics rather than crashing validation");
  loaded = await loadWorkspace(f.root);
  const laterEntry = loaded.entries.find(({ record }) => record.id === later.id);
  await updateResource(f.root, later.type, later.id, { ...later, effectiveOn: f.coverage.startsOn }, { expectedRevision: contentRevision(laterEntry.source) });
  await commitWorkspaceFiles(f.root, "Correct the discovered actual earlier contract date");
  assert.equal((await assessment(f)).complete, false, "A newly discovered in-window obligation invalidates the current relief");
  loaded = await loadWorkspace(f.root);
  const priorEntry = loaded.entries.find(({ record }) => record.id === original.id);
  const priorBytes = await readFile(priorEntry.path, "utf8");
  const proofEntry = loaded.entries.find(({ record }) => record.id === f.proofs[0]);
  const proof = { ...proofEntry.record, id: "evidence-corrected-scope", title: "Corrected actual obligation evidence",
    sourceResourceIds: [...proofEntry.record.sourceResourceIds, later.id], filePaths: ["evidence/evidence-corrected-scope/fixed.json"] };
  await mkdir(join(f.root, "data/evidence/evidence-corrected-scope"), { recursive: true });
  await writeFile(join(f.root, "data/evidence/evidence-corrected-scope/fixed.json"), JSON.stringify({ actualEarlierDuty: later.id, discoveredOn: f.today, coverage: f.coverage }));
  await writeJson(join(f.root, "data/evidence/evidence-corrected-scope/evidence.json"), proof);
  await updateResource(f.root, "evidence", proofEntry.record.id, { ...proofEntry.record, status: "withdrawn",
    withdrawal: { withdrawnByIds: ["person-example"], withdrawnOn: f.today, reason: "Newly corroborated facts correct the earlier management assessment; retain the original artifact and decision." } },
  { expectedRevision: contentRevision(proofEntry.source) });
  await commitWorkspaceFiles(f.root, "Preserve original proof and record the actual contradictory source review");
  const correction = { ...f.payload.record, id: "control-coverage-review-correction", title: "Actual earlier-duty deficiency",
    conclusion: "deficiency", requiredFrom: f.coverage.startsOn, supersedesId: original.id,
    assertionEvidenceIds: [proof.id], corroboratingEvidenceIds: [proof.id], sourceResourceIds: [f.successorId, later.id],
    rationale: "Newly corroborated source facts show an earlier requirement. Preserve the actual deficiency and all original implementation dates." };
  await save(f, correction);
  assert.equal(await readFile(priorEntry.path, "utf8"), priorBytes);
  assert.equal((await assessment(f)).complete, false, "A successor recording a deficiency cannot convert it into adequate coverage");
  const validation = await validateWorkspace(f.root);
  assert.equal(validation.ok, true, JSON.stringify(validation.diagnostics));
  await writeFile(join(f.root, "data", proofEntry.record.filePaths[0]), "Changed historical fixed proof bytes");
  const altered = await validateWorkspace(f.root);
  assert.equal(altered.ok, false, "A superseded review permits truthful Evidence withdrawal but never replacement of its original fixed proof bytes");
  assert.ok(altered.diagnostics.some(({ code }) => code === "invalid-control-coverage-review"));
});

test("the optional source requires the corrected 0.22.1 reader while unchanged prior lines remain readable", async (context) => {
  assert.equal(assessRuntimeCompatibility("0.21.24", "0.22.0").compatible, false);
  for (const pin of ["0.18.0", "0.19.2", "0.20.0", "0.21.24", "0.22.0"]) assert.equal(assessRuntimeCompatibility("0.22.0", pin).compatible, true, pin);
  const f = await fixture(context);
  await adoptWorkflowRuntime(f.root, "0.22.0");
  await assert.rejects(saveControlCoverageReview(f.root, f.payload, { preview: true }), /Adopt FileGRC 0\.22\.1/);
  await adoptWorkflowRuntime(f.root, "0.22.1");
  const preview = await saveControlCoverageReview(f.root, f.payload, { preview: true });
  assert.equal(preview.timezone, (await loadWorkspace(f.root)).workspace.timezone);
});

test("later discovery with unknown occurrence does not prove an incident happened after the closed window", async (context) => {
  const f = await fixture(context);
  await save(f);
  const incident = { id: "incident-later-discovery", type: "incident", title: "Newly discovered uncertain event", status: "suspected",
    severity: "low", description: "The event was detected now; its actual occurrence time is not yet established.",
    detectedAt: `${f.today}T01:00:00Z`, ownerIds: ["person-example"], systemIds: ["system-example"] };
  await writeJson(join(f.root, "data/incidents", `${incident.id}.json`), incident);
  await commitWorkspaceFiles(f.root, "Record the actual discovery without inventing an occurrence date");
  assert.equal((await assessment(f)).complete, false);
  await writeJson(join(f.root, "data/incidents", `${incident.id}.json`), { ...incident, occurredAt: `${f.today}T15:00:00Z` });
  await commitWorkspaceFiles(f.root, "Record the corroborated actual later occurrence time");
  assert.equal((await assessment(f)).complete, true, "A proven later occurrence does not retroactively alter the closed interval");
  let loaded = await loadWorkspace(f.root);
  let entry = loaded.entries.find(({ record }) => record.id === incident.id);
  await updateResource(f.root, "incident", incident.id, { ...entry.record, occurredAt: `${f.today}T00:30:00+14:00` }, { expectedRevision: contentRevision(entry.source) });
  await commitWorkspaceFiles(f.root, "Correct the actual occurrence inside the earlier Program-calendar day");
  assert.equal((await assessment(f)).complete, false, "A later written timestamp date cannot hide an occurrence inside the closed interval");
  loaded = await loadWorkspace(f.root);
  entry = loaded.entries.find(({ record }) => record.id === incident.id);
  await updateResource(f.root, "incident", incident.id, { ...entry.record, occurredAt: `${f.coverage.endsOn}T23:30:00-12:00` }, { expectedRevision: contentRevision(entry.source) });
  await commitWorkspaceFiles(f.root, "Retain the corroborated actual instant after the closed Program-calendar interval");
  assert.equal((await assessment(f)).complete, true, "An earlier written date can represent a genuinely later instant");
});

test("the exact reviewed Program timezone remains bound to historical coverage", async (context) => {
  const f = await fixture(context);
  await save(f);
  let loaded = await loadWorkspace(f.root);
  const timezone = loaded.workspace.timezone === "Pacific/Kiritimati" ? "America/Chicago" : "Pacific/Kiritimati";
  // Isolate this calculation from the separate Collection Review calendar gates.
  loaded.workspace = { ...loaded.workspace, timezone };
  const result = await assessControlCoverage(loaded, loaded.resources.find(({ id }) => id === f.addedControlId), {
    programId: f.payload.record.programId, start: f.coverage.startsOn, end: f.today, asOf: f.today
  });
  assert.equal(result.complete, false);
  assert.ok(result.issues.some(({ message }) => message.includes(f.payload.record.programId)), "The reviewed calendar cannot silently reinterpret the closed interval");
});

test("no-trigger management evidence does not waive readiness, omit assertion, or predict future zero populations", async (context) => {
  const f = await fixture(context, 1, { originalControlPattern: "event-driven" });
  const id = "control-example";
  const proof = await operationProof(f, { id: "evidence-checked-zero-events", controlId: id, sourceCommit: getGitSummary(f.root).commit, coverage: f.coverage, count: 0 });
  await commitWorkspaceFiles(f.root, "Retain the actual closed zero-trigger population and management assertion");
  const record = { ...f.payload.record, id: "control-coverage-review-no-trigger", title: "Closed event population review", controlId: id,
    conclusion: "no-trigger", requiredFrom: null, sourceResourceIds: [id], sourceSectionHeadings: {},
    assertionEvidenceIds: [proof.id], corroboratingEvidenceIds: [proof.id] };
  const preview = await saveControlCoverageReview(f.root, { record }, { preview: true });
  await assert.rejects(saveControlCoverageReview(f.root, { record: { ...record, assertionEvidenceIds: [] } }, { preview: true }), /explicit.*assertion/i);
  await assert.rejects(saveControlCoverageReview(f.root, { record: { ...record, coverage: { ...f.coverage, endsOn: f.today } } }, { preview: true }), /closed|future|interval/i);
  const wrong = { ...record, controlId: f.addedControlId };
  await assert.rejects(saveControlCoverageReview(f.root, { record: wrong }, { preview: true }), /continuous|readiness|event-driven/i);
  await saveControlCoverageReview(f.root, { record: preview.record });
  await commitWorkspaceFiles(f.root, "Record the bounded owner no-trigger review");
  const loaded = await loadWorkspace(f.root);
  const result = await assessControlCoverage(loaded, loaded.resources.find((item) => item.id === id), { programId: record.programId, start: f.coverage.startsOn, end: f.today, asOf: f.today });
  assert.equal(result.decisions[0].conclusion, "no-trigger");
  assert.equal(result.intervals.some(({ kind }) => kind === "no-trigger"), false, "An empty event population is not a continuous coverage waiver");
  assert.equal(result.complete, true, "Readiness derives from the actual implemented event Control, not from zero rows");
});

for (const sameId of [false, true]) test(`replacement operation requires both intervals and exact ${sameId ? "same-ID procedure" : "different-Control"} history`, async (context) => {
  const f = await fixture(context);
  let loaded = await loadWorkspace(f.root);
  const old = loaded.entries.find(({ record }) => record.id === "control-example");
  const beforeCommit = getGitSummary(f.root).commit;
  const targetId = sameId ? old.record.id : f.addedControlId;
  if (sameId) {
    const path = `controls/${old.record.id}.md`;
    const previousBody = await readFile(join(f.root, "data", path), "utf8");
    await updateResource(f.root, "control", old.record.id, { ...old.record, procedureRevision: "2", procedureEffectiveOn: f.today }, {
      expectedRevision: contentRevision(old.source), content: { [path]: `${previousBody}\nThe revised implementation now automates the same authorized operation and retains actual gate outcomes.\n` }
    });
  } else {
    await updateResource(f.root, "control", old.record.id, { ...old.record, status: "retired", retiredOn: f.today,
      statusTransition: { changedOn: f.today, changedByIds: ["person-example"], reason: "The approved replacement now performs the same scoped objective." } }, { expectedRevision: contentRevision(old.source) });
  }
  await commitWorkspaceFiles(f.root, "Record actual replacement dates and preserve the prior procedure");
  const afterCommit = getGitSummary(f.root).commit;
  const before = await operationProof(f, { id: "evidence-predecessor-operation", controlId: old.record.id, sourceCommit: beforeCommit, coverage: f.coverage });
  const after = await operationProof(f, { id: "evidence-replacement-operation", controlId: targetId, sourceCommit: afterCommit, coverage: { kind: "as-of", on: f.today } });
  await commitWorkspaceFiles(f.root, "Retain actual operation proof for both procedure intervals");
  const record = { ...f.payload.record, id: `control-coverage-review-replacement-${sameId ? "revision" : "control"}`, controlId: targetId,
    conclusion: "predecessor-covered", requiredFrom: null, sourceResourceIds: [targetId, "commitment-example"], sourceSectionHeadings: {},
    predecessorControlIds: [old.record.id], predecessorRevisions: { [old.record.id]: beforeCommit },
    assertionEvidenceIds: [], corroboratingEvidenceIds: [before.id], replacementEvidenceIds: [after.id],
    rationale: "The same scoped service objective operated through the prior implemented version, followed without a date gap by its actual replacement. Retained source exports identify both exact procedures." };
  await assert.rejects(saveControlCoverageReview(f.root, { record: { ...record, replacementEvidenceIds: [] } }, { preview: true }), /replacement|both.*interval/i);
  await assert.rejects(saveControlCoverageReview(f.root, { record: { ...record, replacementEvidenceIds: [before.id] } }, { preview: true }), /replacement|exact new procedure/i);
  await assert.rejects(saveControlCoverageReview(f.root, { record: { ...record, predecessorRevisions: { [old.record.id]: afterCommit } } }, { preview: true }), /predecessor|historical.*procedure/i);
  const priorDecision = { ...record, id: `${record.id}-original-gap`, conclusion: "deficiency",
    rationale: "Management initially identified a possible historical operating gap; retain that original assessment and the later exact source-supported correction." };
  await save(f, priorDecision);
  record.supersedesId = priorDecision.id;
  await save(f, record);
  loaded = await loadWorkspace(f.root);
  const target = loaded.resources.find(({ id }) => id === targetId);
  const result = await assessControlCoverage(loaded, target, { programId: record.programId, start: f.coverage.startsOn, end: f.today, asOf: f.today });
  assert.equal(result.complete, true, JSON.stringify(result.issues));
  assert.ok(result.intervals.some(({ kind }) => kind === "predecessor-covered"));
  assert.ok(result.intervals.some(({ kind }) => kind === "current-control"));
  assert.equal(target.effectiveOn, sameId ? old.record.effectiveOn : f.today, "Actual initial implementation dates are preserved");
  const correctionEntry = loaded.entries.find(({ record: item }) => item.id === record.id);
  await assert.rejects(updateResource(f.root, record.type, record.id, { ...correctionEntry.record, status: "retired", statusTransition: {
    changedOn: f.today, changedByIds: ["person-example"], reason: "A historical correction must be replaced by another supported assessment, not silently removed." }
  }, { expectedRevision: contentRevision(correctionEntry.source) }), /historical deficiency|past gap/);
});

test("retirement and narrower successors cannot erase a recorded historical deficiency", async (context) => {
  const f = await fixture(context);
  const proof = await operationProof(f, { id: "evidence-gap-assessment", controlId: "control-example", sourceCommit: getGitSummary(f.root).commit, coverage: f.coverage });
  await commitWorkspaceFiles(f.root, "Retain the actual historical gap assessment");
  const record = { ...f.payload.record, id: "control-coverage-review-historical-gap", controlId: "control-example", conclusion: "deficiency", requiredFrom: null,
    sourceResourceIds: ["control-example", "commitment-example"], sourceSectionHeadings: {}, assertionEvidenceIds: [], corroboratingEvidenceIds: [proof.id],
    rationale: "The owner found an actual operating deficiency despite the nominal implementation dates. Later remediation does not establish earlier operation." };
  const saved = await save(f, record);
  const loaded = await loadWorkspace(f.root), entry = loaded.entries.find(({ record: item }) => item.id === saved.id);
  const evaluate = () => assessControlCoverage(loaded, loaded.resources.find(({ id }) => id === "control-example"), { programId: saved.programId, start: f.coverage.startsOn, end: f.today, asOf: f.today });
  assert.equal((await evaluate()).complete, false);
  await assert.rejects(updateResource(f.root, entry.record.type, saved.id, { ...saved, status: "planned" }, { expectedRevision: contentRevision(entry.source) }), /Preserve the committed temporal coverage decision/);
  assert.ok((await controlCoverageReviewIssues(loaded, { ...saved, status: "planned" })).some(({ message }) => /cannot return to planned/.test(message)), "Direct edits cannot erase an active historical conclusion either");
  await assert.rejects(updateResource(f.root, entry.record.type, saved.id, { ...saved, status: "retired", statusTransition: {
    changedOn: f.today, changedByIds: ["person-example"], reason: "Later remediation completed, but it does not change the past gap." }
  }, { expectedRevision: contentRevision(entry.source) }), /historical deficiency|past gap/);
  const nextDay = new Date(Date.parse(`${f.coverage.startsOn}T00:00:00Z`) + 86400000).toISOString().slice(0, 10);
  await assert.rejects(saveControlCoverageReview(f.root, { record: { ...record, id: "control-coverage-review-narrow-correction", supersedesId: saved.id,
    coverage: { ...f.coverage, startsOn: nextDay } } }, { preview: true }), /entire superseded interval/);
  assert.equal((await evaluate()).complete, false);
  const bytes = await readFile(entry.path, "utf8");
  await rm(entry.path);
  const deleted = await validateWorkspace(f.root);
  assert.ok(deleted.diagnostics.some(({ code, message }) => code === "deleted-finalized-record" && message.includes(saved.id)), "Manual deletion cannot erase the finalized historical deficiency");
  await writeFile(entry.path, bytes);
  const draft = await save(f, { ...record, id: "control-coverage-review-unfinished-draft", status: "planned" });
  const draftEntry = (await loadWorkspace(f.root)).entries.find(({ record: item }) => item.id === draft.id);
  await deleteResource(f.root, draft.type, draft.id, { expectedRevision: contentRevision(draftEntry.source) });
  const removedDraft = await validateWorkspace(f.root);
  assert.equal(removedDraft.ok, true, "Draft-only history does not create a finalized decision that must be retained");
});

test("segmented predecessor artifacts cover their own intervals and cannot conceal a date gap", async (context) => {
  const f = await fixture(context);
  let loaded = await loadWorkspace(f.root);
  const old = loaded.entries.find(({ record }) => record.id === "control-example");
  const middle = new Date(Date.parse(`${f.coverage.startsOn}T00:00:00Z`) + 3 * 86400000).toISOString().slice(0, 10);
  const priorDay = new Date(Date.parse(`${middle}T00:00:00Z`) - 86400000).toISOString().slice(0, 10);
  const second = { ...old.record, id: "control-intermediate-operation", code: "INTERMEDIATE-01", title: "Intermediate operating procedure", effectiveOn: middle, procedureEffectiveOn: middle };
  await writeJson(join(f.root, "data/controls", `${second.id}.json`), second);
  await writeFile(join(f.root, "data/controls", `${second.id}.md`), await readFile(join(f.root, "data/controls/control-example.md"), "utf8"));
  await commitWorkspaceFiles(f.root, "Retain the actual intermediate implemented procedure");
  const originalCommit = getGitSummary(f.root).commit;
  for (const [record, retiredOn] of [[old.record, middle], [second, f.today]]) await writeJson(join(f.root, "data/controls", `${record.id}.json`), { ...record, status: "retired", retiredOn,
    statusTransition: { changedOn: retiredOn, changedByIds: ["person-example"], reason: "The next actually operating procedure replaces this scoped interval." } });
  await commitWorkspaceFiles(f.root, "Preserve the exact actual predecessor cutovers");
  const replacementCommit = getGitSummary(f.root).commit;
  const first = await operationProof(f, { id: "evidence-first-operation", controlId: old.record.id, sourceCommit: originalCommit,
    coverage: { kind: "range", startsOn: f.coverage.startsOn, endsOn: priorDay } });
  first.collectedOn = middle; first.verifiedOn = middle; first.generatedAt = `${middle}T00:00:00Z`;
  await writeJson(join(f.root, "data/evidence", first.id, "evidence.json"), first);
  const next = await operationProof(f, { id: "evidence-intermediate-operation", controlId: second.id, sourceCommit: originalCommit,
    coverage: { kind: "range", startsOn: middle, endsOn: f.coverage.endsOn } });
  const replacement = await operationProof(f, { id: "evidence-final-operation", controlId: f.addedControlId, sourceCommit: replacementCommit, coverage: { kind: "as-of", on: f.today } });
  await commitWorkspaceFiles(f.root, "Retain each actual interval export and its original collection date");
  const record = { ...f.payload.record, id: "control-coverage-review-segmented-operation", conclusion: "predecessor-covered", requiredFrom: null,
    sourceResourceIds: [f.addedControlId, "commitment-example"], sourceSectionHeadings: {}, assertionEvidenceIds: [],
    predecessorControlIds: [old.record.id, second.id], predecessorRevisions: { [old.record.id]: originalCommit, [second.id]: originalCommit },
    corroboratingEvidenceIds: [first.id, next.id], replacementEvidenceIds: [replacement.id] };
  await save(f, record);
  loaded = await loadWorkspace(f.root);
  const secondEntry = loaded.entries.find(({ record: item }) => item.id === second.id);
  const missingDay = new Date(Date.parse(`${middle}T00:00:00Z`) + 86400000).toISOString().slice(0, 10);
  await writeJson(secondEntry.path, { ...secondEntry.record, effectiveOn: missingDay, procedureEffectiveOn: missingDay, status: "implemented" });
  await commitWorkspaceFiles(f.root, "Record the independently discovered missing operating day");
  const gapCommit = getGitSummary(f.root).commit;
  next.sourceCommit = gapCommit;
  await writeJson(join(f.root, "data/evidence", next.id, "evidence.json"), next);
  await commitWorkspaceFiles(f.root, "Retain corrected source capture showing the date gap");
  await assert.rejects(saveControlCoverageReview(f.root, { record: { ...record, id: "control-coverage-review-segmented-gap-correction", supersedesId: record.id, predecessorRevisions: { ...record.predecessorRevisions, [second.id]: gapCommit } } }, { preview: true }), /complete claimed interval|gaps/);
});

test("a later native correction cannot erase the deficiency known at an earlier assessment date", async (context) => {
  const f = await fixture(context);
  const day = (offset) => new Date(Date.parse(`${f.coverage.startsOn}T00:00:00Z`) + offset * 86400000).toISOString().slice(0, 10);
  const coverage = { kind: "range", startsOn: day(0), endsOn: day(1) };
  const proof = await operationProof(f, { id: "evidence-original-deficiency", controlId: "control-example", sourceCommit: getGitSummary(f.root).commit, coverage });
  proof.collectedOn = day(2); proof.verifiedOn = day(2); proof.generatedAt = `${day(2)}T00:00:00Z`;
  await writeJson(join(f.root, "data/evidence", proof.id, "evidence.json"), proof);
  await commitWorkspaceFiles(f.root, "Retain the original dated deficiency assessment proof");
  const original = { ...f.payload.record, id: "control-coverage-review-first-deficiency", controlId: "control-example", coverage,
    conclusion: "deficiency", requiredFrom: null, sourceResourceIds: ["control-example", "commitment-example"], sourceSectionHeadings: {},
    assertionEvidenceIds: [], corroboratingEvidenceIds: [proof.id], reviewedOn: day(2), discoveredOn: day(2),
    rationale: "Management identified a real historical operating gap despite the nominal implementation date." };
  await save(f, original);
  await save(f, { ...original, id: "control-coverage-review-later-deficiency", supersedesId: original.id,
    reviewedOn: f.today, discoveredOn: f.today, rationale: "The later review adds detail while retaining the same historical gap." });
  const loaded = await loadWorkspace(f.root);
  const result = await assessControlCoverage(loaded, loaded.resources.find(({ id }) => id === "control-example"), {
    programId: original.programId, start: coverage.startsOn, end: day(3), asOf: day(3)
  });
  assert.equal(result.complete, false);
  assert.deepEqual(result.decisions.map(({ resourceId }) => resourceId), [original.id], "The original actual review remains authoritative until its successor's actual review date");
});
