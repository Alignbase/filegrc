import { loadModel } from "../model/index.js";
import assert from "node:assert/strict";
import { access, mkdir, mkdtemp, readFile, symlink, writeFile } from "node:fs/promises";
import { createServer, request } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import vm from "node:vm";
import { runCli } from "../src/cli.js";
import { buildWorkspace, PROGRAM_PATH, renderMarkdown, RESOURCE_INSTRUCTIONS, RESOURCE_OUTPUTS, RESOURCE_PAGE_SUMMARIES, serveWorkspace } from "../src/index.js";
import { APP_SCRIPT, APP_STYLES, dashboardProgramReadiness, pageActionIdentity, renderIndex, resolveWorkflowDestination, workflowHrefBelongsToPage } from "../src/web.js";
import { executeCli, makeWorkspace, writeJson } from "./helpers.js";

const DEV_SCRIPT = await readFile(new URL("../../../scripts/dev.mjs", import.meta.url), "utf8");
const execute = (executable, args) => executeCli(runCli, executable, args);
const CLI = fileURLToPath(new URL("../bin/filegrc.js", import.meta.url));

test("historical records do not make optional setup or audit pages complete", () => {
  const source = APP_SCRIPT.slice(
    APP_SCRIPT.indexOf("function derivedStagePageState"),
    APP_SCRIPT.indexOf("function stagePageItems")
  );
  const records = [
    { type: "document", status: "active", workflowScope: "program" },
    { type: "document", status: "retired", workflowScope: "engagement" },
    { type: "requirement-mapping", status: "retired" }
  ];
  const context = {
    state: { workflow: { assessments: { auditReadiness: { status: "in-progress" } } } },
    stagePageItems: () => [],
    stagePageActionItems: () => [],
    collectionReviewVisible: () => false,
    resourcesOfType: (type) => records.filter((record) => record.type === type).map((record) => ({ record })),
    auditSpecificDocument: (record) => record.workflowScope === "engagement"
  };
  const derive = vm.runInNewContext(`${source}\nderivedStagePageState`, context);
  const mapping = derive({ id: "scope" }, { type: "requirement-mapping", href: "#/resources/requirement-mapping" });
  const auditDocuments = () => derive({ id: "audit" }, { type: "document", href: "#/resources/document?documentScope=audit" });
  assert.equal(mapping.complete, false);
  assert.equal(mapping.countsTowardProgress, false);
  assert.equal(auditDocuments().countsTowardProgress, false);
  records[1].status = "active";
  assert.equal(auditDocuments().complete, true);
});

test("Step 3 review action follows the CLI prerequisites and lists each implementation blocker", () => {
  const panelSource = APP_SCRIPT.slice(APP_SCRIPT.indexOf("function collectionReviewPanel"), APP_SCRIPT.indexOf("function retentionScheduleApprovalBlocker"));
  const context = {
    state: {
      readOnly: false,
      programReadiness: { controlReviewReady: false },
      collectionReviews: { control: {
        status: "review-required", recordCount: 1, message: "Review Controls.",
        configuration: { title: "Controls", description: "Review the implemented Controls.", reviewPoints: [] }
      } },
      resources: [], model: { resources: { control: { title: "Control" } } }
    },
    modelSupports: () => false,
    collectionReviewVisible: () => true,
    collectionNeedsFirstRecord: () => false,
    esc: String,
    properCase: String,
    formatCalendarDate: String
  };
  const panel = vm.runInNewContext(panelSource + '\ncollectionReviewPanel("control", true)', context);
  assert.match(panel, /Complete the Control implementation checks listed in Step 3/);
  assert.match(panel, /button[^>]*disabled/);
  assert.doesNotMatch(panel, /data-review-collection="control"/);

  const finishSource = APP_SCRIPT.slice(APP_SCRIPT.indexOf("function renderFinishStepThree"), APP_SCRIPT.indexOf("function collectionNeedsFirstRecord"));
  const prerequisites = [
    { id: "control-one", status: "action", title: "Access Control", message: "Fix access.", nextSteps: ["Set the owner.", "Check live access."], resourceType: "control", resourceId: "one" },
    { id: "source-family-one", status: "action", title: "Access evidence", message: "Add an authoritative source." }
  ];
  context.state.programReadiness = {
    controlReviewReady: false,
    controlReviewPrerequisiteIds: prerequisites.map(({ id }) => id),
    stages: [{ id: "controls", items: [...prerequisites, { id: "collection-review-control", status: "action" }] }]
  };
  Object.assign(context, {
    workflowItemHref: (item) => item.resourceId ? "#/resource/control/" + item.resourceId : null,
    pluralize: (word, count) => count === 1 ? word : word + "s",
    collectionReviewPanel: () => panel,
    renderHostedAutomation: () => "",
    renderProgramActivation: () => "Activation"
  });
  const finish = vm.runInNewContext(finishSource + "\nrenderFinishStepThree", context);
  const blocked = finish();
  assert.match(blocked, /Access Control/);
  assert.match(blocked, /Set the owner\. Check live access\./);
  assert.match(blocked, /Access evidence/);
  assert.match(blocked, /Add an authoritative source/);
  assert.doesNotMatch(blocked, /Review and confirm/);
  context.state.programReadiness.controlReviewReady = true;
  prerequisites.forEach((item) => { item.status = "complete"; });
  assert.match(finish(), /Review and confirm/);
  context.state.collectionReviews.control.complete = true;
  context.state.programReadiness.stages[0].items.push({ id: "training-training-one", status: "blocked" });
  assert.match(finish(), /Activation/);
  assert.doesNotMatch(finish(), /Step 3 complete/);
});

test("Step 3 pages count missing work schedules and evidence sources, while labeling proposed Obligations separately", () => {
  const source = APP_SCRIPT.slice(APP_SCRIPT.indexOf("function stagePageItems"), APP_SCRIPT.indexOf("function workflowUiStage"));
  const control = { id: "control-one", status: "action", title: "Access Control", resourceId: "one", checks: { workQueue: false } };
  const state = {
    programReadiness: { scope: { controlIds: ["one"] }, stages: [{ id: "controls", items: [control, { id: "source-family-one", status: "action" }] }] },
    resources: [
      { record: { id: "obligation-one", type: "obligation", status: "proposed", controlIds: ["one"] } },
      { record: { id: "obligation-other-program", type: "obligation", status: "proposed", controlIds: ["other-program-control"] } }
    ],
    workflow: { findings: [
      { key: "record.obligation.obligation-one.finalize", stage: "controls", subject: { type: "obligation", id: "obligation-one" } },
      { key: "record.obligation.obligation-other-program.finalize", stage: "controls", subject: { type: "obligation", id: "obligation-other-program" } }
    ] }
  };
  const { stagePageItems, stepThreeObligationProposals } = vm.runInNewContext(source + "\n({ stagePageItems, stepThreeObligationProposals })", { state });
  const blockers = stagePageItems({ id: "controls" }, { type: "obligation" });
  assert.equal(blockers.length, 1);
  assert.match(blockers[0].title, /Access Control/);
  assert.match(blockers[0].message, /enable a rule/);
  assert.equal(stepThreeObligationProposals().length, 1);
  control.checks.workQueue = true;
  assert.equal(stagePageItems({ id: "controls" }, { type: "obligation" }).length, 0);

  const deriveSource = APP_SCRIPT.slice(APP_SCRIPT.indexOf("function derivedStagePageState"), APP_SCRIPT.indexOf("function stagePageItems"));
  const derive = vm.runInNewContext(deriveSource + "\nderivedStagePageState", {
    state,
    stagePageItems: () => [], stagePageActionItems: () => [],
    collectionReviewVisible: () => true,
    resourcesOfType: () => [{ record: { status: "proposed" } }],
    pluralize: (word, count) => count === 1 ? word : word + "s"
  });
  assert.equal(derive({ id: "controls" }, { type: "obligation" }).label, "Ready");
  assert.equal(derive({ id: "controls" }, { utility: "evidence-sources" }).label, "1 source needs work");
  state.collectionReviews = { "complementary-control": { status: "current" } };
  assert.equal(derive({ id: "controls" }, { type: "complementary-control" }).label, "Reviewed");

  const cardSource = APP_SCRIPT.slice(APP_SCRIPT.indexOf("function stagePageCard"), APP_SCRIPT.indexOf("function stageProgress"));
  const card = vm.runInNewContext(cardSource + '\nstagePageCard({ id: "controls", number: 3 }, { type: "obligation", label: "Obligations", href: "#/resources/obligation" }, 3)', {
    stagePageSummary: () => "Review schedules.", derivedStagePageState: () => ({ complete: true, label: "Ready" }),
    stagePageActionItems: () => [], stepThreeObligationProposals: () => Array(8).fill({}),
    pluralize: (word, count) => count === 1 ? word : word + "s", esc: String
  });
  assert.match(card, /8 proposed schedules to review/);
  assert.doesNotMatch(card, /items need work/);
});

test("direct Commitment and Program pages load review status before rendering", () => {
  const source = APP_SCRIPT.slice(
    APP_SCRIPT.indexOf("function blockingStateSections"),
    APP_SCRIPT.indexOf("function renderStateLoading")
  );
  const context = { state: { model: { collectionReviews: {} } } };
  const commitment = vm.runInNewContext(source + '\nblockingStateSections({ name: "list", type: "commitment" })', context);
  const program = vm.runInNewContext(source + '\nblockingStateSections({ name: "detail", type: "program" })', context);
  const requirementDetail = vm.runInNewContext(source + '\nblockingStateSections({ name: "detail", type: "requirement" })', context);
  assert.deepEqual([...commitment], ["program"]);
  assert.deepEqual([...program], ["program"]);
  assert.deepEqual([...requirementDetail], ["program"]);
});

test("Program detail labels stale applicability separately and links to reconfirmation", () => {
  const source = APP_SCRIPT.slice(
    APP_SCRIPT.indexOf("function formatValue"),
    APP_SCRIPT.indexOf("function formatObjectArray")
  );
  const state = {
    applicabilityReviewStatuses: { one: "current", two: "stale", three: "missing" },
    resources: ["one", "two", "three"].map((id) => ({ record: { id, type: "requirement", frameworkId: "framework-one" } }))
  };
  const context = {
    state,
    activeProgram: () => ({ frameworkIds: ["framework-one"] }),
    fieldDefinition: () => ({}),
    esc: (value) => String(value)
  };
  const output = vm.runInNewContext(source + '\nformatValue([{ requirementId: "one" }, { requirementId: "two" }], "requirementApplicability", "program")', context);
  assert.match(output, /1 reviewed · 1 stale · 1 to review/);
  assert.match(output, /#\/resources\/requirement\?review=1/);
  const empty = vm.runInNewContext(source + '\nformatValue([], "requirementApplicability", "program")', context);
  assert.match(empty, /1 reviewed · 1 stale · 1 to review/);
  const otherProgram = vm.runInNewContext(source + '\nformatValue([], "requirementApplicability", "program", false, { id: "program-other", frameworkIds: ["framework-one"] })', context);
  assert.match(otherProgram, /Select this Program to review applicability/);
  const detailSource = APP_SCRIPT.slice(APP_SCRIPT.indexOf("function renderDetail"), APP_SCRIPT.indexOf("function recordNarrative"));
  assert.match(detailSource, /!Object\.hasOwn\(entry\.record, "requirementApplicability"\)/);
});

function renderCollectionReviewPanel(assessment) {
  const start = APP_SCRIPT.indexOf("function collectionReviewPanel");
  const end = APP_SCRIPT.indexOf("function resourceCreationAllowed");
  const source = APP_SCRIPT.slice(start, end) + '\ncollectionReviewPanel("framework");';
  return vm.runInNewContext(source, {
    state: {
      collectionReviews: { framework: assessment },
      model: { resources: { framework: { title: "Framework" } } },
      resources: [{ record: { id: "person-security-owner", title: "Security Owner With A Deliberately Long Name" } }],
      readOnly: false
    },
    esc: (value) => String(value),
    properCase: (value) => value[0].toUpperCase() + value.slice(1),
    formatCalendarDate: (value) => value,
    pluralize: (value) => value
  });
}

function exerciseRetentionSchedulePagination() {
  const start = APP_SCRIPT.indexOf("function wireRetentionScheduleTable");
  const end = APP_SCRIPT.indexOf("function renderRetentionScheduleIssues");
  const listeners = new Map();
  const control = (name, values = {}) => ({
    ...values,
    addEventListener(event, listener) {
      listeners.set(`${name}:${event}`, listener);
    }
  });
  const rows = Array.from({ length: 30 }, (_, index) => ({
    dataset: { history: index >= 16 ? "true" : "false" },
    textContent: `Schedule row ${index + 1}`,
    hidden: false
  }));
  const search = control("search", { value: "" });
  const historyToggle = control("history", { checked: false });
  const count = { textContent: "" };
  const noResults = { hidden: true };
  const pageStatus = { textContent: "" };
  const previous = control("previous", { disabled: false });
  const next = control("next", { disabled: false });
  const pagination = {
    hidden: true,
    querySelector(selector) {
      return {
        ".page-status": pageStatus,
        '[data-retention-page="previous"]': previous,
        '[data-retention-page="next"]': next
      }[selector];
    }
  };
  const table = {
    querySelector(selector) {
      return {
        "[data-retention-search]": search,
        "[data-retention-history]": historyToggle,
        "[data-retention-count]": count,
        "[data-retention-empty]": noResults,
        ".retention-pagination": pagination
      }[selector];
    },
    querySelectorAll(selector) {
      return selector === '[data-retention-row][data-history="true"]'
        ? rows.filter(({ dataset }) => dataset.history === "true")
        : rows;
    }
  };
  const history = { href: "", replaceState(_state, _title, href) { this.href = href; } };
  const source = "const LIST_PAGE_SIZE = 25;\n"
    + APP_SCRIPT.slice(start, end)
    + "\nwireRetentionScheduleTable(30);";
  vm.runInNewContext(source, {
    root: { querySelector: () => table },
    history,
    URLSearchParams,
    pluralize: (word, amount) => amount === 1 ? word : `${word}s`
  });
  return { count, history, historyToggle, listeners, next, pageStatus, pagination, previous, rows };
}

test("builds a self-contained read-only site", async (context) => {
  const root = await mkdtemp(join(tmpdir(), "filegrc-build-"));
  context.after(() => import("node:fs/promises").then(({ rm }) => rm(root, { recursive: true, force: true })));
  await makeWorkspace(root);
  const { output, state } = await buildWorkspace(root);
  const html = await readFile(join(output, "index.html"), "utf8");
  assert.match(html, /id="filegrc-data"/);
  assert.match(html, /"readOnly":true/);
  assert.equal(Object.hasOwn(state.git, "root"), false);
  assert.match(html, /<link rel="icon" type="image\/png" href="\.\/favicon\.png">/);
  const favicon = await readFile(join(output, "favicon.png"));
  assert.deepEqual([...favicon.subarray(0, 8)], [137, 80, 78, 71, 13, 10, 26, 10]);
  const logoMark = await readFile(join(output, "logo-mark-white.png"));
  assert.deepEqual([...logoMark.subarray(0, 8)], [137, 80, 78, 71, 13, 10, 26, 10]);
  await access(join(output, "filegrc-app.js"));
  await access(join(output, "filegrc.css"));
});

test("renders action and operating-window progress in the lifecycle summary", () => {
  assert.deepEqual(dashboardProgramReadiness({
    progress: { percent: 11, complete: 7, total: 62 },
    evidenceReady: false,
    operating: false
  }), {
    mode: "setup-progress",
    label: "Program setup",
    detail: "7 of 62 required actions complete.",
    percent: 11,
    complete: 7,
    total: 62,
    status: "Needs work",
    tone: "warn"
  });
  assert.deepEqual(dashboardProgramReadiness({
    progress: { percent: 100, complete: 62, total: 62 },
    status: "evidence-ready",
    evidenceReady: true,
    operating: false,
    target: {
      goal: "soc-2-type-2",
      candidateCoverage: { kind: "range", startsOn: "2026-09-01", endsOn: "2027-02-28" }
    }
  }), {
    mode: "setup-progress",
    label: "Program setup",
    detail: "62 of 62 required actions complete.",
    percent: 100,
    complete: 62,
    total: 62,
    status: "Evidence ready",
    tone: "good"
  });
  assert.deepEqual(dashboardProgramReadiness({
    progress: { percent: 100, complete: 62, total: 62 },
    status: "operating",
    evidenceReady: true,
    operating: true,
    target: {
      goal: "soc-2-type-2",
      candidateCoverage: { kind: "range", startsOn: "2026-08-01", endsOn: "2027-01-31" }
    }
  }), {
    mode: "setup-progress",
    label: "Program setup",
    detail: "62 of 62 required actions complete.",
    percent: 100,
    complete: 62,
    total: 62,
    status: "Operating",
    tone: "good"
  });
  assert.deepEqual(dashboardProgramReadiness({
    progress: {
      mode: "operating-window",
      label: "Operating window",
      detail: "Day 24 of 90; 66 days remain.",
      status: "Needs attention",
      percent: 27,
      complete: 24,
      total: 90
    },
    evidenceReady: true,
    operating: false
  }), {
    mode: "operating-window",
    label: "Operating window",
    detail: "Day 24 of 90; 66 days remain.",
    percent: 27,
    complete: 24,
    total: 90,
    status: "Needs attention",
    tone: "warn"
  });
  assert.equal(dashboardProgramReadiness({
    progress: {
      mode: "operating-window",
      label: "Audit window",
      status: "Needs attention",
      percent: 100,
      complete: 90,
      total: 90
    },
    evidenceReady: false,
    operating: false
  }).tone, "warn");
});

test("renders the shared Policy lifecycle and activation assessment states", () => {
  assert.match(APP_SCRIPT, /function renderPolicyApprovalGuidance\(\)/);
  assert.match(APP_SCRIPT, /function renderPoliciesPage\(main, params = new URLSearchParams\(\)\)/);
  assert.match(APP_SCRIPT, /function renderPoliciesTable\(params = new URLSearchParams\(\)\)/);
  assert.match(APP_SCRIPT, /aria-label="About Policies"/);
  assert.match(APP_SCRIPT, /No governed content matches this filter/);
  assert.match(APP_SCRIPT, /history\.replaceState\(null, "", "#\/policies"/);
  assert.match(APP_SCRIPT, /function isRetentionScheduleWorkflowItem\(item\)/);
  assert.match(APP_STYLES, /@media\(max-width:760px\)\{\.policy-content-table>\.section-head\{display:block\}/);
  assert.match(APP_SCRIPT, /<th>Name<\/th><th>Type<\/th><th>Owner<\/th><th>Status<\/th><th>Approval<\/th><th>Next action<\/th>/);
  assert.match(APP_SCRIPT, /data-add-policy-content="policy"/);
  assert.match(APP_SCRIPT, /data-add-policy-content="document"/);
  assert.match(APP_SCRIPT, /data-add-policy-content="training"/);
  assert.match(APP_SCRIPT, /data-policy-content-history/);
  assert.match(APP_SCRIPT, /Replace placeholders and confirm the intended values\. Have a separate approver review the exact Markdown revision/);
  assert.match(APP_SCRIPT, /Approve the governed content/);
  assert.doesNotMatch(APP_SCRIPT, /Approve the requirements management expects/);
  assert.doesNotMatch(APP_SCRIPT, /Approval boundary/);
  assert.match(APP_SCRIPT, /proposalRows \? "" : "single"/);
  assert.match(APP_SCRIPT, /Review exact diff/);
  assert.match(APP_SCRIPT, /filegrc policy-library --accept/);
  assert.match(APP_SCRIPT, /--proposal-revision/);
  assert.match(APP_STYLES, /\.policy-library-proposals\{min-width:0\}/);
  assert.match(APP_STYLES, /\.policy-library-proposals pre\{[^}]*overflow:auto/);
  assert.match(APP_SCRIPT, /function policyActivationCards\(\)/);
  assert.match(APP_SCRIPT, /function documentActivationCards\(\)/);
  assert.match(APP_SCRIPT, /function openDocumentActivationDialog\(auditId = null\)/);
  assert.match(APP_SCRIPT, /function renderAuditDocumentActivationAssessments\(\)/);
  assert.match(APP_SCRIPT, /\.filter\(\(record\) => !state\.selectedProgramId \|\| record\.programId === state\.selectedProgramId\)/);
  assert.match(APP_SCRIPT, /\/api\/document-activations/);
  assert.match(APP_SCRIPT, /esc\(assessment\.label\)/);
  assert.match(APP_SCRIPT, /Missing ready evidence sources/);
  assert.match(APP_SCRIPT, /Unresolved Exceptions/);
  assert.match(APP_SCRIPT, /data-review-program-activation/);
  assert.match(APP_SCRIPT, /function openProgramActivationDialog\(\)/);
  assert.match(APP_SCRIPT, /Activate selected content/);
  assert.match(APP_SCRIPT, /\/api\/governed-content-activations/);
  assert.match(APP_SCRIPT, /Step 2 ends at Approved/);
  assert.match(APP_SCRIPT, /activationManagedType = \["policy", "document"\]\.includes\(type\)/);
  assert.match(APP_SCRIPT, /Activate program Documents from Step 3 after implementation/);
  assert.match(APP_SCRIPT, /engagement Documents from Step 5 after their Audit facts are complete/);
  assert.match(APP_SCRIPT, /values\.filter\(\(item\) => item !== "active"\)/);
  assert.match(APP_SCRIPT, /Approve the Policy here, then activate it from the Step 3 Controls-page cutover/);
  assert.match(APP_SCRIPT, /The gaps stay open, Controls keep their current status, and Evidence Readiness stays incomplete/);
  assert.match(APP_STYLES, /\.policy-activation-grid\{/);
  assert.match(APP_STYLES, /\.policy-activation-selection\{/);
  assert.doesNotMatch(APP_SCRIPT, /I reviewed the selected Policy assessments/);
  assert.doesNotMatch(APP_STYLES, /\.policy-activation-confirm\{/);
});

test("Audit Documents page uses its Step 5 guide and output", () => {
  const link = PROGRAM_PATH.find(({ id }) => id === "audit").sections
    .flatMap(({ relatedLinks = [] }) => relatedLinks)
    .find(({ type }) => type === "document");
  assert.match(link.instructions, /activate that approved revision/);
  assert.match(APP_SCRIPT, /resourceGuide\(type, relatedGuidance\)/);
  assert.match(APP_SCRIPT, /relatedGuidance\?\.summary/);
  assert.match(APP_SCRIPT, /pageGuidance\?\.instructions/);
  assert.match(APP_SCRIPT, /pageGuidance\?\.output/);
});

test("Audit Documents card waits for a real engagement", () => {
  const source = APP_SCRIPT.slice(APP_SCRIPT.indexOf("function derivedStagePageState"), APP_SCRIPT.indexOf("function stagePageItems"));
  const result = vm.runInNewContext(source + '\nderivedStagePageState({ id: "audit" }, { type: "document", href: "#/resources/document?stage=audit&documentScope=audit" });', {
    state: { workflow: { assessments: { auditReadiness: { status: "not-started" } } } }
  });
  assert.equal(result.label, "No engagement");
  assert.equal(result.complete, false);
});

test("routes semantic reconciliation actions to a focused browser workflow", () => {
  assert.match(APP_SCRIPT, /action\.kind === "reconcile-transition"/);
  assert.match(APP_SCRIPT, /#\/stage\/run\?reconcile=/);
  assert.match(APP_SCRIPT, /function openReconciliationConfirmation\(candidate\)/);
  assert.match(APP_SCRIPT, /candidateId: candidate\.transitionFingerprint/);
  assert.match(APP_SCRIPT, /Confirm and add work/);
  assert.match(APP_SCRIPT, /Dismiss false positive/);
  assert.match(APP_SCRIPT, /Open this workspace in the local writable renderer or use the CLI to confirm or dismiss this transition/);
  assert.match(APP_SCRIPT, /localFetch\("\/api\/reconciliation"/);
  assert.match(APP_SCRIPT, /if \(route\.name === "detail"\) sections\.add\("workflow"\)/);
});

test("sends complete Reporting Channel Set lifecycle payloads", () => {
  assert.match(APP_SCRIPT, /routeSetId: entry\.record\.id,\s+expectedRevision: entry\.revision/);
  assert.doesNotMatch(APP_SCRIPT, /routeSetId: entry\.record\.id,\s+revision: entry\.revision/);
  assert.match(APP_SCRIPT, /record\.appointmentKind === entry\.record\.approvalAppointmentKind/);
  assert.match(APP_SCRIPT, /\["active", "ended"\]\.includes\(record\.status\)/);
  assert.match(APP_SCRIPT, /predecessorExpectedRevision: predecessor\.revision/);
  assert.match(APP_SCRIPT, /const nowLocal = localDateTimeInput\(new Date\(\), state\.workspace\.timezone\)/);
  assert.match(APP_SCRIPT, /const defaultEffective = predecessor\s+\? nowLocal/);
  assert.doesNotMatch(APP_SCRIPT, /state\.repository\?\.developmentOverride \|\| !state\.git\.clean/);
  assert.match(APP_SCRIPT, /record\.sourceKind === "file" && record\.filePaths\?\.length/);
  assert.match(APP_SCRIPT, /Approval can use independently reviewed configuration proof collected earlier/);
});

test("static and editable navigation receive the same program readiness progress", async (context) => {
  const root = await mkdtemp(join(tmpdir(), "filegrc-dashboard-state-"));
  context.after(() => import("node:fs/promises").then(({ rm }) => rm(root, { recursive: true, force: true })));
  await makeWorkspace(root);

  const { state: staticState } = await buildWorkspace(root);
  const result = await serveWorkspace(root, { port: 0, allowNonAuthoritativeWrites: true });
  context.after(() => new Promise((resolve) => result.server.close(resolve)));
  const editableState = await fetch(`${result.url}/api/state`).then((response) => response.json());
  const cliSummary = JSON.parse((await execute(process.execPath, [
    CLI,
    "program-readiness",
    "--root",
    root,
    "--as-of",
    staticState.asOf,
    "--summary",
    "--json"
  ])).stdout);

  assert.equal(staticState.readOnly, true);
  assert.equal(editableState.readOnly, false);
  assert.deepEqual(editableState.programReadiness.progress, staticState.programReadiness.progress);
  assert.deepEqual(staticState.programReadiness.progress, cliSummary.progress);
  assert.deepEqual(staticState.programReadiness.setupProgress, cliSummary.setupProgress);
  assert.deepEqual(staticState.programReadiness.checkProgress, cliSummary.checkProgress);
  assert.deepEqual(
    dashboardProgramReadiness(editableState.programReadiness),
    dashboardProgramReadiness(staticState.programReadiness)
  );
});

test("static builds cannot leave the workspace through paths or symlinks", async (context) => {
  const root = await mkdtemp(join(tmpdir(), "filegrc-build-boundary-"));
  const outside = await mkdtemp(join(tmpdir(), "filegrc-build-outside-"));
  context.after(() => import("node:fs/promises").then(({ rm }) => Promise.all([
    rm(root, { recursive: true, force: true }),
    rm(outside, { recursive: true, force: true })
  ])));
  await makeWorkspace(root);
  await assert.rejects(buildWorkspace(root, { output: outside }), /leaves the workspace/);
  await symlink(outside, join(root, ".filegrc"));
  await assert.rejects(buildWorkspace(root), /resolves outside the workspace/);
});

test("static builds reject output files that are external symlinks", async (context) => {
  const root = await mkdtemp(join(tmpdir(), "filegrc-build-file-boundary-"));
  const outside = await mkdtemp(join(tmpdir(), "filegrc-build-file-outside-"));
  context.after(() => import("node:fs/promises").then(({ rm }) => Promise.all([
    rm(root, { recursive: true, force: true }),
    rm(outside, { recursive: true, force: true })
  ])));
  await makeWorkspace(root);
  await mkdir(join(root, ".filegrc", "site"), { recursive: true });
  const outsideIndex = join(outside, "index.html");
  await writeFile(outsideIndex, "keep", "utf8");
  await symlink(outsideIndex, join(root, ".filegrc", "site", "index.html"));

  await assert.rejects(buildWorkspace(root), /resolves outside the workspace/);
  assert.equal(await readFile(outsideIndex, "utf8"), "keep");
});

test("static builds reject output symlinks that target workspace source files", async (context) => {
  const root = await mkdtemp(join(tmpdir(), "filegrc-build-internal-link-"));
  context.after(() => import("node:fs/promises").then(({ rm }) => rm(root, { recursive: true, force: true })));
  await makeWorkspace(root);
  await mkdir(join(root, ".filegrc", "site"), { recursive: true });
  const workspacePath = join(root, "data", "workspace.json");
  const original = await readFile(workspacePath, "utf8");
  await symlink(workspacePath, join(root, ".filegrc", "site", "index.html"));

  await assert.rejects(buildWorkspace(root), /symbolic link/);
  assert.equal(await readFile(workspacePath, "utf8"), original);
});

test("static builds reject broken output symlinks before creating their external targets", async (context) => {
  const root = await mkdtemp(join(tmpdir(), "filegrc-build-broken-link-"));
  const outside = await mkdtemp(join(tmpdir(), "filegrc-build-broken-outside-"));
  context.after(() => import("node:fs/promises").then(({ rm }) => Promise.all([
    rm(root, { recursive: true, force: true }),
    rm(outside, { recursive: true, force: true })
  ])));
  await makeWorkspace(root);
  await mkdir(join(root, ".filegrc", "site"), { recursive: true });
  const outsideIndex = join(outside, "not-created.html");
  await symlink(outsideIndex, join(root, ".filegrc", "site", "index.html"));

  await assert.rejects(buildWorkspace(root), /unavailable symlink/);
  await assert.rejects(access(outsideIndex), /ENOENT/);
});

test("serves state and browser assets", async (context) => {
  const root = await mkdtemp(join(tmpdir(), "filegrc-server-"));
  context.after(() => import("node:fs/promises").then(({ rm }) => rm(root, { recursive: true, force: true })));
  await makeWorkspace(root);
  const result = await serveWorkspace(root, { port: 0 });
  context.after(() => new Promise((resolve) => result.server.close(resolve)));
  const stateResponse = await fetch(`${result.url}/api/state`);
  assert.equal(stateResponse.status, 200);
  const state = await stateResponse.json();
  assert.equal(state.validation.ok, true);
  assert.equal(state.resources.length, 3);
  const ownerSummary = state.resources.find(({ record }) => record.id === "person-owner");
  assert.equal(ownerSummary.detailsLoaded, false);
  assert.equal(ownerSummary.history, undefined);
  const bootstrapResponse = await fetch(`${result.url}/api/state/bootstrap`);
  assert.equal(bootstrapResponse.status, 200);
  const crossOriginBootstrapResponse = await fetch(`${result.url}/api/state/bootstrap`, {
    headers: {
      origin: "https://example.invalid",
      "sec-fetch-site": "cross-site"
    }
  });
  assert.equal(crossOriginBootstrapResponse.status, 403);
  const bootstrap = await bootstrapResponse.json();
  assert.match(bootstrap.stateToken, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i);
  assert.equal(bootstrap.resources.length, 3);
  assert.equal(bootstrap.resources.every(({ detailsLoaded, content }) => detailsLoaded === false && Object.keys(content).length === 0), true);
  assert.equal(bootstrap.sections.program, "idle");
  assert.equal(bootstrap.sections.repository, "loading");
  const programResponse = await fetch(`${result.url}/api/state/program?token=${encodeURIComponent(bootstrap.stateToken)}`);
  assert.equal(programResponse.status, 200);
  const program = await programResponse.json();
  assert.equal(program.stateToken, bootstrap.stateToken);
  assert.equal(program.section, "program");
  assert.ok(program.state.programReadiness);
  const snapshotOwnerPath = join(root, "data", "people", "person-owner.json");
  const ownerSource = await readFile(snapshotOwnerPath, "utf8");
  await writeFile(snapshotOwnerPath, `${ownerSource}\n`, "utf8");
  const staleSectionResponse = await fetch(`${result.url}/api/state/program?token=${encodeURIComponent(bootstrap.stateToken)}`);
  assert.equal(staleSectionResponse.status, 409);
  await writeFile(snapshotOwnerPath, ownerSource, "utf8");
  const expiredResponse = await fetch(`${result.url}/api/state/program?token=expired`);
  assert.equal(expiredResponse.status, 409);
  const ownerDetailResponse = await fetch(`${result.url}/api/resource/person/person-owner`);
  assert.equal(ownerDetailResponse.status, 200);
  const ownerDetail = await ownerDetailResponse.json();
  assert.equal(ownerDetail.detailsLoaded, true);
  assert.deepEqual(ownerDetail.history, []);
  const detailBootstrapResponse = await fetch(`${result.url}/api/state/bootstrap`);
  assert.equal(detailBootstrapResponse.status, 200);
  const detailBootstrap = await detailBootstrapResponse.json();
  const sessionDetailResponse = await fetch(`${result.url}/api/resource/person/person-owner?token=${encodeURIComponent(detailBootstrap.stateToken)}`);
  assert.equal(sessionDetailResponse.status, 200);
  const sessionDetail = await sessionDetailResponse.json();
  assert.equal(sessionDetail.detailsLoaded, true);
  assert.deepEqual(sessionDetail.record, ownerDetail.record);
  await writeFile(snapshotOwnerPath, `${ownerSource}\n`, "utf8");
  const staleDetailResponse = await fetch(`${result.url}/api/resource/person/person-owner?token=${encodeURIComponent(detailBootstrap.stateToken)}`);
  assert.equal(staleDetailResponse.status, 409);
  await writeFile(snapshotOwnerPath, ownerSource, "utf8");
  const expiredDetailResponse = await fetch(`${result.url}/api/resource/person/person-owner?token=expired`);
  assert.equal(expiredDetailResponse.status, 409);
  const revisionsResponse = await fetch(`${result.url}/api/review-revisions?id=person-owner`);
  assert.equal(revisionsResponse.status, 200);
  const revisions = await revisionsResponse.json();
  assert.match(revisions.revisions["person-owner"], /^filegrc:content:v1:sha256:[a-f0-9]{64}$/);
  const appResponse = await fetch(`${result.url}/filegrc-app.js`);
  assert.equal(appResponse.status, 200);
  assert.equal(appResponse.headers.get("x-frame-options"), "DENY");
  assert.equal(appResponse.headers.get("referrer-policy"), "no-referrer");
  assert.match(appResponse.headers.get("content-security-policy"), /frame-ancestors 'none'/);
  assert.match(await appResponse.text(), /function renderHome/);
  const faviconResponse = await fetch(`${result.url}/favicon.png`);
  assert.equal(faviconResponse.status, 200);
  assert.equal(faviconResponse.headers.get("content-type"), "image/png");
  assert.deepEqual([...new Uint8Array(await faviconResponse.arrayBuffer()).subarray(0, 8)], [137, 80, 78, 71, 13, 10, 26, 10]);
  const logoMarkResponse = await fetch(`${result.url}/logo-mark-white.png`);
  assert.equal(logoMarkResponse.status, 200);
  assert.equal(logoMarkResponse.headers.get("content-type"), "image/png");
  assert.deepEqual([...new Uint8Array(await logoMarkResponse.arrayBuffer()).subarray(0, 8)], [137, 80, 78, 71, 13, 10, 26, 10]);

  const person = {
    id: "person-api-reviewer",
    type: "person",
    affiliation: "internal",
    title: "API Reviewer",
    status: "active",
    affiliation: "internal"
  };
  const createResponse = await fetch(`${result.url}/api/resources`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ record: person })
  });
  assert.equal(createResponse.status, 201);
  const createdPerson = await createResponse.json();
  const duplicateResponse = await fetch(`${result.url}/api/resources`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ record: person })
  });
  assert.equal(duplicateResponse.status, 409);
  const rawRecordResponse = await fetch(`${result.url}/api/resources`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ ...person, id: "person-raw-record" })
  });
  assert.equal(rawRecordResponse.status, 400);
  assert.match((await rawRecordResponse.json()).error, /mutation envelope/);
  const primitiveResponse = await fetch(`${result.url}/api/resources`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: "null"
  });
  assert.equal(primitiveResponse.status, 400);
  const invalidIdResponse = await fetch(`${result.url}/api/resources`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ record: { ...person, id: "Invalid ID" } })
  });
  assert.equal(invalidIdResponse.status, 400);
  person.department = "Security";
  const missingRevisionResponse = await fetch(`${result.url}/api/resource/person/person-api-reviewer`, {
    method: "PUT",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ record: person })
  });
  assert.equal(missingRevisionResponse.status, 400);
  assert.match((await missingRevisionResponse.json()).error, /revision is required/);
  const personEntry = createdPerson.state.resources.find(({ record }) => record.id === person.id);
  const updateResponse = await fetch(`${result.url}/api/resource/person/person-api-reviewer`, {
    method: "PUT",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ record: person, revision: personEntry.revision })
  });
  assert.equal(updateResponse.status, 200);
  const updatedPerson = await updateResponse.json();
  const updatedPersonEntry = updatedPerson.state.resources.find(({ record }) => record.id === person.id);
  const deleteResponse = await fetch(
    `${result.url}/api/resource/person/person-api-reviewer?revision=${encodeURIComponent(updatedPersonEntry.revision)}`,
    { method: "DELETE" }
  );
  assert.equal(deleteResponse.status, 200);

  const contentPath = "policies/policy-api.md";
  const policyResponse = await fetch(`${result.url}/api/resources`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      record: {
        id: "policy-api",
        type: "policy",
        title: "API Policy",
        status: "draft",
        ownerIds: ["person-owner"],
        approverIds: ["person-approver"]
      },
      content: { content: "# API Policy\n\nInitial." }
    })
  });
  assert.equal(policyResponse.status, 201);
  await policyResponse.json();
  const policyEntry = await (
    await fetch(`${result.url}/api/resource/policy/policy-api`)
  ).json();
  const contentResponse = await fetch(`${result.url}/api/content`, {
    method: "PUT",
    headers: { "content-type": "application/json", prefer: "respond-async" },
    body: JSON.stringify({
      path: contentPath,
      source: "# API Policy\n\nUpdated.",
      revision: policyEntry.content.content.revision
    })
  });
  assert.equal(contentResponse.status, 200);
  const contentResult = await contentResponse.json();
  assert.equal(contentResult.stateRefresh, true);
  assert.match(contentResult.html, /Updated/);
  assert.match(await readFile(join(root, "data", contentPath), "utf8"), /Updated/);
  const missingContentResponse = await fetch(`${result.url}/api/content`, {
    method: "PUT",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      path: "policies/missing.md",
      source: "# Missing",
      revision: "0".repeat(64)
    })
  });
  assert.equal(missingContentResponse.status, 404);
  const missingContentError = (await missingContentResponse.json()).error;
  assert.equal(missingContentError, "The requested file was not found.");
  assert.equal(missingContentError.includes(root), false);

  const ownerEntry = state.resources.find(({ record }) => record.id === "person-owner");
  const ownerPath = join(root, ownerEntry.relativePath);
  const externallyEditedOwner = { ...ownerEntry.record, department: "Externally edited" };
  await writeFile(ownerPath, `${JSON.stringify(externallyEditedOwner, null, 2)}\n`, "utf8");
  const staleResponse = await fetch(`${result.url}/api/resource/person/person-owner`, {
    method: "PUT",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      record: { ...ownerEntry.record, department: "Stale browser edit" },
      revision: ownerEntry.revision
    })
  });
  assert.equal(staleResponse.status, 409);
  assert.equal(JSON.parse(await readFile(ownerPath, "utf8")).department, "Externally edited");

  const wrongSchemeResponse = await fetch(`${result.url}/api/resources`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      origin: result.url.replace("http:", "https:")
    },
    body: JSON.stringify({ record: person })
  });
  assert.equal(wrongSchemeResponse.status, 403);

  const reboundResponse = await requestWithHeaders(result.url, {
    host: "attacker.example",
    origin: "http://attacker.example"
  });
  assert.equal(reboundResponse.status, 403);

  await assert.rejects(serveWorkspace(root, { port: 65_536 }), /port must be an integer/);
  const wildcard = await serveWorkspace(root, { host: "0.0.0.0", port: 0 });
  context.after(() => new Promise((resolve) => wildcard.server.close(resolve)));
  assert.match(wildcard.url, /^http:\/\/127\.0\.0\.1:/);
  assert.equal((await fetch(`${wildcard.url}/api/state`)).status, 200);
});

test("falls back to an available port only when requested", async (context) => {
  const root = await mkdtemp(join(tmpdir(), "filegrc-server-port-fallback-"));
  context.after(() => import("node:fs/promises").then(({ rm }) => rm(root, { recursive: true, force: true })));
  await makeWorkspace(root);

  const blocker = createServer();
  await new Promise((resolve, reject) => {
    blocker.once("error", reject);
    blocker.listen(0, "127.0.0.1", resolve);
  });
  context.after(() => new Promise((resolve) => blocker.close(resolve)));
  const occupiedPort = blocker.address().port;

  await assert.rejects(
    serveWorkspace(root, { port: occupiedPort }),
    (error) => error.code === "EADDRINUSE"
  );
  const result = await serveWorkspace(root, {
    port: occupiedPort,
    fallbackToAvailablePort: true
  });
  context.after(() => new Promise((resolve) => result.server.close(resolve)));
  assert.equal(result.requestedPort, occupiedPort);
  assert.equal(result.usedFallbackPort, true);
  assert.notEqual(result.address.port, occupiedPort);
  assert.equal((await fetch(`${result.url}/api/state`)).status, 200);
});

test("enables local-only browser writes for the internal development server", () => {
  assert.match(DEV_SCRIPT, /fallbackToAvailablePort: true,[\s\S]*allowNonAuthoritativeWrites: true/);
  assert.match(DEV_SCRIPT, /browser changes stay local and are not committed or pushed/);
  assert.match(DEV_SCRIPT, /policyOwnerEmail: "security@example\.com"/);
  assert.match(DEV_SCRIPT, /timezone: Intl\.DateTimeFormat\(\)\.resolvedOptions\(\)\.timeZone \|\| "UTC"/);
});

test("persists onboarding resources without requiring Git", async (context) => {
  const root = await mkdtemp(join(tmpdir(), "filegrc-onboarding-setting-"));
  context.after(() => import("node:fs/promises").then(({ rm }) => rm(root, { recursive: true, force: true })));
  await makeWorkspace(root);
  await writeJson(join(root, "data", "renderer.json"), {
    id: "renderer-settings",
    type: "renderer-settings",
    title: "Renderer settings",
    showOnboarding: true
  });
  const result = await serveWorkspace(root, { port: 0 });
  context.after(() => new Promise((resolve) => result.server.close(resolve)));
  const state = await (await fetch(`${result.url}/api/state`)).json();
  assert.equal(state.git.available, false);
  assert.equal(state.repository.mode, "manual");
  assert.equal(state.readOnly, false);
  const systemResponse = await fetch(`${result.url}/api/resources`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      record: {
        id: "system-onboarding-service",
        type: "system",
        title: "Onboarding Service",
        status: "active",
        criticality: "high",
        ownerIds: ["person-owner"],
        description: "Production service boundary.",
        systemKind: "service",
        classificationId: "confidential",
        internetExposed: true,
      }
    })
  });
  assert.equal(systemResponse.status, 201);
  const entry = state.resources.find(({ record }) => record.type === "renderer-settings");
  const response = await fetch(`${result.url}/api/resource/renderer-settings/renderer-settings`, {
    method: "PUT",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      record: { ...entry.record, showOnboarding: false, completedStagePageIds: ["scope:system"] },
      revision: entry.revision
    })
  });
  assert.equal(response.status, 200);
  const system = JSON.parse(await readFile(join(root, "data", "systems", "system-onboarding-service.json"), "utf8"));
  const workspace = JSON.parse(await readFile(join(root, "data", "workspace.json"), "utf8"));
  assert.equal((workspace.systemIds || []).includes(system.id), false);
  const saved = JSON.parse(await readFile(join(root, "data", "renderer.json"), "utf8"));
  assert.equal(saved.showOnboarding, false);
  assert.deepEqual(saved.completedStagePageIds, ["scope:system"]);
  const deleteResponse = await fetch(
    `${result.url}/api/resource/renderer-settings/renderer-settings?revision=${encodeURIComponent(entry.revision)}`,
    { method: "DELETE" }
  );
  assert.equal(deleteResponse.status, 400);
  assert.match((await deleteResponse.json()).error, /Singleton records cannot be deleted/);
  const localPathAttachmentResponse = await fetch(`${result.url}/api/evidence-attachments`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      evidenceId: "evidence-example",
      sourcePath: "/etc/passwd",
      revision: "unused"
    })
  });
  assert.equal(localPathAttachmentResponse.status, 404);
});

test("records and links obligation work through the writable API", async (context) => {
  const root = await mkdtemp(join(tmpdir(), "filegrc-obligation-completion-api-"));
  context.after(() => import("node:fs/promises").then(({ rm }) => rm(root, { recursive: true, force: true })));
  await makeWorkspace(root);
  await mkdir(join(root, "data", "obligations"), { recursive: true });
  await writeJson(join(root, "data", "obligations", "obligation-review.json"), {
    id: "obligation-review",
    type: "obligation",
    title: "Quarterly review",
    status: "active",
    activityType: "inventory-review",
    recurrence: { mode: "calendar", unit: "month", interval: 3, anchorDate: "2026-01-01" },
    ownerIds: ["person-owner"]
  });
  const result = await serveWorkspace(root, { port: 0 });
  context.after(() => new Promise((resolve) => result.server.close(resolve)));
  const state = await (await fetch(`${result.url}/api/state`)).json();
  const obligation = state.resources.find(({ record }) => record.id === "obligation-review");
  const response = await fetch(`${result.url}/api/obligation-completions`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      obligationId: obligation.record.id,
      revision: obligation.revision,
      record: {
        id: "evidence-review",
        type: "evidence",
        title: "Quarterly review evidence",
        status: "collected",
        artifactKind: "business-record",
        artifactSubtype: "review",
        sourceKind: "authored-record",
        sourceDescription: "Internal review",
        collectedOn: "2026-01-20",
        classificationId: "internal",
        collectorIds: ["person-owner"]
      },
      content: { content: "# Quarterly review evidence" }
    })
  });
  assert.equal(response.status, 201);
  const saved = JSON.parse(await readFile(join(root, "data", "obligations", "obligation-review.json"), "utf8"));
  assert.deepEqual(saved.completionResourceIds, ["evidence-review"]);
  assert.equal(await readFile(join(root, "data", "evidence", "evidence-review", "evidence.md"), "utf8"), "# Quarterly review evidence\n");
});

test("renders safe Markdown links without changing query parameters", () => {
  const html = renderMarkdown("[Review](https://example.test/review?a=1&b=2) <script>alert(1)</script>");
  assert.match(html, /href="https:\/\/example\.test\/review\?a=1&amp;b=2"/);
  assert.doesNotMatch(html, /&amp;amp;/);
  assert.doesNotMatch(html, /<script>/);
});

test("keeps hostile workspace text inert in static HTML", () => {
  const html = renderIndex({
    organizationName: "</script><script>globalThis.compromised = true</script>",
    separator: "\u2028"
  });
  assert.doesNotMatch(html, /<\/script><script>globalThis/);
  assert.match(html, /\\u003c\/script>/);
  assert.match(html, /\\u2028/);
});

test("keeps the sidebar fixed while the workspace owns page scrolling", () => {
  assert.match(APP_STYLES, /html,body\{height:100%;overflow:hidden\}/);
  assert.match(APP_STYLES, /\.sidebar\{display:flex;flex-direction:column;height:100vh;overflow:hidden;overscroll-behavior:contain\}/);
  assert.match(APP_STYLES, /\.sidebar-nav\{[^}]*flex:1;min-height:0;overflow-x:hidden;overflow-y:auto;overscroll-behavior:contain/);
  assert.match(APP_STYLES, /\.sidebar-nav\{scrollbar-width:none;-ms-overflow-style:none\}/);
  assert.match(APP_STYLES, /\.sidebar-nav::-webkit-scrollbar\{display:none\}/);
  assert.match(APP_SCRIPT, /const NAV_SCROLL_STORAGE_KEY = "filegrc\.sidebar\.scroll\.v1"/);
  assert.match(APP_SCRIPT, /if \(previousNavigation\) navigationScrollTop = previousNavigation\.scrollTop/);
  assert.match(APP_SCRIPT, /if \(nextNavigation\) nextNavigation\.scrollTop = navigationScrollTop/);
  assert.match(APP_SCRIPT, /sidebarNavigation\?\.addEventListener\("scroll"/);
  assert.match(APP_SCRIPT, /localStorage\.setItem\(NAV_SCROLL_STORAGE_KEY, String\(navigationScrollTop\)\)/);
  assert.match(APP_STYLES, /\.workspace\{height:100vh;overflow-x:hidden;overflow-y:auto;overscroll-behavior:contain;/);
  assert.match(APP_STYLES, /\.sidebar-footer\{flex:0 0 auto;[^}]*background:#000024;/);
});

test("keeps repository and validation status in separate topbar controls", () => {
  assert.match(APP_SCRIPT, /class="topbar-status">' \+ programSelect \+ topbarProgramReadiness\(\)[\s\S]*class="search topbar-search"/);
  assert.match(APP_SCRIPT, /function topbarProgramReadiness\(\)/);
  assert.match(APP_SCRIPT, /class="topbar-readiness/);
  assert.match(APP_SCRIPT, /setupRegression = progress\.mode === "operating-window" && setupRemaining > 0/);
  assert.match(APP_SCRIPT, /progress\.mode === "operating-window" && !setupRegression \? "#\/stage\/run" : nextProgramStageHref\(\)/);
  assert.match(APP_SCRIPT, /class="topbar-status"/);
  assert.match(APP_SCRIPT, /class="validation-chip/);
  assert.match(APP_SCRIPT, /class="repo-chip/);
  assert.match(APP_SCRIPT, /Data valid/);
  assert.doesNotMatch(APP_SCRIPT, /class="side-validation"/);
  assert.match(APP_STYLES, /\.topbar-readiness\{display:grid;grid-template-columns:minmax\(0,1fr\);/);
  assert.match(APP_STYLES, /\.topbar-readiness>\.progress\{width:100%;height:5px\}/);
  assert.match(APP_STYLES, /\.topbar-status\{display:flex;flex:1 1 auto;min-width:0;align-items:center;justify-content:flex-end;gap:8px;margin-left:auto\}/);
  assert.match(APP_STYLES, /\.topbar-status \.topbar-search\{flex:0 1 240px;width:240px;min-width:140px;margin-left:0\}/);
  assert.match(APP_STYLES, /\.repo-chip,\.validation-chip\{display:flex/);
});

test("shows an accessible spinner in page, detail, status, and mutation loading states", () => {
  const html = renderIndex();
  assert.match(html, /class="loading" role="status" aria-live="polite" aria-busy="true"><span class="spinner" aria-hidden="true"><\/span>/);
  assert.match(APP_SCRIPT, /function loadingIndicator\(label\)/);
  assert.match(APP_SCRIPT, /function setLoadingContent\(element, label\)/);
  assert.match(APP_SCRIPT, /function setButtonBusy\(button, busy, label = ""\)/);
  assert.match(APP_SCRIPT, /class="spinner spinner-large"/);
  assert.match(APP_SCRIPT, /detail-loading is-loading/);
  assert.match(APP_SCRIPT, /setLoadingContent\(status, "Checking repository…"\)/);
  assert.match(APP_SCRIPT, /setButtonBusy\(button, true, "Generating…"\)/);
  assert.match(APP_STYLES, /@keyframes spinner-rotate/);
  assert.match(APP_STYLES, /\.spinner\{[^}]*border-right-color:transparent/);
  assert.match(APP_STYLES, /\.is-loading>\.spinner,\.state-loading>\.spinner\{align-self:center;margin-top:0\}/);
  assert.match(APP_STYLES, /\.state-loading,\.repository-sync-alert\.is-loading\{align-items:center\}/);
  assert.match(APP_STYLES, /\.topbar-readiness\.is-loading \.topbar-readiness-copy>strong\{display:flex;align-items:center;justify-content:center\}/);
  assert.match(APP_STYLES, /@media\(prefers-reduced-motion:reduce\)/);
});

test("restores a loading button's prior disabled state", () => {
  const start = APP_SCRIPT.indexOf("function loadingIndicator");
  const end = APP_SCRIPT.indexOf("start().catch", start);
  const source = APP_SCRIPT.slice(start, end);
  const harness = new Function(`
    const esc = String;
    ${source}
    return { setButtonBusy };
  `)();
  const makeButton = (disabled) => {
    const classes = new Set();
    const attributes = new Map();
    return {
      disabled,
      dataset: {},
      innerHTML: "Save",
      textContent: "Save",
      classList: {
        add: (value) => classes.add(value),
        remove: (value) => classes.delete(value)
      },
      setAttribute: (name, value) => attributes.set(name, value),
      removeAttribute: (name) => attributes.delete(name)
    };
  };

  const enabledButton = makeButton(false);
  harness.setButtonBusy(enabledButton, true, "Saving…");
  assert.equal(enabledButton.disabled, true);
  harness.setButtonBusy(enabledButton, false);
  assert.equal(enabledButton.disabled, false);
  assert.equal(enabledButton.innerHTML, "Save");

  const disabledButton = makeButton(true);
  harness.setButtonBusy(disabledButton, true, "Saving…");
  harness.setButtonBusy(disabledButton, false);
  assert.equal(disabledButton.disabled, true);
});

test("restores dialog controls after a failed mutation", () => {
  const helperStart = APP_SCRIPT.indexOf("function loadingIndicator");
  const helperEnd = APP_SCRIPT.indexOf("start().catch", helperStart);
  const mutationStart = APP_SCRIPT.indexOf("function setMutationBusy");
  const mutationEnd = APP_SCRIPT.indexOf("function showError", mutationStart);
  const source = APP_SCRIPT.slice(helperStart, helperEnd) + APP_SCRIPT.slice(mutationStart, mutationEnd);
  const harness = new Function(`
    const esc = String;
    ${source}
    return { setMutationBusy };
  `)();
  const makeControl = (disabled) => {
    const classes = new Set();
    const attributes = new Map();
    return {
      disabled,
      dataset: {},
      innerHTML: "Save",
      textContent: "Save",
      classList: {
        add: (value) => classes.add(value),
        remove: (value) => classes.delete(value)
      },
      setAttribute: (name, value) => attributes.set(name, value),
      removeAttribute: (name) => attributes.delete(name)
    };
  };
  const button = makeControl(false);
  const input = makeControl(false);
  const lockedInput = makeControl(true);
  const controls = [button, input, lockedInput];
  const dialog = {
    dataset: {},
    querySelector: (selector) => selector.includes("#save-record") ? button : null,
    querySelectorAll: () => controls
  };

  harness.setMutationBusy(dialog, true, "Saving…", "Save");
  harness.setMutationBusy(dialog, false, "", "Save");

  assert.equal(button.disabled, false);
  assert.equal(input.disabled, false);
  assert.equal(lockedInput.disabled, true);
  assert.equal(button.textContent, "Save");
});

test("clears review revision binding busy state after a request failure", async () => {
  const helperStart = APP_SCRIPT.indexOf("function loadingIndicator");
  const helperEnd = APP_SCRIPT.indexOf("start().catch", helperStart);
  const bindStart = APP_SCRIPT.indexOf("async function bindCurrentReviewRevisions");
  const bindEnd = APP_SCRIPT.indexOf("function retentionUseReviewIds", bindStart);
  const source = APP_SCRIPT.slice(helperStart, helperEnd) + APP_SCRIPT.slice(bindStart, bindEnd);
  const classes = new Set();
  const attributes = new Map();
  const button = {
    disabled: false,
    dataset: {},
    innerHTML: "Bind current revisions",
    textContent: "Bind current revisions",
    classList: {
      add: (value) => classes.add(value),
      remove: (value) => classes.delete(value)
    },
    setAttribute: (name, value) => attributes.set(name, value),
    removeAttribute: (name) => attributes.delete(name)
  };
  const dialog = {
    querySelectorAll: (selector) => selector.includes("informationTypeIds")
      ? [{ value: "information-type-customer" }]
      : selector.includes("scopeResourceIds")
        ? [{ value: "system-app" }]
        : [],
    querySelector: (selector) => selector.includes("scheduleDocumentId")
      ? { value: "document-retention" }
      : null
  };
  const harness = new Function("dependencies", `
    const esc = String;
    const localFetch = dependencies.localFetch;
    const pendingStateFetch = dependencies.localFetch;
    const responseMessage = async () => "request failed";
    const retentionUseReviewIds = () => [];
    ${source}
    return { bindCurrentReviewRevisions };
  `)({ localFetch: async () => ({ ok: false }) });

  await assert.rejects(() => harness.bindCurrentReviewRevisions(dialog, button), /request failed/);

  assert.equal(button.disabled, false);
  assert.equal(button.innerHTML, "Bind current revisions");
  assert.equal(classes.has("is-loading"), false);
  assert.equal(attributes.has("aria-busy"), false);
});

test("clears repository busy state after a failed trunk mutation refreshes state", async () => {
  const start = APP_SCRIPT.indexOf("async function localFetch");
  const end = APP_SCRIPT.indexOf("async function fetchJson", start);
  const source = APP_SCRIPT.slice(start, end);
  const classes = new Set();
  const attributes = new Map();
  const chip = {
    isConnected: true,
    innerHTML: '<span class="status-dot good"></span>Ready',
    classList: {
      add: (value) => classes.add(value),
      remove: (value) => classes.delete(value)
    },
    setAttribute: (name, value) => attributes.set(name, value),
    removeAttribute: (name) => attributes.delete(name)
  };
  let requests = 0;
  let renders = 0;
  let routeLoads = 0;
  let polls = 0;
  const harness = new Function("dependencies", `
    let state = dependencies.state;
    let programSelectionGeneration = 0;
    const location = { origin: "http://localhost" };
    const document = { querySelector: () => dependencies.chip };
    const fetch = dependencies.fetch;
    const loadingIndicator = (label) => "spinner:" + label;
    const repositoryStatusTone = () => "warn";
    const normalizeAppState = (value) => value;
    const render = dependencies.render;
    const loadStateForRoute = dependencies.loadStateForRoute;
    const scheduleRepositorySyncPoll = dependencies.scheduleRepositorySyncPoll;
    const esc = String;
    ${source}
    return { localFetch, state: () => state };
  `)({
    chip,
    state: { selectedProgramId: "program-main", repository: { mode: "trunk" } },
    fetch: async () => {
      requests += 1;
      if (requests === 1) return { ok: false, status: 500 };
      return {
        ok: true,
        json: async () => ({
          selectedProgramId: "program-main",
          repository: { mode: "trunk", status: "syncing", label: "Syncing" }
        })
      };
    },
    render: () => { renders += 1; },
    loadStateForRoute: () => { routeLoads += 1; },
    scheduleRepositorySyncPoll: () => { polls += 1; }
  });

  const response = await harness.localFetch("/api/resource/person/person-owner", { method: "PUT" });

  assert.equal(response.status, 500);
  assert.equal(requests, 2);
  assert.equal(classes.has("is-loading"), false);
  assert.equal(attributes.has("aria-busy"), false);
  assert.match(chip.innerHTML, /Syncing/);
  assert.equal(harness.state().repository.status, "syncing");
  assert.equal(renders, 0);
  assert.equal(routeLoads, 0);
  assert.equal(polls, 1);
});

test("discards a failed mutation recovery after the active program changes", async () => {
  const start = APP_SCRIPT.indexOf("async function localFetch");
  const end = APP_SCRIPT.indexOf("async function fetchJson", start);
  const source = APP_SCRIPT.slice(start, end);
  const classes = new Set();
  const attributes = new Map();
  const chip = {
    isConnected: true,
    innerHTML: '<span class="status-dot good"></span>Program A ready',
    classList: {
      add: (value) => classes.add(value),
      remove: (value) => classes.delete(value)
    },
    setAttribute: (name, value) => attributes.set(name, value),
    removeAttribute: (name) => attributes.delete(name)
  };
  let resolveMutation;
  let resolveRecovery;
  let requests = 0;
  let polls = 0;
  const programB = {
    selectedProgramId: "program-b",
    repository: { mode: "trunk", status: "synced", label: "Program B ready" }
  };
  const harness = new Function("dependencies", `
    let state = dependencies.state;
    let programSelectionGeneration = 0;
    const location = { origin: "http://localhost" };
    const document = { querySelector: () => dependencies.chip };
    const fetch = dependencies.fetch;
    const loadingIndicator = (label) => "spinner:" + label;
    const repositoryStatusTone = () => "warn";
    const normalizeAppState = (value) => value;
    const scheduleRepositorySyncPoll = dependencies.scheduleRepositorySyncPoll;
    const esc = String;
    ${source}
    return {
      localFetch,
      state: () => state,
      switchProgram: (value) => {
        programSelectionGeneration += 1;
        state = value;
      }
    };
  `)({
    chip,
    state: {
      selectedProgramId: "program-a",
      repository: { mode: "trunk", status: "synced", label: "Program A ready" }
    },
    fetch: () => {
      requests += 1;
      return new Promise((resolve) => {
        if (requests === 1) resolveMutation = resolve;
        else resolveRecovery = resolve;
      });
    },
    scheduleRepositorySyncPoll: () => { polls += 1; }
  });

  const pending = harness.localFetch("/api/resource/person/person-owner", { method: "PUT" });
  resolveMutation({ ok: false, status: 500 });
  await new Promise((resolve) => setImmediate(resolve));
  harness.switchProgram(programB);
  resolveRecovery({
    ok: true,
    json: async () => ({
      selectedProgramId: "program-a",
      repository: { mode: "trunk", status: "syncing", label: "Program A syncing" }
    })
  });
  const response = await pending;

  assert.equal(response.status, 500);
  assert.equal(harness.state(), programB);
  assert.equal(polls, 0);
  assert.equal(classes.has("is-loading"), false);
  assert.equal(attributes.has("aria-busy"), false);
  assert.match(chip.innerHTML, /Program A ready/);
});

test("ends supplemental history loading after a request failure", async () => {
  const start = APP_SCRIPT.indexOf("async function loadResourceHistory");
  const end = APP_SCRIPT.indexOf("function refreshExpiredAppState", start);
  const source = APP_SCRIPT.slice(start, end);
  let renders = 0;
  const state = {
    stateToken: "token-a",
    resources: [{
      record: { type: "person", id: "person-owner" },
      historyLoaded: false
    }]
  };
  const harness = new Function("dependencies", `
    const state = dependencies.state;
    const resourceDetailRequests = new Map();
    const localFetch = dependencies.localFetch;
    const pendingStateFetch = dependencies.localFetch;
    const refreshExpiredAppState = async () => {};
    const responseMessage = async () => "request failed";
    const parseRoute = () => ({ name: "detail", type: "person", id: "person-owner" });
    const render = dependencies.render;
    const loadStateForRoute = () => {};
    ${source}
    return { loadResourceHistory };
  `)({
    state,
    localFetch: async () => { throw new Error("history unavailable"); },
    render: () => { renders += 1; }
  });

  await harness.loadResourceHistory("person", "person-owner");

  assert.equal(state.resources[0].historyLoaded, true);
  assert.equal(state.resources[0].historyError, "history unavailable");
  assert.equal(renders, 1);
  assert.match(APP_SCRIPT, /entry\.historyError[\s\S]*File history is unavailable\. Reload the record to try again/);
});

test("ignores a supplemental history failure from a stale state snapshot", async () => {
  const start = APP_SCRIPT.indexOf("async function loadResourceHistory");
  const end = APP_SCRIPT.indexOf("function refreshExpiredAppState", start);
  const source = APP_SCRIPT.slice(start, end);
  let rejectHistory;
  const freshEntry = {
    record: { type: "person", id: "person-owner" },
    historyLoaded: false
  };
  const harness = new Function("dependencies", `
    let state = dependencies.state;
    const resourceDetailRequests = new Map();
    const localFetch = dependencies.localFetch;
    const pendingStateFetch = dependencies.localFetch;
    const refreshExpiredAppState = async () => {};
    const responseMessage = async () => "request failed";
    const parseRoute = () => ({ name: "detail", type: "person", id: "person-owner" });
    const render = dependencies.render;
    const loadStateForRoute = () => {};
    ${source}
    return {
      loadResourceHistory,
      replaceState: (value) => { state = value; }
    };
  `)({
    state: {
      stateToken: "token-a",
      resources: [{ record: { type: "person", id: "person-owner" }, historyLoaded: false }]
    },
    localFetch: () => new Promise((resolve, reject) => { rejectHistory = reject; }),
    render: () => { throw new Error("stale history failure must not render"); }
  });

  const pending = harness.loadResourceHistory("person", "person-owner");
  await new Promise((resolve) => setImmediate(resolve));
  harness.replaceState({ stateToken: "token-b", resources: [freshEntry] });
  rejectHistory(new Error("old request failed"));
  await pending;

  assert.equal(freshEntry.historyLoaded, false);
  assert.equal(freshEntry.historyError, undefined);
});

test("shows onboarding draft progress on the draft button", () => {
  const helperStart = APP_SCRIPT.indexOf("function loadingIndicator");
  const helperEnd = APP_SCRIPT.indexOf("start().catch", helperStart);
  const busyStart = APP_SCRIPT.indexOf("function setOnboardingBusy");
  const busyEnd = APP_SCRIPT.indexOf("function positionOnboardingDialog", busyStart);
  const source = APP_SCRIPT.slice(helperStart, helperEnd) + APP_SCRIPT.slice(busyStart, busyEnd);
  const makeControl = (text) => ({
    disabled: false,
    dataset: {},
    innerHTML: text,
    textContent: text,
    classList: { add: () => {}, remove: () => {} },
    setAttribute: () => {},
    removeAttribute: () => {}
  });
  const draft = makeControl("Save as planned");
  const next = makeControl("Confirm scope");
  const skip = makeControl("Skip onboarding");
  const controls = [draft, next, skip];
  const harness = new Function("dependencies", `
    const esc = String;
    let onboardingDialog = dependencies.dialog;
    let onboardingStillWorkingTimer = null;
    let onboardingBusy = false;
    const onboardingStep = 0;
    const onboardingSteps = () => [{}, {}];
    const renderOnboardingStep = () => {};
    ${source}
    return { setOnboardingBusy };
  `)({
    dialog: {
      querySelectorAll: () => controls,
      querySelector: (selector) => selector.includes('data-onboarding="draft"')
        ? draft
        : selector.includes('data-onboarding="next"')
          ? next
          : selector.includes('data-onboarding="skip"')
            ? skip
            : null
    }
  });

  harness.setOnboardingBusy(true, "Saving draft…");

  assert.match(draft.innerHTML, /spinner:|class="spinner"/);
  assert.equal(next.innerHTML, "Confirm scope");
});

test("uses compact topbar spacing on wide and narrow screens", () => {
  assert.match(APP_STYLES, /\.topbar\{height:63px\}/);
  assert.match(APP_STYLES, /\.search\{height:39px;max-width:240px/);
  assert.match(APP_STYLES, /@media\(max-width:920px\)\{\.topbar-status>\.validation-chip,\.topbar-status>\.repo-chip\{display:none\}\}/);
  assert.match(APP_STYLES, /@media\(max-width:760px\)\{\.topbar\{height:56px\}/);
  assert.match(APP_STYLES, /@media\(max-width:760px\)\{\.topbar\{height:56px\}\.topbar>div:first-of-type\{display:none\}\.topbar-readiness/);
});

test("moves global search into the mobile navigation drawer", () => {
  assert.match(APP_SCRIPT, /class="search mobile-sidebar-search"/);
  assert.match(APP_SCRIPT, /class="search topbar-search"/);
  assert.match(APP_SCRIPT, /const searches = \[\.\.\.root\.querySelectorAll\("\[data-global-search\]"\)\]/);
  assert.match(APP_SCRIPT, /if \(search\.closest\("\.sidebar"\)\) setNavigation\(false\)/);
  assert.match(APP_SCRIPT, /const mobile = window\.matchMedia\("\(max-width: 760px\)"\)\.matches/);
  assert.match(APP_STYLES, /@media\(max-width:1100px\)\{\.topbar-search\{display:none\}/);
  assert.match(APP_STYLES, /\.sidebar \.mobile-sidebar-search\{display:flex/);
});

test("uses the larger interface type scale", () => {
  assert.match(APP_STYLES, /\.nav-stage-copy strong\{font-size:12px/);
  assert.match(APP_STYLES, /\.button\{[^}]*font-size:14\.4px/);
  assert.match(APP_STYLES, /\.record-table\{[^}]*font-size:13\.2px/);
  assert.match(APP_STYLES, /\.markdown p,\.markdown li\{font-size:15\.6px/);
  assert.match(APP_STYLES, /\.page-intro h2,\.detail-head h2\{[^}]*font-size:37\.2px/);
});

test("persists each sidebar group state between page renders", () => {
  assert.match(APP_SCRIPT, /const NAV_GROUP_STORAGE_KEY = "filegrc\.sidebar\.groups\.v3"/);
  assert.match(APP_SCRIPT, /window\.localStorage\.getItem\(NAV_GROUP_STORAGE_KEY\)/);
  assert.match(APP_SCRIPT, /navigationGroupState\[stage\.id\] \?\? currentStage\?\.id === stage\.id/);
  assert.match(APP_SCRIPT, /navigationGroupState\[sectionKey\] \?\? \(sectionCurrent \|\| section\.defaultOpen\)/);
  assert.match(APP_SCRIPT, /querySelectorAll\("\.nav-toggle, \.nav-subgroup-toggle"\)/);
  assert.match(APP_SCRIPT, /setNavigationGroupOpen\(group\.dataset\.group, open\)/);
  assert.match(APP_SCRIPT, /window\.localStorage\.setItem\(NAV_GROUP_STORAGE_KEY, JSON\.stringify\(navigationGroupState\)\)/);
});

test("uses a black page canvas in dark mode", () => {
  assert.match(APP_STYLES, /@media\(prefers-color-scheme:dark\)\{\s*:root\{[^}]*--paper:#000;/);
  assert.match(APP_STYLES, /\.topbar\{background:rgba\(0,0,0,.9\)\}/);
  assert.match(APP_STYLES, /\.repository-override,\.repository-sync-alert\{border-color:#77612f;background:#382f19\}/);
  assert.match(APP_STYLES, /\.repository-override code\{color:#ffe2a3\}/);
  assert.match(APP_STYLES, /\.workflow-finding-status\.ready,[^}]*\.stage-page-completion-state,[^}]*\.readiness-state\.warn,[^}]*\.preparation-status\.later\{background:#483714;color:#ffd991\}/);
  assert.match(APP_STYLES, /\.workflow-finding-status\.overdue,[^}]*\.readiness-state\.bad,[^}]*\.preparation-status\.action\{background:#4a252a;color:#ffb5ad\}/);
  assert.match(APP_STYLES, /\.workflow-finding-status\.complete,[^}]*\.stage-page-completion-state\.complete,[^}]*\.readiness-state\.good,[^}]*\.preparation-status\.complete\{background:#173b2b;color:#a8edc4\}/);
  assert.match(APP_STYLES, /\.badge\.status-overdue,\.badge\.status-blocked\{background:#4a252a;color:#ffb5ad\}/);
  assert.match(APP_STYLES, /\.stage-page-card\.complete,\.evidence-map-card\.complete\{border-color:#315f48\}/);
  assert.match(APP_STYLES, /\.evidence-map-source\.complete\{border-color:#315f48;background:#183426\}/);
  assert.match(APP_STYLES, /\.operation-tracking\.running strong\{color:#a8edc4\}/);
});

test("centers close icons without relying on font metrics", () => {
  assert.match(APP_STYLES, /\.icon-button\{position:relative;display:grid;place-items:center;padding:0;/);
  assert.match(APP_STYLES, /\.icon-button:before,\.icon-button:after\{content:"";position:absolute;width:13px;height:2px;/);
  assert.match(APP_STYLES, /\.nav-close\{font-size:0\}/);
  assert.match(APP_STYLES, /\.nav-close:before,\.nav-close:after\{content:"";position:absolute;width:13px;height:2px;/);
});

test("uses the shared blue gradient and follows the browser color scheme", () => {
  assert.match(renderIndex(), /<meta name="color-scheme" content="light dark">/);
  assert.match(APP_STYLES, /--primary-gradient:linear-gradient\(135deg,#000070 0%,#000035 60%\)/);
  assert.match(APP_STYLES, /\.sidebar\{background:var\(--sidebar\);color:#eef1ff\}/);
  assert.match(APP_SCRIPT, /<img class="mark" src="\.\/logo-mark-white\.png" alt="" width="39" height="39">/);
  assert.match(APP_STYLES, /\.button\.primary\{background:var\(--primary-gradient\);border-color:#000070;color:#fff\}/);
  assert.match(APP_STYLES, /@media\(prefers-color-scheme:dark\)/);
});

test("places record context left of Markdown on wide screens", () => {
  assert.match(APP_STYLES, /@media\(min-width:761px\)\{\.detail-grid\{grid-template-columns:minmax\(270px,1fr\) minmax\(0,2fr\)\}/);
  assert.match(APP_STYLES, /\.detail-grid aside\{grid-column:1;grid-row:1\}/);
  assert.match(APP_STYLES, /\.detail-main\{grid-column:2;grid-row:1\}/);
  assert.match(APP_STYLES, /\.detail-grid\{grid-template-columns:1fr\}/);
});

test("uses the full detail width when a record has no authored body", () => {
  const detailSource = APP_SCRIPT.slice(APP_SCRIPT.indexOf("function renderDetail"), APP_SCRIPT.indexOf("function recordNarrative"));
  assert.match(detailSource, /const hasRecordBody = Boolean\(narrativeContent \|\| markdownContent\)/);
  assert.match(detailSource, /const detailMain = hasRecordBody/);
  assert.match(detailSource, /detail-grid-structured/);
  assert.match(detailSource, /function renderDetailSupport/);
  assert.match(detailSource, /name: "guidance", content: workflowPanel/);
  assert.match(detailSource, /name: "record", content: metadataPanel \+ attachmentPanel/);
  assert.doesNotMatch(detailSource, /name: "relationships"/);
  assert.doesNotMatch(detailSource, /const historyPanel =/);
  assert.match(detailSource, /class="detail-support-columns"/);
  assert.doesNotMatch(detailSource, /Add Record Markdown when this record needs context beyond its structured fields/);
  assert.doesNotMatch(detailSource, /<h3>Record<\/h3>/);
  assert.match(APP_STYLES, /\.detail-grid\.detail-grid-structured\{grid-template-columns:1fr\}/);
  assert.match(APP_STYLES, /\.detail-grid-structured \.detail-support-columns\{grid-template-columns:repeat\(2,minmax\(0,1fr\)\)/);
  assert.match(APP_STYLES, /\.detail-support-stack\{display:grid;min-width:0;gap:14px;align-content:start\}/);
});

test("moves low-frequency record utilities into the header overflow menu", () => {
  assert.match(APP_SCRIPT, /class="record-overflow"/);
  assert.match(APP_SCRIPT, /aria-label="More record actions"/);
  assert.match(APP_SCRIPT, /<svg viewBox="0 0 18 4" aria-hidden="true"><circle cx="2" cy="2" r="2"><\/circle><circle cx="9" cy="2" r="2"><\/circle><circle cx="16" cy="2" r="2"><\/circle><\/svg>/);
  assert.match(APP_SCRIPT, /data-record-modal="info">Record info/);
  assert.match(APP_SCRIPT, /data-record-modal="connections">Connections/);
  assert.match(APP_SCRIPT, /data-record-modal="history"/);
  assert.match(APP_SCRIPT, /data-delete-resource>Delete record/);
  assert.match(APP_SCRIPT, /function openRecordUtilityDialog\(entry, view\)/);
  assert.match(APP_SCRIPT, /<dt>Record ID<\/dt>/);
  assert.match(APP_SCRIPT, /<dt>Source file<\/dt>/);
  assert.match(APP_SCRIPT, /<dt>Workspace revision<\/dt>/);
  assert.match(APP_SCRIPT, /<summary>View raw JSON<\/summary>/);
  assert.match(APP_SCRIPT, /personParticipation\(entry, true\) \+ resourceConnections\(entry, true\)/);
  assert.match(APP_SCRIPT, /if \(overflowMenu\.contains\(event\.target\)\) return/);
  assert.match(APP_SCRIPT, /document\.removeEventListener\("click", dismissOnOutsideClick\)/);
  assert.match(APP_SCRIPT, /recordOverflowCleanup = stopOutsideDismissal/);
  assert.match(APP_SCRIPT, /event\.key !== "Escape" \|\| !overflowMenu\.open/);
  assert.match(APP_SCRIPT, /!\["id", "type", "title", "extensions"\]\.includes\(name\)/);
  assert.match(APP_SCRIPT, /const recordFieldsPanel = visible\.length/);
  assert.match(APP_SCRIPT, /<dl class="metadata">' \+ visible\.map/);
  assert.match(APP_STYLES, /\.record-overflow-menu\{position:absolute;z-index:12/);
  assert.match(APP_STYLES, /\.actions\{align-items:center;justify-content:flex-end;flex-wrap:wrap\}/);
  assert.match(APP_STYLES, /\.record-overflow\{position:relative;flex:0 0 auto;margin-left:auto\}/);
  assert.match(APP_STYLES, /\.record-overflow>summary svg\{display:block;width:18px;height:4px;fill:currentColor\}/);
  assert.doesNotMatch(APP_STYLES, /\.record-overflow>summary span\{[^}]*top:/);
  assert.match(APP_STYLES, /\.record-utility-dialog\{width:min\(680px/);
});

test("keeps metadata labels separate and structured details out of the narrative sidebar", () => {
  assert.match(APP_SCRIPT, /metadataPanel: hasStructuredMetadata \? "" : recordFieldsPanel/);
  assert.match(APP_STYLES, /\.detail-grid>\.detail-metadata-wide\{grid-column:1\/-1\}/);
  assert.match(APP_STYLES, /\.metadata>div:has\(>dd>\.object-value-list\)\{grid-template-columns:minmax\(0,1fr\)\}/);
  assert.match(APP_STYLES, /\.metadata>div\{grid-template-columns:minmax\(140px,1fr\) minmax\(0,2\.5fr\)\}/);
  assert.match(APP_STYLES, /\.metadata dt\{min-width:0;overflow-wrap:anywhere\}/);
});

test("renders nested relationship values without exposing raw JSON", () => {
  assert.match(APP_SCRIPT, /function formatObjectArray\(items, objectType, compact = false\)/);
  assert.match(APP_SCRIPT, /definition\?\.items === "object"\) return formatObjectArray/);
  assert.match(APP_SCRIPT, /controlLaunchState\(entry\.record\.id\) \|\| displayStatus\(entry\.record\)/);
  assert.match(APP_STYLES, /\.object-value-list\{display:grid;gap:7px\}/);
});

test("nested model detail renders account decisions, typed facts and escaped text recursively", async () => {
  const source = APP_SCRIPT.slice(APP_SCRIPT.indexOf("function formatObjectArray"), APP_SCRIPT.indexOf("function workQueueScheduleStatus"));
  const model = JSON.parse(await readFile(new URL("../model/v13.json", import.meta.url), "utf8"));
  const escape = (value) => String(value).replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll('"', "&quot;");
  const context = {
    state: { model }, esc: escape, humanize: value => value, properCase: value => value,
    pluralize: value => value, formatReference: value => '<a href="#' + escape(value) + '">' + escape(value) + '</a>',
    formatCalendarDate: value => 'date:' + value, formatLocalDateTime: value => 'time:' + value
  };
  const rows = [{ componentId: "component-provider", boundary: "direct", populationEvidenceId: "evidence-population", accounts: [
    { accountReference: "row-1<script>", disposition: "authorized", subjectId: "person-owner", authorizationKind: "access-grant", accessGrantIds: ["access-grant-owner"] },
    { accountReference: "row-2", disposition: "authorized", subjectId: "service-account-job", authorizationKind: "service-account-inventory" },
    { accountReference: "row-3", disposition: "provider-managed", rationale: "Bounded <provider> role" }
  ] }];
  context.rows = rows;
  const output = vm.runInNewContext(source + '\nformatObjectArray(rows, "provider-access-reconciliation")', context);
  for (const value of ["row-1&lt;script>", "row-2", "row-3", "#person-owner", "#service-account-job", "#access-grant-owner", "Bounded &lt;provider> role"]) assert.ok(output.includes(value), value);
  assert.doesNotMatch(output, /\[object Object\]|<script>|<provider>/);
  model.objectTypes["nested-detail-test"] = { properties: { detail: { type: "object", objectType: "typed-detail-test" }, unknown: { type: "object", objectType: "json-map" } } };
  model.objectTypes["typed-detail-test"] = { properties: { on: { type: "date" }, at: { type: "timestamp" }, enabled: { type: "boolean" }, labels: { type: "array", items: "string" } } };
  context.rows = [{ detail: { on: "2026-10-15", at: "2026-10-15T12:00:00Z", enabled: false, labels: ["<unsafe>", "plain"] }, unknown: { note: "<escaped>" } }];
  const typed = vm.runInNewContext(source + '\nformatObjectArray(rows, "nested-detail-test")', context);
  for (const value of ["date:2026-10-15", "time:2026-10-15T12:00:00Z", "No", "&lt;unsafe>", "&lt;escaped>"]) assert.ok(typed.includes(value), value);
  assert.doesNotMatch(typed, /\[object Object\]|<unsafe>|<escaped>/);
  assert.ok(typed.includes("note"), "Typed dictionaries retain their keys and values");
  const compact = vm.runInNewContext(source + '\nformatObjectArray(rows, "nested-detail-test", true)', context);
  assert.ok(compact.includes("date:2026-10-15"));
});

test("uses model-driven controls for fixed-shape object fields", () => {
  assert.match(APP_SCRIPT, /schema\?\.additionalProperties === false/);
  assert.match(APP_SCRIPT, /function objectPropertyFields\(schema, value = \{\}\)/);
  assert.match(APP_SCRIPT, /property\.label \|\| humanize\(name\)/);
  assert.match(APP_SCRIPT, /function readStructuredObject\(container\)/);
  assert.match(APP_SCRIPT, /wireStructuredObjectEditors\(dialog\)/);
  assert.match(APP_SCRIPT, /return fieldWrap\(name, "structured-object"/);
  assert.match(APP_STYLES, /\.structured-object-fields\{display:grid;grid-template-columns:repeat\(2,minmax\(0,1fr\)\)/);
  assert.match(APP_SCRIPT, /nested\?\.additionalProperties\?\.type === "string"/);
  assert.match(APP_SCRIPT, /function stringMapEditor\(value = \{\}, name = "item", bindCurrent = false(?:, [^)]*)?\)/);
  assert.match(APP_SCRIPT, /Bind current revisions/);
  assert.match(APP_SCRIPT, /function renderRetentionScheduleIssues\(\)/);
  assert.match(APP_SCRIPT, /function readStringMap\(container\)/);
  assert.match(APP_SCRIPT, /const label = property\.label \|\| humanize\(name\.replace/);
  assert.match(APP_STYLES, /\.string-map-row\{display:grid;grid-template-columns:minmax\(0,1fr\) minmax\(0,1fr\) auto/);
  assert.match(APP_SCRIPT, /typeof value === "object" && !Array\.isArray\(value\) && !Object\.keys\(value\)\.length/);
  assert.match(APP_SCRIPT, /field\.relation \|\| state\.model\.relationGroups\?\.\[field\.relationGroup\]/);
});

test("uses a concise record edit action", () => {
  assert.match(APP_SCRIPT, /id="edit-resource">Edit<\/button>/);
  assert.doesNotMatch(APP_SCRIPT, /id="edit-resource">Edit record<\/button>/);
});

test("aligns list and record page headers", () => {
  assert.match(APP_SCRIPT, /class="detail-head"><div><div class="breadcrumbs header-breadcrumbs"/);
  assert.doesNotMatch(APP_SCRIPT, /class="type-pill"/);
  assert.match(APP_STYLES, /\.page-intro,\.detail-head\{align-items:center;margin-bottom:12px\}/);
  assert.match(APP_STYLES, /\.actions\{align-items:center;justify-content:flex-end;flex-wrap:wrap\}/);
  assert.match(APP_STYLES, /\.page-guide\{[^}]*margin:0;/);
  assert.doesNotMatch(APP_STYLES, /\.page-guide\{margin-top:-/);
  assert.match(APP_STYLES, /\.detail-head h2\{margin:7px 0\}/);
  assert.match(APP_STYLES, /\.detail-head \.header-breadcrumbs\{margin:0;font-size:10\.8px;line-height:normal;min-height:11px;align-items:center\}/);
});

test("places list filters before the create action in the page header", () => {
  const listSource = APP_SCRIPT.slice(APP_SCRIPT.indexOf("function renderList"), APP_SCRIPT.indexOf("function renderDetail"));
  assert.match(listSource, /const listTools = '<div class="list-tools list-header-tools">/);
  assert.match(listSource, /records<\/span>' \+ applicabilityButton \+ createButton \+ '<\/div>'/);
  assert.match(listSource, /\+ listTools \+ '<\/div>' \+ resourceGuide\(type, relatedGuidance\)/);
  assert.match(APP_STYLES, /\.list-header-tools\{flex:1;justify-content:flex-end;margin:0 0 0 28px\}/);
  assert.match(APP_STYLES, /\.page-intro>\.list-header-tools\{justify-content:flex-start;margin:15px 0 0\}/);
});

test("provides model-driven Record Markdown without exposing its path", () => {
  assert.match(APP_SCRIPT, /function recordContentDefinition\(type\)/);
  assert.match(APP_SCRIPT, /!definition \|\| !config\?\.slot \|\| definition\.markdown/);
  assert.match(APP_SCRIPT, /data-record-content/);
  assert.match(APP_SCRIPT, /Add Record Markdown/);
  assert.match(APP_SCRIPT, /markdownPathFor\(updated\.type, updated\.id, recordContent\.slot\)/);
  assert.doesNotMatch(APP_SCRIPT, /data-field-group="' \+ esc\(markdown\.name\)/);
  assert.match(APP_SCRIPT, /entry\.content\[recordContent\.slot\]/);
  assert.match(APP_STYLES, /\.record-content-details\{/);
});

test("uses semantic nesting within the readiness sidebar", () => {
  assert.match(APP_SCRIPT, /const SHARED_PROGRAM_STAGES = \[/);
  assert.match(APP_SCRIPT, /let READINESS_STAGES = SHARED_PROGRAM_STAGES\.map/);
  assert.deepEqual(
    PROGRAM_PATH.map(({ number, title, description }) => ({ number, title, description })),
    [
      { number: 1, title: "Define Scope", description: "Ownership, criteria, and service boundary" },
      { number: 2, title: "Approve Policies", description: "Approve governed content and retention decisions" },
      { number: 3, title: "Implement Controls", description: "Implement and prepare to operate" },
      { number: 4, title: "Operate the Program", description: "Run the work and retain dated proof" },
      { number: 5, title: "Audit", description: "Firm, formal period, fieldwork, and report" }
    ]
  );
  const scopeStage = PROGRAM_PATH.find(({ id }) => id === "scope");
  const operationStage = PROGRAM_PATH.find(({ id }) => id === "run");
  const auditStage = PROGRAM_PATH.find(({ id }) => id === "audit");
  const section = (stage, title) => stage.sections.find((candidate) => candidate.title === title);
  assert.deepEqual(section(scopeStage, "System Boundary").types, ["system", "component", "vendor", "classification", "information-type"]);
  assert.equal(section(scopeStage, "Dependencies"), undefined);
  assert.deepEqual(section(scopeStage, "Program and Criteria").types, ["program", "framework", "requirement", "commitment", "requirement-mapping"]);
  assert.deepEqual(PROGRAM_PATH[1].sections.map(({ title }) => title), ["Policies", "Data Retention Schedule"]);
  assert.equal(PROGRAM_PATH[1].sections[0].relatedLinks[0].href, "#/policies");
  assert.equal(section(PROGRAM_PATH[1], "Data Retention Schedule").utility, "retention-schedule");
  assert.deepEqual(PROGRAM_PATH[2].sections.map(({ title }) => title), ["Controls", "Complementary Controls", "Evidence Sources", "Obligations"]);
  assert.equal(section(PROGRAM_PATH[2], "Evidence Sources").utility, "evidence-sources");
  assert.equal(section(PROGRAM_PATH[1], "Policies").relatedLinks[0].type, "policy");
  assert.equal(section(auditStage, "Fieldwork").relatedLinks[0].type, "document");
  assert.deepEqual(section(operationStage, "Risk").types, ["risk-assessment", "risk"]);
  assert.ok(scopeStage.sections.findIndex(({ id }) => id === "criteria") < scopeStage.sections.findIndex(({ id }) => id === "boundary"));
  assert.equal(scopeStage.resourceTypes.includes("risk"), false);
  assert.deepEqual(section(operationStage, "Assets and Vendors").types, ["asset", "vendor-review"]);
  assert.deepEqual(section(operationStage, "Work Queue").types, ["obligation-event", "data-request"]);
  assert.deepEqual(section(operationStage, "Evidence Artifacts").types, ["evidence"]);
  assert.deepEqual(section(operationStage, "Access and Training Completion").types, ["service-account", "access-grant", "access-review", "attestation"]);
  assert.deepEqual(section(auditStage, "Engagement").types, ["audit", "audit-request"]);
  assert.deepEqual(section(auditStage, "Fieldwork").types, ["audit-population", "control-test"]);
  assert.match(APP_SCRIPT, /\}\)\.join\(""\) \+ renderSidebarUtility\(section\.utility, route, direct\)/);
  assert.match(APP_SCRIPT, /for \(const type of section\.types\)[\s\S]*if \(section\.utility === "audit-packet"\) destinations\.push/);
  assert.ok(section(operationStage, "Governance").types.length);
  assert.match(APP_SCRIPT, /const direct = stage\.sections\.length === 1 \|\| sectionDestinations\(section\)\.length === 1/);
  assert.match(APP_SCRIPT, /if \(direct\) return links/);
  assert.match(APP_SCRIPT, /direct \? "nav-direct " : ""/);
  assert.match(APP_SCRIPT, /class="nav-group nav-stage /);
  assert.match(APP_SCRIPT, /class="nav-group nav-subgroup /);
  assert.match(APP_SCRIPT, /<button class="nav-subheading-row nav-subgroup-toggle" type="button"/);
  assert.match(APP_SCRIPT, /<span class="nav-subheading">/);
  assert.doesNotMatch(APP_SCRIPT, /class="nav-subheading [^"]*" href="#\/stage\//);
  assert.doesNotMatch(APP_SCRIPT, /class="nav-count"/);
  assert.match(APP_SCRIPT, /class="nav-control-slot"/);
  assert.doesNotMatch(APP_SCRIPT, /<span>Overview<\/span>/);
  assert.match(APP_SCRIPT, /class="nav-stage-number"/);
  assert.match(APP_SCRIPT, /class="brand"' \+ \(route\.name === "home" \? ' aria-current="page"'/);
  assert.doesNotMatch(APP_STYLES, /--nav-count-width/);
  assert.match(APP_STYLES, /--nav-control-width:14px/);
  assert.match(APP_STYLES, /\.nav-heading-row\{display:grid;grid-template-columns:minmax\(0,1fr\) 24px;gap:2px;align-items:stretch\}/);
  assert.match(APP_STYLES, /\.nav-heading-row>\.nav-heading\{display:grid;grid-template-columns:24px minmax\(0,1fr\)/);
  assert.match(APP_STYLES, /\.nav-stage-number\{display:grid;place-items:center/);
  assert.match(APP_STYLES, /\.nav-subheading-row\{display:grid;grid-template-columns:minmax\(0,1fr\) 22px;gap:2px;align-items:center;width:100%/);
  assert.match(APP_STYLES, /\.nav-toggle\{display:grid;place-items:center;width:24px;height:auto;min-height:100%/);
  assert.match(APP_STYLES, /\.nav-chevron\{display:block;width:12px;height:12px;place-self:center/);
  assert.match(APP_STYLES, /\.nav-stage>\.nav-items>a\.nav-direct\{[^}]*grid-template-columns:minmax\(0,1fr\) var\(--nav-control-width\)/);
  assert.doesNotMatch(APP_STYLES, /\.nav-count\{/);
  assert.match(APP_STYLES, /\.nav-group\.open>\.nav-heading-row \.nav-chevron,\.nav-group\.open>\.nav-subheading-row \.nav-chevron\{transform:rotate\(90deg\)\}/);
  assert.match(APP_SCRIPT, /href="#\/stage\/' \+ encodeURIComponent\(stage\.id\)/);
  assert.match(APP_SCRIPT, /class="nav-toggle nav-stage-toggle"/);
  assert.doesNotMatch(APP_SCRIPT, /class="nav-toggle nav-subtoggle"/);
  assert.match(APP_SCRIPT, /querySelectorAll\("\.nav-toggle, \.nav-subgroup-toggle"\)/);
  assert.match(APP_SCRIPT, /<svg class="nav-chevron" viewBox="0 0 12 12"/);
  assert.doesNotMatch(APP_SCRIPT, /<section class="nav-path"><p>Readiness path<\/p>/);
  assert.match(APP_SCRIPT, /function readinessStageForRoute\(route\)/);
  assert.match(APP_SCRIPT, /function renderOrganization\(main\)/);
  assert.match(APP_SCRIPT, /class="organization-nav /);
  assert.doesNotMatch(APP_SCRIPT, /<h3>People and Teams<\/h3>/);
  assert.deepEqual(section(scopeStage, "Program Ownership").types, ["person", "appointment", "team", "reporting-route-set"]);
  assert.match(section(scopeStage, "Program Ownership").steps.join(" "), /independent reviewer, and oversight team/);
  assert.match(APP_SCRIPT, /Renderer and Repository/);
  assert.match(APP_SCRIPT, /function readinessOverview\(\)/);
  assert.doesNotMatch(APP_SCRIPT, /#\/program-readiness/);
  assert.doesNotMatch(APP_SCRIPT, /function renderProgramReadiness/);
  assert.match(APP_SCRIPT, /function auditEngagementPrompt\(audit = null\)/);
  assert.match(APP_SCRIPT, /Optional: Engage a CPA Firm Early/);
  assert.match(APP_SCRIPT, /function recordNarrative\(record, fields\)/);
  assert.match(APP_SCRIPT, /function resourceConnections\(entry, expanded = false\)/);
  assert.match(APP_SCRIPT, /\.\.\.\(definition\.formFields \|\| \[\]\)/);
  assert.match(APP_SCRIPT, /Linked from /);
  assert.match(APP_SCRIPT, /Linked by /);
  assert.doesNotMatch(APP_SCRIPT, /definition\.legacy/);
  assert.match(APP_SCRIPT, /const relatedPeopleOnly = entry\.record\.type === "person"/);
  assert.match(APP_SCRIPT, /relatedPeopleOnly && connectedEntry\.record\.type !== "person"/);
  assert.match(APP_SCRIPT, /relatedPeopleOnly \? "Related people" : "Connections"/);
  assert.match(APP_SCRIPT, /Appointments and teams/);
  assert.match(APP_SCRIPT, /Assigned records/);
  assert.doesNotMatch(APP_SCRIPT, /Legacy fields need migration/);
  assert.match(APP_SCRIPT, /field === "sourceReference"/);
  assert.match(APP_SCRIPT, /function safeExternalUrl\(value\)/);
  assert.match(APP_SCRIPT, /\["http:", "https:"\]\.includes\(url\.protocol\)/);
  assert.match(APP_STYLES, /\.readiness-flow\{display:grid;grid-template-columns:repeat\(3/);
  assert.match(APP_STYLES, /\.record-prose\{max-width:790px\}/);
  assert.match(APP_STYLES, /\.connections\{display:grid\}/);
  assert.match(APP_STYLES, /\.external-source\{display:flex/);
  assert.match(APP_SCRIPT, /function resourceCreationAllowed\(type\)/);
  assert.match(APP_SCRIPT, /resourceCreationAllowed\(type\) \? '<button class="button primary"/);
  assert.match(APP_SCRIPT, /params\.get\("new"\) === "1"[\s\S]*resourceCreationAllowed\(type\)/);
  assert.match(APP_STYLES, /\.organization-grid\{display:grid;grid-template-columns:repeat\(2/);
});

test("keeps IDs behind the guided editor and generates them from titles", () => {
  assert.match(APP_SCRIPT, /function createResourceId/);
  assert.match(APP_SCRIPT, /createResourceId\(type, nextTitle/);
  assert.match(APP_SCRIPT, /titleLabel \|\| state\.model\.commonFields\.title\.label/);
  assert.match(APP_SCRIPT, /A stable ID and file name will be generated from this value/);
  assert.match(APP_SCRIPT, /labels\.slice\(0, -1\)\.join\(", "\) \+ ", or " \+ labels\.at\(-1\)/);
  assert.doesNotMatch(APP_SCRIPT, /\[\s*"id",\s*"title"/);
  assert.doesNotMatch(APP_SCRIPT, /state\.model\.resources\[record\.type\]\.title \+ " · " \+ record\.id/);
  assert.match(APP_SCRIPT, /function relationTypeLabel\(field, plural = false\)/);
  assert.match(APP_SCRIPT, /field\.relation \|\| field\.relationGroup/);
  assert.match(APP_SCRIPT, /field\.relation\.length > 3\) return plural \? "Resources" : "resource"/);
  assert.match(APP_SCRIPT, /field\.relation\.length > 3\) return "References supported records"/);
});

test("proper-cases enum displays and uses native required validation", () => {
  assert.match(APP_SCRIPT, /function properCase\(value\)/);
  assert.match(APP_SCRIPT, /esc\(properCase\(item\)\)/);
  assert.match(APP_SCRIPT, /field === "evidenceSourceKinds"\) return value\.map\(\(item\) => '<span class="tag choice-tag">' \+ esc\(properCase\(item\)\)/);
  assert.match(APP_SCRIPT, /esc\(filterOptionLabel\(value, type, name\)\)/);
  assert.match(APP_SCRIPT, /if \(definition\?\.type === "enum"\) return esc\(choiceLabel\(type, field, value\)\)/);
  assert.match(APP_SCRIPT, /status-' \+ esc\(String\(value\)\) \+ '">' \+ esc\(choiceLabel\(type, field, value\)\)/);
  assert.match(APP_SCRIPT, /status-' \+ status \+ '">' \+ esc\(properCase\(status\)\)/);
  assert.match(APP_SCRIPT, /esc\(choiceLabel\("evidence", "status", item\.status\)\) \+ ' · ' \+ esc\(properCase\(item\.artifactKind\)\)/);
  assert.match(APP_SCRIPT, /esc\(properCase\(item\.severity\)\)/);
  assert.match(APP_SCRIPT, /<option value="">Not Set<\/option>/);
  assert.match(APP_SCRIPT, /labelledControl = labelledControl\.replace\([\s\S]*"<\$1 required"/);
  assert.match(APP_SCRIPT, /wireEditorRequirements\(dialog, record, fields,/);
  assert.match(APP_SCRIPT, /checkbox\.required = required && index === requiredIndex/);
  assert.match(APP_SCRIPT, /choice\.control\.setCustomValidity\(choice\.present \? "" : "Provide at least one of:/);
  assert.match(APP_SCRIPT, /querySelector\("form"\)\.reportValidity\(\)/);
  assert.match(APP_SCRIPT, /querySelector\("form"\)\.noValidate = true/);
  assert.match(APP_SCRIPT, /field\.requiredWhen/);
});

test("keeps wrapped and unbroken relationship labels readable in record tables", () => {
  assert.doesNotMatch(APP_SCRIPT, /relationshipTagClass/);
  assert.match(APP_STYLES, /\.record-table td:has\(\.relation\)\{min-width:150px\}/);
  assert.match(APP_STYLES, /\.record-table \.relation\{border-radius:7px;line-height:1\.35;overflow-wrap:anywhere;word-break:normal\}/);
  assert.match(APP_STYLES, /@media\(max-width:760px\)\{\.record-table td:has\(\.relation\)\{min-width:0\}\.record-table td\[data-label\]>\.relation\{grid-column:2\}\}/);
});

test("title-cases multi-word navigation and interface headings", () => {
  assert.match(APP_SCRIPT, /function titleCase\(value\)/);
  assert.doesNotMatch(APP_SCRIPT, /title: "Scope Details"/);
  assert.ok(PROGRAM_PATH.some(({ sections }) => sections.some(({ title }) => title === "Work Queue")));
  assert.ok(PROGRAM_PATH.some(({ sections }) => sections.some(({ title }) => title === "Fieldwork")));
  assert.match(APP_SCRIPT, /esc\(titleCase\(definition\.pluralTitle\)\)/);
  assert.match(APP_SCRIPT, /if \(utility === "obligation-board"\) return ""/);
  assert.match(APP_SCRIPT, /<span>Audit Evidence &amp; Packet<\/span>/);
  assert.match(APP_SCRIPT, /<h1>' \+ esc\(titleCase\(title\)\)/);
  assert.match(APP_SCRIPT, /<h3>Prepare, Operate, Then Audit<\/h3>/);
  assert.match(APP_SCRIPT, /<h2>Prepare Fieldwork<\/h2>/);
  assert.match(APP_SCRIPT, /<h2>Repository State<\/h2>/);
  assert.match(APP_SCRIPT, /esc\(titleCase\(step\.title\)\)/);
});

test("gives missing records and routes a concise recovery path", () => {
  assert.match(APP_SCRIPT, /const recordMissing = route\.name === "detail" && definition/);
  assert.match(APP_SCRIPT, /definition\.title \+ " Not Found"/);
  assert.match(APP_SCRIPT, /This record may have been renamed or deleted/);
  assert.match(APP_SCRIPT, /Back to ' \+ esc\(titleCase\(definition\.pluralTitle\)\)/);
  assert.match(APP_SCRIPT, />Program overview<\/a>/);
  assert.doesNotMatch(APP_SCRIPT, /That resource does not exist/);
  assert.match(APP_STYLES, /\.not-found\{max-width:620px;padding:28px\}/);
});

test("lets record editors close without validating required fields", () => {
  assert.match(APP_SCRIPT, /<button type="button" class="icon-button" data-editor-dismiss aria-label="Close">/);
  assert.match(APP_SCRIPT, /<button type="button" class="button" data-editor-dismiss>Cancel<\/button>/);
  assert.match(APP_SCRIPT, /<button type="submit" class="button primary" id="save-record">/);
  assert.match(APP_SCRIPT, /querySelectorAll\("\[data-editor-dismiss\]"\).*dialog\.close\(\)/);
  assert.match(APP_SCRIPT, /querySelector\("form"\)\.addEventListener\("submit", async \(event\) => \{\s+event\.preventDefault\(\)/);
  assert.match(APP_SCRIPT, /const items = Array\.isArray\(value\) \? value : \[\]/);
});

test("saves collection confirmations without a repetitive preview step", () => {
  assert.match(APP_SCRIPT, /<strong>What this saves<\/strong>/);
  assert.match(APP_SCRIPT, /<button type="submit" class="button primary">Confirm and save<\/button>/);
  assert.match(APP_SCRIPT, /localFetch\("\/api\/collection-review",/);
  assert.match(APP_SCRIPT, /expectedCollectionRevision: assessment\.collectionRevision/);
  assert.match(APP_SCRIPT, /Keep exactly one current program Data Retention Schedule document before approval/);
  assert.match(APP_SCRIPT, /approvalIssue = \(assessment\?\.proposalIssues \?\? assessment\?\.approvalIssues\)\?\.\[0\]/);
  assert.match(APP_SCRIPT, /clearLoadingContent\(saveStatus, "Not saved"\)/);
  assert.doesNotMatch(APP_SCRIPT, /data-preview-collection-review/);
  assert.doesNotMatch(APP_SCRIPT, /localFetch\("\/api\/collection-review\/preview",/);
  assert.match(APP_SCRIPT, /type === "document" \? \{[\s\S]*documentKind: params\.get\("documentKind"\)[\s\S]*workflowScope: documentScope/);
});

test("uses one accessible confirmation pattern for destructive and evidence-file actions", () => {
  assert.match(APP_SCRIPT, /function confirmAction\(\{ kicker, title, message, confirmLabel = "Confirm", danger = false \}\)/);
  assert.match(APP_SCRIPT, /aria-describedby", "confirmation-dialog-message"/);
  assert.match(APP_SCRIPT, /kicker: "Delete record"[\s\S]*confirmLabel: "Delete"[\s\S]*danger: true/);
  assert.match(APP_SCRIPT, /kicker: "Attach evidence"[\s\S]*confirmLabel: "Attach"/);
  assert.match(APP_SCRIPT, /const input = event\.currentTarget;\s+const file = input\.files\?\.\[0\]/);
  assert.match(APP_SCRIPT, /\}\)\) \{\s+input\.value = ""/);
  assert.match(APP_SCRIPT, /kicker: "Remove attachment"[\s\S]*confirmLabel: "Remove"[\s\S]*danger: true/);
  assert.doesNotMatch(APP_SCRIPT, /\bconfirm\(/);
  assert.match(APP_STYLES, /\.button\.danger-action\{background:var\(--red\);border-color:var\(--red\);color:#fff\}/);
});

test("paginates large result sets and makes the mobile drawer modal", () => {
  assert.match(APP_SCRIPT, /const LIST_PAGE_SIZE = 25/);
  assert.match(APP_SCRIPT, /const SEARCH_PAGE_SIZE = 25/);
  assert.match(APP_SCRIPT, /data-page="previous"/);
  assert.match(APP_SCRIPT, /data-search-page="next"/);
  assert.match(APP_SCRIPT, /syncRoute\("push"\)/);
  assert.match(APP_SCRIPT, /aria-controls="sidebar-navigation"/);
  assert.match(APP_SCRIPT, /workspace\.inert = open/);
  assert.match(APP_STYLES, /\.sidebar\.shown\+\.nav-scrim\{opacity:1;pointer-events:auto\}/);
  assert.match(APP_STYLES, /\.sidebar\{visibility:hidden;transition:/);
  assert.match(APP_STYLES, /\.topbar h1\{overflow:hidden;text-overflow:ellipsis;white-space:nowrap\}/);
  assert.match(APP_SCRIPT, /const clearSearch = \(\) => \{[\s\S]*querySelectorAll\("\[data-global-search\]"\)[\s\S]*if \(search\.value\.trim\(\) === query\) search\.value = ""/);
  assert.match(APP_SCRIPT, /querySelector\("\.icon-button"\)\.onclick = \(\) => \{\s+clearSearch\(\)/);
});

test("counts only completed retention row proposals in the schedule summary", () => {
  assert.match(APP_SCRIPT, /completedProposalIds = new Set\(state\.programReadiness/);
  assert.match(APP_SCRIPT, /id\.startsWith\("retention-rule-"\) && status === "complete"/);
  assert.match(APP_SCRIPT, /completedProposalIds\.has\(record\.id\)/);
  assert.match(APP_SCRIPT, /new Set\(\["approvedByIds", "approvedOn"\]\)/);
  assert.match(APP_SCRIPT, /owner review, and current revision bindings are complete/);
});

test("ships local timestamp formatting while preserving calendar dates", () => {
  assert.match(APP_SCRIPT, /definition\?\.type === "date"/);
  assert.match(APP_SCRIPT, /definition\?\.type === "timestamp"/);
  assert.match(APP_SCRIPT, /function parseCalendarDate/);
  assert.match(APP_SCRIPT, /function validCalendarRecurrence/);
  assert.match(APP_SCRIPT, /function calendarOccurrenceIndex/);
  assert.match(APP_SCRIPT, /function formatCalendarDate/);
  assert.match(APP_SCRIPT, /function formatLocalDateTime/);
  assert.match(APP_SCRIPT, /timeZoneName: "short"/);
  assert.doesNotMatch(APP_SCRIPT, /function shortDate/);
});

test("keeps concise Step-page summaries separate from detailed resource guides", () => {
  const listSource = APP_SCRIPT.slice(APP_SCRIPT.indexOf("function renderList"), APP_SCRIPT.indexOf("function renderDetail"));
  const detailSource = APP_SCRIPT.slice(APP_SCRIPT.indexOf("function renderDetail"), APP_SCRIPT.indexOf("function recordNarrative"));
  const guideSource = APP_SCRIPT.slice(APP_SCRIPT.indexOf("function resourceGuide"), APP_SCRIPT.indexOf("function setupResourceGuide"));
  assert.match(APP_SCRIPT, /function resourceGuide\(type, pageGuidance = null\)/);
  assert.match(APP_SCRIPT, /function stagePageSummary\(destination\)/);
  for (const [type, instructions] of Object.entries(RESOURCE_INSTRUCTIONS)) {
    assert.ok(APP_SCRIPT.includes(JSON.stringify(type)), `${type} is included in renderer instructions`);
    assert.ok(APP_SCRIPT.includes(instructions), `${type} renderer instruction matches the headless guide`);
  }
  assert.deepEqual(Object.keys(RESOURCE_OUTPUTS).sort(), Object.keys(RESOURCE_INSTRUCTIONS).sort());
  for (const output of Object.values(RESOURCE_OUTPUTS)) assert.ok(APP_SCRIPT.includes(output));
  assert.match(guideSource, /const output = pageGuidance\?\.output \|\| RESOURCE_GUIDE_OUTPUTS\[type\]/);
  assert.match(guideSource, /const instructions = pageGuidance\?\.instructions \|\| RESOURCE_GUIDE_INSTRUCTIONS\[type\] \|\| definition\.description/);
  assert.match(listSource, /const pageSummary = relatedGuidance\?\.summary \|\| STAGE_PAGE_SUMMARIES\[type\] \|\| definition\.description/);
  assert.match(listSource, /esc\(pageSummary\)/);
  assert.match(APP_SCRIPT, /const RESOURCE_GUIDE_INSTRUCTIONS = /);
  for (const [type, summary] of Object.entries(RESOURCE_PAGE_SUMMARIES)) {
    assert.ok(APP_SCRIPT.includes(summary), `${type} has a concise Step-page summary`);
  }
  assert.match(APP_SCRIPT, /definition\.description/);
  assert.match(APP_SCRIPT, /guidance\.policyBasis/);
  assert.match(APP_SCRIPT, /guidance\.sourceResourceIds/);
  assert.match(guideSource, /<span>Do now<\/span><p>' \+ esc\(instructions\)/);
  assert.match(guideSource, /<span>Output<\/span><p>' \+ esc\(output\)/);
  assert.match(APP_SCRIPT, /<span>Policy basis<\/span>/);
  assert.match(guideSource, /<span>Do now<\/span>[\s\S]*<span>Output<\/span>[\s\S]*<span>Policy basis<\/span>/);
  assert.match(guideSource, /guidance\.reviewPoints/);
  assert.match(guideSource, /<span>When reviewing<\/span>/);
  assert.doesNotMatch(guideSource, /<span>Timing<\/span>/);
  assert.doesNotMatch(guideSource, /guidance\.cadence/);
  assert.doesNotMatch(guideSource, /guidance\.obligationActivityTypes/);
  assert.match(listSource, /resourceGuide\(type, relatedGuidance\)/);
  assert.match(listSource, /id="resource-guide-trigger"/);
  assert.match(listSource, /M7\.8 7\.5a2\.4 2\.4 0 1 1/);
  assert.match(listSource, /resourceGuideCleanup = setupResourceGuide\(main\)/);
  assert.doesNotMatch(detailSource, /resourceGuide\(type\)/);
  assert.match(APP_SCRIPT, /id="resource-guide"[^>]+hidden/);
  assert.match(APP_SCRIPT, /trigger\.addEventListener\("mouseenter", show/);
  assert.match(APP_SCRIPT, /trigger\.addEventListener\("click"/);
  assert.match(APP_SCRIPT, /document\.addEventListener\("pointerdown"/);
  assert.match(APP_SCRIPT, /event\.key !== "Escape"/);
  assert.match(APP_STYLES, /\.page-guide\{display:grid;grid-template-columns:/);
  assert.match(APP_STYLES, /\.resource-guide-popover\{position:fixed;z-index:40;overflow:auto/);
  assert.match(APP_STYLES, /\.resource-guide-popover\[hidden\]\{display:none\}/);
  assert.match(APP_STYLES, /\.setup-banner,\.page-guide,\.stage-overview-hero/);
});

test("keeps Control collection oversight on the Step 3 finish gate", () => {
  assert.match(APP_SCRIPT, /function collectionReviewVisible\(type\)/);
  assert.match(APP_SCRIPT, /id === "collection-review-control"/);
  assert.match(APP_SCRIPT, /collectionReviewPanel\("control", true\)/);
  assert.match(APP_SCRIPT, /stage\.id === "controls"\) \{\s*main\.querySelector\("\[data-review-collection\]"\)\?\.addEventListener\("click", \(\) => openCollectionReviewDialog\("control"\)\)/);
  assert.match(APP_SCRIPT, /return type !== "control"/);
});

test("renders completed collection reviews as a compact closed disclosure", () => {
  const configuration = {
    title: "Framework and criteria sources",
    description: "Confirm the selected framework records.",
    reviewPoints: ["Confirm the selected criteria."]
  };
  const current = renderCollectionReviewPanel({
    status: "current",
    recordCount: 2,
    configuration,
    review: {
      decision: "complete",
      reviewedOn: "2026-09-11",
      reviewedByIds: ["person-security-owner"],
      rationale: "The detailed review note stays in the drawer."
    }
  });
  assert.match(current, /class="collection-review-current-row"/);
  assert.match(current, /<details class="collection-review-details">/);
  assert.doesNotMatch(current, /<details[^>]*\bopen\b/);
  assert.match(current, /Show scope confirmation/);
  assert.match(current, /Review again/);
  assert.match(current, /Security Owner With A Deliberately Long Name/);
  assert.match(current, /The detailed review note stays in the drawer/);

  const required = renderCollectionReviewPanel({
    status: "required",
    recordCount: 2,
    configuration,
    message: "Review the framework records."
  });
  assert.match(required, /<details open>/);
  assert.match(required, /What to review/);
  assert.match(required, /Review and confirm/);

  const proposalsRequired = renderCollectionReviewPanel({
    status: "review-required",
    recordCount: 2,
    configuration,
    message: "Complete the proposals first.",
    recordProposals: [
      { resourceId: "framework-a", title: "A", complete: true },
      { resourceId: "framework-b", title: "B", complete: false }
    ],
    incompleteRecordProposals: [
      { resourceId: "framework-b", title: "B", complete: false }
    ]
  });
  assert.match(proposalsRequired, /1 of 2 record proposals complete/);
  assert.match(proposalsRequired, /Complete proposals first/);
  assert.match(proposalsRequired, /<button class="button" type="button" disabled/);
});

test("keeps operation status explicit and stage instructions available on demand", () => {
  const listSource = APP_SCRIPT.slice(APP_SCRIPT.indexOf("function renderList"), APP_SCRIPT.indexOf("function renderDetail"));
  const detailSource = APP_SCRIPT.slice(APP_SCRIPT.indexOf("function renderDetail"), APP_SCRIPT.indexOf("function recordNarrative"));
  assert.doesNotMatch(APP_SCRIPT, /function resourceWorkflowPanel\(type, entries\)/);
  assert.match(APP_SCRIPT, /class="stage-instructions/);
  assert.match(APP_SCRIPT, /section\.steps\.map/);
  assert.match(APP_SCRIPT, /<p class="kicker">To-do<\/p>/);
  assert.match(APP_SCRIPT, /Before you finish this record, make sure:/);
  assert.doesNotMatch(APP_SCRIPT, />Derived workflow</);
  assert.match(APP_SCRIPT, /function workflowItemHref\(item\)/);
  assert.match(APP_SCRIPT, /workflowItemStatePriority\(left\) - workflowItemStatePriority\(right\)/);
  assert.match(APP_SCRIPT, /workflow\.findings\.filter\(\(item\) => matches\(item\) && activeStates\.has\(item\.state\)/);
  assert.match(APP_SCRIPT, /<summary>Show ' \+ remaining\.length \+ ' more/);
  assert.match(APP_SCRIPT, /workflow-findings workflow-findings-more/);
  assert.doesNotMatch(APP_SCRIPT, /returns this same checklist for CLI and agent use/);
  assert.match(APP_SCRIPT, /if \(!items\.length\) return "";/);
  assert.doesNotMatch(APP_SCRIPT, /No current blockers/);
  assert.doesNotMatch(APP_SCRIPT, /The assessment will add a checklist item here/);
  assert.match(APP_SCRIPT, /ready: 30,[\s\S]*blocked: 40/);
  assert.match(APP_SCRIPT, /\["due", "open", "ready"\]\.includes\(item\.state\)\) return 20;[\s\S]*item\.state === "blocked"\) return 30/);
  assert.match(APP_SCRIPT, /#\/stage\/run\?work=/);
  assert.match(APP_SCRIPT, /data-work-source=/);
  assert.match(APP_SCRIPT, /params\.get\("work"\)/);
  assert.match(APP_SCRIPT, /card\.classList\.add\("workflow-target"\)/);
  assert.match(APP_SCRIPT, /destinationHref\(\{ kind: "collection", resourceType: applicabilityType \}\) \+ "\?review=1"/);
  assert.match(APP_SCRIPT, /item\.subject\?\.type === applicabilityType[\s\S]*destinationHref\(\{ kind: "record", resourceType: applicabilityType/);
  assert.match(APP_SCRIPT, /command\.includes\(" get "\) && command\.includes\(" --mutation"\)[\s\S]*edit: true/);
  assert.match(APP_SCRIPT, /function renderDetail\(main, type, id, params = new URLSearchParams\(\)\)/);
  assert.match(APP_SCRIPT, /params\.get\("edit"\) === "1"[\s\S]*main\.querySelector\("#edit-resource"\)\?\.click\(\)/);
  assert.match(APP_SCRIPT, /item\.auditId === options\.id/);
  assert.match(APP_SCRIPT, /scheduled or external/);
  assert.match(APP_SCRIPT, /missingType[\s\S]*destinationHref\(\{ kind: "collection", resourceType: missingType, create: !state\.readOnly \}\)/);
  assert.match(APP_SCRIPT, /params\.get\("review"\) === "1"/);
  assert.match(listSource, /type === "control" \? workflowGuidance\(\{ type, title: "Next steps" \}\)/);
  assert.match(listSource, /collectionReviewPanel\(type\)/);
  assert.match(listSource, /<th>Next action<\/th>/);
  assert.match(APP_SCRIPT, /function recordWorkflowCell\(type, entry, detailContext = ""\)/);
  assert.match(APP_SCRIPT, /No calculated action/);
  assert.match(APP_SCRIPT, /function openCollectionReviewDialog\(type\)/);
  assert.match(APP_SCRIPT, /commit-dialog event-dialog collection-review-dialog/);
  assert.match(APP_SCRIPT, /Before confirming/);
  assert.match(APP_SCRIPT, /FileGRC will ask for another review/);
  assert.match(APP_SCRIPT, /priorDecisionStillValid[\s\S]*priorDecision !== "zero-population"[\s\S]*priorDecision !== "complete"/);
  assert.match(APP_SCRIPT, /priorAuthoritativeSourceActive[\s\S]*systems\.some[\s\S]*preservedAuthoritativeSourceId/);
  assert.match(APP_SCRIPT, /name="reviewedOn" type="date" required value="">/);
  assert.doesNotMatch(APP_SCRIPT, /assessment\.review\?\.reviewedOn \|\| currentDate\(\)/);
  assert.match(APP_SCRIPT, /" Note: " \+ esc\(assessment\.review\.rationale\)/);
  assert.match(APP_SCRIPT, /scheduleReview \? "Show approved revision" : "Show scope confirmation"/);
  assert.match(APP_SCRIPT, /current \? 'class="collection-review-details"' : "open"/);
  assert.match(APP_SCRIPT, /class="collection-review-complete-summary"/);
  assert.match(APP_SCRIPT, /class="collection-review-current-row"/);
  assert.match(APP_STYLES, /\.collection-review-panel\.current details\{margin-top:8px\}/);
  assert.match(APP_STYLES, /\.collection-review-current-row\{display:flex;align-items:center;gap:10px;flex-wrap:wrap\}/);
  assert.match(APP_STYLES, /\.collection-review-panel\.current \.collection-review-details\[open\]\{flex-basis:100%;order:3/);
  assert.match(APP_STYLES, /@media\(max-width:520px\)\{\.collection-review-complete-summary\{flex:1 1 180px;min-width:0;flex-wrap:wrap\}/);
  assert.doesNotMatch(APP_SCRIPT, /name="scopeRevision"/);
  assert.match(APP_SCRIPT, /function resourceReviewCriteria\(type, options = \{\}\)/);
  assert.doesNotMatch(APP_SCRIPT, /Related program work/);
  assert.doesNotMatch(APP_SCRIPT, /Continue elsewhere/);
  assert.match(APP_SCRIPT, /function recordCompletionState\(record\)/);
  assert.match(APP_SCRIPT, /This record has no direct next step/);
  assert.match(APP_SCRIPT, /function openCompletionRequirementsDialog\(type\)/);
  assert.match(APP_SCRIPT, /data-completion-requirements/);
  assert.match(detailSource, /workflowPanel: workflowGuidance\(\{ type, id, title: "Next steps", workflow: entry\.workflow \}\) \|\| recordCompletionState\(entry\.record\)/);
  assert.match(APP_SCRIPT, /const findings = workflow\.findings\.filter\(\(item\) => matches\(item\) && activeStates\.has\(item\.state\)\)/);
  assert.match(APP_SCRIPT, /function controlApplicabilityPending\(record\)/);
  assert.match(APP_SCRIPT, /route\.name === "list" && \["requirement", "control", "commitment", "complementary-control"\]\.includes\(route\.type\)\) return \["program"\]/);
  assert.match(detailSource, /entry\.nonmaterialView\?\.amendmentIds\.length \? "Originally recorded details" : "Record details"/);
  assert.match(detailSource, /detail-metadata-panel/);
  assert.match(APP_SCRIPT, /resourceReviewCriteria\(type, true\)/);
  assert.match(APP_SCRIPT, /detail-support-panel detail-review-panel/);
  assert.match(APP_STYLES, /\.detail-grid aside \.panel\{width:100%;max-height:min\(520px,65vh\);overflow:auto/);
  assert.match(APP_STYLES, /\.detail-grid aside \.detail-workflow-panel\{max-height:min\(440px,60vh\)\}/);
  assert.match(APP_STYLES, /\.detail-grid aside \.detail-review-panel\{max-height:min\(300px,50vh\)\}/);
  assert.match(APP_STYLES, /\.detail-grid aside \.workflow-findings,\.detail-grid aside \.resource-review-criteria ul\{grid-template-columns:1fr\}/);
  assert.match(APP_STYLES, /@media\(max-width:760px\)\{\.detail-grid aside\{order:-1\}\}/);
  assert.match(APP_STYLES, /\.detail-grid-structured \.detail-support-stack\{display:contents\}/);
  assert.match(APP_STYLES, /\.workflow-findings>a:hover\{/);
  assert.match(APP_STYLES, /\.event-dialog label\[hidden\]\{display:none\}/);
  assert.doesNotMatch(APP_SCRIPT, /\$operationTracking|function controlOperationTracking/);
  assert.match(APP_STYLES, /\.operation-tracking strong,\.operation-tracking small\{display:block;overflow-wrap:anywhere\}/);
  assert.match(APP_SCRIPT, /function workQueueScheduleStatus\(obligation\)/);
  assert.match(APP_SCRIPT, /function obligationWorkQueueStatus\(obligation\)/);
  assert.match(APP_SCRIPT, /route\.name === "list" && route\.type === "obligation"\) return \["obligations"\]/);
  assert.match(APP_SCRIPT, /type === "obligation" \? \["\$workQueueStatus"\]/);
  assert.match(APP_SCRIPT, /type === "obligation" && name === "status"\) return "Configuration"/);
  assert.doesNotMatch(APP_SCRIPT, /Work Queue · ' \+ esc\(label\)/);
  assert.match(APP_SCRIPT, /Use this workflow for the first real event after cutover/);
  assert.match(APP_SCRIPT, /Create an Evidence Artifact only when a real file or approved external reference exists/);
  assert.match(APP_SCRIPT, /Complete scheduled work and assigned follow-up here/);
  assert.doesNotMatch(APP_STYLES, /\.stage-instruction-grid/);
  assert.doesNotMatch(APP_STYLES, /\.evidence-instruction-grid/);
});

test("obligation schedule labels distinguish proposal, approval, and policy cutover", () => {
  const start = APP_SCRIPT.indexOf("function workQueueScheduleStatus");
  const end = APP_SCRIPT.indexOf("function empty(message)", start);
  const source = APP_SCRIPT.slice(start, end);
  const obligation = { id: "obl-1", status: "proposed", scheduleMode: "rule", policyIds: ["policy-1"], controlIds: ["control-1"] };
  const rule = { id: "rule-1", type: "obligation-rule", obligationId: obligation.id, status: "proposed" };
  const policy = { id: "policy-1", type: "policy", status: "approved" };
  const control = { id: "control-1", type: "control", status: "implemented" };
  const state = { resources: [rule, policy, control].map((record) => ({ record })), obligations: { asOf: "2026-09-24", programStatuses: { [obligation.id]: "accepted" } } };
  const label = () => vm.runInNewContext(source + "\nobligationWorkQueueStatus(obligation)", {
    obligation, state, esc: String, properCase: String,
    resourcesOfType: (type) => state.resources.filter(({ record }) => record.type === type)
  });

  assert.match(label(), /<strong>Proposed<\/strong><small>Review schedule before activation/);
  rule.status = "approved";
  assert.match(label(), /<strong>Approved<\/strong><small>Activate schedule before operation/);
  const newerProposal = { id: "rule-2", type: "obligation-rule", obligationId: obligation.id, status: "proposed" };
  state.resources.push({ record: newerProposal });
  assert.match(label(), /<strong>Proposed<\/strong>/);
  state.resources.pop();
  rule.status = "active";
  rule.effectiveAt = "2099-01-01T00:00:00Z";
  obligation.status = "active";
  obligation.ruleIds = [rule.id];
  obligation.activeRuleId = rule.id;
  state.obligations.effectiveRuleIds = { [obligation.id]: null };
  assert.match(label(), /Waiting for schedule start/);
  rule.effectiveAt = "2000-01-01T00:00:00Z";
  state.obligations.effectiveRuleIds[obligation.id] = rule.id;
  assert.match(label(), /Waiting for policy activation/);
  assert.doesNotMatch(label(), /Waiting for policy approval/);
  policy.status = "active";
  policy.effectiveOn = "2026-10-01";
  assert.match(label(), /Waiting for effective date/);
  policy.effectiveOn = "2026-09-01";
  assert.match(label(), /<strong>Running<\/strong>/);
  state.obligations.programStatuses[obligation.id] = "proposed";
  assert.match(label(), /Waiting for prerequisites/);
  delete state.obligations.programStatuses[obligation.id];
  assert.match(label(), /Not assessed here/);
  policy.status = "approved";
  assert.match(label(), /Not assessed here/);
});

test("handles evidence-source readiness during Control implementation and creates real evidence during operation", () => {
  assert.match(APP_SCRIPT, /function renderEvidenceReadiness\(\)/);
  assert.match(APP_SCRIPT, /find\(\(stage\) => stage\.id === "controls"\)/);
  assert.match(APP_SCRIPT, /item\.id\.startsWith\("source-family-"\)/);
  assert.match(APP_SCRIPT, /item\.evidencePrompt/);
  assert.match(APP_SCRIPT, /item\.sourceKinds\?\.length/);
  assert.match(APP_SCRIPT, /item\.sourceComponentChecks \|\| item\.sourceSystemChecks \|\| \[\]/);
  assert.match(APP_SCRIPT, /add retrieval instructions/);
  assert.match(APP_SCRIPT, /item\.controlIds \|\| \[\]\)\.map\(\(id\) => formatReference\(id\)\)/);
  assert.match(APP_SCRIPT, /item\.sourceComponentIds \|\| item\.sourceSystemIds \|\| \[\]/);
  assert.match(APP_SCRIPT, /sourceType \+ '\?new=1">Add source ' \+ sourceLabel/);
  assert.match(APP_SCRIPT, /href="#\/resources\/control">Review Controls/);
  assert.equal(PROGRAM_PATH.some(({ id }) => id === "evidence"), false);
  assert.equal(PROGRAM_PATH.some(({ sections }) => sections.some(({ relatedLinks }) => relatedLinks?.length)), true);
  assert.match(APP_SCRIPT, /documentScope === "audit"/);
  assert.match(APP_SCRIPT, /auditSpecificDocument\(record\)/);
  assert.match(APP_SCRIPT, /function documentListTitle\(params/);
  assert.match(APP_SCRIPT, /return "Audit Documents"/);
  assert.match(APP_SCRIPT, /return "Program Documents"/);
  assert.match(APP_SCRIPT, /!destination\.section\.types\.includes\(destination\.type\)/);
  assert.match(APP_SCRIPT, /name: "detail", type: parts\[1\], id: parts\[2\], params: new URLSearchParams\(query\)/);
  assert.doesNotMatch(APP_SCRIPT, /function contextualListGuide\(type, stageId\)/);
  assert.match(APP_SCRIPT, /\.\.\.\(definition\.listFields \|\| \[\]\)/);
  assert.doesNotMatch(APP_SCRIPT, /type === "system" \? \["evidenceSourceKinds", "evidenceOwnerIds"\]/);
  assert.doesNotMatch(APP_SCRIPT, /type === "control" \? \["evidenceSourceIds"\]/);
  assert.match(APP_SCRIPT, /\.\.\.\(definition\.formFields \|\| \[\]\)/);
  assert.match(APP_SCRIPT, /name === "evidenceSourceKinds"/);
  assert.match(APP_SCRIPT, /class="choice-picker"/);
  assert.match(APP_SCRIPT, /Select only roles this Component performs/);
  assert.match(APP_SCRIPT, /data-show-evidence-families/);
  assert.match(APP_SCRIPT, /data-evidence-family-extra hidden/);
  assert.match(APP_SCRIPT, /item\.sourceKinds\.map\(\(kind\) => esc\(properCase\(kind\)\)\)/);
  assert.match(APP_SCRIPT, /Connect each Control to the ' \+ sourceLabel \+ ' that produce its evidence/);
  assert.match(APP_SCRIPT, /link an active Component with the required source kind/);
  assert.doesNotMatch(APP_SCRIPT, /evidenceTestDrafts/);
  assert.doesNotMatch(APP_SCRIPT, /api\/evidence-test-drafts/);
  assert.doesNotMatch(APP_SCRIPT, /Create test drafts/);
  assert.match(APP_STYLES, /\.evidence-map\{/);
  assert.match(APP_STYLES, /\.evidence-map-card\{/);
  assert.match(APP_STYLES, /\.evidence-map-source\.complete\{/);
  assert.match(APP_SCRIPT, /Evidence Artifacts/);
  assert.match(APP_SCRIPT, /Create records only for real exports, reports, screenshots, signed files, or approved external references/);
});

test("renders five navigable stage pages with progressive guidance and honest progress", () => {
  const cardSource = APP_SCRIPT.slice(APP_SCRIPT.indexOf("function stagePageCard"), APP_SCRIPT.indexOf("function stageProgress"));
  const summarySource = APP_SCRIPT.slice(APP_SCRIPT.indexOf("const STAGE_PAGE_SUMMARIES"), APP_SCRIPT.indexOf("const RECORD_TEXT_FIELDS"));
  assert.match(APP_SCRIPT, /parts\.length === 2 && parts\[0\] === "stage"/);
  assert.match(APP_SCRIPT, /window\.addEventListener\("hashchange", handleRouteChange\)/);
  assert.match(APP_SCRIPT, /dialog\.editor\[open\], dialog\.commit-dialog\[open\], dialog\.alert-dialog\[open\]/);
  assert.doesNotMatch(APP_SCRIPT, /parts\.length === 3 && parts\[0\] === "stage"/);
  assert.match(APP_SCRIPT, /function renderStageOverview\(main, stageId, params = new URLSearchParams\(\)\)/);
  assert.match(APP_SCRIPT, /if \(stage\.id === "run"\) return renderObligations\(main, params\)/);
  assert.doesNotMatch(APP_SCRIPT, /function renderSectionOverview/);
  assert.match(APP_SCRIPT, /function renderStagePageIndex\(stage\)/);
  assert.match(APP_SCRIPT, /function stagePageCard\(stage, destination, index\)/);
  assert.match(APP_SCRIPT, /function stagePageItems\(stage, destination\)/);
  assert.match(APP_SCRIPT, /workflowUiStage\(item\.stage\) === stage\.id/);
  assert.match(APP_SCRIPT, /\["operate", "operation"\]\.includes\(stageId\) \? "run" : stageId/);
  assert.match(APP_SCRIPT, /function stagePageItemDetail\(item\)/);
  assert.match(APP_SCRIPT, /implementation checks remain\. Open the Control to review them/);
  assert.match(APP_SCRIPT, /class="stage-page-tasks"/);
  assert.doesNotMatch(APP_SCRIPT, /workflowGuidance\(\{ stageId: stage\.id/);
  assert.match(APP_SCRIPT, /const summary = stagePageSummary\(destination\)/);
  assert.match(APP_SCRIPT, /function stageProgress\(stage\)/);
  assert.doesNotMatch(APP_SCRIPT, /function programPathProgress\(\)/);
  assert.match(APP_SCRIPT, /const progress = dashboardProgramReadiness\(state\.programReadiness\)/);
  assert.match(APP_SCRIPT, /current\.countsTowardProgress !== false/);
  assert.match(APP_SCRIPT, /applicable\.filter\(\(current\) => current\.complete\)\.length/);
  assert.match(APP_SCRIPT, /return \{ complete: false, countsTowardProgress: false, label: "Only if needed" \}/);
  assert.match(APP_SCRIPT, /const collectionReview = destination\.type && collectionReviewVisible\(destination\.type\)/);
  assert.match(APP_SCRIPT, /if \(!total\) return \{ percent: 0/);
  assert.match(APP_SCRIPT, /Step ' \+ esc\(stage\.number\) \+ ' of 5/);
  assert.doesNotMatch(APP_SCRIPT, /<h3>Step Plan<\/h3>/);
  assert.doesNotMatch(APP_SCRIPT, /stage\.steps\.map/);
  assert.equal(PROGRAM_PATH[0].summary, "A reviewed Program scope with owners, criteria, Systems, and material providers.");
  assert.match(PROGRAM_PATH[0].sections[1].steps[0], /tentative timing/);
  assert.doesNotMatch(PROGRAM_PATH[0].sections[1].steps[0], /candidate period/);
  assert.equal(PROGRAM_PATH[2].summary, "Implemented Controls, rehearsed evidence retrieval, reviewed schedules and named operating owners.");
  assert.equal(PROGRAM_PATH[3].summary, "Dated operating records and linked proof for work actually performed.");
  assert.ok(PROGRAM_PATH.every(({ summary }) => summary.length <= 120));
  assert.deepEqual(PROGRAM_PATH[0].sections[0].types, ["person", "appointment", "team", "reporting-route-set"]);
  assert.equal(RESOURCE_PAGE_SUMMARIES["reporting-route-set"], "Set the normal and fallback ways people report security concerns.");
  assert.match(PROGRAM_PATH[0].sections[0].description, /normal security reporting channel and its fallback/);
  assert.deepEqual(PROGRAM_PATH[0].sections[1].types, ["program", "framework", "requirement", "commitment", "requirement-mapping"]);
  assert.deepEqual(PROGRAM_PATH[1].sections.map(({ title }) => title), ["Policies", "Data Retention Schedule"]);
  assert.deepEqual(PROGRAM_PATH[2].sections.map(({ title }) => title), ["Controls", "Complementary Controls", "Evidence Sources", "Obligations"]);
  assert.match(APP_SCRIPT, /function renderRetentionSchedulePage\(main, params = new URLSearchParams\(\)\)/);
  assert.match(APP_SCRIPT, /parts\[0\] === "policies"/);
  assert.match(APP_SCRIPT, /renderStagePageIndex\(stage\) \+ \(stage\.id === "controls"/);
  assert.match(APP_SCRIPT, /destination\.href === "#\/policies"/);
  assert.match(APP_SCRIPT, /policiesContext \? "#\/policies"/);
  assert.match(APP_SCRIPT, /Final approval follows every row proposal/);
  assert.match(APP_SCRIPT, /Items to resolve/);
  assert.match(APP_SCRIPT, /aria-label="About Data Retention Schedule"/);
  assert.match(APP_SCRIPT, /resourceGuide\("retention-schedule-item"\)/);
  assert.match(APP_SCRIPT, /stage\.id === "policies" && !modelSupports\("retention-schedule-approval"\).*renderPoliciesPage/);
  assert.match(APP_SCRIPT, /function wireRetentionScheduleTable\(total, initialPage = 1\)/);
  assert.match(APP_SCRIPT, /No schedule rows match this filter/);
  assert.match(APP_SCRIPT, /class="pagination retention-pagination"/);
  assert.match(APP_SCRIPT, /params\.set\("history", "1"\)/);
  assert.match(APP_SCRIPT, /data-retention-history/);
  assert.match(APP_SCRIPT, /retired hidden/);
  assert.match(APP_SCRIPT, /Show ' \+ retiredRows \+ ' retired/);
  assert.match(APP_SCRIPT, /recordWorkflowCell\("retention-schedule-item", entry, "\?stage=policies"\)/);
  assert.match(APP_SCRIPT, /openCollectionReviewDialog\("retention-schedule-item"\)/);
  assert.match(APP_SCRIPT, /data-add-retention-document/);
  assert.match(APP_SCRIPT, /programRole: "required"/);
  assert.match(APP_SCRIPT, /function openRetentionScheduleItemEditor\(seed = \{\}\)/);
  assert.match(APP_SCRIPT, /history\.replaceState\(null, "", "#\/retention-schedule"\)/);
  assert.match(APP_SCRIPT, /destinationHref\(\{ kind: "collection-review", resourceType: collectionReviewType \}\)/);
  assert.match(APP_SCRIPT, /function retentionScheduleApprovalBlocker\(\)/);
  assert.match(APP_SCRIPT, /Complete schedule first/);
  assert.match(APP_SCRIPT, /function retentionCutoffLabel\(cutoff\)/);
  assert.match(APP_SCRIPT, /const collectionHref = scheduleContext \? "#\/retention-schedule"/);
  assert.match(APP_SCRIPT, /Review and approve Data Retention Schedule/);
  assert.match(APP_SCRIPT, /Approve schedule/);
  assert.match(APP_SCRIPT, /function renderFinishStepThree\(\)/);
  assert.match(APP_SCRIPT, /function renderProgramActivation\(complete = false\)/);
  assert.equal(PROGRAM_PATH.some(({ sections }) => sections.some(({ id }) => id === "service-description")), false);
  assert.doesNotMatch(APP_SCRIPT, /Working areas/);
  assert.doesNotMatch(APP_SCRIPT, /Complete This Step/);
  assert.doesNotMatch(APP_SCRIPT, /Follow each area’s instructions/);
  assert.match(APP_SCRIPT, /class="stage-page-card ' \+ \(complete \? "complete" : ""\)/);
  assert.match(APP_SCRIPT, /const stepLabel = "Step " \+ stage\.number \+ "\." \+ String\.fromCharCode\(97 \+ index\)/);
  assert.match(cardSource, /<small>' \+ esc\(stepLabel\) \+ '<\/small><h3>' \+ esc\(destination\.label\)/);
  assert.doesNotMatch(cardSource, /destination\.description/);
  assert.doesNotMatch(cardSource, /guidance\?\.cadence/);
  assert.doesNotMatch(cardSource, /stage-page-actions?/);
  assert.match(summarySource, /Define the service boundary\./);
  assert.match(summarySource, /List material external providers\./);
  assert.doesNotMatch(summarySource, /Before implementing|repeatable retrieval instructions|required evidence role/);
  assert.doesNotMatch(summarySource, /manage contracts, due diligence, supplier risk, and reviews/);
  const boundary = PROGRAM_PATH[0].sections.find(({ id }) => id === "boundary");
  assert.match(boundary.description, /Start with the bounded System/);
  assert.match(boundary.description, /Keep Vendor relationships and specific Assets separate/);
  assert.match(boundary.steps.join(" "), /Add material Components and Vendors with their actual System relationships/);
  const issues = PROGRAM_PATH[3].sections.find(({ id }) => id === "issues");
  assert.equal(issues.title, "Issues and Remediation");
  assert.match(issues.steps.join(" "), /Create a Finding for a confirmed gap that needs a separate owner/);
  assert.doesNotMatch(APP_SCRIPT, /function sectionContextNote/);
  assert.doesNotMatch(APP_SCRIPT, /class="relationship-note"/);
  assert.match(APP_STYLES, /\.stage-overview-hero\{display:grid/);
  assert.match(APP_STYLES, /\.stage-progress-card\{/);
  assert.match(APP_STYLES, /\.stage-pages\{margin-top:24px\}/);
  assert.match(APP_STYLES, /\.stage-page-grid\{display:grid/);
  assert.match(APP_STYLES, /\.stage-page-card\{position:relative;display:flex/);
  assert.match(APP_STYLES, /\.stage-page-open::after\{content:"";position:absolute;inset:0;z-index:1/);
  assert.match(APP_STYLES, /@media\(max-width:520px\)\{\.stage-page-card-head\{align-items:stretch;flex-direction:column/);
  assert.ok(
    APP_STYLES.indexOf('@media(max-width:520px){.stage-page-card-head{align-items:stretch')
      > APP_STYLES.indexOf('.stage-page-card-head{align-items:flex-start}')
  );
});

test("reveals retired schedule rows and paginates the complete schedule", () => {
  const page = exerciseRetentionSchedulePagination();
  assert.equal(page.count.textContent, "1–16 of 16 active rows · 14 retired hidden · 30 total");
  assert.equal(page.pagination.hidden, true);
  assert.equal(page.rows.filter(({ hidden }) => !hidden).length, 16);

  page.historyToggle.checked = true;
  page.listeners.get("history:change")();
  assert.equal(page.count.textContent, "1–25 of 30 shown rows · 30 total");
  assert.equal(page.pageStatus.textContent, "Page 1 of 2");
  assert.equal(page.pagination.hidden, false);
  assert.equal(page.history.href, "#/retention-schedule?history=1");
  assert.equal(page.rows[16].hidden, false);

  page.listeners.get("next:click")();
  assert.equal(page.count.textContent, "26–30 of 30 shown rows · 30 total");
  assert.equal(page.pageStatus.textContent, "Page 2 of 2");
  assert.equal(page.previous.disabled, false);
  assert.equal(page.next.disabled, true);
  assert.equal(page.history.href, "#/retention-schedule?history=1&page=2");
  assert.equal(page.rows.filter(({ hidden }) => !hidden).length, 5);
});

test("uses the Step 4 page for compact policy-event triggers and the Work Queue", () => {
  const start = APP_SCRIPT.indexOf("function renderObligations");
  const end = APP_SCRIPT.indexOf("function obligationCard", start);
  const stepFour = APP_SCRIPT.slice(start, end);
  assert.match(APP_SCRIPT, /href="#\/stage\/run">Open board/);
  assert.match(APP_SCRIPT, /href="#\/stage\/run\?section=events"/);
  assert.doesNotMatch(stepFour, /renderStagePageIndex\(stage\)/);
  assert.doesNotMatch(stepFour, /data-stage-page-completion/);
  assert.ok(stepFour.indexOf("<h2>Policy Events</h2>") < stepFour.indexOf("<h2>Work Queue</h2>"));
  assert.match(stepFour, /renderExternalEvidenceSection\(\)/);
  assert.match(APP_SCRIPT, /function renderExternalEvidenceSection\(\)/);
  assert.match(APP_SCRIPT, /data-new-external-evidence>New Evidence Artifact/);
  assert.match(APP_SCRIPT, /data-new-external-evidence.*openEditor\("evidence"\)/s);
  assert.match(APP_SCRIPT, /field\.showWhenInactive !== true/);
  assert.match(APP_STYLES, /\.external-evidence-list\{/);
  assert.match(stepFour, /policyEventTrigger\(trigger, index, index >= eventTriggerLimit, scope\)/);
  assert.match(stepFour, /data-expand-policy-events/);
  assert.match(stepFour, /Trigger Work/);
  assert.doesNotMatch(stepFour, /Trigger Workflow/);
  assert.match(stepFour, /Work added to the Work Queue/);
  assert.match(stepFour, /role="status" aria-live="polite"/);
  assert.match(stepFour, /data-view-added-work/);
  assert.match(stepFour, /data-dismiss-policy-event-feedback/);
  assert.match(stepFour, /role="tooltip"/);
  assert.match(stepFour, /class="policy-event-title"/);
  assert.match(stepFour, /class="guide-trigger policy-event-guide-trigger"/);
  assert.match(stepFour, /aria-label="Show ' \+ esc\(policyEventName\(trigger\.eventType\)\) \+ ' workflow steps"/);
  assert.doesNotMatch(stepFour, /class="policy-event-row" tabindex/);
  assert.match(stepFour, /Complete scheduled work and assigned follow-up here/);
  assert.match(stepFour, /Each card shows its due window, source, and next action/);
  assert.match(APP_SCRIPT, /function operationProgress\(\)/);
  assert.match(APP_SCRIPT, /const complete = Boolean\(program\?\.operating\)/);
  assert.match(APP_SCRIPT, /find\(\(stage\) => stage\.id === "operation"\)\?\.counts\?\.action/);
  assert.match(APP_SCRIPT, /Evidence collection is running and the Work Queue has no overdue or blocked work/);
  assert.match(stepFour, /const operationLocked = !state\.programReadiness\?\.evidenceReady/);
  assert.match(stepFour, /const acceptedTriggers = activePolicyEventTriggers\(orderedTriggers\)/);
  assert.match(stepFour, /const currentItems = activeOperationItems\(queue\.items\)/);
  assert.match(stepFour, /activeOperation \+/);
  assert.match(stepFour, /Any adopted work and Policy Events that can happen now stay available below/);
  assert.match(stepFour, /setupTriggers = operationLocked \? proposedTriggers : orderedTriggers/);
  assert.match(stepFour, /Continue Evidence Ready work/);
  assert.match(stepFour, /class="operation-setup-preview"/);
  assert.match(APP_STYLES, /\.operation-gate\{display:flex/);
  const issues = PROGRAM_PATH[3].sections.find(({ id }) => id === "issues");
  assert.deepEqual(issues.types, ["finding"]);
  assert.match(stepFour, /data-new-action-item/);
  assert.match(APP_SCRIPT, /item\.kind === "action" \? "Assigned Follow-up"/);
  assert.match(APP_SCRIPT, /item\.kind === "event" \? "Policy Event Task"/);
  assert.doesNotMatch(stepFour, /Active and Recent Workflows/);
  assert.doesNotMatch(APP_SCRIPT, /function eventRunCard/);
  assert.doesNotMatch(APP_STYLES, /\.event-run/);
  assert.doesNotMatch(stepFour, /This board schedules work linked to|Triggered Policy Event actions appear here as individual tasks/);
  assert.match(APP_SCRIPT, /data-record-finding/);
  assert.match(APP_SCRIPT, /data-add-action-item/);
  assert.match(APP_SCRIPT, /function issueSeed\(type, source\)/);
  assert.doesNotMatch(APP_SCRIPT, /href="#\/obligations"/);
  assert.match(APP_STYLES, /\.policy-event-list\{display:grid/);
  assert.match(APP_STYLES, /\.policy-event-tooltip\{position:absolute/);
  assert.match(APP_STYLES, /\.policy-event-guide:hover \.policy-event-tooltip,\.policy-event-guide:focus-within \.policy-event-tooltip/);
  assert.doesNotMatch(APP_STYLES, /\.policy-event-row:hover \.policy-event-tooltip/);
});

test("derives step-page completion from the shared workflow assessment", () => {
  assert.doesNotMatch(APP_SCRIPT, /data-stage-page-completion/);
  assert.doesNotMatch(APP_SCRIPT, /Mark incomplete/);
  assert.doesNotMatch(APP_SCRIPT, /Mark complete/);
  assert.doesNotMatch(APP_SCRIPT, /function toggleStagePageCompletion\(button\)/);
  assert.match(APP_SCRIPT, /function derivedStagePageState\(stage, destination\)/);
  assert.match(APP_SCRIPT, /destination\.type === "program" && item\.key === "program\.scope\.criteria"/);
  assert.match(APP_SCRIPT, /state\.workflow\?\.findings/);
  assert.match(APP_SCRIPT, /Review applicability/);
  assert.match(APP_SCRIPT, /previewedPayload = \{ \.\.\.payload, basis: preview\.basis \}/);
  assert.doesNotMatch(APP_SCRIPT, /label: "Review"/);
  assert.match(APP_SCRIPT, /return \{ complete: true, label: "Ready" \}/);
  assert.doesNotMatch(APP_SCRIPT, /class="stage-page-card-link"/);
  assert.match(APP_SCRIPT, /stage-page-card-head"[\s\S]*stage-page-card-actions">' \+ completionState \+ '<a class="stage-page-open"/);
  assert.match(APP_SCRIPT, /class="stage-page-open" href="' \+ destination\.href \+ '" aria-label="Open ' \+ esc\(destination\.label\)/);
  assert.doesNotMatch(APP_SCRIPT, /class="stage-page-card-foot"/);
  assert.doesNotMatch(APP_SCRIPT, /class="stage-page-rollup"/);
  assert.doesNotMatch(APP_SCRIPT, /function resourceRollup\(/);
  assert.doesNotMatch(APP_SCRIPT, /function utilityRollup\(/);
  assert.match(APP_STYLES, /\.stage-page-card-head\{display:flex;align-items:center/);
  assert.match(APP_STYLES, /\.stage-page-card-actions\{display:flex;align-items:center/);
  assert.match(APP_STYLES, /\.stage-page-open::after\{content:"";position:absolute;inset:0;z-index:1/);
  assert.match(APP_STYLES, /\.stage-page-completion-state\{flex:0 0 auto;max-width:150px/);
  assert.match(APP_STYLES, /\.stage-page-tasks\{position:relative;z-index:2/);
});

test("assigns each program-step action to the page that presents it", () => {
  const destinations = PROGRAM_PATH.flatMap((stage) => stage.sections.flatMap((section) => [
    ...section.types.map((type) => ({ stage: stage.id, type, href: `#/resources/${type}` })),
    ...(section.relatedLinks || []).map((link) => ({ stage: stage.id, type: link.type, href: link.href })),
    ...(section.utility ? [{ stage: stage.id, utility: section.utility, href: {
      "evidence-sources": "#/evidence-sources",
      "retention-schedule": "#/retention-schedule",
      "audit-packet": "#/audit-packet",
      "obligation-board": "#/stage/run"
    }[section.utility] }] : [])
  ]));
  const cases = [
    ["scope", "#/resource/system/system-app?edit=1", "system"],
    ["policies", "#/resource/policy/policy-security", "policy"],
    ["policies", "#/retention-schedule?new=1&informationTypeId=customer", "retention-schedule"],
    ["controls", "#/resource/control/control-access", "control"],
    ["controls", "#/evidence-sources", "evidence-sources"],
    ["controls", "#/resource/obligation/obligation-access-review", "obligation"],
    ["run", "#/resource/risk/risk-access", "risk"],
    ["audit", "#/resource/audit/audit-2026", "audit"],
    ["audit", "#/resource/document/document-assertion?stage=audit", "document"],
    ["audit", "#/audit-packet?auditId=audit-2026", "audit-packet"]
  ];
  for (const [stage, href, expected] of cases) {
    const owners = destinations.filter((destination) => (
      destination.stage === stage && workflowHrefBelongsToPage(destination, href)
    ));
    assert.equal(owners.length, 1, `${stage} ${href} should have one page owner`);
    assert.equal(owners[0].utility || owners[0].type, expected);
  }
  assert.equal(workflowHrefBelongsToPage(
    { type: "policy", href: "#/policies" },
    "#/retention-schedule?new=1&informationTypeId=customer"
  ), false);
  assert.equal(
    pageActionIdentity("#/resource/policy/policy-security?edit=1"),
    pageActionIdentity("#/resource/policy/policy-security?stage=policies")
  );
  assert.notEqual(
    pageActionIdentity("#/retention-schedule?informationTypeId=customer"),
    pageActionIdentity("#/retention-schedule?informationTypeId=security-log")
  );
  assert.notEqual(
    pageActionIdentity("#/retention-schedule", "collection-review-information-type"),
    pageActionIdentity("#/retention-schedule", "collection-review-retention-schedule-item")
  );
  assert.match(APP_SCRIPT, /function distinctPageActionItems\(items\)/);
  assert.match(APP_SCRIPT, /pageActionIdentity\(href, item\.key \|\| item\.id\)/);
  assert.match(APP_SCRIPT, /workflowItemHref\(item\) \|\| "#\/retention-schedule"/);
  assert.doesNotMatch(APP_SCRIPT, /\{ type: item\.resourceType \|\| "retention-schedule-item" \}/);
  assert.doesNotMatch(APP_SCRIPT, /\.\.\.programReadinessWorkflowItems\(\)/);
  assert.match(APP_SCRIPT, /const audit = selectDefaultAudit\(audits, state\.programReadiness\?\.asOf \|\| currentDate\(\)\)/);
});

test("resolves typed workflow destinations without combining a collection type with a review ID", () => {
  const cases = [
    [{ kind: "record", resourceType: "component", resourceId: "component-example" }, "#/resource/component/component-example"],
    [{ kind: "collection", resourceType: "component" }, "#/resources/component"],
    [{ kind: "collection", resourceType: "document", create: true }, "#/resources/document?new=1"],
    [{ kind: "collection-review", resourceType: "component" }, "#/resources/component?review-collection=1"],
    [{ kind: "collection-review", resourceType: "retention-schedule-item" }, "#/retention-schedule"],
    [{ kind: "collection", resourceType: "document", create: true, scheduleDocument: true }, "#/resources/document?new=1&documentScope=program&documentKind=schedule&programRole=required&title=Data%20Retention%20Schedule"]
  ];
  for (const [destination, expected] of cases) {
    assert.equal(resolveWorkflowDestination(destination, { retentionScheduleApproval: true }), expected);
  }
  const review = { kind: "collection-review", resourceType: "retention-schedule-item" };
  assert.notEqual(resolveWorkflowDestination(review, { retentionScheduleApproval: true }),
    "#/resource/retention-schedule-item/collection-review-retention");
  assert.equal(resolveWorkflowDestination(
    { kind: "record", resourceType: "retention-schedule-item", resourceId: "collection-review-retention" },
    {
      retentionScheduleApproval: true,
      resourceTypes: { "retention-schedule-item": {} },
      resources: [{ record: { type: "collection-review", id: "collection-review-retention" } }]
    }
  ), "#/retention-schedule");
  assert.equal(resolveWorkflowDestination(
    { kind: "record", resourceType: "component", resourceId: "component-current", edit: true },
    { resourceTypes: { component: {} }, resources: [{ record: { type: "component", id: "component-current" } }] }
  ), "#/resource/component/component-current?edit=1");
  assert.equal(resolveWorkflowDestination(
    { kind: "collection", resourceType: "component", create: true },
    { readOnly: true }
  ), "#/resources/component");
  assert.match(APP_SCRIPT, /const resolveWorkflowDestination = function resolveWorkflowDestination/);
  assert.doesNotMatch(APP_SCRIPT, /function retentionCollectionActionHref/);
});

test("loads calculated state only for the current browser route", () => {
  assert.match(APP_SCRIPT, /fetchJson\("\/api\/state\/bootstrap"\)/);
  assert.match(APP_SCRIPT, /function desiredStateSections\(route\)/);
  assert.match(APP_SCRIPT, /route\.name === "audit-packet"[\s\S]*"audits"/);
  assert.match(APP_SCRIPT, /data-load-workflow>Calculate action/);
  assert.match(APP_SCRIPT, /loadStateSection\("workflow"\)/);
  assert.match(APP_SCRIPT, /tokenQuery = token \? "\?token="/);
  assert.match(APP_SCRIPT, /"&history=false&workflow=true"/);
  assert.match(APP_SCRIPT, /"history=only"/);
  assert.match(APP_SCRIPT, /entry\.historyLoaded === false/);
  assert.match(APP_SCRIPT, /response\.status === 409 && token/);
  assert.match(APP_SCRIPT, /detail\.stateToken === token && state\.stateToken === token/);
  assert.doesNotMatch(APP_SCRIPT, /fetchJson\("\/api\/state"\)/);
  assert.match(APP_SCRIPT, /prefer: "respond-async"/);
});

test("resource detail retries when a concurrent section refresh replaces its state token", async () => {
  const start = APP_SCRIPT.indexOf("async function loadResourceDetail");
  const end = APP_SCRIPT.indexOf("function issueSeed", start);
  const source = APP_SCRIPT.slice(start, end);
  let resolveOldDetail;
  let detailCalls = 0;
  let renders = 0;
  const oldDetailResponse = new Promise((resolve) => { resolveOldDetail = resolve; });
  const harness = new Function("dependencies", `
    let state = dependencies.state;
    const resourceDetailRequests = new Map();
    const stateSectionRequests = new Map();
    let expiredStateRefresh = null;
    const localFetch = dependencies.localFetch;
    const pendingStateFetch = dependencies.localFetch;
    const fetch = dependencies.fetch;
    const normalizeAppState = (value) => value;
    const responseMessage = async () => "request failed";
    const parseRoute = () => ({ name: "detail", type: "person", id: "person-owner" });
    const render = dependencies.render;
    const loadStateForRoute = () => {};
    const root = { querySelector: () => null };
    const esc = String;
    ${source}
    return { loadResourceDetail, refreshExpiredAppState, state: () => state };
  `)({
    state: {
      stateToken: "token-a",
      selectedProgramId: null,
      resources: [{ record: { type: "person", id: "person-owner" }, detailsLoaded: false }]
    },
    localFetch: async () => {
      detailCalls += 1;
      if (detailCalls === 1) return oldDetailResponse;
      return {
        ok: true,
        status: 200,
        json: async () => ({
          stateToken: "token-b",
          detailsLoaded: true,
          record: { type: "person", id: "person-owner", title: "Owner" }
        })
      };
    },
    fetch: async () => ({
      ok: true,
      json: async () => ({
        stateToken: "token-b",
        selectedProgramId: null,
        resources: [{ record: { type: "person", id: "person-owner" }, detailsLoaded: false }],
        sections: {}
      })
    }),
    render: () => { renders += 1; }
  });

  const detailPromise = harness.loadResourceDetail("person", "person-owner");
  await new Promise((resolve) => setImmediate(resolve));
  await harness.refreshExpiredAppState("token-a");
  resolveOldDetail({
    ok: true,
    status: 200,
    json: async () => ({
      stateToken: "token-a",
      detailsLoaded: true,
      record: { type: "person", id: "person-owner", title: "Stale owner" }
    })
  });
  await detailPromise;

  assert.equal(detailCalls, 2);
  assert.equal(harness.state().resources[0].record.title, "Owner");
  assert.equal(renders, 1);
});

test("state sections start a new request after refreshing an expired token", async () => {
  const start = APP_SCRIPT.indexOf("function loadStateSection");
  const end = APP_SCRIPT.indexOf("function parseRoute", start);
  const source = APP_SCRIPT.slice(start, end);
  let calls = 0;
  const harness = new Function("dependencies", `
    let state = {
      stateToken: "token-a",
      selectedProgramId: null,
      sections: { program: "idle" }
    };
    const stateSectionRequests = new Map();
    const localFetch = dependencies.localFetch;
    const pendingStateFetch = dependencies.localFetch;
    const refreshExpiredAppState = async () => { state.stateToken = "token-b"; state.sections.program = "idle"; };
    const responseMessage = async () => "request failed";
    const render = () => {};
    const loadStateForRoute = () => {};
    const scheduleRepositorySyncPoll = () => {};
    const maybeRequestOnboarding = () => {};
    ${source}
    return { loadStateSection, state: () => state };
  `)({
    localFetch: async () => {
      calls += 1;
      if (calls === 1) return { ok: false, status: 409 };
      return {
        ok: true,
        status: 200,
        json: async () => ({
          stateToken: "token-b",
          state: { sections: { program: "complete" }, programReadiness: { status: "ready" } }
        })
      };
    }
  });

  await harness.loadStateSection("program");

  assert.equal(calls, 2);
  assert.equal(harness.state().sections.program, "complete");
  assert.equal(harness.state().programReadiness.status, "ready");
});

test("runs optional onboarding from committed renderer settings", () => {
  assert.match(APP_SCRIPT, /#resume-setup"\)\?\.addEventListener\("click", \(\) => requestOnboarding\(\{ setupOnly: true \}\)\)/);
  assert.doesNotThrow(() => new Function(APP_SCRIPT));
  assert.match(APP_SCRIPT, /rendererSettingsEntry\(\)\?\.record\.showOnboarding === true && !initialSetupSystem\(\)/);
  assert.match(APP_SCRIPT, /if \(section === "repository"\) maybeRequestOnboarding\(\)/);
  assert.match(APP_SCRIPT, /const setupPending = !setupSystem[\s\S]*setupSystem\.status !== "active"[\s\S]*activeProgram\(\)\.assuranceGoal === "none"/);
  assert.doesNotMatch(APP_SCRIPT, /const setupPending = rendererSettingsEntry\(\)\?\.record\.showOnboarding === true/);
  assert.match(APP_SCRIPT, /function initialSetupSystem\(\)/);
  assert.match(APP_SCRIPT, /function initialSetupBanner\(\)/);
  assert.match(APP_SCRIPT, /class="setup-draft-state"/);
  assert.match(APP_SCRIPT, /Review and confirm the initial scope/);
  assert.match(APP_SCRIPT, /Choose goal/);
  assert.match(APP_SCRIPT, /!state\.readOnly && rendererSettingsEntry/);
  assert.match(APP_SCRIPT, /onboardingDialog\.showModal\(\)/);
  assert.match(APP_SCRIPT, /onboardingDialog\.addEventListener\("cancel"/);
  assert.match(APP_SCRIPT, /function positionOnboardingShade\(target\)/);
  assert.match(APP_SCRIPT, /function onboardingTarget\(step\)/);
  assert.match(APP_SCRIPT, /window\.addEventListener\("scroll", positionCurrentOnboarding, true\)/);
  assert.match(APP_SCRIPT, /persistOnboardingPreference\(false\)/);
  assert.match(APP_SCRIPT, /localFetch\("\/api\/setup"/);
  assert.equal((APP_SCRIPT.match(/fetchJson\("\/api\/state\/bootstrap"\)/g) || []).length, 1);
  const saveOnboardingSource = APP_SCRIPT.match(/async function saveOnboarding[\s\S]*?\n}\n\nfunction showOnboardingError/)?.[0] || "";
  assert.doesNotMatch(saveOnboardingSource, /fetchJson\("\/api\/state"\)/);
  assert.match(saveOnboardingSource, /if \(onboardingBusy\) return/);
  assert.match(saveOnboardingSource, /applyMutationState\(result\)/);
  assert.match(APP_SCRIPT, /function applyFastMutationPatch\(result\) \{\s+state\.stateToken = null/);
  assert.match(APP_SCRIPT, /localFetch\("\/api\/git\/sync-status"\)/);
  assert.match(APP_SCRIPT, /function scheduleRepositorySyncPoll/);
  assert.match(APP_SCRIPT, /function repositorySyncAlert/);
  assert.match(APP_SCRIPT, /Saved locally, but Git sync failed/);
  assert.match(APP_SCRIPT, /Recalculating readiness and repository state/);
  assert.match(APP_SCRIPT, /function retryOnboardingSync/);
  assert.match(APP_SCRIPT, /if \(dialog\.dataset\.mutationBusy === "true"\) return/);
  assert.match(APP_SCRIPT, /setMutationBusy\(dialog, true, "Saving…"/);
  assert.match(APP_SCRIPT, /Files are the program/);
  assert.match(APP_SCRIPT, /Choose a goal/);
  assert.match(APP_SCRIPT, /function onboardingSteps\(\)[\s\S]*title: "Files are the program"[\s\S]*title: "Follow the audit chain"[\s\S]*title: "Run work and record changes"[\s\S]*title: "Choose a goal"/);
  assert.match(APP_SCRIPT, /target: "\.repo-chip",[\s\S]*title: "Files are the program"/);
  assert.match(APP_SCRIPT, /SOC 2 is an independent CPA report on controls tied to selected Trust Services Criteria/);
  assert.match(APP_SCRIPT, /Array\.isArray\(step\.body\)[\s\S]*<p class="onboarding-body">/);
  assert.match(APP_SCRIPT, /title: "Type 1"/);
  assert.match(APP_SCRIPT, /Optional before Type 2/);
  assert.match(APP_SCRIPT, /title: "Type 2"/);
  assert.match(APP_SCRIPT, /Evidence and populations must cover it/);
  assert.match(APP_SCRIPT, /The CPA tests and reports/);
  assert.match(APP_SCRIPT, /onboarding-after-sections/);
  assert.match(APP_SCRIPT, /class="onboarding-sections"/);
  assert.match(APP_SCRIPT, /Follow the audit chain/);
  assert.match(APP_SCRIPT, /Run work and record changes/);
  assert.match(APP_SCRIPT, /Policy Events add tasks when a listed change occurs/);
  assert.match(APP_SCRIPT, /Source files live under data\//);
  assert.match(APP_SCRIPT, /browser saves validate, commit, and push/);
  assert.match(APP_SCRIPT, /Record status tracks approval/);
  assert.match(APP_SCRIPT, /Open a task to see its owner, due date, and proof/);
  assert.doesNotMatch(APP_SCRIPT, /no fixed (?:deadline|cutoff|overdue)/i);
  assert.match(APP_SCRIPT, /data-onboarding="draft">Save as planned/);
  assert.doesNotMatch(APP_SCRIPT, /name="independentApproverName" maxlength/);
  assert.doesNotMatch(APP_SCRIPT, /name="independentApproverEmail" type="email" maxlength/);
  assert.match(APP_SCRIPT, /programGoal: onboardingDraft\.programGoal/);
  assert.doesNotMatch(APP_SCRIPT, /auditId: onboardingDraft\.auditId/);
  assert.match(APP_SCRIPT, /Create the first System and choose the program goal/);
  assert.match(APP_SCRIPT, /history\.replaceState\(null, "", draft \? "#\/" : "#\/stage\/scope"\)/);
  assert.match(APP_SCRIPT, /Planned saves a draft/);
  assert.match(APP_SCRIPT, /Confirm scope activates it/);
  assert.match(APP_SCRIPT, /Both add it to the Program/);
  assert.match(APP_SCRIPT, /data-onboarding="next">Confirm scope/);
  assert.match(APP_SCRIPT, /requestOnboarding\(\{ setupOnly: true \}\)/);
  assert.match(APP_SCRIPT, /onboardingStep = setupOnly \? onboardingSteps\(\)\.length - 1 : 0/);
  assert.match(APP_SCRIPT, /onboardingSetupOnly \? "Close" : "Skip onboarding"/);
  assert.match(APP_SCRIPT, /onboardingSetupOnly \? closeOnboarding : cancelOnboarding/);
  assert.match(APP_SCRIPT, /Completing onboarding will save its related Workspace, Program, System, Component, and renderer changes in one local commit, then push it in the background/);
  assert.match(APP_SCRIPT, /Manual repository mode/);
  assert.match(APP_SCRIPT, /Git setup needed/);
  assert.match(APP_SCRIPT, /Manual-mode writes still work/);
  assert.match(APP_SCRIPT, /The filegrc server is unavailable/);
  assert.match(APP_SCRIPT, /async function localFetch/);
  assert.match(APP_SCRIPT, /id="start-onboarding"/);
  assert.match(APP_SCRIPT, /id="commit-workspace"/);
  assert.match(APP_SCRIPT, /localFetch\("\/api\/commit"/);
  assert.match(APP_SCRIPT, /Commit and Push Workspace Changes/);
  assert.match(APP_SCRIPT, /result\.pushed/);
  assert.match(APP_SCRIPT, /result\.pushSkipped/);
  assert.match(APP_SCRIPT, /Commit locally/);
  assert.match(APP_SCRIPT, />Check incoming commits<\/button>/);
  assert.match(APP_SCRIPT, />Push<\/button>/);
  assert.match(APP_SCRIPT, /localFetch\("\/api\/git\/" \+ action/);
  assert.match(APP_SCRIPT, /state\.git\.upstream/);
  assert.match(APP_SCRIPT, /class="repository-sync-status"/);
  assert.match(APP_SCRIPT, /function conciseResourceDescription\(definition\)/);
  assert.match(APP_SCRIPT, /conciseResourceDescription\(definition\)[\s\S]*Git will record the author, time, reason, and diff/);
  assert.match(APP_SCRIPT, /Pushed " \+ result\.shortCommit/);
  assert.match(APP_SCRIPT, /Retry sync/);
  assert.doesNotMatch(APP_SCRIPT, /class="repository-override"/);
  assert.match(APP_SCRIPT, /class="panel repository-state-banner"/);
  assert.match(APP_SCRIPT, /Pending FileGRC-only Commits/);
  assert.match(APP_SCRIPT, /nextCalendarOccurrence\(recurrence, currentDate\(\)\)/);
  assert.match(APP_STYLES, /\.onboarding-dialog::backdrop\{/);
  assert.match(APP_STYLES, /\.onboarding-dialog::backdrop\{background:transparent;backdrop-filter:none\}/);
  assert.match(APP_STYLES, /\.onboarding-shade\{position:fixed;inset:0;z-index:60;pointer-events:none\}/);
  assert.match(APP_STYLES, /\.onboarding-focus\{/);
  assert.match(APP_SCRIPT, /class="onboarding-scroll"/);
  assert.match(APP_STYLES, /\.onboarding-dialog\[open\]\{display:flex;flex-direction:column/);
  assert.match(APP_STYLES, /\.onboarding-scroll\{min-height:0;overflow-y:auto\}/);
  assert.match(APP_STYLES, /\.onboarding-actions\{flex:0 0 auto;[\s\S]*border-top:1px solid var\(--line\)/);
  assert.match(APP_SCRIPT, /--onboarding-step-count:' \+ steps\.length/);
  assert.match(APP_STYLES, /\.onboarding-progress\{grid-template-columns:repeat\(var\(--onboarding-step-count\),1fr\)/);
  assert.match(APP_STYLES, /\.onboarding-body\+\.onboarding-body\{margin-top:8px\}/);
  assert.match(APP_STYLES, /\.onboarding-git-status\{display:flex/);
  assert.match(APP_STYLES, /\.commit-dialog\{width:min\(560px/);
  assert.match(APP_STYLES, /@media\(max-width:520px\)\{\.onboarding-form,\.onboarding-sections,\.setup-steps\{grid-template-columns:1fr\}/);
});

test("constrains required SOC 2 criteria to compatible applicability decisions", () => {
  assert.match(APP_SCRIPT, /state\.applicabilityConstraints\?\.\[entry\.record\.id\]/);
  assert.match(APP_SCRIPT, /required baseline/);
  assert.match(APP_SCRIPT, /constraint\?\.allowedDecisions/);
  assert.match(APP_SCRIPT, /constraint\?\.requiredDecision/);
  assert.match(APP_SCRIPT, /constraint\?\.defaultRationale/);
  assert.match(APP_STYLES, /\.applicability-baseline-note/);
  assert.match(APP_STYLES, /\.applicability-constraint/);
  assert.match(APP_SCRIPT, /noun === "criterion"\) return "criteria"/);
});

test("renders shared obligation and evidence-packet workflows", () => {
  assert.match(APP_SCRIPT, /function renderObligations\(main, params = new URLSearchParams\(\)\)/);
  assert.match(APP_SCRIPT, /const renderBoard = \(items, statuses\) => statuses\.map/);
  assert.doesNotMatch(APP_SCRIPT, /class="metrics obligation-metrics"/);
  assert.match(APP_SCRIPT, /queueState\(\)\.counts\.overdue/);
  assert.match(APP_SCRIPT, /queueState\(\)\.counts\.blocked/);
  assert.match(APP_SCRIPT, /queueState\(\)\.counts\.proposed/);
  assert.match(APP_SCRIPT, /daysUntilOverdue/);
  assert.match(APP_SCRIPT, /dueWindowStart/);
  assert.match(APP_SCRIPT, /dueWindowEnd/);
  assert.match(APP_SCRIPT, /overdueOn/);
  assert.match(APP_SCRIPT, /localFetch\("\/api\/obligation-events"/);
  assert.match(APP_SCRIPT, /Add Tasks to Work Queue/);
  assert.match(APP_SCRIPT, /const created = await response\.json\(\)/);
  assert.match(APP_SCRIPT, /taskCount: created\.actions\?\.length \|\| trigger\.steps\.length/);
  assert.match(APP_SCRIPT, /history\.replaceState\(null, "", "#\/stage\/run"\)/);
  assert.match(APP_SCRIPT, /localFetch\(url,[\s\S]*\/api\/obligation-completions/);
  assert.match(APP_SCRIPT, /function obligationCompletionSeed\(type, item, obligation\)/);
  assert.match(APP_SCRIPT, /function currentPeopleForParties\(ids = \[\], seen = new Set\(\)\)/);
  assert.match(APP_SCRIPT, /function completionTeam\(item\)/);
  assert.match(APP_SCRIPT, /blocked: "Assign current owner"/);
  assert.match(APP_SCRIPT, /completion\?\.blocked === "Assign current owner"/);
  assert.doesNotMatch(APP_SCRIPT, /people\.slice\(0, 1\)/);
  assert.match(APP_SCRIPT, /data-record-obligation/);
  assert.match(APP_SCRIPT, /data-expand-obligations/);
  assert.match(APP_SCRIPT, /#\/stage\/run\?section=events/);
  assert.match(APP_SCRIPT, /#\/stage\/run\?event=/);
  assert.match(APP_SCRIPT, /params\.get\("event"\)/);
  assert.match(APP_SCRIPT, /function renderAuditPacket\(main/);
  assert.match(APP_SCRIPT, /const soleEntry = audits\.length === 1 \? audits\[0\] : null/);
  assert.match(APP_SCRIPT, /requestedEntry \|\| openEntry \|\| soleEntry/);
  assert.doesNotMatch(APP_SCRIPT, /function renderProgramReadiness\(/);
  assert.match(APP_SCRIPT, /function renderAuditPreparation\(preparation\)/);
  assert.match(APP_SCRIPT, /Review both evidence paths/);
  assert.match(APP_SCRIPT, /filegrc Evidence/);
  assert.match(APP_SCRIPT, /Evidence Artifacts/);
  assert.match(APP_SCRIPT, /localFetch\("\/api\/audit-preparation"/);
  assert.match(APP_SCRIPT, /localFetch\("\/api\/evidence-packet"/);
  assert.match(APP_SCRIPT, /let latestPacketResult = null/);
  assert.match(APP_SCRIPT, /root\.querySelector\("#packet-results"\)/);
  assert.match(APP_SCRIPT, /Review fieldwork readiness, then build the evidence packet for the agreed audit date or period/);
  assert.match(APP_SCRIPT, /required for delivery/i);
  assert.match(APP_SCRIPT, /class="packet-preflight"/);
  assert.match(APP_SCRIPT, /Generate draft/);
  assert.match(APP_STYLES, /\.obligation-board\{display:grid/);
  assert.match(APP_STYLES, /\.badge\.status-overdue,\.badge\.status-blocked\{/);
  assert.match(APP_STYLES, /\.packet-builder form\{display:grid/);
  assert.match(APP_STYLES, /\.packet-preflight\{display:grid/);
});

test("keeps the overview focused on readiness, current work, and the audit", () => {
  assert.match(APP_SCRIPT, /function readinessOverview\(\)/);
  assert.match(APP_SCRIPT, /class="hero overview-hero"/);
  assert.match(APP_SCRIPT, /<span>' \+ esc\(label\) \+ '<\/span><strong>' \+ progress\.percent \+ '%<\/strong>/);
  assert.match(APP_SCRIPT, /progress\.mode === "operating-window" && !setupRegression \? "#\/stage\/run" : nextProgramStageHref\(\)/);
  assert.match(APP_SCRIPT, /pluralize\(noun, total\) \+ \(complete === 1 \? " is" : " are"\) \+ " ready\."/);
  assert.match(APP_SCRIPT, /function obligationBoardItems\(items, status\)/);
  assert.match(APP_SCRIPT, /function distinctObligationPreviews\(items, limit\)/);
  assert.match(APP_SCRIPT, /const previewObligations = distinctObligationPreviews\(openObligations, 3\)/);
  assert.doesNotMatch(APP_SCRIPT, /obligationPreview\(openObligations\.slice\(0, 3\)\)/);
  assert.match(APP_SCRIPT, /const acceptedEventTriggers = activePolicyEventTriggers\(state\.obligations\.triggers\)/);
  assert.match(APP_SCRIPT, /eventReminderPreview\(orderedPolicyEventTriggers\(acceptedEventTriggers\)\.slice\(0, 4\)\)/);
  assert.match(APP_SCRIPT, /const eventPanel = acceptedEventTriggers\.length/);
  assert.match(APP_SCRIPT, /function activeOperationItems\(items\)/);
  assert.match(APP_SCRIPT, /ready \? '<a class="button primary" href="' \+ nextProgramStageHref\(\)/);
  assert.doesNotMatch(APP_SCRIPT, /Build and test the management program first/);
  assert.doesNotMatch(APP_SCRIPT, /class="panel program-start-panel"/);
  assert.match(APP_SCRIPT, /class="overview-grid"/);
  assert.match(APP_SCRIPT, /class="panel obligation-panel"/);
  assert.match(APP_SCRIPT, /class="panel event-reminder-panel"/);
  assert.match(APP_SCRIPT, /class="panel audit-panel"/);
  assert.match(APP_SCRIPT, /No audit requests yet/);
  assert.doesNotMatch(APP_SCRIPT, /Baseline review/);
  assert.doesNotMatch(APP_SCRIPT, /Everything the program can track/);
  assert.doesNotMatch(APP_SCRIPT, /class="panel schedule-panel"/);
  assert.doesNotMatch(APP_SCRIPT, /function programSetup\(\)/);
  assert.match(APP_STYLES, /\.overview-hero\{min-height:72px;padding:10px 20px;align-items:center\}/);
  assert.match(APP_STYLES, /\.overview-grid\{display:grid;grid-template-columns:repeat\(2,minmax\(0,1fr\)\)/);
  assert.match(APP_STYLES, /\.readiness-map-head\{display:flex;justify-content:space-between\}/);
});

test("uses stage names and routes overview cards through stage pages", () => {
  assert.match(APP_SCRIPT, /const listStage = READINESS_STAGES\.find/);
  assert.match(APP_SCRIPT, /\|\| readinessStageForType\(type\)/);
  assert.match(APP_SCRIPT, /listStage\?\.title \|\| groupTitle/);
  assert.match(APP_SCRIPT, /function nextProgramStageHref\(\)/);
  assert.match(APP_SCRIPT, /READINESS_STAGES\.find\(\(stage\) => \{/);
  assert.match(APP_SCRIPT, /progress\.complete < progress\.total/);
  assert.doesNotMatch(APP_SCRIPT, /function readinessItemHref\(item\)/);
  assert.doesNotMatch(APP_SCRIPT, /Open checklist/);
  assert.doesNotMatch(APP_STYLES, /\.program-next-action\{/);
  assert.match(APP_SCRIPT, /#\/resources\/audit\?new=1/);
  assert.match(APP_SCRIPT, /params\.get\("new"\) === "1"[\s\S]*queueMicrotask\(\(\) => openEditor\(type, null, \{ seed \}\)\)/);
  assert.match(APP_SCRIPT, /informationTypeIds: \[params\.get\("informationTypeId"\)\]/);
  assert.equal(
    [...APP_SCRIPT.matchAll(/scopeResourceIds: params\.getAll\("scopeResourceId"\)/g)].length,
    2
  );
  assert.match(APP_SCRIPT, /scheduleDocumentId: params\.get\("scheduleDocumentId"\)/);
  assert.match(APP_SCRIPT, /scheduleDocuments\.length === 1/);
  assert.match(APP_SCRIPT, /item\.status === "action" && item\.id !== "collection-review-retention-schedule-item"/);
  assert.match(APP_SCRIPT, /function retentionUseReviewIds\(dialog\)/);
  assert.match(APP_SCRIPT, /item\.resourceId \|\| item\.subject\?\.id/);
  assert.match(APP_SCRIPT, /!selected\.sourceResourceIds\.length \|\| !selected\.targetResourceIds\.length/);
  assert.match(APP_SCRIPT, /!scheduleDocumentId \|\| !selected\.informationTypeIds\.length \|\| !selected\.scopeResourceIds\.length/);
  assert.match(APP_SCRIPT, /resourceType === "retention-schedule-item" && fieldName === "scheduleDocumentId"/);
  assert.match(APP_SCRIPT, /if \(route\.name === "detail"\) sections\.add\("workflow"\)/);
  assert.match(APP_STYLES, /\.readiness-state\{/);
});

test("builds a recovery view when workspace configuration is malformed", async (context) => {
  const root = await mkdtemp(join(tmpdir(), "filegrc-broken-workspace-"));
  context.after(() => import("node:fs/promises").then(({ rm }) => rm(root, { recursive: true, force: true })));
  await makeWorkspace(root);
  await writeFile(join(root, "data", "workspace.json"), '{"broken":\n', "utf8");
  const { state } = await buildWorkspace(root);
  assert.equal(state.workspace.organizationName, "Workspace configuration unavailable");
  assert.equal(state.validation.ok, false);
  assert.equal(state.validation.diagnostics.some(({ code }) => code === "missing-workspace"), true);
  assert.equal(state.validation.diagnostics.some(({ code }) => code === "invalid-json"), true);
});

function requestWithHeaders(url, headers) {
  return new Promise((resolve, reject) => {
    const outgoing = request(url, { headers }, (response) => {
      response.resume();
      response.once("end", () => resolve({ status: response.statusCode }));
    });
    outgoing.once("error", reject);
    outgoing.end();
  });
}

test("overview renders independently of workflow and keeps pending readiness explicit", () => {
  const routing = APP_SCRIPT.slice(APP_SCRIPT.indexOf("function blockingStateSections"), APP_SCRIPT.indexOf("function renderStateLoading"));
  const context = vm.createContext({ state: { model: { collectionReviews: {} } } });
  vm.runInContext(routing, context);
  assert.deepEqual(Array.from(vm.runInContext('blockingStateSections({ name: "home" })', context)), []);
  assert.deepEqual(Array.from(vm.runInContext('desiredStateSections({ name: "home" })', context)).sort(), ["obligations", "program", "repository"]);
  assert.ok(vm.runInContext('desiredStateSections({ name: "stage", stageId: "audit" }).includes("audits")', context));
  assert.ok(vm.runInContext('desiredStateSections({ name: "stage", stageId: "controls" }).includes("workflow")', context));
  const rendering = APP_SCRIPT.slice(APP_SCRIPT.indexOf("function overviewSectionStatus"), APP_SCRIPT.indexOf("function initialSetupSystem"));
  const overview = vm.createContext({
    state: { sections: { program: "loading", obligations: "loading" }, programReadiness: {} },
    READINESS_STAGES: PROGRAM_PATH,
    esc: (value) => String(value),
    nextProgramStageHref: () => "#/stage/scope",
    resourcesOfType: () => [],
    activeProgram: () => ({ id: "program-example" }),
    pluralize: (noun, count) => noun + (count === 1 ? "" : "s"),
    operationProgress: () => ({ status: "Not started", tone: "warn" }),
    stageProgress: () => ({ status: "In progress", complete: 1, total: 3, tone: "warn" })
  });
  vm.runInContext(rendering, overview);
  let html = vm.runInContext('readinessOverview()', overview);
  for (const stage of PROGRAM_PATH) assert.ok(html.includes(`href="#/stage/${stage.id}"`));
  assert.match(html, /Checking readiness/);
  assert.match(html, /Unresolved work will appear/);
  assert.doesNotMatch(html, />Ready<|>Continue</);
  overview.state.sections.program = "complete";
  overview.state.sections.obligations = "complete";
  overview.state.programReadiness.stages = [{ id: "scope", counts: { action: 2 }, status: "action" }];
  html = vm.runInContext('readinessOverview()', overview);
  assert.match(html, /Needs work/);
  assert.match(html, /Not started/);
  assert.doesNotMatch(html, /checks need work/);
  overview.resourcesOfType = () => [{ record: { programId: "program-other" } }];
  html = vm.runInContext("readinessOverview()", overview);
  assert.doesNotMatch(html, /engagement, open checks/);
  overview.resourcesOfType = () => [{ record: { programId: "program-example" } }];
  html = vm.runInContext("readinessOverview()", overview);
  assert.match(html, /1 engagement, open checks/);
  overview.state.sections.workflow = "complete";
  html = vm.runInContext("readinessOverview()", overview);
  assert.match(html, /2 pages need work/);
  overview.state.sections.workflow = "idle";
  assert.doesNotMatch(html, /Checking readiness|>Ready</);
  overview.state.sections.program = "error";
  overview.state.sectionErrors = { program: "Readiness verification failed" };
  html = vm.runInContext('readinessOverview()', overview);
  assert.match(html, /role="alert"/);
  assert.match(html, /Readiness verification failed/);
  assert.match(html, /Check unavailable/);
});

test("warm bootstrap caches reject changed governed Markdown and still report approval drift", async (context) => {
  const root = await mkdtemp(join(tmpdir(), "filegrc-overview-approved-content-"));
  context.after(() => import("node:fs/promises").then(({ rm }) => rm(root, { recursive: true, force: true })));
  await makeWorkspace(root);
  const { calculateRevision } = await import("../src/revisions.js");
  const source = "# Information Security Policy\n\nOwners review access before granting it.\n";
  await mkdir(join(root, "data", "policies"));
  await writeJson(join(root, "data", "policies", "policy-approved.json"), {
    id: "policy-approved", type: "policy", title: "Information Security Policy",
    status: "approved", ownerIds: ["person-owner"], approverIds: ["person-approver"],
    approvedOn: "2026-01-01", approvedContentRevisions: { "policies/policy-approved.md": calculateRevision("content", source) }
  });
  const path = join(root, "data", "policies", "policy-approved.md");
  await writeFile(path, source);
  const served = await serveWorkspace(root, { port: 0 });
  context.after(() => new Promise((resolve) => served.server.close(resolve)));
  const bootstrap = async () => (await fetch(`${served.url}/api/state/bootstrap`)).json();
  const repository = (state) => fetch(`${served.url}/api/state/repository?token=${state.stateToken}`);
  for (let index = 0; index < 2; index += 1) {
    const state = await bootstrap();
    const response = await repository(state);
    assert.equal(response.status, 200);
    assert.equal((await response.json()).state.validation.diagnostics.some(({ code }) => code === "approval-content-changed"), false);
  }
  const warm = await bootstrap();
  await writeFile(path, source + "Owners also review access monthly.\n");
  assert.equal((await repository(warm)).status, 409);
  const changed = await bootstrap();
  const response = await repository(changed);
  assert.equal(response.status, 200);
  assert.ok((await response.json()).state.validation.diagnostics.some(({ code }) => code === "approval-content-changed"));
});


test("Step 3 combines activation into one box while preserving unavailable content and gaps", () => {
  const source = APP_SCRIPT.slice(APP_SCRIPT.indexOf("function programActivationAssessments"), APP_SCRIPT.indexOf("function openProgramActivationDialog"));
  const state = {
    resources: ["policy-ready", "document-ready", "training-blocked"].map((id) => ({ record: { id, status: "approved" } })),
    programReadiness: {
      policyActivations: [{ policyId: "policy-ready", state: "approved-implementation-pending", gapCount: 2 }],
      documentActivations: [{ documentId: "document-ready", state: "ready-to-activate" }],
      trainingActivations: [{ trainingId: "training-blocked", state: "approved-implementation-pending", gapCount: 1 }]
    }
  };
  const context = vm.createContext({ state, pluralize: (word, count) => word + (count === 1 ? "" : "s"), documentActivationCards: () => "Document and Training details", policyActivationCards: () => "Policy gaps" });
  vm.runInContext(source, context);
  assert.deepEqual(Array.from(context.programActivationCandidates(), ({ resourceId }) => resourceId), ["policy-ready", "document-ready"]);
  const html = context.renderProgramActivation();
  assert.equal((html.match(/<h2>Activation<\/h2>/g) || []).length, 1);
  assert.equal((html.match(/data-review-program-activation/g) || []).length, 1);
  assert.match(html, /1 cannot activate yet/);
  assert.match(html, /3 gaps to review/);
  assert.match(html, /<details class="activation-details">/);
  assert.doesNotMatch(html, /activation-details" open/);
  state.readOnly = true;
  assert.doesNotMatch(context.renderProgramActivation(), /data-review-program-activation/);
  assert.match(context.renderProgramActivation(true), /Continue to Step 4/);
  state.readOnly = false;
  state.resources = [];
  assert.match(context.renderProgramActivation(), /data-review-program-activation disabled/);
});

test("reporting approval accepts minute-precision local inputs and keeps DST checks", () => {
  const start = APP_SCRIPT.indexOf("function localDateTimeInput(");
  const end = APP_SCRIPT.indexOf("function resourceGuide(", start);
  const convert = vm.runInNewContext(APP_SCRIPT.slice(start, end) + "\nzonedTimestampFromLocal", { Date, Intl });
  assert.equal(convert("2026-10-13T00:00", "America/Chicago"), "2026-10-13T00:00:00-05:00");
  assert.equal(convert("2026-10-12T12:04:32", "America/Chicago"), "2026-10-12T12:04:32-05:00");
  assert.throws(() => convert("2026-03-08T02:30", "America/Chicago"), /does not exist/);
});


test("guided Evidence verification preserves hidden attachments and clears only model-disallowed values", () => {
  const source = APP_SCRIPT.slice(APP_SCRIPT.indexOf("function readGuidedRecord"), APP_SCRIPT.indexOf("function relationCandidates"));
  const conditions = APP_SCRIPT.slice(APP_SCRIPT.indexOf("function conditionMatchesValues"), APP_SCRIPT.indexOf("function formatValue"));
  const read = vm.runInNewContext(source + conditions + "\nreadGuidedRecord", { structuredClone });
  const fields = loadModel(13).resources.evidence.fields;
  const base = { id: "evidence-retained", type: "evidence", status: "collected", sourceKind: "component",
    sourceComponentId: "component-source", filePaths: ["evidence/evidence-retained/export.csv"] };
  const group = (name, value, hidden = false) => ({ hidden, dataset: { fieldGroup: name, kind: "enum" }, querySelector: () => ({ value }) });
  const groups = [group("status", "verified"), group("sourceKind", "component"), group("filePaths", "", true), group("sourceComponentId", "", true)];
  const dialog = { querySelectorAll: () => groups };
  const verified = read(dialog, base, fields);
  assert.deepEqual(verified, { ...base, status: "verified" });
  groups[1] = group("sourceKind", "external-reference");
  const external = read(dialog, base, fields);
  assert.equal(external.sourceKind, "external-reference");
  assert.equal(external.filePaths, undefined);
  assert.equal(external.sourceComponentId, undefined);
});


test("waiting population work remains visible in the neutral queue", () => {
  const source = APP_SCRIPT.slice(APP_SCRIPT.indexOf("function activeOperationItems"), APP_SCRIPT.indexOf("function policyEventTrigger", APP_SCRIPT.indexOf("function activeOperationItems")));
  const select = vm.runInNewContext(source + "\nactiveOperationItems");
  const waiting = { status: "waiting", title: "Population cutoff pending" };
  assert.equal(select([waiting, { status: "complete" }]).length, 1);
  assert.equal(select([waiting])[0], waiting);
  assert.match(APP_STYLES, /status-waiting\{background:#e8ebed;color:#4b5960/);
});

test("snapshot date selection reuses a frozen occurrence date and skips fixed cutoffs", async () => {
  const source = APP_SCRIPT.slice(APP_SCRIPT.indexOf("function observationDateForItem"), APP_SCRIPT.indexOf("async function openObligationRuleCorrection"));
  const rule = { id: "rule-snapshot", selector: { cutoff: "window-end" } };
  const occurrence = { id: "occurrence-snapshot", membershipCutoffAt: "2026-10-20" };
  const select = vm.runInNewContext(source + "\nobservationDateForItem", { state: { resources: [rule, occurrence].map((record) => ({ record })) } });
  const item = { ruleId: rule.id, occurrenceId: occurrence.id };
  assert.equal(await select(item), undefined);
  rule.selector.cutoff = "review-date";
  assert.equal(await select(item), "2026-10-20");
});


test("waiting card timing never claims completion or an actionable deadline", () => {
  const source = APP_SCRIPT.slice(APP_SCRIPT.indexOf("function windowText"), APP_SCRIPT.indexOf("function relativeEventWindow"));
  const timing = vm.runInNewContext(source + "\n({ windowText, timingText })", { formatCalendarDate: String });
  const item = { status: "waiting", dueWindowStart: "2026-10-01", dueWindowEnd: "2026-10-31", overdueOn: "2026-11-01" };
  assert.equal(timing.timingText(item), "Awaiting population cutoff");
  assert.equal(timing.windowText(item), "Recorded work window: 2026-10-01 through 2026-10-31.");
});


test("snapshot population copy requests an actual observation date without inventing a cutoff", () => {
  const card = APP_SCRIPT.slice(APP_SCRIPT.indexOf("function obligationCard"), APP_SCRIPT.indexOf("function actionCompletionPlan"));
  const review = APP_SCRIPT.slice(APP_SCRIPT.indexOf("function occurrenceMemberReview"), APP_SCRIPT.indexOf("function applyOccurrenceMemberReview"));
  const context = vm.createContext({ state: { readOnly: true }, esc: String, titleCase: String, properCase: String, formatReference: String, timingText: () => "Upcoming", windowText: () => "Allowed window", obligationCompletionPlan: () => null });
  vm.runInContext(card + review, context);
  context.item = { obligationId: "review", ruleId: "rule-review", title: "Periodic review", status: "upcoming", kind: "calendar", expectedCount: 1, completedCount: 0, membershipFinal: false, membershipCutoffAt: null };
  let html = vm.runInContext("obligationCard(item)", context);
  assert.match(html, /record the actual population observation date/);
  assert.doesNotMatch(html, /through \.|null|undefined/);
  context.record = { members: [], membershipCutoffAt: null };
  html = vm.runInContext("occurrenceMemberReview(record, false)", context);
  assert.match(html, /date you actually observed this population/);
  assert.doesNotMatch(html, /through \.|null|undefined/);
  context.item.membershipCutoffAt = "2026-10-31";
  context.record.membershipCutoffAt = "2026-10-31";
  assert.match(vm.runInContext("obligationCard(item)", context), /population remains open through 2026-10-31/);
  assert.match(vm.runInContext("occurrenceMemberReview(record, false)", context), /Population remains open through 2026-10-31/);
  context.item.awaitingPeriodEnd = true;
  context.item.requiredCoverage = { endsOn: "2026-12-31" };
  context.record.requiredCoverage = { endsOn: "2026-12-31" };
  assert.match(vm.runInContext("obligationCard(item)", context), /awaiting full period end 2026-12-31/);
  assert.match(vm.runInContext("occurrenceMemberReview(record, true, false)", context), /inclusive final day/);
  delete context.item.requiredCoverage;
  delete context.record.requiredCoverage;
  assert.match(vm.runInContext("obligationCard(item)", context), /review the required period end/);
  assert.match(vm.runInContext("occurrenceMemberReview(record, true, false)", context), /Review the required period end/);
});


test("browser pending reads keep waiting for actual state and stop on errors or changed tokens", async () => {
  const start = APP_SCRIPT.indexOf("async function pendingStateFetch");
  const end = APP_SCRIPT.indexOf("async function localFetch", start);
  const source = APP_SCRIPT.slice(start, end);
  function harness(responses, now = () => 0) {
    let calls = 0;
    const state = { stateToken: "token-a" };
    const load = new Function("dependencies", `
      const state = dependencies.state;
      const programSelectionGeneration = 0;
      const Date = { now: dependencies.now };
      const setTimeout = (resolve) => { resolve(); };
      const localFetch = dependencies.fetch;
      ${source}
      return pendingStateFetch;
    `)({ state, now, fetch: async (_url, options) => {
      assert.equal(options.headers.prefer, "respond-async");
      const next = responses[calls++];
      return typeof next === "function" ? next(state) : next;
    } });
    return { load, calls: () => calls };
  }
  const pending = () => new Response(JSON.stringify({ stateToken: "token-a", status: "pending" }), { status: 202 });
  const complete = new Response(JSON.stringify({ stateToken: "token-a", state: {} }), { status: 200 });
  const ordinary = harness([pending(), pending(), complete]);
  assert.equal(await ordinary.load("/api/state/repository?token=token-a"), complete);
  assert.equal(ordinary.calls(), 3);
  const failed = harness([new Response("failure", { status: 503 })]);
  assert.equal((await failed.load("/api/state/repository?token=token-a")).status, 503);
  assert.equal(failed.calls(), 1);
  const changed = harness([(state) => { state.stateToken = "token-b"; return pending(); }]);
  assert.equal((await changed.load("/api/state/repository?token=token-a")).status, 409);
  assert.equal(changed.calls(), 1);
  let clock = 0;
  const bounded = harness([pending()], () => clock++ === 0 ? 0 : 135_000);
  await assert.rejects(bounded.load("/api/state/repository?token=token-a"), /taking too long/);
  assert.equal(bounded.calls(), 1);
});


test("schedule review timing identifies the timezone beside before and after cutoffs", () => {
  const source = APP_SCRIPT.slice(APP_SCRIPT.indexOf("function scheduleTimingHtml"), APP_SCRIPT.indexOf("function scheduleChangeContextHtml"));
  const render = vm.runInNewContext(source + "\nscheduleTimingHtml", { esc: String });
  const facts = { recurrence: { mode: "calendar", unit: "month", interval: 3, anchorDate: "2027-01-01" },
    nextWindow: { dueWindowStart: "2027-01-01", dueWindowEnd: "2027-03-31", overdueOn: "2027-04-01" } };
  const prior = render({ ...facts, timezone: "America/Chicago" });
  const current = render({ ...facts, timezone: "UTC" });
  assert.match(prior, /Timezone: <strong>America\/Chicago<\/strong>/);
  assert.match(current, /Timezone: <strong>UTC<\/strong>/);
  assert.match(prior, /2027-03-31/);
  assert.match(current, /2027-03-31/);
});


test("direct collection review intent survives either lazy-state order and is consumed only once", () => {
  const source = APP_SCRIPT.slice(APP_SCRIPT.indexOf("function openLinkedCollectionReview"), APP_SCRIPT.indexOf("function scheduleTimingHtml"));
  for (const order of ["program-first", "repository-first"]) {
    const state = { readOnly: true };
    let available = false, open = false, clicks = 0, routeType = "obligation";
    let params = new URLSearchParams("review-collection=1&q=review");
    const button = { disabled: false, click() { clicks++; open = true; } };
    const context = { state, URLSearchParams, encodeURIComponent,
      parseRoute: () => ({ name: "list", type: routeType, params }),
      root: { querySelector: () => available ? button : null },
      document: { querySelector: () => open ? {} : null },
      history: { replaceState(_state, _title, url) { params = new URLSearchParams(url.split("?")[1] || ""); } } };
    const attempt = vm.runInNewContext(source + "\nopenLinkedCollectionReview", context);
    if (order === "program-first") available = true;
    else state.readOnly = false;
    assert.equal(attempt("obligation"), false, order);
    assert.equal(params.get("review-collection"), "1", order);
    available = true; state.readOnly = false;
    assert.equal(attempt("obligation"), true, order);
    assert.equal(clicks, 1);
    assert.equal(params.get("review-collection"), null);
    assert.equal(params.get("q"), "review");
    open = false; // Cancelling the opened review cannot reopen it on a later render.
    assert.equal(attempt("obligation"), false);
    assert.equal(clicks, 1);
    params = new URLSearchParams("review-collection=1"); routeType = "person";
    assert.equal(attempt("obligation"), false, "a real navigation cancels the old collection intent");
    routeType = "obligation"; state.readOnly = true;
    assert.equal(attempt("obligation"), false, "a permanently read-only checkout never opens or writes");
    assert.equal(clicks, 1);
  }
});
