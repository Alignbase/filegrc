import { reclassifyTemporalValidation } from "./temporal-diagnostics.js";
import { governedContentBaseline, governedContentSource, registerGovernedLookup, governedContentCoversPeriod, governedApprovalContentMatches } from "./governed-content-baseline.js";
import { assessReportingRoutePeriod } from "./reporting-route-sets.js";
import { assessPeriodImpact } from "./period-impact.js";
import { assessControlCoverage } from "./control-coverage.js";
import { markdownEntries } from "./resource-markdown.js";
import { supersededOperatingProofIds } from "./historical-operating-proof.js";
import { currentPartyPeople, partiesIndependent } from "./parties.js";
import { personWasActiveOn } from "./soc2.js";
import { actionBlockingReason, planWorkQueue, sourceDeadlineWorkItems, workPriority } from "./work-queue.js";
import { withAssessmentCache } from "./calculation-cache.js";
import { resourceIndex } from "./resource-index.js";
import { assertWorkspaceEngineVersion } from "./runtime-version.js";
import { cp, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { modelSupports } from "../model/index.js";
import { buildActionContext } from "./action-context.js";
import { applicabilityReviewIsCurrent, applicabilityScopeRevision, createApplicabilityScopeIndex } from "./applicability-scope.js";
import { retentionScheduleIsAuthoritative } from "./collection-review.js";
import { assessRequiredAppointments } from "./appointments.js";
import { assessSourceCoverageReadiness } from "./source-coverage.js";
import { coverageEnd, coverageStart } from "./coverage.js";
import {
  applyResourceBatch,
  createResource,
  deleteResource,
  updateResource
} from "./files.js";
import { withAssessmentGitCache, isGitAncestor, getGitSummary, getWorkspaceHistories, runGitCommandSync } from "./git.js";
import {
  completeObligationAction,
  completeObligationEvent,
  completeObligationOccurrence,
  createObligationEvent,
  planObligations
} from "./obligations.js";
import { assessAuditPreparation } from "./audit-preparation.js";
import { assessProgramReadiness } from "./program-readiness.js";
import { recordBelongsToProgram, resolveProgram } from "./program.js";
import { resourceReviewRevisions, retentionReviewResourceIds, retentionRuleIsCurrent } from "./retention.js";
import { displayRevision } from "./revisions.js";
import { signatoryAppointmentIssue, soc2ReportEvidenceIssue, subsequentEventsReviewIssue } from "./soc2.js";
import { planReconciliation } from "./reconciliation.js";
import { documentIsAuditSpecific } from "./program-lifecycle.js";
import { resourceProgramContext } from "./program-path.js";
import { currentCalendarDate } from "./time.js";
import { measureTiming } from "./timing.js";
import { performance } from "node:perf_hooks";
import { validateWorkspace } from "./validate.js";
import { notificationContacts } from "./notifications.js";
import { loadWorkspace } from "./workspace.js";

export const WORKFLOW_CONTRACT_VERSION = 1;

/**
 * Return the shared, interface-neutral workflow assessment for a workspace.
 *
 * Focused readiness functions use the same source facts, while this envelope is
 * the complete contract for cross-interface workflow guidance.
 */
export async function assessWorkflow(input, options = {}) {
  return withAssessmentGitCache(() => withAssessmentCache(() => measureTiming("workflow-assessment", () => assessWorkflowUnmeasured(input, options))));
}

async function assessWorkflowUnmeasured(input, options = {}) {
  const loaded = input?.resources && input?.model && input?.entries
    ? input
    : await loadWorkspace(input);
  const { workspace, audits, programRecord, timezone, asOf, evaluatedAt } = workflowContext(loaded, options);
  const program = options.programReadiness || await assessProgramReadiness(loaded, {
    asOf,
    generatedAt: evaluatedAt,
    programId: programRecord.type === "program" ? programRecord.id : undefined
  });
  const suppliedAuditPreparations = options.auditPreparations || Object.fromEntries(await Promise.all(
    audits.map(async (audit) => [
      audit.id,
      await assessAuditPreparation(loaded, {
        auditId: audit.id,
        asOf,
        generatedAt: evaluatedAt
      })
    ])
  ));
  const auditIds = new Set(audits.map(({ id }) => id));
  const auditPreparations = Object.fromEntries(
    Object.entries(suppliedAuditPreparations).filter(([id]) => auditIds.has(id))
  );
  const obligationPlan = options.obligations || planObligations(loaded.resources, { root: loaded.root, loaded,
    programId: programRecord.id,
    asOf,
    through: options.through || asOf,
    now: evaluatedAt,
    includeComplete: Boolean(options.includeComplete),
    model: loaded.model
  });
  const rawValidation = options.validation || await validateWorkspace(loaded);
  const reconciliation = options.reconciliation || await planReconciliation(loaded);
  const coverage = normalizeCoverage(
    (options.auditId ? audits[0]?.coverage : options.coverage || programRecord?.candidateCoverage)
  );
  const validation = reclassifyTemporalValidation(rawValidation, loaded, { programId: programRecord.id, auditId: options.auditId, coverage });
  const periodFindings = await assessPeriodHealth(loaded, {
    coverage,
    asOf,
    evaluatedAt,
    programId: programRecord.type === "program" ? programRecord.id : undefined,
    controlIds: options.auditId ? audits[0]?.controlIds : programRecord?.controlIds,
    historyDeadlineAt: options.historyDeadlineAt,
    strictHistory: options.strictHistory
  });
  const guidedFindings = [
    ...programFindings(program),
    ...Object.values(auditPreparations).flatMap(auditFindings),
    ...appointmentTemplateFindings(loaded),
    ...await sourceCoverageFindings(loaded, programRecord),
    ...reconciliationFindings(reconciliation),
    ...periodFindings,
    ...await auditLifecycleFindings(loaded, audits, programRecord)
  ];
  const findings = [
    ...validationFindings(validation, loaded, program, reconciliation, programRecord.id),
    ...removeRedundantRecordFindings(recordFinalizationFindings(loaded, programRecord, asOf, validation.ok), guidedFindings),
    ...guidedFindings
  ];
  const workItems = buildWorkItems(loaded.resources, obligationPlan, {
    asOf,
    includeComplete: Boolean(options.includeComplete),
    programId: programRecord.id,
    program: programRecord,
    model: loaded.model,
    validationOk: validation.ok
  }).map((item) => ({
    ...item,
    notificationContacts: notificationContacts(item.ownerIds, loaded.resources)
  }));
  const workQueue = planWorkQueue(loaded.resources, obligationPlan, { asOf, program: programRecord, model: loaded.model, validationOk: validation.ok, includeComplete: Boolean(options.includeComplete) });
  const git = options.git || safeGitSummary(loaded.root);
  const assessments = buildAssessments({
    program,
    audits,
    auditPreparations,
    obligationPlan,
    workQueue,
    findings,
    validation,
    coverage
  });
  const recommended = recommendedAction(findings, workItems, program);

  return {
    contractVersion: WORKFLOW_CONTRACT_VERSION,
    dataModelVersion: loaded.model.modelVersion,
    evaluatedAt,
    input: {
      asOf,
      timezone,
      coverage,
      auditId: options.auditId || null,
      gitRevision: git.commit || null
    },
    assessments,
    recommendations: [program.hostedAutomation, program.hostedAutomation?.operating].filter(Boolean),
    findings: findings.sort(compareFindings),
    workItems: workItems.sort(compareWorkItems),
    workQueue,
    recommended: recommended
      ? { ...recommended, rankingReason: rankingReason(recommended), context: buildActionContext(loaded, recommended) }
      : null,
    counts: {
      findings: countBy(findings, "state"),
      workItems: countBy(workItems, "state")
    },
    reconciliation
  };
}

export function buildWorkflowDelta(before, after) {
  const beforeFindings = keyed(before?.findings);
  const afterFindings = keyed(after?.findings);
  const beforeWork = keyed(before?.workItems);
  const afterWork = keyed(after?.workItems);
  return {
    contractVersion: WORKFLOW_CONTRACT_VERSION,
    assessments: changedAssessments(before?.assessments || {}, after?.assessments || {}),
    findings: changedItems(beforeFindings, afterFindings),
    workItems: changedItems(beforeWork, afterWork),
    recommendedBefore: before?.recommended?.key || null,
    recommendedAfter: after?.recommended?.key || null
  };
}

export function workflowForResource(workflow, type, id, loaded = null) {
  if (!workflow) return {
    findings: [],
    workItems: [],
    related: { findings: [], workItems: [], recommended: null },
    recommended: null
  };
  const matches = (item) => item.subject?.type === type && item.subject?.id === id;
  const related = (item) => (
    (item.source?.type === type && item.source?.id === id
      || item.dependentResources?.some((resource) => resource.type === type && resource.id === id))
    && !matches(item)
  );
  const directFindings = workflow.findings.filter(matches);
  const directWorkItems = workflow.workItems.filter(matches);
  const relatedFindings = workflow.findings.filter(related);
  const relatedWorkItems = workflow.workItems.filter(related);
  const findings = [...directFindings, ...relatedFindings];
  const workItems = [...directWorkItems, ...relatedWorkItems];
  return {
    contractVersion: workflow.contractVersion,
    assessments: workflow.assessments,
    findings,
    workItems,
    related: {
      findings: relatedFindings,
      workItems: relatedWorkItems,
      recommended: contextualAction([...relatedFindings, ...relatedWorkItems].filter((item) => item.state !== "waiting").sort(compareRecommended)[0], loaded)
    },
    recommended: contextualAction([...findings, ...workItems].filter((item) => item.state !== "waiting").sort(compareRecommended)[0], loaded)
  };
}

function contextualAction(item, loaded) {
  return item && loaded ? { ...item, context: buildActionContext(loaded, item) } : item || null;
}

export async function previewWorkflowMutation(input, mutation) {
  assertWorkspaceEngineVersion(input);
  const loaded = await loadWorkspace(input);
  const previewCheckout = await mkdtemp(join(tmpdir(), "filegrc-workflow-preview-"));
  try {
    const repository = getGitSummary(loaded.root);
    if (repository.available) {
      // Legacy review bindings need committed source versions. A local clone
      // gives preview the same history as update without touching the source.
      runGitCommandSync(loaded.root, ["clone", "--shared", "--no-checkout", "--quiet", repository.root, previewCheckout], {
        timeoutMs: 30_000
      });
    }
    const previewRoot = repository.available
      ? join(previewCheckout, relative(repository.root, loaded.root))
      : previewCheckout;
    await mkdir(previewRoot, { recursive: true });
    if (repository.commit) {
      // Restore the index and tracked workspace files. A no-checkout clone
      // otherwise reports every source file as deleted and copied data as new.
      runGitCommandSync(loaded.root, ["-C", previewCheckout, "reset", "--mixed", "HEAD"]);
      if (runGitCommandSync(loaded.root, ["-C", previewRoot, "ls-files", "--", "."])) {
        runGitCommandSync(loaded.root, ["-C", previewRoot, "restore", "--worktree", "--", "."]);
      }
    }
    await rm(join(previewRoot, "data"), { recursive: true, force: true });
    await cp(join(loaded.root, "data"), join(previewRoot, "data"), {
      recursive: true,
      errorOnExist: true,
      force: false
    });
    if (repository.available && !repository.clean && getGitSummary(previewRoot).clean) {
      const marker = join(previewRoot, "preview-source-dirty.marker");
      await writeFile(marker, "The source workspace has uncommitted files.\n");
      runGitCommandSync(loaded.root, ["-C", previewRoot, "add", "-N", "-f", "--", "preview-source-dirty.marker"]);
    }
    // Preview current version files alongside current data, including uncommitted
    // dependency repairs. The clone may contain older committed metadata.
    for (const name of ["package.json", "package-lock.json"]) {
      await rm(join(previewRoot, name), { force: true });
      try { await cp(join(loaded.root, name), join(previewRoot, name)); }
      catch (error) { if (error.code !== "ENOENT") throw error; }
    }
    const before = await assessWorkflow(loaded.root, mutation?.assessment || {});
    const record = mutation?.record;
    const existing = record?.id
      ? loaded.resources.find((item) => item.id === record.id && item.type === record.type)
      : null;
    const operation = mutation?.operation || (existing ? "update" : "create");
    let result;
    if (operation === "create") {
      if (!record) throw new Error("A record is required for a create preview.");
      result = await createResource(previewRoot, record, { content: mutation.content });
    } else if (operation === "update") {
      if (!record) throw new Error("A record is required for an update preview.");
      result = await updateResource(previewRoot, mutation.type || record.type, mutation.id || record.id, record, {
        content: mutation.content
      });
    } else if (operation === "delete") {
      if (!mutation.type || !mutation.id) throw new Error("A type and ID are required for a delete preview.");
      result = await deleteResource(previewRoot, mutation.type, mutation.id);
    } else if (operation === "batch") {
      result = await applyResourceBatch(previewRoot, mutation.changes);
    } else if (operation === "complete-obligation") {
      result = await completeObligationOccurrence(previewRoot, { ...mutation, windowStart: mutation.completionContext?.windowStart });
    } else if (operation === "complete-action") {
      result = await completeObligationAction(previewRoot, mutation);
    } else if (operation === "complete-event") {
      result = await completeObligationEvent(previewRoot, mutation);
    } else if (operation === "trigger-event") {
      result = await createObligationEvent(previewRoot, mutation);
    } else {
      throw new Error(`Unsupported preview operation "${operation}".`);
    }
    const after = await assessWorkflow(previewRoot, mutation?.assessment || {});
    return {
      operation,
      target: mutationTarget(operation, mutation, record),
      result,
      workflowDelta: buildWorkflowDelta(before, after),
      workflow: after
    };
  } finally {
    await rm(previewCheckout, { recursive: true, force: true });
  }
}

function selectedAudits(records, auditId) {
  const audits = records.filter((record) => record.type === "audit");
  if (!auditId) return audits;
  return audits.filter((audit) => audit.id === auditId);
}

function mutationTarget(operation, mutation, record) {
  if (operation === "delete") return { type: mutation.type, id: mutation.id };
  if (["create", "update"].includes(operation)) return { type: record.type, id: record.id };
  if (operation === "complete-obligation") return { type: "obligation", id: mutation.obligationId };
  if (operation === "complete-action") return { type: "action-item", id: mutation.actionItemId };
  if (operation === "complete-event") return { type: "obligation-event", id: mutation.eventId };
  if (operation === "trigger-event") return { type: "policy-event", id: mutation.eventType };
  return { type: "workspace", id: "batch" };
}

function programFindings(program) {
  return program.stages.flatMap((stage) => stage.items
    .filter((item) => !item.sharedOnly && !item.rollupOnly)
    .filter(({ id }) => !["required-appointments", "independent-reviewer"].includes(id))
    .map((item) => normalizeFinding(
      item.dependentResources?.length ? `program.${item.programId}.${stage.id}.${item.id}` : `program.${stage.id}.${item.id}`,
      item,
      {
        assessment: stage.id === "operation" ? "period-health" : "program-configuration",
        stage: stage.id,
        programId: program.program?.id
      }
    )));
}

function auditFindings(preparation) {
  return preparation.stages.flatMap((stage) => stage.items.map((item) => {
    const finding = normalizeFinding(
      `audit.${preparation.audit?.id || "unscoped"}.${stage.id}.${item.id}`,
      item,
      {
        assessment: stage.id === "auditor" ? "audit-closure" : "audit-readiness",
        stage: stage.id,
        auditId: preparation.audit?.id || null
      }
    );
    if (
      finding.state === "ready"
      && !finding.actions.length
      && finding.subject?.type === "audit"
      && preparation.audit
    ) finding.actions = [mutationAction(preparation.audit)];
    return finding;
  }));
}

function validationFindings(validation, loaded, program, reconciliation, programId) {
  const entriesByPath = new Map(loaded.entries.map((entry) => [
    `data/${entry.relativePath}`,
    entry.record
  ]));
  return (validation?.diagnostics || []).filter(diagnostic => diagnostic.path !== ".filegrc/hosted-automation.json")
    .filter(diagnostic => !(diagnostic.programId || diagnostic.temporal?.programId) || diagnostic.severity === "error" || (diagnostic.programId || diagnostic.temporal?.programId) === programId)
    .filter(diagnostic => diagnostic.code !== "unreconciled-committed-transition" || !reconciliation?.candidates?.some(candidate => candidate.sourcePath === diagnostic.path && candidate.committedRevision))
    .map((diagnostic) => {
    const record = entriesByPath.get(diagnostic.path);
    const historicalInformation = diagnostic.severity === "info";
    const historicalFormatContext = diagnostic.code === "historical-source-runtime-adoption" && diagnostic.severity === "warning";
    const state = historicalInformation || historicalFormatContext ? "complete" : "ready";
    const code = `structural.${diagnostic.code}.${record?.id || pathKey(diagnostic.path)}.${stableSuffix(diagnostic.message)}`;
    return {
      key: code,
      code,
      assessment: "structural-validity",
      stage: "structure",
      state,
      severity: diagnostic.severity,
      requiredness: "required",
      title: record?.title || "Workspace structure",
      message: diagnostic.message,
      ...(diagnostic.temporal ? { temporal: diagnostic.temporal } : {}),
      ...(diagnostic.assessmentCoverage ? { assessmentCoverage: diagnostic.assessmentCoverage } : {}),
      fieldPath: diagnostic.path,
      ...(record ? { subject: { type: record.type, id: record.id } } : {}),
      dependencies: [],
      actions: historicalInformation || historicalFormatContext ? [] : record
        ? [mutationAction(record)]
        : [{ kind: "command", command: "npx filegrc validate --json" }]
    };
  });
}

function recordFinalizationFindings(loaded, program, asOf, validationOk) {
  const historicalProofIds = supersededOperatingProofIds(loaded.resources, validationOk);
  const scopeIndex = createApplicabilityScopeIndex(loaded.resources, program);
  const findings = [];
  for (const record of loaded.resources) {
    if (["workspace", "renderer-settings"].includes(record.type)) continue;
    if (["retired", "superseded", "withdrawn"].includes(record.status)) continue;
    const incomplete = historicalProofIds.has(record.id) ? null : recordIncompleteReason(record, loaded, program, asOf);
    if (incomplete) {
      findings.push(finalizationFinding(record, incomplete, loaded.model));
    }
    for (const missing of finalizationFields(record, loaded.model, loaded.resources, program, loaded.root, scopeIndex)) {
      findings.push(fieldFinding(record, missing, loaded.model));
    }
  }
  return findings;
}

function removeRedundantRecordFindings(recordFindings, guidedFindings) {
  const guidedChecks = new Map(guidedFindings.filter(({ subject, unmetChecks }) => subject?.id && unmetChecks?.length)
    .map((finding) => [subjectKey(finding.subject), new Set(finding.unmetChecks)]));
  const guidedSubjects = new Set(guidedFindings
    .filter(({ subject }) => subject?.type && subject?.id)
    .map(({ subject }) => subjectKey(subject)));
  const guidedApplicabilitySubjects = new Set(guidedFindings
    .filter(({ code, subject }) => (
      subject?.type
      && subject?.id
      && (
        (subject.type === "control" && code.startsWith("program.controls.control-"))
        || (subject.type === "commitment" && code === "program.scope.commitments")
      )
    ))
    .map(({ subject }) => subjectKey(subject)));
  const guidedSubjectIds = new Set(guidedFindings
    .filter(({ subject }) => subject?.id)
    .map(({ subject }) => subject.id));
  const applicabilityFieldSubjects = new Set(recordFindings
    .filter(({ fieldPath, subject }) => (
      fieldPath === "applicabilityReview"
      && subject?.type
      && subject?.id
    ))
    .map(({ subject }) => subjectKey(subject)));

  return recordFindings.filter((finding) => {
    const key = finding.subject ? subjectKey(finding.subject) : null;
    if (!key) return true;
    // A readiness check already provides the action for this exact field.
    // Keep fields that have no matching check rather than hiding their work.
    if (guidedChecks.get(key)?.has(finding.fieldPath)) return false;
    if (finding.code.endsWith(".finalize")) {
      if (finding.subject?.type === "collection-review" && guidedSubjectIds.has(finding.subject.id)) {
        return false;
      }
      return !guidedSubjects.has(key) && !applicabilityFieldSubjects.has(key);
    }
    if (finding.fieldPath === "applicabilityReview") {
      return !guidedApplicabilitySubjects.has(key);
    }
    return true;
  });
}

function subjectKey(subject) {
  return `${subject.type}:${subject.id}`;
}

function recordIncompleteReason(record, loaded, program, asOf) {
  if (record.type === "risk" && ["open", "monitoring"].includes(record.status)) return riskOperatingGuidance(record, loaded, asOf);
  if (record.type === "requirement" && record.applicability === "undetermined") {
    return {
      state: "ready",
      requiredness: "required",
      message: "Review this criterion against the current service scope, then record the applicability decision."
    };
  }
  if (record.type === "appointment" && record.status === "planned") {
    const assessed = assessRequiredAppointments(loaded.resources, loaded.model)
      .find(({ kind }) => kind === record.appointmentKind);
    if (assessed) return null;
    return {
      state: "ready",
      requiredness: appointmentRequiredness(record, loaded.model),
      message: "Check current People and scoped Appointments, assign a qualified holder, and record the actual authority and start date. Ask management only if the holder or independence decision is unresolved."
    };
  }
  const messages = {
    draft: "Add the required details, relationships, and Markdown before review.",
    planned: "Check this planned record against how your program works, then add the missing details.",
    proposed: ["obligation", "obligation-rule"].includes(record.type)
      ? "Read the linked Policy and Control, fill the actual owner, schedule, deadline, and proof requirement, then activate the rule. Ask management only for a choice those sources do not settle."
      : record.type === "reporting-route-set"
        ? "Fill the normal and fallback reporting routes from approved contact details, commit the proposal, and obtain the required separate approval before it takes effect. Ask only for missing route or authority decisions."
        : "Inspect the source facts and type guide, complete the proposal, and obtain the required review or approval before activation.",
    "in-review": "Have an independent reviewer approve the exact content revision.",
    open: "Complete this work with the required proof, or formally close it without completion.",
    "in-progress": "Finish the work, record the result, and link the completion proof.",
    blocked: "Resolve the recorded blockers before completing this work.",
    "partially-implemented": "Finish the Control procedure, evidence sources, and schedules."
  };
  if (!messages[record.status]) return null;
  const requiredness = recordFinalizationRequiredness(record, loaded, program);
  if (record.status === "blocked") {
    const byId = resourceIndex(loaded.resources).byId;
    return {
      state: "blocked",
      requiredness,
      message: actionBlockingReason(record, byId),
      dependencies: blockingDependencies(record.blockingResourceIds, byId)
    };
  }
  return {
    state: requiredness === "conditional" ? "scheduled" : "ready",
    requiredness,
    message: requiredness === "conditional"
      ? "Keep this starter in \"Draft\" until its audience, program role, or audit stage applies. Complete it when it applies; otherwise retire it."
      : messages[record.status]
  };
}

function riskOperatingGuidance(record, loaded, asOf) {
  const byId = resourceIndex(loaded.resources).byId;
  const owned = currentPartyPeople(record.ownerIds || [], byId).size > 0;
  const reviewed = loaded.resources.some(assessment => assessment.type === "risk-assessment" && assessment.status === "complete"
    && [...assessment.riskIds || [], ...assessment.newRiskIds || [], ...assessment.changedRiskIds || []].includes(record.id)
    && assessment.completedOn && assessment.completedOn <= asOf && assessment.approvedOn >= assessment.completedOn && assessment.approvedOn <= asOf
    && assessment.assessorIds?.length && assessment.reviewerIds?.length
    && assessment.assessorIds.every(id => personWasActiveOn(byId.get(id), assessment.completedOn))
    && assessment.reviewerIds.every(id => personWasActiveOn(byId.get(id), assessment.approvedOn))
    && partiesIndependent(assessment.assessorIds, assessment.reviewerIds, byId) && assessment.evidenceIds?.length);
  const acceptanceCurrent = record.response !== "accept" || record.acceptance?.rationale?.trim() && record.acceptance.acceptedOn <= asOf && record.acceptance.expiresOn >= asOf && record.acceptance.acceptedByIds?.length && record.acceptance.acceptedByIds.every(id => personWasActiveOn(byId.get(id), record.acceptance.acceptedOn));
  const dates = [record.treatmentTargetOn, record.reviewDueOn, record.response === "accept" ? record.acceptance?.expiresOn : null].filter(Boolean).sort();
  if (owned && acceptanceCurrent && record.response && record.inherentRating && reviewed && record.reviewDueOn && (record.response !== "mitigate" || record.treatmentTargetOn) && dates[0] > asOf) {
    return { state: "scheduled", requiredness: "required", message: `Continue the recorded ${record.response} response and review progress by ${dates[0]}. An open risk does not need to be closed to operate the program; its assigned actions and deadlines remain separate.` };
  }
  return { state: "ready", requiredness: "required", message: !acceptanceCurrent ? "Review the expired or incomplete risk acceptance; do not treat it as an ongoing accepted response." : !owned ? "Assign a current owner for this risk." : !record.response || !record.inherentRating ? "Record the rating and actual response decision." : !reviewed ? "Complete the risk's normal assessment and review with actual results and proof." : !record.reviewDueOn || record.response === "mitigate" && !record.treatmentTargetOn ? "Set the actual risk review and treatment checkpoints." : `The risk's review or treatment checkpoint is due. Review progress and record the resulting response; do not close an unresolved risk merely to clear this prompt.` };
}

function recordFinalizationRequiredness(record, loaded, program) {
  if (!["policy", "document", "training"].includes(record.type)) return "required";
  const target = program || resolveProgram(loaded);
  const selectedControlIds = new Set(
    target?.controlIds?.length
      ? target.controlIds
      : loaded.resources
        .filter((resource) => resource.type === "control" && !["not-applicable", "retired"].includes(resource.status))
        .map(({ id }) => id)
  );
  const requiredByRunningObligation = loaded.resources.some((resource) => (
    resource.type === "obligation"
    && resource.status === "active"
    && (
      resource.templateResourceId === record.id
      || (resource.scopeResourceIds || []).includes(record.id)
    )
  ));
  if (requiredByRunningObligation) return "required";
  if (
    ["policy", "document"].includes(record.type)
    && record.programRole === "required"
    && (record.controlIds || []).some((id) => selectedControlIds.has(id))
  ) return "required";
  if (
    record.type === "policy"
    && loaded.resources.some((control) => (
      control.type === "control"
      && selectedControlIds.has(control.id)
      && (control.policyIds || []).includes(record.id)
    ))
  ) return "required";
  return "conditional";
}

function finalizationFields(record, model, resources, program, root, scopeIndex) {
  const fields = [];
  const needsReview = ["requirement", "commitment", "complementary-control", "control"].includes(record.type)
    && model.resources[record.type]?.fields?.applicabilityReview
    && !applicabilityReviewIsCurrent(record.applicabilityReview, record, program, resources, model, root, scopeIndex);
  if (needsReview) {
    const currentRevision = applicabilityScopeRevision(record, program, resources, model, { scopeIndex });
    fields.push({
      field: "applicabilityReview",
      requiredness: "required",
      message: record.applicabilityReview?.scopeRevision
        ? `Review applicability against the current service scope. Stored revision: ${displayRevision(record.applicabilityReview.scopeRevision)}. Current revision: ${displayRevision(currentRevision)}. Then record the decision, rationale, reviewer, and date.`
        : `Review applicability against the current service scope. Current revision: ${displayRevision(currentRevision)}. Then record the decision, rationale, reviewer, and date.`
    });
  }
  if (record.type === "policy" && model.resources.policy?.fields?.programRole && !record.programRole) {
    fields.push({
      field: "programRole",
      requiredness: "required",
      message: "Classify this starter as required, conditional, alternative, or supporting for this program."
    });
  }
  if (record.type === "policy" && ["draft", "in-review"].includes(record.status) && record.effectiveOn) {
    fields.push({
      field: "effectiveOn",
      requiredness: "required",
      message: "A draft cannot assert a factual effective date. Move the date to proposedEffectiveOn or activate the approved revision."
    });
  }
  const requested = {
    risk: [
      ["treatmentTargetOn", ["open", "monitoring"].includes(record.status)],
      ["reviewDueOn", ["open", "monitoring"].includes(record.status)]
    ],
    vulnerability: [
      ["confirmedOn", record.status !== "false-positive"],
      ["severityAssignedOn", record.severity !== "unknown"],
      ["targetRemediationOn", ["open", "in-progress"].includes(record.status)]
    ],
    "access-grant": [["businessNeed", !["revoked", "expired"].includes(record.status)]],
    "service-account": [
      ["authenticationMethod", record.status === "active"],
      ["reviewDueOn", record.status === "active"],
      ["nonExpiringRationale", record.status === "active" && !record.expiresOn]
    ],
    training: modelSupports(model, "governed-training-activation") ? [
      ["approvedContentRevisions", ["approved", "active"].includes(record.status)],
      ["activatedContentRevisions", record.status === "active" && record.activationBasis !== "legacy-v5"],
      ["effectiveOn", record.status === "active"]
    ] : [
      ["effectiveContentRevisions", record.status === "active"],
      ["effectiveOn", record.status === "active"]
    ],
    control: [
      ["procedureRevision", record.status === "implemented"],
      ["procedureEffectiveOn", record.status === "implemented"]
    ]
  }[record.type] || [];
  for (const [field, applies] of requested) {
    if (!model.resources[record.type]?.fields?.[field] || !applies || present(record[field])) continue;
    fields.push({
      field,
      requiredness: "conditional",
      message: `Add ${fieldLabel(field)} before treating this ${fieldLabel(record.type).toLowerCase()} as complete.`
    });
  }
  return fields;
}

function finalizationFinding(record, details, model) {
  const code = `record.${record.type}.${record.id}.finalize`;
  return {
    key: code,
    code,
    assessment: recordAssessment(record, model),
    stage: recordStage(record, model),
    state: details.state,
    severity: details.state === "blocked" ? "error" : "warning",
    requiredness: details.requiredness,
    title: record.type === "risk" ? `Review risk: ${record.title}` : `Finalize ${record.title}`,
    message: details.message,
    subject: { type: record.type, id: record.id },
    dependencies: details.dependencies || [],
    actions: [mutationAction(record)]
  };
}

function fieldFinding(record, missing, model) {
  const code = `record.${record.type}.${record.id}.field.${missing.field}`;
  return {
    key: code,
    code,
    assessment: recordAssessment(record, model),
    stage: recordStage(record, model),
    state: "ready",
    severity: "warning",
    requiredness: missing.requiredness,
    title: `${record.title}: ${fieldLabel(missing.field)}`,
    message: missing.message,
    subject: { type: record.type, id: record.id },
    fieldPath: missing.field,
    dependencies: [],
    actions: [mutationAction(record)]
  };
}

function appointmentTemplateFindings(loaded) {
  return assessRequiredAppointments(loaded.resources, loaded.model)
    .map(({ kind, template, record, state, requiredness }) => (
      appointmentFinding(kind, template, record, state, requiredness)
    ));
}

function appointmentFinding(kind, template, record, state, requiredness) {
  const code = `governance.appointment.${kind}`;
  const messages = {
    complete: `${template.title} is assigned through an active dated Appointment.`,
    ready: record
      ? `Assign and activate the planned ${template.title} Appointment.`
      : `Create, assign, and activate the required ${template.title} Appointment.`,
    "not-applicable": `${template.title} is conditional and no current scope fact requires it.`
  };
  return {
    key: code,
    code,
    assessment: "program-configuration",
    stage: kind === "independent-policy-reviewer" ? "policies" : "scope",
    state,
    severity: state === "ready" ? "warning" : "info",
    requiredness,
    title: template.title,
    message: messages[state],
    subject: { type: "appointment", ...(record ? { id: record.id } : {}) },
    dependencies: [],
    actions: record
      ? [mutationAction(record)]
      : [{ kind: "command", command: `npx filegrc scaffold appointment --title ${shellArgument(template.title)}` }]
  };
}

async function sourceCoverageFindings(loaded, program) {
  const selected = modelSupports(loaded.model, "program-scope")
    ? new Set(program?.controlIds || [])
    : null;
  const selectedControlIds = loaded.resources
    .filter((record) => (
      record.type === "control"
      && record.status !== "not-applicable"
      && record.status !== "retired"
      && (!selected || selected.has(record.id))
    ))
    .map(({ id }) => id);
  return (await assessSourceCoverageReadiness(loaded, selectedControlIds, program))
    .map(({ family, record, complete }) => {
      const state = complete ? "complete" : "ready";
      const code = `evidence-source.${family.id}.coverage`;
      return {
        key: code,
        code,
        assessment: "program-configuration",
        stage: "controls",
        state,
        severity: state === "complete" ? "info" : "warning",
        requiredness: "required",
        title: `${family.title} source coverage`,
        message: complete
          ? "The source family has a reviewed authoritative path, valid coverage dates, retrieval ownership, and reconciliation method."
          : record
            ? modelSupports(loaded.model, "operating-preparation")
              ? `Inspect ${loaded.resources.find((source) => source.id === record.componentId)?.title || (record.coverageKind === "filegrc" ? "the FileGRC records" : "the actual source")} for ${family.title.toLowerCase()}. Check access, export filters and counts, collect a safe sample or checked zero result, and link the dated retrieval Evidence and approved proof-preservation rule. Finish before activation or observation start; active programs repair current gaps with actual dates.`
              : record.status === "active"
              ? "Add missing source details and link a passed retrieval test after setting a candidate period."
              : "Finish the source decision, retrieval method, retention, validity dates, and pre-period dry run after setting a candidate period."
            : "Create a Source Coverage record and choose FileGRC, an external authoritative System, \"Zero Population\", or \"Not Applicable\".",
        subject: { type: "source-coverage", ...(record ? { id: record.id } : {}) },
        dependencies: [],
        actions: record
          ? [mutationAction(record)]
          : [{ kind: "command", command: `npx filegrc scaffold source-coverage --title ${shellArgument(`${family.title} coverage`)}` }]
      };
    });
}

function reconciliationFindings(reconciliation) {
  return (reconciliation?.candidates || []).map((candidate) => ({
    key: `reconciliation.${candidate.transitionFingerprint}`,
    code: `reconciliation.${candidate.eventType}`,
    assessment: "period-health",
    stage: "operate",
    state: "ready",
    severity: "warning",
    requiredness: "conditional",
    title: `Resolve ${fieldLabel(candidate.eventType)} transition`,
    message: candidate.message,
    subject: candidate.subject,
    fieldPath: candidate.sourcePath,
    dependencies: [],
    actions: [candidate.action]
  }));
}

async function assessPeriodHealth(loaded, options) {
  const coverage = options.coverage;
  const target = resolveProgram(loaded, options.programId);
  if (!coverage?.start || !coverage?.end) {
    if (target?.assuranceGoal !== "soc-2-type-2") return [];
    return [periodFinding(
      "period.coverage.select",
      "Select the candidate operating period",
      "Set the candidate Type 2 start and end dates before FileGRC can calculate continuous policy, control, source, role, and obligation coverage.",
      "ready",
      { type: target.type, id: target.id },
      [{ kind: "command", command: `npx filegrc get ${target.id} --mutation` }]
    )];
  }

  const findings = [];
  const recordById = registerGovernedLookup(resourceIndex(loaded.resources).byId, loaded);
  const relevantEntries = loaded.entries.filter(({ record }) => [
    "appointment",
    "control",
    "evidence",
    "obligation",
    "policy",
    "source-coverage",
    "system",
    "component"
  ].includes(record.type) && recordBelongsToProgram(record, target, resourceIndex(loaded.resources).byId, loaded.model));
  const paths = relevantEntries.flatMap(({ relativePath, record }) => [`data/${relativePath}`, ...markdownEntries(loaded.model, record).map(({ path }) => `data/${path}`)]);
  const histories = getWorkspaceHistories(loaded.root, paths, 50, {
    deadlineAt: options.historyDeadlineAt,
    strict: options.strictHistory === true
  });
  const allHistory = [...histories.values()].flat().filter(Boolean);
  const earliestCommitDate = allHistory
    .map(({ timestamp }) => timestamp?.slice(0, 10))
    .filter(Boolean)
    .sort()[0];
  if (!earliestCommitDate || earliestCommitDate > coverage.start) {
    findings.push(periodFinding(
      "period.git-history.span",
      "Confirm history before the period start",
      earliestCommitDate
        ? `The available FileGRC history starts on ${earliestCommitDate}, after the proposed period start ${coverage.start}. Confirm that authoritative external history covers the earlier interval or change the period.`
        : "No committed FileGRC history covers the proposed period. Commit current facts and identify authoritative external history before relying on this period.",
      "ready",
      { type: "workspace", id: loaded.workspace.id },
      [{ kind: "command", command: "git log --reverse -- data" }]
    ));
  }

  const coreKinds = assessRequiredAppointments(loaded.resources, loaded.model)
    .filter(({ requiredness }) => ["required", "core"].includes(requiredness))
    .map(({ kind }) => kind);
  for (const kind of coreKinds) {
    const covering = loaded.resources.some((record) => (
      record.type === "appointment"
      && record.appointmentKind === kind
      && record.status === "active"
      && record.startsOn
      && record.startsOn <= coverage.start
      && (!record.endsOn || record.endsOn >= coverage.end)
    ));
    if (!covering) {
      findings.push(periodFinding(
        `period.appointment.${kind}.gap`,
        `${fieldLabel(kind)} period coverage`,
        `No active dated ${fieldLabel(kind)} Appointment covers ${coverage.start} through ${coverage.end}.`,
        "ready",
        { type: "appointment" },
        [{ kind: "command", command: `npx filegrc list appointment --workflow --json` }]
      ));
    }
  }

  const selectedControlIds = new Set(options.controlIds || []);
  const selectedControlCodes = new Set(loaded.resources
    .filter((record) => record.type === "control" && selectedControlIds.has(record.id))
    .map(({ code }) => code)
    .filter(Boolean));
  const selectedSourceFamilies = new Set((loaded.model.evidenceSourceFamilies || [])
    .filter((family) => family.controlCodes.some((code) => selectedControlCodes.has(code)))
    .map(({ id }) => id));
  for (const record of loaded.resources) {
    if (record.type === "policy" && ["required", "alternative"].includes(record.programRole)) {
      const historical = ["retired", "superseded"].includes(record.status);
      const changedOn = record.statusTransition?.changedOn;
      if (historical && changedOn && changedOn <= coverage.start) continue;
      const covered = modelSupports(loaded.model, "operating-preparation")
        ? governedContentCoversPeriod(record, coverage.start, [coverage.end, options.asOf].sort()[0], recordById, loaded.model,
          { contentMatches: (policy) => governedApprovalContentMatches(loaded, policy) })
        : record.status === "active" && record.effectiveOn && record.effectiveOn <= coverage.start;
      if (!covered) findings.push(periodGap(record, "policy", record.effectiveOn, coverage));
    }
    if (
      record.type === "control"
      && selectedControlIds.has(record.id)
      && !["not-applicable", "retired"].includes(record.status)
    ) {
      const startsOn = record.procedureEffectiveOn || record.effectiveOn;
      const temporal = loaded.resources.some((item) => item.type === "control-coverage-review" && item.programId === target.id && item.controlId === record.id)
        ? await assessControlCoverage(loaded, record, { programId: target.id, start: coverage.start, end: coverage.end, asOf: options.asOf }) : null;
      if (temporal) for (const issue of temporal.issues) findings.push(periodFinding(
        `period.control-coverage-review.${issue.resourceId}.${stableSuffix(issue.message)}`, "Review temporal Control coverage", issue.message,
        "ready", { type: "control-coverage-review", id: issue.resourceId }, [{ kind: "command", command: `npx filegrc review-control-coverage ${record.id} --scaffold --json` }]));
      if (temporal ? !temporal.complete : record.status !== "implemented" || !startsOn || startsOn > coverage.start || (
        record.retiredOn && record.retiredOn < coverage.end
      )) {
        const gap = periodGap(record, "control procedure", startsOn, coverage);
        if (loaded.model.resources["control-coverage-review"]) gap.actions.push({ kind: "command", command: `npx filegrc review-control-coverage ${record.id} --scaffold --json` });
        findings.push(gap);
      }
    }
    if (
      record.type === "source-coverage"
      && selectedSourceFamilies.has(record.sourceFamilyId)
      && record.status !== "retired"
    ) {
      if (
        record.status !== "active"
        || !record.validFrom
        || record.validFrom > coverage.start
        || (record.validThrough && record.validThrough < coverage.end)
      ) {
        findings.push(periodGap(record, "evidence source", record.validFrom, coverage));
      }
    }
  }

  const periodThrough = [coverage.end, options.asOf].sort()[0];
  if (loaded.model.resources["reporting-route-set"]) {
    const routePeriod = await assessReportingRoutePeriod(loaded, { programId: target.id, start: coverage.start, end: periodThrough, timezone: loaded.workspace.timezone || "UTC" });
    for (const issue of routePeriod.issues) {
      const source = recordById.get(issue.resourceId);
      findings.push(periodFinding(`period.reporting-channel.${issue.code}.${issue.resourceId}.${stableSuffix(issue.message)}`, "Review reporting-channel period coverage", `${issue.message} Review the available authorization evidence for this interval and preserve actual approvals and cutovers. Do not infer an operating failure from an approval date or backdate the record.`, "ready", source ? { type: source.type, id: source.id } : { type: target.type, id: target.id }, source ? [mutationAction(source)] : []));
    }
  }
  const periodResources = loaded.resources.filter((record) => (
    record.type !== "obligation"
    || !(record.controlIds || []).length
    || record.controlIds.some((id) => selectedControlIds.has(id))
  ));
  const occurrences = planObligations(periodResources, { root: loaded.root, loaded,
    programId: options.programId,
    from: coverage.start,
    asOf: periodThrough,
    through: periodThrough,
    now: options.evaluatedAt,
    includeComplete: true,
    model: loaded.model
  });
  for (const item of occurrences.items.filter((item) => ["overdue", "blocked", "due", "proposed", "waiting"].includes(item.status))) {
    findings.push(periodFinding(
      `period.obligation.${item.key || stableSuffix(JSON.stringify(item))}`,
      item.title,
      item.timingIssue || (item.status === "waiting"
        ? item.awaitingPeriodEnd
          ? `Current member work is recorded, but the required period remains open through ${item.requiredCoverage.endsOn}; reconcile after its inclusive final day.`
          : `Current member work is recorded, but the population remains open through ${item.membershipCutoffAt}; the occurrence has not been reconciled.`
        : item.status === "proposed"
        ? "This occurrence is still a proposal because its governing policy, control, owner, or completion profile is incomplete."
        : item.status === "blocked"
          ? item.blockingReason || "This work is blocked by an unresolved source record."
        : item.status === "due"
          ? `This occurrence is open within its allowed window and must be completed by ${item.dueWindowEnd}.`
          : `The expected occurrence for ${item.dueWindowStart} through ${item.dueWindowEnd} has no accepted completion.`),
      item.status === "waiting"
        ? "waiting"
        : item.status === "overdue"
        ? "overdue"
        : item.status === "blocked"
          ? "blocked"
          : item.status === "due" ? "scheduled" : "ready",
      item.actionItemId
        ? { type: "action-item", id: item.actionItemId }
        : { type: "obligation", id: item.obligationId },
      [obligationNextAction(item)],
      item.status === "blocked"
        ? blockingDependencies(item.blockingResourceIds, recordById)
        : []
    ));
  }

  for (const entry of relevantEntries) {
    const record = entry.record;
    const history = histories.get(`data/${entry.relativePath}`) || [];
    const baseline = governedContentBaseline(record, recordById, options.asOf, loaded.model);
    const source = baseline && baseline !== record ? governedContentSource(loaded, baseline) : null;
    const operatingHistories = source?.commit ? new Map([...histories].map(([path, changes]) => [path,
      changes.filter(({ commit }) => isGitAncestor(loaded.root, commit, source.commit))])) : histories;
    const impact = await assessPeriodImpact(source?.loaded || loaded, baseline || record, operatingHistories, coverage, options.asOf);
    if (impact) {
      findings.push(periodFinding(
        `period.change.${record.type}.${record.id}`,
        impact.state === "complete" ? `Period history for ${record.title}` : `Review period impact for ${record.title}`,
        impact.message, impact.state, { type: record.type, id: record.id },
        impact.state === "complete" ? [] : [{ kind: "command", command: `npx filegrc review-period-impact ${shellArgument(record.id)} --scaffold` }]
      ));
    }
    if (record.type === "evidence") {
      const businessDate = (record.businessEventAt || record.sourceGeneratedAt || record.generatedAt || record.collectedOn)?.slice(0, 10);
      const firstCommit = history.map(({ timestamp }) => timestamp?.slice(0, 10)).filter(Boolean).sort()[0];
      if (businessDate && firstCommit && calendarDaysBetween(businessDate, firstCommit) > 7) {
        findings.push(periodFinding(
          `period.contemporaneity.evidence.${record.id}`,
          `Explain late entry for ${record.title}`,
          `The recorded source date is ${businessDate}, but the first available Git entry is ${firstCommit}. Preserve the reason for the delay and verify the original source.`,
          "ready",
          { type: "evidence", id: record.id },
          [mutationAction(record)]
        ));
      }
    }
  }
  return findings;
}

async function auditLifecycleFindings(loaded, audits, program) {
  if (!modelSupports(loaded.model, "guided-workflow")) return [];
  const target = program || resolveProgram(loaded);
  const byId = resourceIndex(loaded.resources).byId;
  const retentionRules = loaded.resources.filter((record) => record.type === "retention-schedule-item");
  const retentionRevisions = await resourceReviewRevisions(loaded, retentionRules.flatMap((rule) => retentionReviewResourceIds(rule, loaded)));
  const retentionScheduleApproved = retentionScheduleIsAuthoritative(loaded, target);
  const findings = [];
  for (const audit of audits) {
    if (!(audit.controlIds || []).length) {
      findings.push(auditLifecycleFinding(
        audit,
        "control-scope",
        "audit-readiness",
        "Select the audit control scope",
        "An audit with no selected controls cannot produce a meaningful evidence or occurrence assessment."
      ));
    }
    if (!audit.scopeRevision) {
      const workspaceControls = new Set(target?.controlIds || []);
      const omittedControls = [...workspaceControls].filter((id) => !(audit.controlIds || []).includes(id));
      findings.push(auditLifecycleFinding(
        audit,
        "scope-revision",
        "audit-readiness",
        "Review the engagement scope diff",
        `Confirm the carried-forward services, systems, categories, requirements, controls, commitments, subservices, and signatories. ${omittedControls.length} workspace controls are outside the current audit selection.`
      ));
    }
    if (audit.auditKind === "soc-2-type-2") {
      const start = coverageStart(audit.coverage);
      const end = coverageEnd(audit.coverage);
      if (!start || !end) {
        findings.push(auditLifecycleFinding(
          audit,
          "formal-period",
          "audit-readiness",
          "Record the firm-agreed Type 2 period",
          "Set the exact start and end dates before evaluating expected occurrences and source continuity."
        ));
      }
      const candidateStart = coverageStart(target?.candidateCoverage);
      if (start && candidateStart && start < candidateStart) {
        findings.push(auditLifecycleFinding(
          audit,
          "period-feasibility",
          "audit-readiness",
          "Resolve the retrospective period gap",
          `The formal period starts on ${start}, before the candidate-ready date ${candidateStart}. Identify authoritative earlier history or change the period.`
        ));
      }
    }
    const lateStage = ["report-draft", "issued", "delivered", "complete"].includes(audit.status);
    const subsequentEventsIssue = lateStage ? subsequentEventsReviewIssue(audit) : null;
    if (subsequentEventsIssue) {
      findings.push(auditLifecycleFinding(
        audit,
        "subsequent-events",
        "audit-readiness",
        "Complete the subsequent-events review",
        subsequentEventsIssue.message
      ));
    }
    const signatoryIssue = modelSupports(loaded.model, "program-scope") && lateStage
      ? signatoryAppointmentIssue(audit, byId)
      : null;
    if (signatoryIssue) {
      findings.push(auditLifecycleFinding(
        audit,
        "signatory-authority",
        "audit-readiness",
        "Confirm authorized signatories",
        signatoryIssue.message
      ));
    }
    const packetIssue = ["fieldwork", "report-draft", "issued", "delivered", "complete"].includes(audit.status)
      ? packetDeliveryIssue(audit.packetDelivery)
      : null;
    if (packetIssue) {
      findings.push(auditLifecycleFinding(
        audit,
        "packet-delivery",
        "delivery-readiness",
        "Approve and record packet delivery",
        packetIssue
      ));
    }
    if (["issued", "delivered", "complete"].includes(audit.status)) {
      const reportEvidence = loaded.resources.find((record) => record.id === audit.reportEvidenceId);
      const reportIssue = soc2ReportEvidenceIssue(reportEvidence, audit, loaded.model.modelVersion);
      if (reportIssue) {
        findings.push(auditLifecycleFinding(
          audit,
          "report-evidence",
          "audit-closure",
          "Link the exact issued SOC 2 report",
          reportIssue.message
        ));
      }
    }
    if (audit.status !== "complete") {
      const nextStep = auditClosureNextStep(audit.status);
      findings.push(auditLifecycleFinding(
        audit,
        "advance",
        "audit-closure",
        nextStep.title,
        nextStep.message
      ));
    }
    if (audit.status !== "complete") continue;
    const openRequests = loaded.resources.filter((record) => (
      record.type === "audit-request"
      && (record.auditId === audit.id || record.auditIds?.includes(audit.id))
      && !["complete", "closed", "accepted", "canceled"].includes(record.status)
    ));
    const openFindings = loaded.resources.filter((record) => (
      record.type === "finding"
      && (record.auditId === audit.id || record.auditIds?.includes(audit.id))
      && !["closed", "accepted", "remediated"].includes(record.status)
    ));
    for (const [suffix, records, noun] of [
      ["requests", openRequests, "Audit Requests"],
      ["findings", openFindings, "Findings"]
    ]) {
      if (!records.length) continue;
      findings.push(auditLifecycleFinding(
        audit,
        suffix,
        "audit-closure",
        `Resolve or accept open ${noun}`,
        `${records.length} ${noun} remain open, so this engagement cannot be treated as closed.`
      ));
    }
    const linkedRetentionCurrent = retentionScheduleApproved && (audit.retentionScheduleItemIds || []).some((id) => {
      const rule = byId.get(id);
      return rule?.type === "retention-schedule-item"
        && rule.status === "active"
        && (rule.scopeResourceIds || []).some((scopeId) => scopeId === audit.id || scopeId === target?.id)
        && retentionRuleIsCurrent(rule, retentionRevisions, byId, loaded);
    });
    const retentionClosure = loaded.model.resources.audit?.fields?.retentionScheduleItemIds
      ? ["retentionScheduleItemIds", "Link the audit retention schedule", "Link an active, current retention schedule item scoped to this Audit or its Program."]
      : ["retentionDecision", "Record the retention decision", "Record the approved retention and authorized distribution decision."];
    for (const [field, title, message] of [
      retentionClosure,
      ["carryForwardActionIds", "Review carry-forward work", "Record the next-period actions, including an explicit empty list when no carry-forward work remains."]
    ]) {
      if (field === "retentionScheduleItemIds" ? linkedRetentionCurrent : field === "carryForwardActionIds" ? Array.isArray(audit[field]) : present(audit[field])) continue;
      findings.push(auditLifecycleFinding(audit, field, "audit-closure", title, message));
    }
  }
  return findings;
}

export function packetDeliveryIssue(delivery) {
  if (!delivery) {
    return "Record the least-disclosure review, redaction decision, recipient, delivery system, exact packet revision and manifest, management approval, delivery date, and receipt.";
  }
  if (!(delivery.classificationReviewedByIds || []).length || !(delivery.approvedByIds || []).length) {
    return "Name the people who performed the least-disclosure review and approved the delivery.";
  }
  for (const [field, label] of [
    ["redactionDecision", "redaction decision"],
    ["recipient", "recipient"],
    ["deliverySystem", "delivery system"],
    ["packetCommit", "packet Git revision"],
    ["manifestChecksum", "manifest checksum"],
    ["receiptReference", "delivery receipt reference"]
  ]) {
    if (!String(delivery[field] || "").trim()) return `Record the ${label} for the delivered packet.`;
  }
  if (!/^[a-f0-9]{40}$/i.test(delivery.packetCommit)) {
    return "Record the delivered packet's exact 40-character Git commit.";
  }
  if (!/^(?:sha256:)?[a-f0-9]{64}$/i.test(delivery.manifestChecksum)) {
    return "Record the packet manifest checksum as a SHA-256 digest.";
  }
  if (
    !delivery.classificationReviewedOn
    || !delivery.approvedOn
    || !delivery.deliveredOn
    || delivery.classificationReviewedOn > delivery.approvedOn
    || delivery.approvedOn > delivery.deliveredOn
  ) {
    return "Record chronological least-disclosure review, management approval, and delivery dates.";
  }
  return null;
}

function normalizeFinding(code, item, context) {
  const state = findingState(item.status);
  const subject = item.subject || (item.resourceType
    ? { type: item.resourceType, ...(item.resourceId ? { id: item.resourceId } : {}) }
    : null);
  const dependencies = (item.unresolvedAssignments || []).map((assignment) => ({
    type: assignment.resourceType,
    id: assignment.resourceId,
    reasons: assignment.reasons || []
  }));
  dependencies.push(...(item.sharedPrerequisiteIds || []).map((id) => ({ key: `program.${item.programId || context.programId}.${context.stage}.${id}`, id })));
  return {
    key: code,
    code,
    assessment: context.assessment,
    stage: context.stage,
    ...(context.auditId ? { auditId: context.auditId } : {}),
    state,
    severity: findingSeverity(state, context.assessment),
    title: item.title,
    message: item.message,
    ...(item.dependentResources ? { dependentResources: item.dependentResources, programId: item.programId } : {}),
    ...(item.nextSteps?.length ? { nextSteps: item.nextSteps } : {}),
    ...(item.preparationChecks ? { preparationChecks: item.preparationChecks, preparationPhase: item.preparationPhase } : {}),
    ...(item.implementationState ? {
      implementationState: item.implementationState,
      launchChecks: item.launchChecks,
      implementationAssertion: item.implementationAssertion
    } : {}),
    ...(item.checks ? { unmetChecks: Object.entries(item.checks)
      .filter(([, passed]) => passed === false)
      .map(([name]) => name) } : {}),
    ...(item.resourceId ? { resourceId: item.resourceId } : {}),
    ...(item.destination ? { destination: item.destination } : {}),
    ...(item.createResourceType ? { createResourceType: item.createResourceType } : {}),
    ...(item.sourceResourceIds ? { sourceResourceIds: item.sourceResourceIds } : {}),
    ...(item.informationTypeId ? { informationTypeId: item.informationTypeId } : {}),
    ...(item.affectedResourceIds ? { affectedResourceIds: item.affectedResourceIds } : {}),
    ...(item.retentionScopeResourceIds ? { retentionScopeResourceIds: item.retentionScopeResourceIds } : {}),
    ...(item.retentionScheduleItemIds ? { retentionScheduleItemIds: item.retentionScheduleItemIds } : {}),
    ...(item.staleResourceIds ? { staleResourceIds: item.staleResourceIds } : {}),
    ...(subject ? { subject } : {}),
    dependencies,
    actions: (item.commands || []).map((command) => ({
      kind: "command",
      command
    }))
  };
}

function mutationAction(record) {
  return {
    kind: "command",
    command: `npx filegrc get ${shellArgument(record.id)} --mutation`
  };
}

function findingState(status) {
  if (status === "action") return "ready";
  if (status === "later") return "scheduled";
  if (status === "external") return "waiting-external";
  if (status === "info") return "not-applicable";
  return status || "ready";
}

function findingSeverity(state, assessment) {
  if (state === "overdue") return "error";
  if (["ready", "blocked"].includes(state)) {
    return ["period-health", "audit-readiness", "delivery-readiness"].includes(assessment)
      ? "error"
      : "warning";
  }
  return "info";
}

function buildWorkItems(records, obligationPlan, options) {
  const byId = new Map(records.map((record) => [record.id, record]));
  const items = obligationPlan.items.map((item) => obligationWorkItem(item, byId, options.asOf, options.programId));
  const obligationSources = new Set(items
    .map((item) => item.source?.id)
    .filter(Boolean));
  items.push(...sourceDeadlineWorkItems(records, { ...options, obligationPlan, excludedSourceIds: obligationSources }));
  return uniqueByKey(items);
}

function obligationWorkItem(item, byId, asOf, programId) {
  const subjectId = item.subjectResourceId
    || (item.scopeResourceIds?.length === 1 ? item.scopeResourceIds[0] : null);
  const subjectRecord = subjectId ? byId.get(subjectId) : null;
  const due = item.dueWindowEndAt || item.dueWindowEnd;
  return {
    key: `obligation:${item.key || item.actionItemId || item.obligationId}${subjectId ? `:${subjectId}` : ""}`,
    kind: item.kind === "calendar" ? "obligation-occurrence" : "assigned-work",
    source: {
      type: item.actionItemId ? "action-item" : item.occurrenceId ? "obligation-occurrence" : "obligation",
      id: item.actionItemId || item.occurrenceId || item.obligationId
    },
    ...(subjectId ? { subject: { type: subjectRecord?.type || "unknown", id: subjectId } } : {}),
    title: item.title,
    ownerIds: item.ownerIds || item.assigneeIds || [],
    ...(item.dueWindowStart ? { availableOn: item.dueWindowStart } : {}),
    ...(due ? { dueOn: due } : {}),
    state: item.status,
    ...(item.timingStatus ? { timingStatus: item.timingStatus } : {}),
    priority: workPriority(item.status, due?.slice(0, 10), asOf),
    scope: item.scopeResourceIds || (subjectId ? [subjectId] : []),
    blockingReason: item.blockingReason || item.reason || null,
    dependencies: blockingDependencies(item.blockingResourceIds, byId),
    ...(item.ruleId ? {
      timingIssue: item.timingIssue || null,
      membershipFinal: item.membershipFinal,
      membershipCutoffAt: item.membershipCutoffAt,
      memberWorkComplete: item.memberWorkComplete,
      awaitingPopulationCutoff: item.awaitingPopulationCutoff,
      awaitingPeriodEnd: item.awaitingPeriodEnd,
      periodFinal: item.periodFinal,
      requiredCoverage: item.requiredCoverage || null
    } : {}),
    requiredCompletionProfile: item.completionProfile || item.activityType || null,
    completionProfile: {
      activityType: item.activityType || null,
      profileId: item.completionProfile || null,
      resourceTypes: item.completionResourceTypes || []
    },
    nextAction: obligationNextAction(item, programId)
  };
}

function obligationNextAction(item, programId) {
  const programOption = programId ? ` --program ${shellArgument(programId)}` : "";
  if (item.actionItemId) {
    if (item.kind === "action" || item.status === "blocked") {
      return {
        kind: "command",
        command: `npx filegrc get ${shellArgument(item.actionItemId)} --mutation`
      };
    }
    return {
      kind: "command",
      command: `npx filegrc complete-action ${shellArgument(item.actionItemId)} --scaffold --completed-on YYYY-MM-DD${programOption}`
    };
  }
  if (item.ruleId && item.timingIssue) return {
    kind: "command", message: item.timingIssue,
    command: `npx filegrc guide obligation-rule --json`
  };
  if (item.ruleId && ["proposed", "approved"].includes(item.ruleStatus)) {
    return {
      kind: "command",
      command: `npx filegrc activate-obligation-rule ${shellArgument(item.ruleId)} --scaffold`
    };
  }
  if (item.programBlocker) {
    return {
      kind: "command",
      command: `npx filegrc get ${shellArgument(item.programBlocker.id)} --mutation`
    };
  }
  if (item.ruleId) {
    return {
      kind: "command",
      ...(item.awaitingPeriodEnd ? { message: `Work is recorded for the current population. Reconcile after the full inclusive period ends on ${item.requiredCoverage.endsOn}.` } : item.awaitingPopulationCutoff ? { message: `Work is recorded for the current population. Reconcile after ${item.membershipCutoffAt}; include any additional eligible members through that cutoff.` } : {}),
      command: `npx filegrc reconcile-obligation ${shellArgument(item.obligationId)} --scaffold --window-start ${shellArgument(item.dueWindowStart)}${item.status === "complete" ? " --correct-finalized" : ""}${programOption}`
    };
  }
  return {
    kind: "command",
    command: `npx filegrc complete ${shellArgument(item.obligationId)} --scaffold --window-start ${shellArgument(item.dueWindowStart)} --completed-on YYYY-MM-DD${programOption}`
  };
}


function blockingDependencies(ids = [], byId) {
  return ids.map((id) => {
    const record = byId.get(id);
    return {
      type: record?.type || "unknown",
      id,
      reasons: ["Resolve this prerequisite before continuing the blocked work."]
    };
  });
}

function buildAssessments({ program, audits, auditPreparations, obligationPlan, workQueue, findings, validation, coverage }) {
  const scopeStage = program.stages.find((stage) => stage.id === "scope");
  const configurationReady = stageComplete(scopeStage);
  const evidenceReady = program.evidenceReady;
  const periodFindings = findings.filter((finding) => finding.assessment === "period-health");
  const periodStarted = evidenceReady && Boolean(coverage?.start && coverage?.end);
  const periodHealthy = periodStarted
    && workQueue.counts.overdue === 0
    && workQueue.counts.blocked === 0
    && !periodFindings.some((finding) => blockingFinding(finding) || finding.state === "waiting");
  const auditValues = Object.values(auditPreparations);
  const auditReady = audits.length > 0
    && auditValues.every((preparation) => preparation.status === "management-ready");
  const deliveryReady = auditReady && audits.every((audit) => (
    ["fieldwork", "report-draft", "issued", "delivered", "complete"].includes(audit.status)
  )) && !findings.some((finding) => finding.assessment === "delivery-readiness" && blockingFinding(finding));
  const auditClosed = audits.length > 0
    && audits.every((audit) => audit.status === "complete")
    && !findings.some((finding) => finding.assessment === "audit-closure" && blockingFinding(finding));
  const deliveryFindingKeys = findingKeys(findings, "delivery-readiness");
  const policyActivations = program.policyActivations || [];
  const documentActivations = program.documentActivations || [];
  const trainingActivations = program.trainingActivations || [];
  const policiesOperating = policyActivations.length > 0
    && policyActivations.every(({ state }) => state === "active-and-operating");
  return {
    structuralValidity: assessment(
      validation.ok ? "complete" : "needs-work",
      validation.ok ? "Workspace records pass structural validation." : "Workspace structure or relationships need work.",
      findingKeys(findings, "structural-validity")
    ),
    programConfiguration: assessment(
      configurationReady ? "complete" : "needs-work",
      configurationReady ? "Program scope and ownership are configured." : "Program scope or ownership still needs work.",
      findingKeys(findings, "program-configuration", ({ key, stage }) => (
        key.startsWith("program.") && stage === "scope"
      ))
    ),
    evidenceReadiness: assessment(
      evidenceReady ? "complete" : "needs-work",
      evidenceReady ? "Evidence collection can begin." : "Evidence collection prerequisites remain.",
      findingKeys(findings, "program-configuration", ({ key }) => key.startsWith("program."))
    ),
    policyActivation: {
      status: policiesOperating ? "complete" : policyActivations.length ? "needs-work" : "not-started",
      message: policiesOperating
        ? "Every required Policy is active and operating."
        : policyActivations.length
          ? "Review the per-Policy implementation gaps, select the approved Policies, and confirm the Step 3 activation cutover."
          : "Approve the required Policies before activation assessment begins.",
      findingKeys: findingKeys(findings, "program-configuration", ({ key }) => key.includes(".policy-activation-")),
      policies: policyActivations
    },
    documentActivation: {
      status: documentActivations.length && documentActivations.every(({ state }) => state === "active-and-operating")
        ? "complete"
        : documentActivations.length ? "needs-work" : "not-started",
      message: documentActivations.length && documentActivations.every(({ state }) => state === "active-and-operating")
        ? "Every required governed Document is separately approved, activated, effective, and operating."
        : documentActivations.length
          ? "Approve required program Documents in Step 2, implement their linked requirements, then activate their exact revisions in Step 3."
          : "No required governed Document activation is configured.",
      findingKeys: findingKeys(findings, "program-configuration", ({ key }) => key.includes(".document-")),
      documents: documentActivations
    },
    trainingActivation: {
      status: trainingActivations.length && trainingActivations.every(({ state }) => state === "active-and-operating")
        ? "complete"
        : trainingActivations.length ? "needs-work" : "not-started",
      message: trainingActivations.length && trainingActivations.every(({ state }) => state === "active-and-operating")
        ? "Every required Training record is separately approved, activated, effective, scheduled, and operating."
        : trainingActivations.length
          ? "Approve Training in Step 2, implement its Controls and assignment Obligation, then activate its exact revision in Step 3."
          : "No required Training activation is configured.",
      findingKeys: findingKeys(findings, "program-configuration", ({ key }) => key.includes(".training-")),
      training: trainingActivations
    },
    policyLibraryReview: {
      status: program.policyLibraryProposals?.length ? "review" : "current",
      message: program.policyLibraryProposals?.length
        ? "Optional starter-library review proposals are available. Existing content is unchanged."
        : "No starter-library review proposal applies.",
      findingKeys: [],
      proposals: program.policyLibraryProposals || []
    },
    periodHealth: assessment(
      !periodStarted ? "not-started" : periodHealthy ? "complete" : "at-risk",
      !evidenceReady
        ? "Period health starts after the Evidence Ready gate."
        : !coverage?.start || !coverage?.end
          ? "Select the candidate or formal period before checking period health."
          : periodHealthy
            ? "No current period-health blockers were found."
            : "The candidate or operating period has blockers.",
      periodStarted ? findingKeys(findings, "period-health") : []
    ),
    auditReadiness: assessment(
      auditReady ? "complete" : audits.length ? "needs-work" : "not-started",
      auditReady ? "Management audit preparation is complete." : audits.length ? "Audit preparation remains." : "No audit engagement is selected.",
      findingKeys(findings, "audit-readiness")
    ),
    deliveryReadiness: assessment(
      deliveryReady
        ? "complete"
        : auditReady || deliveryFindingKeys.length ? "needs-work" : "not-started",
      deliveryReady
        ? "The engagement is ready for packet delivery review."
        : auditReady || deliveryFindingKeys.length
          ? "Complete the delivery checks before sending the packet."
          : "Packet delivery starts after management audit preparation is complete.",
      auditReady || deliveryFindingKeys.length ? deliveryFindingKeys : []
    ),
    auditClosure: assessment(
      auditClosed ? "complete" : audits.length ? "needs-work" : "not-started",
      auditClosed ? "All selected audits are closed." : "Audit closure remains.",
      findingKeys(findings, "audit-closure")
    )
  };
}

function assessment(status, message, findingKeysValue) {
  return { status, message, findingKeys: findingKeysValue };
}

function stageComplete(stage) {
  return Boolean(stage) && !stage.items.some((item) => item.status === "action");
}

function findingKeys(findings, assessmentName, predicate = () => true) {
  return findings
    .filter((finding) => (
      finding.assessment === assessmentName
      && blockingFinding(finding)
      && predicate(finding)
    ))
    .map((finding) => finding.key);
}

function blockingFinding(finding) {
  return ["blocked", "overdue", "ready"].includes(finding.state);
}

function recommendedAction(findings, workItems, program) {
  const firstProgramAction = program?.firstAction;
  if (firstProgramAction) {
    const preferred = findings.find((finding) => (
      finding.key.startsWith("program.")
      && finding.key.endsWith(`.${firstProgramAction.id}`)
      && blockingFinding(finding)
    ));
    if (preferred) return preferred;
  }
  return [...findings.filter(blockingFinding), ...workItems.filter((item) => activeWork(item) && item.state !== "waiting")]
    .sort(compareRecommended)[0] || null;
}

function compareRecommended(left, right) {
  const leftPriority = left.priority ?? findingPriority(left);
  const rightPriority = right.priority ?? findingPriority(right);
  return leftPriority - rightPriority || left.key.localeCompare(right.key);
}

function compareFindings(left, right) {
  return compareRecommended(left, right);
}

function compareWorkItems(left, right) {
  return compareRecommended(left, right);
}

function findingPriority(finding) {
  if (finding.state === "overdue") return 0;
  if (finding.state === "ready") return finding.severity === "error" ? 10 : 20;
  if (finding.state === "blocked") return 30;
  if (finding.severity === "error") return 10;
  if (finding.state === "waiting-external") return 40;
  if (finding.state === "scheduled") return 50;
  return 90;
}


function activeWork(item) {
  return !["canceled", "complete", "not-applicable", "superseded"].includes(item.state);
}







function candidateCoverage(workspace) {
  const coverage = workspace?.candidateCoverage;
  if (!coverage) return null;
  return {
    kind: coverage.kind,
    start: coverageStart(coverage),
    end: coverageEnd(coverage)
  };
}

function normalizeCoverage(coverage) {
  if (!coverage) return null;
  const start = coverage.start || coverage.startsOn || coverage.on || null;
  const end = coverage.end || coverage.endsOn || coverage.on || null;
  return {
    kind: coverage.kind || (start === end ? "as-of" : "range"),
    start,
    end
  };
}

function periodFinding(key, title, message, state, subject, actions, dependencies = []) {
  return {
    key,
    code: key,
    assessment: "period-health",
    stage: "operation",
    state,
    severity: findingSeverity(state, "period-health"),
    requiredness: "required",
    title,
    message,
    subject,
    dependencies,
    actions
  };
}

function auditClosureNextStep(status) {
  const steps = {
    planned: {
      title: "Record the agreed engagement and start audit preparation",
      message: "Read the signed engagement terms, link them, record the agreed scope and management acknowledgement, then move the audit to in progress. Ask for missing terms or acknowledgement only if unavailable."
    },
    "in-progress": {
      title: "Begin fieldwork",
      message: "Finish management preparation, record the fieldwork dates agreed with the CPA firm, and move the audit to fieldwork when testing begins. Ask for the dates only if they are not in the engagement correspondence."
    },
    fieldwork: {
      title: "Finish fieldwork and prepare the report",
      message: "Resolve management audit requests, record the approved packet delivery, and move the audit to report draft when fieldwork is complete."
    },
    "report-draft": {
      title: "Complete the report-date review",
      message: "Complete the subsequent-events review and final management representations, then wait for the CPA firm to issue its report."
    },
    issued: {
      title: "Record final report delivery",
      message: "Read the issued report and delivery record, enter the opinion, report date, authorized recipient, and receipt, then move the audit to delivered. Ask only for missing delivery facts."
    },
    delivered: {
      title: "Close the audit",
      message: "Resolve or accept open requests and findings, record retention and carry-forward decisions, then move the audit to complete."
    }
  };
  return steps[status] || {
    title: "Advance the audit",
    message: "Review the audit record, complete the current lifecycle requirements, and record the next status."
  };
}

function periodGap(record, noun, startsOn, coverage) {
  const timing = startsOn
    ? `Its recorded start is ${startsOn}, after the period begins on ${coverage.start}, or it does not remain effective through ${coverage.end}.`
    : `It has no effective start that covers ${coverage.start} through ${coverage.end}.`;
  return periodFinding(
    `period.coverage.${record.type}.${record.id}`,
    `${record.title}: continuous ${noun} coverage`,
    timing,
    "ready",
    { type: record.type, id: record.id },
    [mutationAction(record)]
  );
}

function auditLifecycleFinding(audit, suffix, assessmentName, title, message) {
  const key = `audit.${audit.id}.lifecycle.${suffix}`;
  return {
    key,
    code: key,
    assessment: assessmentName,
    stage: assessmentName === "audit-closure" ? "auditor" : "deliver",
    auditId: audit.id,
    state: "ready",
    severity: "warning",
    requiredness: "required",
    title,
    message,
    subject: { type: "audit", id: audit.id },
    dependencies: [],
    actions: [mutationAction(audit)]
  };
}

function calendarDaysBetween(start, end) {
  return Math.floor((Date.parse(`${end}T00:00:00Z`) - Date.parse(`${start}T00:00:00Z`)) / 86_400_000);
}

function safeGitSummary(root) {
  try {
    return getGitSummary(root);
  } catch {
    return {};
  }
}

function countBy(items, field) {
  return items.reduce((counts, item) => {
    const key = item[field] || "unknown";
    counts[key] = (counts[key] || 0) + 1;
    return counts;
  }, {});
}

function keyed(items = []) {
  return new Map(items.map((item) => [item.key, item]));
}

function changedAssessments(before, after) {
  const changes = [];
  for (const key of new Set([...Object.keys(before), ...Object.keys(after)])) {
    if (before[key]?.status === after[key]?.status) continue;
    changes.push({
      assessment: key,
      before: before[key]?.status || null,
      after: after[key]?.status || null
    });
  }
  return changes;
}

function changedItems(before, after) {
  const added = [];
  const removed = [];
  const changed = [];
  for (const [key, item] of after) {
    if (!before.has(key)) added.push(item);
    else if (before.get(key).state !== item.state) {
      changed.push({ key, before: before.get(key).state, after: item.state });
    }
  }
  for (const [key, item] of before) {
    if (!after.has(key)) removed.push(item);
  }
  return { added, removed, changed };
}

function uniqueByKey(items) {
  return [...new Map(items.map((item) => [item.key, item])).values()];
}

function shellArgument(value) {
  const text = String(value);
  return /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(text)
    ? text
    : `'${text.replaceAll("'", "'\\''")}'`;
}

function recordAssessment(record, model) {
  const stage = workflowStageForRecord(record, model);
  if (stage === "audit") return "audit-readiness";
  if (stage === "operate") return "period-health";
  return "program-configuration";
}

export function workflowStageForRecord(record, model) {
  const type = record.type;
  if (documentIsAuditSpecific(record, model)) return "audit";
  if (type === "source-coverage") return "controls";
  const stage = resourceProgramContext(type, model)?.id;
  if (stage === "run") return "operate";
  if (stage) return stage;
  return "operate";
}

function recordStage(record, model) {
  return workflowStageForRecord(record, model);
}

function appointmentRequiredness(record, model) {
  return model.appointmentTemplates?.[record.appointmentKind]?.requiredness || "conditional";
}

function present(value) {
  if (value === undefined || value === null || value === "") return false;
  if (Array.isArray(value)) return value.length > 0;
  if (typeof value === "object") return Object.keys(value).length > 0;
  return true;
}

function fieldLabel(value) {
  return String(value)
    .replace(/[-_]+/g, " ")
    .replace(/([a-z])([A-Z])/g, "$1 $2")
    .replace(/^./, (letter) => letter.toUpperCase());
}

function pathKey(value) {
  return String(value || "workspace")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ".")
    .replace(/^\.|\.$/g, "");
}

function stableSuffix(value) {
  let hash = 2166136261;
  for (const character of String(value || "")) {
    hash ^= character.codePointAt(0);
    hash = Math.imul(hash, 16777619);
  }
  return (hash >>> 0).toString(36);
}

function rankingReason(item) {
  if (item.state === "overdue") return "Ranked first because it is overdue.";
  if (item.state === "expired") return "Ranked first because it is expired.";
  if (item.state === "ready" || item.state === "due") return "Ranked before blocked work because it can be acted on now.";
  if (item.state === "blocked") return "Ranked after ready work because its named prerequisite must be resolved first.";
  if (item.severity === "error") return "Ranked before warning-level work because it blocks a named assessment.";
  return "Ranked by due date, workflow state, and stable item key.";
}

function workflowContext(loaded, options) {
  const workspace = loaded.workspace
    || loaded.resources.find((record) => record.type === "workspace");
  const selectedAuditRecords = selectedAudits(loaded.resources, options.auditId);
  const programRecord = resolveProgram(loaded, options.programId || (options.auditId ? selectedAuditRecords[0]?.programId : undefined));
  if (options.auditId && selectedAuditRecords[0]?.programId && selectedAuditRecords[0].programId !== programRecord.id) {
    throw new Error(`Audit "${options.auditId}" belongs to Program "${selectedAuditRecords[0].programId}", not "${programRecord.id}".`);
  }
  const audits = modelSupports(loaded.model, "program-scope")
    ? selectedAuditRecords.filter(({ programId }) => programId === programRecord.id)
    : selectedAuditRecords;
  const timezone = options.timezone || workspace?.timezone || "UTC";
  const asOf = options.asOf || currentCalendarDate(timezone);
  const evaluatedAt = options.evaluatedAt || options.now || new Date().toISOString();
  return { workspace, audits, programRecord, timezone, asOf, evaluatedAt };
}

// Calculate the same queue without constructing unrelated readiness reports.
// Record validation and temporal reclassification remain the full shared checks.
export async function getWorkItems(input = process.cwd(), options = {}) {
  return withAssessmentGitCache(() => withAssessmentCache(async () => {
    const loaded = input?.resources && input?.model && input?.entries ? input : await loadWorkspace(input);
    const { audits, programRecord, asOf, evaluatedAt } = workflowContext(loaded, options);
    const rawValidation = options.validation || await validateWorkspace(loaded);
    const coverage = normalizeCoverage(options.auditId ? audits[0]?.coverage : options.coverage || programRecord?.candidateCoverage);
    const validation = reclassifyTemporalValidation(rawValidation, loaded, { programId: programRecord.id, auditId: options.auditId, coverage });
    const obligationPlan = options.obligations || planObligations(loaded.resources, { root: loaded.root, loaded,
      programId: programRecord.id, asOf, through: options.through || asOf, now: evaluatedAt,
      includeComplete: Boolean(options.includeComplete), model: loaded.model
    });
    return buildWorkItems(loaded.resources, obligationPlan, {
      asOf, includeComplete: Boolean(options.includeComplete), programId: programRecord.id,
      program: programRecord, model: loaded.model, validationOk: validation.ok
    }).map(item => ({ ...item, notificationContacts: notificationContacts(item.ownerIds, loaded.resources) })).sort(compareWorkItems);
  }));
}

// Hosted queue readers need full validation and current work, without the
// unrelated setup, audit-preparation, and guided-readiness reports.
export async function assessWorkItems(input = process.cwd(), options = {}) {
  return withAssessmentGitCache(() => withAssessmentCache(async () => {
    const loaded = input?.resources && input?.model && input?.entries ? input : await loadWorkspace(input);
    const timed = async (stage, calculate) => {
      options.onStage?.(stage);
      const started = performance.now();
      try { return await calculate(); }
      finally { options.onTiming?.(stage, performance.now() - started); }
    };
    const validation = await timed("validation", () => validateWorkspace(loaded));
    const workItems = validation.ok
      ? await timed("assessment", () => getWorkItems(loaded, { ...options, validation }))
      : null;
    return { contractVersion: WORKFLOW_CONTRACT_VERSION, dataModelVersion: loaded.model.modelVersion, validation, workItems };
  }));
}
