import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { access, mkdir, mkdtemp, readFile, symlink, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { performance } from "node:perf_hooks";
import test from "node:test";
import { promisify } from "node:util";
import {
  createObligationEvent,
  createResource,
  createResources,
  applyResourceBatch,
  generateEvidencePacket,
  getGitSummary,
  loadModel,
  loadWorkspace,
  migrateModel,
  prepareEvidencePacket,
  saveAuditPopulation,
  scaffoldAuditPopulationCorrection,
  serveWorkspace,
  updateResource,
  validateWorkspace,
  writeEvidencePacket
} from "../src/index.js";
import { runCli } from "../src/cli.js";
import { serializeWorkspaceMutation } from "../src/mutation.js";
import { collectTimings } from "../src/timing.js";
import { makeComprehensiveWorkspace } from "./fixtures.js";
import { executeCli, initializeGitWorkspace, makeWorkspace } from "./helpers.js";

test("exports approval and activation facts for governed Audit Documents", async (context) => {
  const root = await mkdtemp(join(tmpdir(), "filegrc-document-lifecycle-packet-"));
  context.after(() => import("node:fs/promises").then(({ rm }) => rm(root, { recursive: true, force: true })));
  await makeComprehensiveWorkspace(root, "5");
  const loaded = await loadWorkspace(root);
  const audit = loaded.resources.find(({ type }) => type === "audit");
  const source = loaded.resources.find(({ type }) => type === "document");
  const proofControl = loaded.resources.find(({ id }) => id === audit.controlIds[0]);
  const unrelatedControl = { ...proofControl, id: "control-provenance-only", title: "Unrelated control" };
  const evidence = loaded.resources.find(({ type }) => type === "evidence");
  const outsideControl = { ...proofControl, id: "control-outside-audit", title: "Outside the audit" };
  const outsideEvidence = {
    ...evidence,
    id: "evidence-outside-audit",
    controlIds: [outsideControl.id],
    sourceResourceIds: [source.id]
  };
  delete outsideEvidence.auditIds;
  const document = {
    ...source,
    title: "Accepted engagement terms",
    documentKind: "soc2-engagement-terms",
    workflowScope: "engagement",
    controlIds: [unrelatedControl.id]
  };
  delete document.programRole;
  await writeFile(join(root, "data/controls/control-provenance-only.md"), "# Unrelated control\n\nThis procedure is separate from the evidence under review.\n");
  await writeFile(join(root, "data/controls/control-outside-audit.md"), "# Outside the audit\n\nThis control is outside the selected scope.\n");
  await applyResourceBatch(root, {
    create: [unrelatedControl, outsideControl, outsideEvidence],
    update: [
      document,
      { ...audit, controlIds: [...audit.controlIds, unrelatedControl.id], engagementTermsDocumentId: document.id },
      { ...evidence, controlIds: [proofControl.id], sourceResourceIds: [document.id] }
    ],
    validateWholeWorkspace: true
  });
  const packet = await prepareEvidencePacket(root, { auditId: audit.id });
  assert.equal(packet.summary.documents, 1);
  const artifact = packet.evidence.find(({ id }) => id === evidence.id);
  assert.deepEqual(artifact.sourceResourceIds, [document.id]);
  assert.deepEqual(artifact.controlIds, [proofControl.id]);
  assert.ok(!packet.evidence.some(({ id }) => id === outsideEvidence.id));
  assert.ok(packet.controlCoverage.find(({ id }) => id === proofControl.id).evidenceIds.includes(evidence.id));
  assert.ok(!packet.controlCoverage.find(({ id }) => id === unrelatedControl.id).evidenceIds.includes(evidence.id));
  assert.deepEqual(packet.documentLifecycles[0].roles, ["Engagement Terms"]);
  assert.equal(packet.documentLifecycles[0].approvedOn, document.approvedOn);
  assert.equal(packet.documentLifecycles[0].activatedOn, document.activatedOn);
  assert.deepEqual(packet.documentLifecycles[0].approvedContentRevisions, document.approvedContentRevisions);
  assert.deepEqual(packet.documentLifecycles[0].activatedContentRevisions, document.activatedContentRevisions);
  packet.gaps.push(
    { code: "unverified-evidence", severity: "error", message: "Record the actual reviewer.", resourceId: evidence.id },
    { code: "late-event-completion", severity: "error", message: "The action was completed after the cutoff. Record and resolve the timeliness exception.", resourceId: evidence.id }
  );
  const result = await writeEvidencePacket(root, packet, { output: ".filegrc/document-lifecycle-packet", pdf: true });
  assert.ok(result.files.includes("document-lifecycle-index.csv"));
  assert.ok(result.files.includes("RETRIEVAL.md"));
  const manifest = JSON.parse(await readFile(join(result.output, "manifest.json"), "utf8"));
  assert.equal(manifest.readiness.status, packet.readiness.status);
  const privateCodes = ["dirty-workspace", "uncommitted-workspace"];
  assert.ok(packet.gaps.some(({ code }) => privateCodes.includes(code)));
  assert.equal(manifest.gaps.some(({ code }) => privateCodes.includes(code)), false);
  assert.deepEqual(manifest.gaps, manifest.coverageNotes);
  assert.ok(packet.gaps.some(({ code }) => code.startsWith("management-")));
  assert.ok(manifest.coverageNotes.every(({ code }) => !code.startsWith("management-")));
  assert.ok(manifest.coverageNotes.every(({ code }) => code !== "unverified-evidence"));
  assert.equal(manifest.coverageNotes.find(({ code }) => code === "late-event-completion").message, "The action was completed after the cutoff.");
  assert.equal(Object.hasOwn(manifest, "managementPreparation"), false);
  const brief = await readFile(join(result.output, "FIELDWORK-BRIEF.md"), "utf8");
  assert.doesNotMatch(brief, /errors and .*warnings|Commit or discard workspace changes/);

  assert.equal((await readFile(join(result.output, "packet.pdf"))).subarray(0, 8).toString(), "%PDF-1.7");
  assert.match(await readFile(join(result.output, "SHA256SUMS"), "utf8"), /  packet\.pdf$/m);
  const csv = await readFile(join(result.output, "document-lifecycle-index.csv"), "utf8");
  assert.match(csv, /Accepted engagement terms/);
  assert.match(csv, /person-independent-approver-example/);
  assert.match(csv, /person-example/);
  const html = await readFile(join(result.output, "index.html"), "utf8");
  assert.match(html, /Document lifecycle/);
  const overview = await readFile(join(result.output, "AUDIT-OVERVIEW.md"), "utf8");
  assert.match(overview, /Production application/);
  assert.match(overview, /Dated records and linked evidence/);
  const controls = await readFile(join(result.output, "CONTROL-NARRATIVE.md"), "utf8");
  assert.match(controls, /Quarterly access review/);
  assert.match(controls, /Operating activity|Control statement/);
  assert.match(html, /Download Document lifecycle index CSV/);
});

const executeProcess = promisify(execFile);
const execute = (executable, args, options) => executable === process.execPath
  ? executeCli(runCli, executable, args)
  : executeProcess(executable, args, options);

test("imports a batch, embeds an exact screenshot and exports a frozen-row CLI supplement", async (context) => {
  const root = await mkdtemp(join(tmpdir(), "filegrc-fieldwork-delivery-"));
  context.after(() => import("node:fs/promises").then(({ rm }) => rm(root, { recursive: true, force: true })));
  await makeComprehensiveWorkspace(root, "13");
  for (const [collection, id] of [["documents", "document-example"], ["policies", "policy-example"], ["training", "training-example"]]) {
    const path = join(root, "data", collection, `${id}.json`);
    const record = JSON.parse(await readFile(path, "utf8"));
    record.status = "approved";
    for (const field of ["effectiveOn", "activatedOn", "activatedByIds", "activationBasis", "activationRevision", "activatedContentRevisions"]) delete record[field];
    await writeFile(path, JSON.stringify(record));
  }
  await initializeGitWorkspace(root);
  const { resources } = await loadWorkspace(root);
  const audit = resources.find(({ type }) => type === "audit");
  const request = resources.find(({ type }) => type === "audit-request");
  const original = resources.find(({ type }) => type === "evidence");
  const record = { ...original, id: "evidence-fieldwork-proof", sourceKind: "component", artifactKind: "system-export", auditIds: [audit.id] };
  delete record.filePaths;
  delete record.externalReference;
  const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGP4z8DQAAAEgQGALFXOsAAAAABJRU5ErkJggg==", "base64");
  const selected = join(root, "selected.png");
  const other = join(root, "other.png");
  await writeFile(selected, png);
  await writeFile(other, png);
  const inputs = join(root, "import.json");
  const cli = fileURLToPath(new URL("../bin/filegrc.js", import.meta.url));
  const run = (...args) => execute(process.execPath, [cli, ...args, "--root", root]);
  const valid = { record, files: [selected, other] };
  await writeFile(inputs, JSON.stringify([valid, { record: { ...record, id: "evidence-fieldwork-invalid", status: "unsupported" }, files: [other] }]));
  await assert.rejects(run("import-evidence", inputs), /invalid/i);
  await assert.rejects(access(join(root, "data/evidence/evidence-fieldwork-proof/selected.png")), { code: "ENOENT" });

  await writeFile(inputs, JSON.stringify([valid]));
  await run("import-evidence", inputs);
  await applyResourceBatch(root, { update: [{ ...request, evidenceIds: [record.id] }] });
  const csv = Buffer.from('id,title,date\r\nrow-one,"A, B",2026-05-01\r\nrow-two,C,2026-08-01\r\n');
  const source = join(root, "export.csv");
  await writeFile(source, csv);
  const companion = join(root, "companion.csv");
  await writeFile(companion, csv);
  const populationEvidence = { ...original, id: "evidence-test-population", populationCount: 2,
    populationFilePath: "evidence/evidence-test-population/export.csv",
    generatedAt: "2026-07-01T12:00:00Z", collectedOn: "2026-07-01", verifiedOn: "2026-07-01", auditIds: [audit.id] };
  await writeFile(inputs, JSON.stringify([{ record: populationEvidence, files: [source, companion] }]));
  await run("import-evidence", inputs);
  await createResource(root, {
    id: "audit-population-test", type: "audit-population", title: "Frozen workforce log",
    auditId: audit.id, status: "reconciled", populationKind: "workforce-changes", coverage: audit.coverage,
    sourceComponentId: original.sourceComponentId, sourceEvidenceId: populationEvidence.id,
    ownerIds: audit.ownerIds, controlIds: request.controlIds, reconciledByIds: audit.ownerIds,
    reconciledOn: "2026-07-01", conclusion: "complete"
  });
  const check = await validateWorkspace(root, { auditId: audit.id });
  assert.deepEqual(check.diagnostics.filter(({ severity }) => severity === "error"), []);
  const frozen = ".filegrc/fieldwork-test";
  const packet = await generateEvidencePacket(root, {
    auditId: audit.id, output: frozen, fieldwork: true, pdf: true,
    screenshotPaths: ["evidence/evidence-fieldwork-proof/selected.png"]
  });
  const pdf = (await readFile(join(packet.output, "packet.pdf"))).toString("latin1");
  assert.equal([...pdf.matchAll(/\/Subtype \/Image/g)].length, 1);
  assert.match(pdf, /\/Subtype \/Link.*\/URI \(population-index\.csv\)/);
  assert.match(pdf, /\/URI \(attachments\/evidence\/evidence-test-population\/export\.csv\)/);
  assert.match(pdf, /\/URI \(attachments\/evidence\/evidence-fieldwork-proof\/selected\.png\)/);
  assert.match(await readFile(join(packet.output, "FIELDWORK-BRIEF.md"), "utf8"), /Frozen workforce log/);
  assert.ok(packet.packet.controlCoverage.filter(({ id }) => request.controlIds.includes(id))
    .every(({ evidenceIds }) => evidenceIds.includes(record.id) && evidenceIds.includes(populationEvidence.id)));
  const representationGap = ({ code }) => /management-representation|managementRepresentationDocumentId/.test(code);
  assert.equal(packet.packet.gaps.some(representationGap), false);
  const closing = await prepareEvidencePacket(root, { auditId: audit.id });
  assert.equal(closing.gaps.some(representationGap), true);
  const manifest = await readFile(join(packet.output, "manifest.json"));
  const checksums = await readFile(join(packet.output, "SHA256SUMS"));
  const hash = (bytes) => createHash("sha256").update(bytes).digest("hex");
  const selection = join(root, "selection.json");
  const payload = {
    allowDraftPacket: true, packet: frozen, manifestSha256: hash(manifest), checksumsSha256: hash(checksums),
    response: "The selected row has approved evidence.", samples: [{
      populationId: "audit-population-test", attachment: "export.csv", key: "id", dateKey: "date", rowId: "row-one", evidenceIds: [record.id]
    }]
  };
  await writeFile(selection, JSON.stringify(payload));
  const result = JSON.parse((await run("audit-supplement", request.id, selection)).stdout);
  const supplement = JSON.parse(await readFile(join(root, result.output, "manifest.json")));
  assert.deepEqual(supplement.samples.map(({ row }) => row), [{ id: "row-one", title: "A, B", date: "2026-05-01" }]);
  assert.equal(JSON.parse((await run("audit-supplement", request.id, selection)).stdout).output, result.output);
  payload.samples[0].attachment = "companion.csv";
  await writeFile(selection, JSON.stringify(payload));
  await assert.rejects(run("audit-supplement", request.id, selection), /frozen population rows attachment/);
  payload.samples[0].attachment = "export.csv";
  payload.samples[0].rowId = "row-two";
  await writeFile(selection, JSON.stringify(payload));
  await assert.rejects(run("audit-supplement", request.id, selection), /falls outside/);
  payload.samples[0].rowId = "row-one";
  await writeFile(selection, JSON.stringify(payload));
  await writeFile(join(root, frozen, "attachments/evidence/evidence-test-population/export.csv"), "Changed after the packet was frozen");
  await assert.rejects(run("audit-supplement", request.id, selection), /failed its checksum/);
});

test("accepts distinct query keys within a Type 2 population family", async (context) => {
  const root = await mkdtemp(join(tmpdir(), "filegrc-split-population-"));
  context.after(() => import("node:fs/promises").then(({ rm }) => rm(root, { recursive: true, force: true })));
  await makeComprehensiveWorkspace(root, "13");
  const { resources } = await loadWorkspace(root);
  const audit = resources.find(({ type }) => type === "audit");
  const base = {
    type: "audit-population", populationKind: "production-changes", status: "planned",
    auditId: audit.id, ownerIds: audit.ownerIds, coverage: audit.coverage
  };
  await createResources(root, [
    { ...base, id: "audit-population-app", title: "Application changes", populationKey: "application-rollouts" },
    { ...base, id: "audit-population-infra", title: "Infrastructure changes", populationKey: "infrastructure-applies" }
  ]);
  await assert.rejects(createResource(root, {
    ...base, id: "audit-population-copy", title: "Duplicate", populationKey: "application-rollouts"
  }), /multiple current .* populations/);
  await assert.rejects(createResource(root, {
    ...base, id: "audit-population-invalid", title: "Invalid", populationKey: 12
  }), /populationKey.*string/);
});

test("keeps superseded test populations visible and blocks reliance on stale tests", async (context) => {
  const root = await mkdtemp(join(tmpdir(), "filegrc-corrected-test-population-"));
  context.after(() => import("node:fs/promises").then(({ rm }) => rm(root, { recursive: true, force: true })));
  await makeWorkspace(root);
  while (Number((await loadWorkspace(root)).workspace.dataModelVersion) < 9) {
    await migrateModel(root);
  }
  await executeProcess("git", ["init", "--initial-branch=main"], { cwd: root });
  await executeProcess("git", ["config", "user.name", "Test User"], { cwd: root });
  await executeProcess("git", ["config", "user.email", "test@example.test"], { cwd: root });
  await executeProcess("git", ["add", "."], { cwd: root });
  await executeProcess("git", ["commit", "-m", "Create model v9 workspace"], { cwd: root });
  await createResources(root, [
    {
      id: "framework-security",
      type: "framework",
      title: "Security criteria",
      status: "active",
      version: "1"
    },
    {
      id: "requirement-security",
      type: "requirement",
      title: "Security requirement",
      frameworkId: "framework-security",
      reference: "SEC1"
    },
    {
      id: "system-audit-source",
      type: "system",
      title: "Audit source",
      status: "active",
      purpose: "Provide the scoped service used for the audit test.",
      servicesProvided: ["Audit population source"],
      boundary: "The test audit source system.",
      criticality: "high",
      ownerIds: ["person-owner"]
    },
    {
      id: "component-audit-source",
      type: "component",
      title: "Audit source component",
      status: "planned",
      componentKind: "service",
      description: "Authoritative source for the audit population export.",
      evidenceSourceKinds: ["population-export"],
      evidenceOwnerIds: ["person-owner"],
      ownerIds: ["person-owner"]
    },
    {
      id: "control-access-review",
      type: "control",
      title: "Access review",
      status: "planned",
      statement: "Management reviews access.",
      ownerIds: ["person-owner"],
      requirementIds: ["requirement-security"],
      code: "ACC-01",
      activity: "Review access.",
      operationMode: "manual",
      operationPattern: "scheduled",
      systemIds: ["system-audit-source"]
    },
    {
      id: "audit-type-2-correction",
      type: "audit",
      title: "Type 2 correction test",
      status: "planned",
      auditKind: "soc-2-type-2",
      programId: "program-test-soc-2-program",
      frameworkIds: ["framework-security"],
      requirementIds: ["requirement-security"],
      controlIds: ["control-access-review"],
      systemIds: ["system-audit-source"],
      scope: "Production service",
      ownerIds: ["person-owner"],
      coverage: { kind: "range", startsOn: "2026-01-01", endsOn: "2026-06-30" }
    },
    {
      id: "evidence-original-population",
      type: "evidence",
      title: "Original population export",
      status: "verified",
      artifactKind: "population-export",
      sourceKind: "component",
      sourceDescription: "Original export",
      collectedOn: "2026-07-01",
      generatedAt: "2026-07-01T12:00:00Z",
      timezone: "UTC",
      queryDescription: "All access reviews in the period.",
      populationCount: 1,
      completenessValidation: "Reconciled to the source total.",
      accuracyValidation: "Checked the item to the source.",
      collectorIds: ["person-owner"],
      verifierIds: ["person-approver"],
      verifiedOn: "2026-07-01",
      classificationId: "internal",
      coverage: { kind: "range", startsOn: "2026-01-01", endsOn: "2026-06-30" },
      sourceComponentId: "component-audit-source",
      auditIds: ["audit-type-2-correction"],
      controlIds: ["control-access-review"]
    },
    {
      id: "audit-population-original",
      type: "audit-population",
      title: "Original access-review population",
      status: "reconciled",
      auditId: "audit-type-2-correction",
      populationKind: "access-review-population",
      controlIds: ["control-access-review"],
      sourceComponentId: "component-audit-source",
      sourceEvidenceId: "evidence-original-population",
      reconciledByIds: ["person-owner"],
      reconciledOn: "2026-07-01",
      conclusion: "complete",
      ownerIds: ["person-owner"],
      coverage: { kind: "range", startsOn: "2026-01-01", endsOn: "2026-06-30" }
    },
    {
      id: "control-test-access-review",
      type: "control-test",
      title: "Access review control test",
      status: "complete",
      controlId: "control-access-review",
      testKinds: ["operating-effectiveness"],
      performedBy: "management",
      auditId: "audit-type-2-correction",
      testerIds: ["person-owner"],
      sampleSize: 1,
      populationId: "audit-population-original",
      sampleEvidenceIds: ["evidence-original-population"],
      evidenceIds: ["evidence-original-population"],
      exceptionCount: 0,
      reviewerIds: ["person-approver"],
      reviewedOn: "2026-07-02",
      completedOn: "2026-07-02",
      outcome: "passed",
      coverage: { kind: "range", startsOn: "2026-01-01", endsOn: "2026-06-30" }
    },
    {
      id: "obligation-remove-access",
      type: "obligation",
      title: "Remove access",
      status: "active",
      activityType: "access-removal",
      scheduleMode: "rule",
      ruleIds: ["obligation-rule-remove-access"],
      activeRuleId: "obligation-rule-remove-access",
      ownerIds: ["person-owner"],
      controlIds: ["control-access-review"]
    },
    {
      id: "obligation-rule-remove-access",
      type: "obligation-rule",
      title: "Access removal rule",
      status: "active",
      obligationId: "obligation-remove-access",
      activityDefinitionVersion: "1",
      recurrence: { mode: "event", eventType: "person-ended" },
      window: { precision: "timestamp", startsAfter: 0, dueAfter: 4 },
      rationale: "Remove access within four hours.",
      approvedByIds: ["person-owner"],
      approvedOn: "2026-01-01",
      effectiveAt: "2026-01-01T00:00:00Z",
      timezone: "UTC"
    },
    {
      id: "obligation-event-person-ended",
      type: "obligation-event",
      title: "Worker departure",
      status: "complete",
      eventType: "person-ended",
      riskLevel: "normal",
      occurredOn: "2026-06-01",
      occurredAt: "2026-06-01T08:00:00Z",
      completedOn: "2026-06-01",
      ownerIds: ["person-owner"],
      obligationIds: ["obligation-remove-access"],
      subjectResourceIds: ["person-owner"]
    },
    {
      id: "action-item-remove-access",
      type: "action-item",
      title: "Remove access",
      status: "done",
      assigneeIds: ["person-owner"],
      sourceResourceId: "obligation-event-person-ended",
      obligationId: "obligation-remove-access",
      obligationRuleId: "obligation-rule-remove-access",
      completionResourceIds: ["evidence-original-population"],
      completionWindow: {
        precision: "timestamp",
        startsAt: "2026-06-01T08:00:00Z",
        dueAt: "2026-06-01T12:00:00Z",
        overdueAt: "2026-06-01T12:00:00Z",
        timezone: "UTC"
      },
      completedOn: "2026-06-01"
    }
  ]);
  const correction = await scaffoldAuditPopulationCorrection(root, {
    populationId: "audit-population-original",
    asOf: "2026-07-03"
  });
  assert.deepEqual(correction.affectedControlTests.map(({ id }) => id), ["control-test-access-review"]);
  await saveAuditPopulation(root, {
    record: correction.record,
    expectedRevision: correction.revision
  });
  const packet = await prepareEvidencePacket(root, { auditId: "audit-type-2-correction" });
  assert.equal(packet.populations.some(({ id, status }) => id === "audit-population-original" && status === "superseded"), true);
  const testSummary = packet.controlCoverage[0].tests.find(({ id }) => id === "control-test-access-review");
  assert.equal(testSummary.populationStatus, "superseded");
  assert.equal(testSummary.replacementPopulationId, correction.record.id);
  assert.equal(packet.gaps.some(({ code, resourceId }) => code === "superseded-test-population" && resourceId === testSummary.id), true);
  assert.equal(packet.gaps.some(({ code, resourceId }) => code === "event-completion-time-missing" && resourceId === "action-item-remove-access"), true);
});

test("waits for workspace writes before generating a packet", async (context) => {
  const root = await mkdtemp(join(tmpdir(), "filegrc-serialized-packet-"));
  context.after(() => import("node:fs/promises").then(({ rm }) => rm(root, { recursive: true, force: true })));
  await makeWorkspace(root);
  let release;
  let started;
  const entered = new Promise((resolve) => { started = resolve; });
  const blocker = serializeWorkspaceMutation(root, async () => {
    started();
    await new Promise((resolve) => { release = resolve; });
  });
  await entered;
  let settled = false;
  const generated = generateEvidencePacket(root, {
    start: "2026-01-01",
    end: "2026-01-31",
    output: ".filegrc/serialized-packet"
  }).finally(() => { settled = true; });
  await new Promise((resolve) => setTimeout(resolve, 100));
  assert.equal(settled, false);
  release();
  await blocker;
  const result = await generated;
  assert.equal(result.packet.period.start, "2026-01-01");
  await access(join(result.output, "manifest.json"));
});

test("derives complementary controls from their related controls", async (context) => {
  const root = await mkdtemp(join(tmpdir(), "filegrc-complementary-controls-"));
  context.after(() => import("node:fs/promises").then(({ rm }) => rm(root, { recursive: true, force: true })));
  await makeWorkspace(root);
  await createResources(root, [
    {
      id: "framework-security",
      type: "framework",
      title: "Security criteria",
      status: "active",
      version: "1"
    },
    {
      id: "requirement-security",
      type: "requirement",
      title: "Security requirement",
      frameworkId: "framework-security",
      reference: "SEC1",
      applicability: "applicable"
    },
    {
      id: "system-service",
      type: "system",
      title: "Customer service",
      status: "active",
      criticality: "high",
      ownerIds: ["person-owner"],
    },
    {
      id: "control-customer-access",
      type: "control",
      title: "Customer access administration",
      status: "planned",
      statement: "The service restricts customer administration to authorized users.",
      ownerIds: ["person-owner"],
      requirementIds: ["requirement-security"],
      activity: "Restrict customer administration.",
      operationMode: "automated",
      operationPattern: "continuous"
    },
    {
      id: "complementary-control-customer-admin",
      type: "complementary-control",
      title: "Customer administrator access",
      status: "active",
      responsibleParty: "user-entity",
      statement: "Customers authorize and remove their administrators.",
      systemIds: ["system-service"],
      relatedControlIds: ["control-customer-access"]
    }
  ]);

  const packet = await prepareEvidencePacket(root, {
    start: "2026-01-01",
    end: "2026-01-31",
    generatedAt: "2026-02-01T00:00:00Z"
  });

  assert.equal(Object.hasOwn(packet.summary, "documents"), false);
  assert.equal(Object.hasOwn(packet, "documentLifecycles"), false);
  assert.equal(packet.records.some(({ id }) => id === "complementary-control-customer-admin"), true);
});

test("builds an auditor packet from dated records, obligation coverage, policies, and evidence", async (context) => {
  const root = await mkdtemp(join(tmpdir(), "filegrc-evidence-packet-"));
  context.after(() => import("node:fs/promises").then(({ rm }) => rm(root, { recursive: true, force: true })));
  await makeWorkspace(root);
  await git(root, ["init"]);
  await git(root, ["config", "user.name", "Test User"]);
  await git(root, ["config", "user.email", "test@example.test"]);
  await git(root, ["add", "."]);
  await git(root, ["commit", "-m", "Create packet workspace"]);
  const sourceCommit = getGitSummary(root).commit;
  await createResource(root, {
    id: "evidence-risk-assessment-support",
    type: "evidence",
    title: "Risk assessment support",
    status: "verified",
    artifactKind: "business-record",
    sourceKind: "authored-record",
    sourceDescription: "Risk assessment inputs",
    collectedOn: "2026-01-10",
    collectorIds: ["person-owner"],
    verifierIds: ["person-approver"],
    verifiedOn: "2026-01-10",
    classificationId: "internal"
  }, {
    content: { content: "# Risk assessment support\n\nInputs and review notes for the annual assessment." }
  });
  await createResource(root, {
    id: "policy-risk-governance",
    type: "policy",
    title: "Risk governance policy",
    status: "active",
    ownerIds: ["person-owner"],
    approverIds: ["person-approver"],
    approvedOn: "2025-12-20",
    effectiveOn: "2026-01-01"
  }, {
    content: {
      content: "# Risk governance policy\n\nMeet quarterly and retain evidence."
    }
  });
  await createResources(root, [
    {
      id: "framework-test-security",
      type: "framework",
      title: "Test security criteria",
      status: "active",
      version: "1"
    },
    {
      id: "requirement-test-security",
      type: "requirement",
      title: "Test security requirement",
      frameworkId: "framework-test-security",
      reference: "TEST1",
      applicability: "applicable",
      tags: ["security"]
    },
    {
      id: "requirement-test-description",
      type: "requirement",
      title: "Test description criterion",
      frameworkId: "framework-test-security",
      reference: "DC1",
      applicability: "applicable",
      tags: ["description-criteria"]
    },
    {
      id: "system-customer-service",
      type: "system",
      title: "Customer service",
      status: "active",
      criticality: "high",
      ownerIds: ["person-owner"],
      description: "Production customer service boundary.",
      classificationId: "confidential",
      evidenceSourceKinds: ["risk-management"],
      evidenceOwnerIds: ["person-owner"]
    },
    {
      id: "commitment-protect-service",
      type: "commitment",
      title: "Protect the customer service",
      status: "active",
      commitmentKind: "system-requirement",
      statement: "Protect the service and its information.",
      ownerIds: ["person-owner"],
      systemIds: ["system-customer-service"],
      requirementIds: ["requirement-test-security"],
      controlIds: ["control-quarterly-risk-review"],
      effectiveOn: "2026-01-01"
    },
    {
      id: "control-quarterly-risk-review",
      type: "control",
      title: "Quarterly risk review",
      status: "partially-implemented",
      statement: "Management reviews service risk quarterly.",
      ownerIds: ["person-owner"],
      requirementIds: ["requirement-test-security"],
      code: "RSK-01",
      activity: "Review service risks, decisions, and follow-up work.",
      operationMode: "manual",
      operationPattern: "scheduled",
      systemIds: ["system-customer-service"],
      evidenceSourceIds: ["system-customer-service"],
      policyIds: ["policy-risk-governance"],
      effectiveOn: "2026-01-01"
    },
    {
      id: "risk-service-availability",
      type: "risk",
      title: "Service availability risk",
      status: "open",
      description: "Governance work could miss material service risks.",
      ownerIds: ["person-owner"],
      categories: ["availability"],
      response: "mitigate",
      inherentRating: {
        likelihood: "possible",
        impact: "high",
        rating: "high"
      },
      systemIds: ["system-customer-service"],
      controlIds: ["control-quarterly-risk-review"]
    },
    {
      id: "risk-assessment-2026",
      type: "risk-assessment",
      title: "2026 risk assessment",
      status: "complete",
      completedOn: "2026-01-10",
      assessmentKind: "system-risk",
      scope: "Customer service",
      assessorIds: ["person-owner"],
      reviewerIds: ["person-approver"],
      methodology: "Identify and assess risks to the scoped service using the approved risk method.",
      summary: "The assessment confirmed the current risks and treatments for the customer service.",
      evidenceIds: ["evidence-risk-assessment-support"],
      approvedOn: "2026-01-10",
      systemIds: ["system-customer-service"]
    }
  ]);
  await writeFile(
    join(root, "data", "systems", "system-customer-service.md"),
    "# Customer service evidence\n\nExport the complete governance review register with dates, owners, decisions, and linked follow-up work. Verify the export against the committed review records.\n",
    "utf8"
  );
  await writeFile(
    join(root, "data", "controls", "control-quarterly-risk-review.md"),
    "# Quarterly risk review procedure\n\nThe program owner prepares the current risk register, open findings, exceptions, and prior action items. The owner records decisions and assigns follow-up work, then the independent reviewer checks the completed minutes and evidence.\n",
    "utf8"
  );
  const assessmentEvidence = (await loadWorkspace(root)).resources.find(({ id }) => id === "evidence-risk-assessment-support");
  await updateResource(root, "evidence", assessmentEvidence.id, {
    ...assessmentEvidence,
    controlIds: ["control-quarterly-risk-review"],
    sourceResourceIds: ["risk-assessment-2026"]
  });
  const programWorkspace = (await loadWorkspace(root)).workspace;
  await updateResource(root, "workspace", programWorkspace.id, {
    ...programWorkspace,
    assuranceGoal: "soc-2-type-2",
    frameworkIds: ["framework-test-security"],
    requirementIds: ["requirement-test-security", "requirement-test-description"],
    controlIds: ["control-quarterly-risk-review"],
    systemIds: ["system-customer-service"],
    candidateCoverage: { kind: "range", startsOn: "2026-01-01", endsOn: "2026-03-31" },
  });
  await createResource(root, {
    id: "evidence-risk-review-export",
    type: "evidence",
    title: "Risk review evidence test capture",
    status: "verified",
    artifactKind: "configuration-export",
    sourceKind: "system",
    sourceDescription: "Governance review register",
    collectedOn: "2025-12-22",
    classificationId: "internal",
    sourceSystemId: "system-customer-service",
    controlIds: ["control-quarterly-risk-review"],
    collectorIds: ["person-owner"],
    verifierIds: ["person-approver"],
    verifiedOn: "2025-12-22"
  }, {
    content: {
      content: "# Test capture\n\nManagement exported and reviewed the governance register before the candidate period."
    }
  });
  for (const [id, title, documentKind] of [
    ["document-system-description", "System description", "soc2-system-description"],
    ["document-management-assertion", "Management assertion", "soc2-management-assertion"],
    ["document-period-completeness", "Period completeness statement", "soc2-period-completeness"],
    ["document-management-representation", "Management representation letter", "soc2-management-representation"]
  ]) {
    await createResource(root, {
      id,
      type: "document",
      title,
      status: "active",
      documentKind,
      ownerIds: ["person-owner"],
      approverIds: ["person-approver"],
      approvedOn: "2026-04-01",
      effectiveOn: "2026-04-01"
    }, {
      content: { content: managementDocumentMarkdown(title, documentKind) }
    });
  }
  await createResource(root, {
    id: "vendor-independent-cpa",
    type: "vendor",
    title: "Independent CPA firm",
    status: "active",
    category: "Professional services",
    criticality: "medium",
    ownerIds: ["person-owner"]
  });
  await createResource(root, {
    id: "audit-2026-type-2",
    type: "audit",
    title: "2026 SOC 2 Type 2",
    status: "fieldwork",
    auditKind: "soc-2-type-2",
    frameworkIds: ["framework-test-security"],
    scope: "Customer service",
    ownerIds: ["person-owner"],
    auditorVendorId: "vendor-independent-cpa",
    fieldworkStart: "2026-04-01",
    fieldworkEnd: "2026-05-15",
    coverage: { kind: "range", startsOn: "2026-01-01", endsOn: "2026-03-31" },
    systemIds: ["system-customer-service"],
    requirementIds: ["requirement-test-security", "requirement-test-description"],
    controlIds: ["control-quarterly-risk-review"],
    subserviceMethod: "not-applicable",
    complementaryControlsConclusion: "not-applicable",
    systemDescriptionDocumentId: "document-system-description",
    managementAssertionDocumentId: "document-management-assertion",
    periodCompletenessDocumentId: "document-period-completeness",
    managementRepresentationDocumentId: "document-management-representation"
  });
  await createResource(root, {
    id: "obligation-quarterly-risk-meeting",
    type: "obligation",
    title: "Quarterly risk meeting",
    status: "active",
    activityType: "remediation",
    recurrence: {
      mode: "calendar",
      unit: "month",
      interval: 3,
      anchorDate: "2026-01-01"
    },
    ownerIds: ["person-owner"],
    policyIds: ["policy-risk-governance"],
    controlIds: ["control-quarterly-risk-review"],
    startsOn: "2026-01-01"
  });
  const programControl = (await loadWorkspace(root)).resources.find(({ id }) => id === "control-quarterly-risk-review");
  await updateResource(root, "control", programControl.id, {
    ...programControl,
    status: "implemented"
  });
  await mkdir(join(root, "data", "evidence", "evidence-q1-risk-review"), { recursive: true });
  await writeFile(join(root, "data", "evidence", "evidence-q1-risk-review", "evidence.md"), "# Q1 risk review\n\nCompleted and reviewed.\n", "utf8");
  await mkdir(join(root, "data", "evidence", "evidence-signed-management-representation"), { recursive: true });
  await writeFile(join(root, "data", "evidence", "evidence-signed-management-representation", "signed-representation.pdf"), "Fixed test attachment\n", "utf8");
  await createResource(root, {
    id: "evidence-risk-review-population",
    type: "evidence",
    title: "Risk review population",
    status: "verified",
    artifactKind: "population-export",
    sourceKind: "system",
    sourceDescription: "Governance meeting register",
    collectedOn: "2026-03-31",
    coverage: { kind: "range", startsOn: "2026-01-01", endsOn: "2026-03-31" },
    classificationId: "internal",
    generatedAt: "2026-04-01T10:00:00Z",
    timezone: "UTC",
    queryDescription: "All quarterly risk meetings scheduled from 2026-01-01 through 2026-03-31 in UTC.",
    populationCount: 1,
    completenessValidation: "Reconciled to the quarterly obligation calendar.",
    accuracyValidation: "Compared the meeting date and status to the committed meeting record.",
    sourceSystemId: "system-customer-service",
    controlIds: ["control-quarterly-risk-review"],
    collectorIds: ["person-owner"],
    verifierIds: ["person-approver"],
    verifiedOn: "2026-04-01"
  }, {
    content: { content: "# Risk review population\n\nOne required quarterly review." }
  });
  await createResource(root, {
    id: "evidence-signed-management-representation",
    type: "evidence",
    title: "Signed management representation",
    status: "verified",
    artifactKind: "signed-record",
    artifactSubtype: "signed-management-representation",
    sourceKind: "file",
    sourceDescription: "Signed management representation letter",
    collectedOn: "2026-04-01",
    classificationId: "confidential",
    filePaths: ["evidence/evidence-signed-management-representation/signed-representation.pdf"],
    auditIds: ["audit-2026-type-2"],
    sourceResourceIds: ["document-management-representation"],
    collectorIds: ["person-owner"],
    verifierIds: ["person-approver"],
    verifiedOn: "2026-04-01"
  });
  const representationDocument = (await loadWorkspace(root)).resources.find(({ id }) => id === "document-management-representation");
  await updateResource(root, "document", representationDocument.id, {
    ...representationDocument,
    evidenceIds: ["evidence-signed-management-representation"]
  });
  const signedRepresentation = (await loadWorkspace(root)).resources.find(({ id }) => id === "evidence-signed-management-representation");
  await updateResource(root, "evidence", signedRepresentation.id, {
    ...signedRepresentation,
    artifactSubtype: "unrelated-signed-record"
  });
  const wrongRepresentationPacket = await prepareEvidencePacket(root, {
    start: "2026-01-01",
    end: "2026-03-31",
    auditId: "audit-2026-type-2",
    generatedAt: "2026-04-01T12:00:00Z"
  });
  const wrongRepresentationGap = wrongRepresentationPacket.gaps.find(({ message }) => /signed-management-representation/.test(message));
  assert.equal(wrongRepresentationGap?.code, "management-fieldwork-documents-soc2-management-representation", JSON.stringify(wrongRepresentationPacket.gaps, null, 2));
  const wrongSignedRepresentation = (await loadWorkspace(root)).resources.find(({ id }) => id === signedRepresentation.id);
  await updateResource(root, "evidence", wrongSignedRepresentation.id, {
    ...wrongSignedRepresentation,
    artifactSubtype: "signed-management-representation"
  });
  await createResources(root, [
    {
      id: "audit-population-risk-review",
      type: "audit-population",
      title: "Quarterly risk review population",
      status: "reconciled",
      auditId: "audit-2026-type-2",
      populationKind: "risk-governance",
      coverage: { kind: "range", startsOn: "2026-01-01", endsOn: "2026-03-31" },
      ownerIds: ["person-owner"],
      controlIds: ["control-quarterly-risk-review"],
      sourceSystemId: "system-customer-service",
      sourceEvidenceId: "evidence-risk-review-population",
      reconciledByIds: ["person-owner"],
      reconciledOn: "2026-04-01",
      conclusion: "complete-with-exceptions",
      reconciliationSummary: "The meeting register contains a duplicate row removed by stable ID."
    },
    ...loadModel().auditReadiness.populationTemplates.map((template) => ({
      id: `audit-population-${template.kind}`,
      type: "audit-population",
      title: template.title,
      status: "not-applicable",
      auditId: "audit-2026-type-2",
      populationKind: template.kind,
      coverage: { kind: "range", startsOn: "2026-01-01", endsOn: "2026-03-31" },
      ownerIds: ["person-owner"],
      notApplicableReason: "This focused test engagement does not exercise this population."
    }))
  ]);
  await createResources(root, [
    {
      id: "action-item-q1-risk-review",
      type: "action-item",
      title: "Record Q1 risk review",
      status: "done",
      assigneeIds: ["person-owner"],
      sourceResourceId: "obligation-quarterly-risk-meeting",
      obligationId: "obligation-quarterly-risk-meeting",
      completedOn: "2026-03-20",
      evidenceIds: ["evidence-q1-risk-review"]
    },
    {
      id: "evidence-q1-risk-review",
      type: "evidence",
      title: "Q1 risk review evidence",
      status: "verified",
      artifactKind: "rendered-page",
      sourceKind: "rendered-page",
      sourceDescription: "Risk review action",
      collectedOn: "2026-03-20",
      classificationId: "internal",
      collectorIds: ["person-owner"],
      verifierIds: ["person-approver"],
      verifiedOn: "2026-03-20",
      sourceResourceIds: ["action-item-q1-risk-review"],
      controlIds: ["control-quarterly-risk-review"],
      sourceCommit,
      capture: {
        route: "#/resource/meeting/q1-risk-review",
        filters: {},
        coverage: { kind: "range", startsOn: "2026-01-01", endsOn: "2026-03-31" },
        capturedAt: "2026-03-20T12:00:00Z",
        method: "browser-screenshot"
      }
    },
    {
      id: "control-test-quarterly-risk-review",
      type: "control-test",
      title: "Q1 quarterly risk review test",
      status: "complete",
      controlId: "control-quarterly-risk-review",
      testKinds: ["operating-effectiveness"],
      performedBy: "management",
      coverage: { kind: "range", startsOn: "2026-01-01", endsOn: "2026-03-31" },
      outcome: "passed",
      auditId: "audit-2026-type-2",
      testerIds: ["person-owner"],
      sampleSize: 1,
      populationId: "audit-population-risk-review",
      sampleEvidenceIds: ["evidence-q1-risk-review"],
      evidenceIds: ["evidence-risk-review-population", "evidence-q1-risk-review"],
      exceptionCount: 0,
      reviewerIds: ["person-approver"],
      reviewedOn: "2026-04-01",
      completedOn: "2026-04-01"
    },
    {
      id: "finding-risk-review-documentation",
      type: "finding",
      title: "Risk review documentation follow-up",
      status: "closed",
      severity: "low",
      sourceResourceId: "control-test-quarterly-risk-review",
      description: "The review record needed a clearer approval note.",
      ownerIds: ["person-owner"],
      dueOn: "2026-04-01",
      resolvedOn: "2026-04-01",
      verifiedByIds: ["person-approver"],
      verifiedOn: "2026-04-01"
    },
    {
      id: "action-item-risk-review-documentation",
      type: "action-item",
      title: "Clarify risk review approval",
      status: "done",
      assigneeIds: ["person-owner"],
      sourceResourceId: "finding-risk-review-documentation",
      completedOn: "2026-04-01"
    }
  ]);
  const obligation = (await loadWorkspace(root)).resources.find(({ id }) => id === "obligation-quarterly-risk-meeting");
  await updateResource(root, "obligation", "obligation-quarterly-risk-meeting", {
    ...obligation,
    completionResourceIds: ["action-item-q1-risk-review"]
  });

  await git(root, ["add", "."]);
  await git(root, ["commit", "-m", "Create Q1 compliance records"]);
  const operatingCommit = getGitSummary(root).commit;
  const evidence = (await loadWorkspace(root)).resources.find(({ id }) => id === "evidence-q1-risk-review");
  await updateResource(root, "evidence", "evidence-q1-risk-review", {
    ...evidence,
    sourceCommit: operatingCommit
  });
  const populationEvidence = (await loadWorkspace(root)).resources.find(({ id }) => id === "evidence-risk-review-population");
  await updateResource(root, "evidence", "evidence-risk-review-population", {
    ...populationEvidence,
    sourceCommit: operatingCommit
  });
  await git(root, ["add", "."]);
  await git(root, ["commit", "-m", "Bind Q1 evidence revision"]);

  const prepareStarted = performance.now();
  const prepared = await collectTimings(() => prepareEvidencePacket(root, {
    start: "2026-01-01",
    end: "2026-03-31",
    auditId: "audit-2026-type-2",
    generatedAt: "2026-04-01T12:00:00Z"
  }));
  const prepareElapsed = performance.now() - prepareStarted;
  const packet = prepared.result;
  context.diagnostic(`packet prepare ${prepareElapsed.toFixed(1)} ms; ${timingCounts(prepared.timings)}`);
  assert.ok(prepareElapsed < 5_000, `expected packet preparation under 5 seconds, received ${prepareElapsed.toFixed(1)} ms`);
  assert.equal(prepared.timings.validation.count, 1);
  assert.equal(prepared.timings["workspace-load"].count, 1);
  assert.equal(prepared.timings["packet-data-hash"].count, 1);
  assert.equal(packet.revision.clean, true);
  assert.match(packet.revision.dataDigest, /^sha256:[a-f0-9]{64}$/);
  assert.equal(packet.summary.obligationOccurrences, 1);
  assert.equal(packet.obligations[0].status, "complete");
  assert.equal(packet.evidence[0].id, "evidence-q1-risk-review");
  assert.equal(packet.filegrcRecords.some(({ id }) => id === "action-item-q1-risk-review"), true);
  assert.equal(packet.summary.filegrcRecords, packet.filegrcRecords.length);
  assert.equal(packet.policies.some(({ id }) => id === "policy-risk-governance"), true);
  assert.equal(packet.datedRecords.some(({ id }) => id === "action-item-q1-risk-review"), true);
  assert.equal(packet.records.find(({ id }) => id === "action-item-q1-risk-review").history[0].author, "Test User");
  assert.equal(packet.records.some(({ id }) => id === "finding-risk-review-documentation"), true);
  assert.equal(packet.records.some(({ id }) => id === "action-item-risk-review-documentation"), true);
  assert.equal(packet.readiness.status, "delivery-ready", JSON.stringify(packet.gaps, null, 2));
  assert.equal(packet.controlCoverage[0].evidenceIds.includes("evidence-q1-risk-review"), true);
  assert.deepEqual(packet.controlCoverage[0].riskIds, ["risk-service-availability"]);
  assert.equal(packet.populations.length, 11);
  assert.equal(packet.populations.find(({ id }) => id === "audit-population-risk-review").reconciliationSummary, "The meeting register contains a duplicate row removed by stable ID.");
  assert.equal(packet.controlCoverage[0].tests[0].populationEvidenceId, "evidence-risk-review-population");
  assert.deepEqual(packet.gaps, []);

  await assert.rejects(
    writeEvidencePacket(root, packet, { output: "data/packet" }),
    /under \.filegrc/
  );
  const writeStarted = performance.now();
  const writeProfile = await collectTimings(() => writeEvidencePacket(root, packet, { output: ".filegrc/test-packet" }));
  const writeElapsed = performance.now() - writeStarted;
  const written = writeProfile.result;
  context.diagnostic(`packet write ${writeElapsed.toFixed(1)} ms; ${timingCounts(writeProfile.timings)}`);
  assert.ok(writeElapsed < 5_000, `expected packet writing under 5 seconds, received ${writeElapsed.toFixed(1)} ms`);
  assert.equal(writeProfile.timings.validation, undefined);
  assert.equal(writeProfile.timings["workspace-load"], undefined);
  assert.equal(writeProfile.timings["packet-data-hash"].count, 2);
  assert.equal(writeProfile.timings["packet-output-hash"].count, 1);
  const packetIndex = await readFile(join(written.output, "index.html"), "utf8");
  assert.match(packetIndex, /Quarterly risk meeting/);
  assert.match(packetIndex, /Create Q1 compliance records/);
  assert.match(packetIndex, /filegrc Evidence/);
  assert.match(packetIndex, /External Evidence/);
  const formulaPacket = structuredClone(packet);
  formulaPacket.evidence[0].title = "=HYPERLINK(\"https://example.test\",\"Open\")";
  const formulaOutput = await writeEvidencePacket(root, formulaPacket, { output: ".filegrc/formula-packet" });
  const formulaCsv = await readFile(join(formulaOutput.output, "evidence-index.csv"), "utf8");
  assert.ok(formulaCsv.includes(`"'=HYPERLINK(""https://example.test"",""Open"")"`));
  assert.match(await readFile(join(written.output, "manifest.json"), "utf8"), /evidence-q1-risk-review/);
  const controlMatrix = await readFile(join(written.output, "control-matrix.csv"), "utf8");
  assert.match(controlMatrix, /RSK-01/);
  assert.match(controlMatrix, /filegrc Evidence IDs/);
  assert.match(controlMatrix, /External Evidence IDs/);
  assert.match(controlMatrix, /evidence-risk-review-population/);
  assert.match(await readFile(join(written.output, "population-index.csv"), "utf8"), /The meeting register contains a duplicate row removed by stable ID/);
  assert.match(await readFile(join(written.output, "SHA256SUMS"), "utf8"), /control-matrix\.csv/);
  assert.match(await readFile(join(written.output, "SHA256SUMS"), "utf8"), /population-index\.csv/);
  assert.match(await readFile(join(written.output, "source-system-index.csv"), "utf8"), /Customer service/);
  assert.match(await readFile(join(written.output, "external-evidence-index.csv"), "utf8"), /Evidence ID/);
  for (const line of (await readFile(join(written.output, "SHA256SUMS"), "utf8")).trim().split("\n")) {
    const [expected, relativePath] = line.split("  ", 2);
    const actual = createHash("sha256").update(await readFile(join(written.output, relativePath))).digest("hex");
    assert.equal(actual, expected, relativePath);
  }
  await access(join(written.output, "records", "action-item", "action-item-q1-risk-review.json"));
  await access(join(written.output, "content", "policies", "policy-risk-governance.md"));
  const policyContentCommit = packet.records.find(({ id }) => id === "policy-risk-governance").contentPaths[0].history[0].commit;
  await access(join(written.output, "history", "policy", "policy-risk-governance", policyContentCommit, "policy-risk-governance.md"));
  await assert.rejects(
    writeEvidencePacket(root, packet, { output: ".filegrc/test-packet" }),
    /already exists/
  );
  await access(join(written.output, "index.html"));
  const unsafePacket = structuredClone(packet);
  unsafePacket.records[0].type = "../../../outside";
  await assert.rejects(
    writeEvidencePacket(root, unsafePacket, { output: ".filegrc/unsafe-packet" }),
    /stay inside the packet directory/
  );
  await assert.rejects(access(join(root, ".filegrc", "unsafe-packet")), /ENOENT/);

  const originalDigest = packet.revision.dataDigest;
  packet.revision.dataDigest = `sha256:${"0".repeat(64)}`;
  const tamperedProfile = await collectTimings(() => assert.rejects(
    writeEvidencePacket(root, packet, { output: ".filegrc/tampered-revision-packet" }),
    /source changed/
  ));
  assert.equal(tamperedProfile.timings.validation.count, 1);
  packet.revision.dataDigest = originalDigest;

  const actionPath = join(root, "data", "action-items", "action-item-q1-risk-review.json");
  const actionSource = await readFile(actionPath, "utf8");
  try {
    await writeFile(actionPath, actionSource.replace("Record Q1 risk review", "Changed after packet preparation"), "utf8");
    await assert.rejects(
      writeEvidencePacket(root, packet, { output: ".filegrc/stale-packet" }),
      /source changed/
    );
    await assert.rejects(access(join(root, ".filegrc", "stale-packet")), /ENOENT/);
  } finally {
    await writeFile(actionPath, actionSource, "utf8");
  }

  const cli = await execute(process.execPath, [
    fileURLToPath(new URL("../bin/filegrc.js", import.meta.url)),
    "evidence-packet",
    "--root",
    root,
    "--start",
    "2026-01-01",
    "--end",
    "2026-03-31",
    "--audit",
    "audit-2026-type-2",
    "--preview",
    "--json"
  ]);
  const cliResult = JSON.parse(cli.stdout);
  assert.equal(cliResult.output, null);
  assert.equal(cliResult.packet.summary.datedRecords, packet.summary.datedRecords);

  const running = await serveWorkspace(root, { port: 0 });
  try {
    const previewUrl = `${running.url}/api/evidence-packet?start=2026-01-01&end=2026-03-31&auditId=audit-2026-type-2`;
    const crossOriginPreview = await fetch(previewUrl, { headers: { origin: "https://example.test" } });
    assert.equal(crossOriginPreview.status, 403);
    const previewResponse = await fetch(previewUrl);
    assert.equal(previewResponse.status, 200);
    assert.equal((await previewResponse.json()).summary.datedRecords, packet.summary.datedRecords);
    const bootstrap = await fetch(`${running.url}/api/state/bootstrap`).then((response) => response.json());
    const exportPacket = () => fetch(`${running.url}/api/evidence-packet`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ start: "2026-01-01", end: "2026-03-31", auditId: "audit-2026-type-2" })
    });
    const exportsInProgress = [exportPacket(), exportPacket()];
    await Promise.any(exportsInProgress.map(async (result) => {
      const response = await result;
      assert.equal(response.status, 429);
    }));
    const admittedExport = Promise.any(exportsInProgress.map(async (result) => {
      const response = await result;
      assert.equal(response.status, 201);
      return response;
    }));
    const stateInProgress = fetch(`${running.url}/api/state/current?token=${encodeURIComponent(bootstrap.stateToken)}`);
    const first = await Promise.race([admittedExport.then(() => "export"), stateInProgress.then(() => "state")]);
    const [response, current] = await Promise.all([admittedExport, stateInProgress]);
    assert.equal(first, "state");
    assert.equal(current.status, 204);
    const apiResult = await response.json();
    assert.equal(apiResult.packet.summary.datedRecords, packet.summary.datedRecords);
    assert.match(apiResult.output, /^\.filegrc\/evidence-packets\//);
    const indexResponse = await fetch(`${running.url}${apiResult.packetUrl}`);
    const indexSource = await indexResponse.text();
    assert.equal(indexResponse.status, 200, indexSource);
    assert.match(indexSource, /Quarterly risk meeting/);
    assert.match(indexSource, /Company and program overview/);
    assert.match(indexSource, /Read control implementation and operating proof/);
    assert.match(indexSource, /Fixed export/);
    const generatedRoot = join(root, apiResult.output);
    await mkdir(join(generatedRoot, "attachments"), { recursive: true });
    await writeFile(join(generatedRoot, "attachments", "index.html"), "<script>throw new Error('unsafe')</script>", "utf8");
    const attachmentResponse = await fetch(`${running.url}${apiResult.packetUrl.replace(/index\.html$/, "attachments/index.html")}`);
    assert.equal(attachmentResponse.status, 200);
    assert.equal(attachmentResponse.headers.get("content-type"), "application/octet-stream");
    await symlink(join(root, "data", "workspace.json"), join(generatedRoot, "attachments", "workspace-link.json"));
    const symlinkResponse = await fetch(`${running.url}${apiResult.packetUrl.replace(/index\.html$/, "attachments/workspace-link.json")}`);
    assert.equal(symlinkResponse.status, 400);
    const traversalResponse = await fetch(`${running.url}${apiResult.packetUrl.replace(/index\.html$/, "%2e%2e%2fmanifest.json")}`);
    assert.notEqual(traversalResponse.status, 200);
    const encodedSeparatorResponse = await fetch(`${running.url}${apiResult.packetUrl.replace(/index\.html$/, "attachments%2findex.html")}`);
    assert.equal(encodedSeparatorResponse.status, 400);
    const customResponse = await fetch(`${running.url}/api/evidence-packet`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        start: "2026-01-01",
        end: "2026-03-31",
        auditId: "audit-2026-type-2",
        output: ".filegrc/custom-packet"
      })
    });
    assert.equal(customResponse.status, 201);
    assert.equal((await customResponse.json()).packetUrl, null);
  } finally {
    await new Promise((resolve) => running.server.close(resolve));
  }

});

test("never marks an unscoped packet with no evidence delivery-ready", async (context) => {
  const root = await mkdtemp(join(tmpdir(), "filegrc-empty-evidence-packet-"));
  context.after(() => import("node:fs/promises").then(({ rm }) => rm(root, { recursive: true, force: true })));
  await makeWorkspace(root);
  await createResource(root, {
    id: "system-service",
    type: "system",
    title: "Service",
    status: "active",
    criticality: "high",
    ownerIds: ["person-owner"]
  });
  await git(root, ["init"]);
  await git(root, ["config", "user.name", "Test User"]);
  await git(root, ["config", "user.email", "test@example.test"]);
  await git(root, ["add", "."]);
  await git(root, ["commit", "-m", "Create empty program"]);

  const started = performance.now();
  const profile = await collectTimings(() => prepareEvidencePacket(root, {
    start: "2026-01-01",
    end: "2026-03-31"
  }));
  const elapsed = performance.now() - started;
  const packet = profile.result;
  context.diagnostic(`unscoped packet ${elapsed.toFixed(1)} ms; ${timingCounts(profile.timings)}`);
  assert.ok(elapsed < 2_000, `expected unscoped packet preparation under 2 seconds, received ${elapsed.toFixed(1)} ms`);
  assert.equal(packet.readiness.status, "draft");
  assert.equal(packet.gaps.some(({ code }) => code === "auditor-missing" || code === "missing-audit-scope"), true);
  assert.equal(packet.gaps.some(({ code }) => code === "missing-evidence"), true);
  assert.ok(packet.summary.errors >= 2);
  await assert.rejects(
    execute(process.execPath, [
      fileURLToPath(new URL("../bin/filegrc.js", import.meta.url)),
      "evidence-packet",
      "--root",
      root,
      "--start",
      "2026-01-01",
      "--end",
      "2026-03-31",
      "--preview",
      "--require-ready"
    ]),
    (error) => error.code === 2
  );
});

test("excludes dated records that are unrelated to the selected engagement", async (context) => {
  const root = await mkdtemp(join(tmpdir(), "filegrc-scoped-evidence-packet-"));
  context.after(() => import("node:fs/promises").then(({ rm }) => rm(root, { recursive: true, force: true })));
  await makeWorkspace(root);
  await createResources(root, [
    {
      id: "framework-scoped-security",
      type: "framework",
      title: "Scoped security criteria",
      status: "active",
      version: "1"
    },
    {
      id: "audit-scoped",
      type: "audit",
      title: "Scoped Type 2 engagement",
      status: "planned",
      auditKind: "soc-2-type-2",
      frameworkIds: ["framework-scoped-security"],
      scope: "Selected service only",
      ownerIds: ["person-owner"],
      coverage: { kind: "range", startsOn: "2026-01-01", endsOn: "2026-03-31" },
    }
  ]);
  await createResource(root, {
    id: "evidence-unrelated-payroll",
    type: "evidence",
    title: "Unrelated payroll record",
    status: "collected",
    artifactKind: "business-record",
    sourceKind: "authored-record",
    sourceDescription: "Unrelated business process",
    collectedOn: "2026-02-15",
    classificationId: "confidential",
    collectorIds: ["person-owner"]
  }, {
    content: { content: "# Unrelated business record\n\nThis item has no audit, system, control, policy, or source-resource relationship." }
  });

  const packet = await prepareEvidencePacket(root, { auditId: "audit-scoped" });
  assert.equal(packet.records.some(({ id }) => id === "evidence-unrelated-payroll"), false);
  assert.equal(packet.evidence.some(({ id }) => id === "evidence-unrelated-payroll"), false);
  assert.equal(packet.datedRecords.some(({ id }) => id === "evidence-unrelated-payroll"), false);
});

test("limits event workflow coverage to runs that intersect the audit period", async (context) => {
  const root = await mkdtemp(join(tmpdir(), "filegrc-evidence-event-period-"));
  context.after(() => import("node:fs/promises").then(({ rm }) => rm(root, { recursive: true, force: true })));
  await makeWorkspace(root);
  await createResource(root, {
    id: "system-service",
    type: "system",
    title: "Service",
    status: "active",
    criticality: "high",
    ownerIds: ["person-owner"]
  });
  await createResource(root, {
    id: "obligation-material-change-review",
    type: "obligation",
    title: "Review material change",
    status: "active",
    activityType: "change-review",
    recurrence: { mode: "event", eventType: "system-material-change" },
    window: { precision: "date",
      startsAfter: 0, dueAfter: 2 },
    ownerIds: ["person-owner"]
  });
  const completedRun = await createObligationEvent(root, {
    eventType: "system-material-change",
    occurredOn: "2026-01-01",
    title: "Completed during period",
    subjectResourceIds: ["system-service"]
  });
  await createObligationEvent(root, {
    eventType: "system-material-change",
    occurredOn: "2025-12-01",
    title: "Outside period",
    subjectResourceIds: ["system-service"]
  });
  const evidencedRun = await createObligationEvent(root, {
    eventType: "system-material-change",
    occurredOn: "2025-12-15",
    title: "Evidence during period",
    subjectResourceIds: ["system-service"]
  });
  const startedRun = await createObligationEvent(root, {
    eventType: "system-material-change",
    occurredOn: "2026-02-10",
    title: "Started during period",
    subjectResourceIds: ["system-service"]
  });
  const canceledRun = await createObligationEvent(root, {
    eventType: "system-material-change",
    occurredOn: "2026-02-12",
    title: "Canceled during period",
    subjectResourceIds: ["system-service"]
  });
  const canceledEvent = (await loadWorkspace(root)).resources.find(({ id }) => id === canceledRun.event.id);
  await updateResource(root, "obligation-event", canceledEvent.id, {
    ...canceledEvent,
    status: "canceled",
    cancellation: {
      canceledByIds: ["person-owner"],
      canceledOn: "2026-02-12",
      reason: "The planned change did not proceed."
    }
  });
  const completedAction = (await loadWorkspace(root)).resources.find(({ id }) => id === completedRun.actions[0].id);
  await updateResource(root, "action-item", completedAction.id, {
    ...completedAction,
    status: "done",
    completedOn: "2026-02-02"
  });
  const canceledAction = (await loadWorkspace(root)).resources.find(({ id }) => id === startedRun.actions[0].id);
  await updateResource(root, "action-item", canceledAction.id, {
    ...canceledAction,
    status: "canceled",
    cancellation: {
      canceledByIds: ["person-owner"],
      canceledOn: "2026-02-12",
      reason: "The source event was canceled."
    }
  });
  await createResource(root, {
    id: "evidence-material-change",
    type: "evidence",
    title: "Material change evidence",
    status: "verified",
    artifactKind: "system-export",
    sourceKind: "external-reference",
    sourceDescription: "Change system",
    collectedOn: "2026-02-05",
    classificationId: "internal",
    collectorIds: ["person-owner"],
    verifierIds: ["person-approver"],
    verifiedOn: "2026-02-05",
    externalReference: { system: "Change system", reference: "change-123" },
    sourceResourceIds: [evidencedRun.actions[0].id]
  });

  const packet = await prepareEvidencePacket(root, {
    start: "2026-02-01",
    end: "2026-02-28"
  });
  assert.deepEqual(packet.eventRuns.map(({ title }) => title).sort(), [
    "Canceled during period",
    "Completed during period",
    "Evidence during period",
    "Started during period"
  ]);
  assert.equal(packet.records.some(({ title }) => title === "Outside period"), false);
  assert.equal(packet.records.some(({ title }) => title === "Evidence during period"), true);
  assert.equal(packet.datedRecords.some(({ id }) => id === completedAction.id), true);
  assert.equal(packet.gaps.some(({ code }) => code === "canceled-event-action"), true);
  assert.equal(packet.gaps.some(({ resourceId }) => resourceId === canceledRun.actions[0].id), false);
});

function git(cwd, args) {
  return execute("git", args, { cwd });
}

function timingCounts(timings) {
  return [
    "workspace-load",
    "validation",
    "repository-revision",
    "git-command-sync",
    "git-history-export",
    "packet-data-hash",
    "packet-output-hash"
  ].filter((name) => timings[name]).map((name) => `${name}=${timings[name].count}`).join(", ");
}

function managementDocumentMarkdown(title, documentKind) {
  const date = "2026-01-01 through 2026-03-31";
  if (documentKind === "soc2-system-description") {
    return `# ${title}

Reporting period: ${date}.

${Array.from({ length: 9 }, (_, index) => `## DC${index + 1}: Description topic

Management describes the in-scope customer service, its commitments, components, people, procedures, data, controls, dependencies, incidents, and changes. This test narrative contains enough engagement-specific substance to exercise the preparation checks without using a placeholder.`).join("\n\n")}
`;
  }
  return `# ${title}

This engagement document applies to ${date}. Management reviewed the in-scope service, selected criteria, controls, evidence, dependencies, exceptions, and engagement records. The responsible owner and separate approver confirmed that the document is complete for its stated purpose. ${"The final wording is reconciled to the engagement record and supporting evidence. ".repeat(8)}
`;
}
