import { retentionDecisionSourceRevisions } from "./retention.js";
import { scheduleSetRecords, scheduleSetInputs } from "./schedule-set.js";
import { modelSupports } from "../model/index.js";
import { programComponents, selectedRequirementIds } from "./program.js";
import { resourceReviewRevisionsSync, retentionReviewResourceIds, retentionSystemUses, retentionUses } from "./retention.js";
import { documentIsAuditSpecific } from "./program-lifecycle.js";

export function scopedCollectionRecords(loaded, resourceType, program) {
  if (!modelSupports(loaded.model, "program-scope")) {
    return loaded.resources.filter((record) => record.type === resourceType);
  }
  if (resourceType === "retention-schedule-item" && modelSupports(loaded.model, "retention-schedule-approval")) {
    return loaded.resources.filter((record) => (
      record.type === resourceType && !["retired", "superseded"].includes(record.status)
    ));
  }
  if (resourceType === "obligation") return scheduleSetRecords(loaded, program);
  if (resourceType === "person") {
    return scopedProgramPeople(loaded, program);
  }
  if (resourceType === "vendor") {
    const scopedVendorIds = new Set(programComponents(loaded, program).map(({ vendorId }) => vendorId).filter(Boolean));
    const auditVendorIds = new Set(loaded.resources
      .filter((record) => record.type === "audit" && record.auditorVendorId)
      .map(({ auditorVendorId }) => auditorVendorId));
    const auditOnlyVendorIds = Number(loaded.model.modelVersion) >= 7
      ? auditVendorIds
      : new Set(loaded.resources
          .filter((record) => (
            record.type === "vendor"
            && auditVendorIds.has(record.id)
            && /(?:audit|accounting|cpa)/i.test(record.category || "")
          ))
          .map(({ id }) => id));
    return loaded.resources.filter((record) => (
      record.type === "vendor"
      && (!auditOnlyVendorIds.has(record.id) || scopedVendorIds.has(record.id))
    ));
  }
  const scopedProgram = program || {};
  const components = programComponents(loaded, scopedProgram);
  const componentIds = new Set(components.map(({ id }) => id));
  const systemIds = new Set(scopedProgram.systemIds || []);
  const controlIds = new Set(scopedProgram.controlIds || []);
  const selected = {
    system: systemIds,
    component: componentIds,
    control: controlIds,
    framework: new Set(scopedProgram.frameworkIds || []),
    "complementary-control": new Set(loaded.resources.filter((record) => (
      record.type === "complementary-control"
      && record.status !== "superseded"
      && record.status !== "retired"
      && (
        (record.systemIds || []).some((id) => systemIds.has(id))
        || (record.relatedControlIds || []).some((id) => controlIds.has(id))
        || (record.componentIds || []).some((id) => componentIds.has(id))
      )
    )).map(({ id }) => id)),
    asset: new Set(loaded.resources.filter((record) => (
      record.type === "asset" && (record.componentIds || []).some((id) => componentIds.has(id))
    )).map(({ id }) => id))
  }[resourceType];
  return loaded.resources.filter((record) => (
    record.type === resourceType
    && (!selected || selected.has(record.id))
    && (resourceType !== "control" || record.status === "implemented")
  ));
}

// These records can change which members enter a collection even when they
// are not part of its current revision inputs yet.
const COLLECTION_MEMBERSHIP_SOURCES = {
  person: ["workspace", "program", "appointment", "team", "system", "component", "vendor", "control", "policy", "document", "obligation"],
  vendor: ["program", "system", "component", "audit"],
  component: ["program", "system", "control"],
  "complementary-control": ["program", "system", "component", "control"],
  "information-type": ["program", "system", "component", "vendor"],
  "retention-schedule-item": ["program", "system", "component", "vendor", "control", "information-type", "source-coverage"],
  framework: ["program"],
  system: ["program"],
  control: ["program"]
};

export function collectionMembershipSourceTypes(resourceType) {
  return COLLECTION_MEMBERSHIP_SOURCES[resourceType] || [];
}

export function retentionScheduleReviewScope(loaded) {
  const programs = loaded.resources.filter((record) => (
    record.type === "program" && record.status !== "retired"
  ));
  return {
    id: "workspace",
    programIds: programs.map(({ id }) => id).sort(),
    systemIds: [...new Set(programs.flatMap((record) => record.systemIds || []))],
    controlIds: [...new Set(programs.flatMap((record) => record.controlIds || []))],
    frameworkIds: [...new Set(programs.flatMap((record) => record.frameworkIds || []))]
  };
}

const RECORD_PROPOSAL_COLLECTIONS = new Set([
  "component",
  "vendor",
  "complementary-control",
  "information-type"
]);

export function collectionRecordProposals(loaded, resourceType, records, program) {
  if (!RECORD_PROPOSAL_COLLECTIONS.has(resourceType)) return [];
  const currentRecords = records.filter((record) => collectionRecordIsCurrent(record));
  const scopedIds = new Set(currentRecords.map(({ id }) => id));
  const candidates = new Map(currentRecords.map((record) => [record.id, record]));
  const activePrograms = loaded.resources.filter((record) => record.type === "program" && record.status !== "retired");
  if (activePrograms.length === 1 && activePrograms[0].id === program?.id && ["component", "complementary-control"].includes(resourceType)) {
    for (const record of loaded.resources) {
      if (
        record.type !== resourceType
        || ["retired", "superseded"].includes(record.status)
        || collectionRecordProposalComplete(record, loaded)
      ) continue;
      candidates.set(record.id, record);
    }
  }
  return [...candidates.values()].map((record) => {
    const complete = scopedIds.has(record.id) && collectionRecordProposalComplete(record, loaded);
    const dependencies = complete ? [] : operatingProposalDependencies(record, loaded, program);
    const dormant = ["planned", "evaluating"].includes(record.status) && !dependencies.length;
    return {
      resourceId: record.id,
      title: record.title,
      complete,
      operatingStatus: complete ? "complete" : dormant ? "later" : "action",
      ...(dependencies.length ? { operatingDependencyIds: dependencies.map(({ id }) => id).sort() } : {})
    };
  });
}

// A proposal describes a possible future choice. Scope links alone do not prove
// use. Setup logins have their own account reconciliation; implementation and
// processing remain actionable even while inventory says planned/evaluating.
function operatingProposalDependencies(record, loaded, program) {
  const selectedControlIds = new Set(program?.controlIds || []);
  const componentDependencies = (componentId) => loaded.resources.filter((source) => (
    source.type === "control" && source.status === "implemented" && selectedControlIds.has(source.id)
      && [...(source.componentIds || []), ...(source.evidenceSourceComponentIds || [])].includes(componentId)
    || source.type === "asset" && source.status === "active" && (source.componentIds || []).includes(componentId)
    || source.type === "source-coverage" && source.status === "active" && source.componentId === componentId
  ));
  // Deprecation does not end operation. A planned Component can also already
  // be relied on, so propagate direct operational proof without following scope
  // links recursively or treating proposals as proof for one another.
  const componentIsOperating = (source) => ["active", "deprecated"].includes(source.status)
    || source.status === "planned" && componentDependencies(source.id).length > 0;
  if (record.type === "component") return componentDependencies(record.id);
  if (record.type === "vendor") return loaded.resources.filter((source) => (
    source.type === "component" && source.vendorId === record.id && componentIsOperating(source)
  ));
  if (record.type === "information-type") return loaded.resources.filter((source) => (
    ["system", "vendor"].includes(source.type) && ["active", "deprecated"].includes(source.status)
      && (source.informationTypeIds || []).includes(record.id)
    || source.type === "component" && componentIsOperating(source)
      && (source.informationUses || []).some(({ informationTypeId }) => informationTypeId === record.id)
  ));
  if (record.type === "complementary-control") return loaded.resources.filter((source) => (
    source.type === "control" && source.status === "implemented" && selectedControlIds.has(source.id)
      && (record.relatedControlIds || []).includes(source.id)
    || source.type === "component" && componentIsOperating(source) && (record.componentIds || []).includes(source.id)
  ));
  return [];
}

function collectionRecordIsCurrent(record) {
  if (record.type === "vendor") return !["deprecated", "terminated"].includes(record.status);
  if (record.type === "information-type") return !["superseded", "retired"].includes(record.status);
  if (record.type === "complementary-control") return !["superseded", "retired"].includes(record.status);
  return record.status !== "retired";
}

function collectionRecordProposalComplete(record, loaded) {
  if (record.type === "vendor") return record.status !== "evaluating";
  if (record.type === "component") {
    if (record.status === "planned") return false;
    if (record.status === "retired") return true;
    return record.status === "active"
      && Boolean(String(record.description || "").trim())
      && (record.ownerIds || []).length > 0
      && (record.systemUses || []).length > 0
      && (record.systemUses || []).every(({ roles, rationale }) => (
        (roles || []).length > 0 && Boolean(String(rationale || "").trim())
      ));
  }
  if (record.type === "information-type") {
    if (record.status === "retired") return true;
    const classification = loaded.resources.find(({ id, type }) => type === "classification" && id === record.classificationId);
    return record.status === "active" && classification?.status === "active";
  }
  return record.status !== "planned";
}

export function selectScopedCollectionRecords(loaded, selector, program) {
  if (!selector?.resourceType) return [];
  return scopedCollectionRecords(loaded, selector.resourceType, program).filter((record) => (
    (!selector.statuses?.length || selector.statuses.includes(record.status))
    && (!selector.criticalities?.length || selector.criticalities.includes(record.criticality))
  ));
}

function scopedProgramPeople(loaded, program = {}) {
  const personIds = new Set(loaded.resources.filter(({ type }) => type === "person").map(({ id }) => id));
  const systemIds = new Set(program.systemIds || []);
  const controlIds = new Set(program.controlIds || []);
  const policyIds = new Set(loaded.resources
    .filter(({ type, status, programRole }) => (
      type === "policy" && !["superseded", "retired"].includes(status) && programRole !== "reference"
    ))
    .map(({ id }) => id));
  const components = programComponents(loaded, program);
  const componentIds = new Set(components.map(({ id }) => id));
  const vendorIds = new Set([
    ...components.map(({ vendorId }) => vendorId).filter(Boolean),
    ...scopedCollectionRecords(loaded, "vendor", program).map(({ id }) => id)
  ]);
  const sources = loaded.resources.filter((record) => (
    ["workspace", "program", "appointment", "team"].includes(record.type)
    || record.type === "system" && systemIds.has(record.id) && record.status !== "retired"
    || record.type === "component" && componentIds.has(record.id)
    || record.type === "vendor" && vendorIds.has(record.id) && !["deprecated", "terminated"].includes(record.status)
    || record.type === "control" && controlIds.has(record.id) && record.status !== "retired"
    || record.type === "policy" && policyIds.has(record.id)
    || record.type === "document" && record.workflowScope !== "engagement" && !["superseded", "retired"].includes(record.status)
    || record.type === "obligation" && record.status !== "retired" && (
      (record.controlIds || []).some((id) => controlIds.has(id))
      || (record.policyIds || []).some((id) => policyIds.has(id))
    )
  ));
  const selected = new Set();
  const visit = (value) => {
    if (typeof value === "string" && personIds.has(value)) selected.add(value);
    else if (Array.isArray(value)) value.forEach(visit);
    else if (value && typeof value === "object") Object.values(value).forEach(visit);
  };
  sources.forEach(visit);
  return loaded.resources.filter((record) => record.type === "person" && selected.has(record.id));
}

export function collectionRevisionInputs(loaded, resourceType, program, options = {}) {
  if (resourceType === "obligation") return scheduleSetInputs(loaded, program, options);
  const legacy = options.legacy === true;
  const currentModel = modelSupports(loaded.model, "retention-schedule-approval");
  const reviewed = scopedCollectionRecords(loaded, resourceType, program);
  if (!modelSupports(loaded.model, "program-scope")) {
    return reviewed.map((record) => ({ record, value: record, includeContent: true }));
  }
  const byId = new Map(loaded.resources.map((record) => [record.id, record]));
  const records = new Map(reviewed.map((record) => [record.id, record]));
  const reviewedIds = new Set(records.keys());
  const scheduleDocumentIds = new Set(resourceType === "retention-schedule-item"
    ? reviewed.map((record) => record.scheduleDocumentId).filter(Boolean) : []);
  const addIds = (ids) => {
    for (const id of ids || []) {
      const record = byId.get(id);
      if (record) records.set(record.id, record);
    }
  };
  const addPartyIds = (ids) => {
    const pending = [...(ids || [])];
    const visited = new Set();
    while (pending.length) {
      const id = pending.shift();
      if (!id || visited.has(id)) continue;
      visited.add(id);
      const record = byId.get(id);
      if (!record) continue;
      records.set(record.id, record);
      if (record.type === "team") pending.push(...(record.memberIds || []), ...(record.chairIds || []));
      if (record.type === "appointment") pending.push(record.holderId);
    }
  };

  if (resourceType === "framework") {
    addIds(program?.systemIds);
    addIds(selectedRequirementIds(program || {}, loaded.model));
  }
  if (resourceType === "vendor") {
    for (const record of reviewed) {
      addIds([record.agreementDocumentId, record.classificationId]);
      addIds(record.informationTypeIds);
    }
  }
  if (resourceType === "system") {
    for (const record of reviewed) {
      addIds([record.classificationId]);
      addIds(record.informationTypeIds);
    }
  }
  if (resourceType === "component") {
    addIds(program?.systemIds);
    addIds(program?.controlIds);
    for (const record of reviewed) {
      addIds([record.vendorId, record.classificationId]);
      addIds((record.informationUses || []).map(({ informationTypeId }) => informationTypeId));
    }
  }
  if (resourceType === "control") {
    const obligations = loaded.resources.filter((record) => (
      record.type === "obligation"
      && record.status === "active"
      && (record.controlIds || []).some((id) => reviewedIds.has(id))
    ));
    const controlCodes = new Set(reviewed.map(({ code }) => code).filter(Boolean));
    const sourceFamilyIds = new Set((loaded.model.evidenceSourceFamilies || [])
      .filter((family) => (family.controlCodes || []).some((code) => controlCodes.has(code)))
      .map(({ id }) => id));
    const sourceCoverage = loaded.resources.filter((record) => (
      record.type === "source-coverage"
      && record.status !== "retired"
      && sourceFamilyIds.has(record.sourceFamilyId)
    ));
    const policyIds = new Set(reviewed.flatMap((record) => record.policyIds || []));
    const policies = loaded.resources.filter((record) => (
      record.type === "policy"
      && policyIds.has(record.id)
      && record.programRole !== "conditional"
      && !["superseded", "retired"].includes(record.status)
    ));
    const governedIds = new Set([
      ...policies.flatMap((record) => record.relatedDocumentIds || []),
      ...obligations.flatMap((record) => [
        ...(record.scopeResourceIds || []),
        ...(record.templateResourceId ? [record.templateResourceId] : [])
      ])
    ]);
    const governedContent = loaded.resources.filter((record) => (
      ["document", "training"].includes(record.type)
      && !["superseded", "retired"].includes(record.status)
      && (governedIds.has(record.id) || (record.controlIds || []).some((id) => reviewedIds.has(id)))
      && (record.type !== "document" || !documentIsAuditSpecific(record, loaded.model))
    ));
    addIds(program?.systemIds);
    addIds(obligations.map(({ id }) => id));
    addIds(sourceCoverage.map(({ id }) => id));
    addIds(policies.map(({ id }) => id));
    addIds(governedContent.map(({ id }) => id));
    for (const record of reviewed) {
      addIds(record.componentIds);
      addIds(record.evidenceSourceComponentIds);
      addPartyIds(record.ownerIds);
    }
    for (const obligation of obligations) addPartyIds(obligation.ownerIds);
    for (const record of [...policies, ...governedContent]) {
      addPartyIds([...(record.ownerIds || []), ...(record.approverIds || []), ...(record.approvedByIds || [])]);
    }
    for (const coverage of sourceCoverage) {
      addIds([coverage.componentId]);
      addIds(coverage.readinessTestEvidenceIds);
      addIds(coverage.retentionScheduleItemIds);
      addPartyIds([...(coverage.ownerIds || []), ...(coverage.retrieverIds || [])]);
      for (const rule of (coverage.retentionScheduleItemIds || []).map((id) => byId.get(id)).filter(Boolean)) {
        addIds(retentionReviewResourceIds(rule, loaded));
        addPartyIds([...(rule.ownerIds || []), ...(rule.approvedByIds || [])]);
      }
    }
  }
  if (resourceType === "information-type" && !legacy) {
    addIds(program?.systemIds);
    addIds(programComponents(loaded, program || {}).map(({ id }) => id));
    addIds(loaded.resources
      .filter((record) => record.type === "vendor" && record.status !== "retired")
      .map(({ id }) => id));
  }
  if (resourceType === "retention-schedule-item" && !legacy && modelSupports(loaded.model, "retention-schedule-approval")) {
    const programs = program
      ? [program]
      : loaded.resources.filter((record) => record.type === "program" && record.status !== "retired");
    const uses = programs.flatMap((candidate) => retentionUses(loaded, candidate));
    if (!options.retentionRuleSemantics) {
      addIds(uses.map(({ resource }) => resource.id));
      addIds(uses.map(({ informationTypeId }) => informationTypeId));
    }
    const schedules = loaded.resources
      .filter((record) => (
        record.type === "document"
        && record.documentKind === "schedule"
        && record.workflowScope === "program"
        && !["superseded", "retired"].includes(record.status)
      ))
    addIds(schedules.map(({ id }) => id));
    for (const schedule of schedules) {
      addPartyIds(schedule.ownerIds || []);
    }
    for (const record of reviewed) {
      addIds([record.scheduleDocumentId]);
      addIds(record.informationTypeIds);
      addIds(record.scopeResourceIds);
      addIds(record.sourceResourceIds);
      addPartyIds(record.ownerIds || []);
    }
  }
  if (resourceType === "complementary-control") {
    addIds(program?.systemIds);
    addIds(program?.controlIds);
    for (const record of reviewed) {
      addIds([record.vendorId]);
      addIds(record.requirementIds);
      addIds(record.commitmentIds);
      addIds(record.sourceDocumentIds);
      addIds(record.componentIds);
    }
  }
  return [...records.values()].map((record) => ({
    record,
    value: reviewedIds.has(record.id)
      ? resourceType === "retention-schedule-item" && modelSupports(loaded.model, "retention-schedule-approval")
        ? retentionScheduleRowProposalValue(record, loaded, options)
        : options.historicalReviewMetadata ? record : substantiveRevisionValue(record, options.legacyGovernedLifecycleMetadata)
      : resourceType === "retention-schedule-item"
        && modelSupports(loaded.model, "retention-schedule-approval")
        && record.type === "document"
          ? retentionScheduleDocumentProposalValue(record)
          : options.historicalReviewMetadata
            ? dependencyRevisionValue(resourceType, record, legacy, true, currentModel)
            : substantiveRevisionValue((options.retentionRuleSemantics && ["component", "vendor", "system"].includes(record.type) ? { id: record.id, type: record.type } : dependencyRevisionValue(resourceType, record, legacy, false, currentModel, scheduleDocumentIds, options.legacyRetentionSourceBasis)), options.legacyGovernedLifecycleMetadata),
    includeContent: legacy
      || reviewedIds.has(record.id)
      || dependencyContentAffectsRevision(resourceType, record, options.historicalReviewMetadata, currentModel, scheduleDocumentIds, options.legacyRetentionSourceBasis)
  }));
}

function retentionScheduleRowProposalValue(record, loaded, options = {}) {
  const value = Object.fromEntries(Object.entries(record).filter(([field]) => ![
    "approvedByIds",
    "approvedOn",
    ...(options.historicalReviewMetadata ? [] : ["reviewedSourceRevisions", "tags", "statusTransition"])
  ].includes(field)));
  if (!options.historicalReviewMetadata && !options.legacyRetentionSourceBasis) {
    value.sourceDecisionRevisions = Object.fromEntries(options.legacyGovernedLifecycleMetadata
      ? resourceReviewRevisionsSync(loaded, record.sourceResourceIds || [], "legacy", false, options.historicalCommit || null, record, false)
      : retentionDecisionSourceRevisions(loaded, record, record.sourceResourceIds || [], {
          // Compare against the sources bound by this approval's snapshot.
          // Only the current schedule may normalize to that approved basis.
          stableRuleSemantics: options.retentionRuleSemantics === true && !options.historicalCommit,
          historicalCommit: options.historicalCommit || null
        }));
  }
  return value;
}

function retentionScheduleDocumentProposalValue(record) {
  return Object.fromEntries(Object.entries(record).filter(([field]) => ![
    "status",
    "approverIds",
    "approvedOn",
    "approvedContentRevisions",
    "activationBasis",
    "activatedByIds",
    "activatedOn",
    "activatedContentRevisions",
    "effectiveOn",
    "proposedEffectiveOn",
    "statusTransition"
  ].includes(field)));
}

export function collectionScopeRevisionFacts(loaded, resourceType, program, options = {}) {
  if (resourceType === "obligation") return { programId: program?.id, controlIds: sorted(program?.controlIds), systemIds: sorted(program?.systemIds), policyIds: sorted(program?.policyIds) };
  if (!modelSupports(loaded.model, "program-scope")) {
    const common = { programId: program?.id ?? null };
    if (resourceType === "framework") {
      return {
        ...common,
        assuranceGoal: program?.assuranceGoal ?? null,
        systemIds: sorted(program?.systemIds),
        frameworkIds: sorted(program?.frameworkIds),
        requirementIds: sorted(selectedRequirementIds(program || {}, loaded.model))
      };
    }
    if (resourceType === "vendor" || resourceType === "system" || resourceType === "complementary-control") {
      return {
        ...common,
        systemIds: sorted(program?.systemIds),
        controlIds: sorted(program?.controlIds)
      };
    }
    return common;
  }
  if (resourceType === "retention-schedule-item" && modelSupports(loaded.model, "retention-schedule-approval")) {
    const programs = loaded.resources
      .filter((record) => record.type === "program" && record.status !== "retired")
      .sort((left, right) => left.id.localeCompare(right.id));
    return {
      programIds: programs.map(({ id }) => id),
      programs: programs.map((record) => ({
        id: record.id,
        systemIds: sorted(record.systemIds),
        ...(options.historicalReviewMetadata ? { controlIds: sorted(record.controlIds) } : {})
      }))
    };
  }
  const common = { programId: program?.id ?? null };
  if (resourceType === "framework") {
    return {
      ...common,
      assuranceGoal: program?.assuranceGoal ?? null,
      systemIds: sorted(program?.systemIds),
      frameworkIds: sorted(program?.frameworkIds),
      requirementIds: sorted(selectedRequirementIds(program || {}, loaded.model))
    };
  }
  if (resourceType === "system") {
    return { ...common, systemIds: sorted(program?.systemIds) };
  }
  if (resourceType === "component" || resourceType === "complementary-control" || resourceType === "control") {
    const scope = {
      ...common,
      systemIds: sorted(program?.systemIds),
      controlIds: sorted(program?.controlIds)
    };
    return resourceType === "control" ? {
      ...scope,
      assuranceGoal: program?.assuranceGoal ?? null,
      frameworkIds: sorted(program?.frameworkIds),
      requirementIds: sorted(selectedRequirementIds(program || {}, loaded.model)),
      requirementApplicability: options.historicalReviewMetadata
        ? program?.requirementApplicability || []
        : (program?.requirementApplicability || [])
            .map(({ requirementId, decision }) => ({ requirementId, decision }))
            .sort((left, right) => left.requirementId.localeCompare(right.requirementId)),
      riskMethodology: program?.riskMethodology || null
    } : scope;
  }
  return common;
}

export function authoritativeSourceRevisionValue(record, options = {}) {
  return substantiveRevisionValue(Object.fromEntries(Object.entries(record).filter(([field]) => (
    !authoritativeSourceBookkeepingFields.has(field)
  ))), options.legacyGovernedLifecycleMetadata);
}

function substantiveRevisionValue(record, legacyGovernedLifecycleMetadata = false) {
  if (!record) return record;
  const value = { ...record };
  if (value.type === "retention-schedule-item") {
    delete value.approvedByIds;
    delete value.approvedOn;
    delete value.reviewedSourceRevisions;
  }
  if (value.type === "program" && value.requirementApplicability) {
    value.requirementApplicability = value.requirementApplicability
      .map(({ requirementId, decision }) => ({ requirementId, decision }))
      .sort((left, right) => left.requirementId.localeCompare(right.requirementId));
  }
  if (value.applicabilityReview) value.applicabilityReview = { decision: value.applicabilityReview.decision };
  if (["policy", "document", "training"].includes(value.type)) {
    if (!legacyGovernedLifecycleMetadata) {
      delete value.effectiveOn;
      delete value.proposedEffectiveOn;
    }
    for (const field of [
      "approverIds", "approvedOn", "activationBasis", "activatedByIds",
      "activatedOn", "activatedContentRevisions", "statusTransition"
    ]) delete value[field];
    if (["approved", "active"].includes(value.status)) value.status = "approved";
  }
  return value;
}

const authoritativeSourceBookkeepingFields = new Set([
  "tags",
  "statusTransition"
]);

const dependencyFields = {
  framework: {
    system: ["id", "type", "status", "purpose", "servicesProvided", "boundary", "exclusions", "criticality", "informationTypeIds", "classificationId", "internetExposed", "continuityObjectives"],
    requirement: ["id", "type", "title", "frameworkId", "reference", "description", "parentRequirementId"]
  },
  vendor: {
    document: ["id", "type", "status", "documentKind", "version", "effectiveOn", "approvedOn", "approvedContentRevisions", "systemIds", "controlIds", "componentIds", "classificationId"],
    classification: ["id", "type", "status", "rank", "description", "handlingRequirements"],
    "information-type": ["id", "type", "status", "classificationId", "description"]
  },
  system: {
    classification: ["id", "type", "status", "rank", "description", "handlingRequirements"],
    "information-type": ["id", "type", "status", "classificationId", "description"]
  },
  component: {
    system: ["id", "type", "status", "purpose", "servicesProvided", "boundary", "exclusions", "criticality", "informationTypeIds", "classificationId", "internetExposed", "continuityObjectives"],
    control: ["id", "type", "systemIds", "componentIds", "evidenceSourceComponentIds"],
    vendor: ["id", "type", "status", "category", "criticality", "description", "startDate", "endDate"],
    classification: ["id", "type", "status", "rank", "description", "handlingRequirements"],
    "information-type": ["id", "type", "status", "classificationId", "description"]
  },
  control: {
    system: ["id", "type", "status", "purpose", "servicesProvided", "boundary", "exclusions", "criticality", "informationTypeIds", "classificationId", "internetExposed", "continuityObjectives"],
    component: ["id", "type", "status", "componentKind", "description", "ownerIds", "systemUses", "evidenceSourceKinds", "evidenceOwnerIds"],
    obligation: ["id", "type", "status", "activityType", "scheduleMode", "ownerIds", "activeRuleId", "policyIds", "controlIds", "ruleIds"],
    "source-coverage": ["id", "type", "status", "sourceFamilyId", "coverageKind", "scopeResourceIds", "excludedPopulation", "retrieverIds", "collectionCadence", "retentionScheduleItemIds", "reconciliationMethod", "validFrom", "validThrough", "applicabilityReview", "readinessTestEvidenceIds", "ownerIds", "componentId"],
    evidence: ["id", "type", "status", "artifactKind", "readinessTest", "retrievalResult", "accessConfirmed", "coveredSourceFamilyIds", "sourceComponentId", "componentIds", "systemIds", "collectedOn", "collectorIds", "verifierIds", "verifiedOn"],
    "retention-schedule-item": ["id", "type", "status", "description", "informationTypeIds", "scopeResourceIds", "scheduleDocumentId", "sourceResourceIds", "sourceSectionHeadings", "ownerIds", "approvedByIds", "approvedOn", "reviewedSourceRevisions", "cutoff", "retentionPeriod", "dispositionAction", "dispositionInstructions"],
    document: ["id", "type", "documentKind", "workflowScope", "ownerIds", "approverIds", "approvedOn", "approvedContentRevisions", "controlIds"],
    policy: ["id", "type", "programRole", "ownerIds", "approverIds", "approvedOn", "approvedContentRevisions", "relatedDocumentIds", "controlIds"],
    training: ["id", "type", "ownerIds", "approverIds", "approvedOn", "approvedContentRevisions", "controlIds"],
    "information-type": ["id", "type", "status", "classificationId", "description"],
    person: ["id", "type", "status", "affiliation", "jobTitle"],
    team: ["id", "type", "status", "memberIds", "chairIds"],
    appointment: ["id", "type", "status", "appointmentKind", "scopeResourceIds", "holderId", "startsOn", "endsOn"]
  },
  "information-type": {
    system: ["id", "type", "status", "informationTypeIds"],
    component: ["id", "type", "status", "systemUses", "informationUses"],
    vendor: ["id", "type", "status", "informationTypeIds"]
  },
  "retention-schedule-item": {
    document: ["id", "type", "documentKind", "workflowScope", "ownerIds", "approverIds", "approvedOn", "approvedContentRevisions", "controlIds"],
    policy: ["id", "type", "status", "programRole", "ownerIds", "approverIds", "approvedOn", "approvedContentRevisions", "controlIds"],
    requirement: ["id", "type", "title", "frameworkId", "reference", "description"],
    commitment: ["id", "type", "status", "commitmentKind", "statement", "effectiveOn"],
    control: ["id", "type", "status", "statement", "systemIds", "componentIds"],
    "information-type": ["id", "type", "status", "classificationId", "description"],
    system: ["id", "type", "status", "informationTypeIds"],
    component: ["id", "type", "status", "systemUses", "informationUses"],
    vendor: ["id", "type", "status", "informationTypeIds"],
    "source-coverage": ["id", "type", "status", "sourceFamilyId", "coverageKind", "scopeResourceIds", "retentionScheduleItemIds", "componentId"],
    person: ["id", "type", "status", "affiliation", "jobTitle"],
    team: ["id", "type", "status", "memberIds", "chairIds"],
    appointment: ["id", "type", "status", "appointmentKind", "scopeResourceIds", "holderId", "startsOn", "endsOn"]
  },
  "complementary-control": {
    system: ["id", "type", "status", "purpose", "servicesProvided", "boundary", "exclusions", "criticality", "informationTypeIds", "classificationId", "internetExposed", "continuityObjectives"],
    control: ["id", "type", "status", "statement", "activity", "systemIds", "componentIds", "evidenceSourceComponentIds"],
    vendor: ["id", "type", "status", "category", "criticality", "description", "standardAgreement", "agreementDocumentId", "startDate", "endDate", "classificationId", "informationTypeIds"],
    requirement: ["id", "type", "title", "frameworkId", "reference", "description", "parentRequirementId"],
    commitment: ["id", "type", "status", "commitmentKind", "statement", "systemIds", "requirementIds", "controlIds", "customerFacing", "effectiveOn"],
    document: ["id", "type", "status", "documentKind", "version", "effectiveOn", "approvedOn", "approvedContentRevisions", "systemIds", "controlIds", "componentIds", "classificationId"],
    component: ["id", "type", "status", "componentKind", "description", "criticality", "vendorId", "systemUses", "informationUses", "internetExposed", "classificationId", "continuityObjectives"]
  }
};

const legacyDependencyFieldOverrides = {
  framework: {
    system: ["id", "type", "status", "purpose", "servicesProvided", "boundary", "exclusions", "informationTypeIds", "classificationId", "internetExposed"]
  },
  component: {
    control: ["id", "type", "status", "statement", "activity", "controlType", "operationMode", "operationPattern", "systemIds", "componentIds", "evidenceSourceComponentIds"],
    vendor: ["id", "type", "status", "category", "criticality", "description", "standardAgreement", "agreementDocumentId", "startDate", "endDate", "classificationId", "informationTypeIds"]
  },
  "complementary-control": {
    system: ["id", "type", "status", "purpose", "servicesProvided", "boundary", "exclusions", "informationTypeIds", "classificationId", "internetExposed"],
    control: ["id", "type", "status", "statement", "activity", "controlType", "operationMode", "operationPattern", "systemIds", "componentIds", "evidenceSourceComponentIds"],
    component: ["id", "type", "status", "componentKind", "description", "vendorId", "systemUses", "informationUses", "internetExposed"]
  }
};

const dependencyContentTypes = {
  framework: new Set(["system"]),
  vendor: new Set(["document"]),
  component: new Set(["system"]),
  control: new Set(["system", "component", "obligation", "source-coverage", "evidence", "retention-schedule-item", "document", "policy", "training"]),
  "retention-schedule-item": new Set(["document", "policy"]),
  "complementary-control": new Set(["system", "document", "component"])
};

function dependencyRevisionValue(resourceType, record, legacy, historicalReviewMetadata = false, currentModel = false, scheduleDocumentIds = new Set(), legacyRetentionSourceBasis = false) {
  if (resourceType === "retention-schedule-item" && currentModel && !historicalReviewMetadata && !legacyRetentionSourceBasis
    && (["policy", "requirement", "commitment", "control"].includes(record.type)
      || record.type === "document" && record.documentKind !== "schedule" && !scheduleDocumentIds.has(record.id))) {
    return { id: record.id, type: record.type };
  }
  const controlDecision = currentModel && !historicalReviewMetadata && record.type === "control"
    && ["retention-schedule-item", "complementary-control"].includes(resourceType);
  const fields = controlDecision
    ? resourceType === "retention-schedule-item"
      ? ["id", "type", "statement", "activity", "controlType", "operationMode", "operationPattern", "requirementIds", "systemIds", "policyIds", "componentIds", "evidenceSourceComponentIds"]
      : ["id", "type", "statement", "activity", "controlType", "operationMode", "operationPattern", "requirementIds", "systemIds", "policyIds", "componentIds", "evidenceSourceComponentIds"]
    : legacy
    ? legacyDependencyFieldOverrides[resourceType]?.[record.type]
      || dependencyFields[resourceType]?.[record.type]
    : dependencyFields[resourceType]?.[record.type];
  if (!fields) return { id: record.id, type: record.type };
  const value = Object.fromEntries(fields
    .filter((field) => record[field] !== undefined)
    .map((field) => [field, record[field]]));
  if (resourceType === "retention-schedule-item" && currentModel && !historicalReviewMetadata
    && !legacyRetentionSourceBasis && record.type === "component") {
    value.systemUses = retentionSystemUses(value.systemUses);
  }
  if (controlDecision) value.unavailable = ["not-applicable", "retired", "superseded"].includes(record.status);
  return value;
}

function dependencyContentAffectsRevision(resourceType, dependency, historicalReviewMetadata = false, currentModel = false, scheduleDocumentIds = new Set(), legacyRetentionSourceBasis = false) {
  if (resourceType === "retention-schedule-item" && currentModel && !historicalReviewMetadata && !legacyRetentionSourceBasis
    && (dependency.type === "policy" || dependency.type === "document"
      && dependency.documentKind !== "schedule" && !scheduleDocumentIds.has(dependency.id))) return false;
  return ((!currentModel || historicalReviewMetadata) && resourceType === "complementary-control" && dependency.type === "control")
    || dependencyContentTypes[resourceType]?.has(dependency.type) || false;
}

function sorted(values) {
  return [...(values || [])].sort();
}
