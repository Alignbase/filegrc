import { collectionReviewCommands } from "./collection-review-handoff.js";
import { modelSupports } from "../model/index.js";
import { createResourceId } from "./id.js";
import { markdownEntries } from "./resource-markdown.js";
import { RESOURCE_INSTRUCTIONS, RESOURCE_OUTPUTS, resourceProgramContext } from "./program-path.js";
import { assessCollectionReview } from "./collection-review.js";
import { resolveProgram } from "./program.js";

const STARTING_STATUS_ORDER = [
  "draft",
  "planned",
  "open",
  "in-progress",
  "pending",
  "active"
];

export function listResourceTypes(model) {
  return Object.entries(model.resources)
    .map(([type, definition]) => ({
      type,
      title: definition.title,
      pluralTitle: definition.pluralTitle,
      group: definition.group ?? null,
      singleton: definition.singleton ?? null,
      collection: definition.collection ?? null,
      purpose: definition.description
    }))
    .sort((left, right) => `${left.group}:${left.type}`.localeCompare(`${right.group}:${right.type}`));
}

export function buildAgentGuide(loaded, type, options = {}) {
  const definition = loaded.model.resources[type];
  if (!definition) throw new Error(`Unknown resource type "${type}".`);
  const collectionReview = assessCollectionReview(loaded, type, { programId: options.programId });
  const fields = { ...loaded.model.commonFields, ...definition.fields };
  const required = new Set([
    ...Object.entries(loaded.model.commonFields)
      .filter(([, field]) => field.required)
      .map(([name]) => name),
    ...(definition.required ?? [])
  ]);
  const record = {
    type,
    id: options.id || "{id}"
  };
  const markdown = markdownEntries(loaded.model, record).map((slot) => ({
    ...slot,
    path: `data/${slot.path}`,
    recommended: slot.required
      || Boolean(definition.markdown)
      || loaded.model.recordContent.defaultResourceTypes.includes(type)
  }));
  const fieldList = Object.entries(fields).map(([name, field]) => {
    const relation = field.relation
      ? relationContext(loaded.resources, field.relation)
      : null;
    return {
      name,
      label: field.label ?? humanize(name),
      type: field.type,
      required: required.has(name),
      requiredWhen: field.requiredWhen ?? null,
      const: field.const,
      values: allowedValues(loaded.model, field),
      relation,
      disjointFrom: field.disjointFrom ?? null,
      format: field.format ?? null,
      ...(field.description ? { description: field.description } : {}),
      ...(field.valueLabels ? { valueLabels: field.valueLabels } : {}),
      ...(field.items ? { items: field.items } : {}),
      ...(field.objectType ? { objectType: field.objectType } : {}),
      ...(field.itemObjectType ? { itemObjectType: field.itemObjectType } : {})
    };
  });
  const requiredAtCreation = fieldList.filter(({ required: isRequired }) => isRequired);
  const conditionalRequirements = fieldList.filter(({ requiredWhen, required: isRequired }) => requiredWhen && !isRequired);
  const optionalFields = fieldList.filter(({ required, requiredWhen }) => !required && !requiredWhen);
  const recommendedMarkdown = markdown.filter(({ recommended }) => recommended);
  const location = definition.singleton
    ? `data/${definition.singleton}`
    : `data/${definition.collection}/${(definition.recordPath ?? "{id}.json").replaceAll("{id}", options.id || "{id}")}`;
  const existingRecords = loaded.resources
    .filter((item) => item.type === type)
    .sort((left, right) => `${left.title}:${left.id}`.localeCompare(`${right.title}:${right.id}`));

  return {
    type,
    ...(["obligation-rule", "obligation-occurrence"].includes(type) ? { populationTiming: {
      snapshot: "Use completionCoverage point-in-time with selector cutoff review-date. Choose the actual observed population date, retain the committed source, and reconcile actual member results. A completed periodic review does not assert whole-period operation.",
      period: "Use completionCoverage whole-period for a complete recurrence period. Proof needs explicit range coverage and execution after the required period ends; use an allowed window that permits this work. coverage-end keeps the period population open through its inclusive end.",
      correction: "npx filegrc correct-obligation-rule RULE_ID --scaffold --json",
      historical: "Preserve old approvals, dates and frozen member dispositions. A correction requires actual current authorization and retained committed occurrence rows; it does not approve shared schedule oversight."
    } } : {}),
    ...(["collection-review", "approval-change-assessment", "obligation-rule"].includes(type) && loaded.model.resources["approval-change-assessment"] ? { approvalChangeAssessment: {
      minimumReader: "0.24.0", scaffold: "npx filegrc assess-approval-change ORIGINAL_REVIEW_ID --scaffold --json",
      instruction: "Commit the supported reader adoption and actual source changes first. A dated owner assessment binds each affected decision separately to the original unchanged independent approval. The schedule-timing adapter proves the retained duty, owners, scope, frequency, proof, entire authorized successor chain and shortened unrecorded initial window. Preview constraints before saving. Unsupported or other changed decisions retain their independent review requirement. This never rewrites approval dates, original rationale or scope revision."
    } } : {}),
    ...(type === "control-activity" && fields.profileId?.values?.includes("custom") ? { customOperatingProfile: { minimumReader: "0.24.1", instruction: "A custom Obligation that accepts Control Activities uses the generic custom profile. Record the actual actors, scope, method, result, review, dates and required Evidence. Adopt and lock FileGRC 0.24.1 or newer and restart every reader first; 0.24.0 rejects this profile. Other custom completion resource types retain their own requirements." } } : {}),
    ...(fields.periodImpactReview ? { periodImpactReview: { scaffold: "npx filegrc review-period-impact RESOURCE_ID --scaffold --json", instruction: "Adopt a declared and locked FileGRC 0.21.6 or newer reader first. Bind the actual effective date, reviewers and impact/continuity conclusion to the current facts and all companion procedures. Reuse prior review facts. This does not replace approval, source coverage, Policy Events or Evidence verification." } } : {}),
    ...(type === "obligation-rule" && fields.cutoverDecision?.values?.includes("replace-initial-window") ? { initialWindowReplacement: {
      minimumReader: "0.23.0", scaffold: "npx filegrc activate-obligation-rule PROPOSED_SUCCESSOR_ID --scaffold --json",
      preview: "npx filegrc activate-obligation-rule PROPOSED_SUCCESSOR_ID payload.json --preview --json",
      instruction: "For an unmaterialized still-open initial point-review duty, an authorized owner may choose replace-initial-window. Preserve the duty, cadence, source IDs and proof requirements. The bridge retains the proven operating start and ends the day before the successor's future fixed anchor; regular cycles follow without overlap. Saved work, overdue deadlines, whole-period duties, scope changes and deadline extensions require their normal retained-history workflows. Approval and effective dates stay actual; commit activation before recording bridge work. Prior independent approvals are preserved, and their current-design checks remain authoritative."
    } } : {}),
    ...(type === "obligation-rule" && fields.status.values.includes("withdrawn") ? { withdrawal: "npx filegrc withdraw-obligation-rule RULE_ID --scaffold --json" } : {}),
    ...(type === "retention-schedule-item" && loaded.model.resources["retention-application"] ? { applyApprovedRule: "npx filegrc apply-retention-rule RULE_ID --scaffold" } : {}),
    ...(["control", "control-coverage-review"].includes(type) && loaded.model.resources["control-coverage-review"] ? { temporalCoverage: {
      scaffold: "npx filegrc review-control-coverage CONTROL_ID --scaffold --json",
      instruction: "Optional v13 coverage decisions require a declared and locked FileGRC 0.22.1 or newer reader, including hosted readers. Review a closed interval with actual duty scope, source-effective dates, fixed proof and limitations. Preview then save the exact bound record. Legacy coverage checks remain unchanged without a decision; management decisions do not establish auditor testing or change engagement scope."
    } } : {}),
    nonmaterialAmendments: Object.fromEntries(Object.entries(loaded.model.nonmaterialAmendments || {}).filter(([, rule]) => rule.resourceTypes.includes(type))),
    ...(options.preparationChecks ? { preparationChecks: options.preparationChecks } : {}),
    title: definition.title,
    pluralTitle: definition.pluralTitle,
    instructions: RESOURCE_INSTRUCTIONS[type] || definition.description,
    output: RESOURCE_OUTPUTS[type] || `A validated ${definition.title} record.`,
    use: definition.description,
    purpose: definition.description,
    programStep: resourceProgramContext(type, loaded.model),
    policyBasis: definition.guidance.policyBasis,
    cadence: definition.guidance.cadence,
    emptyState: definition.guidance.emptyState ?? null,
    policySourceIds: definition.guidance.sourceResourceIds ?? [],
    obligationActivityTypes: definition.guidance.obligationActivityTypes ?? [],
    reviewRequirements: {
      recordReviewPoints: definition.guidance.reviewPoints ?? [],
      collectionReview: collectionReview
        ? {
            title: collectionReview.configuration.title,
            description: collectionReview.configuration.description,
            reviewPoints: collectionReview.configuration.reviewPoints,
            allowedDecisions: collectionReview.configuration.decisions,
            status: collectionReview.status,
            recordCount: collectionReview.recordCount,
            ...(collectionReview.changesSinceReview ? { changesSinceReview: collectionReview.changesSinceReview } : {}),
            ...(type === "obligation" ? { reviewInstructions: "The scaffold includes a compact scheduleReview packet with changed rules and before/after timing. Fill only decisions requiring review, explicitly confirm unchanged dispositions against the bound prior review, and supply fresh reviewer, date and conclusion. Use --output to create the private payload outside the checkout; generated preview/save commands use --summary for compact results. Add --include-operating-preview for detailed first-work proof." } : {}),
            command: collectionReviewCommands(collectionReview)[0],
            commands: collectionReviewCommands(collectionReview)
          }
        : null
    },
    location,
    existingRecordCount: existingRecords.length,
    existingRecords: existingRecords.slice(0, 25).map(({ id, title, status }) => ({
      id,
      title,
      status: status ?? null
    })),
    existingRecordsTruncated: existingRecords.length > 25,
    singleton: Boolean(definition.singleton),
    requiredAtCreation,
    conditionalRequirements,
    optionalFields,
    oneOf: definition.oneOf ?? [],
    objectTypes: referencedObjectTypes(loaded.model, fields),
    markdown,
    workflow: [
      "Inspect the recommended action, existing records, relationships, source Markdown, and available evidence. Do the research, drafting, record edits, and validation you can do yourself.",
      definition.singleton
        ? "Open the existing singleton record and update only gaps supported by facts from an authoritative source."
        : "Reuse and update a suitable existing record. Create a scaffold only when no record covers the work, then replace every null value and empty required array with facts from an authoritative source.",
      recommendedMarkdown.length
        ? "Keep model fields in JSON and use the recommended Markdown companion for the detailed work, decisions, results, exceptions, and follow-up that apply to this record."
        : "Keep the current facts and lifecycle state in JSON. Add optional Record Markdown only when the model fields cannot explain the record clearly.",
      "If a material fact, external action, approval, or management decision is still missing, ask the user one specific question. State what you inspected, the exact missing input, and what it unlocks. Do not hand off FileGRC commands, routine record entry, or a vague request to confirm. Continue the workflow after the answer without asking for another handoff.",
      ...(type === "control" ? ["Separate implementation from operation: document the working configuration, scope, owner, procedure, source, and enabled rules when its operation pattern needs them before marking Implemented. Record dated operating work and evidence only after a real cycle or event occurs; a ready schedule is not proof of operation."] : []),
      ...(type === "program" && modelSupports(loaded.model, "program-scope")
        ? ["Review Requirement applicability with npx filegrc review-applicability --type requirement --scaffold, then preview and apply the reviewed decisions as one validated batch."]
        : []),
      "Run npx filegrc validate, review the full Git diff, and commit the JSON, Markdown, and attachments together with a message that explains why the record changed."
    ],
    completionChecks: [
      "Required and status-dependent fields are complete, and the lifecycle status matches the facts.",
      "Every relationship resolves to the intended existing record.",
      "Dates describe the business event in the workspace time zone, not the file edit time.",
      ...(type === "program" && modelSupports(loaded.model, "program-scope")
        ? ["Every selected Requirement has an applicable or not-applicable decision reviewed against the current Program scope."]
        : []),
      ...(recommendedMarkdown.length
        ? ["Required or recommended Markdown explains the work, decisions, results, exceptions, and follow-up that apply."]
        : ["The structured fields state the current fact clearly; optional Record Markdown is added only when needed."]),
      "No secrets or personal data that may need erasure were added to Git."
    ]
  };
}

export function scaffoldResourceMutation(loaded, type, title, options = {}) {
  const definition = loaded.model.resources[type];
  if (!definition) throw new Error(`Unknown resource type "${type}".`);
  if (definition.singleton) {
    throw new Error(`${definition.title} is a singleton at data/${definition.singleton}; update the existing record instead.`);
  }
  const normalizedTitle = String(title ?? "").trim();
  if (!normalizedTitle) throw new Error("A non-empty --title is required.");
  const id = options.id
    ? String(options.id)
    : createResourceId(type, normalizedTitle, loaded.resources.map((record) => record.id));
  if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(id)) {
    throw new Error("The scaffold ID must use lowercase kebab-case.");
  }
  if (loaded.resources.some((record) => record.id === id)) {
    throw new Error(`Resource ID "${id}" already exists.`);
  }

  const fields = { ...loaded.model.commonFields, ...definition.fields };
  const required = new Set([
    ...Object.entries(loaded.model.commonFields)
      .filter(([, field]) => field.required)
      .map(([name]) => name),
    ...(definition.required ?? [])
  ]);
  const record = {
    id,
    type,
    title: normalizedTitle
  };
  for (const name of required) {
    if (record[name] !== undefined) continue;
    record[name] = scaffoldValue(name, fields[name], loaded.model);
  }
  for (const [name, field] of Object.entries(fields)) {
    if (
      record[name] === undefined
      && field.requiredWhen
      && conditionMatches(record, field.requiredWhen)
    ) {
      record[name] = scaffoldValue(name, field, loaded.model);
    }
  }
  for (const name of definition.scaffoldFields || []) {
    if (record[name] === undefined) record[name] = scaffoldValue(name, fields[name], loaded.model);
  }
  applyModelScaffoldDefaults(record, loaded, options);

  const slots = markdownEntries(loaded.model, record).filter((slot) => (
    slot.required
    || Boolean(definition.markdown)
    || loaded.model.recordContent.defaultResourceTypes.includes(type)
  ));
  const content = Object.fromEntries(slots.map((slot) => [
    slot.name,
    markdownScaffold(normalizedTitle, type, slot)
  ]));
  return {
    record,
    ...(Object.keys(content).length ? { content } : {})
  };
}

function applyModelScaffoldDefaults(record, loaded, options = {}) {
  if (record.type === "appointment") {
    const normalizedTitle = record.title.toLowerCase();
    const match = Object.entries(loaded.model.appointmentTemplates || {}).find(([kind, template]) => (
      template.title.toLowerCase() === normalizedTitle
      || kind === normalizedTitle.replace(/[^a-z0-9]+/g, "-")
    ));
    record.appointmentKind = match?.[0] || normalizedTitle.replace(/[^a-z0-9]+/g, "-");
    if (!record.scopeResourceIds?.length && loaded.workspace?.id) {
      record.scopeResourceIds = [loaded.workspace.id];
    }
    return;
  }
  if (record.type === "audit") {
    const program = resolveProgram(loaded, options.programId);
    const kind = {
      "soc-2-type-1": "soc-2-type-1",
      "soc-2-type-2": "soc-2-type-2"
    }[program?.assuranceGoal];
    if (kind) record.auditKind = kind;
    if (modelSupports(loaded.model, "reporting-route-sets") && loaded.workspace?.timezone) {
      record.timezone = loaded.workspace.timezone;
    }
    for (const field of ["frameworkIds", "systemIds", "requirementIds", "controlIds"]) {
      if (field === "requirementIds" && modelSupports(loaded.model, "program-scope")) {
        record[field] = (program.requirementApplicability || []).filter(({ decision }) => decision === "applicable").map(({ requirementId }) => requirementId);
      } else if (program?.[field]?.length) record[field] = [...program[field]];
    }
    if (program.type === "program") record.programId = program.id;
    const programOwner = loaded.resources.find((candidate) => (
      candidate.type === "appointment"
      && candidate.appointmentKind === "program-lead"
      && candidate.status === "active"
    )) || loaded.resources.find((candidate) => (
      candidate.type === "appointment"
      && candidate.appointmentKind === "policy-owner"
      && candidate.status === "active"
    ));
    if (programOwner) record.ownerIds = [programOwner.id];
  }
}

export function findResourceReferences(loaded, id) {
  const target = loaded.resources.find((record) => record.id === id);
  if (!target) throw new Error(`Resource "${id}" was not found.`);
  const references = [];
  for (const record of loaded.resources) {
    const definition = loaded.model.resources[record.type];
    if (!definition) continue;
    const fields = { ...loaded.model.commonFields, ...definition.fields };
    for (const [fieldName, field] of Object.entries(fields)) {
      if (!field.relation) continue;
      const values = Array.isArray(record[fieldName]) ? record[fieldName] : [record[fieldName]];
      if (values.includes(id)) {
        references.push({
          type: record.type,
          id: record.id,
          title: record.title,
          field: fieldName
        });
      }
    }
  }
  return {
    resource: {
      type: target.type,
      id: target.id,
      title: target.title
    },
    references: references.sort((left, right) => (
      `${left.type}:${left.id}:${left.field}`.localeCompare(`${right.type}:${right.id}:${right.field}`)
    ))
  };
}

function relationContext(resources, allowedTypes) {
  const wildcard = allowedTypes.includes("*");
  const allCandidates = resources
    .filter((record) => wildcard || allowedTypes.includes(record.type))
    .sort((left, right) => `${left.type}:${left.title}:${left.id}`.localeCompare(`${right.type}:${right.title}:${right.id}`))
    .map((record) => record.id);
  return {
    types: allowedTypes,
    candidateCount: allCandidates.length,
    candidates: wildcard ? [] : allCandidates.slice(0, 25),
    truncated: wildcard ? allCandidates.length > 0 : allCandidates.length > 25
  };
}

function allowedValues(model, field) {
  if (field.values) return field.values;
  if (field.type === "rating") return model.primitives?.rating ?? null;
  if (field.type === "outcome") return model.primitives?.outcome ?? null;
  return null;
}

function scaffoldValue(name, field = {}, model) {
  if (field.const !== undefined) return field.const;
  if (field.default !== undefined) return structuredClone(field.default);
  if (name === "status" && field.values) {
    return STARTING_STATUS_ORDER.find((value) => field.values.includes(value)) ?? field.values[0] ?? null;
  }
  if (field.type === "array") return [];
  if (field.type === "object") {
    const schema = model?.objectTypes?.[field.objectType];
    if (!schema) return {};
    return Object.fromEntries((schema.required || []).map((propertyName) => [
      propertyName,
      scaffoldValue(propertyName, schema.properties?.[propertyName], model)
    ]));
  }
  if (field.type === "boolean") return false;
  return null;
}

function conditionMatches(record, condition) {
  return Object.entries(condition || {}).every(([name, expected]) => (
    Array.isArray(expected) ? expected.includes(record[name]) : record[name] === expected
  ));
}

function markdownScaffold(title, type, slot) {
  const heading = slot.label === "Record" ? title : `${title}: ${slot.label}`;
  const sections = slot.name === "agenda"
    ? ["Objectives", "Topics and inputs", "Decisions needed"]
    : slot.name === "minutes"
      ? ["Attendees", "Discussion", "Decisions", "Risks and exceptions", "Action items"]
      : type === "policy"
        ? ["Purpose", "Scope", "Roles and responsibilities", "Requirements", "Exceptions", "Review"]
        : type === "training"
          ? ["Learning objectives", "Material", "Knowledge check", "Completion requirements"]
          : type === "risk-assessment"
            ? ["Scope and methodology", "Inputs reviewed", "Threats and observations", "Risk decisions", "Conclusion and follow-up"]
            : ["Scope and inputs", "Work performed", "Results and decisions", "Evidence", "Exceptions and follow-up"];
  return [
    `# ${heading}`,
    "",
    `<!-- Replace these prompts with the actual ${humanize(type).toLowerCase()} work. Do not record planned work as completed. -->`,
    "",
    ...sections.flatMap((section) => [`## ${section}`, "", ""])
  ].join("\n").trimEnd() + "\n";
}

function humanize(value) {
  return String(value)
    .replace(/[-_]+/g, " ")
    .replace(/([a-z])([A-Z])/g, "$1 $2")
    .replace(/^./, (letter) => letter.toUpperCase());
}

function referencedObjectTypes(model, fields) {
  const definitions = {};
  const visit = (field) => {
    const name = field.objectType || field.itemObjectType;
    if (!name || definitions[name] || !model.objectTypes[name]) return;
    definitions[name] = model.objectTypes[name];
    for (const child of Object.values(definitions[name].properties || {})) visit(child);
  };
  for (const field of Object.values(fields)) visit(field);
  return definitions;
}
