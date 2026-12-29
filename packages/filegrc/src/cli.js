import { exportAuditSupplement } from "./audit-supplement.js";
import { scaffoldApprovalChangeAssessment, previewApprovalChangeAssessment, recordApprovalChangeAssessment } from "./approval-change-assessment.js";
import { exportDocumentPdf, writeDocumentPdf } from "./document-pdf.js";
import { writeReviewPayload, summarizeCollectionReview } from "./collection-review-handoff.js";
import { scaffoldPeriodImpactReview, previewPeriodImpactReview, recordPeriodImpactReview } from "./period-impact.js";
import { scaffoldControlCoverageReview, saveControlCoverageReview } from "./control-coverage.js";
import { scaffoldObligationRuleWithdrawal, previewObligationRuleWithdrawal, withdrawObligationRule } from "./obligation-rule-withdrawal.js";
import { planWorkQueue, sourceDeadlineValidation } from "./work-queue.js";
import { scaffoldObligationRuleCorrection, previewObligationRuleCorrection, correctObligationRule } from "./obligation-rule-correction.js";
import { scaffoldRetentionApplication, saveRetentionApplication } from "./retention-applications.js";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { readFile, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { createInterface } from "node:readline/promises";
import { ACTIVE_MODEL_VERSION, loadModel, modelSupports, SUPPORTED_MODEL_VERSIONS } from "../model/index.js";
import { buildAgentGuide, findResourceReferences, listResourceTypes, scaffoldResourceMutation } from "./agent.js";
import { buildActionContext } from "./action-context.js";
import { assessAuditPreparation, prepareAuditWorkspace } from "./audit-preparation.js";
import { saveAuditPopulation, scaffoldAuditPopulationCorrection } from "./audit-populations.js";
import { createNextAuditCycle, planNextAuditCycle } from "./audit-transition.js";
import {
  applyApplicabilityReviewWithContext,
  planApplicabilityReview,
  scaffoldApplicabilityReview
} from "./batch-review.js";
import {
  applyCollectionReview,
  planCollectionReview,
  scaffoldCollectionReview
} from "./collection-review.js";
import { buildWorkspace } from "./build.js";
import {
  activateDocuments,
  activateGovernedContent,
  planDocumentActivation,
  planGovernedContentActivation,
  scaffoldDocumentActivation,
  scaffoldGovernedContentActivation
} from "./document-activation.js";
import { generateEvidencePacket, packetReadyForDelivery, prepareEvidencePacket } from "./evidence-packet.js";
import {
  addEvidenceAttachment,
  importEvidenceBatch,
  createResource,
  deleteResource,
  removeEvidenceAttachment,
  updateResource
} from "./files.js";
import { generateModelDocumentation } from "./model-docs.js";
import { migrateModel, planModelMigration } from "./model-migration.js";
import { normalizeResourceMutation } from "./mutation.js";
import {
  activateObligationRule, planObligationRuleActivation,
  completeObligationAction,
  completeObligationEvent,
  completeObligationOccurrence,
  createObligationEvent,
  planObligations,
  saveObligationOccurrence,
  scaffoldObligationCompletion,
  scaffoldObligationOccurrence,
  scaffoldObligationRuleActivation
} from "./obligations.js";
import {
  planExternalReviewerGovernance,
  scaffoldExternalReviewerGovernance,
  setupExternalReviewerGovernance
} from "./external-reviewer.js";
import { relativeToWorkspace, resolveDataPath, resolveWorkspaceRoot } from "./paths.js";
import { activatePolicies, planPolicyActivation, scaffoldPolicyActivation } from "./policy-activation.js";
import { applyPolicyLibraryUpgrade, assessPolicyLibraryUpgrades } from "./policy-library.js";
import { assessHostedAutomation, hostedAutomationForConnection, OPERATING_HOSTED_AUTOMATION, programPathRecommendation } from "./hosted-automation.js";
import { buildAgentProgramPath } from "./program-path.js";
import { assessEvidenceMap, assessProgramReadiness } from "./program-readiness.js";
import {
  approveReportingRouteSet,
  assessReportingRouteSets,
  cancelReportingRouteSet,
  proposeReportingRouteSet,
  scaffoldReportingRouteSet
} from "./reporting-route-sets.js";
import { amendedResourceView, scaffoldNonmaterialAmendment, saveNonmaterialAmendment } from "./nonmaterial-amendments.js";
import { planProgramAmendment } from "./program-amendment.js";
import { resolveProgram } from "./program.js";
import { resourceReviewRevisions, retentionReviewResourceIds, reviewSourceSelections } from "./retention.js";
import { applyReconciliation, dismissReconciliation, planReconciliation } from "./reconciliation.js";
import { markdownEntries } from "./resource-markdown.js";
import { effectiveResourceStatus } from "./resource-status.js";
import { searchResources } from "./search.js";
import { serveWorkspace } from "./server.js";
import { planWorkspaceSetup, setupWorkspace, summarizeSetupResult } from "./setup.js";
import { printGithubStarMessage } from "./startup.js";
import { assertWorkspaceEngineVersion } from "./runtime-version.js";
import { readResourceMutation } from "./resource-mutation.js";
import { currentCalendarDate } from "./time.js";
import { validateWorkspace } from "./validate.js";
import { loadWorkspace } from "./workspace.js";
import {
  assessWorkflow,
  buildWorkflowDelta,
  previewWorkflowMutation,
  workflowForResource
} from "./workflow.js";

const BOOLEAN_FLAGS = new Set([
  "pdf",
  "fieldwork",
  "include-operating-preview",
  "allow-non-authoritative-writes",
  "apply",
  "approved-cutover",
  "check-docs",
  "complete",
  "correct-finalized",
  "current",
  "draft",
  "help",
  "json",
  "mutation",
  "next",
  "open",
  "preview",
  "require-ready",
  "require-healthy",
  "scaffold",
  "summary",
  "workflow",
  "write-docs",
  "yes"
]);

export async function runCli(argv = process.argv.slice(2)) {
  const [command = "help", ...args] = argv;
  const { positionals, flags } = parseArgs(args);
  const root = flags.root ?? process.cwd();

  if (["help", "--help", "-h"].includes(command)) return printHelp();
  if (["version", "--version", "-v"].includes(command)) return printVersion();
  if (flags.help || args.includes("-h")) return printCommandHelp(command);
  const targetRoot = ["serve", "build", "validate"].includes(command)
    ? positionals[0] ?? root
    : root;
  assertWorkspaceEngineVersion(targetRoot, {
    allowModelMigration: command === "migrate",
    allowModelDiagnostics: ["validate", "build", "serve"].includes(command)
  });

  if (command === "automation") {
    const result = await assessHostedAutomation(resolveWorkspaceRoot(root));
    if (flags.json) console.log(JSON.stringify(result, null, 2));
    else {
      console.log(`FileGRC Autopilot: ${result.configurationStatus}`);
      if (result.connectionId) console.log(`Connection: ${result.connectionId}`);
      console.log("Live status: unknown (not checked)");
      console.log(`${result.dashboardHref ? "Dashboard" : "Setup"}: ${result.dashboardHref || result.setupHref}`);
      for (const diagnostic of result.diagnostics) console.warn(`Warning: ${diagnostic.message}`);
      console.log("Removing the marker does not disconnect FileGRC Autopilot.");
    }
    if (flags.open) {
      const href = result.dashboardHref || result.setupHref;
      const executable = process.platform === "darwin" ? "open" : process.platform === "win32" ? "rundll32" : "xdg-open";
      await promisify(execFile)(executable, process.platform === "win32" ? ["url.dll,FileProtocolHandler", href] : [href]);
    }
    return result;
  }
  if (command === "serve") {
    const result = await serveWorkspace(positionals[0] ?? root, {
      host: flags.host ?? process.env.FILEGRC_HOST,
      port: flags.port ?? process.env.FILEGRC_PORT,
      fallbackToAvailablePort: true,
      allowNonAuthoritativeWrites: flags["allow-non-authoritative-writes"] === true
    });
    const stopped = new Promise((resolvePromise) => {
      const stop = () => {
        process.removeListener("SIGINT", stop);
        process.removeListener("SIGTERM", stop);
        result.server.close(resolvePromise);
      };
      process.once("SIGINT", stop);
      process.once("SIGTERM", stop);
    });
    if (result.usedFallbackPort) {
      console.log(`Port ${result.requestedPort} is already in use. Using ${result.address.port} instead.`);
    }
    if (result.startupSynchronization?.status === "updated") {
      console.log(`Updated the authoritative branch to ${result.startupSynchronization.shortCommit} before serving.`);
    } else if (result.startupSynchronization?.status === "blocked") {
      console.warn(`Remote startup sync is blocked because local and remote history diverged (${result.startupSynchronization.ahead} ahead, ${result.startupSynchronization.behind} behind). Reconcile the branch before relying on this server.`);
    } else if (result.startupSynchronization?.status === "failed") {
      console.warn(`Remote startup sync did not complete: ${result.startupSynchronization.message}`);
    }
    console.log(`filegrc workspace: ${result.url}`);
    console.log(`Data: ${result.root}/data`);
    printGithubStarMessage();
    return await stopped;
  }
  if (command === "setup") {
    const payload = positionals[0] ? await readSetupPayload(positionals[0]) : {};
    const setupInput = await completeInteractiveSetup(root, {
      ...payload,
      ...(flags["service-name"] !== undefined ? { serviceName: flags["service-name"] } : {}),
      ...(flags.boundary !== undefined ? { boundary: flags.boundary } : {}),
      ...(flags.owner !== undefined ? { ownerId: flags.owner } : {}),
      ...(flags.criticality !== undefined ? { criticality: flags.criticality } : {}),
      ...(flags.classification !== undefined ? { classificationId: flags.classification } : {}),
      ...(flags["internet-exposed"] !== undefined ? { internetExposed: flags["internet-exposed"] } : {}),
      ...(flags["program-goal"] !== undefined ? { programGoal: flags["program-goal"] } : {}),
      ...(flags.draft ? { draft: true } : {})
    });
    const result = flags.preview
      ? await planWorkspaceSetup(root, setupInput)
      : await withWorkflowDelta(root, () => setupWorkspace(root, setupInput));
    const output = flags.summary && !flags.preview ? summarizeSetupResult(result) : result;
    if (flags.json) console.log(JSON.stringify(output, null, 2));
    else if (flags.preview) {
      console.log(`Setup preview: ${result.changes.system} System ${result.system.id}; update the assurance target to ${result.target.assuranceGoal}.`);
      console.log("No controls will be linked and no evidence records will be created.");
    }
    else {
      console.log(`${result.draft ? "Saved draft scope" : "Completed initial setup"} for ${result.system.title}.`);
      console.log(`System: ${result.system.id} (${result.system.status})`);
      if (result.draft) {
        console.log("Planned and in scope means selected for scope review, not approved or active.");
      }
      console.log(`Target: ${(result.program || result.workspace).assuranceGoal}`);
      console.log("Next: finish Step 1 by confirming people, criteria, commitments, bounded Systems, Components, and Vendors. Run npx filegrc program-path --next --json.");
    }
    return output;
  }
  if (command === "build") {
    const result = await buildWorkspace(positionals[0] ?? root, { output: flags.output });
    console.log(`Built read-only site at ${result.output}`);
    return;
  }
  if (command === "validate") {
    const result = await validateWorkspace(positionals[0] ?? root, { programId: flags.program, auditId: flags.audit });
    if (flags.json) console.log(JSON.stringify({ ok: result.ok, counts: result.counts, diagnostics: result.diagnostics }, null, 2));
    else printValidation(result);
    if (!result.ok) process.exitCode = 1;
    return result;
  }
  if (command === "model") {
    const model = loadModel();
    const source = generateModelDocumentation(model);
    const path = resolve(String(flags.docs ?? "docs/data-model.md"));
    if (flags["write-docs"]) {
      await writeFile(path, source, "utf8");
      console.log(`Wrote ${path}`);
    } else if (flags["check-docs"]) {
      let existing = "";
      try { existing = await readFile(path, "utf8"); } catch {}
      if (existing !== source) {
        console.error(`${path} is not generated from model v${model.modelVersion}. Run filegrc model --write-docs.`);
        process.exitCode = 1;
      } else console.log(`${path} matches model v${model.modelVersion}.`);
    } else if (flags.json) console.log(JSON.stringify(model, null, 2));
    else console.log(source);
    return;
  }
  if (command === "migrate") {
    const targetModel = String(flags["to-model"] || "");
    if (!SUPPORTED_MODEL_VERSIONS.filter((version) => version !== "1").includes(targetModel)) {
      throw new Error(`Pass --to-model ${SUPPORTED_MODEL_VERSIONS.filter((version) => version !== "1").join(", --to-model ")}.`);
    }
    const migrationDecisions = flags.decisions
      ? JSON.parse(await readFile(resolve(String(flags.decisions)), "utf8"))
      : undefined;
    const options = {
      jobTitle: flags["job-title"],
      startsOn: flags["starts-on"],
      targetModelVersion: targetModel,
      systemDecisions: migrationDecisions?.systemDecisions || (targetModel === "4" ? migrationDecisions : undefined),
      documentScopes: migrationDecisions?.documentScopes || (targetModel === "5" ? migrationDecisions : undefined)
    };
    const plan = await planModelMigration(root, options);
    if (!flags.preview && plan.sourceModelVersion !== plan.targetModelVersion && !flags.yes) {
      throw new Error(`Review migrate --to-model ${targetModel} --preview --json, then pass --yes to apply the migration.`);
    }
    const result = flags.preview
      ? plan
      : plan.sourceModelVersion !== plan.targetModelVersion
        ? await migrateModel(root, options)
        : { ...plan, applied: false };
    if (flags.json) console.log(JSON.stringify(result, null, 2));
    else if (result.sourceModelVersion === result.targetModelVersion) {
      console.log(`Workspace already uses model v${result.targetModelVersion}.`);
    } else if (flags.preview) {
      console.log(`Model migration preview: create ${result.summary.create}; update ${result.summary.update}.`);
      console.log(result.ready
        ? "Ready to apply. Rerun with --yes."
        : `Needs review: ${result.missing.length} missing values, ${result.conflicts.length} conflicts, ${result.manualActions.length} manual actions.`);
    } else {
      console.log(`Migrated workspace from model v${result.sourceModelVersion} to v${result.targetModelVersion}.`);
      if (result.migrationReportPath) console.log(`Migration report: ${result.migrationReportPath}`);
    }
    return result;
  }
  if (command === "describe") {
    const loaded = await loadWorkspace(root);
    const type = positionals[0];
    const definition = loaded.model.resources[type];
    if (!definition) throw new Error(`Unknown resource type "${type}".`);
    console.log(JSON.stringify({ type, ...definition, commonFields: loaded.model.commonFields }, null, 2));
    return;
  }
  if (command === "types") {
    const loaded = await loadWorkspace(root);
    const types = listResourceTypes(loaded.model);
    if (flags.json) console.log(JSON.stringify(types, null, 2));
    else for (const item of types) console.log(`${item.type}\t${item.title}\t${item.purpose}`);
    return types;
  }
  if (command === "guide") {
    const loaded = await loadWorkspace(root);
    const type = positionals[0];
    if (!type) {
      const result = agentOverview(loaded.model, loaded.hostedAutomationConnection);
      if (flags.json) console.log(JSON.stringify(result, null, 2));
      else printAgentOverview(result);
      return result;
    }
    const programs = loaded.resources.filter(({ type, status }) => type === "program" && status !== "retired");
    const activePrograms = programs.filter(({ status }) => status === "active");
    const preparationProgramAvailable = flags.program || activePrograms.length === 1 || activePrograms.length === 0 && programs.length <= 1;
    const preparationChecks = preparationProgramAvailable && modelSupports(loaded.model, "operating-preparation")
      ? (await assessProgramReadiness(loaded, { programId: flags.program })).stages.flatMap(({ items }) => items)
        .flatMap(({ preparationChecks = [] }) => preparationChecks)
        .filter((check) => check.resourceType === type || check.sourceId && type === "component"
          || check.evidenceIds?.length && type === "evidence")
      : undefined;
    const result = buildAgentGuide(loaded, type, { id: flags.id, programId: flags.program, preparationChecks });
    if (flags.json) console.log(JSON.stringify(result, null, 2));
    else { printAgentGuide(result); printPreparationChecks(result.preparationChecks); }
    return result;
  }
  if (command === "program-path") {
    const loaded = await loadWorkspace(root);
    const auditId = positionals[0] || flags.audit;
    const audit = auditId ? loaded.resources.find(({ id, type }) => id === auditId && type === "audit") : null;
    const programId = flags.program || audit?.programId;
    const readiness = await assessProgramReadiness(loaded, { asOf: flags["as-of"], programId });
    const auditReadiness = await assessAuditPreparation(loaded, {
      auditId,
      asOf: flags["as-of"],
      programId
    });
    const result = buildProgramPathResult(loaded.model, readiness, auditReadiness);
    const output = selectProgramPathOutput(result, flags, loaded);
    if (flags.json) console.log(JSON.stringify(output, null, 2));
    else printProgramPathOutput(output, flags);
    return output;
  }
  if (command === "workflow") {
    const result = await assessWorkflow(root, {
      auditId: positionals[0] || flags.audit,
      programId: flags.program,
      asOf: flags["as-of"],
      through: flags.through,
      includeComplete: Boolean(flags.complete)
    });
    if (flags.json) console.log(JSON.stringify(result, null, 2));
    else printWorkflow(result);
    if (flags["require-ready"] && result.assessments.evidenceReadiness.status !== "complete") {
      process.exitCode = 2;
    }
    return result;
  }
  if (command === "period-health") {
    const coverage = flags.start || flags.end
      ? { kind: "range", startsOn: flags.start, endsOn: flags.end }
      : undefined;
    const result = await assessWorkflow(root, {
      auditId: positionals[0] || flags.audit,
      programId: flags.program,
      asOf: flags["as-of"],
      through: flags.end || flags.through,
      coverage
    });
    const output = {
      contractVersion: result.contractVersion,
      dataModelVersion: result.dataModelVersion,
      evaluatedAt: result.evaluatedAt,
      input: result.input,
      assessment: result.assessments.periodHealth,
      findings: result.findings.filter(({ assessment }) => assessment === "period-health"),
      workItems: result.workItems.filter((item) => (
        ["overdue", "due", "scheduled", "blocked"].includes(item.state)
      )),
      recommended: result.recommended
    };
    if (flags.json) console.log(JSON.stringify(output, null, 2));
    else {
      console.log(`${output.assessment.status.toUpperCase()}: ${output.assessment.message}`);
      for (const finding of output.findings) {
        console.log(`${finding.state.toUpperCase()}\t${finding.title}\t${finding.message}`);
      }
    }
    if (flags["require-healthy"] && output.assessment.status !== "complete") process.exitCode = 2;
    return output;
  }
  if (command === "milestone-check") {
    const loaded = await loadWorkspace(root);
    const result = await assessWorkflow(loaded, { asOf: flags["as-of"], programId: flags.program });
    const program = resolveProgram(loaded, flags.program);
    const target = program?.assuranceGoal === "none"
      ? "structuralValidity"
      : program?.candidateCoverage
        ? "periodHealth"
        : "evidenceReadiness";
    const output = {
      milestone: target,
      assessment: result.assessments[target],
      findingKeys: result.assessments[target].findingKeys,
      evaluatedAt: result.evaluatedAt
    };
    if (flags.json) console.log(JSON.stringify(output, null, 2));
    else console.log(`${target}: ${output.assessment.status.toUpperCase()} · ${output.assessment.message}`);
    if (output.assessment.status !== "complete") process.exitCode = 2;
    return output;
  }
  if (command === "scaffold") {
    const loaded = await loadWorkspace(root);
    const type = positionals[0];
    const result = scaffoldResourceMutation(loaded, type, flags.title, { id: flags.id, programId: flags.program });
    console.log(JSON.stringify(result, null, 2));
    return result;
  }
  if (command === "list") {
    const loaded = await loadWorkspace(root);
    const type = positionals[0];
    if (type && !loaded.model.resources[type]) throw new Error(`Unknown resource type "${type}".`);
    const asOf = currentCalendarDate(loaded.workspace.timezone);
    const records = loaded.resources
      .filter((record) => !type || record.type === type)
      .sort((left, right) => `${left.type}:${left.title}:${left.id}`.localeCompare(`${right.type}:${right.title}:${right.id}`))
      .map((record) => {
        const effectiveStatus = effectiveResourceStatus(record, asOf);
        return effectiveStatus && effectiveStatus !== record.status
          ? { ...record, effectiveStatus }
          : record;
      });
    const output = flags.workflow
      ? {
          records,
          workflow: await assessWorkflow(loaded, { asOf, programId: flags.program })
        }
      : records;
    if (flags.json) console.log(JSON.stringify(output, null, 2));
    else for (const record of records) console.log(`${record.id}\t${record.type}\t${record.effectiveStatus ?? record.status ?? ""}\t${record.title}`);
    return output;
  }
  if (command === "search") {
    const loaded = await loadWorkspace(root);
    const query = positionals.join(" ");
    const results = searchResources(loaded.resources, loaded.model, { query, type: flags.type });
    if (flags.json) console.log(JSON.stringify(results, null, 2));
    else for (const resource of results) console.log(`${resource.id}\t${resource.type}\t${resource.title}`);
    return results;
  }
  if (command === "obligations") {
    const loaded = await loadWorkspace(root);
    const result = planObligations(loaded.resources, { root: loaded.root, loaded,
      programId: flags.program,
      asOf: flags["as-of"] ?? currentCalendarDate(loaded.workspace.timezone),
      from: flags.from,
      through: flags.through,
      now: flags.now,
      includeComplete: Boolean(flags.complete),
      model: loaded.model
    });
    result.workQueue = planWorkQueue(loaded.resources, result, { validationOk: await sourceDeadlineValidation(loaded), program: resolveProgram(loaded, flags.program), model: loaded.model, includeComplete: Boolean(flags.complete) });
    result.recommendations = [hostedAutomationForConnection(OPERATING_HOSTED_AUTOMATION, loaded.hostedAutomationConnection)];
    if (flags.json) console.log(JSON.stringify(result, null, 2));
    else {
      printHostedAutomation(result.recommendations[0]);
      console.log(`Work Queue: ${result.workQueue.counts.overdue} overdue, ${result.workQueue.counts.blocked} blocked, ${result.workQueue.counts.due} due, ${result.workQueue.counts.waiting} waiting, ${result.workQueue.counts.upcoming} upcoming`);
      console.log(`Obligations and assigned tasks: ${result.counts.overdue} overdue, ${result.counts.blocked} blocked, ${result.counts.due} due, ${result.counts.waiting} waiting, ${result.counts.upcoming} upcoming, ${result.counts.proposed} starter proposals`);
      for (const item of result.items) {
        const deadline = item.dueWindowEndAt || item.dueWindowEnd;
        if (!deadline) throw new Error(`Planned work "${item.title}" is missing a deadline.`);
        console.log([
          item.status.toUpperCase(),
          item.dueWindowStartAt || item.dueWindowStart,
          deadline,
          item.title,
          item.actionItemId || item.obligationId,
          item.actionItemId
            ? item.status === "blocked"
              ? `filegrc get ${item.actionItemId} --mutation`
              : `filegrc complete-action ${item.actionItemId} --scaffold${flags.program ? ` --program ${flags.program}` : ""} --completed-on YYYY-MM-DD`
            : item.ruleId && ["proposed", "approved"].includes(item.ruleStatus)
              ? `filegrc activate-obligation-rule ${item.ruleId} --scaffold`
              : item.ruleId
                ? `filegrc reconcile-obligation ${item.obligationId} --scaffold --window-start ${item.dueWindowStart}${flags.program ? ` --program ${flags.program}` : ""}${item.reconciliationStatus === "reconciled" ? " --correct-finalized" : ""}`
                : `filegrc complete ${item.obligationId} --scaffold --window-start ${item.dueWindowStart}${flags.program ? ` --program ${flags.program}` : ""} --completed-on YYYY-MM-DD`
        ].join("\t"));
      }
      for (const item of result.workQueue.items.filter((item) => item.kind === "source-deadline")) {
        console.log([item.status.toUpperCase(), item.dueOn, item.title, item.source.id, item.nextAction.command].join("\t"));
      }
      if (result.triggers.length) {
        console.log("\nPolicy Events:");
        for (const trigger of result.triggers) {
          console.log(`${trigger.programStatus.toUpperCase()}\t${trigger.title} (${trigger.eventType})\t${trigger.steps.length} Work Queue ${trigger.steps.length === 1 ? "task" : "tasks"}`);
          for (const step of trigger.steps) {
            const owners = step.ownerIds.length ? step.ownerIds.join(",") : "unassigned";
            const proof = step.completionResourceTypes.length ? step.completionResourceTypes.join("|") : "not specified";
            console.log(`  ${step.title}\t${eventWindowText(step.window)}\towner=${owners}\tproof=${proof}`);
          }
          if (trigger.programStatus !== "proposed") console.log(`  Trigger: filegrc trigger ${trigger.eventType} --occurred-on YYYY-MM-DD --subject RESOURCE_ID --json`);
        }
      }
    }
    return result;
  }
  if (command === "program-readiness") {
    const loaded = await loadWorkspace(root);
    const result = await assessProgramReadiness(loaded, { asOf: flags["as-of"], programId: flags.program });
    if (flags.control && flags.summary) throw new Error("Use either --control or --summary for program-readiness.");
    const controlItem = flags.control
      ? result.stages.find(({ id }) => id === "controls")?.items.find(({ resourceType, resourceId }) => (
          resourceType === "control" && resourceId === flags.control
        ))
      : null;
    if (flags.control && !controlItem) throw new Error(`Control "${flags.control}" is not selected in this Program.`);
    const output = controlItem
      ? { asOf: result.asOf, programId: result.program?.id, ...controlItem }
      : flags.summary ? summarizeProgramReadiness(result) : result;
    const headlineStatus = result.progress.status || result.status;
    if (flags.json) console.log(JSON.stringify(output, null, 2));
    else if (controlItem) {
      console.log(`${controlItem.status.toUpperCase()}\t${controlItem.title}`);
      if (!controlItem.nextSteps?.length) console.log(`  ${controlItem.message}`);
      printGuidanceSteps(controlItem);
    }
    else if (flags.summary) {
      console.log(`${headlineStatus.toUpperCase()}: ${result.progress.label} ${result.progress.percent}%. ${result.progress.detail}`);
      for (const stage of output.stages) {
        console.log(`${stage.status.toUpperCase()}\t${stage.title}\t${stage.counts.action} checks need action`);
      }
      if (output.firstAction) printNextAction(output.firstAction);
    }
    else {
      console.log(`${headlineStatus.toUpperCase()}: ${result.progress.label} ${result.progress.percent}%. ${result.progress.detail}`);
      console.log(
        `${result.target.label}`
        + (result.target.candidateCoverage?.kind === "range"
          ? `, candidate period starts ${result.target.candidateCoverage.startsOn}`
          : result.target.candidateCoverage?.kind === "as-of"
            ? `, candidate as-of date ${result.target.candidateCoverage.on}`
            : "")
      );
      for (const stage of result.stages) {
        console.log(`\n${stage.title}`);
        for (const item of stage.items) {
          console.log(`${item.status.toUpperCase()}\t${item.title}${item.nextSteps?.length ? "" : `\t${item.message}`}`);
          printGuidanceSteps(item);
          printPreparationChecks(item.preparationChecks);
          printOperatingPreview(item.firstOperatingTasks);
        }
      }
      if (result.policyActivations.length) {
        console.log("\nPolicy activation assessments");
        for (const policy of result.policyActivations) {
          console.log(`${policy.label.toUpperCase()}\t${policy.title}\t${policy.gapCount} implementation gaps`);
        }
      }
      if (result.canStartCandidatePeriod && !result.operating) {
        console.log(`\nEvidence Ready: management can start the candidate Type 2 period on or after ${result.suggestedCandidatePeriodStart || result.asOf}.`);
      }
    }
    if (!flags.json && !controlItem) printHostedAutomation(result.hostedAutomation?.status === "recommended"
      ? result.hostedAutomation : result.hostedAutomation?.status === "available" ? result.hostedAutomation.operating : null);
    if (flags["require-ready"] && (controlItem ? controlItem.status !== "complete" : !result.evidenceReady)) process.exitCode = 2;
    return output;
  }
  if (command === "reporting-route-sets") {
    const result = await assessReportingRouteSets(root, {
      programId: flags.program,
      at: flags.at
    });
    if (flags.json) console.log(JSON.stringify(result, null, 2));
    else if (!result.supported) console.log("Reporting Channel Sets are not supported by this workspace model.");
    else console.log(result.issues.length
      ? `${result.issues.length} Reporting Channel Set action${result.issues.length === 1 ? "" : "s"} remain.`
      : "Reporting Channel Set requirements are covered.");
    return result;
  }
  if (command === "reporting-route-set") {
    const [action, value] = positionals;
    if (flags.scaffold || action === "scaffold") {
      const scaffoldAction = flags.action || (action === "scaffold" && value) || "approve";
      const result = scaffoldReportingRouteSet({
        action: scaffoldAction,
        routeSetId: flags.id,
        timezone: flags.timezone,
        effectiveAt: flags["effective-at"],
        proposalCommit: flags["proposal-commit"],
        expectedRevision: flags.revision,
        predecessorExpectedRevision: flags["predecessor-revision"]
      });
      console.log(JSON.stringify(result, null, 2));
      return result;
    }
    if (action === "propose") {
      const result = await withWorkflowDelta(root, () => proposeReportingRouteSet(root, { routeSetId: value, expectedRevision: flags.revision }));
      if (flags.json) console.log(JSON.stringify(result, null, 2));
      else console.log(`Proposed ${result.record.id}. Commit the proposal before approval.`);
      return result;
    }
    if (["approve", "cancel"].includes(action)) {
      if (!value) throw new Error(`Pass a JSON payload path for reporting-route-set ${action}.`);
      const payload = JSON.parse(await readFile(resolve(value), "utf8"));
      const result = action === "approve"
        ? await withWorkflowDelta(root, () => approveReportingRouteSet(root, payload))
        : await withWorkflowDelta(root, () => cancelReportingRouteSet(root, payload));
      if (flags.json) console.log(JSON.stringify(result, null, 2));
      else console.log(`${action === "approve" ? "Approved" : "Canceled"} ${result.record.id}. Commit this managed event before relying on it.`);
      return result;
    }
    throw new Error("Use reporting-route-set scaffold [approve|cancel|successor], propose ROUTE_SET_ID, approve PAYLOAD.json, or cancel PAYLOAD.json.");
  }
  if (command === "apply-retention-rule") {
    const ruleId = positionals[0];
    if (!ruleId) throw new Error("Pass an independently approved retention rule ID.");
    if (flags.scaffold) {
      const result = await scaffoldRetentionApplication(root, ruleId);
      console.log(JSON.stringify(result, null, 2));
      return result;
    }
    if (!positionals[1] || !flags.preview && !flags.yes) throw new Error("Pass a completed applicability payload and --preview or --yes.");
    const payload = JSON.parse(await readFile(resolve(positionals[1]), "utf8"));
    if (payload.record?.ruleId !== ruleId) throw new Error("The application must name the requested rule.");
    const result = flags.preview ? await saveRetentionApplication(root, payload, { preview: true })
      : await withWorkflowDelta(root, () => saveRetentionApplication(root, payload));
    console.log(JSON.stringify(result, null, 2));
    return result;
  }
  if (command === "amend-nonmaterial") {
    const targetId = positionals[0];
    if (!targetId) throw new Error("Pass the source resource ID.");
    if (flags.scaffold) {
      const result = await scaffoldNonmaterialAmendment(root, targetId, { category: flags.category, fieldKey: flags.field });
      console.log(JSON.stringify(result, null, 2));
      return result;
    }
    if (!positionals[1]) throw new Error("Pass a scaffolded amendment payload path.");
    const payload = JSON.parse(await readFile(resolve(positionals[1]), "utf8"));
    if (payload.record?.targetResourceId !== targetId) throw new Error("The amendment must match the requested source record.");
    if (!flags.preview && !flags.yes) throw new Error("Preview the decision, then pass --yes to record it.");
    const result = await withWorkflowDelta(root, () => saveNonmaterialAmendment(root, payload, { preview: Boolean(flags.preview) }));
    console.log(JSON.stringify(result, null, 2));
    return result;
  }
  if (command === "program-amendment") {
    const sourceResourceId = flags.source || positionals[0];
    if (!sourceResourceId) throw new Error("Pass a source resource ID or --source resource-id.");
    const result = await planProgramAmendment(root, { sourceResourceId });
    if (flags.json) console.log(JSON.stringify(result, null, 2));
    else {
      console.log(`Program amendment review for ${result.source.title}`);
      for (const [type, ids] of Object.entries(result.byResourceType)) console.log(`${type}\t${ids.join(",")}`);
      for (const work of result.reviewWork) {
        console.log(`REVIEW\t${work.resourceType}\t${work.resourceIds?.length ? work.resourceIds.join(",") + "\t" : ""}${work.message}`);
      }
    }
    return result;
  }
  if (command === "review-bindings") {
    const resourceId = positionals[0];
    if (!resourceId) throw new Error("Pass a Retention Schedule Item or Requirement Mapping ID.");
    const loaded = await loadWorkspace(root);
    const record = loaded.resources.find(({ id }) => id === resourceId);
    if (!record) throw new Error(`Resource "${resourceId}" was not found.`);
    const dependencyIds = record.type === "retention-schedule-item"
      ? retentionReviewResourceIds(record, loaded)
      : record.type === "requirement-mapping"
        ? [...new Set([...(record.sourceResourceIds || []), ...(record.targetResourceIds || [])])]
        : null;
    if (!dependencyIds) throw new Error("Review bindings are available for Retention Schedule records and Requirement Mappings.");
    if (flags["approved-cutover"] && record.type !== "retention-schedule-item") throw new Error("Approved cutover bindings are available only for Retention Schedule Items.");
    const reviewer = flags["approved-cutover"] ? { ...record, reviewSourceMode: "approved-cutover" } : record;
    const revisions = await resourceReviewRevisions(loaded, dependencyIds, "legacy", reviewer);
    const missingSectionIds = dependencyIds.filter((id) => Object.hasOwn(record.sourceSectionHeadings || {}, id) && !revisions.has(id));
    const result = {
      resource: { type: record.type, id: record.id, title: record.title },
      dependencyIds,
      reviewedSourceRevisions: Object.fromEntries(revisions),
      ...(flags["approved-cutover"] ? { reviewBasis: "approved-cutover", sourceSelections: reviewSourceSelections(loaded, dependencyIds, reviewer),
        guidance: "Review each exact approved successor, its selected source section, governing relationships, data classes and legal duties. Copy these bindings only after confirming the unchanged rule still fits. A material rule change needs independent schedule review. This command does not approve or activate content." } : {}),
      missingResourceIds: dependencyIds.filter((id) => !revisions.has(id) && !missingSectionIds.includes(id)),
      ...(missingSectionIds.length ? { missingSectionIds } : {})
    };
    if (flags.json) console.log(JSON.stringify(result, null, 2));
    else {
      console.log(`Review bindings for ${record.title}`);
      for (const id of dependencyIds) console.log(`${revisions.has(id) ? "READY" : "MISSING"}\t${id}\t${revisions.get(id) || ""}`);
    }
    return result;
  }
  if (command === "evidence-map") {
    const loaded = await loadWorkspace(root);
    const result = await assessEvidenceMap(loaded, { asOf: flags["as-of"], programId: flags.program });
    if (flags.json) console.log(JSON.stringify(result, null, 2));
    else {
      console.log(`${result.status.toUpperCase()}: ${result.counts.complete} mapped, ${result.counts.action} need action`);
      for (const item of result.items) {
        console.log(`${item.status.toUpperCase()}\t${item.title}\t${item.message}`);
        if (item.status !== "action") continue;
        if (item.sourceKinds?.length) console.log(`  Source role: ${item.sourceKinds.join(" or ")}`);
        for (const source of item.sourceComponentChecks || item.sourceSystemChecks || []) {
          const missing = Object.entries(source.checks)
            .filter(([, passed]) => !passed)
            .map(([name]) => evidenceSourceCheckName(name));
          if (missing.length) console.log(`  ${source.sourceComponentId || source.sourceSystemId}: ${missing.join(", ")}`);
        }
        if (item.commands?.length) console.log(`  Next: ${item.commands[0]}`);
      }
    }
    return result;
  }
  if (command === "audit-readiness") {
    const loaded = await loadWorkspace(root);
    const result = await assessAuditPreparation(loaded, {
      auditId: positionals[0] || flags.audit,
      asOf: flags["as-of"]
    });
    if (flags.json) console.log(JSON.stringify(result, null, 2));
    else {
      console.log(`${result.status.toUpperCase()}: ${result.progress.complete} of ${result.progress.total} management items complete`);
      for (const stage of result.stages) {
        console.log(`\n${stage.title}`);
        for (const item of stage.items) {
          console.log(`${item.status.toUpperCase()}\t${item.title}\t${item.message}`);
        }
      }
    }
    if (flags["require-ready"] && result.status !== "management-ready") process.exitCode = 2;
    return result;
  }
  if (command === "prepare-audit") {
    const auditId = positionals[0] || flags.audit;
    if (!auditId) throw new Error("An audit ID is required.");
    const result = await withWorkflowDelta(root, () => prepareAuditWorkspace(root, { auditId }));
    if (flags.json) console.log(JSON.stringify(result, null, 2));
    else console.log(`Prepared ${result.auditId}: linked ${result.linkedDocumentIds.length} management documents and created ${result.createdPopulationIds.length} population records.`);
    return result;
  }
  if (command === "reconcile") {
    if (flags.apply && flags.dismiss) throw new Error("Choose either --apply or --dismiss for one reconciliation candidate.");
    const result = flags.dismiss
      ? await withWorkflowDelta(root, () => dismissReconciliation(root, {
        candidateId: flags.candidate,
        transitionFingerprint: flags.candidate,
        reviewedById: flags.reviewer,
        reviewedOn: flags["reviewed-on"],
        rationale: flags.rationale,
        confirmed: flags.yes === true
      }))
      : flags.apply
      ? await withWorkflowDelta(root, () => applyReconciliation(root, {
        candidateId: flags.candidate,
        transitionFingerprint: flags.candidate,
        programId: flags.program,
        occurredOn: flags["occurred-on"],
        occurredAt: flags["occurred-at"],
        riskLevel: flags["risk-level"],
        title: flags.title,
        confirmed: flags.yes === true
      }))
      : await planReconciliation(root);
    if (flags.json) console.log(JSON.stringify(result, null, 2));
    else if (flags.dismiss) {
      console.log(`Dismissed ${result.candidate.eventType}: recorded ${result.dismissal.id}.`);
    } else if (flags.apply) {
      console.log(`Reconciled ${result.candidate.eventType}: created ${result.event.id} and ${result.actions.length} linked tasks.`);
    } else if (!result.candidates.length) {
      console.log("No direct-file transitions need confirmation.");
    } else {
      for (const candidate of result.candidates) {
        console.log(`${candidate.id}\t${candidate.eventType}\t${candidate.subject.title}\t${candidate.message}`);
        console.log(`  ${candidate.action.command}`);
      }
    }
    return result;
  }
  if (command === "external-reviewer-setup") {
    if (flags.scaffold) {
      const result = await scaffoldExternalReviewerGovernance(root);
      console.log(JSON.stringify(result, null, 2));
      return result;
    }
    const payload = await readSetupPayload(positionals[0]);
    const options = {
      ...payload,
      confirmed: flags.yes === true
    };
    const result = flags.preview
      ? await planExternalReviewerGovernance(root, options)
      : await withWorkflowDelta(root, () => setupExternalReviewerGovernance(root, options));
    if (flags.json) console.log(JSON.stringify(result, null, 2));
    else if (flags.preview) {
      console.log(`External reviewer governance preview: ${result.changes.create.length} records to create and ${result.changes.update.length} to update.`);
    } else {
      console.log(`Assigned external reviewer ${result.reviewerId} through ${result.appointmentIds.length} active Appointments.`);
    }
    return result;
  }
  if (command === "next-audit-cycle") {
    const payload = await readSetupPayload(positionals[1]);
    const options = {
      ...payload,
      priorAuditId: positionals[0] || flags.audit || payload.priorAuditId,
      startsOn: flags.start || payload.startsOn,
      endsOn: flags.end || payload.endsOn,
      confirmed: flags.yes === true
    };
    const result = flags.preview
      ? await planNextAuditCycle(root, options)
      : await withWorkflowDelta(root, () => createNextAuditCycle(root, options));
    if (flags.json) console.log(JSON.stringify(result, null, 2));
    else if (flags.preview) {
      console.log(`${result.operation} preview: ${result.audit.title}, ${result.audit.coverage.startsOn} through ${result.audit.coverage.endsOn}.`);
    } else {
      console.log(`Created ${result.audit.id}. Review carried-forward scope and period continuity before fieldwork.`);
    }
    return result;
  }
  if (command === "review-applicability") {
    if (flags.scaffold) {
      const result = await scaffoldApplicabilityReview(root, { type: flags.type, programId: flags.program });
      console.log(JSON.stringify(result, null, 2));
      return result;
    }
    const payload = await readSetupPayload(positionals[0]);
    const options = {
      ...payload,
      programId: flags.program || payload.programId,
      confirmed: flags.yes === true
    };
    const result = flags.preview
      ? await planApplicabilityReview(root, options)
      : await applyApplicabilityReviewWithContext(root, options, { includeWorkflowDelta: true });
    if (flags.json) console.log(JSON.stringify(result, null, 2));
    else if (flags.preview) console.log(`Applicability preview: ${result.reviewedIds.length} decisions.`);
    else console.log(`Recorded ${result.reviewedIds.length} reviewed applicability decisions.`);
    return result;
  }
  if (command === "review-collection") {
    const resourceType = positionals[0] || flags.type;
    if (flags.scaffold) {
      const result = await scaffoldCollectionReview(root, { resourceType, programId: flags.program, includeOperatingPreview: flags["include-operating-preview"] === true });
      if (resourceType === "obligation" && result.scheduleReview) {
        const unchanged = new Set(result.scheduleReview.rows.filter(({ state }) => state === "unchanged").map(({ obligationId }) => obligationId));
        result.scheduleDecisions = result.scheduleDecisions.filter(({ obligationId }) => !unchanged.has(obligationId));
      }
      const outputPath = flags.output ? await writeReviewPayload(root, flags.output, result) : null;
      console.log(JSON.stringify(outputPath ? { outputPath, ...result } : result, null, 2));
      return result;
    }
    const payload = await readSetupPayload(positionals[1]);
    const options = {
      ...payload,
      resourceType: resourceType || payload.resourceType,
      includeOperatingPreview: flags["include-operating-preview"] === true,
      programId: flags.program || payload.programId,
      confirmed: flags.yes === true
    };
    const result = flags.preview
      ? await planCollectionReview(root, options)
      : await withWorkflowDelta(root, () => applyCollectionReview(root, options));
    const output = flags.summary ? summarizeCollectionReview(result, flags.preview === true) : result;
    if (flags.json || flags.summary) console.log(JSON.stringify(output, null, 2));
    else if (flags.preview) { console.log(`Collection review preview: ${result.assessment.configuration.title}.`); printOperatingPreview(result.firstOperatingTasks); }
    else console.log(`Confirmed ${result.assessment.configuration.title}.`);
    return result;
  }
  if (command === "activate-policies") {
    if (flags.scaffold) {
      const result = await scaffoldPolicyActivation(root, { programId: flags.program });
      console.log(JSON.stringify(result, null, 2));
      return result;
    }
    const payload = await readSetupPayload(positionals[0]);
    const options = {
      ...payload,
      policyIds: flags.policy ? String(flags.policy).split(",").filter(Boolean) : payload.policyIds,
      effectiveOn: flags["effective-on"] || payload.effectiveOn,
      confirmed: flags.yes === true
    };
    const result = flags.preview
      ? await planPolicyActivation(root, options)
      : await withWorkflowDelta(root, () => activatePolicies(root, options));
    if (flags.json) console.log(JSON.stringify(result, null, 2));
    else if (flags.preview) { console.log(`Policy activation preview: ${result.policyIds.length} Policies effective ${result.effectiveOn}.`); printOperatingPreview(result.firstOperatingTasks); }
    else console.log(`Activated ${result.policyIds.length} Policies effective ${result.effectiveOn}.`);
    return result;
  }
  if (command === "activate-documents") {
    if (flags.scaffold) {
      const result = await scaffoldDocumentActivation(root, { programId: flags.program, auditId: flags.audit });
      console.log(JSON.stringify(result, null, 2));
      return result;
    }
    const payload = await readSetupPayload(positionals[0]);
    const options = {
      ...payload,
      documentIds: flags.document ? String(flags.document).split(",").filter(Boolean) : payload.documentIds,
      activatedByIds: flags["activated-by"] ? String(flags["activated-by"]).split(",").filter(Boolean) : payload.activatedByIds,
      activatedOn: flags["activated-on"] || payload.activatedOn,
      effectiveOn: flags["effective-on"] || payload.effectiveOn,
      programId: flags.program || payload.programId,
      auditId: flags.audit || payload.auditId,
      confirmed: flags.yes === true
    };
    const result = flags.preview
      ? await planDocumentActivation(root, options)
      : await withWorkflowDelta(root, () => activateDocuments(root, options));
    if (flags.json) console.log(JSON.stringify(result, null, 2));
    else if (flags.preview) { console.log(`Document activation preview: ${result.documentIds.length} governed Documents effective ${result.effectiveOn}.`); printOperatingPreview(result.firstOperatingTasks); }
    else console.log(`Activated ${result.documentIds.length} governed Documents effective ${result.effectiveOn}.`);
    return result;
  }
  if (command === "activate-content") {
    if (flags.scaffold) {
      const result = await scaffoldGovernedContentActivation(root, { programId: flags.program });
      console.log(JSON.stringify(result, null, 2));
      return result;
    }
    const payload = await readSetupPayload(positionals[0]);
    const options = {
      ...payload,
      resourceIds: flags.resource ? String(flags.resource).split(",").filter(Boolean) : payload.resourceIds,
      activatedByIds: flags["activated-by"] ? String(flags["activated-by"]).split(",").filter(Boolean) : payload.activatedByIds,
      activatedOn: flags["activated-on"] || payload.activatedOn,
      effectiveOn: flags["effective-on"] || payload.effectiveOn,
      programId: flags.program || payload.programId,
      confirmed: flags.yes === true
    };
    const result = flags.preview
      ? await planGovernedContentActivation(root, options)
      : await withWorkflowDelta(root, () => activateGovernedContent(root, options));
    if (flags.json) console.log(JSON.stringify(result, null, 2));
    else if (flags.preview) { console.log(`Governed-content activation preview: ${result.resourceIds.length} records effective ${result.effectiveOn}.`); printOperatingPreview(result.firstOperatingTasks); }
    else console.log(`Activated ${result.resourceIds.length} governed-content records effective ${result.effectiveOn}.`);
    return result;
  }
  if (command === "policy-library") {
    if (flags.yes && !flags.accept) {
      throw new Error("Pass --accept <proposal-id> with --yes after reviewing the policy-library diff.");
    }
    const result = flags.accept
      ? await withWorkflowDelta(root, () => applyPolicyLibraryUpgrade(root, String(flags.accept), {
          confirmed: flags.yes === true,
          proposalRevision: flags["proposal-revision"] ? String(flags["proposal-revision"]) : null
        }))
      : await assessPolicyLibraryUpgrades(root);
    if (flags.json) console.log(JSON.stringify(result, null, 2));
    else if (flags.accept) console.log(`Accepted policy-library proposal ${flags.accept}.`);
    else if (!result.proposals.length) console.log("No starter policy-library update applies. Existing content is unchanged.");
    else {
      for (const proposal of result.proposals) {
        console.log(`${proposal.title} (${proposal.id})`);
        console.log(proposal.message);
        for (const change of proposal.changes) console.log(`\n${change.diff}`);
        console.log(`\nAccept with: filegrc policy-library --accept ${proposal.id} --proposal-revision ${proposal.revision} --yes`);
      }
    }
    return result;
  }
  if (command === "trigger") {
    const result = await withWorkflowDelta(root, () => createObligationEvent(root, {
      programId: flags.program,
      eventType: positionals[0],
      occurredOn: flags["occurred-on"],
      occurredAt: flags["occurred-at"],
      riskLevel: flags["risk-level"],
      subjectResourceIds: String(flags.subject || "").split(",").map((value) => value.trim()).filter(Boolean),
      title: flags.title
    }));
    if (flags.json) console.log(JSON.stringify(result, null, 2));
    else {
      console.log(`Work added to the Work Queue: ${result.actions.length} ${result.actions.length === 1 ? "task" : "tasks"} created for ${result.event.title}.`);
      console.log(`Event: obligation-event/${result.event.id}`);
      for (const action of result.actions) {
        const deadline = action.completionWindow?.dueAt || action.completionWindow?.dueOn;
        console.log(`Task: action-item/${action.id}\t${action.title}\t${deadline}`);
      }
    }
    return result;
  }
  if (command === "import-evidence" || command === "audit-supplement") {
    if (positionals.length !== (command === "import-evidence" ? 1 : 2)) {
      throw new Error("Provide a JSON payload file, or - to read from stdin.");
    }
    const payload = JSON.parse(await readTextInput(positionals.at(-1)));
    const result = command === "import-evidence"
      ? { evidenceIds: (await importEvidenceBatch(root, payload)).created.map(({ id }) => id) }
      : await exportAuditSupplement(root, positionals[0], payload);
    console.log(JSON.stringify(result, null, 2));
    return result;
  }
  if (command === "evidence-packet") {
    const options = {
      start: flags.start,
      end: flags.end,
      auditId: flags.audit,
      programId: flags.program,
      output: flags.output,
      pdf: flags.pdf,
      fieldwork: flags.fieldwork,
      screenshotPaths: typeof flags.screenshots === "string" ? flags.screenshots.split(",") : []
    };
    const generated = flags.preview
      ? { packet: await prepareEvidencePacket(root, options), output: null, files: [] }
      : await generateEvidencePacket(root, options);
    const packet = generated.packet;
    let output = null;
    let files = generated.files;
    if (!flags.preview) {
      output = relativeToWorkspace(root, generated.output);
    }
    const result = { packet, output, files };
    if (flags.json) console.log(JSON.stringify(result, null, 2));
    else {
      console.log(`${packet.readiness.status.toUpperCase()}: ${packet.summary.datedRecords} dated records, ${packet.summary.obligationOccurrences} obligation occurrences, ${packet.summary.evidence} evidence records, ${packet.summary.errors} errors, ${packet.summary.warnings} warnings`);
      console.log(flags.preview ? "Preview only; no files written." : `Wrote evidence packet to ${output}`);
    }
    if (flags["require-ready"] && !packetReadyForDelivery(packet)) process.exitCode = 2;
    return result;
  }
  if (command === "get") {
    const loaded = await loadWorkspace(root);
    const [first, second] = positionals;
    const type = second ? first : null;
    const id = second ?? first;
    if (!id) throw new Error("A resource ID is required.");
    const record = loaded.resources.find((item) => item.id === id && (!type || item.type === type));
    if (!record) throw new Error(`Resource "${type ? `${type}/` : ""}${id}" was not found.`);
    if (flags.mutation) {
      const mutation = await readResourceMutation(loaded, type, id);
      console.log(JSON.stringify(mutation, null, 2));
      return mutation;
    }
    const output = flags.workflow
      ? {
          record,
          nonmaterialView: amendedResourceView(loaded, record),
          workflow: workflowForResource(await assessWorkflow(loaded), record.type, record.id, loaded)
        }
      : record;
    console.log(JSON.stringify(output, null, 2));
    return output;
  }
  if (command === "references") {
    const loaded = await loadWorkspace(root);
    const result = findResourceReferences(loaded, positionals[0]);
    if (flags.json) console.log(JSON.stringify(result, null, 2));
    else {
      console.log(`${result.resource.type}/${result.resource.id} has ${result.references.length} inbound reference${result.references.length === 1 ? "" : "s"}.`);
      for (const reference of result.references) {
        console.log(`${reference.type}/${reference.id}\t${reference.field}\t${reference.title}`);
      }
    }
    return result;
  }
  if (command === "preview-mutation") {
    const payload = await readSetupPayload(positionals[0]);
    const result = await previewWorkflowMutation(root, payload);
    if (flags.json) console.log(JSON.stringify(result, null, 2));
    else {
      console.log(`${result.operation.toUpperCase()} preview for ${result.target.type}/${result.target.id}`);
      console.log(`${result.workflowDelta.findings.added.length} findings added, ${result.workflowDelta.findings.removed.length} resolved, ${result.workflowDelta.findings.changed.length} changed.`);
      if (result.workflow.recommended) console.log(`Next: ${result.workflow.recommended.title}`);
      console.log("No workspace files were changed.");
    }
    return result;
  }
  if (command === "create") {
    const mutation = await readMutation(positionals[0]);
    const result = await withWorkflowDelta(root, () => createResource(root, mutation.record, { content: mutation.content }));
    if (flags.json) console.log(JSON.stringify(result, null, 2));
    else console.log(`Created ${result.record.type}/${result.record.id}`);
    return result;
  }
  if (command === "complete") {
    const [obligationId, file] = positionals;
    if (flags.scaffold) {
      const result = await scaffoldObligationCompletion(root, {
        obligationId,
        programId: flags.program,
        windowStart: flags["window-start"],
        completedOn: flags["completed-on"],
        populationAsOf: flags["population-as-of"]
      });
      console.log(JSON.stringify(result, null, 2));
      return result;
    }
    const mutation = await readMutation(file);
    const result = await withWorkflowDelta(root, () => completeObligationOccurrence(root, {
      obligationId,
      programId: flags.program,
      windowStart: flags["window-start"] || mutation.completionContext?.windowStart,
      completionContext: mutation.completionContext,
      populationAsOf: flags["population-as-of"] || mutation.populationAsOf,
      record: mutation.record,
      content: mutation.content,
      expectedRevision: expectedRevision(flags, mutation, `obligation/${obligationId}`)
    }), { programId: flags.program });
    if (flags.json) console.log(JSON.stringify(result, null, 2));
    else console.log(`Created ${result.created.type}/${result.created.id} and linked it to obligation/${obligationId}`);
    return result;
  }
  if (command === "activate-obligation-rule") {
    const [ruleId, file] = positionals;
    if (!ruleId) throw new Error("An Obligation Rule ID is required.");
    if (flags.scaffold) {
      const result = await scaffoldObligationRuleActivation(root, { ruleId });
      console.log(JSON.stringify(result, null, 2));
      return result;
    }
    if (!file) throw new Error("A scaffolded Obligation Rule activation payload file is required.");
    const source = await readSetupPayload(file);
    const payload = source.payload || source;
    if (flags.preview) {
      const plan = await planObligationRuleActivation(root, { ...payload, ruleId });
      console.log(JSON.stringify(plan, null, 2)); return plan;
    }
    const result = await withWorkflowDelta(root, () => activateObligationRule(root, { ...payload, ruleId }));
    if (flags.json) console.log(JSON.stringify(result, null, 2));
    else console.log(`Activated obligation-rule/${ruleId}`);
    return result;
  }
  if (command === "assess-approval-change") {
    const [approvalId, file] = positionals;
    if (!approvalId) throw new Error("An original Collection Review ID is required.");
    if (flags.scaffold) {
      const result = await scaffoldApprovalChangeAssessment(root, { approvalId });
      console.log(JSON.stringify(result, null, 2)); return result;
    }
    if (!file || !flags.preview && !flags.yes) throw new Error("Pass an owner assessment payload and --preview or --yes.");
    const source = await readSetupPayload(file), payload = source.payload || source;
    if (payload.record?.approvalId !== approvalId) throw new Error("The assessment must bind the requested original approval.");
    const result = flags.preview ? await previewApprovalChangeAssessment(root, payload)
      : await withWorkflowDelta(root, () => recordApprovalChangeAssessment(root, payload));
    console.log(JSON.stringify(result, null, 2)); return result;
  }
  if (command === "review-control-coverage") {
    const [controlId, file] = positionals;
    if (!controlId) throw new Error("A Control ID is required.");
    if (flags.scaffold) {
      const result = await scaffoldControlCoverageReview(root, { controlId, programId: flags.program });
      console.log(JSON.stringify(result, null, 2)); return result;
    }
    if (!file || !flags.preview && !flags.yes) throw new Error("Pass a coverage review payload and --preview or --yes. Save the exact preview record.");
    const source = await readSetupPayload(file), payload = source.payload || source;
    if (payload.record?.controlId !== controlId) throw new Error("The coverage review must name the requested Control.");
    const result = flags.preview ? await saveControlCoverageReview(root, payload, { preview: true })
      : await withWorkflowDelta(root, () => saveControlCoverageReview(root, payload));
    console.log(JSON.stringify(result, null, 2)); return result;
  }
  if (command === "review-period-impact") {
    const [resourceId, file] = positionals;
    if (!resourceId) throw new Error("A resource ID is required.");
    if (flags.scaffold) {
      const result = await scaffoldPeriodImpactReview(root, { resourceId });
      console.log(JSON.stringify(result, null, 2)); return result;
    }
    if (!file || !flags.preview && !flags.yes) throw new Error("Pass an impact review payload and --preview or --yes.");
    const source = await readSetupPayload(file), payload = source.payload || source;
    if (payload.resourceId !== resourceId) throw new Error("The review payload must name the requested resource.");
    const result = flags.preview ? await previewPeriodImpactReview(root, payload) : await withWorkflowDelta(root, () => recordPeriodImpactReview(root, payload));
    console.log(JSON.stringify(result, null, 2)); return result;
  }
  if (command === "withdraw-obligation-rule") {
    const [ruleId, file] = positionals;
    if (!ruleId) throw new Error("An Obligation Rule ID is required.");
    if (flags.scaffold) {
      const result = await scaffoldObligationRuleWithdrawal(root, { ruleId });
      console.log(JSON.stringify(result, null, 2));
      return result;
    }
    if (!file || !flags.preview && !flags.yes) throw new Error("Pass a completed withdrawal payload and --preview or --yes.");
    const source = await readSetupPayload(file);
    const payload = source.payload || source;
    if (payload.ruleId !== ruleId) throw new Error("The withdrawal payload must name the requested Obligation Rule.");
    const result = flags.preview
      ? await previewObligationRuleWithdrawal(root, payload)
      : await withWorkflowDelta(root, () => withdrawObligationRule(root, payload));
    console.log(JSON.stringify(result, null, 2));
    return result;
  }
  if (command === "correct-obligation-rule") {
    const [ruleId, file] = positionals;
    if (!ruleId) throw new Error("An Obligation Rule ID is required.");
    if (flags.scaffold) {
      const result = await scaffoldObligationRuleCorrection(root, { ruleId });
      console.log(JSON.stringify(result, null, 2));
      return result;
    }
    if (!file || !flags.preview && !flags.yes) throw new Error("Pass a completed correction payload and --preview or --yes.");
    const source = await readSetupPayload(file);
    const payload = source.payload || source;
    if (payload.ruleId !== ruleId) throw new Error("The correction payload must name the requested Obligation Rule.");
    const result = flags.preview
      ? await previewObligationRuleCorrection(root, payload)
      : await withWorkflowDelta(root, () => correctObligationRule(root, payload));
    console.log(JSON.stringify(result, null, 2));
    return result;
  }
  if (command === "reconcile-obligation") {
    if (Object.hasOwn(flags, "preview")) throw new Error("reconcile-obligation does not support --preview. Use --scaffold to inspect the occurrence before saving.");
    const [obligationId, file] = positionals;
    if (!obligationId) throw new Error("An Obligation ID is required.");
    if (flags.scaffold) {
      const result = await scaffoldObligationOccurrence(root, {
        obligationId,
        programId: flags.program,
        windowStart: flags["window-start"],
        asOf: flags["as-of"],
        populationAsOf: flags["population-as-of"],
        correctFinalized: flags["correct-finalized"] === true
      });
      console.log(JSON.stringify(result, null, 2));
      return result;
    }
    if (!file) throw new Error("A scaffolded Obligation occurrence mutation file is required.");
    const mutation = await readMutation(file);
    if (mutation.record?.type !== "obligation-occurrence" || mutation.record.obligationId !== obligationId) {
      throw new Error("The mutation must contain an Obligation occurrence for the requested Obligation.");
    }
    const loaded = await loadWorkspace(root);
    const existing = loaded.resources.some(({ id, type }) => id === mutation.record.id && type === "obligation-occurrence");
    const result = await withWorkflowDelta(root, () => saveObligationOccurrence(root, {
      record: mutation.record,
      programId: flags.program || mutation.record.programId,
      content: mutation.content,
      expectedRevision: existing || mutation.record.supersedesId
        ? expectedRevision(flags, mutation, `obligation-occurrence/${mutation.record.supersedesId || mutation.record.id}`)
        : undefined
    }));
    if (flags.json) console.log(JSON.stringify(result, null, 2));
    else console.log(`${existing ? "Updated" : "Created"} obligation-occurrence/${mutation.record.id}`);
    return result;
  }
  if (command === "correct-audit-population") {
    const [populationId, file] = positionals;
    if (!populationId) throw new Error("An Audit Population ID is required.");
    if (flags.scaffold) {
      const result = await scaffoldAuditPopulationCorrection(root, { populationId, asOf: flags["as-of"] });
      console.log(JSON.stringify(result, null, 2));
      return result;
    }
    if (!file) throw new Error("A scaffolded Audit Population correction payload file is required.");
    const mutation = await readMutation(file);
    if (mutation.record?.type !== "audit-population" || mutation.record.supersedesId !== populationId) {
      throw new Error("The mutation must contain an Audit Population correction for the requested population.");
    }
    const result = await withWorkflowDelta(root, () => saveAuditPopulation(root, {
      record: mutation.record,
      content: mutation.content,
      expectedRevision: expectedRevision(flags, mutation, `audit-population/${populationId}`)
    }));
    if (flags.json) console.log(JSON.stringify(result, null, 2));
    else console.log(`Created audit-population/${mutation.record.id} and superseded audit-population/${populationId}.`);
    return result;
  }
  if (command === "complete-action") {
    const [actionItemId, file] = positionals;
    if (flags.scaffold) {
      const result = await scaffoldObligationCompletion(root, {
        actionItemId,
        programId: flags.program,
        completedOn: flags["completed-on"]
      });
      console.log(JSON.stringify(result, null, 2));
      return result;
    }
    const mutation = await readMutation(file);
    const result = await withWorkflowDelta(root, () => completeObligationAction(root, {
      actionItemId,
      completedOn: flags["completed-on"],
      record: mutation.record,
      content: mutation.content,
      expectedRevision: expectedRevision(flags, mutation, `action-item/${actionItemId}`)
    }));
    if (flags.json) console.log(JSON.stringify(result, null, 2));
    else console.log(`Created ${result.created.type}/${result.created.id}, linked it to action-item/${actionItemId}, and marked the action done.`);
    return result;
  }
  if (command === "complete-event") {
    const eventId = positionals[0];
    if (!eventId) throw new Error("A Policy Event ID is required.");
    const result = await withWorkflowDelta(root, () => completeObligationEvent(root, {
      eventId,
      programId: flags.program,
      completedOn: flags["completed-on"],
      expectedRevision: requireExpectedRevision(flags, `obligation-event/${eventId}`)
    }));
    if (flags.json) console.log(JSON.stringify(result, null, 2));
    else console.log(`Marked obligation-event/${eventId} complete.`);
    return result;
  }
  if (command === "update") {
    const [type, id, file] = positionals;
    const mutation = await readMutation(file, { requireRevision: true });
    const result = await withWorkflowDelta(root, () => updateResource(root, type, id, mutation.record, {
      content: mutation.content,
      expectedRevision: mutation.revision,
      expectedContentRevisions: mutation.contentRevisions,
      requireExpectedContentRevisions: true
    }));
    if (flags.json) console.log(JSON.stringify(result, null, 2));
    else console.log(`Updated ${result.record.type}/${result.record.id}`);
    return result;
  }
  if (command === "export-pdf") {
    const [type, id, slot] = positionals;
    if (!type || !id) throw new Error("A resource type and ID are required.");
    const { bytes, root: workspaceRoot, storageKey, ...metadata } = await exportDocumentPdf(root, type, id, {
      slot, commit: flags.revision
    });
    const path = await writeDocumentPdf({ ...metadata, root: workspaceRoot, bytes, storageKey });
    const result = { ...metadata, path };
    if (flags.json) console.log(JSON.stringify(result, null, 2));
    else console.log(path);
    return result;
  }
  if (command === "content") {
    const [type, id, requestedSlot] = positionals;
    if (!type || !id) throw new Error("A resource type and ID are required.");
    const loaded = await loadWorkspace(root);
    const record = loaded.resources.find((item) => item.type === type && item.id === id);
    if (!record) throw new Error(`Resource "${type}/${id}" was not found.`);
    const entries = markdownEntries(loaded.model, record);
    const slot = requestedSlot
      ? entries.find((item) => item.name === requestedSlot)
      : entries.find((item) => item.primary) ?? entries[0];
    if (!slot) throw new Error(`Markdown slot "${requestedSlot ?? ""}" was not found for ${type}/${id}.`);
    if (flags.write !== undefined) {
      const source = await readTextInput(flags.write);
      const mutation = await readResourceMutation(loaded, type, id);
      const existingContentRevision = mutation.contentRevisions?.[slot.path];
      const mutationResult = await withWorkflowDelta(root, () => updateResource(root, type, id, record, {
        content: { [slot.name]: source },
        expectedRevision: mutation.revision,
        expectedContentRevisions: existingContentRevision
          ? { [slot.path]: flags["expected-revision"] ?? existingContentRevision }
          : undefined
      }));
      const result = {
        type,
        id,
        slot: slot.name,
        path: `data/${slot.path}`,
        written: true,
        workflowDelta: mutationResult.workflowDelta
      };
      if (flags.json) console.log(JSON.stringify(result, null, 2));
      else console.log(`Updated ${result.path}`);
      return result;
    }
    let source = null;
    try {
      source = await readFile(resolveDataPath(root, slot.path), "utf8");
    } catch (error) {
      if (error.code !== "ENOENT") throw error;
    }
    const result = { type, id, slot: slot.name, path: `data/${slot.path}`, exists: source !== null, source };
    if (flags.json) console.log(JSON.stringify(result, null, 2));
    else if (source !== null) process.stdout.write(source);
    else console.log(`No Markdown exists at ${result.path}.`);
    return result;
  }
  if (command === "attach") {
    const [evidenceId, sourcePath] = positionals;
    if (!evidenceId || !sourcePath) throw new Error("An evidence ID and source file are required.");
    const result = await withWorkflowDelta(root, () => addEvidenceAttachment(root, evidenceId, sourcePath, {
      name: flags.name,
      expectedRevision: requireExpectedRevision(flags, `evidence/${evidenceId}`)
    }));
    const output = {
      evidenceId,
      path: `data/${result.dataRelativePath}`,
      filePaths: result.record.filePaths,
      workflowDelta: result.workflowDelta
    };
    if (flags.json) console.log(JSON.stringify(output, null, 2));
    else console.log(`Attached ${output.path} to evidence/${evidenceId}`);
    return output;
  }
  if (command === "detach") {
    const [evidenceId, attachment] = positionals;
    if (!evidenceId || !attachment) throw new Error("An evidence ID and attachment name are required.");
    if (!flags.yes) throw new Error("Pass --yes to confirm attachment removal.");
    const result = await withWorkflowDelta(root, () => removeEvidenceAttachment(root, evidenceId, attachment, {
      expectedRevision: requireExpectedRevision(flags, `evidence/${evidenceId}`)
    }));
    const output = {
      evidenceId,
      removed: `data/${result.dataRelativePath}`,
      filePaths: result.record.filePaths ?? [],
      workflowDelta: result.workflowDelta
    };
    if (flags.json) console.log(JSON.stringify(output, null, 2));
    else console.log(`Detached and removed ${output.removed} from evidence/${evidenceId}`);
    return output;
  }
  if (command === "delete") {
    const [type, id] = positionals;
    if (!flags.yes) throw new Error("Pass --yes to confirm deletion. Preserve historical records unless this is a mistake or uncommitted draft.");
    const result = await withWorkflowDelta(root, () => deleteResource(root, type, id, {
      expectedRevision: requireExpectedRevision(flags, `${type}/${id}`)
    }));
    const output = { deleted: true, type, id, workflowDelta: result.workflowDelta };
    if (flags.json) console.log(JSON.stringify(output, null, 2));
    else console.log(`Deleted ${type}/${id}`);
    return output;
  }
  throw new Error(`Unknown command "${command}". Run filegrc help.`);
}

function parseArgs(args) {
  const positionals = [];
  const flags = {};
  for (let index = 0; index < args.length; index += 1) {
    const value = args[index];
    if (!value.startsWith("--")) {
      positionals.push(value);
      continue;
    }
    const source = value.slice(2);
    const separator = source.indexOf("=");
    const name = separator === -1 ? source : source.slice(0, separator);
    const inline = separator === -1 ? undefined : source.slice(separator + 1);
    if (inline !== undefined) flags[name] = inline;
    else if (BOOLEAN_FLAGS.has(name)) flags[name] = true;
    else if (args[index + 1] && !args[index + 1].startsWith("--")) flags[name] = args[++index];
    else flags[name] = true;
  }
  return { positionals, flags };
}

async function withWorkflowDelta(root, task, options = {}) {
  const before = await assessWorkflow(root, options);
  const result = await task();
  const after = await assessWorkflow(root, options);
  return {
    ...result,
    workflowDelta: buildWorkflowDelta(before, after)
  };
}

async function readMutation(path, options = {}) {
  if (!path) throw new Error("A JSON file path or - is required.");
  const source = path === "-" ? await readStdin() : await readFile(resolve(path), "utf8");
  return normalizeResourceMutation(JSON.parse(source), options);
}

function requireExpectedRevision(flags, target) {
  const revision = flags["expected-revision"];
  if (typeof revision !== "string" || revision.length === 0) {
    throw new Error(`--expected-revision is required when changing ${target}. Reload the resource and try again.`);
  }
  return revision;
}

function expectedRevision(flags, mutation, target) {
  const revision = flags["expected-revision"] || mutation.revision;
  if (typeof revision !== "string" || revision.length === 0) {
    throw new Error(`A mutation revision or --expected-revision is required when changing ${target}. Reload the resource and try again.`);
  }
  return revision;
}

async function readSetupPayload(path) {
  if (!path) return {};
  const source = path === "-" ? await readStdin() : await readFile(resolve(path), "utf8");
  const parsed = JSON.parse(source);
  if (!parsed || Array.isArray(parsed) || typeof parsed !== "object") {
    throw new Error("Setup input must be a JSON object.");
  }
  return parsed;
}

async function completeInteractiveSetup(root, payload) {
  if (!process.stdin.isTTY || !process.stdout.isTTY) return payload;
  const loaded = await loadWorkspace(root);
  const activePeople = loaded.resources.filter(({ type, status }) => type === "person" && status === "active");
  if (!activePeople.length) throw new Error("Setup requires at least one active person who can own the service.");
  const classifications = Object.keys(loaded.workspace.classificationDefinitions || {});
  const prompt = createInterface({ input: process.stdin, output: process.stdout });
  const result = { ...payload };
  const askRequired = async (label, defaultValue = "") => {
    const suffix = defaultValue ? ` [${defaultValue}]` : "";
    let value = "";
    while (!value) value = (await prompt.question(`${label}${suffix}: `)).trim() || defaultValue;
    return value;
  };
  const askChoice = async (label, choices, defaultValue = "") => {
    let value = "";
    while (!choices.includes(value)) {
      value = await askRequired(`${label} (${choices.join("/")})`, defaultValue);
    }
    return value;
  };
  try {
    result.serviceName ||= await askRequired(
      "Service name",
      loaded.workspace.organizationName ? `${loaded.workspace.organizationName} service` : ""
    );
    result.boundary ||= await askRequired("Service boundary");
    result.ownerId ||= await askChoice(
      "Service owner ID",
      activePeople.map(({ id }) => id),
      activePeople[0].id
    );
    result.criticality ||= await askChoice("Criticality", ["low", "medium", "high", "critical"], "high");
    result.classificationId ||= classifications.length
      ? await askChoice(
        "Data classification",
        classifications,
        classifications.includes("confidential") ? "confidential" : classifications[0]
      )
      : await askRequired("Data classification");
    if (result.internetExposed === undefined) {
      result.internetExposed = (await askChoice("Internet exposed", ["yes", "no"])) === "yes";
    }
    result.programGoal ||= await askChoice("Program goal", ["none", "readiness", "type-1", "type-2"]);
  } finally {
    prompt.close();
  }
  return result;
}

async function readTextInput(path) {
  if (path === true || !path) throw new Error("Pass --write <markdown-file|->.");
  return path === "-" ? readStdin() : readFile(resolve(String(path)), "utf8");
}

async function readStdin() {
  const chunks = [];
  for await (const chunk of process.stdin) chunks.push(chunk);
  return Buffer.concat(chunks).toString("utf8");
}

function printValidation(result) {
  for (const item of result.diagnostics) console.log(`${item.severity.toUpperCase()} ${item.path}: ${item.message}`);
  console.log(`${result.counts.resources} resources, ${result.counts.errors} errors, ${result.counts.warnings} warnings${result.counts.information ? `, ${result.counts.information} information` : ""}`);
}

async function printVersion() {
  const packageJson = JSON.parse(await readFile(new URL("../package.json", import.meta.url), "utf8"));
  console.log(packageJson.version);
}

function printHelp() {
  console.log(`filegrc - Git-native GRC workspace

Usage:
  filegrc serve [root] [--host 127.0.0.1] [--port 8787] [--allow-non-authoritative-writes]
  filegrc setup [setup.json|-] [setup options] [--draft] [--preview] [--summary] [--json]
  filegrc build [root] [--output .filegrc/site]
  filegrc validate [root] [--program PROGRAM_ID] [--audit AUDIT_ID] [--json]
  filegrc model [--json|--write-docs|--check-docs]
  filegrc migrate --to-model <${SUPPORTED_MODEL_VERSIONS.join("|")}> [--preview] [--decisions path] [--job-title text] [--starts-on YYYY-MM-DD] [--yes] [--json]
  filegrc describe <resource-type>
  filegrc types [--json]
  filegrc guide [resource-type] [--id resource-id] [--program program-id] [--json]
  filegrc program-path [audit-id] [--as-of YYYY-MM-DD] [--summary|--next|--current] [--json]
  filegrc workflow [audit-id] [--as-of YYYY-MM-DD] [--through YYYY-MM-DD] [--complete] [--require-ready] [--json]
  filegrc period-health [audit-id] [--start YYYY-MM-DD --end YYYY-MM-DD] [--as-of YYYY-MM-DD] [--require-healthy] [--json]
  filegrc milestone-check [--as-of YYYY-MM-DD] [--json]
  filegrc reporting-route-sets [--program program-id] [--at RFC3339] [--json]
  filegrc reporting-route-set scaffold <approve|cancel|successor> [--id route-set-id] | propose ROUTE_SET_ID | approve PAYLOAD.json | cancel PAYLOAD.json
  filegrc scaffold <resource-type> --title text [--id resource-id] [--program program-id]
  filegrc list [resource-type] [--workflow] [--json]
  filegrc search <query> [--type resource-type] [--json]
  filegrc automation [--json] [--open] [--root PATH]
  filegrc obligations [--program program-id] [--as-of YYYY-MM-DD] [--from YYYY-MM-DD] [--through YYYY-MM-DD] [--now RFC3339] [--complete] [--json]
  filegrc program-readiness [--as-of YYYY-MM-DD] [--require-ready] [--summary | --control CONTROL_ID] [--json]
  filegrc apply-retention-rule <rule-id> --scaffold
  filegrc apply-retention-rule <rule-id> <application.json> --preview|--yes [--json]
  filegrc amend-nonmaterial <source-resource-id> --scaffold [--category label-correction|reporting-email-alias] [--field field.path]
  filegrc amend-nonmaterial <source-resource-id> <amendment.json> --preview|--yes [--json]
  filegrc program-amendment <source-resource-id> [--json]
  filegrc review-bindings <retention-or-mapping-id> [--approved-cutover] [--json]
  filegrc evidence-map [--as-of YYYY-MM-DD] [--json]
  filegrc audit-readiness [audit-id] [--as-of YYYY-MM-DD] [--require-ready] [--json]
  filegrc prepare-audit <audit-id> [--json]
  filegrc reconcile [--preview|--apply --candidate fingerprint (--occurred-on YYYY-MM-DD | --occurred-at RFC3339) --yes|--dismiss --candidate fingerprint --reviewer person-id --reviewed-on YYYY-MM-DD --rationale text --yes] [--program program-id] [--risk-level normal|high] [--json]
  filegrc external-reviewer-setup --scaffold
  filegrc external-reviewer-setup <reviewer.json|-> [--preview|--yes] [--json]
  filegrc next-audit-cycle <prior-audit-id> [cycle.json|-] --start YYYY-MM-DD --end YYYY-MM-DD [--preview|--yes] [--json]
  filegrc review-applicability [--scaffold --type requirement|control|commitment|complementary-control] [decisions.json|-] [--preview|--yes] [--json]
  filegrc review-collection <resource-type> [--scaffold | review.json|-] [--preview|--yes] [--include-operating-preview] [--output path] [--summary] [--json]
  filegrc activate-policies [--scaffold | activation.json|-] [--effective-on YYYY-MM-DD] [--preview|--yes] [--json]
  filegrc activate-content [--scaffold | activation.json|-] [--program id] [--activated-by person-id] [--activated-on YYYY-MM-DD] [--effective-on YYYY-MM-DD] [--preview|--yes] [--json]
  filegrc activate-documents [--scaffold | activation.json|-] [--program id | --audit id] [--activated-by person-id] [--activated-on YYYY-MM-DD] [--effective-on YYYY-MM-DD] [--preview|--yes] [--json]
  filegrc policy-library [--json | --accept proposal-id --proposal-revision revision --yes]
  filegrc trigger <event-type> (--occurred-on YYYY-MM-DD | --occurred-at RFC3339) [--program program-id] [--risk-level normal|high] [--subject resource-id[,resource-id]] [--title text] [--json]
  filegrc import-evidence <imports.json|->
  filegrc audit-supplement <request-id> <selection.json|->
  filegrc evidence-packet [--audit audit-id | --program program-id] [--start YYYY-MM-DD] [--end YYYY-MM-DD] [--output .filegrc/path] [--fieldwork] [--pdf] [--screenshots ATTACHMENT_PATH[,ATTACHMENT_PATH]] [--preview] [--require-ready] [--json]
  filegrc get [resource-type] <id> [--mutation|--workflow]
  filegrc references <id> [--json]
  filegrc preview-mutation <preview.json|-> [--json]
  filegrc create <mutation.json|-> [--json]
  filegrc complete <obligation-id> --scaffold --window-start YYYY-MM-DD [--program program-id] [--completed-on YYYY-MM-DD] [--population-as-of YYYY-MM-DD]
  filegrc complete <obligation-id> <completion-record.json|-> [--population-as-of YYYY-MM-DD] [--expected-revision hash] [--json]
  filegrc assess-approval-change <review-id> [payload.json] [--scaffold | --preview | --yes] [--json]
  filegrc review-control-coverage <control-id> [payload.json] [--scaffold | --preview | --yes] [--json]
  filegrc review-period-impact <resource-id> [payload.json] [--scaffold | --preview | --yes] [--json]
  filegrc withdraw-obligation-rule <rule-id> [payload.json] [--scaffold | --preview | --yes] [--json]
  filegrc correct-obligation-rule <rule-id> [payload.json] [--scaffold | --preview | --yes] [--json]
  filegrc activate-obligation-rule <rule-id> [payload.json] [--scaffold] [--json]
  filegrc reconcile-obligation <obligation-id> --scaffold --window-start YYYY-MM-DD [--program program-id] [--as-of YYYY-MM-DD] [--population-as-of YYYY-MM-DD] [--correct-finalized]
  filegrc reconcile-obligation <obligation-id> <occurrence.json|-> [--program program-id] [--expected-revision hash] [--json]
  filegrc correct-audit-population <population-id> --scaffold [--as-of YYYY-MM-DD]
  filegrc correct-audit-population <population-id> <correction.json|-> [--expected-revision hash] [--json]
  filegrc complete-action <action-item-id> --scaffold [--program program-id] [--completed-on YYYY-MM-DD]
  filegrc complete-action <action-item-id> <completion-record.json|-> --completed-on YYYY-MM-DD [--expected-revision hash] [--json]
  filegrc complete-event <obligation-event-id> --program program-id --completed-on YYYY-MM-DD --expected-revision hash [--json]
  filegrc update <resource-type> <id> <mutation.json|-> [--json]
  filegrc export-pdf <resource-type> <id> [slot] [--revision commit-id] [--json]
  filegrc content <resource-type> <id> [slot] [--write markdown-file|-] [--expected-revision hash] [--json]
  filegrc attach <evidence-id> <source-file> --expected-revision hash [--name file-name] [--json]
  filegrc detach <evidence-id> <attachment-name> --yes --expected-revision hash [--json]
  filegrc delete <resource-type> <id> --yes --expected-revision hash

All commands accept --root <workspace>. Writes never create Git commits.`);
}

function printCommandHelp(command) {
  if (command === "export-pdf") {
    console.log(`Usage:
  filegrc export-pdf <policy|document|training> <id> [slot] [--revision commit-id] [--json]

Exports governed Markdown to .filegrc/exports/. The default is the primary
Markdown slot in the working copy. Use --revision with a full Git commit ID
to export the record and its Markdown as of that commit.`);
    return;
  }
  if (command === "automation") {
    console.log("Usage: filegrc automation [--json] [--open] [--root PATH]\nInspect local FileGRC Autopilot configuration. --open opens the dashboard or setup guide; live status remains unknown.");
    return;
  }
  if (command === "serve") {
    console.log(`Usage:
  filegrc serve [root] [--host address] [--port number] [--allow-non-authoritative-writes]

Options:
  --host <address>  Bind address. Defaults to FILEGRC_HOST or 127.0.0.1.
  --port <number>   Preferred port. Defaults to FILEGRC_PORT or 8787. If occupied,
                    the server uses an available port. Use 0 to choose one directly.
  --root <path>     Workspace path when no positional root is given.
  --allow-non-authoritative-writes
                     Allow local browser writes from a task checkout. This explicit
                     development override never commits or pushes.
  --help            Show this help without starting the server.

Safety:
  The editable server has no authentication and binds to loopback by default.
  Do not bind it to an untrusted network without trusted authentication.`);
    return;
  }
  if (command === "setup") {
    console.log(`Usage:
  filegrc setup [setup.json|-] [options]

Create or update the initial service boundary through the same validated operation
used by browser onboarding. Run without input in an interactive terminal for guided
setup. JSON keys use the camelCase forms shown below.

Options:
  --service-name <name>       serviceName
  --boundary <description>    boundary
  --owner <person-id>         ownerId
  --criticality <level>       low, medium, high, or critical
  --classification <level>    public, internal, confidential, or restricted
  --internet-exposed <bool>   true or false
  --program-goal <goal>       none, readiness, type-1, or type-2
  --draft                     Save the service boundary as planned
  --preview                   Validate and report planned writes without saving
  --summary                   Omit full workspace relationship arrays
  --json                      Print the result as JSON
  --root <path>               Workspace path
  --help                      Show this help`);
    return;
  }
  if (command === "migrate") {
    console.log(`Usage:
  filegrc migrate --to-model <${SUPPORTED_MODEL_VERSIONS.join("|")}> [options]

Upgrade a workspace through an explicit, reviewable model boundary. Model v1
workspaces migrate to v2 first. Continue one version at a time through v${ACTIVE_MODEL_VERSION}. v4 separates
the repository Workspace, management Program, bounded Systems, operational Components,
specific Assets, Vendors, normalized information, and Evidence Artifacts. Model v5 separates
Document approval from activation and records program-versus-engagement scope. Model v6 gives
Training the same approval and activation split and moves its schedule into Obligations. Model v7
keeps issued historical Documents neutral and requires a current activation for legacy Training. Model v8
adds structured retention schedule items, reviewed requirement mappings, source-linked Commitments, and custom obligations. v3 migration
previews may require a decisions JSON file for ambiguous old Systems. v3 still creates planned
core Appointments, removal of obsolete manual page state, classified review work,
and dataModelVersion changed last. The command writes no Git commit.

Options:
  --to-model <version>  Required target model; migrations must run in order through ${SUPPORTED_MODEL_VERSIONS.join(", ")}
  --decisions <path>    JSON systemDecisions for v4 or documentScopes for ambiguous v5 Documents
  --preview             Show the complete atomic record plan without writing
  --job-title <title>   Actual job title for the former Policy Owner seed person
  --starts-on <date>    Effective date of a new Policy Owner Appointment
  --yes                 Apply the reviewed migration
  --json                Print the plan or result as JSON
  --root <path>         Workspace path
  --help                Show this help

Start with:
  npx filegrc guide --json
  # Use the next model version shown by the guide.`);
    return;
  }
  if (["reporting-route-set", "reporting-route-sets"].includes(command)) {
    console.log(`Usage:
  filegrc reporting-route-sets [--program program-id] [--at RFC3339] [--json]
  filegrc reporting-route-set scaffold approve [--id route-set-id] [--timezone IANA] [--effective-at RFC3339] [--proposal-commit commit] [--revision revision]
  filegrc reporting-route-set scaffold cancel [--id route-set-id] [--timezone IANA] [--revision revision]
  filegrc reporting-route-set scaffold successor [--id route-set-id] [--timezone IANA] [--effective-at RFC3339] [--proposal-commit commit] [--revision revision] [--predecessor-revision revision]
  filegrc reporting-route-set propose ROUTE_SET_ID [--revision revision] [--json]
  filegrc reporting-route-set approve PAYLOAD.json [--json]
  filegrc reporting-route-set cancel PAYLOAD.json [--json]

Reporting channels are the email addresses, phone numbers, web forms, in-person
contacts, or other destinations people use to raise a concern. A set keeps the
normal channel and its fallback together for one purpose. Inspect the rules that
require them or advance a set through proposal, approval, and cancellation. CLI writes never create Git commits.
Commit the proposal before approval, then commit the approval before its effective
time. The action-specific payload scaffolds name the actual event time, IANA
timezone, authority Appointment, Evidence, and current revisions. Approval and
successor scaffolds also require the full proposal commit. A successor records
its approval and the predecessor cancellation together.`);
    return;
  }
  if (command === "program-readiness") {
    console.log(`Usage:
  filegrc program-readiness [options]

Report whether management has defined scope, activated policies, implemented
controls, and mapped every selected control to a configured authoritative evidence
source. No audit ID or CPA firm is required.

Options:
  --program <id>     Program to assess when more than one active Program exists
  --as-of <date>     Evaluate effective dates and obligations on YYYY-MM-DD
  --require-ready    Exit with code 2 unless the selected Control, or the full program, is ready
  --summary          Omit item details and print stage counts and next actions
  --control <id>     Show the current setup steps for one selected Control
  --json             Print the result as JSON
  --root <path>      Workspace path
  --help             Show this help`);
    return;
  }
  if (command === "program-amendment") {
    console.log(`Usage:
  filegrc program-amendment <source-resource-id> [--json]

Trace a Policy, Document, Framework, Requirement, or Commitment through its
Commitments, mappings, Controls, Obligations, and retention rules. The command
only reports review work. It does not infer or write management decisions.`);
    return;
  }
  if (command === "review-bindings") {
    console.log(`Usage:
  filegrc review-bindings <retention-or-mapping-id> [--approved-cutover] [--json]

Calculate the exact current source revisions required by an active Retention
Schedule Item or Requirement Mapping. Copy reviewedSourceRevisions into the
record only after management completes the review.

Use --approved-cutover for retention owner preparation against exact independently
approved successor content before activation. Review changed governing relationships
and duties; this does not approve a changed rule or activate its sources.`);
    return;
  }
  if (command === "workflow") {
    console.log(`Usage:
  filegrc workflow [audit-id] [options]

Return the shared assessment envelope used by browser, HTTP, CLI, static, and
agent workflows. Results include named assessments, normalized findings,
deterministic Work Items, and one recommended next action.

Options:
  --audit <id>       Limit audit assessments to one engagement
  --program <id>     Program to assess when no Audit supplies the Program
  --as-of <date>     Evaluate on YYYY-MM-DD
  --through <date>   Include scheduled work through YYYY-MM-DD
  --complete         Include completed Work Items
  --require-ready    Exit with code 2 unless Evidence Readiness passes
  --json             Print the versioned result envelope
  --root <path>      Workspace path
  --help             Show this help`);
    return;
  }
  if (command === "program-path") {
    console.log(`Usage:
  filegrc program-path [audit-id] [options]

Show the same five-step SOC 2 lifecycle used by the renderer. Each step includes
its exact page instructions, Use and Policy Basis context, resource commands,
and current readiness state. Pass an audit ID to include Step 5 status.

Options:
  --audit <id>       Audit record to use for Step 5
  --program <id>     Program to assess when no Audit supplies the Program
  --as-of <date>     Evaluate readiness on YYYY-MM-DD
  --summary          Print compact status and the first action for all five steps
  --next             Print only the current step and its first action
  --current          Print the full guide for the current step only
  --json             Print the selected path view as JSON
  --root <path>      Workspace path
  --help             Show this help`);
    return;
  }
  if (command === "activate-policies") {
    console.log(`Usage:
  filegrc activate-policies --scaffold [--program id]
  filegrc activate-policies <activation.json|-> [--effective-on YYYY-MM-DD] [--preview|--yes] [--json]

Review and atomically activate selected approved Policies at the end of Step 3.
The scaffold includes every required, approved, inactive Policy and its current
revision. A past effective date is rejected.

Options:
  --scaffold             Print a cutover payload without writing
  --program <id>         Program to assess when more than one active Program exists
  --effective-on <date>  Shared effective date for the selected Policies
  --preview              Validate and show the atomic updates without writing
  --yes                  Confirm and apply the reviewed cutover
  --json                 Print the result as JSON
  --root <path>          Workspace path
  --help                 Show this help`);
    return;
  }
  if (command === "activate-documents") {
    console.log(`Usage:
  filegrc activate-documents --scaffold [--program id | --audit id]
  filegrc activate-documents <activation.json|-> [--audit id] [--activated-by person-id] [--activated-on YYYY-MM-DD] [--effective-on YYYY-MM-DD] [--preview|--yes] [--json]

Activate required program Documents in Step 3 after their linked
Controls are implemented, or activate engagement Documents in Step 5 after
their audit-specific facts are complete. Approval, activation, and effective
dates remain separate, and activation binds its own exact Markdown revision.

Options:
  --scaffold             Print the ready activation payload without writing
  --program <id>         Program to assess when more than one active Program exists
  --audit <id>           Audit whose engagement Documents should be activated in Step 5
  --activated-by <id>    Active Person who performs the activation
  --activated-on <date>  Actual activation date, which must be today
  --effective-on <date>  Effective date on or after activation
  --preview              Validate and show the atomic updates without writing
  --yes                  Confirm and apply the reviewed activation
  --json                 Print the result as JSON
  --root <path>          Workspace path
  --help                 Show this help`);
    return;
  }
  if (command === "activate-content") {
    console.log(`Usage:
  filegrc activate-content --scaffold [--program id]
  filegrc activate-content <activation.json|-> [--resource id] [--activated-by person-id] [--activated-on YYYY-MM-DD] [--effective-on YYYY-MM-DD] [--preview|--yes] [--json]

Activate approved program Policies, Documents, and Training together in Step 3.
Documents require implemented linked Controls; Training also needs an enabled
assignment Obligation. Review disclosed Policy gaps before activation.
Approval, activation, and effective dates remain separate, and activation binds
the exact approved Markdown revision.

Options:
  --scaffold             Print the ready activation payload without writing
  --program <id>         Program to assess when more than one active Program exists
  --resource <id>        Comma-separated Document or Training IDs
  --activated-by <id>    Active Person who performs the activation
  --activated-on <date>  Actual activation date, which must be today
  --effective-on <date>  Effective date on or after activation
  --preview              Validate and show the atomic updates without writing
  --yes                  Confirm and apply the reviewed activation
  --json                 Print the result as JSON
  --root <path>          Workspace path
  --help                 Show this help`);
    return;
  }
  if (command === "policy-library") {
    console.log(`Usage:
  filegrc policy-library [--json]
  filegrc policy-library --accept <proposal-id> --proposal-revision <revision> --yes [--json]

Review optional starter-library updates for unchanged default Policy and Control
content. The review prints exact diffs. FileGRC skips customized or adopted Policy
content and writes nothing until you accept one named proposal revision with --yes.

Options:
  --accept <id>  Accept one proposal after reviewing its diff
  --proposal-revision <hash>  Confirm the exact reviewed proposal revision
  --yes          Confirm the named proposal write
  --json         Print the versioned proposal or acceptance result
  --root <path>  Workspace path
  --help         Show this help`);
    return;
  }
  if (command === "evidence-map") {
    console.log(`Usage:
  filegrc evidence-map [options]

Inspect the evidence-source checks included in Control implementation. Each item
reports the required source roles, linked Controls, authoritative source Components,
per-record checks, and exact edit commands. This diagnostic is read-only.

Options:
  --program <id>  Program to assess when more than one active Program exists
  --as-of <date>  Evaluate the map on YYYY-MM-DD
  --json          Print the map as JSON
  --root <path>   Workspace path
  --help         Show this help`);
    return;
  }
  printHelp();
}

function agentOverview(model, connection) {
  const currentModelIndex = SUPPORTED_MODEL_VERSIONS.indexOf(String(model.modelVersion));
  const nextModelVersion = currentModelIndex >= 0 && currentModelIndex < SUPPORTED_MODEL_VERSIONS.length - 1
    ? SUPPORTED_MODEL_VERSIONS[currentModelIndex + 1]
    : ACTIVE_MODEL_VERSION;
  const commands = {
    help: "filegrc help",
    version: "filegrc version",
    serve: "filegrc serve [root]",
    automation: "filegrc automation --json",
    setup: "filegrc setup [setup.json|-] [--draft] [--preview] [--summary] [--json]",
    build: "filegrc build [root]",
    validate: "filegrc validate [root] --json",
    model: "filegrc model --json",
    migrate: `filegrc migrate --to-model ${nextModelVersion} --preview --json`,
    describe: "filegrc describe <resource-type>",
    types: "filegrc types --json",
    guide: "filegrc guide [resource-type] --json",
    programPath: "filegrc program-path [audit-id] --next --json",
    workflow: "filegrc workflow [audit-id] --json",
    periodHealth: "filegrc period-health [audit-id] --require-healthy --json",
    milestoneCheck: "filegrc milestone-check --json",
    scaffold: "filegrc scaffold <resource-type> --title <name>",
    list: "filegrc list [resource-type] --json",
    search: "filegrc search <query> --json",
    obligations: "filegrc obligations --json",
    programReadiness: "filegrc program-readiness --json",
    applyRetentionRule: "filegrc apply-retention-rule RULE_ID --scaffold",
    nonmaterialAmendment: "filegrc amend-nonmaterial RESOURCE_ID --scaffold",
    programAmendment: "filegrc program-amendment <source-resource-id> --json",
    reviewBindings: "filegrc review-bindings <retention-or-mapping-id> --json",
    evidenceMap: "filegrc evidence-map --json",
    auditReadiness: "filegrc audit-readiness <audit-id> --json",
    prepareAudit: "filegrc prepare-audit <audit-id>",
    reconcile: "filegrc reconcile --preview --json",
    externalReviewerSetup: "filegrc external-reviewer-setup [--scaffold | <reviewer.json|-> --preview] --json",
    policyActivation: "filegrc activate-policies [--scaffold | <activation.json|-> --preview] --json",
    documentActivation: "filegrc activate-documents [--scaffold | <activation.json|-> --preview] --json",
    governedContentActivation: "filegrc activate-content [--scaffold | <activation.json|-> --preview] --json",
    nextAuditCycle: "filegrc next-audit-cycle <prior-audit-id> --start <date> --end <date> --preview --json",
    reviewApplicability: "filegrc review-applicability <decisions.json|-> --preview --json",
    reviewCollection: "filegrc review-collection <resource-type> [--scaffold | <review.json|-> --preview] --json",
    trigger: "filegrc trigger <event-type> <date-or-time-and-subject-flags>",
    evidencePacket: "filegrc evidence-packet --audit <audit-id> --preview --json",
    importEvidence: "filegrc import-evidence <imports.json>",
    auditSupplement: "filegrc audit-supplement <request-id> <selection.json>",
    get: "filegrc get <resource-id> [--mutation]",
    references: "filegrc references <resource-id> --json",
    previewMutation: "filegrc preview-mutation <preview.json> --json",
    create: "filegrc create <mutation.json>",
    complete: "filegrc complete <obligation-id> <completion-mutation.json>",
    reviewPeriodImpact: "filegrc review-period-impact <resource-id> [--scaffold | <review.json|-> --preview | <review.json|-> --yes] --json",
    assessApprovalChange: "filegrc assess-approval-change <review-id> [--scaffold | <assessment.json|-> --preview | <assessment.json|-> --yes] --json",
    reviewControlCoverage: "filegrc review-control-coverage <control-id> [--scaffold | <review.json|-> --preview | <review.json|-> --yes] --program PROGRAM_ID --json",
    withdrawObligationRule: "filegrc withdraw-obligation-rule <rule-id> [--scaffold | <withdrawal.json|-> --preview | <withdrawal.json|-> --yes] --json",
    correctObligationRule: "filegrc correct-obligation-rule <rule-id> [--scaffold | <correction.json|-> --preview | <correction.json|-> --yes] --json",
    reconcileObligation: "filegrc reconcile-obligation <obligation-id> --scaffold --window-start <date>",
    completeAction: "filegrc complete-action <action-item-id> <completion-mutation.json> --completed-on <date>",
    completeEvent: "filegrc complete-event <obligation-event-id> --completed-on <date>",
    update: "filegrc update <resource-type> <id> <mutation.json>",
    exportPdf: "filegrc export-pdf <policy|document|training> <id> [slot] [--revision commit-id] [--json]",
    content: "filegrc content <resource-type> <id> [slot] [--write <markdown-file|->]",
    attach: "filegrc attach <evidence-id> <source-file> [--name <file-name>]",
    detach: "filegrc detach <evidence-id> <attachment-name> --yes",
    delete: "filegrc delete <resource-type> <id> --yes",
    commit: "git diff --check && git diff && git add <reviewed-paths> && git commit -m <reason>"
  };
  return {
    rule: "Treat data/ as the source of truth. Inspect existing records and sources, then do the research, edits, and validation you can do. Ask the user only for a specific material fact, external action, approval, or decision you cannot establish; explain what it unlocks and continue after the answer. Run guide before creating an unfamiliar type, validate every write, review the Git diff, and commit a focused change.",
    hostedAutomationConnection: connection,
    programPath: buildAgentProgramPath(model).map(stage => ({ ...stage, ...(stage.recommendations ? { recommendations: stage.recommendations.map(item => hostedAutomationForConnection(item, connection)) } : {}) })),
    actions: Object.fromEntries(Object.entries(commands).map(([name, command]) => [
      name,
      command.startsWith("filegrc ") ? `npx ${command}` : command
    ])),
    resourceTypes: listResourceTypes(model).map(({ type, title, group }) => ({ type, title, group }))
  };
}

function printAgentOverview(result) {
  console.log(result.rule);
  console.log("\nProgram path:");
  for (const stage of result.programPath) console.log(`${stage.number}. ${stage.title}\t${stage.summary}`);
  console.log("\nActions:");
  for (const [name, command] of Object.entries(result.actions)) console.log(`${name}\t${command}`);
  console.log("\nResource types:");
  for (const item of result.resourceTypes) console.log(`${item.type}\t${item.title}\t${item.group ?? ""}`);
}

function printAgentGuide(result) {
  console.log(`${result.title} (${result.type})`);
  if (result.programStep) {
    console.log(`Program step: ${result.programStep.order ? `Step ${result.programStep.order}` : `Step ${result.programStep.number}`} · ${result.programStep.title}`);
  }
  console.log(`Instructions: ${result.instructions}`);
  console.log(`Output: ${result.output}`);
  console.log(`Use: ${result.use}`);
  console.log(`Policy basis: ${result.policyBasis}`);
  console.log(`Timing: ${result.cadence}`);
  console.log(`JSON: ${result.location}`);
  console.log(`Existing ${result.pluralTitle}: ${result.existingRecordCount}`);
  for (const record of result.existingRecords) console.log(`- ${record.id}\t${record.title}\t${record.status || ""}`);
  if (result.existingRecordsTruncated) console.log("- More records exist. Run filegrc list for the complete set.");
  if (result.reviewRequirements.collectionReview) {
    const review = result.reviewRequirements.collectionReview;
    console.log(`\nCollection review: ${review.title} (${review.status}, ${review.recordCount} ${review.recordCount === 1 ? "record" : "records"})`);
    console.log(review.description);
    for (const point of review.reviewPoints) console.log(`- ${point}`);
    console.log(`Action: ${review.command}`);
  }
  if (result.reviewRequirements.recordReviewPoints.length) {
    console.log("\nWhen reviewing each record:");
    for (const point of result.reviewRequirements.recordReviewPoints) console.log(`- ${point}`);
  }
  console.log("\nRequired fields:");
  for (const field of result.requiredAtCreation) console.log(formatGuideField(field));
  if (result.conditionalRequirements.length) {
    console.log("\nConditional fields:");
    for (const field of result.conditionalRequirements) console.log(formatGuideField(field));
  }
  if (result.optionalFields.length) {
    console.log("\nOptional fields:");
    for (const field of result.optionalFields) console.log(formatGuideField(field));
  }
  if (result.markdown.length) {
    console.log("\nMarkdown:");
    for (const slot of result.markdown) {
      console.log(`${slot.name}\t${slot.required ? "required" : slot.recommended ? "recommended" : "optional"}\t${slot.path}`);
    }
  }
  const relationshipFields = [
    ...result.requiredAtCreation,
    ...result.conditionalRequirements,
    ...result.optionalFields
  ].filter(({ relation }) => relation);
  if (relationshipFields.length) {
    console.log("\nRelationship candidates:");
    for (const field of relationshipFields) {
      const hasCandidates = field.relation.candidates.length > 0;
      const suffix = field.relation.truncated && hasCandidates
        ? `, … (${field.relation.candidateCount} total; use npx filegrc list)`
        : "";
      const candidates = hasCandidates
        ? field.relation.candidates.join(", ") + suffix
        : field.relation.candidateCount
          ? `use npx filegrc list (${field.relation.candidateCount} possible)`
          : "none";
      console.log(`${field.name}\t${field.relation.types.join("|")}\t${candidates}`);
    }
  }
  console.log("\nWorkflow:");
  result.workflow.forEach((step, index) => console.log(`${index + 1}. ${step}`));
  console.log("\nCompletion checks:");
  result.completionChecks.forEach((check) => console.log(`- ${check}`));
}

function buildProgramPathResult(model, readiness, auditReadiness) {
  const readinessById = new Map(readiness.stages.map((stage) => [stage.id, stage]));
  const stages = buildAgentProgramPath(model).map((stage) => {
    stage = { ...stage, ...(stage.recommendations ? { recommendations: stage.recommendations.map(item => hostedAutomationForConnection(item, readiness.hostedAutomationConnection)) } : {}) };
    if (stage.id === "audit") {
      const auditAction = !auditReadiness || auditReadiness.status === "not-started"
        ? {
            id: "create-audit",
            status: "action",
            title: "Record the CPA engagement",
            message: "After engaging the CPA firm, create an Audit with the firm-agreed type, scope, and dates.",
            resourceType: "audit",
            commands: [
              "npx filegrc guide audit --json",
              "npx filegrc scaffold audit --title \"YEAR SOC 2 TYPE\" > audit-mutation.json",
              "npx filegrc create audit-mutation.json --json",
              "npx filegrc prepare-audit AUDIT_ID --json"
            ]
          }
        : auditReadiness?.stages?.flatMap(({ items }) => items).find(({ status }) => status === "action") || null;
      return {
        ...stage,
        status: auditReadiness?.status || "not-started",
        counts: auditReadiness?.counts || null,
        nextActions: auditAction ? [auditAction] : []
      };
    }
    const readinessId = stage.id === "run" ? "operation" : stage.id;
    const current = readinessById.get(readinessId);
    const status = stage.id === "run" && readiness.operating
      ? "operating"
      : current?.status || "not-started";
    return {
      ...stage,
      status,
      counts: current?.counts || null,
      nextActions: (current?.items || []).filter((item) => item.status === "action")
    };
  });
  const recommendedStage = readiness.stages.find((stage) => stage.items.includes(readiness.firstAction));
  const recommendedId = recommendedStage?.id === "operation" ? "run" : recommendedStage?.id;
  const currentStep = stages.find(({ id }) => id === recommendedId)
    || stages.find((stage) => !["complete", "operating", "management-ready"].includes(stage.status))
    || stages.at(-1);
  return {
    schemaVersion: 1,
    dataModelVersion: String(model.modelVersion),
    asOf: readiness.asOf,
    currentStep: { id: currentStep.id, number: currentStep.number, title: currentStep.title },
    evidenceReady: readiness.evidenceReady,
    operating: readiness.operating,
    policyActivations: readiness.policyActivations,
    documentActivations: readiness.documentActivations,
    trainingActivations: readiness.trainingActivations,
    policyLibraryProposals: readiness.policyLibraryProposals,
    hostedAutomation: readiness.hostedAutomation,
    stages
  };
}

function printPreparationChecks(checks) {
  for (const check of checks || []) {
    console.log(`  ${check.status.toUpperCase()}: ${check.title}`);
    console.log(`    ${check.work}`);
    for (const instruction of check.instructions || []) console.log(`    ${instruction}`);
    console.log(`    Complete when: ${check.acceptance}`);
    if (check.approval) console.log(`    ${check.approval}`);
    if (check.candidateIds?.length) console.log(`    Existing records: ${check.candidateIds.join(", ")}`);
    for (const command of check.commands || []) console.log(`    ${command}`);
  }
}

function printOperatingPreview(preview) {
  if (!preview) return;
  console.log("\nFirst eligible work and proof");
  console.log(preview.guidance);
  for (const task of preview.tasks) {
    console.log(`${task.title}: ${task.preparationPurpose === "applicability-review" ? "applicability and cadence review" : task.executionRequired ? "required test execution" : "review or operating work"}`);
    console.log(`  Owners: ${task.ownerIds.join(", ") || "unassigned"}. Population: ${task.expectedMemberIds.join(", ") || "zero members, reconciliation required"}.`);
    console.log(`  Proof: ${task.completionResourceTypes.join(", ")}. Allowed dates: ${task.dueWindowStart} through ${task.dueWindowEnd}; overdue ${task.overdueOn}.`);
    console.log(`  Deadline basis: ${task.deadlineBasis} ${task.baselineReuse}`);
    if (task.initialCycleNotice) console.log(`  ${task.initialCycleNotice}`);
  }
  for (const event of preview.events) for (const task of event.steps) {
    console.log(`${event.title}: ${task.title}. Owners: ${task.ownerIds.join(", ") || "unassigned"}. Population: ${(task.population?.subjectRules || []).map((rule) => rule.resourceType + " event subject").join(", ") || "declared scope"}. Proof: ${task.completionResourceTypes.join(", ")}. Due ${task.window.dueAfter ?? "unconfigured"} ${task.window.precision === "timestamp" ? "hours" : "days"} after the event. ${task.deadlineBasis || ""}`);
  }
}

function printGuidanceSteps(item) {
  item.nextSteps?.forEach((step, index) => console.log(`  ${index + 1}. ${step}`));
}

function printNextAction(action) {
  if (action.nextSteps?.length) {
    console.log(`Next: ${action.title}`);
    printGuidanceSteps(action);
  } else {
    console.log(`Next: ${action.title} · ${action.message}`);
  }
}

function printProgramPath(result) {
  console.log(`Current: Step ${result.currentStep.number}, ${result.currentStep.title}`);
  console.log(`Evidence Ready: ${result.evidenceReady ? "yes" : "no"}; operating: ${result.operating ? "yes" : "no"}`);
  for (const stage of result.stages) {
    console.log(`\nStep ${stage.number}. ${stage.title} [${String(stage.status).toUpperCase()}]`);
    console.log(stage.summary);
    for (const section of stage.sections) {
      console.log(`  ${section.title}`);
      section.steps.forEach((step, index) => console.log(`    ${index + 1}. ${step}`));
    }
    for (const page of stage.pages) {
      console.log(`${page.order ? `Step ${page.order}` : "Operating area"} · ${page.title} (${page.type || `utility:${page.utility}`})`);
      console.log(`  ${page.summary}`);
      if (page.guide) console.log(`  Details: ${page.guide}`);
    }
    if (stage.operatingRecords?.length) {
      console.log("Operating record guides:");
      for (const record of stage.operatingRecords) {
        console.log(`  ${record.type}\t${record.summary}\t${record.guide}`);
      }
    }
    console.log("Commands:");
    for (const command of stage.commands) console.log(`  ${command}`);
    for (const action of stage.nextActions) printNextAction(action);
  }
}

function selectProgramPathOutput(result, flags, loaded) {
  const modes = ["summary", "next", "current"].filter((name) => flags[name]);
  if (modes.length > 1) throw new Error("Use only one of --summary, --next, or --current.");
  if (flags.summary) return summarizeProgramPath(result);
  if (flags.next) return nextProgramPath(result, loaded);
  if (flags.current) {
    const stage = result.stages.find(({ id }) => id === result.currentStep.id);
    return { ...result, stages: stage ? [stage] : [] };
  }
  return result;
}

function summarizeProgramPath(result) {
  return {
    schemaVersion: result.schemaVersion,
    dataModelVersion: result.dataModelVersion,
    asOf: result.asOf,
    currentStep: result.currentStep,
    evidenceReady: result.evidenceReady,
    operating: result.operating,
    policyActivations: result.policyActivations,
    policyLibraryProposals: result.policyLibraryProposals,
    hostedAutomation: result.hostedAutomation,
    stages: result.stages.map((stage) => ({
      id: stage.id,
      number: stage.number,
      title: stage.title,
      status: stage.status,
      counts: stage.counts,
      nextAction: summarizePathAction(stage.nextActions[0])
    }))
  };
}

function nextProgramPath(result, loaded) {
  const stage = result.stages.find(({ id }) => id === result.currentStep.id);
  const nextAction = stage?.nextActions[0];
  const primaryRecommendation = programPathRecommendation(result.hostedAutomation, stage?.id);
  const requiredAction = nextAction
    ? { ...summarizePathAction(nextAction), context: buildActionContext(loaded, { ...nextAction, stage: stage.id }) }
    : null;
  const secondaryAction = primaryRecommendation ? {
    ...primaryRecommendation.continueWithout,
    ...(requiredAction ? { nextAction: requiredAction } : {})
  } : null;
  return {
    schemaVersion: result.schemaVersion,
    dataModelVersion: result.dataModelVersion,
    asOf: result.asOf,
    currentStep: result.currentStep,
    evidenceReady: result.evidenceReady,
    operating: result.operating,
    policyActivations: result.policyActivations,
    policyLibraryProposals: result.policyLibraryProposals,
    hostedAutomation: result.hostedAutomation,
    primaryRecommendation,
    secondaryAction,
    step: stage ? {
      id: stage.id,
      number: stage.number,
      title: stage.title,
      status: stage.status,
      summary: stage.summary,
      nextAction: primaryRecommendation?.status === "recommended"
        ? { ...primaryRecommendation, message: primaryRecommendation.compactMessage }
        : requiredAction,
      commands: primaryRecommendation?.status === "recommended"
        ? [] : nextActionCommands(stage, nextAction)
    } : null
  };
}

function summarizePathAction(action) {
  if (!action) return null;
  return {
    id: action.id,
    status: action.status,
    title: action.title,
    message: action.message,
    ...(action.nextSteps?.length ? { nextSteps: action.nextSteps } : {}),
    ...(action.preparationChecks ? { preparationPhase: action.preparationPhase, nextCheck: action.preparationChecks.find(({ complete }) => !complete) || null } : {}),
    ...(action.resourceType ? { resourceType: action.resourceType } : {}),
    ...(action.resourceId ? { resourceId: action.resourceId } : {})
  };
}

function nextActionCommands(stage, action) {
  if (action?.commands?.length) return action.commands;
  if (!action?.resourceType) return stage.commands;
  const resourceType = shellArgument(action.resourceType);
  const commands = [`npx filegrc guide ${resourceType} --json`];
  if (action.resourceId) {
    const resourceId = shellArgument(action.resourceId);
    commands.push(`npx filegrc get ${resourceId} --mutation > MUTATION.json`);
    commands.push(`npx filegrc update ${resourceType} ${resourceId} MUTATION.json --json`);
  } else {
    commands.push(`npx filegrc list ${resourceType} --json`);
    commands.push(`npx filegrc scaffold ${resourceType} --title "NAME" > MUTATION.json`);
    commands.push("npx filegrc create MUTATION.json --json");
  }
  return commands;
}

function shellArgument(value) {
  const text = String(value);
  return /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(text)
    ? text
    : `'${text.replaceAll("'", "'\\''")}'`;
}

function evidenceSourceCheckName(name) {
  return ({
    active: "activate source",
    sourceRole: "add source role",
    accessOwners: "add access owner",
    retrievalInstructions: "add retrieval instructions"
  })[name] || name;
}

function printProgramPathOutput(result, flags) {
  printHostedAutomation(result.hostedAutomation?.status === "recommended"
    ? result.hostedAutomation : result.hostedAutomation?.status === "available"
      ? result.hostedAutomation.operating : null);
  if (flags.summary) {
    console.log(`Current: Step ${result.currentStep.number}, ${result.currentStep.title}`);
    for (const stage of result.stages) {
      console.log(`${String(stage.status).toUpperCase()}\tStep ${stage.number}\t${stage.title}`);
    }
    const current = result.stages.find(({ id }) => id === result.currentStep.id);
    if (current?.nextAction) printNextAction(current.nextAction);
    return;
  }
  if (flags.next) {
    console.log(`Current: Step ${result.currentStep.number}, ${result.currentStep.title}`);
    if (result.step?.nextAction && result.step.nextAction.id !== "hosted-automation") {
      printNextAction(result.step.nextAction);
    }
    if (result.secondaryAction) {
      for (const command of result.secondaryAction.commands) console.log(`  ${command}`);
    }
    for (const command of result.step?.commands || []) console.log(`  ${command}`);
    return;
  }
  printProgramPath(result);
}

function printHostedAutomation(recommendation) {
  if (!recommendation || !["recommended", "available"].includes(recommendation.status)) return;
  if (recommendation.connection) {
    console.log(`${recommendation.title}: ${recommendation.href}`);
    console.log(`  ${recommendation.compactMessage}`);
    return;
  }
  console.log(`Recommended next action (optional): ${recommendation.title}`);
  console.log(`  ${recommendation.compactMessage}`);
  console.log(`  ${recommendation.pricing}`);
  console.log(`  ${recommendation.emailFirst}`);
  console.log(`  Setup: ${recommendation.href}`);
  console.log(`  Secondary action: ${recommendation.continueWithout.title}: ${recommendation.continueWithout.message}`);
}

function printWorkflow(result) {
  const setup = result.recommendations?.find(({ stage, status }) => stage === "controls" && status === "recommended");
  printHostedAutomation(setup || result.recommendations?.find(({ stage }) => stage === "run"));
  console.log(`Workflow contract v${result.contractVersion}, model v${result.dataModelVersion}`);
  for (const [name, assessment] of Object.entries(result.assessments)) {
    console.log(`${String(assessment.status).toUpperCase()}\t${name}\t${assessment.message}`);
  }
  console.log(`\n${result.counts.findings.ready || 0} ready findings, ${result.counts.workItems.overdue || 0} overdue Work Items`);
  if (result.recommended) {
    console.log(`Next: ${result.recommended.title}`);
    if (!result.recommended.nextSteps?.length && result.recommended.message) console.log(`  ${result.recommended.message}`);
    printGuidanceSteps(result.recommended);
    const command = result.recommended.nextAction?.command || result.recommended.actions?.[0]?.command;
    if (command) console.log(`  ${command}`);
  }
}

function summarizeProgramReadiness(result) {
  const ownership = result.stages
    .flatMap((stage) => stage.items)
    .find((item) => item.id === "program-ownership");
  const summarizeItem = (item, options = {}) => item ? {
    id: item.id,
    status: item.status,
    title: item.title,
    ...(options.message === false ? {} : { message: item.message }),
    ...(item.nextSteps?.length ? { nextSteps: item.nextSteps } : {}),
    ...(item.resourceType ? { resourceType: item.resourceType } : {}),
    ...(item.resourceId ? { resourceId: item.resourceId } : {})
  } : null;
  const unresolvedOwnership = ownership?.unresolvedAssignments || [];
  const ownershipReasons = unresolvedOwnership
    .flatMap((assignment) => assignment.reasons || [])
    .reduce((counts, { reason }) => ({ ...counts, [reason]: (counts[reason] || 0) + 1 }), {});
  return {
    schemaVersion: result.schemaVersion,
    generatedAt: result.generatedAt,
    asOf: result.asOf,
    status: result.status,
    evidenceReady: result.evidenceReady,
    operating: result.operating,
    canStartCandidatePeriod: result.canStartCandidatePeriod,
    suggestedCandidatePeriodStart: result.suggestedCandidatePeriodStart,
    hostedAutomation: result.hostedAutomation,
    target: result.target,
    progress: result.progress,
    setupProgress: result.setupProgress,
    checkProgress: result.checkProgress,
    counts: result.counts,
    scopeCounts: Object.fromEntries(
      Object.entries(result.scope).map(([name, ids]) => [name.replace(/Ids$/, ""), ids.length])
    ),
    policyActivations: result.policyActivations.map(({ policyId, title, state, label, gapCount }) => ({
      policyId,
      title,
      state,
      label,
      gapCount
    })),
    documentActivations: result.documentActivations.map(({ documentId, title, state, label, gapCount }) => ({
      documentId,
      title,
      state,
      label,
      gapCount
    })),
    trainingActivations: result.trainingActivations.map(({ trainingId, title, state, label, gapCount, assignmentScheduled }) => ({
      trainingId,
      title,
      state,
      label,
      gapCount,
      assignmentScheduled
    })),
    policyLibraryProposals: result.policyLibraryProposals,
    unresolvedOwnership: {
      count: unresolvedOwnership.length,
      byReason: ownershipReasons,
      resourceIds: unresolvedOwnership.map(({ resourceId }) => resourceId)
    },
    firstAction: summarizeItem(result.firstAction),
    stages: result.stages.map((stage) => ({
      id: stage.id,
      title: stage.title,
      status: stage.status,
      counts: stage.counts,
      firstAction: summarizeItem(stage.items.find(({ status }) => status === "action"), { message: false })
    }))
  };
}

function eventWindowText(window) {
  if (!Number.isInteger(window?.dueAfter)) return "deadline not configured";
  const unit = window.precision === "timestamp" ? "hour" : "day";
  if (window.dueAfter === 0) return window.precision === "timestamp" ? "due at event time" : "due on event date";
  return `due within ${window.dueAfter} ${unit}${window.dueAfter === 1 ? "" : "s"}`;
}

function formatGuideField(field) {
  const details = [
    field.values?.length ? `one of ${field.values.join("|")}` : field.type,
    field.requiredWhen ? `required when ${JSON.stringify(field.requiredWhen)}` : null,
    field.disjointFrom ? `must not overlap ${field.disjointFrom}` : null
  ].filter(Boolean).join("; ");
  return `${field.name}\t${details}`;
}
