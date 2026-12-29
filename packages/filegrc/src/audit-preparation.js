import { readFile } from "node:fs/promises";
import { modelSupports } from "../model/index.js";
import { applicabilityReviewIsCurrent, createApplicabilityScopeIndex } from "./applicability-scope.js";
import { selectDefaultAudit } from "./audit-selection.js";
import { openPlaceholderCount, substantiveMarkdown } from "./content-readiness.js";
import {
  coverageContains,
  coverageEnd,
  coverageLabel,
  coverageMatches,
  coverageOverlaps,
  coverageStart
} from "./coverage.js";
import { createResource, createResources, deleteResource, updateResource } from "./files.js";
import { getChangedDataPathsSinceRevision, getFileAtRevision, hasGitRevision } from "./git.js";
import { createResourceId } from "./id.js";
import { planObligations } from "./obligations.js";
import { currentPartyPeople, partiesIndependent } from "./parties.js";
import { resolveDataPath } from "./paths.js";
import { assessProgramReadiness } from "./program-readiness.js";
import { markdownEntries } from "./resource-markdown.js";
import { contentRevisionBindingsMatch, governedDocumentIsOperating } from "./program-lifecycle.js";
import {
  auditorWasEngaged,
  missingSoc2References,
  personWasActiveOn,
  recordWasInUseDuringAudit,
  REQUIRED_SOC2_DESCRIPTION_REFERENCES,
  REQUIRED_SOC2_SECURITY_REFERENCES,
  signatoryAppointmentIssue,
  subsequentEventsReviewIssue
} from "./soc2.js";
import { currentCalendarDate } from "./time.js";
import { loadWorkspace } from "./workspace.js";
import { calculateRevision } from "./revisions.js";

const NON_EVIDENCE_RECORD_TYPES = new Set([
  "audit",
  "audit-population",
  "audit-request",
  "commitment",
  "complementary-control",
  "control",
  "control-test",
  "document",
  "evidence",
  "framework",
  "obligation",
  "organization",
  "person",
  "policy",
  "renderer-settings",
  "requirement",
  "system",
  "team",
  "training",
  "vendor",
  "workspace"
]);
export async function assessAuditPreparation(input, options = {}) {
  const loaded = input?.resources && input?.model && input?.entries
    ? input
    : await loadWorkspace(input);
  const records = loaded.resources;
  const byId = new Map(records.map((record) => [record.id, record]));
  const audits = records.filter((record) => record.type === "audit");
  const calendarAsOf = options.asOf || currentCalendarDate(loaded.workspace?.timezone || "UTC");
  const audit = options.auditId
    ? audits.find((record) => record.id === options.auditId)
    : options.selectDefault === false
      ? null
      : selectDefaultAudit(options.programId && modelSupports(loaded.model, "program-scope")
        ? audits.filter((record) => record.programId === options.programId)
        : audits, calendarAsOf);
  if (options.auditId && !audit) throw new Error(`Audit "${options.auditId}" was not found.`);
  if (audit && options.programId && modelSupports(loaded.model, "program-scope") && audit.programId !== options.programId) {
    throw new Error(`Audit "${audit.id}" does not belong to Program "${options.programId}".`);
  }

  const formalPeriodEnd = audit?.auditKind === "soc-2-type-2" ? coverageEnd(audit.coverage) : null;
  const readinessAsOf = formalPeriodEnd && formalPeriodEnd < calendarAsOf ? formalPeriodEnd : calendarAsOf;
  const programReadiness = options.programReadiness || await assessProgramReadiness(loaded, {
    asOf: readinessAsOf,
    generatedAt: options.generatedAt,
    programId: audit?.programId || options.programId,
    auditId: audit?.id
  });
  const documentActivations = audit && modelSupports(loaded.model, "governed-document-activation")
    ? await auditDocumentActivationAssessments(loaded, audit, byId, calendarAsOf)
    : [];
  const stages = [
    programFoundationStage(programReadiness, loaded.workspace, audit),
    engagementStage(audit, byId, programReadiness),
    scopeStage(loaded, audit, records, byId, programReadiness)
  ];
  const fieldworkSections = audit
    ? [
        await documentsStage(loaded, audit, byId, calendarAsOf),
        evidenceStage(audit, records, byId, loaded.model),
        populationsStage(audit, records, byId, loaded.model),
        occurrenceContinuityStage(audit, records, loaded.model, programReadiness.asOf, loaded.root, loaded)
      ]
    : [];
  stages.push(fieldworkStage(audit, fieldworkSections, programReadiness));
  stages.push(auditorStage(audit, byId, loaded.model.modelVersion));

  for (const stage of stages) {
    stage.counts = countStatuses(stage.items);
    stage.status = stage.counts.action ? "action" : stage.counts.later ? "later" : "complete";
  }
  const items = stages.flatMap((stage) => stage.items);
  const counts = countStatuses(items);
  const progressUnits = items.flatMap((current) => (
    current.progressUnit === false || ["external", "info", "later"].includes(current.status)
      ? []
      : current.progressUnits?.length ? current.progressUnits : [current]
  )).filter((current) => !["external", "info", "later"].includes(current.status));
  const completedProgressUnits = progressUnits.filter((current) => current.status === "complete");
  return {
    schemaVersion: 1,
    generatedAt: options.generatedAt || new Date().toISOString(),
    audit: audit ? auditSummary(audit) : null,
    status: !audit ? "not-started" : counts.action ? "needs-work" : "management-ready",
    progress: {
      complete: completedProgressUnits.length,
      total: progressUnits.length,
      percent: progressUnits.length ? Math.round((completedProgressUnits.length / progressUnits.length) * 100) : 0
    },
    counts,
    canInitialize: Boolean(audit
      && ["soc-2-type-1", "soc-2-type-2"].includes(audit.auditKind)
      && coverageStart(audit.coverage)
      && coverageEnd(audit.coverage)
      && initializationNeeded(audit, records, loaded.model)),
    documentActivations,
    stages
  };
}

export async function assessAuditDocumentActivations(input = process.cwd(), options = {}) {
  const loaded = input?.resources && input?.model && input?.entries
    ? input
    : await loadWorkspace(input);
  if (!modelSupports(loaded.model, "governed-document-activation")) return [];
  const audit = loaded.resources.find((record) => record.type === "audit" && record.id === options.auditId);
  if (!audit) throw new Error(`Audit "${options.auditId || ""}" was not found.`);
  const byId = new Map(loaded.resources.map((record) => [record.id, record]));
  const asOf = options.asOf || currentCalendarDate(loaded.workspace.timezone);
  return auditDocumentActivationAssessments(loaded, audit, byId, asOf);
}

export async function prepareAuditWorkspace(input, options = {}) {
  const loaded = await loadWorkspace(input);
  const audit = loaded.resources.find((record) => record.type === "audit" && record.id === options.auditId);
  if (!audit) throw new Error(`Audit "${options.auditId || ""}" was not found.`);
  if (!["soc-2-type-1", "soc-2-type-2"].includes(audit.auditKind)) {
    throw new Error("Audit preparation requires a SOC 2 Type 1 or Type 2 engagement.");
  }
  if (audit.auditKind === "soc-2-type-2" && audit.coverage?.kind !== "range") {
    throw new Error("Set the Type 2 audit period before initializing audit preparation.");
  }
  if (audit.auditKind === "soc-2-type-1" && audit.coverage?.kind !== "as-of") {
    throw new Error("Set the Type 1 as-of date before initializing audit preparation.");
  }

  const model = loaded.model.auditReadiness || {};
  const auditEntry = loaded.entries.find((entry) => entry.record.id === audit.id);
  const auditRevision = calculateRevision("content", auditEntry.source);
  const documents = loaded.resources.filter((record) => record.type === "document");
  const nextAudit = { ...audit };
  const linkedDocuments = [];
  const createdDocuments = [];
  const existingIds = loaded.resources.map((record) => record.id);
  try {
    for (const definition of applicableManagementDocuments(audit, model)) {
      const linked = nextAudit[definition.field]
        ? documents.find((record) => record.id === nextAudit[definition.field])
        : null;
      if (linked && linked.template !== true) continue;
      const template = linked
        || documents.find((record) => record.documentKind === definition.kind && record.template === true)
        || documents.find((record) => record.documentKind === definition.kind);
      if (!template) continue;
      const source = await primaryMarkdown(loaded, template);
      if (!source) throw new Error(`The ${definition.title} template has no Markdown content.`);
      const id = createResourceId("document", `${audit.id} ${definition.kind}`, existingIds);
      existingIds.push(id);
      const document = engagementDocument(template, definition, audit, id);
      const content = materializeManagementMarkdown(source, audit, loaded.resources);
      await createResource(loaded.root, document, { content: { content } });
      documents.push(document);
      createdDocuments.push(document);
      nextAudit[definition.field] = id;
      linkedDocuments.push(id);
    }
  } catch (error) {
    for (const document of createdDocuments.reverse()) {
      await deleteResource(loaded.root, document.type, document.id).catch(() => {});
    }
    throw error;
  }

  const existingKinds = new Set(loaded.resources
    .filter((record) => record.type === "audit-population" && record.auditId === audit.id)
    .map((record) => record.populationKind));
  const selectedControls = (audit.controlIds || [])
    .map((id) => loaded.resources.find((record) => record.id === id))
    .filter(Boolean);
  const v4 = modelSupports(loaded.model, "program-scope");
  const sourceSystems = loaded.resources.filter((record) => record.type === (v4 ? "component" : "system"));
  const populations = (audit.auditKind === "soc-2-type-2"
    ? applicablePopulationTemplates(audit, loaded.resources, model.populationTemplates || [])
    : [])
    .filter((template) => !existingKinds.has(template.kind))
    .map((template) => {
      const id = createResourceId(
        "audit-population",
        `${template.kind} ${audit.id}`,
        existingIds
      );
      existingIds.push(id);
      const controlIds = selectedControls
        .filter((control) => (template.controlCodes || []).includes(control.code))
        .map((control) => control.id);
      const matchingSources = sourceSystems.filter((system) => (
        (system.evidenceSourceKinds || []).includes(template.sourceKind)
      ));
      return {
        id,
        type: "audit-population",
        title: template.title,
        status: "planned",
        auditId: audit.id,
        populationKind: template.kind,
        coverage: structuredClone(audit.coverage),
        ownerIds: [...audit.ownerIds],
        ...(controlIds.length ? { controlIds } : {}),
        ...(matchingSources.length === 1 ? { [v4 ? "sourceComponentId" : "sourceSystemId"]: matchingSources[0].id } : {}),
        reconciliationSummary: `Authoritative source to confirm: ${template.sourcePrompt}. ${template.timing || ""}`.trim()
      };
    });

  try {
    if (populations.length) await createResources(loaded.root, populations);
    if (JSON.stringify(nextAudit) !== JSON.stringify(audit)) {
      await updateResource(loaded.root, "audit", audit.id, nextAudit, { expectedRevision: auditRevision });
    }
  } catch (error) {
    for (const population of populations.reverse()) {
      await deleteResource(loaded.root, population.type, population.id).catch(() => {});
    }
    for (const document of createdDocuments.reverse()) {
      await deleteResource(loaded.root, document.type, document.id).catch(() => {});
    }
    throw error;
  }
  return {
    auditId: audit.id,
    linkedDocumentIds: linkedDocuments,
    createdDocumentIds: createdDocuments.map((record) => record.id),
    createdPopulationIds: populations.map((record) => record.id)
  };
}

function scopeStage(loaded, audit, records, byId, programReadiness) {
  const items = [];
  if (!audit) {
    items.push(item(
      "formal-period",
      "later",
      "Confirm the formal report scope and period",
      "Create the engagement after selecting a CPA firm. Keep operating the management program and preserving evidence in the meantime.",
      { type: "audit" }
    ));
    return stage("period", "Confirm the Formal Period", "Record the auditor-agreed report scope and dates without overwriting management's candidate period.", items);
  }

  const periodComplete = audit.auditKind === "soc-2-type-2"
    ? audit.coverage?.kind === "range"
    : audit.auditKind === "soc-2-type-1"
      ? audit.coverage?.kind === "as-of"
      : false;
  items.push(item(
    "period",
    periodComplete ? "complete" : "action",
    "Set the auditor-agreed report type and date",
    periodComplete
      ? audit.auditKind === "soc-2-type-2"
        ? `Auditor-agreed Type 2 period: ${coverageLabel(audit.coverage)}.`
        : `Auditor-agreed Type 1 as-of date: ${coverageLabel(audit.coverage)}.`
      : audit.auditKind === "soc-2-type-1"
        ? "Set the Type 1 as-of date."
        : audit.auditKind === "soc-2-type-2"
          ? "Set the exact Type 2 start and end dates."
          : "Change this readiness record to a Type 1 or Type 2 engagement before planning the report.",
    audit
  ));
  if (audit.auditKind === "soc-2-type-2" && programReadiness.target.candidateCoverage) {
    const candidate = coverageLabel(programReadiness.target.candidateCoverage);
    const agreed = coverageLabel(audit.coverage);
    items.push(item(
      "candidate-period-comparison",
      "info",
      "Compare candidate and auditor-agreed periods",
      agreed
        ? `Management candidate: ${candidate}. Auditor agreed: ${agreed}. Preserve both sets of dates when they differ.`
        : `Management candidate: ${candidate}. The formal period remains unset until the CPA firm agrees to it.`,
      audit
    ));
  }

  const v4 = modelSupports(programReadiness.dataModelVersion, "program-scope");
  const engagementStart = coverageStart(audit.coverage);
  const engagementEnd = coverageEnd(audit.coverage);
  const scopeRevision = assessScopeRevision(loaded, audit, v4);
  items.push(item(
    "scope-revision",
    scopeRevision.status,
    "Bind the reviewed engagement scope",
    scopeRevision.message,
    audit
  ));
  const systems = (audit.systemIds || []).map((id) => byId.get(id)).filter(Boolean);
  const completeSystems = systems.filter((system) => (
    recordWasInUseDuringAudit(system, engagementStart, engagementEnd)
    && (v4
      ? system.purpose && system.boundary && (system.servicesProvided || []).length
      : system.description)
    && (v4 || system.classificationId)
    && (system.ownerIds || []).length
  ));
  items.push(item(
    "systems",
    systems.length && completeSystems.length === systems.length ? "complete" : "action",
    "Define the service boundary",
    systems.length
      ? `${completeSystems.length} of ${systems.length} selected systems were in use for the engagement, explicitly in scope, owned, and described${v4 ? "" : ", with a classification"}.`
      : "Select every in-scope service and supporting system, then describe its owner, environment, data, vendors, and boundary.",
    systems[0] || { type: "system" }
  ));

  const commitments = records.filter((record) => record.type === "commitment"
    && record.status === "active"
    && systems.some((system) => (record.systemIds || []).includes(system.id)));
  const completeCommitments = commitments.filter((commitment) => (
    commitment.statement
    && (commitment.ownerIds || []).length
    && commitment.effectiveOn
    && (!engagementStart || commitment.effectiveOn <= engagementStart)
    && (commitment.requirementIds || []).length
    && (commitment.controlIds || []).length
  ));
  const systemsWithoutCommitments = systems.filter((system) => !completeCommitments.some((commitment) => (
    (commitment.systemIds || []).includes(system.id)
  )));
  items.push(item(
    "commitments",
    systems.length && !systemsWithoutCommitments.length ? "complete" : "action",
    "Record commitments and system requirements",
    systems.length
      ? `${completeCommitments.length} complete active commitments cover ${systems.length - systemsWithoutCommitments.length} of ${systems.length} in-scope systems.`
      : "Record customer commitments and internal system requirements after defining the service boundary.",
    commitments[0] || { type: "commitment" }
  ));

  const frameworkRequirementIds = records
    .filter((record) => record.type === "requirement" && (audit.frameworkIds || []).includes(record.frameworkId))
    .map((record) => record.id);
  const program = audit.programId ? byId.get(audit.programId) : null;
  const requirementById = new Map(records
    .filter(({ type }) => type === "requirement")
    .map((record) => [record.id, record]));
  const scopeIndex = createApplicabilityScopeIndex(records, program);
  const v4Decisions = new Map((program?.requirementApplicability || [])
    .filter((decision) => (
      requirementById.has(decision.requirementId)
      && applicabilityReviewIsCurrent(decision, requirementById.get(decision.requirementId), program, records, loaded.model, loaded.root, scopeIndex)
    ))
    .map((decision) => [decision.requirementId, decision]));
  const unresolvedRequirements = frameworkRequirementIds
    .map((id) => byId.get(id))
    .filter((requirement) => {
      if (!v4) {
        return requirement.applicability === "undetermined"
          || (requirement.applicability === "not-applicable" && !requirement.applicabilityRationale);
      }
      const decision = v4Decisions.get(requirement.id);
      return !decision
        || decision.decision === "undetermined"
        || (decision.decision === "not-applicable" && !decision.rationale);
    });
  const applicableRequirementIds = frameworkRequirementIds.filter((id) => (
    v4 ? v4Decisions.get(id)?.decision === "applicable" : byId.get(id)?.applicability === "applicable"
  ));
  const missingApplicableRequirements = applicableRequirementIds.filter((id) => !(audit.requirementIds || []).includes(id));
  const selectedRequirements = (audit.requirementIds || []).map((id) => byId.get(id)).filter(Boolean);
  const unexpectedRequirements = selectedRequirements.filter((requirement) => (
    !(audit.frameworkIds || []).includes(requirement.frameworkId)
    || (v4
      ? v4Decisions.get(requirement.id)?.decision !== "applicable"
      : requirement.applicability !== "applicable")
  ));
  const selectedControls = (audit.controlIds || []).map((id) => byId.get(id)).filter(Boolean);
  const uncoveredRequirements = selectedRequirements.filter((requirement) => (
    !isDescriptionRequirement(requirement)
    && !selectedControls.some((control) => (control.requirementIds || []).includes(requirement.id))
  ));
  const descriptionRequirements = frameworkRequirementIds
    .map((id) => byId.get(id))
    .filter(isDescriptionRequirement);
  const missingDescriptionRequirements = descriptionRequirements.filter((requirement) => (
    !(audit.requirementIds || []).includes(requirement.id)
  ));
  const missingRequiredDescriptionReferences = v4
    ? missingSoc2References(descriptionRequirements, REQUIRED_SOC2_DESCRIPTION_REFERENCES)
    : [];
  const invalidMandatoryDescriptionDecisions = v4
    ? descriptionRequirements.filter((requirement) => (
        REQUIRED_SOC2_DESCRIPTION_REFERENCES.includes(String(requirement.reference || "").trim().toUpperCase())
        && v4Decisions.get(requirement.id)?.decision !== "applicable"
      ))
    : [];
  const securityRequirements = frameworkRequirementIds
    .map((id) => byId.get(id))
    .filter(isSecurityRequirement);
  const missingRequiredSecurityReferences = v4
    ? missingSoc2References(securityRequirements, REQUIRED_SOC2_SECURITY_REFERENCES)
    : [];
  const missingSelectedSecurityReferences = v4
    ? missingSoc2References(selectedRequirements.filter(isSecurityRequirement), REQUIRED_SOC2_SECURITY_REFERENCES)
    : [];
  const invalidMandatorySecurityDecisions = v4
    ? securityRequirements.filter((requirement) => (
        REQUIRED_SOC2_SECURITY_REFERENCES.includes(String(requirement.reference || "").trim().toUpperCase())
        && v4Decisions.get(requirement.id)?.decision !== "applicable"
      ))
    : [];
  const criteriaComplete = (audit.frameworkIds || []).length
    && (audit.requirementIds || []).length
    && (audit.controlIds || []).length
    && !unresolvedRequirements.length
    && !missingApplicableRequirements.length
    && !unexpectedRequirements.length
    && !uncoveredRequirements.length
    && descriptionRequirements.length
    && !missingDescriptionRequirements.length
    && !missingRequiredDescriptionReferences.length
    && !missingRequiredSecurityReferences.length
    && !missingSelectedSecurityReferences.length
    && !invalidMandatorySecurityDecisions.length
    && !invalidMandatoryDescriptionDecisions.length;
  items.push(item(
    "criteria",
    criteriaComplete ? "complete" : "action",
    "Confirm Trust Services criteria, Description Criteria, and Controls",
    criteriaComplete
      ? `${selectedRequirements.filter((requirement) => !isDescriptionRequirement(requirement)).length} applicable Trust Services criteria, ${selectedRequirements.filter(isDescriptionRequirement).length} SOC 2 Description Criteria, and ${audit.controlIds.length} Controls are selected. Every applicable Trust Services criterion maps to a selected Control; Description Criteria govern the system description and do not map to Controls.`
      : unresolvedRequirements.length
        ? `Resolve applicability and record a rationale for ${unresolvedRequirements.length} selected-framework criteria.`
        : !descriptionRequirements.length
          ? "Select the SOC 2 Description Criteria framework and all nine criteria. These govern the system description and do not map to Controls."
          : missingRequiredDescriptionReferences.length
            ? `Use the complete SOC 2 Description Criteria set; ${missingRequiredDescriptionReferences.join(", ")} ${missingRequiredDescriptionReferences.length === 1 ? "is" : "are"} missing from the selected framework.`
            : missingRequiredSecurityReferences.length
              ? `Use the complete SOC 2 Security Common Criteria set; ${missingRequiredSecurityReferences.join(", ")} ${missingRequiredSecurityReferences.length === 1 ? "is" : "are"} missing from the selected framework.`
              : invalidMandatoryDescriptionDecisions.length
                ? `Mark all nine Description Criteria applicable in the selected Program; ${invalidMandatoryDescriptionDecisions.map(({ reference }) => reference).join(", ")} ${invalidMandatoryDescriptionDecisions.length === 1 ? "is" : "are"} missing, undetermined, or not applicable.`
                : invalidMandatorySecurityDecisions.length
                  ? `Mark every Security Common Criterion applicable in the selected Program; ${invalidMandatorySecurityDecisions.map(({ reference }) => reference).join(", ")} ${invalidMandatorySecurityDecisions.length === 1 ? "is" : "are"} missing, undetermined, or not applicable.`
                  : missingSelectedSecurityReferences.length
                    ? `Add every Security Common Criterion to the engagement; ${missingSelectedSecurityReferences.join(", ")} ${missingSelectedSecurityReferences.length === 1 ? "is" : "are"} missing.`
                    : missingDescriptionRequirements.length
                      ? `Add all nine SOC 2 Description Criteria to the engagement; ${missingDescriptionRequirements.length} ${missingDescriptionRequirements.length === 1 ? "is" : "are"} missing.`
                      : missingApplicableRequirements.length
                        ? `Add ${missingApplicableRequirements.length} applicable selected-framework Trust Services criteria to the engagement.`
                        : unexpectedRequirements.length
                          ? `Remove ${unexpectedRequirements.length} criteria that are not applicable members of the selected frameworks.`
                          : uncoveredRequirements.length
                            ? `Map ${uncoveredRequirements.length} selected Trust Services criteria to Controls included in the engagement.`
                            : "Select the Security criteria, any optional Trust Services Categories, and the Controls included in this report.",
    audit,
    {
      commands: unresolvedRequirements.length
        ? [
            "npx filegrc review-applicability --scaffold --type requirement > decisions.json",
            "npx filegrc review-applicability decisions.json --preview --json"
          ]
        : [`npx filegrc get ${audit.id} --mutation`]
    }
  ));

  const treatments = audit.subserviceTreatments || [];
  const expectedSubserviceVendorIds = new Set(systems.flatMap((system) => system.subserviceVendorIds || []));
  const missingSubserviceVendorIds = [...expectedSubserviceVendorIds].filter((id) => !(audit.subserviceVendorIds || []).includes(id));
  const inclusiveSystemIds = records
    .filter((record) => record.type === "system" && (audit.subserviceVendorIds || []).includes(record.vendorId))
    .map((record) => record.id);
  const inclusiveControlCount = (audit.controlIds || [])
    .map((id) => byId.get(id))
    .filter((control) => (control?.systemIds || []).some((id) => inclusiveSystemIds.includes(id)))
    .length;
  const v4InclusiveTreatments = treatments.filter(({ method }) => method === "inclusive");
  const treatmentComponentCounts = new Map();
  for (const treatment of treatments) {
    for (const componentId of treatment.componentIds || []) {
      treatmentComponentCounts.set(componentId, (treatmentComponentCounts.get(componentId) || 0) + 1);
    }
  }
  const v4InvalidTreatments = treatments.filter((treatment) => (
    byId.get(treatment.vendorId)?.type !== "vendor"
    || !recordWasInUseDuringAudit(byId.get(treatment.vendorId), engagementStart, engagementEnd)
    || !(treatment.componentIds || []).length
    || (treatment.componentIds || []).some((componentId) => {
      const component = byId.get(componentId);
      return component?.type !== "component"
        || !recordWasInUseDuringAudit(component, engagementStart, engagementEnd)
        || component.vendorId !== treatment.vendorId
        || (treatmentComponentCounts.get(componentId) || 0) > 1
        || !(component.systemUses || []).some(({ systemId }) => (audit.systemIds || []).includes(systemId));
    })
  ));
  const v4InclusiveWithoutControls = v4InclusiveTreatments.filter((treatment) => !selectedControls.some((control) => (
    (control.componentIds || []).some((id) => (treatment.componentIds || []).includes(id))
  )));
  const subserviceComplete = v4
    ? Boolean(audit.subserviceConclusion && audit.subserviceConclusionRationale)
      && (audit.subserviceConclusion === "identified" ? treatments.length > 0 : treatments.length === 0)
      && v4InvalidTreatments.length === 0
      && v4InclusiveWithoutControls.length === 0
    : Boolean(audit.subserviceMethod)
      && !((audit.subserviceVendorIds || []).length && audit.subserviceMethod === "not-applicable")
      && !missingSubserviceVendorIds.length
      && !(audit.subserviceMethod === "inclusive" && (!inclusiveSystemIds.length || !inclusiveControlCount));
  items.push(item(
    "subservices",
    subserviceComplete ? "complete" : "action",
    "Decide how subservice organizations are presented",
    subserviceComplete
      ? v4
        ? audit.subserviceConclusion === "identified"
          ? `${treatments.length} Vendor and Component subservice treatments are recorded with a rationale.`
          : "Management recorded and explained that no subservice organizations are included in the report scope."
        : `${displayValue(audit.subserviceMethod)} method selected for ${(audit.subserviceVendorIds || []).length} subservice organizations${audit.subserviceMethod === "inclusive" ? `, with ${inclusiveControlCount} included controls` : ""}.`
      : v4
        ? v4InvalidTreatments.length
          ? `${v4InvalidTreatments.length} subservice ${v4InvalidTreatments.length === 1 ? "treatment does" : "treatments do"} not identify one Vendor's supplied Components in use within the selected System boundary during the engagement, or ${v4InvalidTreatments.length === 1 ? "repeats" : "repeat"} a Component across treatments.`
          : v4InclusiveWithoutControls.length
          ? `${v4InclusiveWithoutControls.length} inclusive subservice treatments have no selected Controls linked to their Components.`
          : "Record whether subservice organizations are identified, explain the conclusion, and record each Vendor, Component, carve-out or inclusive method, and rationale when applicable."
      : missingSubserviceVendorIds.length
        ? `Add ${missingSubserviceVendorIds.length} subservice organizations already identified by the in-scope systems.`
        : audit.subserviceMethod === "inclusive"
        ? "For the inclusive method, catalog the subservice systems and include the subservice controls the auditor will examine."
      : "Identify relevant infrastructure and service providers, then agree on carve-out, inclusive, or not-applicable treatment.",
    audit
  ));

  const relevantComplementaryControls = records.filter((record) => (
    record.type === "complementary-control"
    && record.status === "active"
    && (record.systemIds || []).some((id) => (audit.systemIds || []).includes(id))
  ));
  const selectedComplementaryControls = (audit.complementaryControlIds || []).map((id) => byId.get(id)).filter(Boolean);
  const complementaryComplete = audit.complementaryControlsConclusion === "not-applicable"
    ? !relevantComplementaryControls.length
    : audit.complementaryControlsConclusion === "identified"
      && selectedComplementaryControls.length
      && selectedComplementaryControls.every((control) => (
        control.status === "active"
        && (control.systemIds || []).some((id) => (audit.systemIds || []).includes(id))
      ));
  items.push(item(
    "complementary-controls",
    complementaryComplete ? "complete" : "action",
    "Resolve customer and subservice dependencies",
    complementaryComplete
      ? audit.complementaryControlsConclusion === "identified"
        ? `${audit.complementaryControlIds.length} complementary controls are selected.`
        : "Management recorded that no complementary controls are needed for the described service."
      : audit.complementaryControlsConclusion === "not-applicable" && relevantComplementaryControls.length
        ? `${relevantComplementaryControls.length} active complementary controls apply to the in-scope systems, which conflicts with the not-applicable conclusion.`
      : "State whether customers or subservice organizations must operate complementary controls. If they do, record and select each one.",
    audit
  ));

  return stage("period", "Confirm the Formal Period", "Record the auditor-agreed report type, date or period, scope, criteria, systems, and dependency treatment.", items);
}

function isDescriptionRequirement(requirement) {
  return (requirement.tags || []).includes("description-criteria") || /^DC\d+/i.test(requirement.reference || "");
}

function isSecurityRequirement(requirement) {
  const tags = requirement?.tags || [];
  return tags.includes("security") || tags.includes("common-criteria") || /^CC\d+(?:\.|$)/i.test(requirement?.reference || "");
}

const AUDIT_SCOPE_REVISION_FIELDS = [
  "auditKind",
  "programId",
  "frameworkIds",
  "scope",
  "coverage",
  "systemIds",
  "requirementIds",
  "controlIds",
  "commitmentIds",
  "complementaryControlIds",
  "complementaryControlsConclusion",
  "subserviceConclusion",
  "subserviceConclusionRationale",
  "subserviceTreatments",
  "subserviceVendorIds",
  "subserviceMethod",
  "signatoryAppointmentIds"
];

function assessScopeRevision(loaded, audit, v4) {
  if (!v4) {
    return {
      status: "complete",
      message: "The legacy workspace stores the engagement selections directly on the Audit."
    };
  }
  if (!audit.scopeRevision) {
    return {
      status: "action",
      message: "Review the engagement's Program, Systems, criteria, Controls, commitments, subservices, complementary controls, and signatories, then record the reviewed Git revision in scopeRevision."
    };
  }
  if (!hasGitRevision(loaded.root, audit.scopeRevision)) {
    return {
      status: "action",
      message: `${audit.scopeRevision} is not an available Git commit. Commit the reviewed scope and record that exact commit in scopeRevision.`
    };
  }
  const entry = loaded.entries.find(({ record }) => record.id === audit.id);
  const source = entry
    ? getFileAtRevision(loaded.root, audit.scopeRevision, `data/${entry.relativePath}`)
    : null;
  let historicalAudit = null;
  try {
    historicalAudit = source ? JSON.parse(source) : null;
  } catch {
    historicalAudit = null;
  }
  if (historicalAudit?.id !== audit.id || historicalAudit.type !== "audit") {
    return {
      status: "action",
      message: `${audit.scopeRevision} does not contain this Audit record. Commit the reviewed scope and update scopeRevision.`
    };
  }
  if (auditScopeFingerprint(historicalAudit) !== auditScopeFingerprint(audit)) {
    return {
      status: "action",
      message: "The current engagement scope differs from the scope stored at scopeRevision. Review the diff, commit the accepted scope, and update scopeRevision."
    };
  }
  const changedScopeRecords = scopeRecordsChangedSinceRevision(loaded, audit, historicalAudit);
  if (changedScopeRecords === null) {
    return {
      status: "action",
      message: "FileGRC could not compare the current engagement scope with scopeRevision. Confirm Git history is available, then review and record the exact scope commit."
    };
  }
  if (changedScopeRecords.length) {
    return {
      status: "action",
      message: `${changedScopeRecords.length} record${changedScopeRecords.length === 1 ? "" : "s"} within the reviewed engagement scope changed after scopeRevision. Review the scope diff, commit the accepted records, and update scopeRevision.`
    };
  }
  return {
    status: "complete",
    message: `Management reviewed the current engagement scope at Git revision ${audit.scopeRevision}.`
  };
}

function scopeRecordsChangedSinceRevision(loaded, audit, historicalAudit) {
  const currentByPath = new Map(loaded.entries.map((entry) => [`data/${entry.relativePath}`, entry.record]));
  const changedPaths = getChangedDataPathsSinceRevision(loaded.root, audit.scopeRevision);
  if (!changedPaths) return null;
  const candidatePaths = changedPaths.filter((path) => path.endsWith(".json"));
  const changed = [];
  for (const path of candidatePaths) {
    const current = currentByPath.get(path) || null;
    let historical = null;
    const historicalSource = getFileAtRevision(loaded.root, audit.scopeRevision, path);
    try {
      historical = historicalSource ? JSON.parse(historicalSource) : null;
    } catch {
      historical = null;
    }
    if (
      !scopeRecordIsRelevant(current, audit, loaded)
      && !scopeRecordIsRelevant(historical, historicalAudit, loaded)
    ) continue;
    if (JSON.stringify(canonicalScopeValue(auditScopeRecordValue(current)))
      !== JSON.stringify(canonicalScopeValue(auditScopeRecordValue(historical)))) changed.push(path);
  }
  return changed;
}

function scopeRecordIsRelevant(record, audit, loaded) {
  if (!record || !audit) return false;
  const selectedSystemIds = new Set(audit.systemIds || []);
  if (["commitment", "complementary-control"].includes(record.type)
    && (record.systemIds || []).some((id) => selectedSystemIds.has(id))) return true;
  if (record.type === "requirement" && (audit.frameworkIds || []).includes(record.frameworkId)) return true;
  if (record.type === "component" && (record.systemUses || []).some(({ systemId, roles }) => (
    selectedSystemIds.has(systemId) && (roles || []).includes("service-delivery")
  ))) return true;
  const selectedIds = new Set([
    audit.programId,
    ...(audit.frameworkIds || []),
    ...(audit.systemIds || []),
    ...(audit.requirementIds || []),
    ...(audit.controlIds || []),
    ...(audit.commitmentIds || []),
    ...(audit.complementaryControlIds || []),
    ...(audit.signatoryAppointmentIds || []),
    ...auditSubserviceVendorIds(audit),
    ...auditSubserviceComponentIds(audit)
  ].filter(Boolean));
  const selectedControls = new Set(audit.controlIds || []);
  for (const control of loaded.resources.filter(({ type, id }) => type === "control" && selectedControls.has(id))) {
    for (const id of control.evidenceSourceComponentIds || []) selectedIds.add(id);
  }
  return selectedIds.has(record.id);
}

const AUDIT_SCOPE_RECORD_FIELDS = {
  program: ["id", "status", "assuranceGoal"],
  framework: ["id", "version", "status", "publisher", "sourceReference", "effectiveOn", "retiredOn"],
  requirement: ["id", "frameworkId", "reference", "description", "parentRequirementId"],
  system: ["id", "status", "purpose", "servicesProvided", "boundary", "exclusions", "criticality", "ownerIds", "informationTypeIds", "classificationId", "internetExposed", "continuityObjectives"],
  control: ["id", "status", "statement", "requirementIds", "code", "activity", "controlType", "systemIds", "ownerIds", "effectiveOn", "retiredOn", "operationMode", "operationPattern", "componentIds", "evidenceSourceComponentIds", "policyIds", "procedureRevision", "procedureEffectiveOn"],
  commitment: ["id", "status", "commitmentKind", "statement", "systemIds", "requirementIds", "controlIds", "customerFacing", "sourceResourceIds", "effectiveOn", "ownerIds", "reportingRouteRequirements"],
  "complementary-control": ["id", "status", "statement", "systemIds", "relatedControlIds", "responsibleParty", "vendorId", "componentIds", "commitmentIds", "sourceDocumentIds", "requirementIds", "effectiveOn"],
  component: ["id", "status", "componentKind", "description", "environment", "vendorId", "systemUses", "informationUses", "evidenceSourceKinds", "ownerIds", "evidenceOwnerIds", "criticality", "classificationId", "internetExposed", "continuityObjectives"],
  vendor: ["id", "category", "status", "criticality", "classificationId", "informationTypeIds", "standardAgreement", "agreementDocumentId", "startDate", "endDate"],
  appointment: ["id", "status", "appointmentKind", "holderId", "scopeResourceIds", "startsOn", "endsOn"]
};

function auditScopeRecordValue(record) {
  if (!record) return null;
  const fields = AUDIT_SCOPE_RECORD_FIELDS[record.type] || ["id", "type", "status"];
  return {
    ...Object.fromEntries(fields.filter((field) => record[field] !== undefined)
      .map((field) => [field, record[field]])),
    ...(["control", "commitment", "complementary-control"].includes(record.type)
      ? { unavailable: ["not-applicable", "retired", "superseded"].includes(record.status) }
      : {})
  };
}

function auditSubserviceVendorIds(audit) {
  return [
    ...(audit.subserviceVendorIds || []),
    ...(audit.subserviceTreatments || []).map(({ vendorId }) => vendorId)
  ];
}

function auditSubserviceComponentIds(audit) {
  return (audit.subserviceTreatments || []).flatMap(({ componentIds }) => componentIds || []);
}

function auditScopeFingerprint(audit) {
  return JSON.stringify(Object.fromEntries(AUDIT_SCOPE_REVISION_FIELDS.map((field) => (
    [field, canonicalScopeValue(audit[field] ?? null)]
  ))));
}

function canonicalScopeValue(value) {
  if (Array.isArray(value)) {
    return value
      .map(canonicalScopeValue)
      .sort((left, right) => JSON.stringify(left).localeCompare(JSON.stringify(right)));
  }
  if (value && typeof value === "object") {
    return Object.fromEntries(Object.keys(value).sort().map((key) => [key, canonicalScopeValue(value[key])]));
  }
  return value;
}

function programFoundationStage(programReadiness, workspace, audit) {
  const needsOperatingPeriod = audit?.auditKind === "soc-2-type-2";
  const ready = needsOperatingPeriod ? programReadiness.operating : programReadiness.evidenceReady;
  const setupRemaining = programReadiness.setupProgress?.remaining
    ?? (programReadiness.progress?.mode === "setup-progress" ? programReadiness.progress.remaining : 0);
  const activeWindow = programReadiness.progress?.mode === "operating-window";
  const activeWindowLabel = programReadiness.progress?.source === "audit"
    ? "audit window"
    : "candidate operating period";
  return stage("program", "Program Readiness", "The management program can be prepared and operated without an audit record or CPA firm.", [
    item(
      "evidence-ready",
      ready ? "complete" : "action",
      "Reach the Evidence Ready gate",
      ready
        ? needsOperatingPeriod
          ? `${programReadiness.target.label} is operating for the selected engagement.`
          : `${programReadiness.target.label} is evidence-ready.`
        : needsOperatingPeriod && activeWindow
          ? setupRemaining
            ? `The ${activeWindowLabel} is active, but ${setupRemaining} required setup ${setupRemaining === 1 ? "action remains" : "actions remain"} across scope, policies, controls, and evidence preparation.`
            : `The ${activeWindowLabel} is active, but current operating work needs attention before treating the engagement as management-ready.`
        : needsOperatingPeriod && programReadiness.evidenceReady
          ? "Start the candidate period and finish the current operating-readiness work before treating a Type 2 engagement as management-ready."
          : `${setupRemaining} required setup ${setupRemaining === 1 ? "action remains" : "actions remain"} across scope, policies, controls, and evidence preparation.`,
      workspace || { type: "workspace" }
    )
  ]);
}

function engagementStage(audit, byId, programReadiness) {
  if (!audit) {
    return stage("engagement", "Engage the Auditor", "Select a CPA firm after the program is evidence-ready, or earlier when a customer deadline makes coordination urgent.", [
      item(
        "engagement",
        programReadiness.evidenceReady ? "action" : "later",
        "Create the CPA engagement",
        programReadiness.evidenceReady
          ? "Select the independent CPA firm, sign the engagement, then create the audit record with the firm and contacts."
          : "Finish the management program first. Early auditor engagement remains available when a customer deadline requires it.",
        { type: "audit" }
      )
    ]);
  }
  const auditor = audit.auditorVendorId ? byId.get(audit.auditorVendorId) : null;
  const named = auditorWasEngaged(auditor, audit);
  const currentOwners = [...currentPartyPeople(audit.ownerIds, byId)]
    .map((id) => byId.get(id))
    .filter(Boolean);
  const engagementTerms = audit.engagementTermsDocumentId ? byId.get(audit.engagementTermsDocumentId) : null;
  const engagementTermsComplete = Boolean(
    engagementTerms?.type === "document"
    && engagementTerms.documentKind === "soc2-engagement-terms"
    && governedDocumentIsOperating(
      engagementTerms,
      programReadiness.asOf,
      { modelVersion: programReadiness.dataModelVersion }
    )
    && engagementTerms.approvedOn
  );
  const acknowledgementPeople = (audit.managementAcknowledgedByIds || [])
    .map((id) => byId.get(id))
    .filter((record) => personWasActiveOn(record, audit.managementAcknowledgedOn));
  const acknowledged = Boolean(
    engagementTermsComplete
    && acknowledgementPeople.length === (audit.managementAcknowledgedByIds || []).length
    && acknowledgementPeople.length
    && audit.managementAcknowledgedOn
    && audit.managementAcknowledgedOn >= engagementTerms.approvedOn
    && (!audit.fieldworkStart || audit.managementAcknowledgedOn <= audit.fieldworkStart)
  );
  const preliminary = audit.status === "planned";
  const programGoalAligned = programReadiness.target.goal === audit.auditKind;
  const items = [
    item(
      "engagement-record",
      "complete",
      "Create the engagement record",
      `${audit.title} tracks the formal scope, dates, requests, fieldwork, and report.`,
      audit
    ),
    item(
      "program-goal-alignment",
      programGoalAligned ? "complete" : "action",
      "Align the Program goal with the engagement",
      programGoalAligned
        ? `The Program goal and formal engagement are both ${audit.auditKind === "soc-2-type-2" ? "SOC 2 Type 2" : "SOC 2 Type 1"}.`
        : `Change the Program goal from ${programReadiness.target.label} to ${audit.auditKind === "soc-2-type-2" ? "SOC 2 Type 2" : "SOC 2 Type 1"}, or correct the Audit type if the engagement record is wrong.`,
      audit
    ),
    item(
      "auditor",
      named ? "complete" : "action",
      "Record the independent CPA firm",
      named
        ? `${auditor.title} is recorded for the engagement.`
        : auditor
          ? `${auditor.title} was not active for the engagement period. Confirm the CPA firm and its engagement dates.`
          : "Select the CPA firm and record it here. The independent management policy reviewer is a different role.",
      audit
    ),
    item(
      "engagement-owner",
      currentOwners.length ? "complete" : "action",
      "Confirm the management engagement owner",
      currentOwners.length
        ? `${currentOwners.map(({ title }) => title).join(" and ")} currently owns management coordination for the engagement.`
        : "Assign the audit to a current Person, Team, or Appointment. The audit owner may coordinate management and evidence work without a separate audit-specific title.",
      audit,
      {
        commands: [
          `npx filegrc get ${audit.id} --mutation`,
          "npx filegrc audit-readiness AUDIT_ID --json"
        ]
      }
    )
  ];
  if (modelSupports(programReadiness.dataModelVersion, "guided-workflow")) {
    items.push(
      item(
        "engagement-terms",
        engagementTermsComplete ? "complete" : preliminary ? "later" : "action",
        "Link the engagement terms",
        engagementTermsComplete
          ? `${engagementTerms.title} records the accepted CPA engagement terms.`
          : preliminary
            ? "Link the accepted CPA engagement terms before moving this Audit to in progress."
            : "Link an active, approved Document with documentKind soc2-engagement-terms that contains the accepted CPA engagement terms.",
        engagementTerms || { type: "document" }
      ),
      item(
        "management-acknowledgement",
        acknowledged ? "complete" : preliminary ? "later" : "action",
        "Record management acknowledgement",
        acknowledged
          ? `Management acknowledged the engagement terms on ${audit.managementAcknowledgedOn}.`
          : preliminary
            ? "Name the responsible management people and the acknowledgement date before moving this Audit to in progress."
            : "Name the management people who acknowledged the approved engagement terms and record the actual acknowledgement date on or after approval and no later than fieldwork start. Each person must have been active on that date.",
        audit
      )
    );
  }
  return stage("engagement", "Engage the Auditor", "Record the independent CPA firm and the current management owner who authorizes and coordinates the engagement.", items);
}

function fieldworkStage(audit, sections, programReadiness) {
  if (!audit) {
    return stage("fieldwork", "Prepare Fieldwork", "Build engagement-specific documents, exact-period evidence, and Type 2 populations after the firm and period are recorded.", [
      item("fieldwork-later", "later", "Prepare engagement-specific fieldwork", "This work starts after the CPA engagement and formal period exist.", { type: "audit" })
    ]);
  }
  const formalPeriodReady = Boolean(coverageStart(audit.coverage) && coverageEnd(audit.coverage));
  const programReady = audit.auditKind === "soc-2-type-2"
    ? programReadiness.operating
    : programReadiness.evidenceReady;
  const available = formalPeriodReady && programReady;
  const items = sections.flatMap((section) => section.items.map((current) => ({
    ...current,
    ...(available || ["complete", "info", "external"].includes(current.status) ? {} : {
      status: "later",
      message: `${current.message} Finish ${formalPeriodReady ? "Program Readiness" : "the formal period and Program Readiness"} before starting this fieldwork item.`
    }),
    id: `${section.id}-${current.id}`,
    section: section.title
  })));
  return stage(
    "fieldwork",
    "Prepare Fieldwork",
    "Complete management documents, exact-period operating evidence, and Type 2 population reconciliations for the engagement.",
    items
  );
}

function occurrenceContinuityStage(audit, records, model, asOf, root, loaded) {
  if (audit.auditKind !== "soc-2-type-2") {
    return stage(
      "occurrences",
      "Operating Occurrences",
      "Occurrence continuity applies to Type 2 operating-effectiveness periods.",
      [item("type-2-only", "info", "No Type 2 occurrence check required", "A Type 1 report evaluates design and implementation as of one date.")]
    );
  }
  const periodStart = coverageStart(audit.coverage);
  const periodEnd = coverageEnd(audit.coverage);
  if (!periodStart || !periodEnd) {
    return stage(
      "occurrences",
      "Operating Occurrences",
      "Check every expected scheduled occurrence across the exact Type 2 period.",
      [item("period-required", "later", "Select the formal Type 2 period", "The formal period is required before FileGRC can calculate expected occurrences.", audit)]
    );
  }
  const selectedControlIds = new Set(audit.controlIds || []);
  const periodThrough = [periodEnd, asOf].filter(Boolean).sort()[0] || periodEnd;
  if (periodThrough < periodStart) {
    return stage(
      "occurrences",
      "Operating Occurrences",
      "Check every expected scheduled occurrence across the exact Type 2 period.",
      [item("period-not-started", "later", "Wait for the formal period to begin", `The formal Type 2 period starts on ${periodStart}. No operating occurrences are expected yet.`, audit)]
    );
  }
  const periodResources = records.filter((record) => (
    record.type !== "obligation"
    || !(record.controlIds || []).length
    || record.controlIds.some((id) => selectedControlIds.has(id))
  ));
  const plan = planObligations(periodResources, {
    root, loaded,
    programId: audit.programId,
    from: periodStart,
    asOf: periodThrough,
    through: periodThrough,
    now: `${periodThrough}T23:59:59.999Z`,
    includeComplete: true,
    model
  });
  const gapStatuses = new Set(["overdue", "blocked", "due", "proposed", "waiting"]);
  const calendarGaps = plan.calendarItems.filter(({ status }) => gapStatuses.has(status));
  const eventGaps = plan.eventRuns
    .filter((run) => run.status !== "canceled" && run.occurredOn >= periodStart && run.occurredOn <= periodThrough)
    .flatMap((run) => run.actions)
    .filter((action) => (
      (gapStatuses.has(action.status) || action.lateCompletion)
      && action.controlIds.some((id) => selectedControlIds.has(id))
    ));
  const gaps = [...calendarGaps, ...eventGaps];
  const lateGaps = eventGaps.filter(({ lateCompletion }) => lateCompletion);
  const firstGap = gaps[0];
  const progressUnits = occurrenceProgressUnits(plan, {
    selectedControlIds,
    periodStart,
    periodThrough
  });
  return occurrenceContinuityStageResult({
    audit,
    gaps,
    lateGaps,
    firstGap,
    eventGaps,
    periodThrough,
    progressUnits
  });
}

export function occurrenceProgressUnits(plan, { selectedControlIds, periodStart, periodThrough }) {
  return [
    ...plan.calendarItems.flatMap((occurrence) => {
      const resolvedMemberIds = new Set(occurrence.resolvedMemberIds || occurrence.completedMemberIds || []);
      const membersComplete = occurrence.membershipFinal && (occurrence.expectedMemberIds || [])
        .every((resourceId) => resolvedMemberIds.has(resourceId));
      const conclusionComplete = occurrence.reconciliationStatus === "reconciled"
        && ["complete", "complete-with-exceptions", "zero-population"].includes(occurrence.operatingResult)
        && membersComplete
        && occurrence.conclusionValid !== false;
      const occurrenceComplete = conclusionComplete || occurrence.legacySchedule && occurrence.status === "complete";
      const workComplete = occurrenceComplete || membersComplete;
      const workUnit = {
        id: `occurrence-${occurrence.occurrenceKey}-work`,
        status: workComplete ? "complete" : "action",
        title: `${occurrence.title} occurrence work`
      };
      return occurrence.legacySchedule
        ? [workUnit]
        : [
          workUnit,
        {
          id: `occurrence-${occurrence.occurrenceKey}-reconciliation`,
          status: occurrenceComplete ? "complete" : workComplete && occurrence.membershipFinal ? "action" : "blocked",
          title: `${occurrence.title} reconciliation`
        }
        ];
    }),
    ...plan.eventRuns
      .filter((run) => run.status !== "canceled" && run.occurredOn >= periodStart && run.occurredOn <= periodThrough)
      .flatMap((run) => run.actions)
      .filter((action) => action.controlIds.some((id) => selectedControlIds.has(id)))
      .map((action) => ({
        id: `event-action-${action.actionItemId || action.key}`,
        status: action.status === "complete" && !action.lateCompletion ? "complete" : "action",
        title: action.title
      }))
  ];
}

function occurrenceContinuityStageResult({ audit, gaps, lateGaps, firstGap, eventGaps, periodThrough, progressUnits }) {
  return stage(
    "occurrences",
    "Operating Occurrences",
    "Check every expected scheduled occurrence across the exact Type 2 period.",
    [item(
      "period-occurrences",
      gaps.length ? "action" : "complete",
      "Cover every expected operating occurrence",
      gaps.length
        ? lateGaps.length
          ? `${gaps.length} expected ${gaps.length === 1 ? "occurrence needs" : "occurrences need"} review, including ${lateGaps.length} completed after the allowed window. Open the affected Action Item, record a Finding or Exception with management's conclusion, and retain the late completion as historical evidence.`
          : `${gaps.length} expected ${gaps.length === 1 ? "occurrence is" : "occurrences are"} incomplete, blocked, or still proposed within the formal period. Resolve each Work Queue item before treating management fieldwork as ready.`
        : `Every expected occurrence through ${periodThrough} has an accepted completion.`,
      firstGap?.actionItemId
        ? { type: "action-item", id: firstGap.actionItemId }
        : firstGap?.obligationId ? { type: "obligation", id: firstGap.obligationId } : audit,
      {
        affectedActionItemIds: eventGaps.map(({ actionItemId }) => actionItemId).filter(Boolean),
        affectedEventIds: [...new Set(eventGaps.map(({ eventId }) => eventId).filter(Boolean))],
        lateCount: lateGaps.length,
        commands: firstGap?.actionItemId ? [
          `npx filegrc get ${firstGap.actionItemId} --json`,
          `npx filegrc scaffold finding --title "Late operating occurrence review"`
        ] : [],
        progressUnits
      }
    )]
  );
}

async function auditDocumentActivationAssessments(loaded, audit, byId, asOf) {
  const links = new Map();
  const addLink = (documentId, role, definition = null) => {
    if (!documentId) return;
    const current = links.get(documentId) || { documentId, roles: [], definitions: [] };
    current.roles.push(role);
    if (definition) current.definitions.push(definition);
    links.set(documentId, current);
  };
  addLink(audit.engagementTermsDocumentId, "engagement-terms");
  for (const definition of applicableManagementDocuments(audit, loaded.model.auditReadiness || {})) {
    addLink(audit[definition.field], definition.field, definition);
  }
  for (const documentId of audit.supplementalDocumentIds || []) addLink(documentId, "supplemental");

  const assessments = [];
  for (const link of links.values()) {
    const document = byId.get(link.documentId);
    if (document?.type !== "document") continue;
    if (link.roles.every((role) => role === "supplemental") && document.workflowScope !== "engagement") continue;
    const source = await primaryMarkdown(loaded, document);
    const issues = [];
    if (document.workflowScope !== "engagement") issues.push("Set workflowScope to engagement.");
    if (document.template === true) issues.push("Replace the starter template with the completed engagement Document.");
    if (!substantiveMarkdown(source)) issues.push("Complete the Document Markdown.");
    const placeholders = openPlaceholderCount(source);
    if (placeholders) issues.push(`Resolve ${placeholders} open ${placeholders === 1 ? "placeholder" : "placeholders"}.`);
    if (link.roles.includes("engagement-terms") && document.documentKind !== "soc2-engagement-terms") {
      issues.push("Use documentKind soc2-engagement-terms for the accepted engagement terms.");
    }
    for (const definition of link.definitions) {
      issues.push(...await managementDocumentLifecycleIssues(loaded, audit, definition, document, source, asOf, byId));
    }
    const approvalComplete = Boolean(
      ["approved", "active"].includes(document.status)
      && document.approvedOn
      && document.approvedContentRevisions
      && (["legacy-v4", "historical"].includes(document.activationBasis)
        ? (document.ownerIds || []).length
        : currentPartyPeople(document.ownerIds || [], byId).size)
      && (document.approverIds || []).length
      && partiesIndependent(document.ownerIds, document.approverIds, byId)
    );
    if (!approvalComplete) issues.push("Complete the independent approval and bind the approved Markdown revision first.");
    if (document.status === "active" && !["legacy-v4", "historical"].includes(document.activationBasis)) {
      if (document.activationBasis !== "recorded") issues.push("Record the Step 5 activation basis.");
      if (!document.activatedOn) issues.push("Record the separate Step 5 activation date.");
      else if (document.activatedOn > asOf) issues.push(`The activation date ${document.activatedOn} is after ${asOf}.`);
      if (!(document.activatedByIds || []).length) issues.push("Name the active Person who performed activation.");
      else {
        const invalidActorIds = document.activatedByIds.filter((id) => !personWasActiveOn(byId.get(id), document.activatedOn));
        if (invalidActorIds.length) issues.push(`Activation actors were not active on ${document.activatedOn}: ${invalidActorIds.join(", ")}.`);
      }
      if (!document.activatedContentRevisions) issues.push("Bind activation to the exact Document Markdown revision.");
      else if (!contentRevisionBindingsMatch(document.approvedContentRevisions, document.activatedContentRevisions)) {
        issues.push("The activated revision must match the unchanged approved revision.");
      }
      if (!document.effectiveOn) issues.push("Record the effective date.");
      else if (document.effectiveOn > asOf) issues.push(`The Document does not become effective until ${document.effectiveOn}.`);
    }
    const operating = governedDocumentIsOperating(document, asOf, loaded.model) && issues.length === 0;
    const state = operating
      ? "active-and-operating"
      : document.status === "active"
        ? "active-with-gaps"
        : document.status === "approved" && issues.length === 0
          ? "ready-to-activate"
          : document.status === "approved"
            ? "approved-not-ready"
            : "approval-pending";
    assessments.push({
      auditId: audit.id,
      documentId: document.id,
      title: document.title,
      roles: [...new Set(link.roles)],
      state,
      label: auditDocumentActivationLabel(state),
      issues: [...new Set(issues)],
      approvedOn: document.approvedOn || null,
      activatedOn: document.activatedOn || null,
      activatedByIds: document.activatedByIds || [],
      effectiveOn: document.effectiveOn || null,
      approvalRevisionBound: Boolean(document.approvedContentRevisions),
      activationRevisionBound: Boolean(document.activatedContentRevisions),
      gapCount: [...new Set(issues)].length
    });
  }
  return assessments.sort((left, right) => left.title.localeCompare(right.title));
}

function auditDocumentActivationLabel(state) {
  return ({
    "approval-pending": "Approval pending in Step 5",
    "approved-not-ready": "Approved, engagement facts incomplete",
    "ready-to-activate": "Ready to activate in Step 5",
    "active-with-gaps": "Active with lifecycle or engagement gaps",
    "active-and-operating": "Active and ready for the engagement"
  })[state] || state;
}

async function managementDocumentLifecycleIssues(loaded, audit, definition, document, source, asOf, byId) {
  const issues = managementDocumentContentIssues(source, definition, audit);
  if (document.documentKind !== definition.kind) {
    issues.push(`Use documentKind ${definition.kind} for this Audit field.`);
  }
  const engagementEnd = coverageEnd(audit?.coverage);
  if (document.approvedOn && engagementEnd && document.approvedOn < engagementEnd) {
    issues.push(`Approve the final document on or after the engagement ${audit.auditKind === "soc-2-type-1" ? "date" : "period end"}.`);
  }
  if (definition.kind === "soc2-period-completeness" && document.approvedOn) {
    const latestReconciliation = loaded.resources
      .filter((record) => record.type === "audit-population" && record.auditId === audit.id)
      .map((record) => record.reconciledOn)
      .filter(Boolean)
      .sort()
      .at(-1);
    if (latestReconciliation && document.approvedOn < latestReconciliation) {
      issues.push("Approve the period completeness statement after the last population reconciliation.");
    }
  }
  if (definition.kind === "soc2-management-representation") {
    const signedEvidence = (document.evidenceIds || [])
      .map((id) => byId.get(id))
      .find((record) => (
        record?.type === "evidence"
        && record.status === "verified"
        && record.artifactKind === "signed-record"
        && record.artifactSubtype === "signed-management-representation"
        && (record.filePaths || []).length
      ));
    if (!signedEvidence) issues.push("Link verified signed-record Evidence with subtype signed-management-representation and a fixed-format copy of the signed letter.");
    else {
      const dateIssue = signedRepresentationDateIssue(signedEvidence, audit, loaded.model.modelVersion);
      if (dateIssue) issues.push(dateIssue);
    }
  }
  return issues;
}

async function documentsStage(loaded, audit, byId, asOf) {
  const definitions = applicableManagementDocuments(audit, loaded.model.auditReadiness || {});
  const items = [];
  for (const definition of definitions) {
    const document = audit?.[definition.field] ? byId.get(audit[definition.field]) : null;
    const source = document ? await primaryMarkdown(loaded, document) : "";
    const contentIssues = document
      ? await managementDocumentLifecycleIssues(loaded, audit, definition, document, source, asOf, byId)
      : [];
    const complete = Boolean(
      document
      && document.type === "document"
      && document.template !== true
      && governedDocumentIsOperating(document, asOf, loaded.model)
      && document.approvedOn
      && (document.ownerIds || []).length
      && (document.approverIds || []).length
      && partiesIndependent(document.ownerIds, document.approverIds, byId)
      && source
      && !contentIssues.length
    );
    const representationLater = definition.kind === "soc2-management-representation"
      && audit
      && ["planned", "in-progress", "fieldwork"].includes(audit.status);
    items.push(item(
      definition.kind,
      complete ? "complete" : representationLater ? "later" : "action",
      definition.title,
      complete
        ? ["legacy-v4", "historical"].includes(document.activationBasis)
          ? "Linked Markdown is complete and effective. Its historical lifecycle basis does not claim a separate activation event that was never recorded."
          : modelSupports(loaded.model, "governed-document-activation")
            ? "Linked Markdown is complete, independently approved, separately activated by a named Person, revision-bound at both events, and effective."
          : "Linked Markdown is complete, active, approved, and effective."
        : document
          ? `${definition.timing} ${contentIssues[0] || "Complete and approve the engagement-specific document."}`
          : `Link the starter ${definition.title.toLowerCase()} to this audit. ${definition.timing}`,
      document || { type: "document" }
    ));
  }
  return stage("documents", "Management Documents", "Prepare management's description, assertions, completeness work, and closing representations.", items);
}

export function signedRepresentationDateIssue(evidence, audit, modelVersion) {
  const engagementEnd = coverageEnd(audit?.coverage);
  const timingMessage = `The signed representation must be dated on or after the engagement ${audit?.auditKind === "soc-2-type-1" ? "date" : "period end"}.`;
  if (!modelSupports(modelVersion, "program-scope")) {
    return !evidence?.collectedOn || (engagementEnd && evidence.collectedOn < engagementEnd)
      ? timingMessage
      : null;
  }
  const signedOn = evidence?.businessEventAt?.slice(0, 10);
  if (!signedOn) {
    return "Record the letter's actual signing timestamp in the signed Evidence businessEventAt field. Collection time does not prove when management made the representations.";
  }
  if (audit?.reportDate && signedOn !== audit.reportDate) {
    return `The written representations are dated ${signedOn}; AT-C 205 requires them to be dated as of the practitioner's report date, ${audit.reportDate}.`;
  }
  return engagementEnd && signedOn < engagementEnd ? timingMessage : null;
}

function evidenceStage(audit, records, byId, model) {
  const controls = (audit?.controlIds || []).map((id) => byId.get(id)).filter(Boolean);
  const evidence = records.filter((record) => record.type === "evidence");
  const externalEvidence = evidence.filter((record) => (
    record.status === "verified"
    && (record.artifactKind !== "rendered-page" || record.sourceCommit)
    && evidenceRelevantToAuditDate(record, audit)
  ));
  const managedFamilies = (model.evidenceSourceFamilies || []).filter((family) => family.filegrcManaged === true);
  const externalFamilies = (model.evidenceSourceFamilies || []).filter((family) => family.filegrcManaged !== true);
  const evidenceFamiliesFor = (control) => (model.evidenceSourceFamilies || []).filter((family) => (
    (family.controlCodes || []).includes(control.code)
  ));
  const filegrcRecords = records.filter((record) => (
    !NON_EVIDENCE_RECORD_TYPES.has(record.type)
    && controlIdsForRecord(record, byId).size
    && recordRelevantToAuditDate(record, audit, model)
  ));
  const reconciledZeroPopulationControlIds = new Set(records
    .filter((record) => (
      record.type === "audit-population"
      && record.auditId === audit.id
      && record.status === "reconciled"
      && record.conclusion === "complete"
      && byId.get(record.sourceEvidenceId)?.populationCount === 0
    ))
    .flatMap((record) => record.controlIds || []));
  const managedControls = controls.filter((control) => managedFamilies.some((family) => (
    (family.controlCodes || []).includes(control.code)
  )));
  const controlsWithFilegrcRecords = managedControls.filter((control) => filegrcRecords.some((record) => (
    controlIdsForRecord(record, byId).has(control.id)
  )) || reconciledZeroPopulationControlIds.has(control.id));
  const externalControls = controls.filter((control) => externalFamilies.some((family) => (
    (family.controlCodes || []).includes(control.code)
  )) || !evidenceFamiliesFor(control).length);
  const controlsWithExternalEvidence = externalControls.filter((control) => externalEvidence.some((record) => (
    controlIdsForRecord(record, byId).has(control.id)
  )));
  const items = [
    item(
      "filegrc-evidence",
      managedControls.length && controlsWithFilegrcRecords.length === managedControls.length ? "complete" : managedControls.length ? "action" : "info",
      "Review filegrc Evidence",
      managedControls.length
        ? `${controlsWithFilegrcRecords.length} of ${managedControls.length} selected controls that use filegrc workflows have a dated operating record or reconciled zero-event population for the formal period. Complete each Step 4 record, link it to the control, and add results in its structured fields or Markdown.`
        : "No selected controls use a dedicated filegrc operating record.",
      filegrcRecords[0] || { type: managedFamilies[0]?.operationRecordTypes?.[0] || "control" }
    ),
    item(
      "external-evidence",
      externalControls.length && controlsWithExternalEvidence.length === externalControls.length ? "complete" : externalControls.length ? "action" : "info",
      "Review Evidence Artifacts",
      externalControls.length
        ? `${controlsWithExternalEvidence.length} of ${externalControls.length} selected controls that rely on external Components have reviewed Evidence Artifacts for the formal period. Confirm the source Component, date or period, control links, collector, actual reviewer, and retained artifact or approved external reference. The collector may also review unless independence is specifically required.`
        : "No selected controls require a separate Evidence Artifact.",
      externalEvidence[0] || { type: "evidence" }
    )
  ];
  const v4 = modelSupports(model, "program-scope");
  const systems = records.filter((record) => record.type === (v4 ? "component" : "system") && record.status === "active");
  const sourceId = (record) => v4 ? record.sourceComponentId : record.sourceSystemId;
  for (const source of model.evidenceSourceFamilies || []) {
    const relevantControls = controls.filter((control) => (source.controlCodes || []).includes(control.code));
    if (!relevantControls.length) {
      items.push(item(
        `source-${source.id}`,
        "info",
        source.title,
        `No mapped controls from this source category are selected. ${source.timing}`
      ));
      continue;
    }
    if (source.filegrcManaged === true) {
      const sourceRecords = filegrcRecords.filter((record) => (
        relevantControls.some((control) => controlIdsForRecord(record, byId).has(control.id))
      ));
      const coveredControls = relevantControls.filter((control) => sourceRecords.some((record) => (
        controlIdsForRecord(record, byId).has(control.id)
      )) || reconciledZeroPopulationControlIds.has(control.id));
      const zeroPopulationControls = relevantControls.filter((control) => (
        reconciledZeroPopulationControlIds.has(control.id)
      ));
      items.push(item(
        `filegrc-${source.id}`,
        coveredControls.length === relevantControls.length ? "complete" : "action",
        source.title,
        coveredControls.length === relevantControls.length
          ? `${sourceRecords.length} dated filegrc ${sourceRecords.length === 1 ? "record" : "records"} and ${zeroPopulationControls.length} reconciled zero-population ${zeroPopulationControls.length === 1 ? "conclusion cover" : "conclusions cover"} ${relevantControls.length} mapped controls. Supporting artifacts are linked from the operating records or population export.`
          : `${coveredControls.length} of ${relevantControls.length} mapped controls have a dated ${source.operationRecordTypes.map(displayValue).join(" or ")} record for the formal period. Complete the Step 4 work and attach or reference any supporting external artifact on that record.`,
        sourceRecords[0] || { type: source.operationRecordTypes[0] }
      ));
      continue;
    }
    const sourceSystems = systems.filter((system) => (
      (system.evidenceSourceKinds || []).some((kind) => (source.sourceKinds || []).includes(kind))
    ));
    const coveredControls = relevantControls.filter((control) => externalEvidence.some((record) => (
      sourceSystems.some((system) => system.id === sourceId(record))
      && controlIdsForRecord(record, byId).has(control.id)
    )));
    const status = sourceSystems.length && coveredControls.length === relevantControls.length ? "complete" : "action";
    const message = !sourceSystems.length
      ? `${source.description} Add the authoritative systems to Systems and assign these evidence source roles: ${(source.sourceKinds || []).map(displayValue).join(", ")}. ${source.timing}`
      : coveredControls.length !== relevantControls.length
        ? `${sourceSystems.map((system) => system.title).join(", ")} ${sourceSystems.length === 1 ? "is" : "are"} cataloged, but reviewed source evidence covers ${coveredControls.length} of ${relevantControls.length} mapped controls. ${source.timing}`
        : `${sourceSystems.map((system) => system.title).join(", ")} provide reviewed source evidence for ${relevantControls.length} mapped controls. ${source.timing}`;
    items.push(item(
      `source-${source.id}`,
      status,
      source.title,
      message,
      externalEvidence.find((record) => sourceSystems.some((system) => system.id === sourceId(record)))
        || sourceSystems[0]
        || { type: v4 ? "component" : "system" }
    ));
  }
  return stage("evidence", "Audit Evidence", `Review both evidence paths: dated filegrc operating records and substantively reviewed ${v4 ? "Evidence Artifacts from authoritative Components" : "External Evidence from authoritative systems"}. filegrc includes both in the audit packet.`, items);
}

function populationsStage(audit, records, byId, model) {
  if (audit && audit.auditKind !== "soc-2-type-2") {
    return stage(
      "populations",
      "Population Completeness",
      "Complete period populations apply to Type 2 operating-effectiveness testing.",
      [item("type-2-only", "info", "No Type 2 population plan required", "A Type 1 report evaluates design and implementation as of one date. The auditor may still request specific inventories or evidence.")]
    );
  }
  const populations = audit
    ? records.filter((record) => (
        record.type === "audit-population"
        && record.auditId === audit.id
        && record.status !== "superseded"
      ))
    : [];
  const templates = applicablePopulationTemplates(
    audit,
    records,
    model.auditReadiness?.populationTemplates || [],
    populations
  );
  const kinds = new Set(templates.map(({ kind }) => kind));
  const custom = [...new Set(populations.map(({ populationKind }) => populationKind))]
    .filter((kind) => !kinds.has(kind)).map((kind) => ({ kind, title: kind }));
  const items = [...templates, ...custom].flatMap((template) => {
    const matching = populations.filter((record) => record.populationKind === template.kind);
    return (matching.length ? matching : [null]).map((population, index) => {
      const key = index === 0 ? template.kind : population.id;
      const result = populationResult(population, audit, byId);
      const preparationComplete = populationPreparationComplete(population, audit);
      return item(
        `population-${key}`,
        result.status,
        population?.title || template.title,
        result.message || `Use ${template.sourcePrompt} as the starting point, then record the exact authoritative source.`,
        population || { type: "audit-population" },
        {
          progressUnits: population?.status === "not-applicable" ? [
            {
              id: `population-${key}-applicability`,
              status: result.status,
              title: `${template.title} applicability decision`
            }
          ] : [
            {
              id: `population-${key}-preparation`,
              status: preparationComplete ? "complete" : "action",
              title: `${template.title} preparation`
            },
            {
              id: `population-${key}-conclusion`,
              status: result.status === "complete" ? "complete" : preparationComplete ? "action" : "blocked",
              title: `${template.title} reconciliation conclusion`
            }
          ]
        }
      );
    });
  });
  return stage(
    "populations",
    "Population Completeness",
    "Management reconciles complete populations for the exact period. A zero count still needs a source export and recorded query.",
    items
  );
}

function auditorStage(audit, byId, modelVersion) {
  const subsequentEventsIssue = audit ? subsequentEventsReviewIssue(audit) : null;
  const subsequentEventsStatus = !audit || ["planned", "in-progress", "fieldwork"].includes(audit.status)
    ? "later"
    : subsequentEventsIssue ? "action" : "complete";
  const signatoryIssue = audit && ["report-draft", "issued", "delivered", "complete"].includes(audit.status)
    ? signatoryAppointmentIssue(audit, byId)
    : null;
  const signatoryStatus = !audit || ["planned", "in-progress", "fieldwork"].includes(audit.status)
    ? "later"
    : signatoryIssue ? "action" : "complete";
  const managementItems = modelSupports(modelVersion, "program-scope") ? [
    item(
      "subsequent-events",
      subsequentEventsStatus,
      "Review subsequent events through the report date",
      subsequentEventsIssue?.message || "Management recorded the subsequent-events review through the CPA report date.",
      audit || { type: "audit" }
    ),
    item(
      "signatory-authority",
      signatoryStatus,
      "Confirm signatory authority",
      signatoryIssue?.message || "The linked Appointments establish the signers' authority on the CPA report date.",
      audit || { type: "audit" }
    )
  ] : [];
  return stage("auditor", "Fieldwork and Report", "filegrc prepares the record set but does not make the CPA firm's independent judgments.", [
    ...managementItems,
    item("firm-eligibility", "external", "Firm eligibility and independence", "Confirm directly with the engagement partner that the firm and signing practitioner meet applicable licensing, peer-review, ethics, and independence requirements. Keep the signed engagement terms with the audit record if management needs a copy."),
    item("sampling", "external", "Sample selection and independent testing", "The auditor chooses samples, performs tests, evaluates exceptions, and decides whether more work is needed."),
    item("report", "external", "Report and opinion", "Management reviews and signs its representations. The auditor issues the final report and opinion."),
    item("criteria", "external", "Authoritative criteria and examination guidance", "filegrc stores reference IDs and orientation text. Use the publisher's current official criteria and the engagement team's examination guidance for scope, evaluation, and reporting.")
  ]);
}

export function populationResult(population, audit, byId) {
  if (!population) return { status: "action", message: "Initialize this population for the engagement." };
  if (!coverageMatches(
    population.coverage,
    coverageStart(audit?.coverage),
    coverageEnd(audit?.coverage)
  )) {
    return { status: "action", message: "The population period does not match the exact audit period." };
  }
  if (population.status === "not-applicable") {
    if ((population.controlIds || []).length) {
      return { status: "action", message: "This population is linked to in-scope controls, so it cannot be marked not applicable. Reconcile it or remove the incorrect control links." };
    }
    return population.notApplicableReason
      ? { status: "complete", message: `Not applicable: ${population.notApplicableReason}` }
      : { status: "action", message: "Document why this population does not apply." };
  }
  if (population.status !== "reconciled") {
    return { status: "action", message: `${displayValue(population.status)}. Export and reconcile the complete population, even when its count is zero.` };
  }
  const evidence = byId.get(population.sourceEvidenceId);
  const requiredEvidence = [
    "generatedAt",
    "timezone",
    "queryDescription",
    "populationCount",
    "completenessValidation",
    "accuracyValidation"
  ];
  const evidenceComplete = evidence
    && evidence.type === "evidence"
    && evidence.artifactKind === "population-export"
    && evidence.status === "verified"
    && (population.ownerIds || []).length > 0
    && (population.sourceComponentId || population.sourceSystemId)
    && (evidence.sourceComponentId || evidence.sourceSystemId) === (population.sourceComponentId || population.sourceSystemId)
    && coverageMatches(
      evidence.coverage,
      coverageStart(audit.coverage),
      coverageEnd(audit.coverage)
    )
    && requiredEvidence.every((field) => evidence[field] !== undefined && evidence[field] !== null && evidence[field] !== "");
  const reconciliationComplete = (population.reconciledByIds || []).length
    && population.reconciledOn
    && ["complete", "complete-with-exceptions"].includes(population.conclusion)
    && (population.conclusion !== "complete-with-exceptions" || population.reconciliationSummary);
  const generatedOn = timestampDate(evidence?.generatedAt, evidence?.timezone);
  const sequenceComplete = Number.isInteger(evidence?.populationCount)
    && evidence.populationCount >= 0
    && generatedOn > coverageEnd(audit.coverage)
    && population.reconciledOn >= generatedOn;
  if (!evidenceComplete || !reconciliationComplete || !sequenceComplete) {
    return { status: "action", message: "Finish the reconciliation and link a verified population export with its exact query, timezone, count, completeness check, and accuracy check." };
  }
  return {
    status: "complete",
    message: `${evidence.populationCount} items reconciled from ${evidence.sourceDescription || "the authoritative source"}${population.conclusion === "complete-with-exceptions" ? " with documented exceptions" : ""}.`
  };
}

function populationPreparationComplete(population, audit) {
  if (!population || !coverageMatches(
    population.coverage,
    coverageStart(audit?.coverage),
    coverageEnd(audit?.coverage)
  )) return false;
  if (population.status === "not-applicable") {
    return !(population.controlIds || []).length && Boolean(String(population.notApplicableReason || "").trim());
  }
  return Boolean(
    (population.ownerIds || []).length
    && (population.sourceComponentId || population.sourceSystemId)
  );
}

function timestampDate(value, timezone) {
  if (!value || !timezone) return null;
  const instant = new Date(value);
  if (Number.isNaN(instant.getTime())) return null;
  try {
    const parts = new Intl.DateTimeFormat("en-US", {
      timeZone: timezone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit"
    }).formatToParts(instant);
    const fields = Object.fromEntries(parts.map(({ type, value: item }) => [type, item]));
    return `${fields.year}-${fields.month}-${fields.day}`;
  } catch {
    return null;
  }
}

async function primaryMarkdown(loaded, record) {
  const definition = loaded.model.resources[record.type];
  const item = markdownEntries(loaded.model, record).find((entry) => (
    definition.markdown?.[entry.name]?.primary || entry.name === loaded.model.recordContent?.slot
  ));
  if (!item) return "";
  try {
    return await readFile(resolveDataPath(loaded.root, item.path), "utf8");
  } catch (error) {
    if (error.code === "ENOENT") return "";
    throw error;
  }
}

function initializationNeeded(audit, records, model) {
  const readiness = model.auditReadiness || {};
  const needsDocumentLink = applicableManagementDocuments(audit, readiness)
    .some((definition) => {
      const linked = records.find((record) => record.id === audit[definition.field]);
      return (!linked || linked.template === true) && records.some((record) => (
        record.type === "document" && record.documentKind === definition.kind
      ));
    });
  const populationKinds = new Set(records
    .filter((record) => record.type === "audit-population" && record.auditId === audit.id)
    .map((record) => record.populationKind));
  const needsPopulation = audit.auditKind === "soc-2-type-2"
    && applicablePopulationTemplates(audit, records, readiness.populationTemplates || [])
    .some((template) => !populationKinds.has(template.kind));
  return needsDocumentLink || needsPopulation;
}

function applicablePopulationTemplates(audit, records, templates, existingPopulations = []) {
  const selectedControls = (audit?.controlIds || [])
    .map((id) => records.find((record) => record.type === "control" && record.id === id))
    .filter(Boolean);
  const selectedCodes = new Set(selectedControls.map(({ code }) => code).filter(Boolean));
  const existingKinds = new Set(existingPopulations.map(({ populationKind }) => populationKind));
  const recognizedCodes = new Set(templates.flatMap(({ controlCodes }) => controlCodes || []));
  if (selectedControls.some(({ code }) => !code || !recognizedCodes.has(code))) return templates;
  return templates.filter((template) => (
    existingKinds.has(template.kind)
    || (template.controlCodes || []).some((code) => selectedCodes.has(code))
  ));
}

function applicableManagementDocuments(audit, readiness) {
  return (readiness.managementDocuments || []).filter((definition) => (
    !audit || !definition.engagementKinds?.length || definition.engagementKinds.includes(audit.auditKind)
  ));
}

function evidenceOverlaps(record, start, end) {
  return coverageOverlaps(record.coverage, start, end)
    || (record.collectedOn && record.collectedOn >= start && record.collectedOn <= end);
}

function evidenceRelevantToAuditDate(record, audit) {
  if (!audit) return false;
  if (audit.auditKind === "soc-2-type-1") {
    const date = coverageStart(audit.coverage);
    return Boolean(date) && (
      coverageContains(record.coverage, date)
      || record.collectedOn === date
    );
  }
  const start = coverageStart(audit.coverage);
  const end = coverageEnd(audit.coverage);
  return Boolean(start && end) && evidenceOverlaps(record, start, end);
}

function recordRelevantToAuditDate(record, audit, model) {
  if (!audit) return false;
  const start = coverageStart(audit.coverage);
  const end = coverageEnd(audit.coverage);
  if (!start || !end) return false;
  if (coverageOverlaps(record.coverage, start, end)) return true;
  const definition = model.resources[record.type];
  const fields = { ...model.commonFields, ...(definition?.fields || {}) };
  return Object.entries(fields).some(([name, field]) => {
    const value = record[name];
    if (field.type === "date") return value >= start && value <= end;
    if (field.type === "timestamp" && typeof value === "string") {
      const date = value.slice(0, 10);
      return date >= start && date <= end;
    }
    return false;
  });
}

function controlIdsForRecord(record, byId, seen = new Set()) {
  const ids = new Set();
  if (!record || seen.has(record.id)) return ids;
  seen.add(record.id);
  if (record.type === "control") ids.add(record.id);
  for (const id of record.controlIds || []) ids.add(id);
  if (record.controlId) ids.add(record.controlId);
  if (record.obligationId) {
    for (const id of byId.get(record.obligationId)?.controlIds || []) ids.add(id);
  }
  for (const candidate of byId.values()) {
    if (
      candidate.type === "obligation"
      && (candidate.completionResourceIds || []).includes(record.id)
    ) {
      for (const id of candidate.controlIds || []) ids.add(id);
    }
  }
  for (const subjectId of record.subjectResourceIds || []) {
    for (const id of controlIdsForRecord(byId.get(subjectId), byId, seen)) ids.add(id);
  }
  for (const sourceId of record.sourceResourceIds || []) {
    for (const id of controlIdsForRecord(byId.get(sourceId), byId, seen)) ids.add(id);
  }
  if (record.sourceResourceId) {
    for (const id of controlIdsForRecord(byId.get(record.sourceResourceId), byId, seen)) ids.add(id);
  }
  return ids;
}

function hasMeaningfulValue(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  return Object.values(value).some((item) => (
    typeof item === "string" ? item.trim() : item && typeof item === "object" ? hasMeaningfulValue(item) : false
  ));
}

function containsOpenPlaceholder(source) {
  return /\[[^\]\n]{2,}\](?!\()/u.test(source);
}

function managementDocumentContentIssues(source, definition, audit) {
  if (!source) return ["Add the required Markdown content."];
  if (containsOpenPlaceholder(source)) return ["Replace every bracketed preparation placeholder before approval."];
  if (definition.kind === "soc2-management-assertion" && audit) {
    const incompatibleKind = audit.auditKind === "soc-2-type-1" ? "Type 2" : "Type 1";
    if (new RegExp(`^#{1,6}\\s+${incompatibleKind} Assertion(?: Draft)?\\s*$`, "imu").test(source)) {
      return [`Remove the ${incompatibleKind} assertion from this ${audit.auditKind === "soc-2-type-1" ? "Type 1" : "Type 2"} engagement document.`];
    }
  }
  const words = source.match(/[\p{L}\p{N}][\p{L}\p{N}'’-]*/gu) || [];
  if (definition.minimumWords && words.length < definition.minimumWords) {
    return [`Add substantive content; this document has ${words.length} words and the preparation check expects at least ${definition.minimumWords}.`];
  }
  const missingHeadings = (definition.requiredHeadings || []).filter((heading) => (
    !new RegExp(`^#{1,6}\\s+.*\\b${escapeRegExp(heading)}\\b`, "imu").test(source)
  ));
  if (missingHeadings.length) return [`Add the missing description sections: ${missingHeadings.join(", ")}.`];
  if (definition.dateBinding === "engagement" && audit) {
    const dates = [coverageStart(audit.coverage), coverageEnd(audit.coverage)];
    if (dates.some((date) => date && !source.includes(date))) {
      return ["Name the exact engagement date or period in the document."];
    }
  }
  return [];
}

function engagementDocument(template, definition, audit, id) {
  const {
    approvedOn,
    effectiveOn,
    evidenceIds,
    id: ignoredId,
    status: ignoredStatus,
    supersedesId,
    template: ignoredTemplate,
    title: ignoredTitle,
    ...shared
  } = template;
  return {
    ...shared,
    id,
    title: `${audit.title}: ${definition.title}`,
    status: "draft",
    ownerIds: [...audit.ownerIds],
    ...(audit.systemIds?.length ? { systemIds: [...audit.systemIds] } : {}),
    version: "0.1"
  };
}

function materializeManagementMarkdown(source, audit, records) {
  const keep = audit.auditKind === "soc-2-type-1" ? "type-1" : "type-2";
  const discard = keep === "type-1" ? "type-2" : "type-1";
  const withoutDiscarded = source.replace(
    new RegExp(`<!-- ${discard}:start -->[\\s\\S]*?<!-- ${discard}:end -->\\s*`, "g"),
    ""
  );
  const systems = (audit.systemIds || [])
    .map((id) => records.find((record) => record.id === id)?.title)
    .filter(Boolean)
    .join(", ");
  const categoryTags = new Set(["security", "availability", "processing-integrity", "confidentiality", "privacy"]);
  const categories = [...new Set((audit.requirementIds || [])
    .flatMap((id) => records.find((record) => record.id === id)?.tags || [])
    .filter((tag) => categoryTags.has(tag))
    .map(displayValue))]
    .join(", ");
  const period = audit.auditKind === "soc-2-type-1"
    ? coverageStart(audit.coverage) || "[as-of date]"
    : coverageStart(audit.coverage) && coverageEnd(audit.coverage)
      ? coverageLabel(audit.coverage)
      : "[start date] through [end date]";
  return withoutDiscarded
    .replaceAll(`<!-- ${keep}:start -->`, "")
    .replaceAll(`<!-- ${keep}:end -->`, "")
    .replaceAll("[as-of date]", coverageStart(audit.coverage) || "[as-of date]")
    .replaceAll("[start date]", coverageStart(audit.coverage) || "[start date]")
    .replaceAll("[end date]", coverageEnd(audit.coverage) || "[end date]")
    .replaceAll("[engagement date or period]", period)
    .replaceAll("[engagement scope]", audit.scope || "[engagement scope]")
    .replaceAll("[in-scope systems]", systems || "[in-scope systems]")
    .replaceAll("[selected categories]", categories || "[selected categories]")
    .replaceAll(
      "[Carve-out, inclusive, or not applicable]",
      audit.subserviceConclusion
        ? audit.subserviceConclusion === "not-applicable"
          ? `Not applicable: ${audit.subserviceConclusionRationale || "[explain the conclusion]"}`
          : `${[...new Set((audit.subserviceTreatments || []).map(({ method }) => displayValue(method)))].join(" and ") || "[record subservice treatments]"}: ${audit.subserviceConclusionRationale || "[explain the conclusion]"}`
        : audit.subserviceMethod
          ? displayValue(audit.subserviceMethod)
          : "[Carve-out, inclusive, or not applicable]"
    );
}

function escapeRegExp(value) {
  return String(value).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function auditSummary(audit) {
  return {
    id: audit.id,
    title: audit.title,
    status: audit.status,
    kind: audit.auditKind,
    coverage: audit.coverage || null
  };
}

function stage(id, title, description, items) {
  return { id, title, description, items };
}

function item(id, status, title, message, resource = {}, options = {}) {
  return {
    id,
    status,
    title,
    message,
    ...(resource.type ? { resourceType: resource.type } : {}),
    ...(resource.id ? { resourceId: resource.id } : {}),
    ...(resource.type ? { destination: resource.id
      ? { kind: "record", resourceType: resource.type, resourceId: resource.id }
      : { kind: "collection", resourceType: resource.type } } : {}),
    ...(options.commands?.length ? { commands: options.commands } : {}),
    ...(options.affectedActionItemIds?.length ? { affectedActionItemIds: options.affectedActionItemIds } : {}),
    ...(options.affectedEventIds?.length ? { affectedEventIds: options.affectedEventIds } : {}),
    ...(options.lateCount ? { lateCount: options.lateCount } : {}),
    ...(options.progressUnits?.length ? { progressUnits: options.progressUnits } : {}),
    ...(options.progressUnit === false ? { progressUnit: false } : {})
  };
}

function countStatuses(items) {
  const counts = { complete: 0, action: 0, later: 0, external: 0, info: 0 };
  for (const item of items) counts[item.status] = (counts[item.status] || 0) + 1;
  return counts;
}

function displayValue(value) {
  return String(value || "not started").replaceAll("-", " ").replace(/\b\w/g, (character) => character.toUpperCase());
}
