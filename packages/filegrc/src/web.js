import { installedVersion } from "./runtime-version.js";
import { createResourceId } from "./id.js";
import { selectDefaultAudit } from "./audit-selection.js";
import { MODEL_CAPABILITY_VERSIONS } from "../model/index.js";
import {
  calendarOccurrence,
  calendarOccurrenceIndex,
  formatCalendarDateUtc,
  nextCalendarOccurrence,
  parseCalendarDate,
  utcCalendarDate,
  validCalendarRecurrence
} from "./recurrence.js";
import { HOSTED_AUTOMATION, OPERATING_HOSTED_AUTOMATION } from "./hosted-automation.js";
import { PROGRAM_PATH, programPathForModel, RESOURCE_INSTRUCTIONS, RESOURCE_OUTPUTS, RESOURCE_PAGE_SUMMARIES } from "./program-path.js";
import { formatCalendarDate, formatLocalDateTime } from "./time.js";

export function dashboardProgramReadiness(programReadiness = {}) {
  const progress = programReadiness.progress || {};
  const lifecycle = progress.mode === "operating-window"
    ? {
        status: progress.status || (programReadiness.operating ? "Operating" : "Needs attention"),
        tone: programReadiness.operating ? "good" : "warn"
      }
    : programReadiness.operating
      ? { status: "Operating", tone: "good" }
      : programReadiness.evidenceReady
        ? { status: progress.status || "Evidence ready", tone: "good" }
        : { status: progress.status || "Needs work", tone: "warn" };
  return {
    mode: progress.mode || "setup-progress",
    label: progress.label || "Program setup",
    detail: progress.detail || `${progress.complete ?? 0} of ${progress.total ?? 0} required actions complete.`,
    percent: progress.percent ?? 0,
    complete: progress.complete ?? 0,
    total: progress.total ?? 0,
    ...lifecycle
  };
}

export function workflowHrefBelongsToPage(destination = {}, href = "") {
  const route = String(href).split("?")[0];
  if (!route) return false;
  if (destination.href === "#/policies") {
    return ["policy", "document", "training"].some((type) => route.startsWith(`#/resource/${type}/`));
  }
  if (destination.type) {
    return route === `#/resources/${destination.type}` || route.startsWith(`#/resource/${destination.type}/`);
  }
  return route === String(destination.href || "").split("?")[0];
}

export function pageActionIdentity(href = "", fallback = "") {
  const route = String(href).split("?")[0];
  return route.startsWith("#/resource/") ? route : fallback || href;
}

export function resolveWorkflowDestination(destination, options = {}) {
  if (!destination?.resourceType) return "";
  if (options.resourceTypes && !options.resourceTypes[destination.resourceType]) return "";
  const type = encodeURIComponent(destination.resourceType);
  if (destination.kind === "record") {
    const exists = !options.resources || options.resources.some((entry) => {
      const record = entry.record || entry;
      return record.type === destination.resourceType && record.id === destination.resourceId;
    });
    return destination.resourceId && exists
      ? `#/resource/${type}/${encodeURIComponent(destination.resourceId)}${destination.edit ? "?edit=1" : ""}`
      : resolveWorkflowDestination({ kind: "collection", resourceType: destination.resourceType }, options);
  }
  if (destination.kind === "collection-review") {
    if (destination.resourceType === "retention-schedule-item" && options.retentionScheduleApproval) {
      return "#/retention-schedule";
    }
    return `#/resources/${type}?review-collection=1`;
  }
  if (destination.kind === "collection") {
    const create = destination.create && !options.readOnly;
    if (destination.resourceType === "retention-schedule-item" && options.retentionScheduleApproval) {
      return create ? "#/retention-schedule?new=1" : "#/retention-schedule";
    }
    if (destination.resourceType === "document" && create && destination.scheduleDocument) {
      return "#/resources/document?new=1&documentScope=program&documentKind=schedule&programRole=required&title=Data%20Retention%20Schedule";
    }
    return `#/resources/${type}${create ? "?new=1" : ""}`;
  }
  return "";
}

export function renderIndex(state = null) {
  const snapshot = state
    ? `<script id="filegrc-data" type="application/json">${safeJson(state)}</script>`
    : "";
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width,initial-scale=1">
  <meta name="color-scheme" content="light dark">
  <title>FileGRC</title>
  <link rel="icon" type="image/png" href="./favicon.png">
  <link rel="stylesheet" href="./filegrc.css">
</head>
<body>
  <a class="skip-link" href="#main">Skip to content</a>
  <div id="app"><div class="loading" role="status" aria-live="polite" aria-busy="true"><span class="spinner" aria-hidden="true"></span><span>Loading workspace…</span></div></div>
  ${snapshot}
  <script src="./filegrc-app.js" defer></script>
</body>
</html>`;
}

export const APP_SCRIPT = String.raw`
const root = document.querySelector("#app");
let state;
const ENGINE_VERSION = ${JSON.stringify(installedVersion)};
const MODEL_CAPABILITY_VERSIONS = ${JSON.stringify(MODEL_CAPABILITY_VERSIONS)};
const modelSupports = (capability) => Number(state?.model?.modelVersion || 0) >= MODEL_CAPABILITY_VERSIONS[capability];
const LIST_PAGE_SIZE = 25;
const SEARCH_PAGE_SIZE = 25;
const HOSTED_AUTOMATION = ${JSON.stringify(HOSTED_AUTOMATION)};
const OPERATING_HOSTED_AUTOMATION = ${JSON.stringify(OPERATING_HOSTED_AUTOMATION)};
const NAV_GROUP_STORAGE_KEY = "filegrc.sidebar.groups.v3";
const NAV_SCROLL_STORAGE_KEY = "filegrc.sidebar.scroll.v1";
let navigationScrollTop = readNavigationScrollTop();
let latestPacketResult = null;
let latestPacketState = null;
let policyEventFeedback = null;
const SHARED_PROGRAM_STAGES = ${JSON.stringify(PROGRAM_PATH)};
const LEGACY_PROGRAM_STAGES = ${JSON.stringify(programPathForModel({ modelVersion: "10" }))};
let READINESS_STAGES = SHARED_PROGRAM_STAGES.map((stage) => ({
  ...stage,
  number: String(stage.number)
}));
const RESOURCE_GUIDE_INSTRUCTIONS = ${JSON.stringify(RESOURCE_INSTRUCTIONS)};
const RESOURCE_GUIDE_OUTPUTS = ${JSON.stringify(RESOURCE_OUTPUTS)};
const dashboardProgramReadiness = ${dashboardProgramReadiness.toString()};
const workflowHrefBelongsToPage = ${workflowHrefBelongsToPage.toString()};
const pageActionIdentity = ${pageActionIdentity.toString()};
const resolveWorkflowDestination = ${resolveWorkflowDestination.toString()};
const selectDefaultAudit = ${selectDefaultAudit.toString()};
const STAGE_PAGE_SUMMARIES = ${JSON.stringify({
  ...RESOURCE_PAGE_SUMMARIES,
  "utility:evidence-sources": "Check that each Control has an authoritative, retrievable evidence source.",
  "utility:retention-schedule": "Approve the governed schedule document and its structured rows as one revision.",
  "utility:audit-packet": "Review fieldwork readiness and build the indexed evidence packet."
})};
const RECORD_TEXT_FIELDS = new Set(["description", "statement", "activity", "purpose", "scope", "objective", "applicabilityRationale", "summary", "rationale", "businessPurpose", "changeSummary", "decisionSummary", "decisionRationale", "recommendation", "remediationPlan", "auditorNotes", "notPerformedReason"]);
const FINDING_SOURCE_TYPES = new Set(["control-test", "policy-review", "meeting", "risk", "risk-assessment", "vendor-review", "access-review", "incident", "exercise", "backup-test", "penetration-test", "audit"]);
const ACTION_ITEM_SOURCE_TYPES = new Set(["finding", "exception", "policy-review", "meeting", "risk", "risk-assessment", "vendor-review", "access-review", "vulnerability", "incident", "exercise", "backup-test", "data-request", "audit-request"]);
const TITLE_CASE_MINOR_WORDS = new Set(["a", "an", "and", "as", "at", "but", "by", "for", "in", "nor", "of", "on", "or", "per", "the", "to", "via", "vs"]);
const navigationGroupState = readNavigationGroupState();
let onboardingDialog = null;
let onboardingShade = null;
let onboardingStep = 0;
let onboardingDraft = null;
let onboardingBusy = false;
let onboardingSetupOnly = false;
let onboardingStillWorkingTimer = null;
let onboardingPendingDraft = false;
const resourceDetailRequests = new Map();
const stateSectionRequests = new Map();
let resourceGuideCleanup = null;
let recordOverflowCleanup = null;
let repositorySyncPollTimer = null;
let repositorySyncPollInFlight = false;
let mutationStateRefreshInFlight = false;
let mutationStateRefreshTimer = null;
let mutationStateRefreshRequested = false;
let programSelectionGeneration = 0;
let expiredStateRefresh = null;

function loadingIndicator(label) {
  return '<span class="spinner" aria-hidden="true"></span><span>' + esc(label) + '</span>';
}

function setLoadingContent(element, label) {
  if (!element) return;
  element.classList.add("is-loading");
  element.setAttribute("aria-busy", "true");
  element.innerHTML = loadingIndicator(label);
}

function clearLoadingContent(element, label = "") {
  if (!element) return;
  element.classList.remove("is-loading");
  element.removeAttribute("aria-busy");
  element.textContent = label;
}

function setButtonBusy(button, busy, label = "") {
  if (!button) return;
  if (busy) {
    if (!button.dataset.loadingIdle) {
      button.dataset.loadingIdle = button.innerHTML;
      button.dataset.loadingWasDisabled = String(button.disabled);
    }
    button.disabled = true;
    setLoadingContent(button, label);
    return;
  }
  const idle = button.dataset.loadingIdle;
  const wasDisabled = button.dataset.loadingWasDisabled === "true";
  clearLoadingContent(button);
  if (idle !== undefined) button.innerHTML = idle;
  button.disabled = wasDisabled;
  delete button.dataset.loadingIdle;
  delete button.dataset.loadingWasDisabled;
}

start().catch((error) => {
  root.innerHTML = '<main class="fatal"><h1>Could Not Load the Workspace</h1><pre></pre></main>';
  root.querySelector("pre").textContent = error.stack || error.message;
});

async function start() {
  const embedded = document.querySelector("#filegrc-data");
  state = normalizeAppState(embedded ? JSON.parse(embedded.textContent) : await fetchJson("/api/state/bootstrap"));
  window.addEventListener("hashchange", handleRouteChange);
  window.addEventListener("resize", positionCurrentOnboarding);
  window.addEventListener("scroll", positionCurrentOnboarding, true);
  render();
  loadStateForRoute();
  scheduleRepositorySyncPoll();
  maybeRequestOnboarding();
  if (state.stateToken) setInterval(checkWorkspaceState, 10_000);
}

function handleRouteChange() {
  document.querySelectorAll("dialog.editor[open], dialog.commit-dialog[open], dialog.alert-dialog[open]").forEach((dialog) => dialog.close());
  render();
  loadStateForRoute();
}

function render() {
  resourceGuideCleanup?.();
  resourceGuideCleanup = null;
  recordOverflowCleanup?.();
  recordOverflowCleanup = null;
  const previousNavigation = root.querySelector(".sidebar-nav");
  if (previousNavigation) navigationScrollTop = previousNavigation.scrollTop;
  const route = parseRoute();
  const nav = buildNavigation(route);
  root.innerHTML = '<div class="shell">' + nav + '<div class="workspace"><header class="topbar">' + topbar(route) + '</header>' + repositorySyncAlert() + '<main id="main"></main></div></div>';
  const nextNavigation = root.querySelector(".sidebar-nav");
  if (nextNavigation) nextNavigation.scrollTop = navigationScrollTop;
  const main = root.querySelector("main");
  const waitingFor = blockingStateSections(route).filter((section) => state.sections?.[section] !== "complete");
  if (state.refreshingAfterMutation) renderStateLoading(main, route, []);
  else if (waitingFor.length) renderStateLoading(main, route, waitingFor);
  else if (route.name === "home") renderHome(main);
  else if (route.name === "stage") renderStageOverview(main, route.stageId, route.params);
  else if (route.name === "policies") renderPoliciesPage(main, route.params);
  else if (route.name === "retention-schedule" && modelSupports("retention-schedule-approval")) renderRetentionSchedulePage(main, route.params);
  else if (route.name === "retention-schedule") renderList(main, "retention-schedule-item", route.params);
  else if (route.name === "evidence-sources") renderEvidenceSourcesPage(main);
  else if (route.name === "obligations") renderObligations(main, route.params);
  else if (route.name === "audit-packet") renderAuditPacket(main, route.params);
  else if (route.name === "list") renderList(main, route.type, route.params);
  else if (route.name === "detail") renderDetail(main, route.type, route.id, route.params);
  else if (route.name === "organization") renderOrganization(main);
  else if (route.name === "repository") renderRepository(main);
  else renderNotFound(main);
  bindCommon();
}

function normalizeAppState(next) {
  const stages = Number(next?.model?.modelVersion || 0) >= MODEL_CAPABILITY_VERSIONS["retention-schedule-approval"]
    ? SHARED_PROGRAM_STAGES
    : LEGACY_PROGRAM_STAGES;
  READINESS_STAGES = stages.map((stage) => ({ ...stage, number: String(stage.number) }));
  if (next.sections) return next;
  return {
    ...next,
    stateToken: null,
    sections: {
      repository: "complete",
      program: "complete",
      obligations: "complete",
      audits: "complete",
      workflow: "complete"
    }
  };
}

function blockingStateSections(route) {
  if (route.name === "home") return [];
  if (route.name === "repository") return ["repository"];
  if (route.name === "list" && ["requirement", "control", "commitment", "complementary-control"].includes(route.type)) return ["program"];
  if (route.name === "detail" && ["program", "requirement", "control", "commitment", "complementary-control"].includes(route.type)) return ["program"];
  if (route.name === "list" && route.type === "obligation") return ["obligations"];
  if (route.name === "obligations" || route.name === "stage" && route.stageId === "run") return ["program", "obligations"];
  if (route.name === "audit-packet") return ["repository", "program", "obligations", "audits"];
  if (route.name === "evidence-sources") return ["program", "workflow"];
  if (route.name === "policies") return ["program", "workflow"];
  if (route.name === "retention-schedule") return ["program", "workflow"];
  if (route.name === "stage" && route.stageId === "audit") return ["program", "workflow", "audits"];
  if (route.name === "stage") return ["program", "workflow"];
  return [];
}

function desiredStateSections(route) {
  const sections = new Set(["repository", ...blockingStateSections(route)]);
  if (route.name === "home") {
    sections.add("program");
    sections.add("obligations");
  }
  if (route.name === "list" && (["requirement", "requirement-mapping"].includes(route.type) || state.model.collectionReviews?.[route.type])) sections.add("program");
  if (route.name === "detail" && ["policy", "document", "training", "control", "component", "requirement-mapping", "retention-schedule-item"].includes(route.type)) sections.add("program");
  if (route.name === "detail") sections.add("workflow");
  if (route.name === "detail" && ["obligation", "action-item", "obligation-event"].includes(route.type)) sections.add("obligations");
  if (route.name === "detail" && route.type === "audit") sections.add("audits");
  return [...sections];
}

function renderStateLoading(main, route, sections) {
  const failed = sections.find((section) => state.sections?.[section] === "error");
  const title = failed ? "Could Not Finish Loading" : route.name === "home" ? "Loading Program Overview" : "Loading Current Workspace State";
  const message = failed
    ? state.sectionErrors?.[failed] || "Reload the workspace and try again."
    : "Records are ready. FileGRC is calculating the information needed for this page.";
  main.innerHTML = '<div class="page"><section class="panel state-loading" role="' + (failed ? "alert" : "status") + '" aria-live="polite"' + (failed ? "" : ' aria-busy="true"') + '>' + (failed ? "" : '<span class="spinner spinner-large" aria-hidden="true"></span>') + '<div><p class="kicker">' + (failed ? "Loading error" : "One moment") + '</p><h2>' + esc(title) + '</h2><p>' + esc(message) + '</p>' + (failed ? '<button class="button" type="button" data-retry-state>Retry loading</button>' : '') + '</div></section></div>';
}

function loadStateForRoute() {
  const route = parseRoute();
  for (const section of desiredStateSections(route)) loadStateSection(section);
}

function loadStateSection(section, refreshExpired = true) {
  if (!state.stateToken || state.sections?.[section] === "complete") return Promise.resolve();
  if (stateSectionRequests.has(section)) return stateSectionRequests.get(section);
  state.sections[section] = "loading";
  const token = state.stateToken;
  const programQuery = state.selectedProgramId ? "&programId=" + encodeURIComponent(state.selectedProgramId) : "";
  const request = pendingStateFetch("/api/state/" + encodeURIComponent(section) + "?token=" + encodeURIComponent(token) + programQuery)
    .then(async (response) => {
      if (response.status === 409 && refreshExpired && state.stateToken === token) {
        await refreshExpiredAppState(token);
        render();
        if (stateSectionRequests.get(section) === request) stateSectionRequests.delete(section);
        return loadStateSection(section, false);
      }
      if (!response.ok) throw new Error(await responseMessage(response));
      const result = await response.json();
      if (state.stateToken !== result.stateToken) return;
      Object.assign(state, result.state);
      state.sections[section] = "complete";
      render();
      loadStateForRoute();
      scheduleRepositorySyncPoll();
      if (section === "repository") maybeRequestOnboarding();
    })
    .catch((error) => {
      if (state.stateToken !== token) return;
      state.sections[section] = "error";
      state.sectionErrors = { ...(state.sectionErrors || {}), [section]: error.message };
      render();
    })
    .finally(() => {
      if (stateSectionRequests.get(section) === request) stateSectionRequests.delete(section);
    });
  stateSectionRequests.set(section, request);
  return request;
}

function parseRoute() {
  const [path, query = ""] = location.hash.replace(/^#\/?/, "").split("?", 2);
  let parts;
  try {
    parts = path.split("/").filter(Boolean).map(decodeURIComponent);
  } catch {
    return { name: "missing" };
  }
  if (!parts.length) return { name: "home" };
  if (parts.length === 2 && parts[0] === "stage" && parts[1]) return { name: "stage", stageId: parts[1], params: new URLSearchParams(query) };
  if (parts.length === 1 && parts[0] === "obligations") return { name: "obligations", params: new URLSearchParams(query) };
  if (parts.length === 1 && parts[0] === "evidence-sources") return { name: "evidence-sources", params: new URLSearchParams(query) };
  if (parts.length === 1 && parts[0] === "policies") return { name: "policies", params: new URLSearchParams(query) };
  if (parts.length === 1 && parts[0] === "retention-schedule") return { name: "retention-schedule", params: new URLSearchParams(query) };
  if (parts.length === 1 && parts[0] === "audit-packet") return { name: "audit-packet", params: new URLSearchParams(query) };
  if (parts.length === 2 && parts[0] === "resources" && parts[1]) return { name: "list", type: parts[1], params: new URLSearchParams(query) };
  if (parts.length === 3 && parts[0] === "resource" && parts[1] && parts[2]) return { name: "detail", type: parts[1], id: parts[2], params: new URLSearchParams(query) };
  if (parts.length === 1 && parts[0] === "organization") return { name: "organization" };
  if (parts.length === 1 && parts[0] === "repository") return { name: "repository" };
  return { name: "missing" };
}

function buildNavigation(route) {
  const currentStage = readinessStageForRoute(route);
  const contextualStageId = route.params?.get("stage");
  const stages = READINESS_STAGES.map((stage) => {
    const stagePageCurrent = (route.name === "stage" && route.stageId === stage.id)
      || (stage.id === "run" && route.name === "obligations");
    const stageOpen = navigationGroupState[stage.id] ?? currentStage?.id === stage.id;
    const sections = stage.sections.map((section) => {
      const sectionKey = stage.id + ":" + section.id;
      const sectionCurrent = (route.type && section.types.includes(route.type) && (!contextualStageId || contextualStageId === stage.id))
        || (section.relatedLinks || []).some((link) => route.type === link.type && contextualStageId === stage.id)
        || (section.utility === "obligation-board" && route.name === "obligations")
        || (section.utility === "audit-packet" && route.name === "audit-packet")
        || (section.utility === "evidence-sources" && route.name === "evidence-sources")
        || (section.relatedLinks || []).some((link) => link.href === "#/" + route.name)
        || (section.utility === "retention-schedule" && route.name === "retention-schedule");
      const sectionOpen = navigationGroupState[sectionKey] ?? (sectionCurrent || section.defaultOpen);
      const resources = section.types
        .map((type) => [type, state.model.resources[type]])
        .filter(([, definition]) => definition);
      const direct = stage.sections.length === 1 || sectionDestinations(section).length === 1;
      const links = resources.map(([type, definition]) => {
        const current = route.type === type && (!contextualStageId || contextualStageId === stage.id);
        return '<a class="' + (direct ? "nav-direct " : "") + (current ? "current" : "") + '" href="#/resources/' + encodeURIComponent(type) + '"><span>' + esc(titleCase(definition.pluralTitle)) + '</span><span class="nav-control-slot" aria-hidden="true"></span></a>';
      }).join("") + (section.relatedLinks || []).map((link) => {
        const current = route.type === link.type && contextualStageId === stage.id
          || link.href === "#/stage/" + route.stageId
          || link.href === "#/" + route.name;
        return '<a class="' + (direct ? "nav-direct " : "") + (current ? "current" : "") + '" href="' + esc(link.href) + '"><span>' + esc(link.label) + '</span><span class="nav-control-slot" aria-hidden="true"></span></a>';
      }).join("") + renderSidebarUtility(section.utility, route, direct);
      if (direct) return links;
      return '<section class="nav-group nav-subgroup ' + (sectionOpen ? "open" : "") + '" data-group="' + esc(sectionKey) + '"><button class="nav-subheading-row nav-subgroup-toggle" type="button" aria-label="' + (sectionOpen ? "Collapse " : "Expand ") + esc(section.title) + '" aria-expanded="' + sectionOpen + '" aria-controls="nav-group-' + esc(sectionKey) + '"><span class="nav-subheading">' + esc(section.title) + '</span><svg class="nav-chevron" viewBox="0 0 12 12" aria-hidden="true"><path d="M4 2.5 7.5 6 4 9.5"></path></svg></button><div class="nav-items" id="nav-group-' + esc(sectionKey) + '">' + links + '</div></section>';
    }).join("");
    return '<section class="nav-group nav-stage ' + (stageOpen ? "open" : "") + '" data-group="' + esc(stage.id) + '"><div class="nav-heading-row"><a class="nav-heading ' + (stagePageCurrent ? "current" : "") + '" href="#/stage/' + encodeURIComponent(stage.id) + '"><span class="nav-stage-number">' + esc(stage.number) + '</span><span class="nav-stage-copy"><strong>' + esc(stage.title) + '</strong><small>' + esc(stage.description) + '</small></span></a><button class="nav-toggle nav-stage-toggle" type="button" aria-label="' + (stageOpen ? "Collapse " : "Expand ") + esc(stage.title) + '" aria-expanded="' + stageOpen + '" aria-controls="nav-group-' + esc(stage.id) + '"><svg class="nav-chevron" viewBox="0 0 12 12" aria-hidden="true"><path d="M4 2.5 7.5 6 4 9.5"></path></svg></button></div><div class="nav-items" id="nav-group-' + esc(stage.id) + '">' + sections + '</div></section>';
  }).join("");
  const organizationCurrent = route.name === "organization" || route.name === "repository" || ["workspace", "renderer-settings"].includes(route.type);
  const organizationName = state.workspace.organizationName || "Organization";
  const initial = organizationName.trim().charAt(0).toUpperCase() || "O";
  return '<aside class="sidebar" id="sidebar-navigation"><button class="nav-close" type="button" aria-label="Close navigation">×</button><a href="#/" class="brand"' + (route.name === "home" ? ' aria-current="page"' : "") + '><img class="mark" src="./logo-mark-white.png" alt="" width="39" height="39"><span><strong>FileGRC</strong><small>SOC 2 workspace</small></span></a><label class="search mobile-sidebar-search"><span aria-hidden="true">⌕</span><input data-global-search type="search" placeholder="Search records" aria-label="Search records"></label><nav class="sidebar-nav">' + stages + '</nav><div class="automation-nav-panel"><p>' + esc(HOSTED_AUTOMATION.compactMessage) + '</p><a class="hosted-automation-nav" href="' + esc(hostedNavigation()) + '" target="_blank" rel="noopener noreferrer">Autopilot <span aria-hidden="true">↗</span></a></div><div class="sidebar-footer"><a class="organization-nav ' + (organizationCurrent ? "current" : "") + '" href="#/organization"><span class="organization-mark">' + esc(initial) + '</span><span><strong>' + esc(organizationName) + '</strong><small>Organization</small></span><span class="organization-arrow">›</span></a></div></aside><button class="nav-scrim" type="button" aria-label="Close navigation"></button>';
}

function readinessStageForRoute(route) {
  if (route.name === "stage") return READINESS_STAGES.find((stage) => stage.id === route.stageId);
  if (route.name === "policies") return READINESS_STAGES.find((stage) => stage.id === "policies");
  const contextualStageId = route.params?.get("stage");
  const contextualStage = contextualStageId && READINESS_STAGES.find((stage) => (
    stage.id === contextualStageId
    && stage.sections.some((section) => (section.relatedLinks || []).some((link) => link.type === route.type))
  ));
  if (contextualStage) return contextualStage;
  return READINESS_STAGES.find((stage) => (
    (stage.supportingResourceTypes || []).includes(route.type)
    || stage.sections.some((section) => section.types.includes(route.type)
      || (section.utility === "obligation-board" && route.name === "obligations")
      || (section.utility === "audit-packet" && route.name === "audit-packet")
      || (section.utility === "evidence-sources" && route.name === "evidence-sources")
      || (section.utility === "retention-schedule" && route.name === "retention-schedule"))
  ));
}

function readinessStageForType(type) {
  return READINESS_STAGES.find((stage) => (
    (stage.supportingResourceTypes || []).includes(type)
    || stage.sections.some((section) => section.types.includes(type))
  ));
}

function activeProgram() {
  return resourcesOfType("program").find(({ record }) => record.id === state.selectedProgramId)
    ?.record
    || resourcesOfType("program").find(({ record }) => !["retired"].includes(record.status))?.record
    || state.workspace;
}

function renderSidebarUtility(utility, route, direct = false) {
  const directClass = direct ? "nav-direct " : "";
  if (utility === "obligation-board") return "";
  if (utility === "evidence-sources") {
    return '<a class="' + directClass + (route.name === "evidence-sources" ? "current" : "") + '" href="#/evidence-sources"><span>Evidence Sources</span><span class="nav-control-slot" aria-hidden="true"></span></a>';
  }
  if (utility === "retention-schedule") {
    return '<a class="' + directClass + (route.name === "retention-schedule" ? "current" : "") + '" href="#/retention-schedule"><span>Data Retention Schedule</span><span class="nav-control-slot" aria-hidden="true"></span></a>';
  }
  if (utility === "audit-packet") {
    return '<a class="' + directClass + 'audit-packet-link ' + (route.name === "audit-packet" ? "current" : "") + '" href="#/audit-packet"><span>Audit Evidence &amp; Packet</span><span class="nav-control-slot" aria-hidden="true"></span></a>';
  }
  return "";
}

function topbar(route) {
  const title = route.name === "home"
    ? "Program Overview"
    : route.name === "stage"
      ? READINESS_STAGES.find((stage) => stage.id === route.stageId)?.title || "Program"
    : route.name === "organization"
      ? "Organization"
      : route.name === "repository"
        ? "Repository"
        : route.name === "obligations"
          ? "Work Queue"
        : route.name === "audit-packet"
            ? "Audit Readiness"
          : route.name === "evidence-sources"
            ? "Evidence Sources"
          : route.name === "policies"
            ? "Policies"
          : route.name === "retention-schedule"
            ? "Data Retention Schedule"
            : route.name === "list" && route.type === "document"
              ? documentListTitle(route.params)
              : state.model.resources[route.type]?.pluralTitle || "FileGRC";
  const repositoryLoading = Boolean(state.repository?.loading);
  const repositoryError = state.sections?.repository === "error";
  const repositoryLabel = repositoryError
    ? "Git check failed"
    : repositoryLoading
    ? "Checking Git"
    : state.repository?.mode === "trunk"
    ? state.repository.label
    : state.git.available ? ((state.git.branch || "detached") + " · " + state.git.shortCommit) : "Git unavailable";
  const repositoryTone = repositoryError
    ? "warn"
    : repositoryLoading
    ? "neutral"
    : state.repository?.mode === "trunk"
    ? repositoryStatusTone(state.repository.status)
    : state.git.clean ? "good" : "warn";
  const validationLoading = Boolean(state.validation?.loading);
  const validationTone = repositoryError ? "warn" : validationLoading ? "neutral" : state.validation.ok ? "good" : "bad";
  const validationLabel = repositoryError ? "Data check failed" : validationLoading ? "Checking data" : state.validation.ok ? "Data valid" : state.validation.counts.errors + " validation errors";
  const programs = resourcesOfType("program").filter(({ record }) => record.status !== "retired");
  const programSelect = programs.length > 1 && !state.readOnly
    ? '<label class="program-select"><span class="sr-only">Current Program</span><select data-program-select>' + programs.map(({ record }) => '<option value="' + esc(record.id) + '" ' + (record.id === state.selectedProgramId ? "selected" : "") + '>' + esc(record.title) + '</option>').join("") + '</select></label>'
    : "";
  const validationMark = validationLoading && !repositoryError ? '<span class="spinner" aria-hidden="true"></span>' : '<span class="status-dot ' + validationTone + '"></span>';
  const repositoryBusy = repositoryLoading && !repositoryError || state.repository?.status === "syncing";
  const repositoryMark = repositoryBusy ? '<span class="spinner" aria-hidden="true"></span>' : '<span class="status-dot ' + repositoryTone + '"></span>';
  return '<button class="mobile-nav" type="button" aria-label="Open navigation" aria-controls="sidebar-navigation" aria-expanded="false">☰</button><div><small class="eyebrow">' + esc(state.workspace.organizationName) + '</small><h1>' + esc(titleCase(title)) + '</h1></div><div class="topbar-status">' + programSelect + topbarProgramReadiness() + '<label class="search topbar-search"><span aria-hidden="true">⌕</span><input data-global-search type="search" placeholder="Search records" aria-label="Search records"><kbd>/</kbd></label><a class="validation-chip' + (validationLoading && !repositoryError ? ' is-loading' : '') + '" href="#/repository"' + (validationLoading && !repositoryError ? ' aria-busy="true"' : '') + '>' + validationMark + validationLabel + '</a><a class="repo-chip' + (repositoryBusy ? ' is-loading' : '') + '" href="#/repository"' + (repositoryBusy ? ' aria-busy="true"' : '') + '>' + repositoryMark + esc(repositoryLabel) + '</a></div>';
}

function topbarProgramReadiness() {
  if (state.sections?.program !== "complete") {
    const loading = state.sections?.program !== "error";
    const label = loading ? "Checking" : "View";
    return '<a class="topbar-readiness' + (loading ? ' is-loading' : '') + '" href="#/"' + (loading ? ' aria-busy="true"' : '') + '><span class="topbar-readiness-copy"><span>Program readiness</span><strong>' + label + '</strong></span><span class="progress" aria-hidden="true"><span style="width:0%"></span></span></a>';
  }
  const progress = dashboardProgramReadiness(state.programReadiness);
  const setupRemaining = state.programReadiness.setupProgress?.remaining || 0;
  const setupRegression = progress.mode === "operating-window" && setupRemaining > 0;
  const href = progress.mode === "operating-window" && !setupRegression ? "#/stage/run" : nextProgramStageHref();
  const label = setupRegression
    ? progress.label + " · " + setupRemaining + " setup " + (setupRemaining === 1 ? "action" : "actions")
    : progress.label;
  const detail = setupRegression
    ? progress.detail + " " + setupRemaining + " required setup " + (setupRemaining === 1 ? "action also needs" : "actions also need") + " attention."
    : progress.detail;
  return '<a class="topbar-readiness" href="' + href + '" aria-label="' + esc(label + ": " + progress.percent + "%. " + detail + " " + progress.status + ".") + '"><span class="topbar-readiness-copy"><span>' + esc(label) + '</span><strong>' + progress.percent + '%</strong></span><span class="progress" aria-hidden="true"><span style="width:' + progress.percent + '%"></span></span></a>';
}

function repositoryStatusTone(status) {
  if (status === "synced") return "good";
  if (status === "syncing") return "neutral";
  return "warn";
}

function repositorySyncAlert() {
  if (state.repository?.status === "syncing") {
    return '<div class="repository-sync-alert syncing is-loading" role="status" aria-live="polite" aria-busy="true"><span class="spinner" aria-hidden="true"></span><span><strong>Saved and committed locally.</strong> Git push is continuing in the background. Other changes unlock when synchronization finishes.</span><a href="#/repository">View status</a></div>';
  }
  const message = state.repository?.backgroundSyncError;
  if (!message) return "";
  return '<div class="repository-sync-alert" role="alert"><span class="status-dot warn"></span><span><strong>Saved locally, but Git sync failed.</strong> ' + esc(message) + '</span><a href="#/repository">Review and retry</a></div>';
}

function renderHome(main) {
  const activeAudit = resourcesOfType("audit").find((item) => !["complete", "closed", "cancelled"].includes(item.record.status));
  const program = state.programReadiness;
  const activeFirm = activeAudit?.record.auditorVendorId;
  const setupSystem = initialSetupSystem();
  const setupPending = !setupSystem
    || setupSystem.status !== "active"
    || activeProgram().assuranceGoal === "none";
  const acceptedEventTriggers = activePolicyEventTriggers(state.obligations.triggers);
  const openObligations = activeOperationItems(queueState().items);
  const previewObligations = distinctObligationPreviews(openObligations, 3);
  const setupBanner = setupPending ? initialSetupBanner() : "";
  const auditPanel = program.evidenceReady
    ? '<section class="panel audit-panel"><div class="panel-head"><div><p class="kicker">Optional next phase</p><h3>' + esc(activeFirm ? titleCase(activeAudit.record.title) : "Target: " + program.target.label) + '</h3></div>' + (activeAudit ? '<a href="#/resource/audit/' + encodeURIComponent(activeAudit.record.id) + '">Open audit</a>' : '<a href="#/resources/audit">Engagements</a>') + '</div>' +
      (activeAudit ? auditProgress(activeAudit.record) + auditEngagementPrompt(activeAudit.record) : auditEngagementPrompt()) + '</section>'
    : "";
  const obligationPanel = state.sections?.obligations === "complete" && (program.evidenceReady || openObligations.length)
    ? '<section class="panel obligation-panel"><div class="panel-head"><div><p class="kicker">Work Queue</p><h3>Due Windows</h3></div><a href="#/stage/run">Open board</a></div>' + obligationPreview(previewObligations) + '</section>'
    : "";
  const eventPanel = acceptedEventTriggers.length
    ? '<section class="panel event-reminder-panel"><div class="panel-head"><div><p class="kicker">Event reminders</p><h3>Did Something Change?</h3></div><a href="#/stage/run?section=events">Trigger work</a></div>' + eventReminderPreview(orderedPolicyEventTriggers(acceptedEventTriggers).slice(0, 4)) + '</section>'
    : "";
  const operationPanels = obligationPanel + eventPanel;
  const overviewPanels = operationPanels + auditPanel;
  main.innerHTML = '<div class="page home-page"><section class="hero overview-hero"><div><p class="kicker">Current program state</p><h2>' + esc(titleCase(state.workspace.title)) + '</h2><p>' + esc(state.workspace.description || "Governance, risk, controls, evidence, and audit work maintained as plain files in Git.") + '</p></div></section>' + setupBanner + readinessOverview() +
    (overviewPanels ? '<div class="overview-grid">' + overviewPanels + '</div>' : '') + '</div>';
  main.querySelector("#resume-setup")?.addEventListener("click", () => requestOnboarding({ setupOnly: true }));
}

function overviewSectionStatus(section, label) {
  const failed = state.sections?.[section] === "error";
  return '<section class="panel overview-section-status" role="' + (failed ? 'alert' : 'status') + '"><p>' + esc(failed
    ? state.sectionErrors?.[section] || label + " could not load. Reload the workspace to retry."
    : label + " is being checked. Unresolved work will appear when the checks finish.") + '</p></section>';
}

function readinessOverview() {
  const ready = state.sections?.program === "complete";
  const stages = READINESS_STAGES.map((stage, index) => {
    const assessment = ready && state.programReadiness?.stages?.find(({ id }) => id === (stage.id === "run" ? "operation" : stage.id));
    const actions = assessment?.counts?.action || 0;
    let label = !ready ? state.sections?.program === "error" ? "Check unavailable" : "Checking readiness" : !assessment
      ? "Open checks" : actions ? "Needs work" : assessment.status === "complete" ? "Ready" : "Later";
    let tone = actions ? "bad" : assessment?.status === "complete" ? "good" : "neutral";
    if (stage.id === "run" && ready && state.sections?.obligations === "complete") {
      const progress = operationProgress();
      label = progress.status;
      tone = progress.tone;
    }
    if (stage.id === "audit") {
      const engagements = resourcesOfType("audit").filter(({ record }) => !record.programId || record.programId === activeProgram().id);
      label = engagements.length ? engagements.length + " " + pluralize("engagement", engagements.length) + ", open checks" : "Not started";
      tone = "neutral";
    }
    if (state.sections?.workflow === "complete") {
      const progress = stageProgress(stage);
      label = progress.status === "In progress" ? (progress.total - progress.complete) + " pages need work" : progress.status;
      tone = progress.tone;
    }
    return '<a href="#/stage/' + esc(stage.id) + '"><span>' + (index + 1) + '</span><strong>' + esc(stage.title) + '</strong><small>' + esc(stage.summary) + '</small><b class="readiness-state ' + esc(tone) + '">' + esc(label) + '</b></a>';
  });
  return '<section class="readiness-map"><div class="readiness-map-head"><div><p class="kicker">SOC 2 program path</p><h3>Prepare, Operate, Then Audit</h3></div>' + (ready ? '<a class="button primary" href="' + nextProgramStageHref() + '">Continue</a>' : '') + '</div><div class="readiness-flow">' + stages.join('') + '</div></section>'
    + (ready ? '' : overviewSectionStatus("program", "Program readiness"))
    + (state.sections?.obligations === "complete" ? '' : overviewSectionStatus("obligations", "Scheduled work"));
}

function initialSetupSystem() {
  const program = activeProgram();
  return resourcesOfType("system").find(({ record }) => (program.systemIds || []).includes(record.id) && record.status !== "retired")?.record || null;
}

function initialSetupBanner() {
  const program = activeProgram();
  const system = initialSetupSystem();
  if (!system) {
    return '<section class="setup-banner"><div><p class="kicker">Setup</p><h3>Define the service in scope</h3><p>Name the service and choose the program goal.</p></div><button class="button primary" type="button" id="resume-setup">Start setup</button></section>';
  }
  const goal = programGoalFromKind(program.assuranceGoal);
  const goalLabels = {
    readiness: "Program Readiness",
    "type-1": "SOC 2 Type 1",
    "type-2": "SOC 2 Type 2"
  };
  const goalLabel = goal === "none" ? "Choose goal" : goalLabels[goal];
  return '<section class="setup-banner"><div><p class="kicker">Setup draft</p><h3>' + esc(system.title) + '</h3><p>Review and confirm the initial scope.</p></div><div class="setup-draft-state"><span><small>Program goal</small><strong>' + esc(goalLabel) + '</strong></span><span><small>System</small><strong>' + esc(properCase(system.status)) + '</strong></span><button class="button primary" type="button" id="resume-setup">Resume setup</button></div></section>';
}

function nextProgramStageHref() {
  const firstAction = state.programReadiness?.firstAction;
  const recommendedStage = state.programReadiness?.stages?.find((stage) => stage.items.some((item) => (
    item.id === firstAction?.id && item.resourceId === firstAction?.resourceId
  )));
  if (recommendedStage) {
    return "#/stage/" + encodeURIComponent(recommendedStage.id === "operation" ? "run" : recommendedStage.id);
  }
  if (state.sections?.workflow !== "complete" && state.sections?.program === "complete") {
    const pending = state.programReadiness?.stages?.find(({ counts }) => counts?.action > 0);
    return "#/stage/" + (pending ? pending.id === "operation" ? "run" : pending.id : "audit");
  }
  const nextStage = READINESS_STAGES.find((stage) => {
    const progress = stageProgress(stage);
    return progress.complete < progress.total;
  }) || READINESS_STAGES.at(-1);
  if (!nextStage) return "#/stage/scope";
  return "#/stage/" + encodeURIComponent(nextStage.id);
}

function renderStageOverview(main, stageId, params = new URLSearchParams()) {
  const stage = READINESS_STAGES.find((candidate) => candidate.id === stageId);
  if (!stage) return renderNotFound(main);
  if (stage.id === "policies" && !modelSupports("retention-schedule-approval")) return renderPoliciesPage(main, params);
  if (stage.id === "run") return renderObligations(main, params);
  const progress = stageProgress(stage);
  main.innerHTML = '<div class="page stage-overview-page"><nav class="breadcrumbs"><a href="#/">Overview</a><span>/</span><span>' + esc(stage.title) + '</span></nav>' +
    '<section class="stage-overview-hero"><div><p class="kicker">Step ' + esc(stage.number) + ' of 5</p><h2>' + esc(stage.title) + '</h2><p>' + esc(stage.summary) + '</p></div>' + stageProgressCard(progress) + '</section>' +
    renderStageInstructions(stage) + renderStagePageIndex(stage) + (stage.id === "controls" ? renderOperatingPreparation() + renderFirstOperatingTasks(state.programReadiness?.stages?.find(({ id }) => id === "controls")?.items.find(({ id }) => id === "collection-review-obligation")?.firstOperatingTasks) + renderFinishStepThree() : "") + (stage.id === "audit" ? renderAuditDocumentActivationAssessments() : "") + '</div>';
  main.querySelector("[data-show-evidence-families]")?.addEventListener("click", (event) => {
    main.querySelectorAll("[data-evidence-family-extra]").forEach((card) => { card.hidden = false; });
    event.currentTarget.remove();
  });
  main.querySelector('.hosted-automation a[href="#program-content-cutover"]')?.addEventListener("click", (event) => {
    event.preventDefault();
    main.querySelector("#program-content-cutover")?.scrollIntoView({ behavior: "smooth", block: "start" });
  });
  main.querySelector("[data-review-program-activation]")?.addEventListener("click", openProgramActivationDialog);
  if (stage.id === "controls") {
    main.querySelector("[data-review-collection]")?.addEventListener("click", () => openCollectionReviewDialog("control"));
  }
  main.querySelector("[data-review-audit-document-activation]")?.addEventListener("click", (event) => {
    openDocumentActivationDialog(event.currentTarget.dataset.reviewAuditDocumentActivation);
  });
}

function renderPoliciesPage(main, params = new URLSearchParams()) {
  const guideTrigger = '<button class="guide-trigger" id="resource-guide-trigger" type="button" aria-label="About Policies" aria-haspopup="dialog" aria-controls="resource-guide" aria-expanded="false"><svg viewBox="0 0 20 20" aria-hidden="true"><circle cx="10" cy="10" r="8"></circle><path d="M7.8 7.5a2.4 2.4 0 1 1 3.25 2.25c-.7.31-1.05.72-1.05 1.5v.25M10 14.5v.1"></path></svg></button>';
  main.innerHTML = '<div class="page policies-page"><nav class="breadcrumbs"><a href="#/stage/policies">Step 2</a><span>/</span><span>Policies</span></nav>' +
    '<div class="page-intro"><div><p class="kicker">Step 2</p><div class="page-title-line"><h2>Policies</h2>' + guideTrigger + '</div><p>Review and approve the Policies, program Documents, and Training content that govern this program.</p></div></div>' + policyContentGuide() +
    renderPolicyApprovalGuidance() + renderPoliciesTable(params) + '</div>';
  resourceGuideCleanup = setupResourceGuide(main);
}

function policyContentGuide() {
  const section = READINESS_STAGES.find(({ id }) => id === "policies")?.sections.find(({ id }) => id === "policy-content");
  return '<section class="page-guide resource-guide-popover" id="resource-guide" role="dialog" aria-label="How to use Policies" hidden><div><span>Do now</span><p>' + esc(section?.instructions || "Review and approve the program's governing content.") + '</p></div><div><span>Output</span><p>' + esc(section?.output || "Approved content bound to the reviewed revisions.") + '</p></div></section>';
}

function renderRetentionSchedulePage(main, params = new URLSearchParams()) {
  const documentEntries = state.resources.filter(({ record }) => (
    record.type === "document"
    && record.documentKind === "schedule"
    && record.workflowScope === "program"
    && !["superseded", "retired"].includes(record.status)
  ));
  const documentEntry = documentEntries.length === 1 ? documentEntries[0] : null;
  const rows = resourcesOfType("retention-schedule-item")
    .sort((left, right) => left.record.title.localeCompare(right.record.title));
  const completedProposalIds = new Set(state.programReadiness?.stages
    ?.find(({ id }) => id === "policies")
    ?.items.filter(({ id, status }) => id.startsWith("retention-rule-") && status === "complete")
    .map(({ id }) => id.slice("retention-rule-".length)) || []);
  const proposedRows = rows.filter(({ record }) => completedProposalIds.has(record.id)).length;
  const documentReadiness = documentEntry ? retentionScheduleDocumentReadiness(documentEntry.record.id) : null;
  const documentReady = documentEntries.length === 1 && documentReadiness?.status === "complete";
  const documentAction = documentEntry
    ? '<a class="button" href="#/resource/document/' + encodeURIComponent(documentEntry.record.id) + '?stage=policies&documentScope=program">Review document</a>'
    : !documentEntries.length && !state.readOnly ? '<button class="button" type="button" data-add-retention-document>Add document</button>' : "";
  const documentSummary = documentEntries.length
    ? documentEntries.map((entry) => '<a href="#/resource/document/' + encodeURIComponent(entry.record.id) + '?stage=policies&documentScope=program"><strong>' + esc(entry.record.title) + '</strong><small>' + (documentEntries.length > 1 ? 'Resolve this duplicate before approval' : documentReadiness?.message || 'Policy, legal holds, exceptions, and disposal requirements') + '</small></a><span class="badge ' + (documentReady ? "good" : "warn") + '">' + (documentEntries.length > 1 ? "Duplicate" : documentReady ? "Ready" : "Needs work") + '</span>').join("")
    : '<span><strong>No governing document</strong><small>Add the schedule document before approving its rows.</small></span><span class="badge warn">Required</span>';
  const rowHtml = rows.length
    ? rows.map((entry) => {
        const { record } = entry;
        const informationTypes = (record.informationTypeIds || []).map(referenceTitle).join(", ") || "Not selected";
        const scope = (record.scopeResourceIds || []).map(referenceTitle).join(", ") || "Not selected";
        const cutoff = retentionCutoffLabel(record.cutoff);
        const period = retentionPeriodLabel(record.retentionPeriod);
        const action = record.dispositionAction ? properCase(record.dispositionAction) : "Not selected";
        const status = record.status === "active" && state.collectionReviews?.["retention-schedule-item"]?.status !== "current"
          ? "proposed"
          : displayStatus(record);
        return '<tr data-retention-row data-history="' + (["superseded", "retired"].includes(record.status) ? "true" : "false") + '"><td data-label="Rule" data-primary-field><a class="record-title" href="#/resource/retention-schedule-item/' + encodeURIComponent(record.id) + '?stage=policies">' + esc(record.title) + '</a><small>' + esc(record.description || record.id) + '</small></td><td data-label="Information types">' + esc(informationTypes) + '</td><td data-label="Scope">' + esc(scope) + '</td><td data-label="Retention"><strong>' + esc(period) + '</strong><small>From ' + esc(cutoff) + '</small></td><td data-label="Disposition">' + esc(action) + '</td><td data-label="Status">' + formatValue(status, "status", record.type, true) + '</td><td data-label="Next action">' + recordWorkflowCell("retention-schedule-item", entry, "?stage=policies") + '</td></tr>';
      }).join("")
    : '<tr><td colspan="7">' + empty("No retention rules are needed until an actual information use requires one.") + '</td></tr>';
  const add = state.readOnly ? "" : '<button class="button primary" type="button" data-add-retention-row>Add schedule row</button>';
  const guideTrigger = '<button class="guide-trigger" id="resource-guide-trigger" type="button" aria-label="About Data Retention Schedule" aria-haspopup="dialog" aria-controls="resource-guide" aria-expanded="false"><svg viewBox="0 0 20 20" aria-hidden="true"><circle cx="10" cy="10" r="8"></circle><path d="M7.8 7.5a2.4 2.4 0 1 1 3.25 2.25c-.7.31-1.05.72-1.05 1.5v.25M10 14.5v.1"></path></svg></button>';
  const initialFilter = params.get("q") || "";
  const showHistory = params.get("history") === "1";
  const retiredRows = rows.filter(({ record }) => ["superseded", "retired"].includes(record.status)).length;
  const tableTools = '<div class="retention-table-tools"><label><span class="sr-only">Filter schedule rows</span><input type="search" data-retention-search placeholder="Filter schedule rows" value="' + esc(initialFilter) + '"></label>' + (retiredRows ? '<label class="history-toggle"><input type="checkbox" data-retention-history ' + (showHistory ? "checked" : "") + '> Show ' + retiredRows + ' retired ' + pluralize("row", retiredRows) + '</label>' : '<input type="checkbox" data-retention-history hidden>') + '</div>';
  const applications = state.resources.filter(({ record }) => record.type === "retention-application");
  const applicationsPanel = state.model.resources["retention-application"] ? '<section class="retention-rows"><div class="section-head"><div><p class="kicker">Owner applicability decisions</p><h2>Applications of approved rules</h2><p>Apply an unchanged approved rule from its record page after confirming the complete rule fits. New categories, duties or retention rules need independent review.</p></div></div>' + (applications.length ? '<div class="record-table-wrap"><table class="record-table"><thead><tr><th>Application</th><th>Approved rule</th><th>Services or evidence populations</th><th>Owner review</th><th>Status</th><th>Next action</th></tr></thead><tbody>' + applications.map((item) => '<tr><td><a href="#/resource/retention-application/' + encodeURIComponent(item.record.id) + '">' + esc(item.record.title) + '</a></td><td>' + esc(referenceTitle(item.record.ruleId)) + '</td><td>' + esc((item.record.scopeResourceIds || []).map(referenceTitle).join(", ")) + '</td><td>' + esc(referenceTitle(item.record.reviewedById)) + '<small>' + esc(item.record.reviewedOn) + '</small></td><td>' + formatValue(item.record.status, "status", item.record.type, true) + '</td><td>' + recordWorkflowCell("retention-application", item) + '</td></tr>').join("") + '</tbody></table></div>' : '<p>No separate rule applications recorded.</p>') + '</section>' : "";
  main.innerHTML = '<div class="page retention-schedule-page"><nav class="breadcrumbs"><a href="#/stage/policies">Step 2</a><span>/</span><span>Data Retention Schedule</span></nav>' +
    '<div class="page-intro"><div><p class="kicker">Step 2</p><div class="page-title-line"><h2>Data Retention Schedule</h2>' + guideTrigger + '</div><p>Independent review approves the complete retention rules. Owners can apply an unchanged approved rule to additional services after reviewing its fit.</p></div><div class="actions">' + documentAction + add + '</div></div>' + resourceGuide("retention-schedule-item") +
    '<div class="retention-summary"><div><span class="retention-summary-label">Governing document</span>' + documentSummary + '</div><div><span class="retention-summary-label">Schedule revision</span><span><strong>' + proposedRows + ' completed ' + pluralize("proposal", proposedRows) + '</strong><small>Final approval follows every row proposal</small></span><span class="badge ' + (state.collectionReviews?.["retention-schedule-item"]?.status === "current" ? "good" : "warn") + '">' + (state.collectionReviews?.["retention-schedule-item"]?.status === "current" ? "Approved" : "Approval needed") + '</span></div></div>' +
    '<section class="retention-rows"><div class="section-head"><div><p class="kicker">Structured schedule</p><h2>Schedule rows</h2><p>Add a row when an Information Type and its operational scope need a distinct cutoff, period, or disposition rule.</p></div>' + tableTools + '</div><div class="record-table-wrap"><table class="record-table"><thead><tr><th>Rule</th><th>Information types</th><th>Scope</th><th>Retention</th><th>Disposition</th><th>Status</th><th>Next action</th></tr></thead><tbody>' + rowHtml + '</tbody></table></div><p class="retention-filter-empty" data-retention-empty hidden>No schedule rows match this filter.</p><p class="retention-row-count" data-retention-count aria-live="polite"></p><nav class="pagination retention-pagination" aria-label="Data Retention Schedule pages" hidden><button class="button" type="button" data-retention-page="previous">Previous</button><span class="page-status" aria-live="polite"></span><button class="button" type="button" data-retention-page="next">Next</button></nav></section>' +
    applicationsPanel + renderRetentionScheduleIssues() + collectionReviewPanel("retention-schedule-item", true) + '</div>';
  resourceGuideCleanup = setupResourceGuide(main);
  wireRetentionScheduleTable(rows.length, Number(params.get("page")) || 1);
  main.querySelector("[data-review-collection]")?.addEventListener("click", () => openCollectionReviewDialog("retention-schedule-item"));
  main.querySelector("[data-add-retention-document]")?.addEventListener("click", () => openEditor("document", null, {
    seed: {
      documentKind: "schedule",
      workflowScope: "program",
      programRole: "required"
    },
    description: "Write the governing Data Retention Schedule, link its Controls, and assign a separate approver before approving the document and schedule rows.",
    saveLabel: "Save schedule document"
  }));
  main.querySelector("[data-add-retention-row]")?.addEventListener("click", () => openRetentionScheduleItemEditor());
  main.querySelector(".retention-rows tbody")?.addEventListener("click", (event) => {
    if (event.target.closest("[data-load-workflow]")) loadStateSection("workflow");
  });
  if (params.get("new") === "1" && !state.readOnly) {
    const seed = {
      ...(params.get("title") ? { title: params.get("title") } : {}),
      ...(params.get("informationTypeId") ? { informationTypeIds: [params.get("informationTypeId")] } : {}),
      ...(params.getAll("scopeResourceId").length ? { scopeResourceIds: params.getAll("scopeResourceId") } : {}),
      ...(params.get("scheduleDocumentId") ? { scheduleDocumentId: params.get("scheduleDocumentId") } : {})
    };
    history.replaceState(null, "", "#/retention-schedule");
    queueMicrotask(() => openRetentionScheduleItemEditor(seed));
  }
}

function openRetentionScheduleItemEditor(seed = {}) {
  const scheduleDocuments = resourcesOfType("document").filter(({ record }) => (
    record.documentKind === "schedule"
    && record.workflowScope !== "engagement"
    && !["superseded", "retired"].includes(record.status)
  ));
  openEditor("retention-schedule-item", null, {
    seed: {
      ...(scheduleDocuments.length === 1 ? { scheduleDocumentId: scheduleDocuments[0].record.id } : {}),
      ...seed
    },
    description: "Define one retention decision. Keep it planned until its scope, cutoff, period, disposition, sources, owner review, and current revision bindings are complete.",
    saveLabel: "Save schedule row"
  });
}

function wireRetentionScheduleTable(total, initialPage = 1) {
  const table = root.querySelector(".retention-rows");
  if (!table) return;
  const search = table.querySelector("[data-retention-search]");
  const historyToggle = table.querySelector("[data-retention-history]");
  const count = table.querySelector("[data-retention-count]");
  const noResults = table.querySelector("[data-retention-empty]");
  const pagination = table.querySelector(".retention-pagination");
  const pageStatus = pagination.querySelector(".page-status");
  const previous = pagination.querySelector('[data-retention-page="previous"]');
  const next = pagination.querySelector('[data-retention-page="next"]');
  let pageNumber = Number.isInteger(initialPage) && initialPage > 0 ? initialPage : 1;
  const filter = () => {
    const query = search.value.trim().toLowerCase();
    const filtered = [...table.querySelectorAll("[data-retention-row]")].filter((row) => (
      (historyToggle.checked || row.dataset.history !== "true")
        && (!query || row.textContent.toLowerCase().includes(query))
    ));
    const totalPages = Math.max(1, Math.ceil(filtered.length / LIST_PAGE_SIZE));
    pageNumber = Math.min(pageNumber, totalPages);
    const start = (pageNumber - 1) * LIST_PAGE_SIZE;
    const visible = new Set(filtered.slice(start, start + LIST_PAGE_SIZE));
    table.querySelectorAll("[data-retention-row]").forEach((row) => { row.hidden = !visible.has(row); });
    noResults.hidden = filtered.length !== 0 || total === 0;
    const firstVisible = filtered.length ? start + 1 : 0;
    const lastVisible = Math.min(start + LIST_PAGE_SIZE, filtered.length);
    const hiddenByHistory = historyToggle.checked ? 0 : [...table.querySelectorAll('[data-retention-row][data-history="true"]')]
      .filter((row) => !query || row.textContent.toLowerCase().includes(query)).length;
    const matching = filtered.length + hiddenByHistory;
    count.textContent = firstVisible + "–" + lastVisible + " of " + filtered.length + (historyToggle.checked ? " shown " : " active ") + pluralize("row", filtered.length)
      + (hiddenByHistory ? " · " + hiddenByHistory + " retired hidden" : "")
      + (query ? " · " + matching + " matching" : "")
      + " · " + total + " total";
    pagination.hidden = totalPages === 1;
    pageStatus.textContent = "Page " + pageNumber + " of " + totalPages;
    previous.disabled = pageNumber === 1;
    next.disabled = pageNumber === totalPages;
  };
  const updateLocation = () => {
    const params = new URLSearchParams();
    if (search.value.trim()) params.set("q", search.value.trim());
    if (historyToggle.checked) params.set("history", "1");
    if (pageNumber > 1) params.set("page", String(pageNumber));
    history.replaceState(null, "", "#/retention-schedule" + (params.size ? "?" + params : ""));
  };
  search.addEventListener("input", () => { pageNumber = 1; filter(); updateLocation(); });
  historyToggle.addEventListener("change", () => { pageNumber = 1; filter(); updateLocation(); });
  previous.addEventListener("click", () => { pageNumber -= 1; filter(); updateLocation(); });
  next.addEventListener("click", () => { pageNumber += 1; filter(); updateLocation(); });
  filter();
}

function renderRetentionScheduleIssues() {
  const actions = retentionSchedulePageItems().filter((item) => (
    item.id !== "collection-review-retention-schedule-item"
      || !item.commands?.some((command) => command.includes(" review-collection retention-schedule-item"))
  ));
  if (!actions.length) return "";
  return '<section class="retention-issues"><div class="section-head"><div><p class="kicker">Before approval</p><h2>Items to resolve</h2></div></div><div class="retention-issue-list">' + actions.map((item) => {
    const href = item.href || workflowItemHref(item) || "#/retention-schedule";
    return '<a href="' + href + '"><span><strong>' + esc(item.title) + '</strong><small>' + esc(item.message) + '</small></span><b>Review</b></a>';
  }).join("") + '</div></section>';
}

function retentionScheduleDocumentReadiness(documentId) {
  const documentIssueCodes = new Set([
    "missing-retention-schedule-document",
    "multiple-retention-schedule-documents",
    "incomplete-retention-schedule-document"
  ]);
  const assessment = state.collectionReviews?.["retention-schedule-item"];
  const issue = (assessment?.proposalIssues ?? assessment?.approvalIssues)
    ?.find(({ code }) => documentIssueCodes.has(code));
  return issue
    ? { status: "action", message: issue.message }
    : { status: "complete", message: "The document proposal is complete. Final approval follows all completed row proposals." };
}

function referenceTitle(id) {
  return state.resources.find(({ record }) => record.id === id)?.record.title || id;
}

function retentionPeriodLabel(period) {
  if (!period) return "Not selected";
  if (period.basis === "permanent") return "Permanent";
  if (period.basis === "until-event") return "Until " + (period.event || "specified event");
  if (period.basis === "fixed" && Number.isFinite(period.amount) && period.unit) {
    return period.amount + " " + period.unit + (period.amount === 1 ? "" : "s");
  }
  return properCase(period.basis || "Configured");
}

function retentionCutoffLabel(cutoff) {
  if (!cutoff) return "cutoff not selected";
  if (cutoff.basis === "event") return cutoff.event || "specified event";
  return properCase(cutoff.basis || "configured cutoff");
}

function renderEvidenceSourcesPage(main) {
  main.innerHTML = '<div class="page"><nav class="breadcrumbs"><a href="#/stage/controls">Step 3</a><span>/</span><span>Evidence Sources</span></nav><section class="stage-overview-hero"><div><p class="kicker">Step 3.3</p><h2>Evidence Sources</h2><p>Check that each Control points to an authoritative Component that people can use to retrieve its expected evidence.</p></div></section>' + renderEvidenceReadiness() + '</div>';
  main.querySelector("[data-show-evidence-families]")?.addEventListener("click", (event) => {
    main.querySelectorAll("[data-evidence-family-extra]").forEach((card) => { card.hidden = false; });
    event.currentTarget.remove();
  });
}

function renderPolicyApprovalGuidance() {
  const proposals = state.programReadiness?.policyLibraryProposals || [];
  const proposalRows = proposals.map((proposal) => {
    const diffs = (proposal.changes || []).map(({ diff }) => diff).filter(Boolean).join("\n\n");
    const review = diffs
      ? '<details><summary>Review exact diff</summary><pre>' + esc(diffs) + '</pre></details><p><code>npx filegrc policy-library --accept ' + esc(proposal.id) + ' --proposal-revision ' + esc(proposal.revision) + ' --yes</code></p>'
      : "";
    return '<article><strong>' + esc(proposal.title) + '</strong><p>' + esc(proposal.message) + '</p>' + review + '<div class="evidence-map-references">' + proposal.policyIds.map((id) => formatReference(id)).join("") + '</div></article>';
  }).join("");
  return '<section class="policy-lifecycle-note panel ' + (proposalRows ? "" : "single") + '"><div><p class="kicker">Step 2 approval</p><h3>Approve the governed content</h3><p>Replace placeholders and confirm the intended values. Have a separate approver review the exact Markdown revision and record the approval date.</p></div>' + (proposalRows ? '<div class="policy-library-proposals">' + proposalRows + '</div>' : "") + '</section>';
}

function renderPoliciesTable(params = new URLSearchParams()) {
  const entries = state.resources.filter(({ record }) => (
    record.type === "policy"
    || record.type === "training"
    || record.type === "document" && !auditSpecificDocument(record) && record.documentKind !== "schedule"
  )).sort((left, right) => (
    ["policy", "document", "training"].indexOf(left.record.type) - ["policy", "document", "training"].indexOf(right.record.type)
    || left.record.title.localeCompare(right.record.title)
  ));
  const ownerNames = (record) => (record.ownerIds || []).map((id) => (
    state.resources.find(({ record: candidate }) => candidate.id === id)?.record.title || id
  ));
  const approverNames = (record) => (record.approverIds || record.approvedByIds || []).map((id) => (
    state.resources.find(({ record: candidate }) => candidate.id === id)?.record.title || id
  ));
  const typeLabel = (record) => record.type === "document" && record.documentKind
    ? '<span>' + esc(state.model.resources.document.title) + '<small>' + esc(properCase(record.documentKind)) + '</small></span>'
    : esc(state.model.resources[record.type].title);
  const approval = (record) => {
    const approvers = approverNames(record);
    const bound = Boolean(record.approvedContentRevisions || record.effectiveContentRevisions);
    if (!record.approvedOn || !approvers.length) return '<span class="muted">Not approved</span>';
    return '<span>' + esc(record.approvedOn) + '<small>' + esc(approvers.join(", ")) + (bound ? ' · Revision bound' : '') + '</small></span>';
  };
  const row = (entry) => {
    const record = entry.record;
    const detail = '#/resource/' + encodeURIComponent(record.type) + '/' + encodeURIComponent(record.id) + '?stage=policies' + (record.type === "document" ? '&documentScope=program' : '');
    const owners = ownerNames(record);
    return '<tr data-policy-content-row data-history="' + (["superseded", "retired"].includes(record.status) ? 'true' : 'false') + '"><td data-label="Name" data-primary-field><a class="record-title" href="' + detail + '">' + esc(record.title) + '</a><small><code>' + esc(record.id) + '</code></small></td><td data-label="Type" class="policy-content-type">' + typeLabel(record) + '</td><td data-label="Owner">' + (owners.length ? esc(owners.join(", ")) : '<span class="muted">Missing</span>') + '</td><td data-label="Status">' + formatValue(displayStatus(record), "status", record.type, true) + '</td><td data-label="Approval" class="policy-content-approval">' + approval(record) + '</td><td data-label="Next action">' + policyContentWorkflowCell(entry) + '</td></tr>';
  };
  const add = !state.readOnly
    ? '<details class="policy-content-add"><summary class="button primary">Add</summary><div><button type="button" data-add-policy-content="policy">Policy</button><button type="button" data-add-policy-content="document">Document</button><button type="button" data-add-policy-content="training">Training</button></div></details>'
    : '';
  const initialFilter = params.get("q") || "";
  const showHistory = params.get("history") === "1";
  const emptyRow = '<tr><td colspan="6">' + empty('No governed content has been created.') + '</td></tr>';
  const html = '<section class="policy-content-table"><div class="section-head"><div><p class="kicker">Policies, Documents, and Training</p><h2>Governed content</h2><p>Review every program artifact in one place. Each row keeps its own type-specific fields and Git file.</p></div><div class="policy-content-tools"><label><span class="sr-only">Filter policies</span><input type="search" data-policy-content-search placeholder="Filter policies" value="' + esc(initialFilter) + '"></label><label class="history-toggle"><input type="checkbox" data-policy-content-history ' + (showHistory ? "checked" : "") + '> Show retired</label>' + add + '</div></div><div class="record-table-wrap"><table class="record-table"><thead><tr><th>Name</th><th>Type</th><th>Owner</th><th>Status</th><th>Approval</th><th>Next action</th></tr></thead><tbody data-policy-content-body>' + (entries.length ? entries.map(row).join('') : emptyRow) + '</tbody></table></div><p class="policy-content-filter-empty" data-policy-content-empty hidden>No governed content matches this filter.</p><p class="policy-content-count" data-policy-content-count aria-live="polite"></p></section>';
  queueMicrotask(() => wirePoliciesTable(entries.length));
  return html;
}

function wirePoliciesTable(total) {
  const table = root.querySelector('.policy-content-table');
  if (!table) return;
  const search = table.querySelector('[data-policy-content-search]');
  const historyToggle = table.querySelector('[data-policy-content-history]');
  const count = table.querySelector('[data-policy-content-count]');
  const noResults = table.querySelector('[data-policy-content-empty]');
  const filter = () => {
    const query = search.value.trim().toLowerCase();
    let visible = 0;
    table.querySelectorAll('[data-policy-content-row]').forEach((row) => {
      const show = (historyToggle.checked || row.dataset.history !== 'true')
        && (!query || row.textContent.toLowerCase().includes(query));
      row.hidden = !show;
      if (show) visible += 1;
    });
    noResults.hidden = visible !== 0 || total === 0;
    count.textContent = visible + ' of ' + total + ' ' + pluralize('artifact', total);
  };
  const updateLocation = () => {
    const params = new URLSearchParams();
    if (search.value.trim()) params.set("q", search.value.trim());
    if (historyToggle.checked) params.set("history", "1");
    history.replaceState(null, "", "#/policies" + (params.size ? "?" + params : ""));
  };
  search.addEventListener('input', () => { filter(); updateLocation(); });
  historyToggle.addEventListener('change', () => { filter(); updateLocation(); });
  table.querySelectorAll('[data-add-policy-content]').forEach((button) => {
    button.addEventListener('click', () => openEditor(button.dataset.addPolicyContent));
  });
  filter();
}

function policyContentWorkflowCell(entry) {
  const record = entry.record;
  const items = recordWorkflowItems(record.type, record.id);
  if (!items.length) return '<span class="record-workflow-clear">No calculated action</span>';
  const item = items[0];
  let href = workflowItemHref(item) || '#/resource/' + encodeURIComponent(record.type) + '/' + encodeURIComponent(record.id) + '?stage=policies';
  if (href.startsWith('#/resource/' + encodeURIComponent(record.type) + '/') && !href.includes('?')) href += '?stage=policies';
  const title = ["draft", "in-review"].includes(record.status)
    ? "Complete and approve"
    : record.status === "approved"
      ? "Implement and activate"
      : "Resolve readiness gaps";
  return '<a class="record-workflow-action policy-content-next-action" href="' + href + '"><span class="workflow-finding-status ' + esc(item.state) + '">' + esc(properCase(item.state)) + '</span><span><strong>' + esc(title) + '</strong><small>' + items.length + ' ' + pluralize('check', items.length) + '</small></span></a>';
}

function documentActivationCards() {
  const assessments = [
    ...(state.programReadiness?.documentActivations || []).map((item) => ({ ...item, resourceType: "document", resourceId: item.documentId })),
    ...(state.programReadiness?.trainingActivations || []).map((item) => ({ ...item, resourceType: "training", resourceId: item.trainingId }))
  ];
  if (!assessments.length) return "";
  const cards = assessments.map((assessment) => {
    const operating = assessment.state === "active-and-operating";
    const controls = assessment.missingImplementationControlIds.length
      ? '<div class="policy-activation-gaps"><div><small>Controls still being implemented</small><div class="evidence-map-references">' + assessment.missingImplementationControlIds.map((id) => formatReference(id, "control")).join("") + '</div></div></div>'
      : "";
    const schedule = assessment.resourceType === "training" && !assessment.assignmentScheduled
      ? '<p class="policy-activation-warning">Enable at least one assignment Obligation before activating this Training.</p>'
      : '';
    const detail = '#/resource/' + assessment.resourceType + '/' + encodeURIComponent(assessment.resourceId) + '?stage=controls' + (assessment.resourceType === "document" ? '&documentScope=program' : '');
    return '<article class="policy-activation-card ' + esc(assessment.state) + '"><div class="evidence-map-card-head"><div><span class="badge ' + (operating ? "good" : "warn") + '">' + esc(assessment.label) + '</span><h3><a href="' + detail + '">' + esc(assessment.title) + '</a></h3></div><small>' + assessment.gapCount + ' ' + pluralize("gap", assessment.gapCount) + '</small></div>' + controls + schedule + '<div class="policy-activation-actions"><a class="button" href="' + detail + '">View ' + esc(properCase(assessment.resourceType)) + '</a></div></article>';
  }).join("");
  return cards;
}

function renderAuditDocumentActivationAssessments() {
  const audits = resourcesOfType("audit").map(({ record }) => record)
    .filter((record) => !state.selectedProgramId || record.programId === state.selectedProgramId);
  const audit = selectDefaultAudit(audits, state.programReadiness?.asOf || currentDate());
  const preparation = audit ? state.auditPreparations?.[audit.id] : null;
  const assessments = preparation?.documentActivations || [];
  if (!audit || !assessments.length) return "";
  const candidates = assessments.filter(({ state }) => state === "ready-to-activate");
  const cards = assessments.map((assessment) => {
    const operating = assessment.state === "active-and-operating";
    const issues = assessment.issues.length
      ? '<ul class="policy-activation-warning">' + assessment.issues.map((issue) => '<li>' + esc(issue) + '</li>').join("") + '</ul>'
      : "";
    return '<article class="policy-activation-card ' + esc(assessment.state) + '"><div class="evidence-map-card-head"><div><span class="badge ' + (operating ? "good" : "warn") + '">' + esc(assessment.label) + '</span><h3><a href="#/resource/document/' + encodeURIComponent(assessment.documentId) + '?stage=audit&documentScope=audit">' + esc(assessment.title) + '</a></h3></div><small>' + assessment.gapCount + ' ' + pluralize("gap", assessment.gapCount) + '</small></div>' + issues + '<div class="policy-activation-actions"><a class="button" href="#/resource/document/' + encodeURIComponent(assessment.documentId) + '?stage=audit&documentScope=audit">View Document</a></div></article>';
  }).join("");
  const action = candidates.length && !state.readOnly
    ? '<div class="evidence-map-actions"><button class="button primary" type="button" data-review-audit-document-activation="' + esc(audit.id) + '">Review Step 5 activation</button></div>'
    : "";
  return '<section class="policy-activation audit-document-activation"><div class="evidence-map-head"><div><p class="kicker">Step 5 Document lifecycle</p><h2>Activate the engagement Documents</h2><p>After each engagement Document is complete and independently approved, record the Person who activates the unchanged approved revision for this Audit.</p></div>' + action + '</div><div class="policy-activation-grid">' + cards + '</div></section>';
}

function openDocumentActivationDialog(auditId = null) {
  const candidates = (auditId
    ? state.auditPreparations?.[auditId]?.documentActivations || []
    : [
        ...(state.programReadiness?.documentActivations || []).map((item) => ({ ...item, resourceType: "document", resourceId: item.documentId })),
        ...(state.programReadiness?.trainingActivations || []).map((item) => ({ ...item, resourceType: "training", resourceId: item.trainingId }))
      ]).filter(({ state }) => state === "ready-to-activate");
  const entryById = new Map(state.resources
    .filter(({ record }) => (auditId ? record.type === "document" : ["document", "training"].includes(record.type)) && record.status === "approved")
    .map((entry) => [entry.record.id, entry]));
  const ready = candidates.map((item) => auditId
    ? { ...item, resourceType: "document", resourceId: item.documentId }
    : item).filter(({ resourceId }) => entryById.has(resourceId));
  if (!ready.length) return;
  const activators = state.resources
    .filter(({ record }) => record.type === "person" && record.status === "active")
    .map(({ record }) => record);
  const today = currentDate();
  const dialog = document.createElement("dialog");
  dialog.className = "commit-dialog event-dialog policy-activation-dialog";
  dialog.setAttribute("aria-labelledby", "document-activation-dialog-title");
  const step = auditId ? "Step 5" : "Step 3";
  dialog.innerHTML = '<form><div class="dialog-head"><div><p class="kicker">' + step + ' activation</p><h2 id="document-activation-dialog-title">Review governed content activation</h2></div><button type="button" class="icon-button" aria-label="Close">×</button></div>' +
    '<p>' + (auditId ? 'These Audit Documents are complete and independently approved for the selected Audit.' : 'These program Documents and Training records already have independent Step 2 approvals, implemented linked requirements, and any required schedules.') + ' Activation records the Person who puts each unchanged approved revision into use.</p>' +
    '<div class="policy-activation-selections">' + ready.map((assessment) => '<label class="policy-activation-selection"><input type="checkbox" name="resourceId" value="' + esc(assessment.resourceId) + '" checked><span><strong>' + esc(assessment.title) + '</strong><small>' + esc(properCase(assessment.resourceType)) + ' · Approved ' + esc(assessment.approvedOn) + (auditId ? ' · Engagement facts complete' : ' · Implementation ready') + '</small></span></label>').join("") + '</div>' +
    '<label><span>Activated by</span><select name="activatedById" required><option value="">Select the Person who performs this activation</option>' + activators.map((person) => '<option value="' + esc(person.id) + '">' + esc(person.title) + '</option>').join("") + '</select></label>' +
    '<label><span>Activation date</span><input name="activatedOn" type="date" value="' + esc(today) + '" readonly required></label>' +
    '<label><span>Effective date</span><input name="effectiveOn" type="date" min="' + esc(today) + '" value="' + esc(today) + '" required></label>' +
    '<div class="dialog-error" role="alert"></div><div class="dialog-actions"><span class="save-status" role="status" aria-live="polite"></span><button type="button" class="button" data-event="cancel">Cancel</button><button type="submit" class="button primary">Activate selected content</button></div></form>';
  document.body.append(dialog);
  const repositoryPrefetch = prefetchRepositoryForReview(dialog.querySelector(".save-status"));
  const close = () => dialog.close();
  dialog.querySelector(".icon-button").addEventListener("click", close);
  dialog.querySelector('[data-event="cancel"]').addEventListener("click", close);
  dialog.addEventListener("close", () => dialog.remove(), { once: true });
  dialog.querySelector("form").addEventListener("submit", async (event) => {
    event.preventDefault();
    if (!event.currentTarget.reportValidity() || dialog.dataset.mutationBusy === "true") return;
    const resourceIds = [...event.currentTarget.querySelectorAll('[name="resourceId"]:checked')].map(({ value }) => value);
    if (!resourceIds.length) {
      dialog.querySelector(".dialog-error").textContent = "Select at least one approved artifact to activate.";
      return;
    }
    setMutationBusy(dialog, true, "Activating…", "Activate selected content");
    try {
      const prefetch = await repositoryPrefetch;
      if (prefetch?.error) throw prefetch.error;
      const response = await localFetch(auditId ? "/api/document-activations" : "/api/governed-content-activations", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          ...(auditId ? { documentIds: resourceIds } : { resourceIds }),
          ...(auditId ? { auditId } : {}),
          activatedByIds: [event.currentTarget.elements.activatedById.value],
          activatedOn: event.currentTarget.elements.activatedOn.value,
          effectiveOn: event.currentTarget.elements.effectiveOn.value,
          prefetchToken: prefetch?.token,
          expectedRevisions: Object.fromEntries(resourceIds.map((resourceId) => [resourceId, entryById.get(resourceId).revision]))
        })
      });
      if (!response.ok) throw new Error(await responseMessage(response));
      applyMutationState(await response.json());
      dialog.close();
      render();
    } catch (error) {
      setMutationBusy(dialog, false, "", "Activate selected content");
      dialog.querySelector(".dialog-error").textContent = error.message;
    }
  });
  dialog.showModal();
}

function policyActivationCards() {
  const assessments = state.programReadiness?.policyActivations || [];
  if (!assessments.length) return "";
  const gapGroup = (label, ids, type) => ids.length
    ? '<div><small>' + esc(label) + '</small><div class="evidence-map-references">' + ids.map((id) => formatReference(id, type)).join("") + '</div></div>'
    : "";
  const cards = assessments.map((assessment) => {
    const operating = assessment.state === "active-and-operating";
    const warnings = assessment.timingWarnings.map((warning) => '<p class="policy-activation-warning">' + esc(warning) + '</p>').join("");
    return '<article class="policy-activation-card ' + esc(assessment.state) + '"><div class="evidence-map-card-head"><div><span class="badge ' + (operating ? "good" : "warn") + '">' + esc(assessment.label) + '</span><h3><a href="#/resource/policy/' + encodeURIComponent(assessment.policyId) + '">' + esc(assessment.title) + '</a></h3></div><small>' + assessment.gapCount + ' ' + pluralize("gap", assessment.gapCount) + '</small></div>' + warnings +
      '<div class="policy-activation-gaps">' +
      gapGroup("Planned or partial Controls", assessment.plannedOrPartialControlIds, "control") +
      gapGroup("Implemented Controls with launch gaps", assessment.missingLaunchControlIds || [], "control") +
      gapGroup("Missing active Components", assessment.missingComponentControlIds, "control") +
      gapGroup("Missing ready evidence sources", assessment.missingEvidenceSourceControlIds, "control") +
      gapGroup("Missing enabled Obligations", assessment.missingScheduleControlIds, "control") +
      gapGroup("Inactive governed Documents", assessment.missingGovernedDocumentIds || [], "document") +
      gapGroup("Unresolved Exceptions", assessment.unresolvedExceptionIds, "exception") +
      gapGroup("Documented Exceptions", assessment.documentedExceptionIds, "exception") + '</div>' +
      (assessment.activationWarning ? '<p class="policy-activation-warning">' + esc(assessment.activationWarning) + '</p>' : "") +
      '<div class="policy-activation-actions"><a class="button" href="#/resource/policy/' + encodeURIComponent(assessment.policyId) + '">View Policy</a></div></article>';
  }).join("");
  return cards;
}

function programActivationAssessments() {
  return [
    ...(state.programReadiness?.policyActivations || []).map((item) => ({ ...item, resourceType: "policy", resourceId: item.policyId })),
    ...(state.programReadiness?.documentActivations || []).map((item) => ({ ...item, resourceType: "document", resourceId: item.documentId })),
    ...(state.programReadiness?.trainingActivations || []).map((item) => ({ ...item, resourceType: "training", resourceId: item.trainingId }))
  ];
}

function programActivationCandidates() {
  if (state.programReadiness?.preparationReady === false) return [];
  return programActivationAssessments().filter((item) => (
    (item.state === "ready-to-activate" || item.resourceType === "policy" && item.state === "approved-implementation-pending")
    && state.resources.some(({ record }) => record.id === item.resourceId && record.status === "approved")
  ));
}

function renderProgramActivation(complete = false) {
  const assessments = programActivationAssessments();
  const candidates = programActivationCandidates();
  const active = assessments.filter(({ state }) => state.startsWith("active-")).length;
  const unavailable = assessments.length - candidates.length - active;
  const gaps = assessments.reduce((total, item) => total + (item.gapCount || 0), 0);
  const action = complete
    ? '<a class="button primary" href="#/stage/run">Continue to Step 4</a>'
    : state.readOnly ? '' : '<button class="button primary" type="button" data-review-program-activation ' + (candidates.length ? '' : 'disabled') + '>Activate approved content</button>';
  return '<section id="program-content-cutover" class="policy-activation program-activation"><div class="evidence-map-head"><div><p class="kicker">Finish Step 3</p><h2>Activation</h2><p>' + (complete
    ? 'The Control collection review is current and required program content is active.'
    : 'Put approved Policies, Documents, and Training into use together. Review the selection, activation Person, and effective date before confirming.') + '</p></div><div class="evidence-map-actions">' + action + '</div></div><p class="activation-summary">' + assessments.length + ' content ' + pluralize('record', assessments.length) + ' · ' + active + ' active' + (unavailable ? ' · ' + unavailable + ' cannot activate yet' : '') + (gaps ? ' · ' + gaps + ' ' + pluralize('gap', gaps) + ' to review' : '') + '</p>' + (assessments.length
    ? '<details class="activation-details"><summary>Review content and readiness gaps</summary><div class="policy-activation-grid">' + documentActivationCards() + policyActivationCards() + '</div></details>'
    : '<p>Approve the required program content in Step 2 before activation.</p>') + '</section>';
}

function openProgramActivationDialog() {
  const candidates = programActivationCandidates();
  if (!candidates.length) return;
  const eligible = new Set(candidates.map(({ resourceId }) => resourceId));
  const pending = programActivationAssessments().filter(({ state }) => !state.startsWith("active-"));
  const entryById = new Map(state.resources.map((entry) => [entry.record.id, entry]));
  const activators = resourcesOfType("person").filter(({ record }) => record.status === "active");
  const today = currentDate();
  const dialog = document.createElement("dialog");
  dialog.className = "commit-dialog event-dialog policy-activation-dialog program-activation-dialog";
  dialog.setAttribute("aria-labelledby", "program-activation-dialog-title");
  dialog.innerHTML = '<form><div class="dialog-head"><div><p class="kicker">Step 3</p><h2 id="program-activation-dialog-title">Activate approved content</h2></div><button type="button" class="icon-button" aria-label="Close">×</button></div><p>All eligible approved content is selected. Policies take effect on the chosen date. Documents and Training also record who activates their exact approved revisions.</p><div class="policy-activation-selections">' + pending.map((item) => '<label class="policy-activation-selection"><input type="checkbox" name="resourceId" value="' + esc(item.resourceId) + '" ' + (eligible.has(item.resourceId) ? 'checked' : 'disabled') + '><span><strong>' + esc(item.title) + '</strong><small>' + esc(properCase(item.resourceType)) + ' · ' + esc(item.label) + (item.gapCount ? ' · ' + item.gapCount + ' ' + pluralize('gap', item.gapCount) : '') + '</small></span></label>').join('') + '</div>' +
    '<section class="policy-activation-review-warning"><strong>Policy gaps remain visible</strong><p>You can activate a Policy with documented gaps or Exceptions. The gaps stay open, Controls keep their current status, and Evidence Readiness stays incomplete. Documents and Training must meet their activation prerequisites.</p></section>' +
    '<label><span>Activated by</span><select name="activatedById" required><option value="">Select the Person who performs this activation</option>' + activators.map(({ record }) => '<option value="' + esc(record.id) + '">' + esc(record.title) + '</option>').join('') + '</select></label>' +
    '<label><span>Activation date</span><input name="activatedOn" type="date" value="' + esc(today) + '" readonly required></label>' +
    '<label><span>Effective date</span><input name="effectiveOn" type="date" min="' + esc(today) + '" value="' + esc(today) + '" required></label>' +
    '<div data-operating-preview></div><div class="dialog-error" role="alert"></div><div class="dialog-actions"><span class="save-status" role="status" aria-live="polite"></span><button type="button" class="button" data-event="cancel">Cancel</button><button type="submit" class="button primary">Activate selected content</button></div></form>';
  document.body.append(dialog);
  let previewSequence = 0;
  const refreshPreview = async () => {
    const sequence = ++previewSequence;
    const form = dialog.querySelector("form");
    const target = dialog.querySelector("[data-operating-preview]");
    target.textContent = "Checking first eligible work…";
    try {
      const response = await localFetch("/api/operating-preview", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({
        programId: state.selectedProgramId || undefined, effectiveOn: form.elements.effectiveOn.value,
        activatedOn: form.elements.activatedOn.value, activatedByIds: [form.elements.activatedById.value].filter(Boolean),
        resourceIds: [...form.querySelectorAll('[name="resourceId"]:checked:not(:disabled)')].map(({ value }) => value)
      }) });
      if (!response.ok) throw new Error(await responseMessage(response));
      const preview = await response.json();
      if (sequence === previewSequence) target.innerHTML = renderFirstOperatingTasks(preview);
    } catch (error) { if (sequence === previewSequence) target.textContent = error.message; }
  };
  dialog.querySelector("form").addEventListener("change", refreshPreview);
  refreshPreview();
  const repositoryPrefetch = prefetchRepositoryForReview(dialog.querySelector(".save-status"));
  dialog.querySelector(".icon-button").addEventListener("click", () => dialog.close());
  dialog.querySelector('[data-event="cancel"]').addEventListener("click", () => dialog.close());
  dialog.addEventListener("close", () => dialog.remove(), { once: true });
  dialog.querySelector("form").addEventListener("submit", async (event) => {
    event.preventDefault();
    const form = event.currentTarget;
    if (!form.reportValidity() || dialog.dataset.mutationBusy === "true") return;
    const selected = [...form.querySelectorAll('[name="resourceId"]:checked:not(:disabled)')].map(({ value }) => value);
    if (!selected.length) { dialog.querySelector(".dialog-error").textContent = "Select at least one approved content record to activate."; return; }
    const policyIds = selected.filter((id) => entryById.get(id).record.type === "policy");
    const resourceIds = selected.filter((id) => entryById.get(id).record.type !== "policy");
    setMutationBusy(dialog, true, "Activating…", "Activate selected content");
    try {
      const prefetch = await repositoryPrefetch;
      if (prefetch?.error) throw prefetch.error;
      const response = await localFetch("/api/governed-content-activations", {
        method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({ policyIds, resourceIds, programId: state.selectedProgramId || undefined,
          activatedByIds: [form.elements.activatedById.value], activatedOn: form.elements.activatedOn.value,
          effectiveOn: form.elements.effectiveOn.value, prefetchToken: prefetch?.token,
          expectedRevisions: Object.fromEntries(selected.map((id) => [id, entryById.get(id).revision])) })
      });
      if (!response.ok) throw new Error(await responseMessage(response));
      applyMutationState(await response.json());
      dialog.close();
      render();
    } catch (error) {
      setMutationBusy(dialog, false, "", "Activate selected content");
      dialog.querySelector(".dialog-error").textContent = error.message;
    }
  });
  dialog.showModal();
}

function workflowGuidance(options = {}) {
  const workflow = options.workflow || state.workflow;
  if (!workflow) return "";
  const matches = (item) => {
    if (options.type === "audit" && options.id && item.auditId === options.id) return true;
    if (options.stageId && item.stage !== options.stageId) return false;
    const dependent = item.dependentResources?.some((resource) => resource.type === options.type && (!options.id || resource.id === options.id));
    if (options.type && item.subject?.type !== options.type && !dependent) return false;
    if (options.id && item.subject?.id !== options.id && !dependent) return false;
    return true;
  };
  const activeStates = new Set(["blocked", "due", "open", "overdue", "ready", "scheduled", "upcoming", "waiting-external"]);
  const findings = workflow.findings.filter((item) => matches(item) && activeStates.has(item.state));
  const workItems = workflow.workItems.filter((item) => matches(item) && activeStates.has(item.state));
  const items = distinctPageActionItems([...findings, ...workItems]).sort((left, right) => (
    workflowItemStatePriority(left) - workflowItemStatePriority(right)
    || (left.priority ?? workflowItemPriority(left)) - (right.priority ?? workflowItemPriority(right))
    || left.key.localeCompare(right.key)
  ));
  if (!items.length) return "";
  const blocking = items.filter((item) => ["blocked", "due", "open", "overdue", "ready"].includes(item.state));
  const deferred = items.length - blocking.length;
  const status = blocking.length
    ? blocking.length + " " + pluralize("item", blocking.length) + (blocking.length === 1 ? " needs work" : " need work")
      + (deferred ? "; " + deferred + " " + (deferred === 1 ? "is" : "are") + " scheduled or external" : "")
    : items.length + " scheduled or external";
  const visible = items.slice(0, 6);
  const renderRow = (item) => {
    const href = workflowItemHref(item);
    const guidance = options.type === "control" && item.nextSteps?.length
      ? '<p class="workflow-status">' + esc(controlLaunchLabel(item.implementationState)) + '</p><ol class="control-next-steps">' + item.nextSteps.map((step) => '<li>' + esc(step) + '</li>').join("") + '</ol><small>' + esc(item.implementationAssertion || "") + '</small>'
      : '<small>' + esc(item.message || workflowItemDetail(item)) + '</small>';
    const body = '<span class="workflow-finding-status ' + esc(item.state) + '">' + esc(options.type === "control" && item.implementationState ? controlLaunchLabel(item.implementationState).split(":")[0] : properCase(item.state)) + '</span><span><strong>' + esc(item.title) + '</strong>' + guidance + '</span>';
    const dependents = item.dependentResources?.length
      ? '<details class="workflow-guidance-more"><summary>' + item.dependentResources.length + ' dependent ' + pluralize("Control", item.dependentResources.length) + '</summary>'
        + personParticipationGroup("Dependent Controls", item.dependentResources.map((resource) => ({ record: resource, detail: "Requires this shared prerequisite" })), item.dependentResources.length, "Controls") + '</details>'
      : "";
    return (href ? '<a href="' + href + '">' + body + '</a>' : '<div>' + body + '</div>') + dependents;
  };
  const rows = visible.map(renderRow).join("");
  const remaining = items.slice(visible.length);
  const more = remaining.length
    ? '<details class="workflow-guidance-more"><summary>Show ' + remaining.length + ' more ' + pluralize("item", remaining.length) + '</summary><div class="workflow-findings workflow-findings-more">' + remaining.map(renderRow).join("") + '</div></details>'
    : "";
  const completionRequirements = options.type && resourceReviewCriteria(options.type, { trigger: true });
  return '<section class="workflow-guidance panel detail-support-panel detail-workflow-panel"><div class="panel-head"><div><p class="kicker">To-do</p><h3>' + esc(options.title || "Checklist") + '</h3></div><span class="badge ' + (blocking.length ? "warn" : "good") + '">' + (blocking.length ? "Needs work" : "Current") + '</span></div><p class="workflow-status">' + esc(status) + (completionRequirements ? '. ' + completionRequirements : "") + '</p><div class="workflow-findings">' + rows + '</div>' + more + '</section>';
}

function controlLaunchLabel(state) {
  return ({
    planned: "Planned: launch conditions remain",
    partial: "Partially implemented: launch conditions remain",
    "ready-to-implement": "Launch checks ready: check the live configuration, then record its start date",
    "implemented-with-gaps": "Implemented with gaps: fix the launch checks",
    "implemented-awaiting-prerequisites": "Implementation checks pass: awaiting Program prerequisites",
    implemented: "Implemented"
  })[state] || "Control launch";
}

function controlLaunchState(id) {
  const value = state.programReadiness?.stages?.find(({ id: stageId }) => stageId === "controls")?.items
    .find(({ id: itemId }) => itemId === "control-" + id)?.implementationState;
  return value === "implemented-awaiting-prerequisites" ? "implemented" : value;
}

function recordCompletionState(record) {
  if (record.type === "control") {
    const item = state.programReadiness?.stages?.find(({ id }) => id === "controls")?.items
      .find(({ id }) => id === "control-" + record.id);
    if (item?.implementationState === "implemented") return '<section class="record-completion-state panel detail-support-panel"><p class="kicker">Control launch</p><h3>Implemented</h3><p>' + esc(item.implementationAssertion) + '</p><p>Dated evidence belongs to the operating work that produces it.</p></section>';
  }
  const completeStatuses = new Set(["approved", "active", "complete", "completed", "closed", "done", "reconciled"]);
  if (!completeStatuses.has(record.status)) return "";
  return '<section class="record-completion-state panel detail-support-panel"><p class="kicker">Record status</p><h3>' + esc(properCase(record.status)) + '</h3><p>This record has no direct next step.</p></section>';
}

function collectionReviewPanel(type, force = false) {
  const assessment = state.collectionReviews?.[type];
  if (!assessment || (!force && !collectionReviewVisible(type))) return "";
  const configuration = assessment.configuration;
  const current = assessment.status === "current";
  const scheduleReview = type === "retention-schedule-item" && modelSupports("retention-schedule-approval") || type === "obligation" && modelSupports("schedule-set-review");
  const scheduleBlocker = type === "retention-schedule-item" && scheduleReview ? retentionScheduleApprovalBlocker() : null;
  const proposalBlocker = !current && assessment.incompleteRecordProposals?.length
    ? "Complete " + assessment.incompleteRecordProposals.length + " record " + (assessment.incompleteRecordProposals.length === 1 ? "proposal" : "proposals") + " before the collection review."
    : null;
  const controlBlocker = type === "control" && !state.programReadiness?.controlReviewReady
    ? "Complete the Control implementation checks listed in Step 3 before this review."
    : null;
  const reviewBlocker = scheduleBlocker || proposalBlocker || controlBlocker;
  const needsFirstRecord = collectionNeedsFirstRecord(type);
  const reviewerNames = (assessment.review?.reviewedByIds || [])
    .map((id) => state.resources.find(({ record }) => record.id === id)?.record.title || id);
  const ownerAssessmentSummary = (assessment.approvalChangeAssessments || []).map(item => '<div class="approval-owner-summary"><p class="kicker">Owner change assessment</p><p>Reviewed ' + esc(formatCalendarDate(item.assessment.reviewedOn)) + " by " + item.assessment.reviewedByIds.map(id => esc(referenceTitle(id))).join(", ") + ". " + esc(item.assessment.rationale) + ' <a href="#/resource/approval-change-assessment/' + encodeURIComponent(item.assessment.id) + '">View assessment</a>. Original independent approval remains dated ' + esc(formatCalendarDate(item.originalReviewedOn)) + ".</p></div>").join("");
  const reviewNote = assessment.review?.rationale
    ? " Note: " + esc(assessment.review.rationale)
    : "";
  const reviewSummary = current && !reviewBlocker
    ? '<p class="collection-review-result"><strong>' + esc(properCase(assessment.review.decision)) + '</strong><span>Reviewed ' + esc(formatCalendarDate(assessment.review.reviewedOn)) + (reviewerNames.length ? " by " + esc(reviewerNames.join(", ")) : "") + "." + reviewNote + '</span></p>'
    : '<p class="collection-review-result"><strong>' + (scheduleBlocker ? "Complete schedule first" : proposalBlocker ? "Complete proposals first" : needsFirstRecord ? "Records required" : assessment.status === "stale" ? "Review again" : "Review required") + '</strong><span>' + esc(reviewBlocker || (assessment.status === "stale" && assessment.changesSinceReview ? "Check what changed since the last review, then confirm the current records." : assessment.message)) + '</span></p>';
  const compactReviewSummary = current && !reviewBlocker
    ? '<p class="collection-review-result"><strong>' + esc(properCase(assessment.review.decision)) + '</strong><span>Reviewed ' + esc(formatCalendarDate(assessment.review.reviewedOn)) + (reviewerNames.length ? " by " + esc(reviewerNames.join(", ")) : "") + ".</span></p>"
    : reviewSummary;
  const action = state.readOnly
    ? ""
    : reviewBlocker
      ? '<button class="button" type="button" disabled title="' + esc(reviewBlocker) + '">' + (scheduleReview ? "Review and approve schedule" : "Review and confirm") + '</button>'
    : needsFirstRecord
      ? '<a class="button primary" href="#/resources/' + encodeURIComponent(type) + '?new=1">Add first ' + esc(state.model.resources[type].title.toLowerCase()) + '</a>'
      : '<button class="button ' + (current ? "" : "primary") + '" type="button" data-review-collection="' + esc(type) + '">' + (current ? scheduleReview ? "Approve a new revision" : "Review again" : scheduleReview ? "Review and approve schedule" : "Review and confirm") + '</button>';
  const assessmentAction = !state.readOnly && !current && type === "obligation" && assessment.review?.status === "active" && state.model.resources["approval-change-assessment"]
    ? '<a class="button" href="#/resource/collection-review/' + encodeURIComponent(assessment.review.id) + '">Assess owner schedule change</a>' : "";
  const status = reviewBlocker ? "Not ready" : current ? "Reviewed" : needsFirstRecord ? "Records required" : assessment.status === "stale" ? "Stale" : "Review required";
  const proposalSummary = !current && assessment.recordProposals?.length
    ? '<p class="collection-review-proposal-summary"><strong>' + assessment.recordProposals.filter(({ complete }) => complete).length + ' of ' + assessment.recordProposals.length + ' record proposals complete.</strong> The collection review follows every proposal.</p>'
    : "";
  const details = '<details ' + (current ? 'class="collection-review-details"' : "open") + '><summary>' + (current ? scheduleReview ? "Show approved revision" : "Show scope confirmation" : "What to review") + '</summary><div class="collection-review-detail-content"><div class="collection-review-head"><div><p class="kicker">' + (scheduleReview ? "Schedule approval" : "Scope confirmation") + '</p><h3>' + esc(configuration.title) + '</h3><p>' + esc(configuration.description) + '</p></div><span class="badge ' + (current ? "good" : "warn") + '">' + status + '</span></div>' + proposalSummary + '<ul>' + configuration.reviewPoints.map((point) => '<li>' + esc(point) + '</li>').join("") + '</ul>' + (current ? reviewSummary : "") + '</div></details>';
  const summary = current
    ? '<div class="collection-review-current-row"><div class="collection-review-complete-summary"><span class="kicker">' + (scheduleReview ? "Approved schedule" : "Scope confirmation") + '</span>' + compactReviewSummary + '</div>' + details + action + '</div>'
    : details;
  const changes = !current && assessment.status === "stale" && !reviewBlocker
    ? collectionReviewChangesHtml(assessment.changesSinceReview)
    : "";
  return '<section class="collection-review-panel panel ' + (current ? "current" : "required") + '">' + summary +
    ownerAssessmentSummary + assessmentAction + changes + (current ? "" : '<div class="collection-review-foot">' + reviewSummary + action + '</div>') + '</section>';
}

function retentionScheduleApprovalBlocker() {
  if (!modelSupports("retention-schedule-approval")) return null;
  const documents = state.resources.filter(({ record }) => (
    record.type === "document"
    && record.documentKind === "schedule"
    && record.workflowScope === "program"
    && !["superseded", "retired"].includes(record.status)
  )).map(({ record }) => record);
  const document = documents.length === 1 ? documents[0] : null;
  if (documents.length > 1) return "Keep exactly one current program Data Retention Schedule document before approval.";
  if (!document) return "Add the governing Data Retention Schedule document first.";
  const assessment = state.collectionReviews?.["retention-schedule-item"];
  const approvalIssue = (assessment?.proposalIssues ?? assessment?.approvalIssues)?.[0];
  if (approvalIssue) return approvalIssue.message;
  const incomplete = retentionReviewItems("policies", false).find((item) => (
    item.status === "action" && item.id !== "collection-review-retention-schedule-item"
  ));
  return incomplete?.message || null;
}

function collectionReviewVisible(type) {
  return type !== "control";
}

function hostedNavigation() {
  const connection = state.programReadiness?.hostedAutomationConnection;
  return connection?.dashboardHref || connection?.setupHref || HOSTED_AUTOMATION.href;
}

function renderHostedAutomation(stageId = "controls") {
  const operating = stageId === "run";
  const recommendation = operating
    ? state.programReadiness?.hostedAutomation?.operating || OPERATING_HOSTED_AUTOMATION
    : state.programReadiness?.hostedAutomation;
  if (recommendation?.connection) return "";
  if (!operating && recommendation?.status !== "recommended") return "";
  const skip = operating ? "" : '<a class="button hosted-automation-secondary" href="#program-content-cutover">' + esc(recommendation.continueWithout.title) + '</a>';
  return '<section class="hosted-automation hosted-automation-hero"><div class="hosted-automation-copy"><p class="kicker">' + 'Recommended next action · Optional' + '</p><h2>' + esc(recommendation.title) + '</h2><p class="hosted-automation-lead">' + esc(recommendation.compactMessage) + '</p><div class="hosted-automation-actions"><a class="button hosted-automation-primary" href="' + esc(recommendation.href) + '" target="_blank" rel="noopener noreferrer">' + esc(recommendation.shortTitle) + ' ↗</a>' + skip + '</div><p class="hosted-automation-note">Autopilot is optional for readiness.</p></div><div class="hosted-automation-details"><p class="hosted-automation-price">' + esc(recommendation.priceAmount) + ' <span>' + esc(recommendation.priceUnit) + '</span></p></div></section>';
}

function renderFirstOperatingTasks(preview) {
  if (!preview) return "";
  const rows = (preview.tasks || []).map((task) => '<tr><td>' + esc(task.title) + '<small>' + esc(task.preparationPurpose === "applicability-review" ? "Applicability and cadence review" : task.executionRequired ? "Required test execution" : "Review or operating work") + '</small></td><td>' + (task.ownerIds || []).map((id) => formatReference(id)).join("") + '</td><td>' + (task.expectedMemberIds || []).map((id) => formatReference(id)).join("") + '<small>' + esc(task.membershipFinal ? "Final population" : "Population remains open") + '</small></td><td>' + esc((task.completionResourceTypes || []).join(", ")) + '<small>' + esc(task.baselineReuse) + '</small></td><td>' + esc(task.dueWindowStart) + ' through ' + esc(task.dueWindowEnd) + '<small>Rule: ' + esc(task.ruleApproval?.status || "legacy schedule") + (task.adopted ? " · Adopted" : " · Proposal") + '</small><small>Overdue ' + esc(task.overdueOn) + '. ' + esc(task.deadlineBasis) + '</small>' + (task.initialCycleNotice ? '<small>' + esc(task.initialCycleNotice) + '</small>' : '') + '</td></tr>').join("");
  const events = (preview.events || []).map((event) => '<li><strong>' + esc(event.title) + '</strong><ul>' + event.steps.map((step) => '<li>' + esc(step.title) + ': ' + step.ownerIds.map((id) => formatReference(id)).join("") + '. Population: ' + esc((step.population?.subjectRules || []).map((rule) => properCase(rule.resourceType || rule.type) + ' event subject').join(', ') || 'Declared event scope') + '. Proof: ' + esc(step.completionResourceTypes.join(", ")) + '. Event-relative deadline: ' + esc((step.window.dueAfter ?? "Unconfigured") + " " + (step.window.precision === "timestamp" ? "hours" : "days") + " after the event, from the approved rule") + '</li>').join("") + '</ul></li>').join("");
  return '<details class="operating-preview panel"><summary>First eligible work and proof</summary><p>' + esc(preview.guidance) + '</p><div class="operating-preview-table"><table><thead><tr><th>Task</th><th>Owners</th><th>Population</th><th>Proof</th><th>Allowed dates and deadline basis</th></tr></thead><tbody>' + rows + '</tbody></table></div>' + (events ? '<h4>Triggered when an event occurs</h4><ul>' + events + '</ul>' : '') + '</details>';
}

function renderOperatingPreparation(items = state.programReadiness?.stages?.find(({ id }) => id === "controls")?.items || []) {
  return items.filter(({ preparationChecks }) => preparationChecks).map((item) => {
    const checks = item.preparationChecks || [];
    const remaining = checks.filter(({ complete }) => !complete);
    const rows = checks.map((check) => '<article class="preparation-check"><div><span class="badge ' + (check.complete ? 'good' : 'warn') + '">' + (check.complete ? 'Complete' : 'Ready to work') + '</span><h4>' + esc(check.title) + '</h4></div><p>' + esc(check.complete ? 'Existing records satisfy this check; no new work is required.' : check.work) + '</p>' +
      ((check.instructions || []).length ? '<ul>' + check.instructions.map((instruction) => '<li>' + esc(instruction) + '</li>').join('') + '</ul>' : '') +
      '<p>Complete when: ' + esc(check.acceptance) + '</p>' + (check.approval ? '<p>' + esc(check.approval) + '</p>' : '') +
      (check.missingFacts?.length ? '<p>Missing facts: ' + esc(check.missingFacts.join(', ')) + '</p>' : '') +
      (check.acceptedRecordIds?.length ? '<p>Accepted records: ' + check.acceptedRecordIds.map((id) => formatReference(id)).join(' ') + '</p>' : '') + (check.candidateIds?.length ? '<p>Inspect existing records: ' + check.candidateIds.map((id) => formatReference(id)).join(' ') + '</p>' : '') +
      '<a class="button" href="' + esc(workflowItemHref({ ...check, subject: { type: check.resourceType, ...(check.resourceId ? { id: check.resourceId } : {}) }, state: check.status }) || '#/resources/' + check.resourceType) + '">' + (check.resourceId ? 'Open ' + esc(properCase(check.resourceType)) : 'Inspect ' + esc(properCase(check.resourceType))) + '</a>' +
      '<details><summary>CLI and agent commands</summary><pre>' + esc((check.commands || []).join('\n')) + '</pre></details></article>').join('');
    return '<section class="panel operating-preparation"><span class="badge ' + (item.status === 'complete' ? 'good' : 'warn') + '">' + (item.status === 'complete' ? 'Complete' : 'Needs work') + '</span><h3>' + esc(item.title) + '</h3><p>' + esc(item.message) + '</p>' +
      (item.preparationPhase === 'current-remediation' ? '<p>Repair current gaps with actual dates. Keep running adopted work; existing activation and historical reviews stay recorded.</p>' : '') +
      '<details><summary>Review ' + remaining.length + ' remaining concrete checks</summary>' + rows + '</details></section>';
  }).join('');
}

function renderFinishStepThree() {
  const readiness = state.programReadiness;
  const stage = readiness?.stages?.find(({ id }) => id === "controls");
  const items = stage?.items || [];
  if (readiness?.preparationReady === false && readiness.preparationPhase === "current-remediation") {
    return '<section class="finish-step panel"><div><p class="kicker">Current operating work</p><h2>Repair the preparation gaps above</h2><p>Keep operating with the recorded activation dates. Reuse the existing Control oversight review. Finish these current checks before activating changed or additional content; approve only changed content, schedules or retention decisions through their existing workflow.</p></div><a class="button" href="#/stage/run">Continue operating work</a></section>';
  }
  const oversightItem = items.find(({ id }) => id === "collection-review-control");
  const oversight = state.collectionReviews?.control;
  const prerequisiteIds = new Set(readiness?.controlReviewPrerequisiteIds || []);
  const blockers = items.filter(({ id, status }) => prerequisiteIds.has(id) && status !== "complete");
  const activationItems = items.filter(({ id }) => id !== "collection-review-control" && !prerequisiteIds.has(id));
  if (!readiness?.controlReviewReady || !oversightItem) {
    const next = blockers[0];
    const href = next?.id?.startsWith("source-family-")
        ? "#/evidence-sources"
        : next ? workflowItemHref({ ...next, state: next.status }) || "#/resources/control" : "#/resources/control";
    const blockerRows = blockers.map((item) => {
      const target = item.id.startsWith("source-family-") ? "#/evidence-sources"
        : workflowItemHref({ ...item, state: item.status }) || "#/resources/control";
      const resolution = item.nextSteps?.length ? item.nextSteps.join(" ")
        : item.id.startsWith("source-family-")
          ? item.message + " Open Evidence Sources to assign a matching active source, access owners, and extraction instructions for every listed Control."
          : item.message;
      return '<li><a href="' + esc(target) + '"><strong>' + esc(item.title) + '</strong></a><p>' + esc(resolution) + '</p></li>';
    }).join("");
    return '<section class="finish-step panel blocked"><div><p class="kicker">Finish Step 3</p><h2>Complete implementation first</h2><p>' + esc(blockers.length ? blockers.length + " implementation " + pluralize("blocker", blockers.length) + " remain before the Control collection review." : "Finish the Step 3 work areas before the final review becomes available.") + '</p>' + (blockerRows ? '<details class="control-review-blockers"><summary>Review every blocker and its resolution</summary><ol>' + blockerRows + '</ol></details>' : "") + '</div><a class="button primary" href="' + esc(href) + '">Continue implementation</a></section>';
  }
  if (!oversight?.complete) {
    return '<section class="finish-step-heading"><p class="kicker">Finish Step 3</p><h2>Review the implemented Control collection</h2><p>One eligible reviewer confirms the implemented Controls as a batch. Management activates the approved program content after this review.</p></section>' + collectionReviewPanel("control", true);
  }
  if (activationItems.some(({ status }) => status !== "complete")) {
    return renderHostedAutomation() + renderProgramActivation();
  }
  return renderProgramActivation(true);
}

function collectionNeedsFirstRecord(type) {
  const assessment = state.collectionReviews?.[type];
  if (!assessment || assessment.recordCount) return false;
  return !(assessment.configuration.decisions || []).some((decision) => (
    decision === "zero-population" || decision === "externally-managed"
  ));
}

function resourceCreationAllowed(type) {
  return type !== "program" || !resourcesOfType("program").some(({ record }) => record.status !== "retired");
}

function collectionEmptyState(type, definition) {
  const assessment = state.collectionReviews?.[type];
  if (!assessment) {
    return definition.guidance?.emptyState || "No records exist. Use the page guidance to decide whether a record is required, then add only real program facts.";
  }
  return collectionNeedsFirstRecord(type)
    ? "No " + definition.pluralTitle.toLowerCase() + " have been added yet."
    : "No records exist. Use the scope confirmation above to record an allowed empty-collection conclusion, or add the records management identified.";
}

function resourceReviewCriteria(type, options = {}) {
  const collapsed = options === true || options.collapsed;
  const trigger = typeof options === "object" && options.trigger;
  const title = typeof options === "object" && options.title ? options.title : "Review criteria";
  const reviewPoints = state.model.resources[type]?.guidance?.reviewPoints || [];
  if (!reviewPoints.length) return "";
  if (trigger) return '<button type="button" class="workflow-completion-requirements" data-completion-requirements="' + esc(type) + '">Completion requirements</button>';
  const points = '<ul>' + reviewPoints.map((point) => '<li>' + esc(point) + '</li>').join("") + '</ul>';
  return collapsed
    ? '<details class="resource-review-criteria compact"><summary>' + esc(title) + '</summary>' + points + '</details>'
    : '<section class="resource-review-criteria panel detail-support-panel detail-review-panel"><div class="panel-head"><h3>' + esc(title) + '</h3></div>' + points + '</section>';
}

function openCompletionRequirementsDialog(type) {
  const definition = state.model.resources[type];
  const reviewPoints = definition?.guidance?.reviewPoints || [];
  if (!reviewPoints.length) return;
  const dialog = document.createElement("dialog");
  dialog.className = "alert-dialog completion-requirements-dialog";
  dialog.innerHTML = '<div class="dialog-head"><div><p class="kicker">Completion requirements</p><h2>' + esc(titleCase(definition.title)) + '</h2></div><button type="button" class="icon-button" aria-label="Close">×</button></div><p>Before you finish this record, make sure:</p><ul>' + reviewPoints.map((point) => '<li>' + esc(point) + '</li>').join("") + '</ul><div class="dialog-actions"><button type="button" class="button primary">Close</button></div>';
  document.body.append(dialog);
  const close = () => dialog.close();
  dialog.querySelectorAll("button").forEach((button) => button.addEventListener("click", close));
  dialog.addEventListener("close", () => dialog.remove(), { once: true });
  dialog.showModal();
}

function recordWorkflowItems(type, id) {
  const activeStates = new Set(["blocked", "due", "open", "overdue", "ready", "scheduled", "upcoming", "waiting-external"]);
  return [
    ...(state.workflow?.findings || []),
    ...(state.workflow?.workItems || [])
  ].filter((item) => (
    activeStates.has(item.state)
    && (
      item.subject?.type === type && item.subject?.id === id
      || item.source?.type === type && item.source?.id === id
      || item.dependentResources?.some((resource) => resource.type === type && resource.id === id)
    )
  )).sort((left, right) => (
    workflowItemStatePriority(left) - workflowItemStatePriority(right)
    || (left.priority ?? workflowItemPriority(left)) - (right.priority ?? workflowItemPriority(right))
    || left.key.localeCompare(right.key)
  ));
}

function recordWorkflowCell(type, entry, detailContext = "") {
  if (state.sections?.workflow !== "complete") {
    return '<button class="text-button record-workflow-clear" type="button" data-load-workflow>Calculate action</button>';
  }
  const items = recordWorkflowItems(type, entry.record.id);
  if (!items.length) return '<span class="record-workflow-clear">No calculated action</span>';
  const item = items[0];
  let href = workflowItemHref(item) || "#/resource/" + encodeURIComponent(type) + "/" + encodeURIComponent(entry.record.id);
  if (type === "control" && item.dependentResources?.some(({ id }) => id === entry.record.id)) {
    return '<a class="record-workflow-action" href="' + href + '"><span class="workflow-finding-status blocked">Dependent</span><span><strong>Shared prerequisite</strong><small>' + esc(item.title) + '</small></span></a>';
  }
  if (detailContext && href.startsWith("#/resource/" + encodeURIComponent(type) + "/") && !href.includes("?")) href += detailContext;
  const title = type === "control" && item.implementationState
    ? item.implementationState === "implemented-with-gaps" ? "Fix Control launch gaps" : "Finish implementation"
    : item.title;
  const statusLabel = type === "control" && item.implementationState
    ? controlLaunchLabel(item.implementationState).split(":")[0]
    : properCase(item.state);
  return '<a class="record-workflow-action" href="' + href + '"><span class="workflow-finding-status ' + esc(item.state) + '">' + esc(statusLabel) + '</span><span><strong>' + esc(title) + '</strong><small>' + esc(stagePageItemDetail(item)) + (items.length > 1 ? " +" + (items.length - 1) + " more" : "") + '</small></span></a>';
}

function openLinkedCollectionReview(type) {
  const route = parseRoute();
  if (route.name !== "list" || route.type !== type || route.params.get("review-collection") !== "1" || state.readOnly) return false;
  const button = root.querySelector('[data-review-collection="' + type + '"]');
  if (!button || button.disabled) return false;
  if (!document.querySelector(".collection-review-dialog[open]")) button.click();
  if (!document.querySelector(".collection-review-dialog[open]")) return false;
  const next = new URLSearchParams(route.params);
  next.delete("review-collection");
  history.replaceState(null, "", "#/resources/" + encodeURIComponent(type) + (next.size ? "?" + next : ""));
  return true;
}

function scheduleTimingHtml(facts) {
  if (!facts) return "No prior reviewed schedule.";
  const recurrence = facts.recurrence || {};
  const timing = recurrence.mode === "calendar" ? "Every " + recurrence.interval + " " + recurrence.unit + "(s), anchored " + recurrence.anchorDate
    : "Event: " + (recurrence.eventType || "not configured");
  const window = facts.nextWindow;
  return '<p>' + esc(timing) + '</p><p>Timezone: <strong>' + esc(facts.timezone || "UTC") + '</strong></p>' + (window ? '<p><strong>' + esc(window.dueWindowStart) + ' through ' + esc(window.dueWindowEnd) + '</strong><br>Overdue ' + esc(window.overdueOn) + '</p>' : '<p>Allowed event window: ' + esc(JSON.stringify(facts.window || {})) + '</p>') +
    '<details><summary>Rule, population, ownership and sources</summary><pre>' + esc(JSON.stringify(facts, null, 2)) + '</pre></details>';
}

function scheduleChangeContextHtml(row) {
  if (!row) return "";
  return '<section><p><strong>' + esc(properCase(row.state)) + '</strong></p><h4>Previously reviewed</h4>' + scheduleTimingHtml(row.previous) +
    '<h4>Current</h4>' + scheduleTimingHtml(row.current) + (row.priorDecision ? '<details><summary>Prior decision, historical context</summary><p>' + esc(row.priorDecision.disposition) + '</p><p>' + esc(row.priorDecision.rationale || "") + '</p>' +
      (row.priorDecision.excludedRuleIds?.length ? '<p>Previously excluded: ' + esc(row.priorDecision.excludedRuleIds.join(", ")) + '</p>' : "") + '</details>' : "") + '</section>';
}

function openCollectionReviewDialog(type) {
  const assessment = state.collectionReviews?.[type];
  if (!assessment) return;
  const configuration = assessment.configuration;
  const scheduleReview = type === "retention-schedule-item" && modelSupports("retention-schedule-approval");
  const eligibleReviewerIds = assessment.eligibleReviewerIds
    ? new Set(assessment.eligibleReviewerIds)
    : null;
  const people = resourcesOfType("person").filter(({ record }) => (
    record.status === "active" && (!eligibleReviewerIds || eligibleReviewerIds.has(record.id))
  ));
  const v4 = modelSupports("program-scope");
  const sourceType = v4 ? "component" : "system";
  const systems = resourcesOfType(sourceType).filter(({ record }) => record.status === "active");
  const allowedDecisions = configuration.decisions || ["complete"];
  const priorDecision = assessment.review?.decision;
  const priorAuthoritativeSourceId = assessment.review?.authoritativeComponentId || assessment.review?.authoritativeSystemId || null;
  const priorAuthoritativeSourceActive = priorDecision !== "externally-managed"
    || systems.some(({ record }) => record.id === priorAuthoritativeSourceId);
  const priorDecisionStillValid = allowedDecisions.includes(priorDecision)
    && priorAuthoritativeSourceActive
    && (assessment.recordCount ? priorDecision !== "zero-population" : priorDecision !== "complete");
  const preservedAuthoritativeSourceId = priorDecisionStillValid && priorDecision === "externally-managed"
    ? priorAuthoritativeSourceId
    : null;
  const defaultDecision = priorDecisionStillValid
    ? priorDecision
    : !assessment.recordCount && allowedDecisions.includes("zero-population") ? "zero-population" : allowedDecisions[0];
  const decisions = allowedDecisions.map((decision) => (
    '<option value="' + esc(decision) + '" ' + (defaultDecision === decision ? "selected" : "") + '>' + esc(properCase(decision)) + '</option>'
  )).join("");
  const obligationReview = type === "obligation" && modelSupports("schedule-set-review");
  const packet = obligationReview ? assessment.scheduleReview : null;
  const unchangedRows = packet?.rows.filter(({ state }) => state === "unchanged") || [];
  const unchangedIds = new Set(unchangedRows.map(({ obligationId }) => obligationId));
  const allScheduleRecords = (assessment.recordIds || []).map((id) => state.resources.find(({ record }) => record.id === id)?.record).filter(Boolean);
  const scheduleRecords = allScheduleRecords.filter(({ id }) => !unchangedIds.has(id));
  const unchangedHtml = unchangedRows.length ? '<section class="schedule-unchanged"><details><summary>' + unchangedRows.length + ' unchanged schedule dispositions</summary><p>Prior decisions are historical context. The checkbox below records your explicit reaffirmation during this review.</p><ul>' + unchangedRows.map((row) => '<li><a target="_blank" rel="noopener" href="#/resource/obligation/' + encodeURIComponent(row.obligationId) + '">' + esc(row.title) + '</a>: ' + esc(row.priorDecision.disposition) + (row.priorDecision.excludedRuleIds?.length ? ' (excluded proposals: ' + esc(row.priorDecision.excludedRuleIds.join(", ")) + ')' : '') + '</li>').join("") + '</ul></details><label class="schedule-confirmation"><input type="checkbox" name="confirmUnchangedSchedules" required> I reviewed and reaffirm all ' + unchangedRows.length + ' unchanged schedule dispositions.</label></section>' : "";
  const scheduleDecisionsHtml = obligationReview ? '<section class="schedule-decisions"><h3>Schedule decisions</h3>' + scheduleRecords.map((record, index) => {
    const row = packet?.rows.find(({ obligationId }) => obligationId === record.id);
    const prior = null;
    const rules = resourcesOfType("obligation-rule").filter(({ record: rule }) => rule.obligationId === record.id);
    const choices = ["adopted", "replaced", "retired", "inapplicable"];
    return '<fieldset data-schedule-index="' + index + '"><legend>' + esc(record.title) + ' (' + esc(record.status) + ')</legend><p>Review the rule, event coverage, population, owner, and deadline. ' + (record.activeRuleId ? 'Selected rule: ' + esc(record.activeRuleId) : 'No active rule.') + '</p>' + scheduleChangeContextHtml(row) + '<label><span>Disposition</span><select name="scheduleDisposition' + index + '" required><option value="">Select</option>' + choices.map((choice) => '<option value="' + choice + '" ' + (prior?.disposition === choice ? 'selected' : '') + '>' + esc(properCase(choice)) + '</option>').join('') + '</select></label><label><span>Adopted replacements, when replacing</span><select name="scheduleReplacements' + index + '" multiple>' + allScheduleRecords.filter(({ id }) => id !== record.id).map((replacement) => '<option value="' + esc(replacement.id) + '" ' + (prior?.replacementObligationIds?.includes(replacement.id) ? 'selected' : '') + '>' + esc(replacement.title) + '</option>').join('') + '</select></label>' + rules.filter(({ record: rule }) => ["proposed", "approved", "withdrawn"].includes(rule.status)).map(({ record: rule }) => '<label class="schedule-confirmation"><input type="checkbox" name="excludeRule' + index + '" value="' + esc(rule.id) + '" ' + (prior?.excludedRuleIds?.includes(rule.id) ? 'checked' : '') + '>Exclude unused proposal ' + esc(rule.title) + '</label>').join('') + '<label><span>Decision rationale</span><textarea name="scheduleRationale' + index + '" required rows="2">' + esc(prior?.rationale || '') + '</textarea></label></fieldset>';
  }).join('') + unchangedHtml + '</section>' : '';
  const dialog = document.createElement("dialog");
  dialog.className = "commit-dialog event-dialog collection-review-dialog";
  dialog.setAttribute("aria-labelledby", "collection-review-dialog-title");
  const reviewerHelp = eligibleReviewerIds && !people.length
    ? '<p class="policy-activation-warning">No eligible reviewer is configured. Add an active Person who does not own ' + (scheduleReview ? 'the governing document or any included schedule row.' : 'these Controls or their enabled Obligations.') + '</p>'
    : "";
  const dialogKicker = scheduleReview || obligationReview ? "Schedule approval" : "Scope confirmation";
  const dialogTitle = obligationReview ? "Review and approve Obligation schedule set" : scheduleReview ? "Review and approve Data Retention Schedule" : "Confirm " + configuration.title.toLowerCase();
  const checklistLabel = scheduleReview || obligationReview ? "Before approving" : "Before confirming";
  const saveDescription = obligationReview
    ? "Approve this Program’s complete schedule set and explicit dispositions at the displayed revision. Changes to its schedules, rules, or governing design require another review before activation."
    : scheduleReview
    ? 'Approve the governing document and ' + assessment.recordCount + ' current ' + pluralize("schedule row", assessment.recordCount) + ' as one revision. A later document, row, or material scope change requires another approval.'
    : 'Confirm ' + assessment.recordCount + ' current ' + pluralize("record", assessment.recordCount) + '. If the collection or material scope changes, FileGRC will ask for another review.';
  const changes = collectionReviewChangesHtml(assessment.changesSinceReview) + (packet ? '<p>Timing effects as of ' + esc(packet.asOf) + '. ' + esc(packet.timingBasis) + '</p>' : '') +
    (assessment.review?.status === "active" && assessment.review.reviewedOn && assessment.review.reviewedByIds?.length ? '<details><summary>Previous review, historical context</summary><p>Reviewed ' + esc(assessment.review.reviewedOn) + '</p><p>' + esc(assessment.review.rationale || "") + '</p></details>' : "");
  const confirmSubmit = '<button type="submit" class="button primary">Confirm and save</button>';
  const submit = scheduleReview || obligationReview ? '<button type="submit" class="button primary">Approve schedule</button>' : confirmSubmit;
  dialog.innerHTML = '<form><div class="dialog-head"><div><p class="kicker">' + dialogKicker + '</p><h2 id="collection-review-dialog-title">' + esc(dialogTitle) + '</h2></div><button type="button" class="icon-button" aria-label="Close">×</button></div><p>' + esc(configuration.description) + '</p>' + changes + '<section class="event-dialog-steps collection-review-checks"><strong>' + checklistLabel + '</strong><ul>' + configuration.reviewPoints.map((point) => '<li>' + esc(point) + '</li>').join("") + '</ul></section>' + reviewerHelp + scheduleDecisionsHtml + (obligationReview ? renderFirstOperatingTasks(state.programReadiness?.stages?.find(({ id }) => id === "controls")?.items.find(({ id }) => id === "collection-review-obligation")?.firstOperatingTasks) : "") + '<div class="form-grid"><label><span>Conclusion</span><select name="decision" required>' + decisions + '</select></label><label><span>Reviewer</span><select name="reviewerId" required><option value="">Select</option>' + people.map(({ record }) => '<option value="' + esc(record.id) + '">' + esc(record.title) + '</option>').join("") + '</select></label><label><span>Reviewed on</span><input name="reviewedOn" type="date" required value=""></label><label data-authoritative-system><span>Authoritative ' + (v4 ? "Component" : "System") + '</span><select name="authoritativeSourceId"><option value="">Select</option>' + systems.map(({ record }) => '<option value="' + esc(record.id) + '" ' + (preservedAuthoritativeSourceId === record.id ? "selected" : "") + '>' + esc(record.title) + '</option>').join("") + '</select></label><label class="full"><span>Review notes</span><textarea name="rationale" rows="3" required placeholder="Note what you confirmed and any scope decision that needs context."></textarea></label></div><div class="workflow-preview"><strong>What this saves</strong><p>' + esc(saveDescription) + '</p></div><div class="dialog-error" role="alert"></div><div class="dialog-actions"><span class="save-status review-save-status" role="status" aria-live="polite"></span><button type="button" class="button" data-event="cancel">Cancel</button>' + submit + '</div></form>';
  document.body.append(dialog);
  dialog.showModal();
  const form = dialog.querySelector("form");
  const saveStatus = dialog.querySelector(".review-save-status");
  const repositoryPrefetch = prefetchRepositoryForReview(saveStatus);
  const systemField = dialog.querySelector("[data-authoritative-system]");
  const syncDecision = () => {
    const external = form.elements.decision.value === "externally-managed";
    systemField.hidden = !external;
    form.elements.authoritativeSourceId.required = external;
  };
  syncDecision();
  dialog.querySelector(".icon-button").addEventListener("click", () => dialog.close());
  dialog.querySelector('[data-event="cancel"]').addEventListener("click", () => dialog.close());
  dialog.addEventListener("close", () => dialog.remove());
  form.addEventListener("input", () => {
    syncDecision();
  });
  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    if (!form.reportValidity()) return;
    const error = dialog.querySelector(".dialog-error");
    error.textContent = "";
    const payload = {
      resourceType: type,
      decision: form.elements.decision.value,
      rationale: form.elements.rationale.value.trim(),
      reviewedByIds: [form.elements.reviewerId.value],
      reviewedOn: form.elements.reviewedOn.value,
      scopeRevision: state.git?.commit || undefined,
      [v4 ? "authoritativeComponentId" : "authoritativeSystemId"]: form.elements.authoritativeSourceId.value || undefined,
      expectedRevision: assessment.reviewRevision || undefined,
      ...(obligationReview ? { scheduleDecisions: scheduleRecords.map((record, index) => ({
        obligationId: record.id, disposition: form.elements["scheduleDisposition" + index].value,
        ...(record.activeRuleId ? { ruleId: record.activeRuleId } : {}),
        replacementObligationIds: [...form.elements["scheduleReplacements" + index].selectedOptions].map((option) => option.value),
        excludedRuleIds: [...form.querySelectorAll('input[name="excludeRule' + index + '"]:checked')].map((input) => input.value),
        rationale: form.elements["scheduleRationale" + index].value.trim()
      })) } : {}),
      expectedCollectionRevision: assessment.collectionRevision,
      ...(unchangedRows.length ? { confirmUnchangedSchedules: form.elements.confirmUnchangedSchedules.checked, expectedPriorReviewRevision: packet.expectedPriorReviewRevision } : {})
    };
    form.querySelectorAll("button,input,select,textarea").forEach((control) => { control.disabled = true; });
    const submit = form.querySelector('button[type="submit"]');
    setButtonBusy(submit, true, "Saving…");
    try {
      setLoadingContent(saveStatus, "Validating and saving…");
      const prefetch = await repositoryPrefetch;
      if (prefetch?.error) throw prefetch.error;
      const response = await localFetch("/api/collection-review", {
        method: "POST",
        headers: { "content-type": "application/json", prefer: "respond-async" },
        body: JSON.stringify({ ...payload, confirmed: true, prefetchToken: prefetch?.token })
      });
      if (!response.ok) throw new Error(await responseMessage(response));
      setLoadingContent(saveStatus, "Saved locally. Refreshing page…");
      applyMutationState(await response.json());
      dialog.close();
      render();
    } catch (requestError) {
      clearLoadingContent(saveStatus, "Not saved");
      error.textContent = requestError.message;
    } finally {
      setButtonBusy(submit, false);
      form.querySelectorAll("button,input,select,textarea").forEach((control) => { control.disabled = false; });
    }
  });
}

function collectionReviewChangesHtml(changes) {
  if (!changes) return "";
  if (changes.status !== "available") {
    return '<section class="collection-review-change-list"><strong>What changed since the last review</strong><p>' + esc(changes.summary) + '</p></section>';
  }
  const rows = changes.changes.map((change) => {
    const details = change.kind !== "changed" ? change.kind === "added" ? "entered review scope" : "left review scope" : [
      ...change.fields,
      ...(change.contentChanged ? ["Markdown"] : []),
      ...(change.membershipChanged ? ["collection membership"] : [])
    ].join(", ");
    return '<li><strong>' + esc(change.title) + '</strong> <span>(' + esc(change.type) + ')</span>: ' + esc(details) + '</li>';
  });
  if (changes.scopeFields?.length) rows.push('<li><strong>Program scope</strong>: ' + esc(changes.scopeFields.join(", ")) + '</li>');
  return '<section class="collection-review-change-list"><strong>What changed since the last review</strong><p>Check these changes before recording a new conclusion.</p><ul>' + rows.join("") + '</ul></section>';
}

function workflowItemHref(item) {
  const destinationOptions = {
    retentionScheduleApproval: modelSupports("retention-schedule-approval"),
    readOnly: state.readOnly,
    resourceTypes: state.model.resources,
    resources: state.resources
  };
  const destinationHref = (destination) => resolveWorkflowDestination(destination, destinationOptions);
  if (item.destination) {
    return destinationHref(item.destination);
  }
  const source = item.source?.id && item.source?.type && item.source.type !== "unknown"
    ? item.source
    : null;
  if (source && ["assigned-work", "obligation-occurrence"].includes(item.kind)) {
    return "#/stage/run?work=" + encodeURIComponent(source.type + ":" + source.id);
  }
  const actions = [...(item.actions || []), item.nextAction].filter(Boolean);
  const reconciliationAction = actions.find((action) => action.kind === "reconcile-transition");
  if (reconciliationAction?.candidateId) {
    return "#/stage/run?reconcile=" + encodeURIComponent(reconciliationAction.candidateId);
  }
  const commands = actions.map((action) => action.command).filter(Boolean);
  if (item.createResourceType && state.model.resources[item.createResourceType]) {
    const params = new URLSearchParams({ new: "1" });
    if (item.title) params.set("title", item.createResourceType === "commitment"
      ? item.title.replace(/^Record commitments from\s+/i, "Commitment from ")
      : item.title.replace(/^Map commitments affected by\s+/i, "Mapping for "));
    for (const id of item.sourceResourceIds || []) params.append("sourceResourceId", id);
    return "#/resources/" + encodeURIComponent(item.createResourceType) + "?" + params;
  }
  const applicabilityCommand = commands.find((command) => command.includes(" review-applicability "));
  const applicabilityType = applicabilityCommand?.match(/--type\s+([a-z0-9-]+)/)?.[1];
  if (
    applicabilityType
    && item.subject?.type === applicabilityType
    && item.subject?.id
    && state.resources.some(({ record }) => record.type === applicabilityType && record.id === item.subject.id)
  ) {
    return destinationHref({ kind: "record", resourceType: applicabilityType, resourceId: item.subject.id });
  }
  if (commands.some((command) => command.includes(" scaffold retention-schedule-item"))) {
    return retentionScheduleItemHref(item);
  }
  if (applicabilityType && state.model.resources[applicabilityType]) {
    return destinationHref({ kind: "collection", resourceType: applicabilityType }) + "?review=1";
  }
  const collectionReviewCommand = commands.find((command) => command.includes(" review-collection "));
  const collectionReviewType = collectionReviewCommand?.match(/review-collection\s+([a-z0-9-]+)/)?.[1];
  if (collectionReviewType && state.model.collectionReviews?.[collectionReviewType]) {
    return destinationHref({ kind: "collection-review", resourceType: collectionReviewType });
  }
  if (
    commands.some((command) => command.includes(" get ") && command.includes(" --mutation"))
    && item.subject?.id
    && item.subject?.type
    && state.model.resources[item.subject.type]
  ) {
    return destinationHref({ kind: "record", resourceType: item.subject.type, resourceId: item.subject.id, edit: true });
  }
  if (commands.some((command) => command.includes(" external-reviewer-setup"))) {
    const reviewer = resourcesOfType("appointment")
      .find(({ record }) => record.appointmentKind === "independent-policy-reviewer");
    if (reviewer) return destinationHref({ kind: "record", resourceType: "appointment", resourceId: reviewer.record.id });
  }
  if (commands.some((command) => command.includes(" evidence-map"))) return "#/stage/controls";
  const reference = item.subject?.id && item.subject?.type
    ? item.subject
    : source;
  if (reference && reference.type !== "unknown") {
    return destinationHref({ kind: "record", resourceType: reference.type, resourceId: reference.id });
  }
  const missingType = item.subject?.type && state.model.resources[item.subject.type]
    ? item.subject.type
    : null;
  if (missingType) {
    return destinationHref({ kind: "collection", resourceType: missingType, create: !state.readOnly });
  }
  if (item.auditId) return "#/audit-packet?auditId=" + encodeURIComponent(item.auditId);
  const stage = {
    scope: "scope",
    policies: "policies",
    controls: "controls",
    operate: "run",
    operation: "run",
    audit: "audit",
    setup: "audit",
    fieldwork: "audit",
    deliver: "audit",
    auditor: "audit"
  }[item.stage];
  return stage ? "#/stage/" + stage : "";
}

function retentionScheduleItemHref(item) {
  const params = new URLSearchParams({ new: "1" });
  if (item.informationTypeId) params.set("informationTypeId", item.informationTypeId);
  for (const id of item.retentionScopeResourceIds || []) params.append("scopeResourceId", id);
  if (!params.has("scopeResourceId") && (item.resourceId || item.subject?.id)) {
    params.set("scopeResourceId", item.resourceId || item.subject.id);
  }
  const informationTypeTitle = String(item.title || "").replace(/^Decide retention for\s+/i, "").trim();
  if (informationTypeTitle && informationTypeTitle !== item.title) params.set("title", "Retention for " + informationTypeTitle);
  const scheduleDocuments = resourcesOfType("document").filter(({ record }) => (
    record.documentKind === "schedule"
    && record.workflowScope !== "engagement"
    && !["superseded", "retired"].includes(record.status)
  ));
  if (scheduleDocuments.length === 1) params.set("scheduleDocumentId", scheduleDocuments[0].record.id);
  return "#/retention-schedule?" + params;
}

function workflowItemDetail(item) {
  if (item.dueOn) return "Due " + item.dueOn;
  if (item.availableOn) return "Available " + item.availableOn;
  return item.nextAction?.command || "Review the related source facts.";
}

function workflowItemPriority(item) {
  if (item.state === "overdue") return 0;
  if (["due", "open", "ready"].includes(item.state)) return 20;
  if (item.state === "blocked") return 30;
  if (item.severity === "error") return 10;
  if (item.state === "waiting-external") return 40;
  return 50;
}

function workflowItemStatePriority(item) {
  return {
    overdue: 0,
    due: 10,
    open: 20,
    ready: 30,
    blocked: 40,
    upcoming: 50,
    scheduled: 60,
    "waiting-external": 70
  }[item.state] ?? 80;
}

function renderEvidenceReadiness() {
  const items = state.programReadiness?.stages
    ?.find((stage) => stage.id === "controls")
    ?.items.filter((item) => item.id.startsWith("source-family-")) || [];
  const completeCount = items.filter((item) => item.status === "complete").length;
  const visibleCount = 4;
  const componentSources = items.some((item) => Array.isArray(item.sourceComponentIds));
  const sourceType = componentSources ? "component" : "system";
  const sourceLabel = componentSources ? "Components" : "Systems";
  const cards = items.map((item, index) => {
    const componentSources = Array.isArray(item.sourceComponentIds);
    const sourceType = componentSources ? "component" : "system";
    const sourceLabel = componentSources ? "Component" : "System";
    const sources = (item.sourceComponentIds || item.sourceSystemIds || []).map((id) => {
      const source = state.resources.find(({ record }) => record.type === sourceType && record.id === id)?.record;
      const sourceCheck = (item.sourceComponentChecks || item.sourceSystemChecks || []).find((check) => (check.sourceComponentId || check.sourceSystemId) === id);
      const complete = sourceCheck?.complete ?? (item.completeSourceComponentIds || item.completeSourceSystemIds || []).includes(id);
      const status = complete
        ? "Ready"
        : Object.entries(sourceCheck?.checks || {})
            .filter(([, passed]) => !passed)
            .map(([name]) => evidenceSourceCheckLabel(name))
            .join(", ") || "Needs details";
      return source
        ? '<a class="evidence-map-source ' + (complete ? "complete" : "incomplete") + '" href="#/resource/' + sourceType + '/' + encodeURIComponent(id) + '">' + esc(source.title) + '<small>' + esc(status) + '</small></a>'
        : "";
    }).join("");
    const sourceAction = sources
      ? sources
      : '<a class="button" href="#/resources/' + sourceType + '?new=1">Add source ' + sourceLabel + '</a>';
    const method = item.operationRecordTypes?.length
      ? "FileGRC records: " + item.operationRecordTypes.map(properCase).join(", ")
      : properCase(item.evidenceForm || "External evidence");
    return '<article class="evidence-map-card ' + esc(item.status) + '"' + (index >= visibleCount ? ' data-evidence-family-extra hidden' : "") + '><div class="evidence-map-card-head"><div><span class="badge ' + (item.status === "complete" ? "good" : "warn") + '">' + (item.status === "complete" ? "Mapped" : "Needs mapping") + '</span><h3>' + esc(item.title) + '</h3></div><small>' + esc(method) + '</small></div><p>' + esc(item.description || item.message) + '</p>' +
      (item.sourceKinds?.length ? '<div class="evidence-map-expectation"><strong>Source role</strong><span>' + item.sourceKinds.map((kind) => esc(properCase(kind))).join(" or ") + '</span></div>' : "") +
      (item.evidencePrompt ? '<div class="evidence-map-expectation"><strong>Expected evidence</strong><span>' + esc(item.evidencePrompt) + '</span></div>' : "") +
      (item.timing ? '<div class="evidence-map-expectation"><strong>When</strong><span>' + esc(item.timing) + '</span></div>' : "") +
      '<div class="evidence-map-links"><div><small>Controls</small><div class="evidence-map-references">' + (item.controlIds || []).map((id) => formatReference(id)).join("") + '</div></div><div><small>Authoritative sources</small><div class="evidence-map-sources">' + sourceAction + '</div></div></div><p class="evidence-map-status">' + esc(item.message) + '</p></article>';
  }).join("");
  const more = items.length > visibleCount
    ? '<button class="button evidence-map-more" type="button" data-show-evidence-families>Show ' + (items.length - visibleCount) + ' more evidence families</button>'
    : "";
  const empty = '<section class="evidence-map-empty"><p class="kicker">Evidence readiness</p><h3>Select the program controls first</h3><p>Control implementation checks are generated from the selected Controls and their authoritative evidence sources.</p><a class="button primary" href="#/resources/control">Review Controls</a></section>';
  return '<section class="evidence-map"><div class="evidence-map-head"><div><p class="kicker">Control implementation</p><h2>' + completeCount + ' of ' + items.length + ' evidence ' + (items.length === 1 ? "family" : "families") + ' ready</h2><p>Connect each Control to the ' + sourceLabel + ' that produce its evidence.</p></div><div class="evidence-map-actions"><a class="button" href="#/resources/' + sourceType + '">Review ' + sourceLabel + '</a><a class="button primary" href="#/resources/control">Review Controls</a></div></div>' + (cards || empty) + more + '</section>';
}

function retentionReviewItems(stageId = null, includeMappings = true) {
  const scheduleDocumentReviewIds = new Set(state.resources
    .filter(({ record }) => record.type === "document" && record.documentKind === "schedule" && record.workflowScope === "program")
    .map(({ record }) => "document-approval-" + record.id));
  return (state.programReadiness?.stages || []).flatMap((stage) => (
    (stage.items || []).filter((item) => (
      (!stageId || stage.id === stageId)
      && (item.id?.startsWith("retention-")
      || includeMappings && item.id?.startsWith("requirement-mapping-")
      || ["collection-review-information-type", "collection-review-retention-schedule-item"].includes(item.id)
      || scheduleDocumentReviewIds.has(item.id)
      )
    )).map((item) => ({ ...item, stage: stage.id }))
  ));
}

function isRetentionScheduleWorkflowItem(item) {
  if (item.id?.startsWith("retention-") || item.id === "collection-review-retention-schedule-item") return true;
  return [item.subject, item.source].filter(Boolean).some((reference) => {
    if (reference.type === "retention-schedule-item") return true;
    if (reference.type !== "document" || !reference.id) return false;
    const record = state.resources.find(({ record }) => record.id === reference.id)?.record;
    return record?.documentKind === "schedule" && record.workflowScope !== "engagement";
  });
}

function retentionSchedulePageItems() {
  const plannedRows = resourcesOfType("retention-schedule-item")
    .filter(({ record }) => record.status === "planned")
    .map(({ record }) => ({
      id: "planned-" + record.id,
      key: "planned-" + record.id,
      status: "action",
      state: "ready",
      title: "Complete or retire " + record.title,
      message: "Planned rows are excluded from the approved schedule. Finish this decision or retire the row before schedule approval.",
      resourceType: record.type,
      resourceId: record.id,
      href: '#/resource/retention-schedule-item/' + encodeURIComponent(record.id) + '?stage=policies'
    }));
  return distinctPageActionItems([
    ...plannedRows,
    ...retentionReviewItems("policies", false)
      .filter(({ status }) => status === "action")
      .map((item) => ({
        ...item,
        key: item.id,
        state: "ready",
        href: item.id?.startsWith("retention-use-")
            ? retentionScheduleItemHref(item)
            : workflowItemHref(item) || "#/retention-schedule",
        subject: item.resourceId && item.resourceType
          ? { type: item.resourceType, id: item.resourceId }
          : item.subject
      }))
  ]);
}

function distinctPageActionItems(items) {
  const distinct = new Map();
  for (const item of items) {
    const href = item.href || workflowItemHref(item);
    const key = pageActionIdentity(href, item.key || item.id);
    if (!distinct.has(key)) distinct.set(key, item);
  }
  return [...distinct.values()];
}

function evidenceSourceCheckLabel(name) {
  return ({
    active: "activate source",
    sourceRole: "add source role",
    accessOwners: "add access owner",
    retrievalInstructions: "add retrieval instructions"
  })[name] || humanize(name);
}

function renderStagePageIndex(stage) {
  const destinations = stagePageDestinations(stage);
  const cards = destinations.map((destination, index) => stagePageCard(stage, destination, index)).join("");
  return '<section class="stage-pages" aria-label="Step ' + esc(stage.number) + ' pages"><div class="stage-page-grid">' + cards + '</div></section>';
}

function renderStageInstructions(stage) {
  return '<details class="stage-instructions"><summary>How to complete Step ' + esc(stage.number) + '</summary><div class="stage-instructions-body">' + stage.sections.map((section) => (
    '<section><h3>' + esc(section.title) + '</h3><ol>' + section.steps.map((step) => '<li>' + esc(step) + '</li>').join("") + '</ol></section>'
  )).join("") + '</div></details>';
}

function stagePageDestinations(stage) {
  return stage.sections.flatMap((section) => sectionDestinations(section)
    .filter((destination) => destination.utility !== "obligation-board")
    .map((destination) => ({ ...destination, section })));
}

function stagePageSummary(destination) {
  if (destination.section && !destination.section.types.includes(destination.type)) {
    return destination.description || destination.section.description || "";
  }
  const summaryKey = destination.type || "utility:" + destination.utility;
  const section = destination.section || (destination.type
    ? readinessStageForType(destination.type)?.sections.find((candidate) => candidate.types.includes(destination.type))
    : null);
  return STAGE_PAGE_SUMMARIES[summaryKey] || section?.description || "";
}

function stagePageCard(stage, destination, index) {
  const summary = stagePageSummary(destination);
  const stepLabel = "Step " + stage.number + "." + String.fromCharCode(97 + index);
  const derived = derivedStagePageState(stage, destination);
  const complete = derived.complete;
  const items = stagePageActionItems(stage, destination);
  const completionState = '<span class="stage-page-completion-state ' + (complete ? "complete" : "") + '">' + esc(derived.label) + '</span>';
  const taskPreview = items.length
    ? '<div class="stage-page-tasks">' + items.slice(0, 3).map((item) => {
        const href = destination.utility === "evidence-sources" ? destination.href : item.href || workflowItemHref(item) || destination.href;
        return '<a href="' + href + '"><span class="workflow-finding-status ' + esc(item.state) + '">' + esc(item.implementationState ? controlLaunchLabel(item.implementationState).split(":")[0] : properCase(item.state)) + '</span><span><strong>' + esc(item.title) + '</strong><small>' + esc(stagePageItemDetail(item)) + '</small></span></a>';
      }).join("") + (items.length > 3 ? '<small class="stage-page-tasks-more">+' + (items.length - 3) + ' more on this page</small>' : "") + '</div>'
    : "";
  const proposals = stage.id === "controls" && destination.type === "obligation"
    ? stepThreeObligationProposals().length : 0;
  const proposalNote = proposals
    ? '<p class="stage-page-proposals">' + proposals + ' proposed ' + pluralize("schedule", proposals) + ' to review. These proposals do not each block Control implementation.</p>'
    : "";
  return '<article class="stage-page-card ' + (complete ? "complete" : "") + '"><div class="stage-page-card-head"><div><small>' + esc(stepLabel) + '</small><h3>' + esc(destination.label) + '</h3></div><div class="stage-page-card-actions">' + completionState + '<a class="stage-page-open" href="' + destination.href + '" aria-label="Open ' + esc(destination.label) + '"><span>Open ›</span></a></div></div><p>' + esc(summary) + '</p>' + taskPreview + proposalNote + '</article>';
}

function stagePageItemDetail(item) {
  const controlChecks = item.subject?.type === "control"
    ? String(item.message || "").match(/^Complete (\d+) checks before implementation:/)
    : null;
  if (controlChecks) return controlChecks[1] + " implementation checks remain. Open the Control to review them.";
  if (/^Review .+ before this page can be ready\.$/i.test(item.message || "")) return "Confirm the current scope.";
  return item.message || workflowItemDetail(item);
}

function stageProgress(stage) {
  if (stage.id === "run") return operationProgress();
  const pages = stagePageDestinations(stage);
  if (stage.id === "audit" && state.workflow?.assessments?.auditReadiness?.status === "not-started") {
    return {
      percent: 0,
      complete: 0,
      total: pages.length,
      status: "Not started",
      tone: "neutral",
      detail: "Create an Audit only after a real engagement or customer deadline exists."
    };
  }
  const pageStates = pages.map((destination) => derivedStagePageState(stage, destination));
  const applicable = pageStates.filter((current) => current.countsTowardProgress !== false);
  const complete = applicable.filter((current) => current.complete).length;
  return progressFromCounts(complete, applicable.length, "page");
}

function stagePageActionItems(stage, destination) {
  const deferredStates = new Set(["later", "scheduled", "upcoming", "waiting-external"]);
  return stagePageItems(stage, destination).filter(({ state }) => !deferredStates.has(state));
}

function derivedStagePageState(stage, destination) {
  if (
    stage.id === "audit"
    && state.workflow?.assessments?.auditReadiness?.status === "not-started"
    && (destination.type === "audit" || destination.type === "document" && destination.href.includes("documentScope=audit") || destination.utility === "audit-packet")
  ) {
    return { complete: false, label: "No engagement" };
  }
  if (destination.utility === "evidence-sources") {
    const evidenceItems = state.programReadiness?.stages?.find(({ id }) => id === "controls")?.items
      .filter(({ id }) => id.startsWith("source-family-")) || [];
    const incomplete = evidenceItems.filter(({ status }) => status !== "complete").length;
    return incomplete
      ? { complete: false, label: incomplete + " " + pluralize("source", incomplete) + (incomplete === 1 ? " needs work" : " need work") }
      : { complete: evidenceItems.length > 0, label: evidenceItems.length ? "Ready" : "Not configured", countsTowardProgress: evidenceItems.length > 0 };
  }
  if (destination.utility === "retention-schedule") {
    const incomplete = retentionSchedulePageItems().length;
    return !incomplete
      ? { complete: true, label: "Approved" }
      : { complete: false, label: incomplete ? incomplete + " " + pluralize("item", incomplete) + (incomplete === 1 ? " needs work" : " need work") : "Approval needed" };
  }
  const items = stagePageItems(stage, destination);
  const deferredStates = new Set(["later", "scheduled", "upcoming", "waiting-external"]);
  const blocking = stagePageActionItems(stage, destination);
  if (blocking.length) {
    return { complete: false, label: blocking.length + " " + pluralize("item", blocking.length) + (blocking.length === 1 ? " needs work" : " need work") };
  }
  if (items.some(({ state }) => deferredStates.has(state))) {
    return { complete: false, countsTowardProgress: false, label: "Later" };
  }
  const collectionReview = destination.type && collectionReviewVisible(destination.type)
    ? state.collectionReviews?.[destination.type]
    : null;
  if (collectionReview) {
    return collectionReview.status === "current"
      ? { complete: true, label: "Reviewed" }
      : { complete: false, label: "Review scope" };
  }
  if (stage.id === "audit" && destination.type === "document" && destination.href.includes("documentScope=audit")) {
    if (!resourcesOfType("document").some(({ record }) => (
      auditSpecificDocument(record) && !["retired", "superseded"].includes(record.status)
    ))) {
      return { complete: false, countsTowardProgress: false, label: "Only if needed" };
    }
  }
  if (destination.type && !resourcesOfType(destination.type).some(({ record }) => !["retired", "superseded"].includes(record.status))) {
    return { complete: false, countsTowardProgress: false, label: "Only if needed" };
  }
  return { complete: true, label: "Ready" };
}

function stagePageItems(stage, destination) {
  if (stage.id === "controls" && destination.type === "obligation") {
    return (state.programReadiness?.stages?.find(({ id }) => id === "controls")?.items || [])
      .filter(({ id, checks }) => id.startsWith("control-") && checks?.workQueue === false)
      .map((item) => ({
        ...item,
        key: item.id + "-work-queue",
        state: "ready",
        implementationState: null,
        title: "Enable a work schedule for " + item.title,
        message: "Review the linked Obligation proposals and enable a rule that matches this Control's operation pattern before marking it Implemented.",
        subject: { type: "control", id: item.resourceId }
      }));
  }
  const activeStates = new Set(["blocked", "due", "later", "open", "overdue", "ready", "scheduled", "upcoming", "waiting-external"]);
  const items = [
    ...(state.workflow?.findings || []),
    ...(state.workflow?.workItems || [])
  ].filter((item) => (
    activeStates.has(item.state)
    && (
      workflowUiStage(item.stage) === stage.id
      || stage.id === "scope"
        && destination.type === "appointment"
        && item.code === "governance.appointment.independent-policy-reviewer"
    )
  ));
  if (destination.utility === "evidence-sources") {
    return (state.programReadiness?.stages?.find(({ id }) => id === "controls")?.items || [])
      .filter(({ id, status }) => id.startsWith("source-family-") && status !== "complete")
      .map((item) => ({ ...item, key: item.id, state: item.status, subject: { type: "source-coverage" } }));
  }
  if (destination.utility === "retention-schedule") {
    return retentionSchedulePageItems();
  }
  return distinctPageActionItems(items.filter((item) => {
    if (destination.type === "program" && item.key === "program.scope.criteria") return false;
    if (
      destination.type === "requirement"
      && item.subject?.type === "requirement"
      && item.fieldPath === "applicabilityReview"
    ) return false;
    if (
      stage.id === "controls"
      && ["source-coverage", "system"].includes(item.subject?.type)
      && item.key?.startsWith("evidence-source.")
    ) return false;
    const href = workflowItemHref(item);
    return (workflowHrefBelongsToPage(destination, href) || item.dependentResources?.some((resource) => resource.type === destination.type))
      && !(destination.href === "#/policies" && isRetentionScheduleWorkflowItem(item));
  })).sort((left, right) => (
    workflowItemStatePriority(left) - workflowItemStatePriority(right)
    || (left.priority ?? workflowItemPriority(left)) - (right.priority ?? workflowItemPriority(right))
    || left.key.localeCompare(right.key)
  ));
}

function stepThreeObligationProposals() {
  const selectedControlIds = new Set(state.programReadiness?.scope?.controlIds || []);
  const proposedIds = new Set(state.resources.filter(({ record }) => (
    record.type === "obligation"
    && record.status === "proposed"
    && (record.controlIds || []).some((id) => selectedControlIds.has(id))
  ))
    .map(({ record }) => record.id));
  return (state.workflow?.findings || []).filter((item) => (
    item.stage === "controls"
    && item.subject?.type === "obligation"
    && proposedIds.has(item.subject.id)
    && item.key?.endsWith(".finalize")
  ));
}

function workflowUiStage(stageId) {
  return ["operate", "operation"].includes(stageId) ? "run" : stageId;
}

function queueState() {
  return state.workQueue || state.obligations;
}

function operationProgress() {
  if (state.workQueue?.loading) return { percent: 0, complete: 0, total: 1, status: "Checking work", tone: "neutral", detail: "Checking the Work Queue and source-record deadlines." };
  const program = state.programReadiness;
  const goal = program?.target?.goal || activeProgram().assuranceGoal || "none";
  const asOf = program?.asOf || currentDate();
  const candidateStarted = goal === "soc-2-type-2"
    ? Boolean(program?.progress?.mode === "operating-window")
    : goal === "soc-2-type-1"
      ? Boolean(program?.target?.candidateCoverage?.kind === "as-of")
      : Boolean(program?.evidenceReady);
  const overdue = queueState().counts.overdue || 0;
  const blocked = queueState().counts.blocked || 0;
  const complete = Boolean(program?.operating);
  if (complete && !overdue && !blocked) {
    return {
      percent: 100,
      complete: 1,
      total: 1,
      status: "Operating",
      tone: "good",
      detail: "Evidence collection is running and the Work Queue has no overdue or blocked work."
    };
  }
  if (overdue) {
    return {
      percent: 0,
      complete: 0,
      total: 1,
      status: "Needs attention",
      tone: "bad",
      detail: overdue + " overdue Work Queue " + pluralize("item", overdue) + " must be resolved."
    };
  }
  if (blocked) {
    return {
      percent: 0,
      complete: 0,
      total: 1,
      status: "Blocked",
      tone: "bad",
      detail: blocked + " blocked Work Queue " + pluralize("item", blocked) + " must be resolved."
    };
  }
  if (program?.evidenceReady && goal === "soc-2-type-2" && !candidateStarted) {
    return {
      percent: 0,
      complete: 0,
      total: 1,
      status: "Ready to start",
      tone: "warn",
      detail: "Record the management candidate period start when evidence collection begins."
    };
  }
  if (program?.evidenceReady && candidateStarted) {
    const actions = program?.stages?.find((stage) => stage.id === "operation")?.counts?.action || 0;
    return {
      percent: 0,
      complete: 0,
      total: 1,
      status: "Needs work",
      tone: "warn",
      detail: actions
        ? actions + " Step 4 " + pluralize("item", actions) + (actions === 1 ? " needs" : " need") + " work."
        : "Complete the current Step 4 readiness work."
    };
  }
  return {
    percent: 0,
    complete: 0,
    total: 1,
    status: "Not started",
    tone: "warn",
    detail: "Finish the Evidence Ready work before starting program operation."
  };
}

function progressFromCounts(complete, total, noun) {
  if (!total) return { percent: 0, complete: 0, total: 0, status: "Nothing to review", tone: "neutral", detail: "No " + pluralize(noun, 2) + " are configured yet." };
  const percent = Math.round((complete / total) * 100);
  const detail = complete + " of " + total + " " + pluralize(noun, total) + (complete === 1 ? " is" : " are") + " ready.";
  if (complete === total) return { percent: 100, complete, total, status: "Ready", tone: "good", detail };
  if (!complete) return { percent: 0, complete, total, status: "Needs work", tone: "warn", detail };
  return { percent, complete, total, status: "In progress", tone: "warn", detail };
}

function stageProgressCard(progress) {
  return '<div class="stage-progress-card"><div><span class="badge ' + esc(progress.tone) + '">' + esc(progress.status) + '</span><strong>' + progress.percent + '%</strong></div><div class="progress"><span style="width:' + progress.percent + '%"></span></div><p>' + esc(progress.detail) + '</p></div>';
}

function sectionDestinations(section) {
  const destinations = [];
  for (const type of section.types) {
    const definition = state.model.resources[type];
    if (!definition) continue;
    destinations.push({ type, kind: "Record page", label: titleCase(definition.pluralTitle), href: "#/resources/" + encodeURIComponent(type), description: definition.description });
  }
  for (const link of section.relatedLinks || []) {
    destinations.push({ type: link.type, kind: "Record page", label: link.label, href: link.href, description: link.summary || section.description });
  }
  if (section.utility === "obligation-board") destinations.push({ utility: section.utility, kind: "Working page", label: "Work Queue", href: "#/stage/run", description: "Complete recurring work, Policy Event tasks, and assigned follow-up with its due windows and linked proof." });
  if (section.utility === "evidence-sources") destinations.push({ utility: section.utility, kind: "Coverage page", label: "Evidence Sources", href: "#/evidence-sources", description: section.description });
  if (section.utility === "retention-schedule") destinations.push({ utility: section.utility, kind: "Governed schedule", label: "Data Retention Schedule", href: "#/retention-schedule", description: section.description });
  if (section.utility === "audit-packet") destinations.push({ utility: section.utility, kind: "Working page", label: "Audit Evidence & Packet", href: "#/audit-packet", description: "Review filegrc Evidence and Evidence Artifacts, prepare fieldwork, and build the indexed packet." });
  return destinations;
}

function auditEngagementPrompt(audit = null) {
  const hasAuditor = audit?.auditorVendorId;
  if (hasAuditor) return "";
  const heading = audit ? "CPA Firm Not Recorded" : "Optional: Engage a CPA Firm Early";
  return '<div class="audit-engagement"><div><strong>' + heading + '</strong><p>The program can keep operating while management selects a firm. Engage early when a customer deadline, unusual scope, or other timing risk needs CPA input.</p></div><ul><li>Share the program boundary, goal, and evidence-source plan.</li><li>Keep management candidate dates separate from the firm-agreed report period.</li><li>Create or update the audit record only for a real engagement.</li></ul>' + (!audit ? '<a class="button" href="#/resources/audit?new=1">Create engagement</a>' : "") + '</div>';
}

function renderExternalEvidenceSection() {
  const records = resourcesOfType("evidence").map(({ record }) => record);
  const recent = records.slice(0, 6).map((record) => (
    '<a href="#/resource/evidence/' + encodeURIComponent(record.id) + '"><span><strong>' + esc(record.title) + '</strong><small>' +
    esc(properCase(record.artifactKind || "Evidence")) + (record.collectedOn ? " · " + esc(formatCalendarDate(record.collectedOn)) : "") +
    '</small></span><span class="badge status-' + esc(record.status || "draft") + '">' + esc(choiceLabel("evidence", "status", record.status || "draft")) + '</span></a>'
  )).join("");
  const createButton = state.readOnly
    ? ""
    : '<button class="button primary" type="button" data-new-external-evidence>New Evidence Artifact</button>';
  return '<section class="workflow-section external-evidence-section"><div class="section-head"><div><p class="kicker">Fixed artifacts and approved references</p><h2>Evidence Artifacts</h2><p>Add fixed artifacts only when they exist. Link each one to its source Component and the work it supports.</p></div><div class="page-actions">' +
    createButton + '<a class="button" href="#/resources/evidence">View all</a></div></div><div class="external-evidence-list">' +
    (recent || empty("No Evidence Artifacts have been collected yet. Create one during operation only when a real artifact or approved external reference exists.")) +
    '</div></section>';
}

function renderObligations(main, params = new URLSearchParams()) {
  const stage = READINESS_STAGES.find((candidate) => candidate.id === "run");
  const plan = state.obligations;
  const queue = queueState();
  const operationLocked = !state.programReadiness?.evidenceReady;
  const visibleCardLimit = 6;
  const renderBoard = (items, statuses) => statuses.map((status) => {
    const statusItems = obligationBoardItems(items, status);
    const cards = statusItems.map((item, index) => item.kind === "source-deadline" ? sourceDeadlineCard(item, index >= visibleCardLimit) : obligationCard(item, index >= visibleCardLimit)).join("");
    const more = statusItems.length > visibleCardLimit
      ? '<button class="button obligation-more" type="button" data-expand-obligations="' + status + '" data-total="' + statusItems.length + '" aria-expanded="false">Show ' + (statusItems.length - visibleCardLimit) + ' more</button>'
      : "";
    return '<section class="obligation-column" data-obligation-column="' + status + '"><div class="obligation-column-head"><span class="badge status-' + status + '">' + esc(properCase(status)) + '</span><strong>' + statusItems.length + '</strong></div><div class="obligation-cards">' + (statusItems.length ? cards : empty("Nothing " + status + ".")) + '</div>' + more + '</section>';
  }).join("");
  const eventTriggerLimit = 6;
  const orderedTriggers = orderedPolicyEventTriggers(plan.triggers);
  const acceptedTriggers = activePolicyEventTriggers(orderedTriggers);
  const proposedTriggers = orderedTriggers.filter(({ programStatus }) => programStatus === "proposed");
  const currentItems = activeOperationItems(queue.items);
  const proposedItems = queue.items.filter(({ status }) => status === "proposed");
  const renderEvents = (items, scope, description) => {
    const triggers = items.map((trigger, index) => policyEventTrigger(trigger, index, index >= eventTriggerLimit, scope)).join("");
    const eventMore = items.length > eventTriggerLimit
      ? '<button class="button policy-event-more" type="button" data-expand-policy-events="' + scope + '" data-total="' + items.length + '" aria-expanded="false">Show ' + (items.length - eventTriggerLimit) + ' more events</button>'
      : "";
    return '<section class="workflow-section event-reminders" data-policy-event-section="' + scope + '"><div class="section-head"><div><p class="kicker">Changes that create work</p><h2>Policy Events</h2><p>' + description + '</p></div></div><div class="policy-event-list">' + (triggers || empty("No event-driven obligations are configured.")) + '</div>' + eventMore + '</section>';
  };
  const renderQueue = (items, statuses, description) => '<section class="workflow-section work-queue-section"><div class="section-head"><div><p class="kicker">Recurring work and dated follow-up</p><h2>Work Queue</h2><p>' + description + '</p></div><div class="page-actions">' + (!state.readOnly ? '<button class="button" type="button" data-new-action-item>New task</button>' : "") + '<a class="button" href="#/resources/obligation">Edit schedules</a></div></div><div class="obligation-board">' + renderBoard(items, statuses) + '</div></section>';
  const feedback = policyEventFeedback
    ? '<section class="policy-event-feedback" role="status" aria-live="polite"><span class="status-dot good"></span><div><strong>Work added to the Work Queue</strong><p>' + esc(policyEventFeedback.name + " created " + policyEventFeedback.taskCount + " " + pluralize("task", policyEventFeedback.taskCount) + ".") + '</p></div><button class="button" type="button" data-view-added-work>View Work Queue</button><button class="icon-button" type="button" data-dismiss-policy-event-feedback aria-label="Dismiss confirmation">×</button></section>'
    : "";
  const operationGate = operationLocked
    ? '<section class="workflow-section operation-gate"><div><p class="kicker">Finish Step 3 first</p><h2>Get the program Evidence Ready</h2><p>Confirm the remaining Controls, schedules, evidence sources, and governed content. Any adopted work and Policy Events that can happen now stay available below.</p></div><a class="button primary" href="#/stage/controls">Continue Evidence Ready work</a></section>'
    : "";
  const activeOperation = operationLocked
    ? (acceptedTriggers.length ? renderEvents(acceptedTriggers, "active", "Trigger the matching workflow when an event occurs. filegrc adds every required action to the Work Queue with its owner and deadline.") : "") +
      (currentItems.length ? renderQueue(currentItems, ["upcoming", "due", "overdue", "blocked", "waiting"], "Complete work the program has already adopted. Each card shows its due window, source, and next action.") : "")
    : "";
  const setupTriggers = operationLocked ? proposedTriggers : orderedTriggers;
  const setupItems = operationLocked ? proposedItems : queue.items;
  const setupStatuses = operationLocked ? ["proposed"] : ["upcoming", "due", "overdue", "blocked", "waiting", "proposed"];
  const operationSetupOpen = operationLocked ? "" : " open";
  const operationSetupSummary = operationLocked
    ? '<summary>Preview ' + proposedTriggers.length + ' proposed Policy Events and ' + proposedItems.length + ' proposed Work Queue items</summary>'
    : "";
  const riskItems = state.programReadiness?.stages?.find(({ id }) => id === "operation")?.items
    .filter(({ id }) => id === "risk-scope-changes") || [];
  main.innerHTML = '<div class="page obligation-board-page stage-overview-page"><nav class="breadcrumbs"><a href="#/">Overview</a><span>/</span><span>' + esc(stage.title) + '</span></nav>' +
    '<section class="stage-overview-hero"><div><p class="kicker">Step ' + esc(stage.number) + ' of 5</p><h2>' + esc(stage.title) + '</h2><p>' + esc(stage.summary) + '</p></div>' + stageProgressCard(stageProgress(stage)) + '</section>' +
    renderStageInstructions(stage) +
    renderHostedAutomation("run") +
    feedback +
    operationGate +
    renderOperatingPreparation(riskItems) +
    activeOperation +
    '<details class="operation-setup-preview"' + operationSetupOpen + '>' + operationSetupSummary +
    renderEvents(setupTriggers, "setup", operationLocked ? "Review these starter workflows. They become available when their governing work is adopted." : "Trigger the matching workflow when an event occurs. filegrc adds every required action to the Work Queue with its owner and deadline.") +
    renderQueue(setupItems, setupStatuses, operationLocked ? "Review proposed schedules before adopting them." : "Complete scheduled work and assigned follow-up here. Each card shows its due window, source, and next action.") +
    renderExternalEvidenceSection() + '</details></div>';
  main.querySelectorAll("[data-start-event]").forEach((button) => button.addEventListener("click", () => {
    const trigger = plan.triggers.find((item) => item.eventType === button.dataset.startEvent);
    if (trigger) openObligationEventDialog(trigger);
  }));
  main.querySelectorAll("[data-activate-obligation-rule]").forEach((button) => button.addEventListener("click", () => {
    openObligationRuleActivation(button.dataset.activateObligationRule);
  }));
  main.querySelectorAll("[data-expand-policy-events]").forEach((button) => button.addEventListener("click", (event) => {
    const button = event.currentTarget;
    const expanded = button.getAttribute("aria-expanded") === "true";
    button.closest("[data-policy-event-section]").querySelectorAll(".policy-event-row[data-collapsed]").forEach((row) => { row.hidden = expanded; });
    button.setAttribute("aria-expanded", String(!expanded));
    button.textContent = expanded ? "Show " + (Number(button.dataset.total) - eventTriggerLimit) + " more events" : "Show fewer events";
  }));
  main.querySelector("[data-view-added-work]")?.addEventListener("click", () => main.querySelector(".work-queue-section")?.scrollIntoView({ behavior: "smooth", block: "start" }));
  main.querySelector("[data-dismiss-policy-event-feedback]")?.addEventListener("click", (event) => {
    policyEventFeedback = null;
    event.currentTarget.closest(".policy-event-feedback")?.remove();
  });
  main.querySelector("[data-new-external-evidence]")?.addEventListener("click", () => openEditor("evidence"));
  main.querySelectorAll("[data-expand-obligations]").forEach((button) => button.addEventListener("click", () => {
    const column = button.closest("[data-obligation-column]");
    const expanded = button.getAttribute("aria-expanded") === "true";
    column.querySelectorAll(".obligation-card[data-collapsed]").forEach((card) => { card.hidden = expanded; });
    button.setAttribute("aria-expanded", String(!expanded));
    button.textContent = expanded ? "Show " + (Number(button.dataset.total) - visibleCardLimit) + " more" : "Show fewer";
    if (expanded) column.scrollIntoView({ behavior: "smooth", block: "start" });
  }));
  main.querySelectorAll("[data-record-obligation]").forEach((button) => button.addEventListener("click", () => {
    const item = plan.items.find((candidate) => candidate.key === button.dataset.recordObligation);
    if (item) openObligationCompletion(item);
  }));
  main.querySelectorAll("[data-reconcile-obligation]").forEach((button) => button.addEventListener("click", () => {
    const item = plan.items.find((candidate) => candidate.key === button.dataset.reconcileObligation);
    if (item) openObligationReconciliation(item);
  }));
  main.querySelectorAll("[data-complete-action]").forEach((button) => button.addEventListener("click", () => {
    const item = plan.items.find((candidate) => candidate.key === button.dataset.completeAction);
    if (item) openActionCompletion(item);
  }));
  main.querySelectorAll("[data-new-action-item]").forEach((button) => button.addEventListener("click", () => openEditor("action-item", null, {
    description: "Create a task only when follow-up from another record needs its own assignee, deadline, and completion proof. Point it to that source record; it will remain in Work Queue until done or canceled."
  })));
  const requestedEvent = params.get("event");
  if (requestedEvent || params.get("section") === "events") {
    queueMicrotask(() => {
      main.querySelector(".event-reminders")?.scrollIntoView({ block: "start" });
      if (requestedEvent) main.querySelector('[data-start-event="' + CSS.escape(requestedEvent) + '"]')?.click();
    });
  }
  const requestedReconciliation = params.get("reconcile");
  if (requestedReconciliation) {
    queueMicrotask(() => {
      const candidate = state.reconciliation?.candidates?.find((item) => (
        item.transitionFingerprint === requestedReconciliation
        || item.id === requestedReconciliation
      ));
      if (candidate) openReconciliationConfirmation(candidate);
    });
  }
  const requestedWork = params.get("work");
  if (requestedWork) {
    queueMicrotask(() => {
      const card = [...main.querySelectorAll("[data-work-source]")]
        .find((candidate) => candidate.dataset.workSource === requestedWork);
      if (!card) return;
      card.hidden = false;
      card.classList.add("workflow-target");
      card.scrollIntoView({ block: "center" });
    });
  }
}

function obligationBoardItems(items, status) {
  const matching = items.filter((item) => item.status === status);
  if (status !== "proposed") return matching;
  const seen = new Set();
  return matching.filter((item) => {
    const source = item.kind === "source-deadline" ? item.key : item.actionItemId ? "action:" + item.actionItemId : "obligation:" + item.obligationId;
    if (seen.has(source)) return false;
    seen.add(source);
    return true;
  });
}

function policyEventDisplayRank(eventType) {
  const featured = [
    "person-started",
    "person-role-changed",
    "person-ended",
    "material-incident",
    "system-material-change",
    "vendor-activated"
  ];
  const index = featured.indexOf(eventType);
  return index === -1 ? featured.length : index;
}

function orderedPolicyEventTriggers(triggers) {
  return [...triggers].sort((left, right) => (
    policyEventDisplayRank(left.eventType) - policyEventDisplayRank(right.eventType)
    || policyEventName(left.eventType).localeCompare(policyEventName(right.eventType))
  ));
}

function activePolicyEventTriggers(triggers) {
  return triggers.filter(({ programStatus }) => programStatus === "accepted");
}

function activeOperationItems(items) {
  return items.filter(({ status }) => ["overdue", "due", "blocked", "upcoming", "waiting"].includes(status));
}

function policyEventTrigger(trigger, index, collapsed = false, scope = "events") {
  const tooltipId = "policy-event-tooltip-" + scope + "-" + index;
  const proposed = trigger.programStatus === "proposed";
  const unavailable = state.readOnly || proposed;
  const blocker = trigger.steps.find(({ programBlocker }) => programBlocker)?.programBlocker;
  const availability = proposed
    ? "Dormant until " + (blocker ? blocker.label.toLowerCase() + " (" + blocker.id + ")" : "its governing content is active and effective") + ". Use this workflow for the first real event after cutover."
    : state.readOnly
      ? "Open this workspace in writable mode to trigger the workflow."
      : trigger.steps.length + " " + pluralize("task", trigger.steps.length) + " will be added to the Work Queue.";
  const proposedRule = trigger.steps.find(({ ruleStatus }) => ["proposed", "approved"].includes(ruleStatus));
  const action = proposedRule && !state.readOnly
    ? '<button class="button primary" type="button" data-activate-obligation-rule="' + esc(proposedRule.ruleId) + '">Review schedule</button>'
    : '<button class="button primary" type="button" data-start-event="' + esc(trigger.eventType) + '"' + (unavailable ? " disabled" : "") + '>Trigger Work</button>';
  return '<article class="policy-event-row"' + (collapsed ? " data-collapsed hidden" : "") + '><div class="policy-event-name"><div class="policy-event-title"><strong>' + esc(policyEventName(trigger.eventType)) + '</strong><span class="policy-event-guide"><button class="guide-trigger policy-event-guide-trigger" type="button" aria-label="Show ' + esc(policyEventName(trigger.eventType)) + ' workflow steps" aria-describedby="' + tooltipId + '"><svg viewBox="0 0 20 20" aria-hidden="true"><circle cx="10" cy="10" r="8"></circle><path d="M7.8 7.5a2.4 2.4 0 1 1 3.25 2.25c-.7.31-1.05.72-1.05 1.5v.25M10 14.5v.1"></path></svg></button><div class="policy-event-tooltip" id="' + tooltipId + '" role="tooltip"><strong>' + esc(proposed ? "Proposed workflow" : "Adds " + trigger.steps.length + " " + pluralize("task", trigger.steps.length) + " to the Work Queue") + '</strong><ol>' + trigger.steps.map((step) => '<li><span>' + esc(step.title) + '</span><small>' + esc(eventStepSummary(step)) + '</small></li>').join("") + '</ol></div></span></div><small>' + esc(availability) + '</small></div>' + action + '</article>';
}

function policyEventName(eventType) {
  return state.model.policyEvents?.[eventType]?.title || titleCase(humanize(eventType));
}

function rangeCoverage(startsOn, endsOn) {
  return { kind: "range", startsOn, endsOn };
}

function coverageStart(coverage) {
  return coverage?.kind === "as-of" ? coverage.on : coverage?.startsOn;
}

function coverageEnd(coverage) {
  return coverage?.kind === "as-of" ? coverage.on : coverage?.endsOn;
}

function defaultClassificationId() {
  const classifications = resourcesOfType("classification")
    .filter(({ record }) => record.status === "active")
    .map(({ record }) => record.id);
  if (classifications.length) {
    return classifications.includes("internal") ? "internal" : classifications[0];
  }
  const definitions = state.workspace.classificationDefinitions || {};
  return Object.hasOwn(definitions, "internal") ? "internal" : Object.keys(definitions)[0] || "";
}

function sourceDeadlineCard(item, collapsed = false) {
  const href = "#/resource/" + encodeURIComponent(item.source.type) + "/" + encodeURIComponent(item.source.id);
  const owners = (item.ownerIds || []).map(formatReference).join("") || '<small>Owner not assigned</small>';
  return '<article class="obligation-card status-' + esc(item.status) + '" data-work-source="' + esc(item.source.type + ":" + item.source.id) + '"' + (collapsed ? ' data-collapsed hidden' : "") + '><div class="obligation-card-head"><span>' + esc(state.model.resources[item.source.type]?.title || properCase(item.source.type)) + '</span><strong>' + esc(timingText(item)) + '</strong></div><h3><a href="' + href + '">' + esc(titleCase(item.title)) + '</a></h3><p>Due ' + esc(item.dueOn) + '.</p>' + (item.blockingReason ? '<p>' + esc(item.blockingReason) + '</p>' : '') + '<div class="obligation-card-foot"><div class="obligation-links">' + owners + '</div><a class="obligation-action" href="' + href + '">Review record</a></div></article>';
}

function obligationCard(item, collapsed = false) {
  const type = item.actionItemId ? "action-item" : item.occurrenceId ? "obligation-occurrence" : "obligation";
  const id = item.actionItemId || item.occurrenceId || item.obligationId;
  const completion = item.actionItemId ? actionCompletionPlan(item) : obligationCompletionPlan(item);
  const proposedAction = item.status === "proposed" && item.ruleId && ["proposed", "approved"].includes(item.ruleStatus)
    ? state.readOnly
      ? '<a class="obligation-action" href="#/resource/obligation-rule/' + encodeURIComponent(item.ruleId) + '">Review schedule</a>'
      : '<button class="obligation-action" type="button" data-activate-obligation-rule="' + esc(item.ruleId) + '">Review and activate</button>'
    : item.status === "proposed" && item.programBlocker?.id
      ? '<a class="obligation-action blocked" href="#/resource/' + encodeURIComponent(item.programBlocker.type) + '/' + encodeURIComponent(item.programBlocker.id) + '">' + esc(item.programBlocker.label) + '</a>'
      : "";
  const canAct = completion?.blocked === "Assign current owner"
    || !["upcoming", "proposed"].includes(item.status);
  const action = item.timingIssue && item.ruleId
    ? '<a class="obligation-action" href="#/resource/obligation-rule/' + encodeURIComponent(item.ruleId) + '">Review schedule</a>'
    : proposedAction || (!state.readOnly && canAct && completion
    ? completion.blocked
      ? '<a class="obligation-action blocked" href="' + completion.href + '">' + esc(completion.blocked) + '</a>'
      : item.actionItemId
        ? '<button class="obligation-action" type="button" data-complete-action="' + esc(item.key) + '">Complete task</button>'
        : item.ruleId
          ? (item.reconciliationStatus !== "reconciled" && item.status !== "waiting" ? '<button class="obligation-action" type="button" data-record-obligation="' + esc(item.key) + '">Record work</button>' : '') + '<button class="obligation-action" type="button" data-reconcile-obligation="' + esc(item.key) + '">' + (item.reconciliationStatus === "reconciled" ? "Correct result" : "Review population") + '</button>'
          : '<button class="obligation-action" type="button" data-record-obligation="' + esc(item.key) + '">Record work</button>'
    : "");
  const kind = item.kind === "event" ? "Policy Event Task" : item.kind === "action" ? "Assigned Follow-up" : properCase(item.activityType || "Recurring");
  const population = item.ruleId
    ? '<p><strong>' + esc(String(item.completedCount || 0)) + ' of ' + esc(String(item.expectedCount || 0)) + '</strong> expected members passed' + (item.awaitingPeriodEnd ? item.requiredCoverage?.endsOn ? '; work recorded, awaiting full period end ' + esc(item.requiredCoverage.endsOn) : '; review the required period end before reconciliation' : item.membershipFinal ? '' : item.membershipCutoffAt ? (item.awaitingPopulationCutoff ? '; work recorded, awaiting population cutoff ' : '; population remains open through ') + esc(item.membershipCutoffAt) : '; record the actual population observation date with the work') + '.</p>'
    : '';
  return '<article class="obligation-card status-' + esc(item.status) + '" data-work-source="' + esc(type + ":" + id) + '"' + (collapsed ? ' data-collapsed hidden' : "") + '><div class="obligation-card-head"><span>' + esc(kind) + '</span><strong>' + esc(timingText(item)) + '</strong></div><h3><a href="#/resource/' + type + '/' + encodeURIComponent(id) + '">' + esc(titleCase(item.title)) + '</a></h3><p>' + esc(windowText(item)) + '</p>' + population + (item.continuityNotice ? '<p>' + esc(item.continuityNotice) + '</p>' : '') + (item.timingIssue ? '<p>' + esc(item.timingIssue) + '</p>' : '') + '<div class="obligation-card-foot"><div class="obligation-links">' + (item.policyIds || []).map(formatReference).join("") + '</div>' + action + '</div></article>';
}

function actionCompletionPlan(item) {
  const action = state.resources.find(({ record }) => (
    record.type === "action-item" && record.id === item.actionItemId
  ));
  if (!action) return null;
  if (action.record.status === "blocked") {
    return {
      blocked: "Resolve blockers",
      href: "#/resource/action-item/" + encodeURIComponent(action.record.id)
    };
  }
  if (item.kind === "action" || !action.record.obligationId) {
    return {
      blocked: "Open task",
      href: "#/resource/action-item/" + encodeURIComponent(action.record.id)
    };
  }
  const obligation = state.resources.find(({ record }) => (
    record.type === "obligation" && record.id === action.record.obligationId
  ));
  if (!obligation) {
    return {
      blocked: "Repair obligation link",
      href: "#/resource/action-item/" + encodeURIComponent(action.record.id)
    };
  }
  const type = item.completionType || state.model.obligationActivities?.[obligation.record.activityType]?.completionType;
  if (!type) {
    return {
      blocked: "Review completion type",
      href: "#/resource/obligation/" + encodeURIComponent(obligation.record.id)
    };
  }
  return { type, action, obligation };
}

function obligationCompletionPlan(item) {
  const type = item.completionType || state.model.obligationActivities?.[item.activityType]?.completionType || "evidence";
  if (!currentPeopleForParties(item.ownerIds || []).length) {
    return { type, blocked: "Assign current owner", href: "#/resource/obligation/" + encodeURIComponent(item.obligationId) };
  }
  if (["access-review", "backup-test"].includes(type) && !(activeProgram().systemIds || []).some((id) => state.resources.some(({ record }) => record.id === id && record.status !== "retired"))) {
    return { type, blocked: "Add system first", href: "#/resources/system?new=1" };
  }
  if (type === "vendor-review" && !resourcesOfType("vendor").some(({ record }) => record.status !== "terminated")) {
    return { type, blocked: "Add vendor first", href: "#/resources/vendor?new=1" };
  }
  if (type === "meeting" && !completionTeam(item)) {
    return { type, blocked: "Finish team and chair", href: "#/resources/team" };
  }
  return { type };
}

function openActionCompletion(item) {
  const completion = actionCompletionPlan(item);
  if (!completion || completion.blocked) return;
  openEditor(completion.type, null, {
    seed: obligationCompletionSeed(completion.type, item, completion.obligation.record),
    actionCompletion: {
      actionItemId: completion.action.record.id,
      revision: completion.action.revision,
      completedOn: currentDate()
    },
    description: "Record the work that completed this assigned task. Saving creates and links the required operating record, then marks the Action Item done in the same validated write.",
    saveLabel: "Save and complete task"
  });
}

async function openObligationCompletion(item) {
  const obligation = state.resources.find(({ record }) => record.type === "obligation" && record.id === item.obligationId);
  if (!obligation) return showError("The obligation template could not be found.");
  const completion = obligationCompletionPlan(item);
  if (completion.blocked) return;
  const populationAsOf = await observationDateForItem(item);
  if (populationAsOf === null) return;
  openEditor(completion.type, null, {
    seed: obligationCompletionSeed(completion.type, item, obligation.record),
    obligationCompletion: {
      obligationId: item.obligationId,
      populationAsOf,
      revision: obligation.revision,
      completionContext: item.ruleId ? {
        windowStart: item.dueWindowStart,
        ruleId: item.ruleId,
        ruleRevision: state.resources.find(({ record }) => record.id === item.ruleId)?.revision || null,
        occurrenceId: item.occurrenceId || null,
        occurrenceRevision: state.resources.find(({ record }) => record.id === item.occurrenceId)?.revision || null
      } : undefined
    },
    description: "Record the work performed during this occurrence. Saving creates the dated record and links it to the obligation. Add supporting evidence on this record or as a linked evidence record." + (item.status === "overdue" ? " The missed occurrence remains overdue when work is performed after its policy cutoff." : ""),
    saveLabel: "Save and link"
  });
}

async function openObligationReconciliation(item) {
  const populationAsOf = await observationDateForItem(item);
  if (populationAsOf === null) return;
  try {
    const response = await localFetch("/api/obligation-occurrences/scaffold", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        obligationId: item.obligationId,
        windowStart: item.dueWindowStart,
        asOf: currentDate(),
        populationAsOf,
        correctFinalized: item.reconciliationStatus === "reconciled"
      })
    });
    const scaffold = await response.json();
    if (!response.ok) throw new Error(scaffold.error || "Could not scaffold the occurrence reconciliation.");
    const current = scaffold.operation === "update"
      ? state.resources.find(({ record }) => record.id === scaffold.record.id)
      : null;
    const entry = current ? { ...current, record: scaffold.record } : null;
    openEditor("obligation-occurrence", entry, {
      seed: entry ? null : scaffold.record,
      description: "Review each member and its proof. Counts and the conclusion are calculated from the rows below.",
      occurrenceReview: true,
      membershipFinal: scaffold.membershipFinal,
      periodFinal: scaffold.periodFinal,
      occurrenceReconciliation: { revision: scaffold.revision },
      saveLabel: scaffold.operation === "update" ? "Save reconciliation" : scaffold.operation === "supersede" ? "Create correction" : "Create population review"
    });
  } catch (error) {
    showError(error.message);
  }
}

function observationDateForItem(item) {
  const rule = state.resources.find(({ record }) => record.id === item.ruleId)?.record;
  if (rule?.selector?.cutoff !== "review-date") return Promise.resolve(undefined);
  const occurrence = state.resources.find(({ record }) => record.id === item.occurrenceId)?.record;
  if (occurrence?.membershipCutoffAt) return Promise.resolve(occurrence.membershipCutoffAt);
  return new Promise((resolve) => {
    const dialog = document.createElement("dialog");
    dialog.className = "editor";
    dialog.innerHTML = '<form><div class="dialog-head"><h2>Population observation date</h2></div><p>Choose the date you actually reviewed this population. A snapshot covers members eligible on that date. It does not establish work throughout the occurrence period.</p><label class="field-group"><span>Observed on</span><input type="date" name="observedOn" min="' + esc(item.dueWindowStart) + '" max="' + esc([item.dueWindowEnd, currentDate()].sort()[0]) + '" required></label><div class="dialog-actions"><button type="button" class="button" data-cancel>Cancel</button><button type="submit" class="button primary">Continue</button></div></form>';
    let selected = null;
    document.body.append(dialog);
    dialog.addEventListener("close", () => { dialog.remove(); resolve(selected); });
    dialog.querySelector("[data-cancel]").addEventListener("click", () => dialog.close());
    dialog.querySelector("form").addEventListener("submit", (event) => { event.preventDefault(); selected = event.currentTarget.elements.observedOn.value; dialog.close(); });
    dialog.showModal();
  });
}

async function openPeriodImpactReview(resourceId) {
  try {
    const response = await localFetch("/api/period-impact-reviews/scaffold", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ resourceId }) });
    const scaffold = await response.json();
    if (!response.ok) throw new Error(scaffold.error || "Could not prepare the impact review.");
    const record = state.resources.find(entry => entry.record.id === resourceId).record;
    const dialog = document.createElement("dialog");
    dialog.className = "editor rule-withdrawal";
    dialog.innerHTML = '<form><div class="dialog-head"><div><p class="kicker">Operating change</p><h2>Review period impact</h2></div><button type="button" class="icon-button" data-cancel aria-label="Close">×</button></div><p>Review the actual change to ' + esc(record.title) + '. Reuse work already performed. This records its impact, not a new approval, retrieval test or risk acceptance.</p><div class="form-grid"><label class="field-group"><span>Reviewed on</span><input type="date" name="reviewedOn" required max="' + esc(currentDate()) + '"></label><label class="field-group"><span>Effective business date</span><input type="date" name="effectiveOn" required max="' + esc(currentDate()) + '"></label><fieldset class="field-group full"><legend>Reviewed by</legend><div class="checkbox-list">' + resourcesOfType("person").map(({ record }) => '<label><input type="checkbox" name="actor" value="' + esc(record.id) + '"><span>' + esc(record.title) + '</span></label>').join("") + '</div></fieldset><label class="field-group full"><span>Conclusion</span><select name="conclusion" required><option value="">Select the actual conclusion</option><option value="no-material-change">No material change</option><option value="material-change-reviewed">Material change reviewed</option></select></label><label class="field-group full"><span>Impact and source continuity</span><textarea name="rationale" rows="3" required></textarea></label></div><p>Required approvals, effective dates, source coverage and Policy Events keep their normal checks.</p><section class="panel withdrawal-preview" hidden aria-live="polite"></section><div class="dialog-error" role="alert"></div><div class="dialog-actions"><button type="button" class="button" data-cancel>Cancel</button><button type="submit" class="button primary">Preview review</button><button type="button" class="button primary" data-apply hidden>Record review</button></div></form>';
    document.body.append(dialog); dialog.showModal();
    dialog.addEventListener("close", () => dialog.remove());
    dialog.querySelectorAll("[data-cancel]").forEach(button => button.addEventListener("click", () => dialog.close()));
    const form = dialog.querySelector("form"), error = dialog.querySelector(".dialog-error"), output = dialog.querySelector(".withdrawal-preview"), apply = dialog.querySelector("[data-apply]");
    let candidate = null, generation = 0;
    form.addEventListener("input", () => { generation++; candidate = null; output.hidden = true; apply.hidden = true; });
    form.addEventListener("submit", async event => {
      event.preventDefault(); error.textContent = "";
      const requested = ++generation;
      try {
        const payload = { ...scaffold, review: { ...scaffold.review, reviewedByIds: [...form.querySelectorAll('input[name="actor"]:checked')].map(input => input.value), reviewedOn: form.elements.reviewedOn.value, effectiveOn: form.elements.effectiveOn.value, conclusion: form.elements.conclusion.value, rationale: form.elements.rationale.value } };
        const response = await localFetch("/api/period-impact-reviews/preview", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(payload) });
        const preview = await response.json();
        if (requested !== generation) return;
        if (!response.ok) throw new Error(preview.error || "Impact preview failed.");
        candidate = payload;
        output.innerHTML = '<h3>Review the recorded decision</h3><p>' + esc(record.title) + '</p><dl class="metadata"><div><dt>Reviewed on</dt><dd>' + esc(payload.review.reviewedOn) + '</dd></div><div><dt>Effective on</dt><dd>' + esc(payload.review.effectiveOn) + '</dd></div><div><dt>Conclusion</dt><dd>' + esc(humanize(payload.review.conclusion)) + '</dd></div></dl><p>' + esc(payload.review.rationale) + '</p>' + (preview.materialityQuestions?.length ? '<p>' + (payload.review.conclusion === 'no-material-change' ? 'This decision also resolves the listed materiality questions for these exact reviewed transitions.' : 'Material changes retain their normal Policy Event work.') + '</p><ul>' + [...new Set(preview.materialityQuestions.map(question => question.message))].map(message => '<li>' + esc(message) + '</li>').join('') + '</ul>' : '') + '<p>The review binds the current facts and all companion procedures. Later substantive changes require another impact decision.</p>';
        output.hidden = false; apply.hidden = false;
      } catch (caught) { error.textContent = caught.message; }
    });
    apply.addEventListener("click", async () => {
      if (!candidate) return;
      setButtonBusy(apply, true, "Recording…");
      try {
        const response = await localFetch("/api/period-impact-reviews", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(candidate) });
        if (!response.ok) throw new Error(await responseMessage(response));
        applyMutationState(await response.json()); dialog.close(); render();
      } catch (caught) { error.textContent = caught.message; setButtonBusy(apply, false); }
    });
  } catch (error) { showError(error.message); }
}

async function openObligationRuleWithdrawal(ruleId) {
  try {
    const response = await localFetch("/api/obligation-rule-withdrawals/scaffold", {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ ruleId })
    });
    const scaffold = await response.json();
    if (!response.ok) throw new Error(scaffold.error || "Could not prepare this rule for withdrawal.");
    const rule = state.resources.find(({ record }) => record.id === ruleId).record;
    const people = resourcesOfType("person");
    const dialog = document.createElement("dialog");
    dialog.className = "editor rule-withdrawal";
    dialog.innerHTML = '<form><div class="dialog-head"><div><p class="kicker">Unused schedule</p><h2>Withdraw rule</h2></div><button type="button" class="icon-button" data-cancel aria-label="Close">×</button></div><p>Withdraw ' + esc(rule.title) + ' because it never took effect. The rule and any prior approval stay in the program history. Schedule approval remains a separate decision.</p><div class="form-grid"><label class="field-group"><span>Withdrawn on</span><input type="date" name="withdrawnOn" required max="' + esc(currentDate()) + '"' + (rule.approvedOn ? ' min="' + esc(rule.approvedOn) + '"' : '') + '></label><fieldset class="field-group full"><legend>Decision made by</legend><div class="checkbox-list">' + people.map(({ record }) => '<label><input type="checkbox" name="actor" value="' + esc(record.id) + '"><span>' + esc(record.title) + (record.status !== "active" ? '<small>Must have been active on the decision date</small>' : '') + '</span></label>').join("") + '</div></fieldset><label class="field-group full"><span>Reason for withdrawal</span><textarea name="withdrawalReason" rows="3" required></textarea></label></div><section class="panel withdrawal-preview" hidden aria-live="polite"></section><div class="dialog-error" role="alert"></div><div class="dialog-actions"><button type="button" class="button" data-cancel>Cancel</button><button type="submit" class="button primary">Preview withdrawal</button><button type="button" class="button primary" data-apply hidden>Withdraw rule</button></div></form>';
    document.body.append(dialog);
    dialog.showModal();
    dialog.addEventListener("close", () => dialog.remove());
    dialog.querySelectorAll("[data-cancel]").forEach((button) => button.addEventListener("click", () => dialog.close()));
    const form = dialog.querySelector("form");
    const error = dialog.querySelector(".dialog-error");
    const apply = dialog.querySelector("[data-apply]");
    const output = dialog.querySelector(".withdrawal-preview");
    let previewedPayload = null;
    let previewGeneration = 0;
    form.addEventListener("input", () => { previewGeneration += 1; previewedPayload = null; apply.hidden = true; output.hidden = true; });
    form.addEventListener("submit", async (event) => {
      event.preventDefault(); error.textContent = "";
      const requestedGeneration = ++previewGeneration;
      try {
        const candidate = { ...scaffold, withdrawnOn: form.elements.withdrawnOn.value,
          withdrawnByIds: [...form.querySelectorAll('[name="actor"]:checked')].map(({ value }) => value),
          withdrawalReason: form.elements.withdrawalReason.value };
        const response = await localFetch("/api/obligation-rule-withdrawals/preview", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(candidate) });
        const preview = await response.json();
        if (requestedGeneration !== previewGeneration) return;
        if (!response.ok) throw new Error(preview.error || "Withdrawal preview failed.");
        previewedPayload = candidate;
        output.innerHTML = '<h3>Review withdrawal</h3><p>' + esc(rule.title) + ' will change from ' + esc(properCase(preview.previousStatus)) + ' to Withdrawn.</p><dl class="metadata"><div><dt>Decision date</dt><dd>' + esc(preview.record.withdrawnOn) + '</dd></div><div><dt>Decision made by</dt><dd>' + preview.record.withdrawnByIds.map((id) => esc(people.find(({ record }) => record.id === id)?.record.title || id)).join(', ') + '</dd></div><div><dt>Reason</dt><dd>' + esc(preview.record.withdrawalReason) + '</dd></div></dl><p>' + (rule.approvedOn ? 'The existing approval dated ' + esc(rule.approvedOn) + ' stays unchanged.' : 'No approval or effective date will be recorded.') + '</p>';
        output.hidden = false; apply.hidden = false;
      } catch (caught) { error.textContent = caught.message; }
    });
    apply.addEventListener("click", async () => {
      if (!previewedPayload) return;
      setButtonBusy(apply, true, "Withdrawing…");
      try {
        const response = await localFetch("/api/obligation-rule-withdrawals", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(previewedPayload) });
        if (!response.ok) throw new Error(await responseMessage(response));
        applyMutationState(await response.json()); dialog.close(); render();
      } catch (caught) { error.textContent = caught.message; setButtonBusy(apply, false); }
    });
  } catch (error) { showError(error.message); }
}

async function openObligationRuleCorrection(ruleId) {
  try {
    const response = await localFetch("/api/obligation-rule-corrections/scaffold", {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ ruleId })
    });
    const scaffold = await response.json();
    if (!response.ok) throw new Error(scaffold.error || "Could not prepare the cutoff correction.");
    const dialog = document.createElement("dialog");
    dialog.className = "editor";
    const people = resourcesOfType("person").filter(({ record }) => record.status === "active");
    dialog.innerHTML = '<form><div class="dialog-head"><h2>Correct snapshot cutoff</h2><button type="button" class="icon-button" data-cancel aria-label="Close">×</button></div><p>Use this only when the existing duty is a point-in-time review. The successor preserves the schedule, allowed work windows, original approvals, retained member decisions, and proof dates. It does not approve the shared schedule collection.</p><div class="form-grid"><label class="field-group full"><span>Correction rationale</span><textarea name="rationale" rows="4" style="min-height:100px;max-height:160px" required></textarea></label><label class="field-group"><span>Authorized on</span><input type="date" name="approvedOn" required value="' + esc(currentDate()) + '"></label><label class="field-group"><span>Actual authorization timestamp, including timezone</span><input name="effectiveAt" required placeholder="YYYY-MM-DDTHH:mm:ss-05:00"></label><fieldset class="field-group full"><legend>Authorized by</legend>' + people.map(({ record }) => '<label><input type="checkbox" name="approver" value="' + esc(record.id) + '">' + esc(record.title) + '</label>').join("") + '</fieldset><fieldset class="field-group full"><legend>Open occurrences to correct</legend>' + scaffold.corrections.map((correction, index) => '<label class="field-group"><span><input type="checkbox" name="occurrence" value="' + index + '"> ' + esc(state.resources.find(({ record }) => record.id === correction.sourceOccurrenceId)?.record.title || correction.sourceOccurrenceId) + '</span><span>Actual population observation date</span><input type="date" name="population-' + index + '"></label>').join("") + '</fieldset><label class="field-group full"><input type="checkbox" name="pointInTime" required>I confirm this duty is a point-in-time review.</label><label class="field-group full"><input type="checkbox" name="population" required>I reviewed the retained population and its recorded member decisions.</label></div><pre class="correction-preview" style="max-height:240px;overflow:auto;white-space:pre-wrap" hidden></pre><div class="dialog-error" role="alert"></div><div class="dialog-actions"><button type="button" class="button" data-cancel>Cancel</button><button type="button" class="button" data-export>Export payload</button><button type="submit" class="button primary">Preview correction</button><button type="button" class="button primary" data-apply hidden>Apply reviewed correction</button></div></form>';
    document.body.append(dialog);
    dialog.showModal();
    dialog.addEventListener("close", () => dialog.remove());
    dialog.querySelectorAll("[data-cancel]").forEach((button) => button.addEventListener("click", () => dialog.close()));
    const form = dialog.querySelector("form");
    const error = dialog.querySelector(".dialog-error");
    const apply = dialog.querySelector("[data-apply]");
    let previewedPayload = null;
    const payload = () => ({
      ...scaffold,
      record: { ...scaffold.record, rationale: form.elements.rationale.value },
      approvedOn: form.elements.approvedOn.value,
      effectiveAt: form.elements.effectiveAt.value,
      approvedByIds: [...form.querySelectorAll('[name="approver"]:checked')].map(({ value }) => value),
      confirmPointInTimeDuty: form.elements.pointInTime.checked,
      confirmRecordedPopulation: form.elements.population.checked,
      corrections: [...form.querySelectorAll('[name="occurrence"]:checked')].map(({ value }) => ({ ...scaffold.corrections[Number(value)], populationAsOf: form.elements["population-" + value].value }))
    });
    form.addEventListener("input", () => { previewedPayload = null; apply.hidden = true; });
    dialog.querySelector("[data-export]").addEventListener("click", () => {
      const url = URL.createObjectURL(new Blob([JSON.stringify(previewedPayload || payload(), null, 2) + "\n"], { type: "application/json" }));
      const link = document.createElement("a"); link.href = url; link.download = ruleId + "-correction.json"; link.click(); URL.revokeObjectURL(url);
    });
    form.addEventListener("submit", async (event) => {
      event.preventDefault(); error.textContent = "";
      try {
        const candidate = payload();
        const response = await localFetch("/api/obligation-rule-corrections/preview", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(candidate) });
        const preview = await response.json();
        if (!response.ok) throw new Error(preview.error || "Correction preview failed.");
        previewedPayload = { ...candidate, confirmedRevision: preview.revision };
        const output = dialog.querySelector(".correction-preview"); output.hidden = false; output.textContent = JSON.stringify(preview, null, 2); apply.hidden = false;
      } catch (caught) { error.textContent = caught.message; }
    });
    apply.addEventListener("click", async () => {
      if (!previewedPayload) return;
      setButtonBusy(apply, true, "Applying…");
      try {
        const response = await localFetch("/api/obligation-rule-corrections", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(previewedPayload) });
        if (!response.ok) throw new Error(await responseMessage(response));
        applyMutationState(await response.json()); dialog.close(); render();
      } catch (caught) { error.textContent = caught.message; setButtonBusy(apply, false); }
    });
  } catch (error) { showError(error.message); }
}

async function openObligationRuleActivation(ruleId) {
  try {
    const response = await localFetch("/api/obligation-rule-activations/scaffold", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ ruleId })
    });
    const scaffold = await response.json();
    if (!response.ok) throw new Error(scaffold.error || "Could not prepare this schedule for activation.");
    const dialog = document.createElement("dialog");
    dialog.className = "editor rule-activation";
    const recurrence = scaffold.review.recurrence;
    const selector = scaffold.review.selector;
    const scheduleReview = recurrence.mode === "event"
      ? '<div><span>Trigger</span><strong>' + esc(policyEventName(recurrence.eventType)) + '</strong><small>Applies to events after the effective time</small></div>'
      : '<div><span>Cadence</span><strong>Every ' + esc(String(recurrence.interval)) + ' ' + esc(recurrence.unit) + (recurrence.interval === 1 ? "" : "s") + '</strong><small>Anchored ' + esc(recurrence.anchorMode === "activation" ? "at activation" : recurrence.anchorDate) + ' · first affected <b data-first-affected>' + esc(scaffold.review.firstAffectedOn || "none") + '</b></small></div>';
    const reviewSummary = '<section class="activation-review">' + scheduleReview + '<div><span>Population</span><strong>' + esc(selector ? properCase(selector.resourceType) : "Obligation scope") + '</strong><small>' + esc(selector ? selector.cutoff && "cutoff " + properCase(selector.cutoff) : "No selector") + '</small></div><div class="full"><span>Rationale</span><strong>' + esc(scaffold.review.rationale) + '</strong></div></section>';
    const cutoverOption = (value, label) => '<option value="' + value + '" ' + (scaffold.payload.cutoverDecision === value ? "selected" : "") + '>' + label + '</option>';
    dialog.innerHTML = '<form><div class="dialog-head"><div><p class="kicker">Obligation schedule</p><h2>' + esc(scaffold.rule.title) + '</h2></div><button type="button" class="icon-button" data-dismiss aria-label="Close">×</button></div><p>Activation binds this reviewed schedule to ' + esc(scaffold.obligation.title) + ' in one write. <a href="#/resource/obligation-rule/' + encodeURIComponent(scaffold.rule.id) + '">Open the full rule</a>.</p>' + reviewSummary + (scaffold.openOccurrences.length ? '<p class="cutover-note">' + scaffold.openOccurrences.length + ' open ' + pluralize("occurrence", scaffold.openOccurrences.length) + ' need a cutover decision.</p>' : "") + '<div class="form-grid"><label class="field-group"><span>Approved on <span class="required-mark">Required</span></span><input name="approvedOn" type="date" required value="' + esc(scaffold.payload.approvedOn) + '"></label><label class="field-group"><span>Effective at <span class="required-mark">Required</span></span><input name="effectiveAt" type="datetime-local" required value="' + esc(scaffold.payload.effectiveLocal) + '"></label>' + (scaffold.priorRule ? '<label class="field-group"><span>Cutover</span><select name="cutoverDecision">' + cutoverOption("new-windows-only", "New windows only") + cutoverOption("keep-open-window", "Keep open occurrences") + cutoverOption("supersede-open-window", "Supersede open occurrences") + cutoverOption("replace-initial-window", "Replace unrecorded initial window") + '</select></label>' : "") + '<fieldset class="field-group full"><legend>Approved by <span class="required-mark">Required</span></legend><div class="checkbox-list">' + scaffold.reviewerCandidates.map((person) => '<label><input type="checkbox" name="approver" value="' + esc(person.id) + '"><span>' + esc(person.title) + '<small>' + esc(person.id) + '</small></span></label>').join("") + '</div></fieldset><label class="field-group full confirmation"><input type="checkbox" name="confirmRevision" required><span>I reviewed revision <code>' + esc(scaffold.review.revision.slice(0, 12)) + '</code> and approve these terms.</span></label></div><div class="dialog-error" role="alert"></div><div class="dialog-actions"><button type="button" class="button" data-dismiss>Cancel</button><button type="submit" class="button primary">Activate schedule</button></div></form>';
    const replacementPanel = document.createElement("section");
    replacementPanel.className = "activation-review";
    replacementPanel.dataset.initialWindowPreview = "";
    dialog.querySelector(".form-grid").before(replacementPanel);
    const cutoverInput = dialog.querySelector('select[name="cutoverDecision"]');
    const activationForm = dialog.querySelector("form");
    const confirmation = dialog.querySelector('input[name="confirmRevision"]');
    const saveButton = dialog.querySelector('button[type="submit"]');
    let replacementPreviewValid = false, replacementPreviewGeneration = 0, replacementPreviewTimer;
    const activationPayload = () => ({ ...scaffold.payload, confirmedRevision: scaffold.review.revision,
      approvedByIds: [...activationForm.querySelectorAll('input[name="approver"]:checked')].map(({ value }) => value),
      approvedOn: activationForm.elements.approvedOn.value, effectiveLocal: activationForm.elements.effectiveAt.value,
      ...(cutoverInput ? { cutoverDecision: cutoverInput.value } : {}) });
    const refreshReplacement = async () => {
      const generation = ++replacementPreviewGeneration;
      replacementPanel.hidden = cutoverInput?.value !== "replace-initial-window";
      replacementPreviewValid = false;
      if (replacementPanel.hidden) { saveButton.disabled = false; return; }
      confirmation.checked = false; saveButton.disabled = true;
      const payload = activationPayload();
      if (!payload.approvedByIds.length) {
        replacementPanel.innerHTML = '<div class="full"><span>Initial window correction</span><strong>Select an Obligation owner or scoped Policy Owner to preview the exact dates.</strong></div>';
        return;
      }
      replacementPanel.innerHTML = '<div class="full"><span>Initial window correction</span><strong>Checking the selected dates and authorization…</strong></div>';
      try {
        const response = await localFetch("/api/obligation-rule-activations/preview", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(payload) });
        const plan = await response.json();
        if (generation !== replacementPreviewGeneration || !dialog.isConnected) return;
        if (!response.ok) throw new Error(plan.error || "The initial window cannot be replaced with these dates.");
        const replacement = plan.review.initialWindowReplacement;
        if (!replacement?.window || replacement.issues.length) throw new Error((replacement?.issues || ["The initial window cannot be replaced."]).join(" "));
        replacementPanel.innerHTML = '<div class="full"><span>Initial window correction</span><strong>' + esc(replacement.window.dueWindowStart + " through " + replacement.window.dueWindowEnd) + '</strong><small>Retains the proven operating start. No saved work can be replaced.</small></div><div class="full"><span>Regular calendar windows</span><strong>' + esc(replacement.regularWindow.dueWindowStart + " through " + replacement.regularWindow.dueWindowEnd) + '</strong><small>Then ' + esc(replacement.followingWindow.dueWindowStart + " through " + replacement.followingWindow.dueWindowEnd) + '. No overlap.</small></div>';
        replacementPreviewValid = true; saveButton.disabled = false;
      } catch (error) {
        if (generation !== replacementPreviewGeneration || !dialog.isConnected) return;
        replacementPanel.innerHTML = '<div class="full"><span>Initial window correction unavailable</span><strong>' + esc(error.message) + '</strong></div>';
      }
    };
    const scheduleReplacementPreview = () => {
      clearTimeout(replacementPreviewTimer);
      ++replacementPreviewGeneration; confirmation.checked = false; replacementPreviewValid = false;
      replacementPanel.hidden = cutoverInput?.value !== "replace-initial-window";
      saveButton.disabled = !replacementPanel.hidden;
      if (!replacementPanel.hidden) {
        replacementPanel.innerHTML = '<div class="full"><span>Initial window correction</span><strong>Checking the selected dates and authorization…</strong></div>';
      }
      replacementPreviewTimer = setTimeout(refreshReplacement, 250);
    };
    cutoverInput?.addEventListener("change", scheduleReplacementPreview);
    activationForm.querySelectorAll('input[name="approvedOn"], input[name="effectiveAt"], input[name="approver"]').forEach(input => input.addEventListener("input", scheduleReplacementPreview));
    document.body.append(dialog);
    dialog.showModal();
    dialog.addEventListener("close", () => { clearTimeout(replacementPreviewTimer); ++replacementPreviewGeneration; dialog.remove(); });
    refreshReplacement();
    dialog.querySelectorAll("[data-dismiss]").forEach((button) => button.addEventListener("click", () => dialog.close()));
    const effectiveInput = dialog.querySelector('input[name="effectiveAt"]');
    effectiveInput.addEventListener("input", () => {
      const target = dialog.querySelector("[data-first-affected]");
      if (target) target.textContent = effectiveInput.value ? nextCalendarOccurrence(recurrence.anchorMode === "activation" ? { ...recurrence, anchorDate: effectiveInput.value.slice(0, 10) } : recurrence, effectiveInput.value.slice(0, 10)) : "none";
    });
    dialog.querySelector("form").addEventListener("submit", async (event) => {
      event.preventDefault();
      const form = event.currentTarget;
      const error = dialog.querySelector(".dialog-error");
      if (cutoverInput?.value === "replace-initial-window" && !replacementPreviewValid) return void (error.textContent = "Review a current valid initial-window preview before activation.");
      const approvedByIds = [...form.querySelectorAll('input[name="approver"]:checked')].map(({ value }) => value);
      if (!approvedByIds.length) return void (error.textContent = "Select at least one approver.");
      const button = form.querySelector('button[type="submit"]');
      setButtonBusy(button, true, "Activating…");
      error.textContent = "";
      try {
        const saved = await localFetch("/api/obligation-rule-activations", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            ...scaffold.payload,
            confirmedRevision: scaffold.review.revision,
            approvedByIds,
            approvedOn: form.elements.approvedOn.value,
            effectiveLocal: form.elements.effectiveAt.value,
            ...(form.elements.cutoverDecision ? { cutoverDecision: form.elements.cutoverDecision.value } : {})
          })
        });
        if (!saved.ok) throw new Error(await responseMessage(saved));
        applyMutationState(await saved.json());
        dialog.close();
        render();
      } catch (caught) {
        error.textContent = caught.message;
        setButtonBusy(button, false);
      }
    });
  } catch (error) {
    showError(error.message);
  }
}

function obligationCompletionSeed(type, item, obligation) {
  const date = currentDate();
  const timestamp = new Date().toISOString();
  const responsiblePeople = currentPeopleForParties(item.ownerIds || []);
  const independentPeople = resourcesOfType("person")
    .map(({ record }) => record)
    .filter((record) => record.status === "active" && !responsiblePeople.includes(record.id))
    .map(({ id }) => id);
  const reviewerPeople = independentPeople.length ? [independentPeople[0]] : [];
  const inScopeSystems = resourcesOfType("system").filter(({ record }) => (activeProgram().systemIds || []).includes(record.id) && record.status !== "retired").map(({ record }) => record.id);
  const activeVendors = resourcesOfType("vendor").filter(({ record }) => record.status !== "terminated").map(({ record }) => record.id);
  const title = item.title + " · " + formatCalendarDate(item.dueWindowStart);
  const common = { title };
  if (type === "meeting") {
    const team = completionTeam(item);
    return { ...common, status: "complete", teamId: team.id, chairIds: currentPeopleForParties(team.chairIds || []), scheduledFor: date, startedAt: timestamp, endedAt: timestamp, attendeeIds: responsiblePeople };
  }
  if (type === "policy-review") {
    return { ...common, status: "complete", scopeResourceIds: obligation.scopeResourceIds || [], reviewerIds: reviewerPeople, completedOn: date, outcome: "passed", changesRequired: false, evidenceIds: [], coverage: rangeCoverage(item.dueWindowStart, item.dueWindowEnd) };
  }
  if (type === "risk-assessment") {
    return { ...common, status: "complete", completedOn: date, assessmentKind: "enterprise-risk", scope: "In-scope SOC 2 systems and dependencies", assessorIds: responsiblePeople, reviewerIds: reviewerPeople, methodology: activeProgram().riskMethodology?.method || "Documented risk methodology", summary: "Assessment completed; link the supporting evidence and resulting risks.", evidenceIds: [], approvedOn: date };
  }
  if (type === "attestation") {
    const personId = [...(item.subjectResourceIds || []), ...(obligation.scopeResourceIds || [])].find((id) => state.resources.some(({ record }) => record.id === id && record.type === "person"));
    const primarySubjectIds = [...new Set([obligation.templateResourceId, ...(obligation.scopeResourceIds || [])].filter((id) => state.resources.some(({ record }) => record.id === id && ["policy", "document", "training", "action-item"].includes(record.type))))];
    const subjectResourceIds = primarySubjectIds.length ? primarySubjectIds : [...(obligation.policyIds || [])];
    return { ...common, status: "completed", subjectResourceIds, personId, attestationKind: item.activityType || "completion", assignedOn: item.dueWindowStart, dueOn: item.dueWindowEnd, completedOn: date, attestationMethod: "git-approval" };
  }
  if (type === "access-review") {
    return { ...common, status: "complete", completedOn: date, reviewerIds: responsiblePeople, systemIds: inScopeSystems, scope: "Privileged, production, and important-system access", outcome: "passed", evidenceIds: [], approvedByIds: reviewerPeople, approvedOn: date, coverage: rangeCoverage(item.dueWindowStart, item.dueWindowEnd) };
  }
  if (type === "vulnerability-scan") {
    return { ...common, status: "complete", scanKind: "vulnerability", scope: "In-scope systems", operatorIds: responsiblePeople, scheduledFor: date, completedAt: timestamp, systemIds: inScopeSystems, resultSummary: "Document the scan result and link findings or evidence.", evidenceIds: [], reviewerIds: reviewerPeople, reviewedOn: date };
  }
  if (type === "penetration-test") {
    return { ...common, status: "complete", testKind: "independent", scope: "In-scope systems and service boundary", coverage: rangeCoverage(date, date), ownerIds: responsiblePeople, outcome: "passed", evidenceIds: [], systemIds: inScopeSystems, completedOn: date, reviewerIds: reviewerPeople, reviewedOn: date };
  }
  if (type === "control-test") {
    return { ...common, status: "complete", controlId: obligation.controlIds?.[0] || "", testKinds: [item.activityType || "control-operation"], performedBy: "management", testerIds: responsiblePeople, reviewerIds: reviewerPeople, completedOn: date, reviewedOn: date, outcome: "passed", evidenceIds: [], coverage: rangeCoverage(item.dueWindowStart, item.dueWindowEnd) };
  }
  if (type === "control-activity") {
    const allowedScopeTypes = new Set(state.model.relationGroups?.["obligation-scope"] || []);
    const requestedScopeIds = item.subjectResourceIds || item.scopeResourceIds || obligation.scopeResourceIds || [];
    const validScopeIds = requestedScopeIds.filter((id) => state.resources.some(({ record }) => (
      record.id === id && allowedScopeTypes.has(record.type)
    )));
    const fallbackScopeIds = inScopeSystems.length
      ? inScopeSystems
      : (item.controlIds || obligation.controlIds || []).length
        ? (item.controlIds || obligation.controlIds)
        : [state.workspace.id];
    return {
      ...common,
      status: "complete",
      profileId: item.completionProfile || item.activityType,
      obligationId: item.obligationId,
      controlIds: item.controlIds || obligation.controlIds || [],
      scopeResourceIds: validScopeIds.length ? validScopeIds : fallbackScopeIds,
      performerIds: responsiblePeople,
      completedAt: timestamp,
      method: "",
      result: "",
      reviewerIds: [],
      reviewedOn: date,
      ownerIds: item.ownerIds || obligation.ownerIds || []
    };
  }
  if (type === "exercise") {
    return { ...common, status: "complete", exerciseKind: item.title.toLowerCase().includes("continuity") ? "business-continuity" : "incident-response", scheduledFor: date, facilitatorIds: responsiblePeople, objective: item.title, outcome: "passed", evidenceIds: [], systemIds: inScopeSystems, completedAt: timestamp };
  }
  if (type === "backup-test") {
    return { ...common, status: "complete", systemIds: inScopeSystems, scheduledFor: date, operatorIds: responsiblePeople, reviewerIds: reviewerPeople, outcome: "passed", evidenceIds: [], completedAt: timestamp };
  }
  if (type === "vendor-review") {
    const eventVendorId = (item.subjectResourceIds || []).find((id) => state.resources.some(({ record }) => record.id === id && record.type === "vendor"));
    return { ...common, status: "complete", vendorId: eventVendorId || activeVendors[0] || "", reviewerIds: responsiblePeople, completedOn: date, decision: "approved", evidenceIds: [], coverage: rangeCoverage(item.dueWindowStart, item.dueWindowEnd) };
  }
  return {
    ...common,
    status: "collected",
    artifactKind: "business-record",
    artifactSubtype: item.activityType || "control-operation",
    sourceKind: "authored-record",
    sourceDescription: "Internal control operation",
    collectedOn: date,
    classificationId: defaultClassificationId(),
    coverage: rangeCoverage(item.dueWindowStart, item.dueWindowEnd),
    controlIds: item.controlIds || [],
    sourceResourceIds: [item.obligationId]
  };
}

function openObligationEventDialog(trigger) {
  const subjectTypes = (state.model.policyEvents?.[trigger.eventType]?.subjectRules || []).map(({ resourceType }) => resourceType);
  const subjects = subjectTypes.flatMap((type) => resourcesOfType(type));
  const needsTimestamp = trigger.steps.some((step) => step.window?.precision === "timestamp");
  const eventField = needsTimestamp
    ? '<label><span>Event time <small>your local time</small></span><input name="occurredAt" type="datetime-local" required value="' + esc(currentLocalDateTime()) + '"></label>'
    : '<label><span>Event date</span><input name="occurredOn" type="date" required value="' + esc(currentDate()) + '"></label>';
  const riskField = trigger.eventType === "person-ended"
    ? '<label><span>Departure risk</span><select name="riskLevel" required><option value="normal">Normal</option><option value="high">High or involuntary</option></select></label>'
    : "";
  const dialog = document.createElement("dialog");
  dialog.className = "commit-dialog event-dialog";
  dialog.setAttribute("aria-labelledby", "event-dialog-title");
  dialog.innerHTML = '<form><div class="dialog-head"><div><p class="kicker">Policy event</p><h2 id="event-dialog-title">' + esc(policyEventName(trigger.eventType)) + '</h2></div><button type="button" class="icon-button" aria-label="Close">×</button></div><p>This creates one event record and adds the matching linked tasks to the Work Queue.</p>' + eventField + riskField +
    (subjects.length ? '<label><span>Subject <small>required</small></span><select name="subject" required><option value="">Select</option>' + subjects.map(({ record }) => '<option value="' + esc(record.id) + '">' + esc(record.title) + ' · ' + esc(state.model.resources[record.type].title) + '</option>').join("") + '</select></label>' : "") +
    '<label><span>Workflow name <small>optional</small></span><input name="title" maxlength="200" placeholder="' + esc(policyEventName(trigger.eventType)) + '"></label><div class="event-dialog-steps">' + trigger.steps.map((step) => '<div data-risk-levels="' + esc((step.eventRiskLevels || []).join(",")) + '" ' + ((step.eventRiskLevels || []).length ? "hidden" : "") + '><strong>' + esc(step.title) + '</strong><small>' + esc(eventStepSummary(step)) + '</small></div>').join("") + '</div><div class="dialog-error" role="alert"></div><div class="dialog-actions"><button type="button" class="button" data-event="cancel">Cancel</button><button type="submit" class="button primary">Add Tasks to Work Queue</button></div></form>';
  document.body.append(dialog);
  dialog.showModal();
  dialog.querySelector(".icon-button").addEventListener("click", () => dialog.close());
  dialog.querySelector('[data-event="cancel"]').addEventListener("click", () => dialog.close());
  dialog.addEventListener("close", () => dialog.remove());
  const syncRiskSteps = () => {
    const selectedRisk = dialog.querySelector('[name="riskLevel"]')?.value || "";
    dialog.querySelectorAll("[data-risk-levels]").forEach((step) => {
      const levels = step.dataset.riskLevels.split(",").filter(Boolean);
      step.hidden = levels.length > 0 && !levels.includes(selectedRisk);
    });
  };
  dialog.querySelector('[name="riskLevel"]')?.addEventListener("change", syncRiskSteps);
  syncRiskSteps();
  dialog.querySelector("form").addEventListener("submit", async (event) => {
    event.preventDefault();
    const form = event.currentTarget;
    if (!form.reportValidity()) return;
    form.querySelectorAll("button,input,select").forEach((control) => { control.disabled = true; });
    const submit = form.querySelector('button[type="submit"]');
    setButtonBusy(submit, true, "Adding tasks…");
    try {
      const response = await localFetch("/api/obligation-events", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          eventType: trigger.eventType,
          occurredOn: form.elements.occurredOn?.value || undefined,
          occurredAt: form.elements.occurredAt?.value ? new Date(form.elements.occurredAt.value).toISOString() : undefined,
          riskLevel: form.elements.riskLevel?.value || undefined,
          subjectResourceIds: form.elements.subject?.value ? [form.elements.subject.value] : [],
          title: form.elements.title.value
        })
      });
      if (!response.ok) throw new Error(await responseMessage(response));
      const created = await response.json();
      policyEventFeedback = {
        name: policyEventName(trigger.eventType),
        taskCount: created.actions?.length || trigger.steps.length
      };
      applyMutationState(created);
      dialog.close();
      history.replaceState(null, "", "#/stage/run");
      render();
    } catch (error) {
      setButtonBusy(submit, false);
      form.querySelectorAll("button,input,select").forEach((control) => { control.disabled = false; });
      form.querySelector(".dialog-error").textContent = error.message;
    }
  });
  dialog.querySelector('input[name="occurredOn"], input[name="occurredAt"]').focus();
}

function openExternalReviewerGovernanceDialog() {
  const dialog = document.createElement("dialog");
  dialog.className = "commit-dialog event-dialog";
  dialog.setAttribute("aria-labelledby", "external-reviewer-dialog-title");
  dialog.innerHTML = '<form><div class="dialog-head"><div><p class="kicker">Independent review</p><h2 id="external-reviewer-dialog-title">Set up an external reviewer</h2></div><button type="button" class="icon-button" aria-label="Close">×</button></div><p>Use this flow when no suitable internal reviewer is available. It adds the external reviewer, activates the Independent Policy Reviewer and Oversight Chair Appointments, adds the reviewer to the oversight team, and routes draft policy approvals to that person.</p><div class="form-grid"><label><span>Reviewer name</span><input name="reviewerName" required maxlength="200"></label><label><span>Email <small>optional</small></span><input name="email" type="email"></label><label><span>Organization <small>optional</small></span><input name="organization" maxlength="200"></label><label><span>Organizational job title</span><input name="jobTitle" required maxlength="200" placeholder="Principal Consultant"></label><label><span>Appointment starts</span><input name="startsOn" type="date" required value="' + esc(currentDate()) + '"></label><label class="full"><span>Why this reviewer is independent</span><textarea name="independenceRationale" required rows="4" placeholder="Describe their separation from policy ownership and control operation."></textarea></label></div><div class="workflow-preview" role="status"></div><div class="dialog-error" role="alert"></div><div class="dialog-actions"><button type="button" class="button" data-event="cancel">Cancel</button><button type="submit" class="button primary" data-preview-governance>Preview bundle</button></div></form>';
  document.body.append(dialog);
  dialog.showModal();
  const form = dialog.querySelector("form");
  const close = () => dialog.close();
  dialog.querySelector(".icon-button").addEventListener("click", close);
  dialog.querySelector('[data-event="cancel"]').addEventListener("click", close);
  dialog.addEventListener("close", () => dialog.remove());
  let previewedPayload = null;
  form.addEventListener("input", () => {
    previewedPayload = null;
    dialog.querySelector(".workflow-preview").innerHTML = "";
    dialog.querySelector("[data-preview-governance]").textContent = "Preview bundle";
  });
  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    if (!form.reportValidity()) return;
    const payload = Object.fromEntries(new FormData(form).entries());
    const error = dialog.querySelector(".dialog-error");
    error.textContent = "";
    form.querySelectorAll("button,input,textarea").forEach((control) => { control.disabled = true; });
    const submit = form.querySelector('[data-preview-governance]');
    setButtonBusy(submit, true, previewedPayload ? "Applying…" : "Preparing preview…");
    try {
      if (!previewedPayload) {
        const response = await localFetch("/api/external-reviewer-governance/preview", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(payload)
        });
        if (!response.ok) throw new Error(await responseMessage(response));
        const preview = await response.json();
        previewedPayload = payload;
        dialog.querySelector(".workflow-preview").innerHTML = '<strong>Review this bundle</strong><p>Create ' + preview.changes.create.length + ' records and update ' + preview.changes.update.length + '. No approval or historical date is inferred beyond the facts entered above.</p>';
        dialog.querySelector("[data-preview-governance]").textContent = "Confirm and apply";
      } else {
        const response = await localFetch("/api/external-reviewer-governance", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ ...previewedPayload, confirmed: true })
        });
        if (!response.ok) throw new Error(await responseMessage(response));
        applyMutationState(await response.json());
        dialog.close();
        render();
      }
    } catch (requestError) {
      error.textContent = requestError.message;
    } finally {
      setButtonBusy(submit, false);
      submit.textContent = previewedPayload ? "Confirm and apply" : "Preview bundle";
      form.querySelectorAll("button,input,textarea").forEach((control) => { control.disabled = false; });
    }
  });
  form.elements.reviewerName.focus();
}

function openNextAuditCycleDialog(prior) {
  const priorEnd = coverageEnd(prior.coverage) || currentDate();
  const start = dateAfter(priorEnd);
  const end = start.slice(0, 4) + "-12-31";
  const dialog = document.createElement("dialog");
  dialog.className = "commit-dialog event-dialog";
  dialog.setAttribute("aria-labelledby", "audit-cycle-dialog-title");
  dialog.innerHTML = '<form><div class="dialog-head"><div><p class="kicker">Audit lifecycle</p><h2 id="audit-cycle-dialog-title">' + (prior.auditKind === "soc-2-type-1" ? "Start the Type 2 operating period" : "Start the next audit cycle") + '</h2></div><button type="button" class="icon-button" aria-label="Close">×</button></div><p>Carry forward the approved scope and control selections as a new planning record. FileGRC leaves report, evidence, delivery, and closure facts behind and requires review of every later change.</p><div class="form-grid"><label><span>Period start</span><input name="startsOn" type="date" required value="' + esc(start) + '"></label><label><span>Period end</span><input name="endsOn" type="date" required value="' + esc(end) + '"></label><label class="full"><span>Audit name <small>optional</small></span><input name="title" maxlength="200" placeholder="Next SOC 2 Type 2 audit"></label></div><div class="workflow-preview" role="status"></div><div class="dialog-error" role="alert"></div><div class="dialog-actions"><button type="button" class="button" data-event="cancel">Cancel</button><button type="submit" class="button primary" data-preview-cycle>Preview carry-forward</button></div></form>';
  document.body.append(dialog);
  dialog.showModal();
  const form = dialog.querySelector("form");
  dialog.querySelector(".icon-button").addEventListener("click", () => dialog.close());
  dialog.querySelector('[data-event="cancel"]').addEventListener("click", () => dialog.close());
  dialog.addEventListener("close", () => dialog.remove());
  let previewedPayload = null;
  form.addEventListener("input", () => {
    previewedPayload = null;
    dialog.querySelector(".workflow-preview").innerHTML = "";
    dialog.querySelector("[data-preview-cycle]").textContent = "Preview carry-forward";
  });
  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    if (!form.reportValidity()) return;
    const payload = {
      ...Object.fromEntries(new FormData(form).entries()),
      priorAuditId: prior.id
    };
    const error = dialog.querySelector(".dialog-error");
    error.textContent = "";
    form.querySelectorAll("button,input").forEach((control) => { control.disabled = true; });
    const submit = form.querySelector("[data-preview-cycle]");
    setButtonBusy(submit, true, previewedPayload ? "Creating…" : "Preparing preview…");
    try {
      if (!previewedPayload) {
        const response = await localFetch("/api/audit-cycle/preview", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(payload)
        });
        if (!response.ok) throw new Error(await responseMessage(response));
        const preview = await response.json();
        previewedPayload = payload;
        dialog.querySelector(".workflow-preview").innerHTML = '<strong>Review the carried-forward scope</strong><p>' + preview.audit.controlIds.length + ' controls, ' + preview.audit.systemIds.length + ' systems, and ' + preview.audit.requirementIds.length + ' requirements will start in Planning. The new record still requires scope, continuity, and source review.</p>';
        dialog.querySelector("[data-preview-cycle]").textContent = "Confirm and create";
      } else {
        const response = await localFetch("/api/audit-cycle", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ ...previewedPayload, confirmed: true })
        });
        if (!response.ok) throw new Error(await responseMessage(response));
        const result = await response.json();
        applyMutationState(result);
        dialog.close();
        history.replaceState(null, "", "#/resources/audit/" + encodeURIComponent(result.audit.id));
        render();
      }
    } catch (requestError) {
      error.textContent = requestError.message;
    } finally {
      setButtonBusy(submit, false);
      submit.textContent = previewedPayload ? "Confirm and create" : "Preview carry-forward";
      form.querySelectorAll("button,input").forEach((control) => { control.disabled = false; });
    }
  });
}

function controlApplicabilityPending(record) {
  if (["retired", "superseded"].includes(record.status)) return false;
  if (state.applicabilityReviewStatuses?.[record.id]) {
    return state.applicabilityReviewStatuses[record.id] !== "current";
  }
  if (!record.applicabilityReview) return true;
  const item = state.programReadiness?.stages?.find(({ id }) => id === "controls")?.items
    .find(({ resourceType, resourceId }) => resourceType === "control" && resourceId === record.id);
  return item?.checks?.applicability === false;
}

function applicabilityPending(record) {
  if (["retired", "superseded"].includes(record.status)) return false;
  if (state.applicabilityReviewStatuses?.[record.id]) {
    return state.applicabilityReviewStatuses[record.id] !== "current";
  }
  return record.type === "control" ? controlApplicabilityPending(record)
    : !record.applicabilityReview || record.type === "requirement" && record.applicability === "undetermined";
}

function openApplicabilityReviewDialog(type, entries) {
  const definition = state.model.resources[type];
  const reviewPoints = definition?.guidance?.reviewPoints || [];
  const people = resourcesOfType("person").filter(({ record }) => record.status === "active");
  const pending = entries.filter(({ record }) => applicabilityPending(record));
  const dialog = document.createElement("dialog");
  dialog.className = "commit-dialog applicability-dialog";
  dialog.setAttribute("aria-labelledby", "applicability-dialog-title");
  const constrainedCount = pending.filter((entry) => state.applicabilityConstraints?.[entry.record.id]).length;
  const rows = pending.map((entry) => {
    const constraint = state.applicabilityConstraints?.[entry.record.id];
    const decisions = constraint?.allowedDecisions || (type === "requirement"
      ? ["applicable", "not-applicable"]
      : ["applicable", "not-applicable", "externally-managed", "zero-population"]);
    const prior = type === "requirement" && modelSupports("program-scope")
      ? (activeProgram().requirementApplicability || []).find(({ requirementId }) => requirementId === entry.record.id)
      : entry.record.applicabilityReview;
    const selected = constraint?.requiredDecision || (state.applicabilityReviewStatuses?.[entry.record.id] === "stale" ? prior?.decision : "") || "";
    const rationale = constraint?.requiredDecision && constraint.requiredDecision !== prior?.decision
      ? constraint.defaultRationale || ""
      : state.applicabilityReviewStatuses?.[entry.record.id] === "stale"
        ? prior?.rationale || constraint?.defaultRationale || ""
        : constraint?.defaultRationale || "";
    const options = decisions.map((decision) => '<option value="' + esc(decision) + '" ' + (decision === selected ? "selected" : "") + '>' + esc(properCase(decision)) + '</option>').join("");
    const note = constraint ? '<small class="applicability-constraint">' + esc(constraint.message) + '</small>' : "";
    const stale = state.applicabilityReviewStatuses?.[entry.record.id] === "stale";
    return '<div class="applicability-row" data-review-id="' + esc(entry.record.id) + '"><div><strong>' + esc(entry.record.title) + '</strong><small>' + esc(entry.record.code || entry.record.id) + (stale ? '<small>Prior review is stale. Confirm this decision against the current scope.</small>' : '') + note + '</div><select name="decision"><option value="">Review later</option>' + options + '</select><input name="rationale" value="' + esc(rationale) + '" placeholder="Decision rationale"></div>';
  }).join("");
  const reviewChecks = reviewPoints.length
    ? '<section class="collection-review-checks"><strong>Before deciding</strong><ul>' + reviewPoints.map((point) => '<li>' + esc(point) + '</li>').join("") + '</ul></section>'
    : "";
  const baselineNote = constrainedCount
    ? '<p class="applicability-baseline-note"><strong>' + constrainedCount + ' required baseline ' + pluralize("criterion", constrainedCount) + '.</strong> FileGRC has prefilled the only decision compatible with the selected SOC 2 Security goal and a review rationale. Leave an item at Review later only when management is not ready to record it.</p>'
    : '<p>Record only decisions reviewed against the current service scope. Leave an item at Review later when management has not decided it.</p>';
  dialog.innerHTML = '<form><div class="dialog-head"><div><p class="kicker">Batch review</p><h2 id="applicability-dialog-title">' + (pending.some(({ record }) => state.applicabilityReviewStatuses?.[record.id] === "stale") ? 'Reconfirm' : 'Review') + ' ' + esc(definition.pluralTitle) + '</h2></div><button type="button" class="icon-button" aria-label="Close">×</button></div>' + baselineNote + reviewChecks + '<div class="form-grid review-context"><label><span>Reviewer</span><select name="reviewerId" required><option value="">Select</option>' + people.map(({ record }) => '<option value="' + esc(record.id) + '">' + esc(record.title) + '</option>').join("") + '</select></label><label><span>Reviewed on</span><input name="reviewedOn" type="date" required value="' + esc(currentDate()) + '"></label></div><div class="applicability-rows">' + (rows || empty("Every record already has a reviewed applicability decision.")) + '</div><div class="workflow-preview" role="status"></div><div class="dialog-error" role="alert"></div><div class="dialog-actions"><span class="save-status review-save-status" role="status" aria-live="polite"></span><button type="button" class="button" data-event="cancel">Cancel</button><button type="submit" class="button primary" data-preview-review ' + (pending.length ? "" : "disabled") + '>Preview decisions</button></div></form>';
  document.body.append(dialog);
  dialog.showModal();
  const form = dialog.querySelector("form");
  const saveStatus = dialog.querySelector(".review-save-status");
  const repositoryPrefetch = prefetchRepositoryForReview(saveStatus);
  dialog.querySelector(".icon-button").addEventListener("click", () => dialog.close());
  dialog.querySelector('[data-event="cancel"]').addEventListener("click", () => dialog.close());
  dialog.addEventListener("close", () => dialog.remove());
  let previewedPayload = null;
  form.addEventListener("input", () => {
    previewedPayload = null;
    dialog.querySelector(".workflow-preview").innerHTML = "";
    dialog.querySelector("[data-preview-review]").textContent = "Preview decisions";
  });
  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    if (!form.reportValidity()) return;
    const error = dialog.querySelector(".dialog-error");
    error.textContent = "";
    let missingRationale = false;
    const decisions = [...dialog.querySelectorAll("[data-review-id]")].flatMap((row) => {
      const decision = row.querySelector('[name="decision"]').value;
      if (!decision) return [];
      const rationale = row.querySelector('[name="rationale"]').value.trim();
      if (!rationale) missingRationale = true;
      return [{
        id: row.dataset.reviewId,
        decision,
        rationale
      }];
    });
    if (missingRationale) {
      error.textContent = "Add a rationale for every selected decision.";
      return;
    }
    if (!decisions.length) {
      error.textContent = "Select at least one decision.";
      return;
    }
    const decisionIds = new Set(decisions.map(({ id }) => id));
    const payload = {
      decisions,
      reviewedByIds: [form.elements.reviewerId.value],
      reviewedOn: form.elements.reviewedOn.value,
      expectedRevisions: Object.fromEntries([
        ...entries.filter((entry) => decisionIds.has(entry.record.id)).map((entry) => [entry.record.id, entry.revision]),
        ...(type === "requirement" && modelSupports("program-scope")
          ? state.resources.filter(({ record }) => record.id === activeProgram().id).map((entry) => [entry.record.id, entry.revision])
          : [])
      ])
    };
    form.querySelectorAll("button,input,select").forEach((control) => { control.disabled = true; });
    const submit = form.querySelector("[data-preview-review]");
    setButtonBusy(submit, true, previewedPayload ? "Saving…" : "Preparing preview…");
    try {
      if (!previewedPayload) {
        const response = await localFetch("/api/applicability-review/preview", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(payload)
        });
        if (!response.ok) throw new Error(await responseMessage(response));
        const preview = await response.json();
        previewedPayload = { ...payload, basis: preview.basis };
        dialog.querySelector(".workflow-preview").innerHTML = '<strong>Review before saving</strong><p>' + preview.reviewedIds.length + ' ' + pluralize("decision", preview.reviewedIds.length) + ' will be saved with the reviewer, review date, and current scope recorded automatically.</p>';
        dialog.querySelector("[data-preview-review]").textContent = "Confirm and save";
      } else {
        setLoadingContent(saveStatus, "Validating and saving…");
        const prefetch = await repositoryPrefetch;
        if (prefetch?.error) throw prefetch.error;
        const response = await localFetch("/api/applicability-review", {
          method: "POST",
          headers: { "content-type": "application/json", prefer: "respond-async" },
          body: JSON.stringify({ ...previewedPayload, confirmed: true, prefetchToken: prefetch?.token })
        });
        if (!response.ok) throw new Error(await responseMessage(response));
        setLoadingContent(saveStatus, "Saved locally. Refreshing page…");
        applyMutationState(await response.json());
        dialog.close();
        render();
      }
    } catch (requestError) {
      clearLoadingContent(saveStatus, "Not saved");
      error.textContent = requestError.message;
    } finally {
      setButtonBusy(submit, false);
      submit.textContent = previewedPayload ? "Confirm and save" : "Preview decisions";
      form.querySelectorAll("button,input,select").forEach((control) => { control.disabled = false; });
    }
  });
}

function renderAuditPacket(main, params = new URLSearchParams()) {
  const audits = resourcesOfType("audit").filter(({ record }) => (
    !state.selectedProgramId || !record.programId || record.programId === state.selectedProgramId
  ));
  const evidence = resourcesOfType("evidence");
  const filegrcRecordTypes = new Set((state.model.evidenceSourceFamilies || [])
    .filter((family) => family.filegrcManaged === true)
    .flatMap((family) => family.operationRecordTypes || []));
  const filegrcRecords = state.resources.filter(({ record }) => filegrcRecordTypes.has(record.type));
  const requestedAudit = params.get("auditId");
  const requestedEntry = audits.find(({ record }) => record.id === requestedAudit);
  const openEntry = audits.find(({ record }) => record.status !== "complete");
  const soleEntry = audits.length === 1 ? audits[0] : null;
  const selected = (requestedEntry || openEntry || soleEntry)?.record || null;
  const today = currentDate();
  const start = coverageStart(selected?.coverage) || today.slice(0, 4) + "-01-01";
  const end = coverageEnd(selected?.coverage) || today;
  const typeOne = selected?.auditKind === "soc-2-type-1";
  const draft = !state.git.clean || !selected;
  const preparation = state.auditPreparations?.[selected?.id || "none"] || state.auditPreparations?.none;
  const preflight = [
    ["Repository", state.git.available ? state.git.clean ? "Clean revision" : state.git.changes.length + " uncommitted" : "Git unavailable", "#/repository", state.git.clean ? "good" : "warn"],
    ["Engagement", selected ? selected.title : "No audit record", "#/resources/audit", selected ? "good" : "warn"],
    ["filegrc Evidence", filegrcRecords.length + " operating " + pluralize("record", filegrcRecords.length), "#/stage/run", "neutral"],
    ["Evidence Artifacts", evidence.length + " " + pluralize("record", evidence.length), "#/resources/evidence", evidence.length ? "good" : "neutral"],
    ["Policy work", queueState().counts.overdue ? queueState().counts.overdue + " overdue" : queueState().counts.blocked ? queueState().counts.blocked + " blocked" : queueState().counts.due ? queueState().counts.due + " due" : queueState().counts.proposed ? queueState().counts.proposed + " proposals" : "No work due", "#/stage/run", queueState().counts.overdue || queueState().counts.blocked ? "bad" : queueState().counts.due ? "warn" : queueState().counts.proposed ? "neutral" : "good"]
  ];
  const evidencePaths = '<section class="panel audit-evidence-paths"><div class="panel-head"><div><p class="kicker">Evidence workflow</p><h3>Review both evidence paths</h3><p>Use the formal audit date or period. Each selected control may need one or both paths.</p></div></div><div class="audit-evidence-path-grid"><a href="#/stage/run"><span class="step-label">filegrc Evidence</span><h4>Review operating records</h4><p>Confirm the applicable Step 4 records are complete and linked to their Controls.</p></a><a href="#/resources/evidence"><span class="step-label">Evidence Artifacts</span><h4>Review imported or referenced proof</h4><p>Confirm each artifact is fixed, substantively reviewed, and linked to its source Component and Controls. The collector may review it unless independence is specifically required.</p></a></div></section>';
  const screenshotField = '<button class="button" type="button" id="packet-choose-screenshots">Choose screenshots</button><label id="packet-screenshot-field" hidden><span>Screenshots in PDF <small>up to five</small></span><select name="screenshots" multiple size="4"></select></label>';
  const dateFields = typeOne
    ? '<label><span>As-of date</span><input type="date" name="start" required value="' + esc(start) + '"></label>'
    : '<label><span>Period start</span><input type="date" name="start" required value="' + esc(start) + '"></label><label><span>Period end</span><input type="date" name="end" required value="' + esc(end) + '"></label>';
  main.innerHTML = '<div class="page audit-packet-page"><div class="page-intro"><div><p class="kicker">Audit evidence and packet</p><h2>Prepare Fieldwork</h2><p>Review fieldwork readiness, then build the evidence packet for the agreed audit date or period.</p></div></div><section class="packet-preflight" aria-label="Packet readiness">' + preflight.map(([label, value, href, tone]) => '<a href="' + href + '"><span class="status-dot ' + tone + '"></span><span><small>' + esc(label) + '</small><strong>' + esc(value) + '</strong></span></a>').join("") + '</section>' + evidencePaths + renderAuditPreparation(preparation) + '<section class="panel packet-builder"><div class="panel-head"><div><p class="kicker">Evidence delivery</p><h3>' + (typeOne ? "Build the As-of Packet" : "Build the Period Packet") + '</h3></div></div><form id="packet-form">' + dateFields + '<label><span>Audit <small>required for delivery</small></span><select name="auditId"><option value="">Draft Without Audit Scope</option>' + audits.map(({ record }) => '<option value="' + esc(record.id) + '" ' + (record.id === selected?.id ? "selected" : "") + '>' + esc(record.title) + '</option>').join("") + '</select></label><label><span>Packet purpose</span><select name="purpose"><option value="fieldwork">Fieldwork</option><option value="closing">Closing archive</option></select></label><label><span>Export PDF</span><input type="checkbox" name="pdf"></label>' + screenshotField + '<button class="button primary" type="submit" ' + (state.readOnly ? "disabled" : "") + '>' + (draft ? "Generate draft" : "Generate packet") + '</button></form><p class="packet-note">' + (state.readOnly ? "Packet generation requires the local writable renderer or the CLI." : draft ? "Drafts expose coverage gaps now. Commit a clean revision and select an audit record before delivery." : "The packet is derived under .filegrc/ and bound to the selected audit and current Git revision. filegrc checks preparation and integrity; the engagement team determines evidence sufficiency.") + '</p><div class="dialog-error" role="alert"></div></section><div id="packet-results"></div></div>';
  main.querySelector('select[name="auditId"]').addEventListener("change", (event) => {
    const next = event.currentTarget.value;
    location.hash = "#/audit-packet" + (next ? "?auditId=" + encodeURIComponent(next) : "");
  });
  main.querySelector("#initialize-audit-work")?.addEventListener("click", async (event) => {
    const button = event.currentTarget;
    const error = main.querySelector(".audit-preparation-error");
    setButtonBusy(button, true, "Initializing…");
    error.textContent = "";
    try {
      const response = await localFetch("/api/audit-preparation", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ auditId: selected.id })
      });
      if (!response.ok) throw new Error(await responseMessage(response));
      applyMutationState(await response.json());
      render();
    } catch (caught) {
      error.textContent = caught.message;
      setButtonBusy(button, false);
    }
  });
  const packetForm = main.querySelector("#packet-form");
  const screenshotButton = main.querySelector("#packet-choose-screenshots");
  let screenshotLookup = 0;
  function resetScreenshots() {
    screenshotLookup++;
    packetForm.elements.screenshots.replaceChildren();
    main.querySelector("#packet-screenshot-field").hidden = true;
    setButtonBusy(screenshotButton, false);
  }
  for (const field of [packetForm.elements.start, packetForm.elements.end].filter(Boolean)) {
    field.addEventListener("change", resetScreenshots);
  }
  screenshotButton.addEventListener("click", async () => {
    if (!packetForm.reportValidity()) return;
    const current = ++screenshotLookup;
    const error = main.querySelector(".dialog-error");
    error.textContent = "";
    setButtonBusy(screenshotButton, true, "Finding screenshots…");
    try {
      const query = new URLSearchParams({
        screenshots: "true",
        start: packetForm.elements.start.value,
        end: packetForm.elements.end?.value || packetForm.elements.start.value,
        auditId: packetForm.elements.auditId.value,
        programId: state.selectedProgramId || ""
      });
      const response = await localFetch("/api/evidence-packet?" + query);
      if (!response.ok) throw new Error(await responseMessage(response));
      const screenshots = await response.json();
      if (current !== screenshotLookup) return;
      packetForm.elements.screenshots.replaceChildren(...screenshots.map(({ title, path }) =>
        new Option(title + " · " + path, path)));
      main.querySelector("#packet-screenshot-field").hidden = !screenshots.length;
      if (screenshots.length) packetForm.elements.pdf.checked = true;
      else error.textContent = "This packet has no PNG attachments.";
    } catch (caught) {
      if (current === screenshotLookup) error.textContent = caught.message;
    } finally {
      if (current === screenshotLookup) setButtonBusy(screenshotButton, false);
    }
  });
  main.querySelector("#packet-form").addEventListener("submit", async (event) => {
    event.preventDefault();
    const form = event.currentTarget;
    if (!form.reportValidity()) return;
    const button = form.querySelector('button[type="submit"]');
    const error = main.querySelector(".dialog-error");
    setButtonBusy(button, true, "Generating…");
    error.textContent = "";
    try {
      const response = await localFetch("/api/evidence-packet", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          start: form.elements.start.value,
          end: form.elements.end?.value || form.elements.start.value,
          auditId: form.elements.auditId.value || undefined,
          fieldwork: form.elements.purpose.value === "fieldwork",
          pdf: form.elements.pdf.checked,
          screenshotPaths: Array.from(form.elements.screenshots?.selectedOptions || [], ({ value }) => value),
          programId: state.selectedProgramId || undefined
        })
      });
      if (!response.ok) throw new Error(await responseMessage(response));
      latestPacketResult = await response.json();
      latestPacketState = state;
      const results = root.querySelector("#packet-results");
      if (results) renderPacketResults(results, latestPacketResult);
    } catch (caught) {
      error.textContent = caught.message;
    } finally {
      setButtonBusy(button, false);
      button.disabled = state.readOnly;
    }
  });
  if (latestPacketResult && latestPacketState === state && latestPacketResult.packet.audit?.id === selected?.id) {
    renderPacketResults(main.querySelector("#packet-results"), latestPacketResult);
  }
}

function renderAuditPreparation(preparation) {
  if (!preparation) return "";
  const setupButton = preparation.canInitialize && !state.readOnly
    ? '<button class="button primary" type="button" id="initialize-audit-work">Initialize audit work</button>'
    : "";
  const heading = preparation.audit ? preparation.audit.title : "No Audit Selected";
  const status = preparation.status === "management-ready" ? "Management work complete" : preparation.counts.action + " actions remaining";
  const stages = preparation.stages.map((stage) => {
    const items = stage.items.map((item) => {
      const href = workflowItemHref(item);
      const content = '<span class="preparation-status ' + esc(item.status) + '" aria-hidden="true">' + preparationStatusMark(item.status) + '</span><span><strong>' + esc(item.title) + '</strong><small>' + esc(item.message) + '</small></span>';
      return href ? '<a href="' + href + '">' + content + '</a>' : '<div>' + content + '</div>';
    }).join("");
    return '<details class="preparation-stage" ' + (stage.status === "action" ? "open" : "") + '><summary><span><strong>' + esc(stage.title) + '</strong><small>' + esc(stage.description) + '</small></span><b>' + (stage.counts.action ? stage.counts.action + " remaining" : stage.counts.later ? "Later in fieldwork" : stage.id === "auditor" ? "Auditor owned" : "Complete") + '</b></summary><div class="preparation-items">' + items + '</div></details>';
  }).join("");
  return '<section class="panel audit-preparation"><div class="panel-head"><div><p class="kicker">Management preparation</p><h3>' + esc(heading) + '</h3><p>' + esc(preparation.progress.complete + " of " + preparation.progress.total + " management items complete · " + status) + '</p></div>' + setupButton + '</div><div class="preparation-progress" aria-label="' + esc(preparation.progress.percent + "% complete") + '"><span style="width:' + preparation.progress.percent + '%"></span></div><p class="audit-preparation-note">Initialization creates engagement-specific management documents from the starter templates and, for Type 2, the standard population plan. It does not approve policies, mark controls implemented, or invent evidence.</p><div class="audit-preparation-error dialog-error" role="alert"></div><div class="preparation-stages">' + stages + '</div></section>';
}

function preparationStatusMark(status) {
  if (status === "complete") return "✓";
  if (status === "action") return "!";
  if (status === "later") return "◷";
  return "→";
}

function renderPacketResults(container, result) {
  const packet = result.packet;
  const ready = ["delivery-ready", "fieldwork-ready"].includes(packet.readiness.status);
  container.innerHTML = '<section class="metrics packet-metrics">' +
    metric("filegrc Evidence", packet.summary.filegrcRecords, packet.summary.records + " total packet records", "neutral") +
    metric("Obligations", packet.summary.obligationOccurrences, packet.summary.eventRuns + " event workflows", "neutral") +
    metric("Evidence Artifacts", packet.summary.evidence, packet.summary.policies + " policies · " + packet.summary.controls + " controls", "neutral") +
    metric("Review items", packet.summary.gaps, packet.summary.errors + " errors · " + packet.summary.warnings + " warnings", packet.summary.errors ? "bad" : packet.summary.warnings ? "warn" : "good") +
    '</section><section class="panel packet-output"><div class="panel-head"><div><p class="kicker">' + (ready ? "filegrc management checks passed" : "Draft packet") + '</p><h3>' + esc(result.output) + '</h3></div>' + (result.packetUrl ? '<a class="button primary" href="' + esc(result.packetUrl) + '" target="_blank" rel="noreferrer">Open index</a>' + (result.files.includes("packet.pdf") ? ' <a class="button" href="' + esc(result.packetUrl.replace(/index\.html$/, "packet.pdf")) + '" target="_blank" rel="noreferrer">Open PDF</a>' : "") : "") + '</div><p>The directory contains ' + result.files.length + ' files. ' + (ready ? "Verify the checksums, reconcile external deliveries, and let the engagement team confirm evidence sufficiency." : "Do not deliver it until every error is resolved and each warning has been reviewed.") + '</p></section>' +
    '<div class="dashboard-grid"><section class="panel span-2"><div class="panel-head"><h3>Coverage Gaps and Warnings</h3></div>' + (packet.gaps.length ? '<div class="packet-gaps">' + packet.gaps.map((gap) => '<div><span class="badge ' + (gap.severity === "error" ? "bad" : "warn") + '">' + esc(properCase(gap.severity)) + '</span><p>' + esc(gap.message) + '</p></div>').join("") + '</div>' : empty("No packet gaps were detected.")) + '</section><section class="panel"><div class="panel-head"><h3>Included filegrc Evidence</h3></div>' + (packet.filegrcRecords.length ? '<div class="packet-list">' + packet.filegrcRecords.slice(0, 12).map((item) => '<a href="#/resource/' + encodeURIComponent(item.type) + '/' + encodeURIComponent(item.id) + '"><strong>' + esc(item.title) + '</strong><small>' + esc(properCase(item.type)) + ' · ' + esc(item.primaryDate) + '</small></a>').join("") + '</div>' : empty("No filegrc Evidence matched.")) + '</section><section class="panel"><div class="panel-head"><h3>Included Evidence Artifacts</h3></div>' + (packet.evidence.length ? '<div class="packet-list">' + packet.evidence.slice(0, 12).map((item) => '<a href="#/resource/evidence/' + encodeURIComponent(item.id) + '"><strong>' + esc(item.title) + '</strong><small>' + esc(choiceLabel("evidence", "status", item.status)) + ' · ' + esc(properCase(item.artifactKind)) + '</small></a>').join("") + '</div>' : empty("No Evidence Artifacts matched.")) + '</section></div>';
}

function obligationPreview(items) {
  return items.length ? '<div class="obligation-preview">' + items.map((item) => '<a href="#/stage/run"><span class="status-dot ' + (["blocked", "overdue"].includes(item.status) ? "bad" : item.status === "due" ? "warn" : "neutral") + '"></span><span><strong>' + esc(item.title) + '</strong><small>' + esc(timingText(item)) + '</small></span></a>').join("") + '</div>' : empty("No open obligations.");
}

function distinctObligationPreviews(items, limit) {
  const seen = new Set();
  const result = [];
  for (const item of items) {
    const source = item.obligationId || item.actionItemId || item.key;
    if (seen.has(source)) continue;
    seen.add(source);
    result.push(item);
    if (result.length === limit) break;
  }
  return result;
}

function eventReminderPreview(triggers) {
  return triggers.length ? '<div class="event-reminder-preview">' + triggers.map((trigger) => {
    const proposed = trigger.programStatus === "proposed";
    const href = proposed ? "#/stage/run?section=events" : "#/stage/run?event=" + encodeURIComponent(trigger.eventType);
    return '<a href="' + href + '"><strong>' + esc(policyEventName(trigger.eventType)) + '</strong><small>' + trigger.steps.length + (proposed ? ' proposed actions' : ' required actions') + '</small></a>';
  }).join("") + '</div>' : empty("No event reminders configured.");
}

function windowText(item) {
  if (item.status === "waiting") return "Recorded work window: " + formatCalendarDate(item.dueWindowStart) + " through " + formatCalendarDate(item.dueWindowEnd) + ".";
  if (item.dueWindowEndAt) {
    return formatLocalDateTime(item.dueWindowStartAt) + " through " + formatLocalDateTime(item.dueWindowEndAt) + ". Overdue after that cutoff.";
  }
  return item.dueWindowEnd
    ? formatCalendarDate(item.dueWindowStart) + " through " + formatCalendarDate(item.dueWindowEnd) + ". Overdue " + formatCalendarDate(item.overdueOn) + "."
    : "Deadline unavailable; review the source obligation.";
}

function timingText(item) {
  if (item.kind === "source-deadline") return (item.status === "overdue" ? "Overdue · " : item.status === "blocked" ? "Blocked · " : "Due ") + item.dueOn;
  if (item.status === "waiting") return item.awaitingPeriodEnd ? "Awaiting period end" : "Awaiting population cutoff";
  if (item.canceledAction) return "Action canceled; resolve or cancel the event";
  if (item.missingCompletion) return "Link required completion proof";
  if (item.status === "blocked") return item.blockingReason || "Blocked";
  if (item.status === "proposed") return "Starter proposal";
  if (item.status === "overdue" && Number.isInteger(item.hoursOverdue)) {
    return item.hoursOverdue === 0 ? "Overdue less than 1 hour" : item.hoursOverdue + " hour" + (item.hoursOverdue === 1 ? "" : "s") + " overdue";
  }
  if (item.status === "overdue") return item.daysOverdue === 0 ? "Overdue today" : item.daysOverdue + " day" + (item.daysOverdue === 1 ? "" : "s") + " overdue";
  if (item.status === "due" && Number.isInteger(item.hoursUntilOverdue)) {
    return item.hoursUntilOverdue === 0 ? "Cutoff now" : item.hoursUntilOverdue + " hour" + (item.hoursUntilOverdue === 1 ? "" : "s") + " until overdue";
  }
  if (item.status === "due") return item.overdueOn ? item.daysUntilOverdue + " day" + (item.daysUntilOverdue === 1 ? "" : "s") + " until overdue" : "Due now";
  if (item.status === "upcoming" && Number.isInteger(item.hoursUntilStart)) {
    return "Opens in " + item.hoursUntilStart + " hour" + (item.hoursUntilStart === 1 ? "" : "s");
  }
  if (item.status === "upcoming") return "Opens in " + item.daysUntilStart + " day" + (item.daysUntilStart === 1 ? "" : "s");
  return "Complete";
}

function relativeEventWindow(window) {
  if (!Number.isInteger(window?.dueAfter)) return "Deadline not configured";
  const unit = window.precision === "timestamp" ? "hour" : "day";
  return window.dueAfter === 0
    ? (window.precision === "timestamp" ? "Due at the event time" : "Due on the event date")
    : "Due within " + window.dueAfter + " " + unit + (window.dueAfter === 1 ? "" : "s");
}

function eventStepSummary(step) {
  const owners = (step.ownerIds || []).map((id) => state.resources.find(({ record }) => record.id === id)?.record.title || id);
  const proof = (step.completionResourceTypes || []).map(humanize);
  return [
    relativeEventWindow(step.window),
    owners.length ? "Owner: " + owners.join(", ") : "",
    proof.length ? "Proof: " + proof.join(" or ") : ""
  ].filter(Boolean).join(" · ");
}

function renderList(main, type, params = new URLSearchParams()) {
  const definition = state.model.resources[type];
  if (!definition) return renderNotFound(main);
  const listStage = READINESS_STAGES.find(({ id }) => id === params.get("stage")) || readinessStageForType(type);
  const documentScope = type === "document" ? params.get("documentScope") : null;
  const listTitle = type === "document" ? documentListTitle(params) : definition.pluralTitle;
  const entries = resourcesOfType(type).filter(({ record }) => (
    !documentScope || (documentScope === "audit") === auditSpecificDocument(record)
  ));
  const detailContext = params.get("stage")
    ? "?stage=" + encodeURIComponent(params.get("stage")) + (documentScope ? "&documentScope=" + encodeURIComponent(documentScope) : "")
    : "";
  const requestedPage = Number(params.get("page"));
  let pageNumber = Number.isInteger(requestedPage) && requestedPage > 0 ? requestedPage : 1;
  const fields = [...new Set([
    "title",
    ...(definition.listFields || []),
    ...(type === "obligation" ? ["$workQueueStatus"] : [])
  ])].filter((name) => name !== "title");
  const modelFields = { ...state.model.commonFields, ...definition.fields };
  const filters = Object.entries(modelFields).filter(([, field]) => field.filter).map(([name, field]) => {
    const observed = entries.flatMap(({ record }) => Array.isArray(record[name]) ? record[name] : [record[name]]).filter((value) => ["string", "number", "boolean"].includes(typeof value)).map(String);
    const values = [...new Set(observed)].sort();
    return { name, label: field.label || humanize(name), values };
  }).filter(({ values }) => values.length > 1);
  const createButton = !state.readOnly && !definition.singleton && !collectionNeedsFirstRecord(type) && resourceCreationAllowed(type) ? '<button class="button primary" id="new-resource">New ' + esc(definition.title.toLowerCase()) + '</button>' : "";
  const hasPendingApplicability = entries.some(({ record }) => applicabilityPending(record));
  const hasStaleApplicability = entries.some(({ record }) => state.applicabilityReviewStatuses?.[record.id] === "stale");
  const applicabilityButton = !state.readOnly
    && ["requirement", "control", "commitment", "complementary-control"].includes(type)
    && hasPendingApplicability
    ? '<button class="button" id="review-applicability">' + (hasStaleApplicability ? 'Reconfirm applicability' : 'Review applicability') + '</button>'
    : "";
  const guideTrigger = '<button class="guide-trigger" id="resource-guide-trigger" type="button" aria-label="About ' + esc(definition.pluralTitle) + '" aria-haspopup="dialog" aria-controls="resource-guide" aria-expanded="false"><svg viewBox="0 0 20 20" aria-hidden="true"><circle cx="10" cy="10" r="8"></circle><path d="M7.8 7.5a2.4 2.4 0 1 1 3.25 2.25c-.7.31-1.05.72-1.05 1.5v.25M10 14.5v.1"></path></svg></button>';
  const listTools = '<div class="list-tools list-header-tools"><label><span class="sr-only">Filter list</span><input id="list-search" type="search" placeholder="Filter ' + esc(definition.pluralTitle.toLowerCase()) + '"></label>' +
    filters.map(({ name, label, values }) => '<select class="field-filter" data-field="' + esc(name) + '" aria-label="Filter by ' + esc(label.toLowerCase()) + '"><option value="">Any ' + esc(properCase(label)) + '</option>' + values.map((value) => '<option value="' + esc(value) + '">' + esc(filterOptionLabel(value, type, name)) + '</option>').join("") + '</select>').join("") + '<span id="result-count" aria-live="polite">' + entries.length + ' records</span>' + applicabilityButton + createButton + '</div>';
  const relatedGuidance = type === "document" && documentScope === "audit"
    ? listStage?.sections.flatMap((section) => section.relatedLinks || []).find((link) => link.type === "document" && link.instructions)
    : null;
  const pageSummary = relatedGuidance?.summary || STAGE_PAGE_SUMMARIES[type] || definition.description;
  main.innerHTML = '<div class="page"><div class="page-intro"><div><p class="kicker">' + esc(listStage?.title || groupTitle(definition.group)) + '</p><div class="page-title-line"><h2>' + esc(titleCase(listTitle)) + '</h2>' + guideTrigger + '</div><p>' + esc(pageSummary) + '</p></div>' + listTools + '</div>' + resourceGuide(type, relatedGuidance) +
    collectionReviewPanel(type) +
    (type === "control" ? workflowGuidance({ type, title: "Next steps" }) : "") +
    '<section class="record-table-wrap"><table class="record-table"><thead><tr><th>' + esc(fieldLabel(type, "title")) + '</th>' + fields.map((name) => '<th>' + esc(fieldLabel(type, name)) + '</th>').join("") + '<th>Next action</th><th>Git file</th></tr></thead><tbody id="record-rows"></tbody></table></section>' +
    '<nav class="pagination list-pagination" aria-label="' + esc(definition.pluralTitle) + ' pages" hidden><button class="button" type="button" data-page="previous">Previous</button><span class="page-status" aria-live="polite"></span><button class="button" type="button" data-page="next">Next</button></nav></div>';
  resourceGuideCleanup = setupResourceGuide(main);
  const pagination = main.querySelector(".list-pagination");
  const pageStatus = pagination.querySelector(".page-status");
  const previous = pagination.querySelector('[data-page="previous"]');
  const next = pagination.querySelector('[data-page="next"]');
  const renderRows = () => {
    const query = main.querySelector("#list-search").value.toLowerCase();
    const selections = [...main.querySelectorAll(".field-filter")].filter((select) => select.value).map((select) => [select.dataset.field, select.value]);
    const filtered = entries.filter((entry) => (!query || entrySearchText(entry).includes(query)) && selections.every(([field, expected]) => Array.isArray(entry.record[field]) ? entry.record[field].map(String).includes(expected) : String(entry.record[field] ?? "") === expected));
    const totalPages = Math.max(1, Math.ceil(filtered.length / LIST_PAGE_SIZE));
    pageNumber = Math.min(pageNumber, totalPages);
    const start = (pageNumber - 1) * LIST_PAGE_SIZE;
    const visible = filtered.slice(start, start + LIST_PAGE_SIZE);
    main.querySelector("#result-count").textContent = filtered.length + (filtered.length === 1 ? " record" : " records");
    main.querySelector("#record-rows").innerHTML = filtered.length ? visible.map((entry) => '<tr><td data-label="' + esc(fieldLabel(type, "title")) + '" data-primary-field><a class="record-title" href="#/resource/' + encodeURIComponent(type) + '/' + encodeURIComponent(entry.record.id) + detailContext + '">' + esc(entry.record.title) + '</a></td>' + fields.map((name) => '<td data-label="' + esc(fieldLabel(type, name)) + '">' + (name === "$workQueueStatus" ? obligationWorkQueueStatus(entry.record) : formatValue(name === "status" ? type === "control" ? controlLaunchState(entry.record.id) || displayStatus(entry.record) : displayStatus(entry.record) : entry.record[name], name, type, true)) + '</td>').join("") + '<td data-label="Next action">' + recordWorkflowCell(type, entry) + '</td><td data-label="Git file"><code>' + esc(entry.relativePath.replace(/^data\//, "")) + '</code></td></tr>').join("") : '<tr><td colspan="' + (fields.length + 3) + '">' + empty(entries.length ? "No records match this filter." : collectionEmptyState(type, definition)) + '</td></tr>';
    pagination.hidden = totalPages === 1;
    previous.disabled = pageNumber === 1;
    next.disabled = pageNumber === totalPages;
    const firstVisible = filtered.length ? start + 1 : 0;
    const lastVisible = Math.min(start + LIST_PAGE_SIZE, filtered.length);
    pageStatus.textContent = "Page " + pageNumber + " of " + totalPages + " · " + firstVisible + "–" + lastVisible + " of " + filtered.length;
  };
  main.querySelector("#list-search").value = params.get("q") || "";
  main.querySelectorAll(".field-filter").forEach((select) => { select.value = params.get(select.dataset.field) || ""; });
  const syncRoute = (mode = "replace") => {
    const next = new URLSearchParams();
    if (params.get("stage")) next.set("stage", params.get("stage"));
    if (documentScope) next.set("documentScope", documentScope);
    if (parseRoute().params.get("review-collection") === "1") next.set("review-collection", "1");
    const query = main.querySelector("#list-search").value.trim();
    if (query) next.set("q", query);
    main.querySelectorAll(".field-filter").forEach((select) => { if (select.value) next.set(select.dataset.field, select.value); });
    if (pageNumber > 1) next.set("page", String(pageNumber));
    history[mode + "State"](null, "", "#/resources/" + encodeURIComponent(type) + (next.size ? "?" + next : ""));
  };
  const updateFilters = () => {
    pageNumber = 1;
    renderRows();
    syncRoute();
  };
  main.querySelector("#list-search").addEventListener("input", updateFilters);
  main.querySelectorAll(".field-filter").forEach((select) => select.addEventListener("change", updateFilters));
  previous.addEventListener("click", () => {
    pageNumber -= 1;
    renderRows();
    syncRoute("push");
    root.querySelector(".workspace").scrollTo({ top: 0 });
  });
  next.addEventListener("click", () => {
    pageNumber += 1;
    renderRows();
    syncRoute("push");
    root.querySelector(".workspace").scrollTo({ top: 0 });
  });
  renderRows();
  syncRoute();
  main.querySelector("#new-resource")?.addEventListener("click", () => openEditor(type));
  main.querySelector("#record-rows").addEventListener("click", (event) => {
    if (event.target.closest("[data-load-workflow]")) loadStateSection("workflow");
  });
  main.querySelector("#review-applicability")?.addEventListener("click", () => openApplicabilityReviewDialog(type, entries));
  main.querySelector("[data-review-collection]")?.addEventListener("click", () => openCollectionReviewDialog(type));
  if (params.get("new") === "1" && !state.readOnly && !definition.singleton && resourceCreationAllowed(type)) {
    const relationshipSeed = params.getAll("sourceResourceId").length
      ? { sourceResourceIds: params.getAll("sourceResourceId") }
      : {};
    const seed = type === "retention-schedule-item" ? {
      ...(params.get("title") ? { title: params.get("title") } : {}),
      ...(params.get("informationTypeId") ? { informationTypeIds: [params.get("informationTypeId")] } : {}),
      ...(params.getAll("scopeResourceId").length ? { scopeResourceIds: params.getAll("scopeResourceId") } : {}),
      ...(params.get("scheduleDocumentId") ? { scheduleDocumentId: params.get("scheduleDocumentId") } : {})
    } : type === "document" ? {
      ...(params.get("title") ? { title: params.get("title") } : {}),
      ...(params.get("documentKind") ? { documentKind: params.get("documentKind") } : {}),
      ...(documentScope ? { workflowScope: documentScope } : {}),
      ...(params.get("programRole") ? { programRole: params.get("programRole") } : {}),
      ...relationshipSeed
    } : {
      ...(params.get("title") ? { title: params.get("title") } : {}),
      ...relationshipSeed
    };
    queueMicrotask(() => openEditor(type, null, { seed }));
  }
  if (params.get("review") === "1" && !state.readOnly) {
    queueMicrotask(() => main.querySelector("#review-applicability")?.click());
  }
  if (params.get("review-collection") === "1" && !state.readOnly) {
    queueMicrotask(() => openLinkedCollectionReview(type));
  }
}

function auditSpecificDocument(record) {
  if (record.type !== "document") return false;
  if (modelSupports("document-workflow-scope")) return record.workflowScope === "engagement";
  const kinds = new Set([
    ...(state.model.auditReadiness?.managementDocuments || []).map(({ kind }) => kind),
    "soc2-engagement-terms"
  ]);
  return kinds.has(record.documentKind);
}

function documentListTitle(params = new URLSearchParams()) {
  if (params.get("documentScope") === "audit") return "Audit Documents";
  if (params.get("documentScope") === "program") return "Program Documents";
  return "Documents";
}

function renderDetail(main, type, id, params = new URLSearchParams()) {
  const entry = resourcesOfType(type).find(({ record }) => record.id === id);
  const definition = state.model.resources[type];
  if (!entry || !definition) return renderNotFound(main);
  const scheduleContext = params.get("stage") === "policies" && (
    type === "retention-schedule-item"
    || type === "document" && entry.record.documentKind === "schedule" && entry.record.workflowScope !== "engagement"
  );
  const policiesContext = params.get("stage") === "policies" && (
    type === "policy"
    || type === "training"
    || type === "document" && !auditSpecificDocument(entry.record) && entry.record.documentKind !== "schedule"
  );
  const collectionHref = scheduleContext ? "#/retention-schedule" : policiesContext ? "#/policies" : "#/resources/" + encodeURIComponent(type);
  const collectionLabel = scheduleContext ? "Data Retention Schedule" : policiesContext ? "Policies" : titleCase(definition.pluralTitle);
  if (entry.detailsLoaded === false) {
    main.innerHTML = '<div class="page"><div class="detail-head"><div><div class="breadcrumbs header-breadcrumbs"><a href="' + collectionHref + '">' + esc(collectionLabel) + '</a><span>/</span><span>' + esc(entry.record.title) + '</span></div><h2>' + esc(titleCase(entry.record.title)) + '</h2></div></div><section class="panel detail-loading is-loading" role="status" aria-live="polite" aria-busy="true">' + loadingIndicator("Loading record…") + '</section></div>';
    loadResourceDetail(type, id);
    return;
  }
  if (entry.historyLoaded === false) loadResourceHistory(type, id);
  const fields = { ...state.model.commonFields, ...definition.fields };
  const withdrawnRuleLocked = type === "obligation-rule" && entry.record.status === "withdrawn";
  const recordLocked = withdrawnRuleLocked || ["control-coverage-review", "approval-change-assessment"].includes(type) && ["active", "retired"].includes(entry.record.status);
  const recordContent = recordContentDefinition(type);
  const narrative = recordNarrative(entry.record, fields);
  const narrativeNames = new Set(narrative.map(([name]) => name));
  const visible = Object.entries(entry.record).filter(([name]) => (
    !["id", "type", "title", "extensions"].includes(name)
    && name !== "periodImpactReview"
    && !(type === "control-coverage-review" && ["sourceCommit", "sourceRevisions", "proofRevisions"].includes(name))
    && !fields[name]?.content
    && !narrativeNames.has(name)
  ));
  if (type === "program" && !Object.hasOwn(entry.record, "requirementApplicability")) {
    visible.push(["requirementApplicability", []]);
  }
  const content = Object.entries(entry.content);
  const narrativeContent = narrative.length
    ? '<div class="content-label"><span>Record</span></div><div class="record-prose">' + narrative.map(([name, value]) => '<section><h3>' + esc(titleCase(fields[name]?.label || humanize(name))) + '</h3><p>' + esc(value) + '</p></section>').join("") + '</div>'
    : "";
  const markdownContent = content.map(([name, item]) => '<article class="markdown"><div class="content-label"><span>' + esc(fieldLabel(type, name)) + ' · ' + esc(item.path) + '</span>' + (entry.pdfExport && !document.getElementById("filegrc-data") ? '<button class="text-button" type="button" data-download-pdf="' + esc(name) + '">Download PDF</button>' : "") + (!state.readOnly && !recordLocked ? '<button class="text-button" data-edit-content="' + esc(name) + '">Edit Markdown</button>' : "") + '</div>' + item.html + '</article>').join("");
  const addRecordContent = recordContent && !entry.content[recordContent.slot] && !state.readOnly && !recordLocked
    ? '<div class="record-content-action"><button class="button" type="button" id="add-record-content">Add Record Markdown</button></div>'
    : "";
  const hasRecordBody = Boolean(narrativeContent || markdownContent);
  const addRecordContentAction = !hasRecordBody && addRecordContent
    ? '<button class="button" type="button" id="add-record-content">Add Record Markdown</button>'
    : "";
  const issueActions = state.readOnly
    ? ""
    : (FINDING_SOURCE_TYPES.has(type) ? '<button class="button" type="button" data-record-finding>Record finding</button>' : "")
      + (ACTION_ITEM_SOURCE_TYPES.has(type) ? '<button class="button" type="button" data-add-action-item>Add task</button>' : "");
  const lifecycleActions = state.readOnly
    ? ""
    : type === "action-item" && !["done", "canceled"].includes(entry.record.status) && entry.record.obligationId
      ? '<button class="button primary" type="button" data-complete-action-detail>Complete task</button>'
      : type === "obligation-event" && entry.record.status !== "complete"
        ? '<button class="button primary" type="button" data-complete-event>Complete event</button>'
        : "";
  const governanceActions = !state.readOnly
    && type === "appointment"
    && entry.record.appointmentKind === "independent-policy-reviewer"
    && entry.record.status === "planned"
    ? '<button class="button" type="button" data-external-reviewer-governance>Use external reviewer</button>'
    : "";
  const auditCycleAction = !state.readOnly
    && type === "audit"
    && entry.record.status === "complete"
    ? '<button class="button primary" type="button" data-next-audit-cycle>' + (entry.record.auditKind === "soc-2-type-1" ? "Start Type 2 period" : "Start next cycle") + '</button>'
    : "";
  const auditPopulationCorrectionAction = !state.readOnly
    && type === "audit-population"
    && ["reconciled", "not-applicable"].includes(entry.record.status)
    ? '<button class="button" type="button" data-correct-audit-population>Correct population</button>'
    : "";
  const reportingRouteSetActions = !state.readOnly && type === "reporting-route-set"
    ? entry.record.status === "draft"
      ? '<button class="button primary" type="button" data-propose-route-set>' + (state.repository?.mode === "trunk" && !state.repository?.developmentOverride ? "Commit proposal" : "Propose (commit required)") + '</button>'
      : entry.record.status === "proposed"
        ? '<button class="button primary" type="button" data-approve-route-set ' + (!state.git.clean || !state.git.commit ? 'disabled title="Commit the proposal before approval"' : "") + '>' + (state.repository?.mode === "trunk" && !state.repository?.developmentOverride ? "Approve and commit" : "Approve (commit required)") + '</button>'
        : entry.record.status === "approved"
          ? '<button class="button" type="button" data-cancel-route-set>Cancel route set</button>'
          : ""
    : "";
  const amendmentTarget = type === "reporting-route-set" && entry.record.status === "proposed" && entry.record.predecessorId
    ? state.resources.find(({ record }) => record.id === entry.record.predecessorId && record.status === "approved") : entry;
  const amendmentAllowed = !state.readOnly && amendmentTarget && Object.values(state.model.nonmaterialAmendments || {}).some((rule) => rule.resourceTypes.includes(amendmentTarget.record.type))
    && (type !== "reporting-route-set" || ["approved", "proposed"].includes(entry.record.status));
  const retentionApplicationAction = !state.readOnly && type === "retention-schedule-item" && entry.record.status === "active" && state.model.resources["retention-application"] ? '<button class="button" type="button" data-apply-retention-rule>Apply approved rule</button>' : "";
  const approvalChangeAction = !state.readOnly && type === "collection-review" && entry.record.resourceType === "obligation" && entry.record.status === "active" && state.model.resources["approval-change-assessment"]
    ? '<button class="button" type="button" data-assess-approval-change>Assess owner schedule change</button>' : "";
  const coverageReviewAction = !state.readOnly && ["control", "control-coverage-review"].includes(type) && state.model.resources["control-coverage-review"]
    ? '<button class="button" type="button" data-review-control-coverage>' + (type === "control" ? "Review historical coverage" : "Record coverage correction") + '</button>' : "";
  const periodImpactAction = !state.readOnly && (entry.workflow?.findings || state.workflow?.findings)?.some(finding => finding.key === "period.change." + type + "." + entry.record.id && finding.state === "ready")
    ? '<button class="button" type="button" data-review-period-impact>Review period impact</button>' : "";
  const ruleWithdrawalAction = !state.readOnly && type === "obligation-rule"
    && fields.status.values.includes("withdrawn") && ["proposed", "approved"].includes(entry.record.status)
    && !entry.record.effectiveAt && !entry.record.retiredOn
    && !state.resources.some(({ record }) => record.activeRuleId === entry.record.id || record.type === "obligation-occurrence" && record.ruleId === entry.record.id)
    ? '<button class="button" type="button" data-withdraw-obligation-rule>Withdraw rule</button>' : "";
  const ruleActivationAction = !state.readOnly && type === "obligation-rule" && ["proposed", "approved"].includes(entry.record.status)
    && !entry.record.effectiveAt && !entry.record.retiredOn
    ? '<button class="button primary" type="button" data-review-obligation-rule>Review and activate schedule</button>' : "";
  const ruleCorrectionAction = !state.readOnly && type === "obligation-rule" && entry.record.status === "active" && entry.record.selector && entry.record.completionCoverage !== "whole-period" ? '<button class="button" type="button" data-correct-obligation-rule>Correct snapshot cutoff</button>' : "";
  const impactReview = entry.record.periodImpactReview;
  const periodImpactPanel = impactReview ? '<section class="panel nonmaterial-current-panel"><div class="panel-head"><h3>Period impact decision</h3></div><dl class="metadata"><div><dt>Reviewed on</dt><dd>' + esc(impactReview.reviewedOn) + '</dd></div><div><dt>Effective on</dt><dd>' + esc(impactReview.effectiveOn) + '</dd></div><div><dt>Reviewed by</dt><dd>' + (impactReview.reviewedByIds || []).map(id => esc(referenceTitle(id))).join(', ') + '</dd></div><div><dt>Conclusion</dt><dd>' + esc(humanize(impactReview.conclusion)) + '</dd></div></dl><p>' + esc(impactReview.rationale) + '</p></section>' : "";
  const ruleWithdrawalPanel = withdrawnRuleLocked && entry.record.withdrawnOn
    ? '<section class="panel nonmaterial-current-panel"><div class="panel-head"><h3>Withdrawal decision</h3></div><p>This rule never took effect. Its proposal and any prior approval remain in the program history.</p><dl class="metadata"><div><dt>Withdrawn on</dt><dd>' + esc(entry.record.withdrawnOn) + '</dd></div><div><dt>Decision made by</dt><dd>' + (entry.record.withdrawnByIds || []).map((id) => esc(state.resources.find(({ record }) => record.id === id)?.record.title || id)).join(', ') + '</dd></div><div><dt>Reason</dt><dd>' + esc(entry.record.withdrawalReason) + '</dd></div></dl></section>' : "";
  const amendmentAction = amendmentAllowed ? '<button class="button" type="button" data-amend-nonmaterial>Nonmaterial amendment</button>' : "";
  const amendmentView = entry.nonmaterialView;
  const amendmentPanel = amendmentView?.amendmentIds.length ? '<section class="panel nonmaterial-current-panel"><div class="panel-head"><h3>Current administrative details</h3></div><p>The source record and any original approval remain unchanged. These are owner-authorized administrative corrections.</p><dl class="metadata">' + (type === "reporting-route-set" ? ["primaryLane", "alternateLane"].filter((name) => amendmentView.record[name]).map((name) => '<div><dt>' + (name === "primaryLane" ? "Normal channel" : "Fallback channel") + '</dt><dd>' + esc(amendmentView.record[name].destination) + '</dd></div>').join("") : '<div><dt>Current label</dt><dd>' + esc(amendmentView.record.title) + '</dd></div>') + '</dl><p>' + amendmentView.amendmentIds.map((id) => '<a href="#/resource/nonmaterial-amendment/' + encodeURIComponent(id) + '">' + esc(state.resources.find(({ record }) => record.id === id)?.record.title || id) + '</a>').join(" · ") + '</p></section>' : "";
  const routeSetLocked = type === "reporting-route-set" && entry.record.status !== "draft";
  const detailMain = hasRecordBody
    ? '<section class="panel detail-main">' + narrativeContent + markdownContent + addRecordContent + '</section>'
    : "";
  const attachmentPanel = type === "evidence" ? evidenceAttachmentPanel(entry) : "";
  const hasStructuredMetadata = visible.some(([name, value]) => Array.isArray(value) && value.length && fields[name]?.items === "object");
  const recordFieldsPanel = visible.length
    ? '<section class="panel detail-support-panel detail-metadata-panel' + (hasStructuredMetadata ? ' detail-metadata-wide' : '') + '"><div class="panel-head"><h3>' + (entry.nonmaterialView?.amendmentIds.length ? "Originally recorded details" : "Record details") + '</h3></div><dl class="metadata">' + visible.map(([name, value]) => '<div><dt>' + esc(fields[name]?.label || humanize(name)) + '</dt><dd>' + formatValue(name === "status" ? displayStatus(entry.record) : value, name, type, false, entry.record) + '</dd></div>').join("") + '</dl></section>'
    : "";
  const supportPanels = renderDetailSupport({
    hasRecordBody,
    workflowPanel: workflowGuidance({ type, id, title: "Next steps", workflow: entry.workflow }) || recordCompletionState(entry.record),
    metadataPanel: hasStructuredMetadata ? "" : recordFieldsPanel,
    attachmentPanel
  });
  const mayDelete = !state.readOnly && !routeSetLocked && !recordLocked && !definition.singleton;
  const applicabilityStatus = state.applicabilityReviewStatuses?.[entry.record.id];
  const applicabilityAction = !state.readOnly && ["requirement", "control", "commitment", "complementary-control"].includes(type)
    && ["stale", "missing"].includes(applicabilityStatus)
    ? '<a class="button" href="#/resources/' + encodeURIComponent(type) + '?review=1">' + (applicabilityStatus === "stale" ? "Reconfirm" : "Review") + ' applicability</a>'
    : "";
  const recordMenu = '<details class="record-overflow"><summary aria-label="More record actions" title="More record actions"><svg viewBox="0 0 18 4" aria-hidden="true"><circle cx="2" cy="2" r="2"></circle><circle cx="9" cy="2" r="2"></circle><circle cx="16" cy="2" r="2"></circle></svg></summary><div class="record-overflow-menu" aria-label="Record actions"><button type="button" data-record-modal="info">Record info</button><button type="button" data-record-modal="connections">Connections</button><button type="button" data-record-modal="history"' + (entry.historyLoaded === false ? ' disabled' : '') + '>File history' + (entry.historyLoaded === false ? ' (loading)' : '') + '</button>' + (mayDelete ? '<div class="record-overflow-separator"></div><button class="danger-text" type="button" data-delete-resource>Delete record</button>' : '') + '</div></details>';
  main.innerHTML = '<div class="page"><div class="detail-head"><div><div class="breadcrumbs header-breadcrumbs"><a href="' + collectionHref + '">' + esc(collectionLabel) + '</a><span>/</span><span>' + esc(entry.record.title) + '</span></div><h2>' + esc(titleCase(entry.nonmaterialView?.record.title || entry.record.title)) + '</h2></div><div class="actions">' + reportingRouteSetActions + periodImpactAction + ruleActivationAction + ruleWithdrawalAction + ruleCorrectionAction + amendmentAction + retentionApplicationAction + coverageReviewAction + approvalChangeAction + auditCycleAction + auditPopulationCorrectionAction + (type === "audit" ? '<a class="button primary" href="#/audit-packet?auditId=' + encodeURIComponent(entry.record.id) + '">Audit Evidence &amp; Packet</a>' : "") + governanceActions + lifecycleActions + issueActions + applicabilityAction + addRecordContentAction + (!state.readOnly && !routeSetLocked && !recordLocked ? '<button class="button" id="edit-resource">Edit</button>' : "") + recordMenu + '</div></div>' + amendmentPanel + periodImpactPanel + ruleWithdrawalPanel + '<div class="detail-grid ' + (hasRecordBody ? "" : "detail-grid-structured") + (type === "control" ? " detail-control" : "") + '">' + detailMain + supportPanels + (hasStructuredMetadata ? recordFieldsPanel : "") + '</div></div>';
  main.querySelectorAll("[data-completion-requirements]").forEach((button) => button.addEventListener("click", () => openCompletionRequirementsDialog(button.dataset.completionRequirements)));
  main.querySelector("[data-review-period-impact]")?.addEventListener("click", () => openPeriodImpactReview(entry.record.id));
  main.querySelector("[data-assess-approval-change]")?.addEventListener("click", async () => {
    try {
      const scaffold = await fetchJson("/api/approval-change-assessments/scaffold", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ approvalId: entry.record.id }) });
      openEditor("approval-change-assessment", null, { seed: scaffold.record, approvalChangeAssessment: true, saveLabel: "Preview owner assessment", description: scaffold.instructions });
    } catch (error) { showError(error.message); }
  });
  main.querySelector("[data-review-control-coverage]")?.addEventListener("click", async () => {
    try {
      const scaffold = await fetchJson("/api/control-coverage-reviews/scaffold", { method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({ controlId: type === "control" ? entry.record.id : entry.record.controlId, programId: state.programId || entry.record.programId }) });
      if (type === "control-coverage-review") scaffold.record.supersedesId = entry.record.id;
      openEditor("control-coverage-review", null, { seed: scaffold.record, controlCoverageReview: true, saveLabel: "Preview and record review", description: scaffold.guidance });
    } catch (error) { showError(error.message); }
  });
  main.querySelector("[data-review-obligation-rule]")?.addEventListener("click", () => openObligationRuleActivation(entry.record.id));
  main.querySelector("[data-withdraw-obligation-rule]")?.addEventListener("click", () => openObligationRuleWithdrawal(entry.record.id));
  main.querySelector("[data-correct-obligation-rule]")?.addEventListener("click", () => openObligationRuleCorrection(entry.record.id));
  main.querySelector("[data-select-program-for-review]")?.addEventListener("click", () => {
    selectProgram(entry.record.id, "#/resources/requirement?review=1");
  });
  main.querySelector("[data-apply-retention-rule]")?.addEventListener("click", async () => {
    try {
      const scaffold = await fetchJson("/api/retention-applications/scaffold", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ ruleId: entry.record.id }) });
      scaffold.record.reviewedScopeRevisions = Object.fromEntries(scaffold.scopeCandidates.map(({ id, revision }) => [id, revision]));
      openEditor("retention-application", null, { seed: scaffold.record, retentionApplication: true, approvedRule: scaffold.approvedRule, saveLabel: "Apply approved rule", description: "Apply the complete approved rule “" + (scaffold.approvedRule?.title || entry.record.title) + "”. Its independent approval stays unchanged. Select the actual service or Source Coverage population, then confirm purpose, cutoff, disposition, holds and conflicting duties. A retained proof population does not extend the retention of raw logs or deleted content. If any condition does not fit, cancel and request a material rule review." });
    } catch (error) { showError(error.message); }
  });
  main.querySelector("[data-amend-nonmaterial]")?.addEventListener("click", () => openNonmaterialAmendmentDialog(amendmentTarget, amendmentTarget !== entry ? entry : null));
  main.querySelector("#edit-resource")?.addEventListener("click", () => openEditor(type, entry));
  main.querySelectorAll("[data-record-modal]").forEach((button) => button.addEventListener("click", () => {
    button.closest("details")?.removeAttribute("open");
    openRecordUtilityDialog(entry, button.dataset.recordModal);
  }));
  const overflowMenu = main.querySelector(".record-overflow");
  const stopOutsideDismissal = () => document.removeEventListener("click", dismissOnOutsideClick);
  const dismissOnOutsideClick = (event) => {
    if (overflowMenu.contains(event.target)) return;
    overflowMenu.removeAttribute("open");
    stopOutsideDismissal();
  };
  overflowMenu?.addEventListener("toggle", () => {
    stopOutsideDismissal();
    if (overflowMenu.open) queueMicrotask(() => document.addEventListener("click", dismissOnOutsideClick));
  });
  overflowMenu?.addEventListener("keydown", (event) => {
    if (event.key !== "Escape" || !overflowMenu.open) return;
    overflowMenu.removeAttribute("open");
    overflowMenu.querySelector("summary")?.focus();
  });
  recordOverflowCleanup = stopOutsideDismissal;
  main.querySelector("[data-external-reviewer-governance]")?.addEventListener("click", openExternalReviewerGovernanceDialog);
  main.querySelector("[data-next-audit-cycle]")?.addEventListener("click", () => openNextAuditCycleDialog(entry.record));
  main.querySelector("[data-correct-audit-population]")?.addEventListener("click", async () => {
    try {
      const scaffold = await fetchJson("/api/audit-population-corrections/scaffold", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ populationId: entry.record.id })
      });
      openEditor("audit-population", null, {
        seed: scaffold.record,
        auditPopulationCorrection: scaffold,
        saveLabel: "Save correction",
        description: scaffold.instructions
      });
    } catch (error) {
      showError(error.message);
    }
  });
  main.querySelector("[data-propose-route-set]")?.addEventListener("click", () => mutateReportingRouteSet("propose", {
    routeSetId: entry.record.id,
    expectedRevision: entry.revision
  }));
  main.querySelector("[data-approve-route-set]")?.addEventListener("click", () => openReportingRouteApproval(entry));
  main.querySelector("[data-cancel-route-set]")?.addEventListener("click", () => openReportingRouteCancellation(entry));
  main.querySelector("[data-record-finding]")?.addEventListener("click", () => openEditor("finding", null, {
    seed: issueSeed("finding", entry.record),
    description: "Record only a confirmed gap that needs separate remediation tracking. Keep the report details in this source record’s Markdown."
  }));
  main.querySelector("[data-add-action-item]")?.addEventListener("click", () => openEditor("action-item", null, {
    seed: issueSeed("action-item", entry.record),
    description: "Create a separate task only when this follow-up needs its own assignee, deadline, and completion proof. It will appear in Work Queue."
  }));
  main.querySelector("[data-complete-action-detail]")?.addEventListener("click", () => {
    const item = state.obligations.items.find(({ actionItemId }) => actionItemId === entry.record.id);
    if (item) openActionCompletion(item);
    else showError("This Action Item is not available in the current Work Queue calculation.");
  });
  main.querySelector("[data-complete-event]")?.addEventListener("click", async () => {
    try {
      const response = await localFetch("/api/obligation-event-completions", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          eventId: entry.record.id,
          completedOn: currentDate(),
          revision: entry.revision
        })
      });
      if (!response.ok) throw new Error(await responseMessage(response));
      applyMutationState(await response.json());
      render();
    } catch (error) {
      showError(error.message);
    }
  });
  main.querySelector("[data-attach-evidence]")?.addEventListener("click", () => {
    main.querySelector("[data-evidence-file]")?.click();
  });
  main.querySelector("[data-evidence-file]")?.addEventListener("change", async (event) => {
    const input = event.currentTarget;
    const file = input.files?.[0];
    if (!file) return;
    if (!await confirmAction({
      kicker: "Attach evidence",
      title: file.name,
      message: "Confirm its classification, retention, and repository access are appropriate.",
      confirmLabel: "Attach"
    })) {
      input.value = "";
      return;
    }
    try {
      const response = await localFetch(
        "/api/evidence-attachments/" + encodeURIComponent(entry.record.id) + "/" + encodeURIComponent(file.name)
          + "?revision=" + encodeURIComponent(entry.revision),
        { method: "POST", body: file }
      );
      if (!response.ok) throw new Error(await responseMessage(response));
      applyMutationState(await response.json());
      render();
    } catch (error) {
      input.value = "";
      showError(error.message);
    }
  });
  main.querySelectorAll("[data-detach-evidence]").forEach((button) => button.addEventListener("click", async () => {
    const attachment = button.dataset.detachEvidence;
    if (!await confirmAction({
      kicker: "Remove attachment",
      title: attachment,
      message: "Deletes this local file from the Evidence Artifact.",
      confirmLabel: "Remove",
      danger: true
    })) return;
    try {
      const response = await localFetch(
        "/api/evidence-attachments/" + encodeURIComponent(entry.record.id) + "/" + encodeURIComponent(attachment)
          + "?revision=" + encodeURIComponent(entry.revision),
        { method: "DELETE" }
      );
      if (!response.ok) throw new Error(await responseMessage(response));
      applyMutationState(await response.json());
      render();
    } catch (error) {
      showError(error.message);
    }
  }));
  main.querySelector("#add-record-content")?.addEventListener("click", () => openEditor(type, entry, { addRecordContent: true }));
  main.querySelectorAll("[data-download-pdf]").forEach((button) => button.addEventListener("click", () => downloadDocumentPdf(entry, button)));
  main.querySelectorAll("[data-edit-content]").forEach((button) => button.addEventListener("click", () => openContentEditor(entry, button.dataset.editContent)));
  main.querySelector("[data-delete-resource]")?.addEventListener("click", async () => {
    main.querySelector(".record-overflow")?.removeAttribute("open");
    const repositoryPrefetch = prefetchRepositoryForReview();
    if (!await confirmAction({
      kicker: "Delete record",
      title: entry.record.title,
      message: "Deletes this record and its Markdown. Use this only for mistakes and uncommitted drafts.",
      confirmLabel: "Delete",
      danger: true
    })) return;
    try {
      const prefetch = await repositoryPrefetch;
      if (prefetch?.error) throw prefetch.error;
      const response = await localFetch("/api/resource/" + encodeURIComponent(type) + "/" + encodeURIComponent(id) + "?revision=" + encodeURIComponent(entry.revision) + (prefetch?.token ? "&prefetchToken=" + encodeURIComponent(prefetch.token) : ""), { method: "DELETE" });
      if (!response.ok) return showError(await responseMessage(response));
      applyMutationState(await response.json());
      location.hash = "#/resources/" + encodeURIComponent(type);
    } catch (error) {
      showError(error.message);
    }
  });
  if (params.get("edit") === "1" && !state.readOnly) {
    history.replaceState(null, "", "#/resource/" + encodeURIComponent(type) + "/" + encodeURIComponent(id));
    queueMicrotask(() => main.querySelector("#edit-resource")?.click());
  }
}

function renderDetailSupport({ hasRecordBody, workflowPanel, metadataPanel, attachmentPanel }) {
  const panels = workflowPanel + metadataPanel + attachmentPanel;
  if (hasRecordBody) return '<aside>' + panels + '</aside>';
  const stacks = [
    { name: "guidance", content: workflowPanel },
    { name: "record", content: metadataPanel + attachmentPanel }
  ].filter(({ content }) => content);
  return '<aside class="detail-support-columns">' + stacks.map(({ name, content }) => '<div class="detail-support-stack ' + name + '">' + content + '</div>').join("") + '</aside>';
}

function openRecordUtilityDialog(entry, view) {
  const dialog = document.createElement("dialog");
  dialog.className = "alert-dialog record-utility-dialog";
  const definitions = {
    info: {
      kicker: "Record info",
      title: entry.record.title,
      body: '<dl class="metadata record-info"><div><dt>Record ID</dt><dd><code>' + esc(entry.record.id) + '</code></dd></div><div><dt>Type</dt><dd>' + esc(state.model.resources[entry.record.type].title) + '</dd></div><div><dt>Source file</dt><dd><code>' + esc(entry.relativePath) + '</code></dd></div><div><dt>Workspace revision</dt><dd>' + (state.git.available ? '<code>' + esc(state.git.shortCommit) + '</code>' : "Unavailable until the workspace is committed.") + '</dd></div>' + (entry.record.extensions ? '<div><dt>Extensions</dt><dd>' + formatValue(entry.record.extensions, "extensions", entry.record.type) + '</dd></div>' : '') + '</dl><details class="record-json"><summary>View raw JSON</summary><pre class="compact-json">' + esc(JSON.stringify(entry.record, null, 2)) + '</pre></details>'
    },
    connections: {
      kicker: "Connections",
      title: entry.record.title,
      body: (personParticipation(entry, true) + resourceConnections(entry, true)) || '<p class="muted">This record has no connected records.</p>'
    },
    history: {
      kicker: "File history",
      title: entry.record.title,
      body: entry.historyError
        ? '<p class="muted">File history is unavailable. Reload the record to try again.</p>'
        : entry.history?.length
          ? '<div class="history">' + entry.history.map((commit) => '<div><code>' + esc(commit.shortCommit) + '</code><span><strong>' + esc(commit.subject) + '</strong><small>' + esc(commit.author) + ' · ' + esc(formatLocalDateTime(commit.timestamp)) + '</small>' + (entry.pdfExport && !document.getElementById("filegrc-data") ? '<button type="button" class="text-button" data-pdf-commit="' + esc(commit.commit) + '">Download PDF</button>' : '') + '</span></div>').join("") + '</div>'
          : '<p class="muted">No committed history is available for this record.</p>'
    }
  };
  const definition = definitions[view];
  if (!definition) return;
  dialog.setAttribute("aria-labelledby", "record-utility-title");
  dialog.innerHTML = '<div class="dialog-head"><div><p class="kicker">' + esc(definition.kicker) + '</p><h2 id="record-utility-title">' + esc(titleCase(definition.title)) + '</h2></div><button type="button" class="icon-button" aria-label="Close">×</button></div><div class="record-utility-body">' + definition.body + '</div><div class="dialog-actions"><button type="button" class="button primary">Close</button></div>';
  document.body.append(dialog);
  dialog.querySelectorAll("button:not([data-pdf-commit])").forEach((button) => button.addEventListener("click", () => dialog.close()));
  dialog.querySelectorAll("[data-pdf-commit]").forEach((button) => button.addEventListener("click", () => downloadDocumentPdf(entry, button)));
  dialog.addEventListener("close", () => dialog.remove(), { once: true });
  dialog.showModal();
}

async function downloadDocumentPdf(entry, button) {
  const { type, id } = entry.record;
  const commit = button.dataset.pdfCommit;
  const slot = button.dataset.downloadPdf;
  const query = new URLSearchParams(commit ? { commit } : {
    slot, recordRevision: entry.revision, contentRevision: entry.content[slot].revision
  });
  const container = button.closest("dialog") || button.closest("article");
  container.querySelector("[data-pdf-error]")?.remove();
  button.disabled = true;
  try {
    const response = await localFetch("/api/resource/" + encodeURIComponent(type) + "/" + encodeURIComponent(id) + "/pdf?" + query);
    if (!response.ok) throw new Error(await responseMessage(response));
    const url = URL.createObjectURL(await response.blob());
    const link = document.createElement("a");
    link.href = url;
    link.download = /filename="([^"]+)"/.exec(response.headers.get("content-disposition") || "")?.[1] || "document.pdf";
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  } catch (error) {
    const message = document.createElement("p");
    message.dataset.pdfError = "";
    message.className = "dialog-error";
    message.setAttribute("role", "alert");
    message.textContent = error.message;
    button.parentElement.after(message);
  } finally {
    button.disabled = false;
  }
}

function evidenceAttachmentPanel(entry) {
  const attachments = (entry.record.filePaths || []).map((path) => ({
    path,
    name: path.split("/").at(-1)
  }));
  const rows = attachments.length
    ? attachments.map(({ path, name }) => (
        '<li><span><strong>' + esc(name) + '</strong><small>' + esc(path) + '</small></span>'
        + (!state.readOnly ? '<button class="text-button danger-text" type="button" data-detach-evidence="' + esc(name) + '">Remove</button>' : "")
        + '</li>'
      )).join("")
    : '<li class="attachment-empty">No local attachments. An approved external reference may be used when the source cannot be stored here.</li>';
  return '<section class="panel evidence-attachments"><div class="panel-head"><div><h3>Attachments</h3><p>Fixed source files retained with this Evidence record.</p></div>'
    + (!state.readOnly ? '<button class="button" type="button" data-attach-evidence>Attach file</button><input type="file" data-evidence-file hidden>' : "")
    + '</div><ul>' + rows + '</ul></section>';
}

async function loadResourceDetail(type, id) {
  const key = (state.stateToken || "live") + "\0" + type + "\0" + id;
  if (resourceDetailRequests.has(key)) return resourceDetailRequests.get(key);
  const request = (async () => {
    try {
      let token = state.stateToken;
      let detail = null;
      for (let attempt = 0; attempt < 3; attempt += 1) {
        const tokenQuery = token ? "?token=" + encodeURIComponent(token) + "&history=false&workflow=true" : "?history=false&workflow=true";
        const response = await pendingStateFetch("/api/resource/" + encodeURIComponent(type) + "/" + encodeURIComponent(id) + tokenQuery);
        if (response.status === 409 && token) {
          await refreshExpiredAppState(token);
          token = state.stateToken;
          continue;
        }
        if (!response.ok) throw new Error(await responseMessage(response));
        detail = await response.json();
        if (!token || (detail.stateToken === token && state.stateToken === token)) break;
        token = state.stateToken;
        detail = null;
      }
      if (!detail) throw new Error("The workspace state changed while loading this record. Reload and try again.");
      delete detail.stateToken;
      const index = state.resources.findIndex(({ record }) => record.type === type && record.id === id);
      if (index >= 0) state.resources[index] = detail;
      const route = parseRoute();
      if (route.name === "detail" && route.type === type && route.id === id) {
        render();
        loadStateForRoute();
      }
    } catch (error) {
      const route = parseRoute();
      if (route.name === "detail" && route.type === type && route.id === id) {
        const main = root.querySelector("main");
        if (main) {
          main.innerHTML = '<div class="page"><section class="panel"><div class="dialog-error" role="alert">' + esc(error.message) + '</div><button class="button" type="button" data-retry-state>Retry loading</button></section></div>';
          main.querySelector("[data-retry-state]").addEventListener("click", () => location.reload());
        }
      }
    } finally {
      for (const [requestKey, pending] of resourceDetailRequests) {
        if (pending === request) resourceDetailRequests.delete(requestKey);
      }
    }
  })();
  resourceDetailRequests.set(key, request);
  return request;
}

async function loadResourceHistory(type, id) {
  const key = (state.stateToken || "live") + "\0history\0" + type + "\0" + id;
  if (resourceDetailRequests.has(key)) return resourceDetailRequests.get(key);
  const request = (async () => {
    const token = state.stateToken;
    try {
      const tokenQuery = (token ? "?token=" + encodeURIComponent(token) + "&" : "?") + "history=only";
      const response = await pendingStateFetch("/api/resource/" + encodeURIComponent(type) + "/" + encodeURIComponent(id) + tokenQuery);
      if (response.status === 409 && token) {
        await refreshExpiredAppState(token);
        const route = parseRoute();
        if (route.name === "detail" && route.type === type && route.id === id) {
          render();
          loadStateForRoute();
        }
        return;
      }
      if (!response.ok) throw new Error(await responseMessage(response));
      const history = await response.json();
      if (token && (history.stateToken !== token || state.stateToken !== token)) return;
      const entry = state.resources.find(({ record }) => record.type === type && record.id === id);
      if (!entry) return;
      entry.history = history.history || [];
      entry.historyLoaded = true;
      const route = parseRoute();
      if (route.name === "detail" && route.type === type && route.id === id) render();
    } catch (error) {
      if (token && state.stateToken !== token) return;
      const entry = state.resources.find(({ record }) => record.type === type && record.id === id);
      if (entry) {
        entry.historyLoaded = true;
        entry.historyError = error.message;
      }
      const route = parseRoute();
      if (route.name === "detail" && route.type === type && route.id === id) render();
    } finally {
      for (const [requestKey, pending] of resourceDetailRequests) {
        if (pending === request) resourceDetailRequests.delete(requestKey);
      }
    }
  })();
  resourceDetailRequests.set(key, request);
  return request;
}

let checkingWorkspaceState = false;
async function checkWorkspaceState() {
  if (checkingWorkspaceState || document.hidden || !state?.stateToken || document.querySelector("dialog[open], form:focus-within")) return;
  const token = state.stateToken;
  checkingWorkspaceState = true;
  try {
    const response = await fetch("/api/state/current?token=" + encodeURIComponent(token));
    if (response.status !== 409 || state.stateToken !== token || document.querySelector("dialog[open], form:focus-within")) return;
    await refreshExpiredAppState(token);
    render();
    loadStateForRoute();
    scheduleRepositorySyncPoll();
  } catch {
    // A missed background check is retried while the tab remains open.
  } finally {
    checkingWorkspaceState = false;
  }
}

function refreshExpiredAppState(expectedToken) {
  if (expiredStateRefresh) {
    if (expiredStateRefresh.token === expectedToken) return expiredStateRefresh.promise;
    return expiredStateRefresh.promise
      .catch(() => {})
      .then(() => refreshExpiredAppState(expectedToken));
  }
  if (expectedToken && state.stateToken !== expectedToken) return Promise.resolve();
  const programQuery = state.selectedProgramId ? "?programId=" + encodeURIComponent(state.selectedProgramId) : "";
  const holder = { token: expectedToken, promise: null };
  const refresh = (async () => {
    const response = await fetch("/api/state/bootstrap" + programQuery);
    if (!response.ok) throw new Error(await responseMessage(response));
    const next = normalizeAppState(await response.json());
    if (expectedToken && state.stateToken !== expectedToken) return;
    rekeyResourceDetailRequests(state.stateToken, next.stateToken);
    state = next;
    stateSectionRequests.clear();
  })().finally(() => {
    if (expiredStateRefresh === holder) expiredStateRefresh = null;
  });
  holder.promise = refresh;
  expiredStateRefresh = holder;
  return refresh;
}

function rekeyResourceDetailRequests(previousToken, nextToken) {
  if (!previousToken || !nextToken || previousToken === nextToken) return;
  const prefix = previousToken + "\0";
  for (const [key, request] of resourceDetailRequests) {
    if (!key.startsWith(prefix)) continue;
    const nextKey = nextToken + key.slice(previousToken.length);
    resourceDetailRequests.delete(key);
    if (!resourceDetailRequests.has(nextKey)) resourceDetailRequests.set(nextKey, request);
  }
}

function issueSeed(type, source) {
  const owners = source.ownerIds || source.reviewerIds || source.assessorIds || source.testerIds || [];
  if (type === "finding") {
    return {
      title: "Finding from " + source.title,
      status: "open",
      severity: "medium",
      sourceResourceId: source.id,
      ownerIds: owners,
      identifiedOn: currentDate(),
      controlIds: source.controlIds || (source.controlId ? [source.controlId] : []),
      riskIds: source.riskIds || [],
      systemIds: source.systemIds || []
    };
  }
  return {
    title: "Follow up: " + source.title,
    status: "open",
    sourceResourceId: source.id,
    assigneeIds: owners
  };
}

function recordNarrative(record, fields) {
  return Object.entries(record).filter(([name, value]) => RECORD_TEXT_FIELDS.has(name) && fields[name]?.type === "string" && String(value || "").trim());
}

function recordContentDefinition(type) {
  const config = state.model.recordContent;
  const definition = state.model.resources[type];
  if (!definition || !config?.slot || definition.markdown) return null;
  return {
    slot: config.slot,
    label: config.label,
    mode: config.defaultResourceTypes.includes(type) ? "default" : "optional"
  };
}

function personParticipation(entry, expanded = false) {
  if (entry.record.type !== "person") return "";
  const personId = entry.record.id;
  const appointments = resourcesOfType("appointment")
    .map(({ record }) => record)
    .filter(({ holderId }) => holderId === personId);
  const appointmentIds = new Set(appointments.map(({ id }) => id));
  const affiliations = appointments.map((record) => ({
    record,
    detail: "Appointment · " + properCase(record.status)
  }));
  for (const { record } of resourcesOfType("team")) {
    const member = (record.memberIds || []).includes(personId);
    const chair = (record.chairIds || []).some((id) => id === personId || appointmentIds.has(id));
    if (member || chair) affiliations.push({
      record,
      detail: "Team · " + (chair ? "Chair" : "Member")
    });
  }
  const assignments = [];
  for (const candidate of state.resources) {
    if (["person", "appointment", "team"].includes(candidate.record.type)) continue;
    const fields = { ...state.model.commonFields, ...state.model.resources[candidate.record.type].fields };
    const reasons = [];
    for (const [name, field] of Object.entries(fields)) {
      if (!field.relation) continue;
      const values = Array.isArray(candidate.record[name]) ? candidate.record[name] : [candidate.record[name]];
      if (values.includes(personId)) reasons.push(fieldLabel(candidate.record.type, name));
      for (const appointment of appointments) {
        if (values.includes(appointment.id)) reasons.push(fieldLabel(candidate.record.type, name) + " via " + appointment.title);
      }
    }
    if (reasons.length) assignments.push({
      record: candidate.record,
      detail: [...new Set(reasons)].join(" · ")
    });
  }
  const count = affiliations.length + assignments.length;
  if (!count) return "";
  return '<section class="panel connections-panel"><div class="panel-head"><h3>Participation</h3><span>' + count + '</span></div>'
    + personParticipationGroup("Appointments and teams", affiliations, expanded ? affiliations.length : 8, "more appointments or teams")
    + personParticipationGroup("Assigned records", assignments, expanded ? assignments.length : 10, "more assigned records")
    + '</section>';
}

function personParticipationGroup(title, rows, limit, moreLabel) {
  if (!rows.length) return "";
  const visible = rows.slice(0, limit);
  return '<div class="connection-group"><h4>' + esc(title) + '</h4><div class="connections">'
    + visible.map(({ record, detail }) => '<a href="#/resource/' + encodeURIComponent(record.type) + '/' + encodeURIComponent(record.id) + '"><strong>' + esc(record.title) + '</strong><small>' + esc(detail) + '</small></a>').join("")
    + '</div>' + (rows.length > visible.length ? '<p class="connections-more">' + (rows.length - visible.length) + ' ' + esc(moreLabel) + ' are available through connected records.</p>' : "")
    + '</div>';
}

function resourceConnections(entry, expanded = false) {
  const relatedPeopleOnly = entry.record.type === "person";
  const connections = new Map();
  const entriesById = new Map(state.resources.map((item) => [item.record.id, item]));
  const add = (connectedEntry, reason) => {
    if (!connectedEntry || connectedEntry.record.id === entry.record.id) return;
    if (relatedPeopleOnly && connectedEntry.record.type !== "person") return;
    const existing = connections.get(connectedEntry.record.id) || { entry: connectedEntry, reasons: new Set() };
    existing.reasons.add(reason);
    connections.set(connectedEntry.record.id, existing);
  };
  const currentFields = { ...state.model.commonFields, ...state.model.resources[entry.record.type].fields };
  Object.entries(currentFields).forEach(([name, definition]) => {
    if (!definition.relation) return;
    const values = Array.isArray(entry.record[name]) ? entry.record[name] : [entry.record[name]];
    values.filter((value) => typeof value === "string").forEach((id) => add(entriesById.get(id), "Linked from " + fieldLabel(entry.record.type, name)));
  });
  state.resources.forEach((candidate) => {
    if (candidate.record.id === entry.record.id) return;
    const fields = { ...state.model.commonFields, ...state.model.resources[candidate.record.type].fields };
    Object.entries(fields).forEach(([name, definition]) => {
      if (!definition.relation) return;
      const values = Array.isArray(candidate.record[name]) ? candidate.record[name] : [candidate.record[name]];
      if (values.includes(entry.record.id)) add(candidate, "Linked by " + state.model.resources[candidate.record.type].title + " · " + fieldLabel(candidate.record.type, name));
    });
  });
  const typeOrder = navigationResourceTypes();
  const sorted = [...connections.values()].sort((first, second) => {
    const firstIndex = typeOrder.indexOf(first.entry.record.type);
    const secondIndex = typeOrder.indexOf(second.entry.record.type);
    const firstType = firstIndex < 0 ? Number.MAX_SAFE_INTEGER : firstIndex;
    const secondType = secondIndex < 0 ? Number.MAX_SAFE_INTEGER : secondIndex;
    return firstType - secondType || first.entry.record.title.localeCompare(second.entry.record.title);
  });
  if (!sorted.length) return "";
  const visible = expanded ? sorted : sorted.slice(0, 14);
  return '<section class="panel connections-panel"><div class="panel-head"><h3>' + (relatedPeopleOnly ? "Related people" : "Connections") + '</h3><span>' + sorted.length + '</span></div><div class="connections">' + visible.map(({ entry: connected, reasons }) => '<a href="#/resource/' + encodeURIComponent(connected.record.type) + '/' + encodeURIComponent(connected.record.id) + '"><strong>' + esc(connected.record.title) + '</strong><small>' + esc([...reasons].join(" · ")) + '</small></a>').join("") + '</div>' + (sorted.length > visible.length ? '<p class="connections-more">' + (sorted.length - visible.length) + ' more connections are available through the linked records.</p>' : "") + '</section>';
}

function navigationResourceTypes() {
  return [
    ...READINESS_STAGES.flatMap((stage) => stage.sections.flatMap((section) => section.types)),
    "workspace",
    "renderer-settings"
  ];
}

function renderOrganization(main) {
  const workspace = resourcesOfType("workspace")[0];
  const renderer = rendererSettingsEntry();
  const organizationName = state.workspace.organizationName || "Organization";
  main.innerHTML = '<div class="page"><div class="page-intro"><div><p class="kicker">Administration</p><h2>' + esc(titleCase(organizationName)) + '</h2><p>Manage organization settings, renderer behavior, and repository state.</p></div>' + (workspace ? '<a class="button primary" href="#/resource/workspace/' + encodeURIComponent(workspace.record.id) + '">Organization profile</a>' : "") + '</div><div class="organization-grid"><section class="panel organization-profile"><div class="panel-head"><div><p class="kicker">Organization</p><h3>Program Settings</h3></div></div><dl class="metadata"><div><dt>Name</dt><dd>' + esc(organizationName) + '</dd></div><div><dt>Timezone</dt><dd>' + esc(state.workspace.timezone) + '</dd></div><div><dt>Data model</dt><dd>Version ' + esc(state.workspace.dataModelVersion) + '</dd></div><div><dt>Repository</dt><dd>' + (state.git.available ? esc((state.git.branch || "detached") + " · " + state.git.shortCommit) : "Git unavailable") + '</dd></div></dl></section><section class="panel organization-tools"><div class="panel-head"><div><p class="kicker">Workspace</p><h3>Renderer and Repository</h3></div></div><div class="organization-links">' + (renderer ? '<a href="#/resource/renderer-settings/' + encodeURIComponent(renderer.record.id) + '"><span><strong>Renderer Settings</strong><small>Committed behavior, including onboarding</small></span><b>›</b></a>' : "") + '<a href="#/repository"><span><strong>Repository</strong><small>Validation, file changes, history, and commits</small></span><b>›</b></a></div></section></div></div>';
}

function renderRepository(main) {
  if (state.repository?.mode === "trunk") return renderTrunkRepository(main);
  const settings = rendererSettingsEntry();
  const settingsLink = settings ? '<a class="button" href="#/resource/renderer-settings/' + encodeURIComponent(settings.record.id) + '">Renderer settings</a>' : "";
  const onboardingButton = settings && !state.readOnly ? '<button class="button" type="button" id="start-onboarding">Run onboarding</button>' : "";
  const hasRemote = Boolean(state.git.upstream || state.git.remotes?.length);
  const pullDisabled = !state.git.clean
    ? "Commit or discard workspace changes before pulling"
    : !state.git.branch
      ? "Check out a branch before pulling"
      : !state.git.upstream
        ? "Push this branch first or configure an upstream"
        : "";
  const pushDisabled = !state.git.clean
    ? "Commit or discard workspace changes before pushing"
    : !state.validation.ok
      ? "Fix validation errors before pushing"
      : !state.git.branch
        ? "Check out a branch before pushing"
        : !state.git.upstream && !state.git.remotes?.length
          ? "Add a Git remote before pushing"
          : "";
  const pullButton = !state.readOnly && state.git.available && hasRemote
    ? '<button class="button" type="button" data-git-action="pull" ' + (pullDisabled ? 'disabled title="' + esc(pullDisabled) + '"' : "") + '>Check incoming commits</button>'
    : "";
  const commitButton = !state.readOnly && state.git.available && !state.git.clean
    ? '<button class="button primary" type="button" id="commit-workspace" ' + (!state.git.branch
      ? 'disabled title="Check out a branch before committing"'
      : state.validation.ok ? "" : 'disabled title="Fix validation errors before committing"') + '>' + (hasRemote ? "Commit and push" : "Commit locally") + '</button>'
    : "";
  const pushButton = !state.readOnly && state.git.available && hasRemote
    ? '<button class="button primary" type="button" data-git-action="push" ' + (pushDisabled ? 'disabled title="' + esc(pushDisabled) + '"' : "") + '>Push</button>'
    : "";
  const repositoryInstructions = !state.git.branch
    ? "This workspace is on a detached HEAD. Check out a branch before using browser commit, pull, or push."
    : hasRemote
    ? "Fetch remote refs without changing this branch. If commits are incoming, integrate them with Git, then reload FileGRC."
    : "Review the workspace diff, then commit it locally. Add a Git remote when you want browser pull and push.";
  const validationBody = state.validation.diagnostics.length
    ? '<div class="diagnostics">' + state.validation.diagnostics.map((item) => '<div><span class="badge ' + item.severity + '">' + esc(properCase(item.severity)) + '</span><code>' + esc(item.path) + '</code><p>' + esc(item.message) + '</p></div>').join("") + '</div>'
    : empty("No validation problems.");
  main.innerHTML = '<div class="page"><div class="page-intro"><div><p class="kicker">Audit trail</p><h2>Repository State</h2><p>' + repositoryInstructions + ' Git supplies authors, timestamps, messages, revisions, and file history.</p><p class="repository-sync-status" role="status" aria-live="polite"></p></div><div class="page-actions">' + pullButton + commitButton + pushButton + onboardingButton + settingsLink + '<a class="button" href="#/resource/workspace/workspace">Workspace settings</a></div></div><div class="dashboard-grid"><section class="panel"><div class="panel-head"><h3>Current Revision</h3></div><dl class="metadata"><div><dt>FileGRC version</dt><dd class="engine-version">' + esc(ENGINE_VERSION) + '</dd></div><div><dt>Data model version</dt><dd class="data-model-version">' + esc(state.workspace.dataModelVersion) + '</dd></div><div><dt>Branch</dt><dd>' + esc(state.git.branch || (state.git.available ? "Detached HEAD" : "Unavailable")) + '</dd></div><div><dt>Upstream</dt><dd>' + esc(state.git.upstream || "Not configured") + '</dd></div><div><dt>Remotes</dt><dd>' + esc(state.git.remotes?.join(", ") || "None configured") + '</dd></div><div><dt>Commit</dt><dd><code>' + esc(state.git.commit || "Unavailable") + '</code></dd></div><div><dt>Working tree</dt><dd>' + (state.git.clean === null ? "Unavailable" : state.git.clean ? "Clean" : "Has changes") + '</dd></div><div><dt>Generated</dt><dd>' + esc(formatLocalDateTime(state.generatedAt)) + '</dd></div></dl></section><section class="panel span-2"><div class="panel-head"><h3>Uncommitted Changes</h3></div>' + (state.git.changes?.length ? '<ul class="changes">' + state.git.changes.map((change) => '<li><code>' + esc(change) + '</code></li>').join("") + '</ul>' : empty(state.git.available ? "No uncommitted changes." : state.git.message)) + '</section><section class="panel span-2"><div class="panel-head"><h3>Validation</h3><span class="badge ' + (state.validation.ok ? "good" : "bad") + '">' + (state.validation.ok ? "Passing" : "Needs attention") + '</span></div>' + validationBody + '</section>' + reconciliationPanel() + '</div></div>';
  main.querySelector("#commit-workspace")?.addEventListener("click", openCommitDialog);
  main.querySelectorAll("[data-git-action]").forEach((button) => button.addEventListener("click", () => runRepositoryGitAction(button.dataset.gitAction)));
  main.querySelector("#start-onboarding")?.addEventListener("click", requestOnboarding);
  bindReconciliationDismissals(main);
}

function renderTrunkRepository(main) {
  const repository = state.repository;
  const settings = rendererSettingsEntry();
  const settingsLink = settings ? '<a class="button" href="#/resource/renderer-settings/' + encodeURIComponent(settings.record.id) + '">Renderer settings</a>' : "";
  const onboardingButton = settings && repository.writesAllowed
    ? '<button class="button" type="button" id="start-onboarding">Run onboarding</button>'
    : "";
  const retryButton = repository.retrySafe
    ? '<button class="button primary" type="button" data-git-action="retry-sync">Retry sync</button>'
    : "";
  const pending = repository.pendingCommitsFilegrcOnly === false
    ? empty("Ahead commits include files outside this FileGRC workspace. Reconcile them with Git.")
    : repository.pendingCommits?.length
    ? '<ul class="changes">' + repository.pendingCommits.map((commit) => '<li><code>' + esc(commit.shortCommit) + '</code> ' + esc(commit.subject) + '</li>').join("") + '</ul>'
    : empty("No FileGRC commits are waiting to be pushed.");
  const lastSync = repository.lastSuccessfulSynchronization
    ? formatLocalDateTime(repository.lastSuccessfulSynchronization)
    : "No successful sync recorded by this server";
  const validationBody = state.validation.diagnostics.length
    ? '<div class="diagnostics">' + state.validation.diagnostics.map((item) => '<div><span class="badge ' + item.severity + '">' + esc(properCase(item.severity)) + '</span><code>' + esc(item.path) + '</code><p>' + esc(item.message) + '</p></div>').join("") + '</div>'
    : empty("No validation problems.");
  main.innerHTML = '<div class="page"><div class="page-intro"><div><p class="kicker">Audit trail</p><h2>Repository State</h2><p>Browser saves use one authoritative branch. Record status represents draft, proposal, approval, and retirement; Git branches do not.</p><p class="repository-sync-status" role="status" aria-live="polite"></p></div><div class="page-actions">' + retryButton + onboardingButton + settingsLink + '<a class="button" href="#/resource/workspace/workspace">Workspace settings</a></div></div><section class="panel repository-state-banner"><span class="status-dot ' + repositoryStatusTone(repository.status) + '"></span><div><p class="kicker">Repository status</p><h3>' + esc(repository.label) + '</h3><p>' + esc(repository.message) + '</p></div></section><div class="dashboard-grid"><section class="panel"><div class="panel-head"><h3>Configured Repository</h3></div><dl class="metadata"><div><dt>FileGRC version</dt><dd class="engine-version">' + esc(ENGINE_VERSION) + '</dd></div><div><dt>Data model version</dt><dd class="data-model-version">' + esc(state.workspace.dataModelVersion) + '</dd></div><div><dt>Branch</dt><dd>' + esc(repository.authoritativeBranch) + '</dd></div><div><dt>Remote</dt><dd>' + esc(repository.remote) + '</dd></div><div><dt>Checkout</dt><dd>' + esc(state.git.branch || (state.git.available ? "Detached HEAD" : "Unavailable")) + '</dd></div><div><dt>Upstream</dt><dd>' + esc(repository.upstream || "Not configured") + '</dd></div></dl></section><section class="panel"><div class="panel-head"><h3>Synchronization</h3></div><dl class="metadata"><div><dt>Current commit</dt><dd><code>' + esc(repository.currentCommit || "Unavailable") + '</code></dd></div><div><dt>Upstream commit</dt><dd><code>' + esc(repository.upstreamCommit || "Unavailable") + '</code></dd></div><div><dt>Ahead</dt><dd>' + esc(repository.ahead ?? "Unknown") + '</dd></div><div><dt>Behind</dt><dd>' + esc(repository.behind ?? "Unknown") + '</dd></div><div><dt>Last sync</dt><dd>' + esc(lastSync) + '</dd></div></dl></section><section class="panel"><div class="panel-head"><h3>Safety Checks</h3></div><dl class="metadata"><div><dt>Whole worktree</dt><dd>' + (repository.wholeWorktreeClean === null ? "Unavailable" : repository.wholeWorktreeClean ? "Clean" : "Has changes") + '</dd></div><div><dt>Git operation</dt><dd>' + esc(repository.operationInProgress || "None") + '</dd></div><div><dt>Pending scope</dt><dd>' + (repository.pendingCommitsFilegrcOnly === false ? "Includes external files" : repository.pendingCommits?.length ? "FileGRC only" : "None") + '</dd></div></dl></section><section class="panel span-2"><div class="panel-head"><h3>Pending FileGRC-only Commits</h3></div>' + pending + '</section><section class="panel span-2"><div class="panel-head"><h3>Validation</h3><span class="badge ' + (state.validation.ok ? "good" : "bad") + '">' + (state.validation.ok ? "Passing" : "Needs attention") + '</span></div>' + validationBody + '</section>' + reconciliationPanel() + '</div></div>';
  main.querySelectorAll("[data-git-action]").forEach((button) => button.addEventListener("click", () => runRepositoryGitAction(button.dataset.gitAction)));
  main.querySelector("#start-onboarding")?.addEventListener("click", requestOnboarding);
  bindReconciliationDismissals(main);
}

function reconciliationPanel() {
  const candidates = state.reconciliation?.candidates || [];
  if (!candidates.length) return "";
  const items = candidates.map((candidate) => '<article class="reconciliation-candidate"><div><span class="badge warn">Review</span><strong>' + esc(titleCase(candidate.eventType)) + '</strong><p>' + esc(candidate.message) + '</p><small><code>' + esc(candidate.sourcePath) + '</code> · fingerprint <code>' + esc(candidate.transitionFingerprint) + '</code></small></div><div class="reconciliation-actions"><button class="button" type="button" data-dismiss-reconciliation="' + esc(candidate.transitionFingerprint) + '" ' + (state.readOnly ? 'disabled title="Writes are not available in this repository state"' : "") + '>Dismiss false positive</button><code>' + esc(candidate.action.command) + '</code></div></article>').join("");
  return '<section class="panel span-2 reconciliation-panel"><div class="panel-head"><div><p class="kicker">Git transition review</p><h3>Transitions Need Confirmation</h3></div><span class="badge warn">' + candidates.length + '</span></div><p>Confirm real events with the shown command. Dismiss only when the exact Git change does not represent a real event.</p><div class="reconciliation-candidates">' + items + '</div></section>';
}

function bindReconciliationDismissals(main) {
  main.querySelectorAll("[data-dismiss-reconciliation]").forEach((button) => button.addEventListener("click", () => {
    const candidate = state.reconciliation?.candidates?.find((item) => item.transitionFingerprint === button.dataset.dismissReconciliation);
    if (candidate) openReconciliationDismissal(candidate);
  }));
}

function openReconciliationDismissal(candidate) {
  const people = resourcesOfType("person").filter(({ record }) => record.status === "active");
  const dialog = document.createElement("dialog");
  dialog.className = "commit-dialog event-dialog";
  dialog.setAttribute("aria-labelledby", "reconciliation-dismissal-title");
  dialog.innerHTML = '<form><div class="dialog-head"><div><p class="kicker">False-positive review</p><h2 id="reconciliation-dismissal-title">Dismiss ' + esc(titleCase(candidate.eventType)) + '</h2></div><button type="button" class="icon-button" aria-label="Close">×</button></div><p>This decision applies only to fingerprint <code>' + esc(candidate.transitionFingerprint) + '</code>. A later change creates a new candidate.</p><label><span>Reviewer</span><select name="reviewedById" required><option value="">Select a Person</option>' + people.map(({ record }) => '<option value="' + esc(record.id) + '">' + esc(record.title) + '</option>').join("") + '</select></label><label><span>Reviewed on</span><input name="reviewedOn" type="date" required value="' + esc(currentDate()) + '"></label><label><span>Rationale</span><textarea name="rationale" rows="4" required placeholder="Explain why this Git change does not represent a real event."></textarea></label><div class="dialog-error" role="alert"></div><div class="save-status" role="status" aria-live="polite"></div><div class="dialog-actions"><button type="button" class="button" data-dismiss-dialog>Cancel</button><button type="submit" class="button primary" id="save-reconciliation-dismissal">Record dismissal</button></div></form>';
  document.body.append(dialog);
  dialog.showModal();
  dialog.querySelector(".icon-button").addEventListener("click", () => dialog.close());
  dialog.querySelector("[data-dismiss-dialog]").addEventListener("click", () => dialog.close());
  dialog.addEventListener("close", () => dialog.remove());
  dialog.querySelector("form").addEventListener("submit", async (event) => {
    event.preventDefault();
    const form = event.currentTarget;
    if (!form.reportValidity()) return;
    try {
      setMutationBusy(dialog, true, "Recording…", "Record dismissal");
      const response = await localFetch("/api/reconciliation/dismissal", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          candidateId: candidate.transitionFingerprint,
          reviewedById: form.elements.reviewedById.value,
          reviewedOn: form.elements.reviewedOn.value,
          rationale: form.elements.rationale.value,
          confirmed: true
        })
      });
      if (!response.ok) throw new Error(await responseMessage(response));
      applyMutationState(await response.json());
      dialog.close();
      render();
    } catch (error) {
      setMutationBusy(dialog, false, "", "Record dismissal");
      dialog.querySelector(".dialog-error").textContent = error.message;
    }
  });
}

function openReconciliationConfirmation(candidate) {
  if (document.querySelector('[data-reconciliation-confirmation="' + CSS.escape(candidate.transitionFingerprint) + '"]')) return;
  const writeDisabled = state.readOnly
    ? ' disabled title="Writes are not available in this repository state"'
    : "";
  const needsTimestamp = (candidate.requiredFacts || []).includes("occurredAt");
  const eventField = needsTimestamp
    ? '<label><span>Event time <small>your local time</small></span><input name="occurredAt" type="datetime-local" required value="' + esc(currentLocalDateTime()) + '"></label>'
    : '<label><span>Event date</span><input name="occurredOn" type="date" required value="' + esc(currentDate()) + '"></label>';
  const riskField = (candidate.requiredFacts || []).includes("riskLevel")
    ? '<label><span>Departure risk</span><select name="riskLevel" required><option value="normal">Normal</option><option value="high">High or involuntary</option></select></label>'
    : "";
  const dialog = document.createElement("dialog");
  dialog.className = "commit-dialog event-dialog";
  dialog.dataset.reconciliationConfirmation = candidate.transitionFingerprint;
  dialog.setAttribute("aria-labelledby", "reconciliation-confirmation-title");
  dialog.innerHTML = '<form><div class="dialog-head"><div><p class="kicker">Git transition review</p><h2 id="reconciliation-confirmation-title">' + esc(policyEventName(candidate.eventType)) + '</h2></div><button type="button" class="icon-button" aria-label="Close">×</button></div><p>' + esc(candidate.message) + '</p><section class="event-dialog-steps"><div><strong>' + esc(candidate.subject.title || candidate.subject.id) + '</strong><small>' + esc(candidate.sourcePath) + '</small></div></section>' + eventField + riskField + '<label><span>Workflow name <small>optional</small></span><input name="title" maxlength="200" placeholder="' + esc(policyEventName(candidate.eventType)) + '"' + writeDisabled + '></label>' + (state.readOnly ? '<p class="dialog-note">Open this workspace in the local writable renderer or use the CLI to confirm or dismiss this transition.</p>' : "") + '<div class="dialog-error" role="alert"></div><div class="save-status" role="status" aria-live="polite"></div><div class="dialog-actions"><button type="button" class="button" data-dismiss-candidate' + writeDisabled + '>Dismiss false positive</button><button type="button" class="button" data-dismiss-dialog>Cancel</button><button type="submit" class="button primary"' + writeDisabled + '>Confirm and add work</button></div></form>';
  document.body.append(dialog);
  dialog.showModal();
  dialog.querySelector(".icon-button").addEventListener("click", () => dialog.close());
  dialog.querySelector("[data-dismiss-dialog]").addEventListener("click", () => dialog.close());
  dialog.querySelector("[data-dismiss-candidate]").addEventListener("click", () => {
    dialog.close();
    openReconciliationDismissal(candidate);
  });
  dialog.addEventListener("close", () => dialog.remove());
  dialog.querySelector("form").addEventListener("submit", async (event) => {
    event.preventDefault();
    const form = event.currentTarget;
    if (!form.reportValidity()) return;
    try {
      setMutationBusy(dialog, true, "Confirming…", "Confirm and add work");
      const response = await localFetch("/api/reconciliation", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          candidateId: candidate.transitionFingerprint,
          occurredOn: form.elements.occurredOn?.value || undefined,
          occurredAt: form.elements.occurredAt?.value ? new Date(form.elements.occurredAt.value).toISOString() : undefined,
          riskLevel: form.elements.riskLevel?.value || undefined,
          title: form.elements.title.value,
          confirmed: true
        })
      });
      if (!response.ok) throw new Error(await responseMessage(response));
      const created = await response.json();
      policyEventFeedback = {
        name: policyEventName(candidate.eventType),
        taskCount: created.actions?.length || 0
      };
      applyMutationState(created);
      dialog.close();
      history.replaceState(null, "", "#/stage/run");
      render();
    } catch (error) {
      setMutationBusy(dialog, false, "", "Confirm and add work");
      dialog.querySelector(".dialog-error").textContent = error.message;
    }
  });
}

async function runRepositoryGitAction(action) {
  const buttons = [...document.querySelectorAll("[data-git-action]")];
  const disabled = buttons.map((button) => button.disabled);
  const active = buttons.find((button) => button.dataset.gitAction === action);
  const status = document.querySelector(".repository-sync-status");
  const label = action === "pull" ? "Pulling…" : action === "retry-sync" ? "Syncing…" : "Pushing…";
  if (status) {
    status.textContent = "";
    status.classList.remove("error");
  }
  if (active) setButtonBusy(active, true, label);
  buttons.forEach((button) => { button.disabled = true; });
  try {
    const response = await localFetch("/api/git/" + action, { method: "POST" });
    if (!response.ok) throw new Error(await responseMessage(response));
    const result = await response.json();
    applyMutationState(result);
    render();
    const currentStatus = document.querySelector(".repository-sync-status");
    if (currentStatus) currentStatus.textContent = action === "pull"
      ? result.updated
        ? "No incoming commits from " + result.upstream + ". This branch remains at " + result.shortCommit + "."
        : result.branch + " is current with " + result.upstream + "."
      : action === "retry-sync"
        ? "Synchronized " + result.shortCommit + " with " + result.upstream + "."
        : "Pushed " + result.shortCommit + " to " + result.upstream + ".";
  } catch (cause) {
    if (active) setButtonBusy(active, false);
    buttons.forEach((button, index) => { button.disabled = disabled[index]; });
    if (status) {
      status.textContent = cause.message;
      status.classList.add("error");
    }
  }
}

function openCommitDialog() {
  const hasRemote = Boolean(state.git.upstream || state.git.remotes?.length);
  const actionLabel = hasRemote ? "Commit and push" : "Commit locally";
  const busyLabel = hasRemote ? "Committing and pushing…" : "Committing…";
  const dialog = document.createElement("dialog");
  dialog.className = "commit-dialog";
  dialog.setAttribute("aria-labelledby", "commit-dialog-title");
  dialog.innerHTML = '<form><div class="dialog-head"><div><p class="kicker">Git audit trail</p><h2 id="commit-dialog-title">' + (hasRemote ? "Commit and Push Workspace Changes" : "Commit Workspace Changes") + '</h2></div><button type="button" class="icon-button" aria-label="Close">×</button></div><p>' + (hasRemote ? "Commit every change under this filegrc workspace, then push the commit to its Git remote." : "Commit every change under this filegrc workspace. Add a Git remote later when you are ready to sync it.") + ' Use a message that explains why the compliance records changed.</p><label><span>Commit message</span><input name="message" required maxlength="200" placeholder="Record quarterly access review"></label><div class="commit-files">' + state.git.changes.map((change) => '<code>' + esc(change) + '</code>').join("") + '</div><div class="dialog-error" role="alert"></div><div class="dialog-actions"><button type="button" class="button" data-commit="cancel">Cancel</button><button type="submit" class="button primary">' + actionLabel + '</button></div></form>';
  document.body.append(dialog);
  dialog.showModal();
  dialog.querySelector(".icon-button").addEventListener("click", () => dialog.close());
  dialog.querySelector('[data-commit="cancel"]').addEventListener("click", () => dialog.close());
  dialog.addEventListener("close", () => dialog.remove());
  dialog.querySelector("form").addEventListener("submit", async (event) => {
    event.preventDefault();
    const form = event.currentTarget;
    if (!form.reportValidity()) return;
    const button = form.querySelector('button[type="submit"]');
    const controls = [...form.querySelectorAll("button,input")];
    const disabled = controls.map((control) => control.disabled);
    setButtonBusy(button, true, busyLabel);
    controls.forEach((control) => { control.disabled = true; });
    try {
      const response = await localFetch("/api/commit", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ message: form.elements.message.value })
      });
      if (!response.ok) throw new Error(await responseMessage(response));
      const result = await response.json();
      applyMutationState(result);
      dialog.close();
      render();
      const status = document.querySelector(".repository-sync-status");
      if (status) {
        status.textContent = result.pushed
          ? "Committed and pushed " + result.shortCommit + " to " + result.upstream + "."
          : result.pushSkipped
            ? "Committed " + result.shortCommit + " locally. Add a Git remote when you are ready to sync."
            : "Committed " + result.shortCommit + " locally, but the push failed. " + result.pushError;
        status.classList.toggle("error", !result.pushed && !result.pushSkipped);
      }
    } catch (error) {
      setButtonBusy(button, false);
      controls.forEach((control, index) => { control.disabled = disabled[index]; });
      form.querySelector(".dialog-error").textContent = error.message;
    }
  });
  dialog.querySelector('input[name="message"]').focus();
}

async function openNonmaterialAmendmentDialog(entry, proposal = null, category = null, fieldKey = null) {
  try {
    const scaffold = await fetchJson("/api/nonmaterial-amendments/scaffold", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ targetResourceId: entry.record.id, category, fieldKey }) });
    const rules = state.model.nonmaterialAmendments;
    const rule = rules[scaffold.record.category];
    const categories = Object.entries(rules).filter(([key, item]) => item.resourceTypes.includes(entry.record.type)
      && (key !== "reporting-email-alias" || [entry.record.primaryLane, entry.record.alternateLane].some((lane) => lane?.channelKind === "email")));
    const authorityKind = entry.record.type === "reporting-route-set" ? entry.record.authorityAppointmentKind : "policy-owner";
    const appointments = resourcesOfType("appointment").filter(({ record }) => record.appointmentKind === authorityKind);
    const evidence = resourcesOfType("evidence").filter(({ record }) => ["collected", "verified"].includes(record.status) && record.sourceKind === "file" && record.filePaths?.length && (record.sourceResourceIds || []).some((id) => [entry.record.id, proposal?.record.id].includes(id)));
    const dialog = document.createElement("dialog");
    dialog.className = "editor nonmaterial-amendment-dialog";
    dialog.innerHTML = '<form><div class="dialog-head"><div><p class="kicker">Owner decision</p><h2>Record nonmaterial amendment</h2></div><button type="button" class="icon-button" data-dismiss aria-label="Close">×</button></div><p>Keep the original record and independent approval unchanged. Correct only an administrative label or an equivalent email alias. Changes to recipients, access, scope, commitments, schedules or content need normal review.</p><div class="form-grid"><label class="form-field full"><span>Correction category</span><select name="category">' + categories.map(([key, item]) => '<option value="' + esc(key) + '"' + (key === scaffold.record.category ? ' selected' : '') + '>' + esc(item.title) + '</option>').join("") + '</select></label><label class="form-field full"><span>Field</span><select name="fieldKey">' + rule.fieldPaths.filter((path) => scaffold.record.category !== "reporting-email-alias" || entry.record[path.split(".")[0]]?.channelKind === "email").map((path) => '<option value="' + esc(path) + '"' + (path === scaffold.record.fieldKey ? ' selected' : '') + '>' + esc(path === "primaryLane.destination" ? "Normal email alias" : path === "alternateLane.destination" ? "Fallback email alias" : "Administrative label") + '</option>').join("") + '</select></label><label class="form-field full"><span>Current value</span><input readonly value="' + esc(scaffold.record.previousValue) + '"></label><label class="form-field full"><span>Replacement value</span><input name="replacementValue" required></label><label class="form-field full"><span>Owner authority</span><select name="authorityAppointmentId" required><option value="">Select an Appointment</option>' + appointments.map(({ record }) => '<option value="' + esc(record.id) + '">' + esc(record.title) + '</option>').join("") + '</select></label><label class="form-field full"><span>Why this is nonmaterial</span><textarea name="rationale" rows="4" style="min-height:100px;max-height:160px" required></textarea></label>' + (rule.requiredConfirmations || []).map((key) => '<label class="form-field full confirmation"><input type="checkbox" name="' + esc(key) + '" required><span>' + esc(state.model.objectTypes["nonmaterial-amendment-confirmations"].properties[key].label) + '</span></label>').join("") + (scaffold.record.category === "reporting-email-alias" ? '<div class="form-field full"><span>Fixed evidence of equivalence</span>' + evidence.map(({ record }) => '<label class="checkbox"><input type="checkbox" name="evidenceIds" value="' + esc(record.id) + '">' + esc(record.title) + '</label>').join("") + '</div>' : '') + (proposal && scaffold.record.category === "reporting-email-alias" ? '<p>This also withdraws the unapproved successor proposal. The original channel set remains in force.</p>' : '') + '</div><div class="dialog-error" role="alert"></div><div class="dialog-actions"><span class="save-status" role="status"></span><button type="button" class="button" data-dismiss>Cancel</button><button type="submit" class="button primary">Record owner amendment</button></div></form>';
    document.body.append(dialog);
    dialog.showModal();
    dialog.addEventListener("close", () => dialog.remove());
    dialog.querySelectorAll("[data-dismiss]").forEach((button) => button.addEventListener("click", () => dialog.close()));
    dialog.querySelectorAll('select[name="category"], select[name="fieldKey"]').forEach((control) => control.addEventListener("change", () => {
      const nextCategory = dialog.querySelector('[name="category"]').value;
      const nextField = nextCategory === scaffold.record.category ? dialog.querySelector('[name="fieldKey"]').value : null;
      dialog.close();
      openNonmaterialAmendmentDialog(entry, proposal, nextCategory, nextField);
    }));
    dialog.querySelector("form").addEventListener("submit", async (event) => {
      event.preventDefault();
      const form = event.currentTarget;
      if (!form.reportValidity()) return;
      const data = new FormData(form);
      const authority = appointments.find(({ record }) => record.id === data.get("authorityAppointmentId"))?.record;
      scaffold.record.replacementValue = data.get("replacementValue").trim();
      scaffold.record.authorityAppointmentId = authority?.id;
      scaffold.record.amendedById = authority?.holderId;
      scaffold.record.rationale = data.get("rationale").trim();
      scaffold.record.amendedAt = new Date().toISOString();
      if (rule.requiredConfirmations) {
        scaffold.record.confirmations = Object.fromEntries(rule.requiredConfirmations.map((key) => [key, data.has(key)]));
        scaffold.record.evidenceIds = data.getAll("evidenceIds");
        if (proposal) { scaffold.record.withdrawnProposalId = proposal.record.id; scaffold.expectedProposalRevision = proposal.revision; }
      }
      try {
        setMutationBusy(dialog, true, "Recording amendment…");
        const response = await localFetch("/api/nonmaterial-amendments", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(scaffold) });
        if (!response.ok) throw new Error(await responseMessage(response));
        applyMutationState(await response.json());
        dialog.close(); render();
      } catch (error) { setMutationBusy(dialog, false, ""); form.querySelector(".dialog-error").textContent = error.message; }
    });
  } catch (error) { showError(error.message); }
}

async function mutateReportingRouteSet(action, payload, dialog) {
  try {
    if (dialog) setMutationBusy(dialog, true, action === "approve" ? "Approving…" : action === "cancel" ? "Canceling…" : "Proposing…");
    const response = await localFetch("/api/reporting-route-sets/" + action, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(payload)
    });
    if (!response.ok) throw new Error(await responseMessage(response));
    applyMutationState(await response.json());
    dialog?.close();
    render();
  } catch (error) {
    if (dialog) {
      setMutationBusy(dialog, false, "");
      dialog.querySelector(".dialog-error").textContent = error.message;
    } else showError(error.message);
  }
}

function reportingRouteAppointmentOptions(entry) {
  return resourcesOfType("appointment").filter(({ record }) => (
    ["active", "ended"].includes(record.status)
    && record.holderId
    && record.appointmentKind === entry.record.approvalAppointmentKind
    && record.scopeResourceIds?.some((id) => [entry.record.id, entry.record.programId, state.workspace.id].includes(id))
  ));
}

function reportingRouteEvidenceField(subjectId, name, label) {
  const evidence = resourcesOfType("evidence").filter(({ record }) => (
    record.status === "verified"
    && record.sourceResourceIds?.includes(subjectId)
    && record.sourceDescription?.trim()
    && record.collectedOn
    && record.verifiedOn
    && record.collectorIds?.length
    && record.verifierIds?.length
    && (
      (record.sourceKind === "file" && record.filePaths?.length)
      || (record.sourceKind === "rendered-page" && record.artifactKind === "rendered-page" && record.capture && record.sourceCommit)
    )
  ));
  if (!evidence.length) {
    return '<div class="field-group full"><span>' + esc(label) + ' <span class="required-mark">Required</span></span><p class="field-help">Add verified, fixed Evidence linked to this channel set before recording the event.</p><a class="button" href="#/resources/evidence">Open Evidence</a></div>';
  }
  return '<fieldset class="field-group full"><legend>' + esc(label) + ' <span class="required-mark">Required</span></legend>' + evidence.map(({ record }) => '<label class="confirmation"><input type="checkbox" name="' + esc(name) + '" value="' + esc(record.id) + '"><span>' + esc(record.title) + '</span></label>').join("") + '<p class="field-help">Only likely candidates are shown. FileGRC checks retained material and dates when you submit. Approval can use independently reviewed configuration proof collected earlier. Cancellation needs proof of the cancellation event.</p></fieldset>';
}

function checkedFormValues(form, name) {
  return [...form.querySelectorAll('input[name="' + name + '"]:checked')].map((input) => input.value);
}

function openReportingRouteApproval(entry) {
  const proposalCommit = entry.proposalCommit;
  if (!proposalCommit) { showError("Commit the exact Reporting Channel Set proposal, then reload its review before approval."); return; }
  const appointments = reportingRouteAppointmentOptions(entry);
  const predecessor = entry.record.predecessorId
    ? state.resources.find(({ record }) => record.id === entry.record.predecessorId && record.type === "reporting-route-set" && record.status === "approved")
    : null;
  const predecessorAppointments = predecessor ? reportingRouteAppointmentOptions(predecessor) : [];
  const nowLocal = localDateTimeInput(new Date(), state.workspace.timezone);
  const tomorrow = new Date(Date.now() + 86_400_000);
  const defaultEffective = predecessor
    ? nowLocal
    : localDateTimeInput(tomorrow, state.workspace.timezone, true);
  const approvalActionLabel = state.repository?.mode === "trunk" && !state.repository?.developmentOverride
    ? "Approve and commit"
    : "Approve (commit required)";
  const dialog = document.createElement("dialog");
  dialog.className = "editor";
  dialog.innerHTML = '<form><div class="dialog-head"><div><p class="kicker">Reporting channel approval</p><h2>' + esc(approvalActionLabel) + '</h2></div><button type="button" class="icon-button" data-dismiss aria-label="Close">×</button></div><p>Approve the exact normal and fallback channels proposed at <code>' + esc(proposalCommit.slice(0, 8)) + '</code>. FileGRC records the actual approval and effective times; Git records when this approval is committed.</p><div class="form-grid"><label class="field-group full"><span>Approval authority <span class="required-mark">Required</span></span><select name="approvalAppointmentId" required><option value="">Select an Appointment</option>' + appointments.map(({ record }) => '<option value="' + esc(record.id) + '">' + esc(record.title) + '</option>').join("") + '</select></label>' + reportingRouteEvidenceField(entry.record.id, "evidenceIds", "Approval evidence") + '<label class="field-group"><span>Approved at <span class="required-mark">Required</span></span><input name="approvedAt" type="datetime-local" step="1" required value="' + esc(nowLocal) + '"></label><label class="field-group"><span>Effective at <span class="required-mark">Required</span></span><input name="effectiveAt" type="datetime-local" step="1" required value="' + esc(defaultEffective) + '"></label>' + (predecessor ? '<div class="field-group full"><span>Predecessor cutover</span><p class="field-help">Approving this successor also cancels ' + esc(predecessor.record.title) + ' at the effective time.</p></div><label class="field-group full"><span>Predecessor cancellation authority <span class="required-mark">Required</span></span><select name="predecessorCancellationAppointmentId" required><option value="">Select an Appointment</option>' + predecessorAppointments.map(({ record }) => '<option value="' + esc(record.id) + '">' + esc(record.title) + '</option>').join("") + '</select></label>' + reportingRouteEvidenceField(predecessor.record.id, "predecessorCancellationEvidenceIds", "Predecessor cancellation evidence") : "") + '<label class="field-group full confirmation"><input type="checkbox" name="confirm" required><span>I reviewed this proposal and confirm these are the actual approval and effective times in ' + esc(state.workspace.timezone) + '.</span></label></div><div class="dialog-error" role="alert"></div><div class="dialog-actions"><span class="save-status" role="status"></span><button type="button" class="button" data-dismiss>Cancel</button><button type="submit" class="button primary">' + esc(approvalActionLabel) + '</button></div></form>';
  document.body.append(dialog);
  dialog.showModal();
  dialog.querySelectorAll("[data-dismiss]").forEach((button) => button.addEventListener("click", () => dialog.close()));
  dialog.addEventListener("close", () => dialog.remove());
  dialog.querySelector("form").addEventListener("submit", (event) => {
    event.preventDefault();
    const form = event.currentTarget;
    if (!form.reportValidity()) return;
    const evidenceIds = checkedFormValues(form, "evidenceIds");
    const predecessorEvidenceIds = checkedFormValues(form, "predecessorCancellationEvidenceIds");
    if (!evidenceIds.length || (predecessor && !predecessorEvidenceIds.length)) {
      form.querySelector(".dialog-error").textContent = "Select fixed, verified Evidence for each approval or cancellation event.";
      return;
    }
    try {
      mutateReportingRouteSet("approve", {
        routeSetId: entry.record.id,
        proposalCommit,
        approvalAppointmentId: form.elements.approvalAppointmentId.value,
        evidenceIds,
        approvedAt: zonedTimestampFromLocal(form.elements.approvedAt.value, state.workspace.timezone),
        effectiveAt: zonedTimestampFromLocal(form.elements.effectiveAt.value, state.workspace.timezone),
        timezone: state.workspace.timezone,
        expectedRevision: entry.revision,
        ...(predecessor ? {
          predecessorCancellationAppointmentId: form.elements.predecessorCancellationAppointmentId.value,
          predecessorCancellationEvidenceIds: predecessorEvidenceIds,
          predecessorExpectedRevision: predecessor.revision
        } : {})
      }, dialog);
    } catch (error) { form.querySelector(".dialog-error").textContent = error.message; }
  });
}

function openReportingRouteCancellation(entry) {
  const appointments = reportingRouteAppointmentOptions(entry);
  const dialog = document.createElement("dialog");
  dialog.className = "editor";
  dialog.innerHTML = '<form><div class="dialog-head"><div><p class="kicker">Reporting channel cancellation</p><h2>Cancel this revision</h2></div><button type="button" class="icon-button" data-dismiss aria-label="Close">×</button></div><p>Use cancellation for a stopped revision. Create a successor when either channel changes.</p><div class="form-grid"><label class="field-group full"><span>Cancellation authority <span class="required-mark">Required</span></span><select name="approvalAppointmentId" required><option value="">Select an Appointment</option>' + appointments.map(({ record }) => '<option value="' + esc(record.id) + '">' + esc(record.title) + '</option>').join("") + '</select></label>' + reportingRouteEvidenceField(entry.record.id, "evidenceIds", "Cancellation evidence") + '<label class="field-group"><span>Canceled at <span class="required-mark">Required</span></span><input name="canceledAt" type="datetime-local" step="1" required value="' + esc(localDateTimeInput(new Date(), state.workspace.timezone)) + '"></label><label class="field-group full"><span>Reason <span class="required-mark">Required</span></span><textarea name="reason" required></textarea></label></div><div class="dialog-error" role="alert"></div><div class="dialog-actions"><span class="save-status" role="status"></span><button type="button" class="button" data-dismiss>Cancel</button><button type="submit" class="button danger">Cancel channel set</button></div></form>';
  document.body.append(dialog);
  dialog.showModal();
  dialog.querySelectorAll("[data-dismiss]").forEach((button) => button.addEventListener("click", () => dialog.close()));
  dialog.addEventListener("close", () => dialog.remove());
  dialog.querySelector("form").addEventListener("submit", (event) => {
    event.preventDefault();
    const form = event.currentTarget;
    if (!form.reportValidity()) return;
    const evidenceIds = checkedFormValues(form, "evidenceIds");
    if (!evidenceIds.length) {
      form.querySelector(".dialog-error").textContent = "Select fixed, verified Evidence for the cancellation event.";
      return;
    }
    try {
      mutateReportingRouteSet("cancel", {
        routeSetId: entry.record.id,
        approvalAppointmentId: form.elements.approvalAppointmentId.value,
        evidenceIds,
        canceledAt: zonedTimestampFromLocal(form.elements.canceledAt.value, state.workspace.timezone),
        timezone: state.workspace.timezone,
        reason: form.elements.reason.value,
        expectedRevision: entry.revision
      }, dialog);
    } catch (error) { form.querySelector(".dialog-error").textContent = error.message; }
  });
}

function localDateTimeInput(date, timezone, midnight = false) {
  const parts = Object.fromEntries(new Intl.DateTimeFormat("en-CA", {
    timeZone: timezone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hourCycle: "h23"
  }).formatToParts(date).map(({ type, value }) => [type, value]));
  return parts.year + "-" + parts.month + "-" + parts.day + "T" + (midnight ? "00:00:00" : parts.hour + ":" + parts.minute + ":" + parts.second);
}

function zonedTimestampFromLocal(value, timezone) {
  value = /^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}$/.test(value) ? value + ":00" : value;
  const desired = new Date(value + "Z");
  if (Number.isNaN(desired.getTime())) throw new Error("A valid local date and time is required.");
  let instant = desired;
  for (let attempt = 0; attempt < 4; attempt += 1) {
    const represented = new Date(localDateTimeInput(instant, timezone) + "Z");
    instant = new Date(instant.getTime() + desired.getTime() - represented.getTime());
  }
  if (localDateTimeInput(instant, timezone) !== value) throw new Error("The selected local time does not exist in " + timezone + ".");
  const zoneLocalAsUtc = new Date(localDateTimeInput(instant, timezone) + "Z");
  const offsetMinutes = Math.round((zoneLocalAsUtc.getTime() - instant.getTime()) / 60_000);
  const sign = offsetMinutes < 0 ? "-" : "+";
  const absolute = Math.abs(offsetMinutes);
  const offset = sign + String(Math.floor(absolute / 60)).padStart(2, "0") + ":" + String(absolute % 60).padStart(2, "0");
  return value + offset;
}

function resourceGuide(type, pageGuidance = null) {
  const definition = state.model.resources[type];
  const guidance = definition?.guidance;
  if (!definition || !guidance) return "";
  const instructions = pageGuidance?.instructions || RESOURCE_GUIDE_INSTRUCTIONS[type] || definition.description;
  const sources = (guidance.sourceResourceIds || [])
    .map((id) => state.resources.find(({ record }) => record.id === id))
    .filter(Boolean);
  const sourceLinks = sources.length
    ? '<div class="guide-links">' + sources.map(({ record }) => '<a href="#/resource/' + encodeURIComponent(record.type) + '/' + encodeURIComponent(record.id) + '">' + esc(record.title) + '</a>').join("") + '</div>'
    : "";
  const reviewPoints = guidance.reviewPoints || [];
  const reviewGuide = reviewPoints.length
    ? '<div class="guide-review"><span>When reviewing</span><ul>' + reviewPoints.map((point) => '<li>' + esc(point) + '</li>').join("") + '</ul></div>'
    : "";
  const output = pageGuidance?.output || RESOURCE_GUIDE_OUTPUTS[type] || 'A validated ' + definition.title + ' record.';
  return '<section class="page-guide resource-guide-popover" id="resource-guide" role="dialog" aria-label="How to use ' + esc(definition.pluralTitle) + '" hidden><div><span>Do now</span><p>' + esc(instructions) + '</p></div><div><span>Output</span><p>' + esc(output) + '</p></div><div><span>Policy basis</span><p>' + esc(guidance.policyBasis) + '</p>' + sourceLinks + '</div>' + reviewGuide + '</section>';
}

function setupResourceGuide(main) {
  const trigger = main.querySelector("#resource-guide-trigger");
  const guide = main.querySelector("#resource-guide");
  if (!trigger || !guide) return () => {};
  const listeners = new AbortController();
  const options = { signal: listeners.signal };
  let pinned = false;
  let hideTimer = null;
  const cancelHide = () => {
    if (hideTimer !== null) window.clearTimeout(hideTimer);
    hideTimer = null;
  };
  const position = () => {
    const pageElement = main.querySelector(".page");
    const page = pageElement?.getBoundingClientRect();
    const header = trigger.closest(".page-intro")?.getBoundingClientRect();
    if (!pageElement || !page || !header) return;
    const pageStyle = getComputedStyle(pageElement);
    const paddingLeft = Number.parseFloat(pageStyle.paddingLeft) || 0;
    const paddingRight = Number.parseFloat(pageStyle.paddingRight) || 0;
    const left = Math.max(15, page.left + paddingLeft);
    const contentWidth = page.width - paddingLeft - paddingRight;
    const top = Math.max(10, Math.min(header.bottom + 10, window.innerHeight - 90));
    guide.style.left = left + "px";
    guide.style.top = top + "px";
    guide.style.width = Math.max(240, Math.min(contentWidth, window.innerWidth - left - 15)) + "px";
    guide.style.maxHeight = Math.max(120, window.innerHeight - top - 15) + "px";
  };
  const show = () => {
    cancelHide();
    guide.hidden = false;
    trigger.setAttribute("aria-expanded", "true");
    position();
  };
  const hide = (force = false) => {
    cancelHide();
    if (pinned && !force) return;
    guide.hidden = true;
    trigger.setAttribute("aria-expanded", "false");
  };
  const scheduleHide = () => {
    cancelHide();
    hideTimer = window.setTimeout(() => hide(), 160);
  };
  trigger.addEventListener("mouseenter", show, options);
  trigger.addEventListener("mouseleave", scheduleHide, options);
  trigger.addEventListener("focus", show, options);
  trigger.addEventListener("blur", scheduleHide, options);
  trigger.addEventListener("click", (event) => {
    event.preventDefault();
    pinned = !pinned;
    if (pinned) show();
    else hide(true);
  }, options);
  guide.addEventListener("mouseenter", cancelHide, options);
  guide.addEventListener("mouseleave", scheduleHide, options);
  guide.addEventListener("focusin", cancelHide, options);
  guide.addEventListener("focusout", scheduleHide, options);
  document.addEventListener("pointerdown", (event) => {
    if (guide.hidden || trigger.contains(event.target) || guide.contains(event.target)) return;
    pinned = false;
    hide(true);
  }, options);
  document.addEventListener("keydown", (event) => {
    if (event.key !== "Escape" || guide.hidden) return;
    pinned = false;
    hide(true);
    trigger.focus({ preventScroll: true });
  }, options);
  window.addEventListener("resize", position, options);
  return () => {
    cancelHide();
    listeners.abort();
  };
}

function rendererSettingsEntry() {
  return state.resources.find(({ record }) => record.type === "renderer-settings");
}

function maybeRequestOnboarding() {
  if (!state.readOnly && rendererSettingsEntry()?.record.showOnboarding === true && !initialSetupSystem()) {
    queueMicrotask(requestOnboarding);
  }
}

function requestOnboarding({ setupOnly = false } = {}) {
  if (state.readOnly || onboardingDialog || !rendererSettingsEntry()) return;
  if (parseRoute().name !== "home") {
    history.replaceState(null, "", "#/");
    render();
  }
  onboardingStep = setupOnly ? onboardingSteps().length - 1 : 0;
  onboardingSetupOnly = setupOnly;
  onboardingDraft = initialOnboardingDraft();
  onboardingBusy = false;
  onboardingShade = document.createElement("div");
  onboardingShade.className = "onboarding-shade";
  onboardingShade.setAttribute("aria-hidden", "true");
  onboardingShade.innerHTML = "<span></span><span></span><span></span><span></span>";
  document.body.append(onboardingShade);
  onboardingDialog = document.createElement("dialog");
  onboardingDialog.className = "onboarding-dialog";
  onboardingDialog.setAttribute("aria-labelledby", "onboarding-title");
  document.body.append(onboardingDialog);
  onboardingDialog.showModal();
  onboardingDialog.addEventListener("cancel", (event) => {
    event.preventDefault();
    cancelOnboarding();
  });
  onboardingDialog.addEventListener("close", () => {
    clearOnboardingFocus();
    onboardingShade?.remove();
    onboardingShade = null;
    onboardingDialog.remove();
    onboardingDialog = null;
    onboardingDraft = null;
    onboardingBusy = false;
    onboardingSetupOnly = false;
    onboardingPendingDraft = false;
  });
  renderOnboardingStep();
}

function initialOnboardingDraft() {
  const program = activeProgram();
  const system = initialSetupSystem();
  const owner = resourcesOfType("person").find(({ record }) => record.status === "active")?.record;
  return {
    systemId: system?.id || "",
    serviceName: system?.title || "",
    scope: system?.boundary || system?.description || "",
    ownerId: system?.ownerIds?.[0] || owner?.id || "",
    criticality: system?.criticality || "high",
    classificationId: system?.classificationId || defaultClassificationId(),
    internetExposed: system?.internetExposed === false ? "false" : "true",
    programGoal: programGoalFromKind(program.assuranceGoal)
  };
}

function onboardingSteps() {
  const files = {
    target: ".repo-chip",
    kicker: "Mental model",
    title: "Files are the program",
    body: "Source files live under data/. The UI, CLI, and direct edits change the same files. Git records the history.",
    points: [
      "JSON holds fields. Markdown holds long-form content.",
      "Record status tracks approval.",
      "Trunk-mode browser saves validate, commit, and push."
    ]
  };
  const path = {
    target: ".readiness-map",
    kicker: "Program model",
    title: "Follow the audit chain",
    body: "Follow five steps. Each page shows the next decision.",
  };
  const operation = {
    target: ".obligation-panel",
    kicker: "Program operation",
    title: "Run work and record changes",
    body: "Work Queue holds scheduled and assigned tasks. Policy Events add tasks when a listed change occurs.",
    points: [
      "Open a task to see its owner, due date, and proof.",
      "Record events after they happen."
    ]
  };
  const auditPath = {
    target: null,
    kicker: "Report goal and audit",
    title: "Choose a goal",
    body: "SOC 2 is an independent CPA report on controls tied to selected Trust Services Criteria.",
    sections: [
      {
        title: "Type 1",
        body: "Design and implementation at a point in time. Optional before Type 2."
      },
      {
        title: "Type 2",
        body: "Operation across a period. Evidence and populations must cover it."
      }
    ],
    afterSections: "FileGRC prepares the records and evidence packet. The CPA tests and reports."
  };
  const setup = {
    target: null,
    kicker: "Initial scope",
    title: "Describe the service in scope",
    body: "Create the first System and choose the program goal."
  };
  return [
    files,
    path,
    operation,
    auditPath,
    setup
  ];
}

function renderOnboardingStep() {
  if (!onboardingDialog) return;
  const steps = onboardingSteps();
  const step = steps[onboardingStep];
  clearOnboardingFocus();
  const progress = steps.map((_, index) => '<span class="' + (index <= onboardingStep ? "active" : "") + '"></span>').join("");
  const explanation = step.sections
    ? '<div class="onboarding-sections">' + step.sections.map((section) => '<section><strong>' + esc(section.title) + '</strong><p>' + esc(section.body) + '</p></section>').join("") + '</div>'
    : step.points ? '<ul class="onboarding-points">' + step.points.map((point) => '<li>' + esc(point) + '</li>').join("") + '</ul>'
      : "";
  const description = (Array.isArray(step.body) ? step.body : [step.body]).map((paragraph) => '<p class="onboarding-body">' + esc(paragraph) + '</p>').join("");
  const afterSections = step.afterSections ? '<p class="onboarding-body onboarding-after-sections">' + esc(step.afterSections) + '</p>' : "";
  const body = onboardingStep === steps.length - 1
    ? onboardingSetupForm()
    : description + explanation + afterSections;
  const finalActions = onboardingStep === steps.length - 1
    ? '<span class="onboarding-save-status" role="status" aria-live="polite"></span><button class="button" type="button" data-onboarding="draft">Save as planned</button><button class="button primary" type="button" data-onboarding="next">Confirm scope</button>'
    : '<button class="button primary" type="button" data-onboarding="next">Next</button>';
  onboardingDialog.innerHTML = '<div class="onboarding-progress" style="--onboarding-step-count:' + steps.length + '" aria-label="Onboarding step ' + (onboardingStep + 1) + ' of ' + steps.length + '">' + progress + '</div><div class="onboarding-scroll"><div class="onboarding-head"><p class="kicker">' + esc(step.kicker) + ' · ' + (onboardingStep + 1) + ' of ' + steps.length + '</p><h2 id="onboarding-title">' + esc(titleCase(step.title)) + '</h2></div>' + body + '<div class="dialog-error" role="alert"></div></div><div class="dialog-actions onboarding-actions"><button class="button text-button onboarding-skip" type="button" data-onboarding="skip">' + (onboardingSetupOnly ? "Close" : "Skip onboarding") + '</button>' + (onboardingStep ? '<button class="button" type="button" data-onboarding="back">Back</button>' : "") + finalActions + '</div>';
  onboardingDialog.querySelector('[data-onboarding="skip"]').addEventListener("click", onboardingSetupOnly ? closeOnboarding : cancelOnboarding);
  onboardingDialog.querySelector('[data-onboarding="back"]')?.addEventListener("click", () => {
    captureOnboardingForm();
    onboardingStep -= 1;
    renderOnboardingStep();
  });
  onboardingDialog.querySelector('[data-onboarding="next"]').addEventListener("click", () => {
    if (onboardingStep === steps.length - 1) saveOnboarding(false);
    else {
      onboardingStep += 1;
      renderOnboardingStep();
    }
  });
  onboardingDialog.querySelector('[data-onboarding="draft"]')?.addEventListener("click", () => saveOnboarding(true));
  const target = onboardingTarget(step);
  if (target) {
    target.classList.add("onboarding-focus");
    const rect = target.getBoundingClientRect();
    const dialogWidth = onboardingDialog.offsetWidth;
    const fitsBeside = rect.right + 18 + dialogWidth <= window.innerWidth - 16 || rect.left - dialogWidth - 18 >= 16;
    target.scrollIntoView({ block: fitsBeside ? "center" : "start" });
  }
  requestAnimationFrame(() => {
    positionOnboardingDialog(target);
    positionOnboardingShade(target);
  });
  (onboardingStep === steps.length - 1
    ? onboardingDialog.querySelector('input[name="serviceName"]')
    : onboardingDialog.querySelector('[data-onboarding="next"]'))?.focus();
}

function onboardingSetupForm() {
  const people = resourcesOfType("person").filter(({ record }) => record.status === "active");
  const resourceClassifications = resourcesOfType("classification")
    .filter(({ record }) => record.status === "active")
    .map(({ record }) => record.id);
  const classifications = resourceClassifications.length
    ? resourceClassifications
    : Object.keys(state.workspace.classificationDefinitions || {});
  if (onboardingDraft.classificationId && !classifications.includes(onboardingDraft.classificationId)) {
    classifications.push(onboardingDraft.classificationId);
  }
  const gitStatus = state.repository?.mode === "trunk"
    ? '<div class="onboarding-git-status ' + (state.repository.status === "synced" ? "" : "warning") + '"><span class="status-dot ' + repositoryStatusTone(state.repository.status) + '"></span><span><strong>' + esc(state.repository.label) + '</strong><small>' + esc(state.repository.status === "synced" ? "Completing onboarding will save its related Workspace, Program, System, Component, and renderer changes in one local commit, then push it in the background." : state.repository.message) + '</small></span></div>'
    : state.git.available && state.git.branch
      ? '<div class="onboarding-git-status"><span class="status-dot good"></span><span><strong>Manual repository mode</strong><small>Setup changes will stay local until you commit and synchronize them.</small></span></div>'
      : '<div class="onboarding-git-status warning"><span class="status-dot warn"></span><span><strong>Git setup needed</strong><small>Manual-mode writes still work, but Git history is unavailable until the repository is configured.</small></span></div>';
  return '<p class="onboarding-body">' + esc(onboardingSteps().at(-1).body) + '</p>' + gitStatus + '<form id="onboarding-setup" class="onboarding-form"><label class="wide"><span>Service name</span><input name="serviceName" required maxlength="200" value="' + esc(onboardingDraft.serviceName) + '" placeholder="Customer-facing application"></label><label class="wide"><span>Scope description</span><textarea name="scope" required maxlength="2000" placeholder="What the service does and which production boundary is in scope">' + esc(onboardingDraft.scope) + '</textarea></label><label><span>Accountable owner</span><select name="ownerId" required><option value="">Select</option>' + people.map(({ record }) => '<option value="' + esc(record.id) + '" ' + (record.id === onboardingDraft.ownerId ? "selected" : "") + '>' + esc(record.title) + '</option>').join("") + '</select></label><label><span>Business criticality</span><select name="criticality" required>' + ["low", "medium", "high", "critical"].map((value) => '<option value="' + value + '" ' + (value === onboardingDraft.criticality ? "selected" : "") + '>' + esc(properCase(value)) + '</option>').join("") + '</select></label><label><span>Highest data classification</span><select name="classificationId" required>' + classifications.map((value) => '<option value="' + esc(value) + '" ' + (value === onboardingDraft.classificationId ? "selected" : "") + '>' + esc(properCase(value)) + '</option>').join("") + '</select></label><label><span>Internet exposed</span><select name="internetExposed" required><option value="true" ' + (onboardingDraft.internetExposed === "true" ? "selected" : "") + '>Yes</option><option value="false" ' + (onboardingDraft.internetExposed === "false" ? "selected" : "") + '>No</option></select></label><label class="wide"><span>Program goal</span><select name="programGoal" required><option value="none" ' + (onboardingDraft.programGoal === "none" ? "selected" : "") + '>No assurance goal yet</option><option value="readiness" ' + (onboardingDraft.programGoal === "readiness" ? "selected" : "") + '>Program readiness</option><option value="type-1" ' + (onboardingDraft.programGoal === "type-1" ? "selected" : "") + '>SOC 2 Type 1</option><option value="type-2" ' + (onboardingDraft.programGoal === "type-2" ? "selected" : "") + '>SOC 2 Type 2</option></select><small>Sets management intent. Audits and report periods are separate.</small></label></form><p class="onboarding-write-note">Planned saves a draft. Confirm scope activates it. Both add it to the Program.</p>';
}

function captureOnboardingForm() {
  const form = onboardingDialog?.querySelector("#onboarding-setup");
  if (!form) return;
  const data = new FormData(form);
  for (const name of ["serviceName", "scope", "ownerId", "criticality", "classificationId", "internetExposed", "programGoal"]) {
    onboardingDraft[name] = String(data.get(name) || "").trim();
  }
}

async function saveOnboarding(draft = false) {
  if (onboardingBusy) return;
  const form = onboardingDialog?.querySelector("#onboarding-setup");
  if (!form?.reportValidity()) return;
  captureOnboardingForm();
  setOnboardingBusy(true, draft ? "Saving draft…" : "Completing…");
  try {
    const response = await localFetch("/api/setup", {
      method: "POST",
      headers: { "content-type": "application/json", prefer: "respond-async" },
      body: JSON.stringify({
        serviceName: onboardingDraft.serviceName,
        boundary: onboardingDraft.scope,
        ownerId: onboardingDraft.ownerId,
        criticality: onboardingDraft.criticality,
        classificationId: onboardingDraft.classificationId,
        internetExposed: onboardingDraft.internetExposed === "true",
        programGoal: onboardingDraft.programGoal,
        systemId: onboardingDraft.systemId,
        draft
      })
    });
    if (!response.ok) throw new Error(await responseMessage(response));
    const result = await response.json();
    applyMutationState(result);
    if (result.synchronization?.pushError) {
      onboardingDraft.systemId = result.system?.id || onboardingDraft.systemId;
      onboardingPendingDraft = draft;
      setOnboardingBusy(false);
      showOnboardingError(result.synchronization.pushError, true);
      return;
    }
    closeOnboarding();
    history.replaceState(null, "", draft ? "#/" : "#/stage/scope");
    render();
  } catch (error) {
    setOnboardingBusy(false);
    showOnboardingError(error.message);
  }
}

function showOnboardingError(message, retrySync = false) {
  const errorNode = onboardingDialog?.querySelector(".dialog-error");
  if (!errorNode) return;
  errorNode.textContent = message;
  if (!retrySync) return;
  onboardingDialog.querySelectorAll("button,input,select,textarea").forEach((control) => { control.disabled = true; });
  const retry = document.createElement("button");
  retry.type = "button";
  retry.className = "button onboarding-retry-sync";
  retry.textContent = "Retry sync";
  retry.disabled = false;
  retry.addEventListener("click", retryOnboardingSync);
  errorNode.append(document.createElement("br"), retry);
}

async function retryOnboardingSync() {
  if (onboardingBusy) return;
  setOnboardingBusy(true, "Retrying sync…");
  try {
    const response = await localFetch("/api/git/retry-sync", { method: "POST" });
    if (!response.ok) throw new Error(await responseMessage(response));
    const result = await response.json();
    if (!result.state) throw new Error("The sync response did not include the current workspace state.");
    state = result.state;
    const draft = onboardingPendingDraft;
    closeOnboarding();
    history.replaceState(null, "", draft ? "#/" : "#/stage/scope");
    render();
  } catch (error) {
    setOnboardingBusy(false);
    showOnboardingError(error.message, true);
  }
}

async function cancelOnboarding() {
  if (!onboardingDialog || onboardingBusy) return;
  setOnboardingBusy(true, "Skipping…");
  try {
    await persistOnboardingPreference(false);
    closeOnboarding();
    render();
  } catch (error) {
    setOnboardingBusy(false);
    const errorNode = onboardingDialog?.querySelector(".dialog-error");
    if (errorNode) errorNode.textContent = error.message;
  }
}

async function persistOnboardingPreference(showOnboarding) {
  const entry = rendererSettingsEntry();
  if (!entry) throw new Error("Renderer settings are unavailable.");
  applyMutationState(await writeRendererSettingsResource({ ...entry.record, showOnboarding }, entry));
}

async function writeRendererSettingsResource(record, entry) {
  const url = entry
    ? "/api/resource/" + encodeURIComponent(record.type) + "/" + encodeURIComponent(record.id)
    : "/api/resources";
  const response = await localFetch(url, {
    method: entry ? "PUT" : "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ record, revision: entry?.revision })
  });
  if (!response.ok) throw new Error(await responseMessage(response));
  return response.json();
}

function setOnboardingBusy(busy, label = "") {
  if (!onboardingDialog) return;
  clearTimeout(onboardingStillWorkingTimer);
  onboardingStillWorkingTimer = null;
  onboardingBusy = busy;
  onboardingDialog.querySelectorAll("button,input,select,textarea").forEach((control) => { control.disabled = busy; });
  const next = onboardingDialog.querySelector('[data-onboarding="next"]');
  const draft = onboardingDialog.querySelector('[data-onboarding="draft"]');
  const skip = onboardingDialog.querySelector('[data-onboarding="skip"]');
  const retry = onboardingDialog.querySelector(".onboarding-retry-sync");
  const active = label === "Saving draft…" ? draft : label === "Skipping…" ? skip : label === "Retrying sync…" ? retry : next;
  if (busy && active && label) setLoadingContent(active, label);
  if (busy && onboardingStep === onboardingSteps().length - 1) {
    onboardingStillWorkingTimer = setTimeout(() => {
      const status = onboardingDialog?.querySelector(".onboarding-save-status");
      if (status) status.textContent = "Still working. Git sync and workspace checks can take a moment.";
    }, 1_500);
  }
  if (!busy) renderOnboardingStep();
}

function positionOnboardingDialog(target) {
  if (!onboardingDialog) return;
  const viewportPadding = 16;
  const gap = 18;
  const width = onboardingDialog.offsetWidth;
  const height = onboardingDialog.offsetHeight;
  let left = Math.max(viewportPadding, (window.innerWidth - width) / 2);
  let top = Math.max(viewportPadding, (window.innerHeight - height) / 2);
  if (target) {
    const rect = target.getBoundingClientRect();
    const right = rect.right + gap;
    const leftSide = rect.left - width - gap;
    const below = rect.bottom + gap;
    const above = rect.top - height - gap;
    const beside = right + width <= window.innerWidth - viewportPadding || leftSide >= viewportPadding;
    if (right + width <= window.innerWidth - viewportPadding) left = right;
    else if (leftSide >= viewportPadding) left = leftSide;
    else {
      left = Math.min(
        Math.max(viewportPadding, rect.left + (rect.width - width) / 2),
        Math.max(viewportPadding, window.innerWidth - width - viewportPadding)
      );
      if (below + height <= window.innerHeight - viewportPadding) top = below;
      else if (above >= viewportPadding) top = above;
    }
    if (beside) {
      top = Math.min(Math.max(viewportPadding, rect.top), Math.max(viewportPadding, window.innerHeight - height - viewportPadding));
    }
  }
  onboardingDialog.style.left = Math.round(left) + "px";
  onboardingDialog.style.top = Math.round(top) + "px";
}

function positionCurrentOnboarding() {
  if (!onboardingDialog) return;
  const target = onboardingTarget(onboardingSteps()[onboardingStep]);
  positionOnboardingDialog(target);
  positionOnboardingShade(target);
}

function onboardingTarget(step) {
  const selectors = Array.isArray(step?.target) ? step.target : [step?.target];
  for (const selector of selectors.filter(Boolean)) {
    const target = root.querySelector(selector);
    if (!target) continue;
    const style = getComputedStyle(target);
    const rect = target.getBoundingClientRect();
    if (style.display !== "none" && style.visibility !== "hidden" && rect.width > 0 && rect.height > 0) return target;
  }
  return null;
}

function positionOnboardingShade(target) {
  if (!onboardingShade) return;
  const panels = [...onboardingShade.children];
  const viewportWidth = window.innerWidth;
  const viewportHeight = window.innerHeight;
  if (!target) {
    setShadePanel(panels[0], 0, 0, viewportWidth, viewportHeight);
    panels.slice(1).forEach((panel) => setShadePanel(panel, 0, 0, 0, 0));
    return;
  }
  const gap = 11;
  const rect = target.getBoundingClientRect();
  const holeLeft = Math.max(0, Math.min(viewportWidth, rect.left - gap));
  const holeTop = Math.max(0, Math.min(viewportHeight, rect.top - gap));
  const holeRight = Math.max(holeLeft, Math.min(viewportWidth, rect.right + gap));
  const holeBottom = Math.max(holeTop, Math.min(viewportHeight, rect.bottom + gap));
  setShadePanel(panels[0], 0, 0, viewportWidth, holeTop);
  setShadePanel(panels[1], 0, holeBottom, viewportWidth, viewportHeight - holeBottom);
  setShadePanel(panels[2], 0, holeTop, holeLeft, holeBottom - holeTop);
  setShadePanel(panels[3], holeRight, holeTop, viewportWidth - holeRight, holeBottom - holeTop);
}

function setShadePanel(panel, left, top, width, height) {
  Object.assign(panel.style, {
    left: Math.round(left) + "px",
    top: Math.round(top) + "px",
    width: Math.max(0, Math.round(width)) + "px",
    height: Math.max(0, Math.round(height)) + "px"
  });
}

function clearOnboardingFocus() {
  root.querySelectorAll(".onboarding-focus").forEach((element) => element.classList.remove("onboarding-focus"));
}

function closeOnboarding() {
  if (!onboardingDialog) return;
  clearTimeout(onboardingStillWorkingTimer);
  onboardingStillWorkingTimer = null;
  onboardingBusy = false;
  clearOnboardingFocus();
  onboardingDialog.close();
}

function programGoalFromKind(kind) {
  if (kind === "soc-2-type-1") return "type-1";
  if (kind === "soc-2-type-2") return "type-2";
  if (kind === "readiness") return "readiness";
  return "none";
}

function approvedRetentionRulePanel(rule) {
  if (!rule) return "";
  const hidden = new Set(["id", "type", "title", "tags", "reviewedSourceRevisions", "approvedByIds", "approvedOn", "statusTransition", "supersedesId"]);
  const values = Object.entries(rule).filter(([name, value]) => !hidden.has(name) && value !== undefined && value !== null && value !== "" && (!Array.isArray(value) || value.length));
  return '<details class="approved-retention-rule" open><summary>Approved rule being applied</summary><p>These are the approved values. Pending schedule edits do not change the rule applied here.</p><dl class="metadata">' + values.map(([name, value]) => '<div><dt>' + esc(fieldLabel("retention-schedule-item", name)) + '</dt><dd>' + (name === "retentionPeriod" ? esc(retentionPeriodLabel(value)) : name === "cutoff" ? esc(retentionCutoffLabel(value)) : formatValue(value, name, "retention-schedule-item", false, rule)) + '</dd></div>').join("") + '</dl></details>';
}

function openEditor(type, entry = null, options = {}) {
  if (type === "approval-change-assessment" && !entry) options.approvalChangeAssessment = true;
  if (type === "control-coverage-review" && !entry) options.controlCoverageReview = true;
  const definition = state.model.resources[type];
  const fields = { ...state.model.commonFields, ...definition.fields };
  const record = structuredClone(entry?.record || seedRecord(type, definition));
  const markdownDefinitions = dedicatedMarkdownDefinitions(type);
  if (!entry && options.seed) {
    Object.assign(record, options.seed);
    record.id ||= createResourceId(type, record.title, state.resources.map(({ record: existing }) => existing.id));
  }
  const required = new Set([
    ...Object.entries(state.model.commonFields).filter(([, field]) => field.required).map(([name]) => name),
    ...(definition.required || [])
  ]);
  const oneOfGroups = (definition.oneOf || []).map((group) => (
    Array.isArray(group) ? { fields: group } : group
  ));
  const oneOf = new Set(oneOfGroups.flatMap((group) => group.fields || []).filter((name) => !name.startsWith("$markdown:")));
  const hiddenFields = type === "retention-schedule-item" && modelSupports("retention-schedule-approval")
    ? new Set(["approvedByIds", "approvedOn"])
    : type === "retention-application" ? new Set(["ruleRevision", "approvalRevision", "approvalCommit", "reviewedScopeRevisions", ...(options.retentionApplication ? ["ruleId", "approvalId"] : [])])
    : type === "approval-change-assessment" ? new Set(["approvalRevision", "decisionRevisions", "sourceCommit"])
    : type === "control-coverage-review" ? new Set(["sourceCommit", "sourceRevisions", "proofRevisions"]) : new Set();
  const activeOneOf = new Set(oneOfGroups
    .filter((group) => !group.when || conditionMatches(record, group.when))
    .flatMap((group) => group.fields || []));
  const names = [...new Set([
    "title",
    ...required,
    ...(definition.listFields || []),
    ...(definition.formFields || []),
    ...Object.entries(fields).filter(([, field]) => field.relation || field.relationGroup).map(([name]) => name),
    ...Object.entries(fields).filter(([, field]) => field.requiredWhen).map(([name]) => name),
    ...oneOf
  ])].filter((name) => (
    !["id", "type"].includes(name)
    && !hiddenFields.has(name)
    && fields[name]
    && !(options.occurrenceReview && ["members", "expectedCount", "completedCount", "conclusion"].includes(name))
  ));
  const dialog = document.createElement("dialog");
  dialog.className = "editor";
  dialog.setAttribute("aria-labelledby", "resource-editor-title");
  const activeMarkdown = markdownDefinitions.filter((markdown) => (
    markdown.required || markdown.requiredWhen || markdown.oneOf || !entry || entry.content?.[markdown.name]
  ));
  const recordContent = recordContentDefinition(type);
  const recordContentItem = recordContent ? entry?.content?.[recordContent.slot] : null;
  const editorDescription = options.description
    || implementationEditorDescription(type)
    || conciseResourceDescription(definition)
    || "Fill the core fields below. Git will record the author, time, reason, and diff when you commit this file.";
  dialog.innerHTML = '<form><div class="dialog-head"><div><p class="kicker">' + (entry ? "Edit record" : options.actionCompletion ? "Complete assigned work" : options.obligationCompletion ? "Record obligation work" : "Create record") + '</p><h2 id="resource-editor-title">' + esc(titleCase(entry?.record.title || record.title || definition.title)) + '</h2></div><button type="button" class="icon-button" data-editor-dismiss aria-label="Close">×</button></div><p>' + esc(editorDescription) + '</p>' + approvedRetentionRulePanel(options.approvedRule) + resourceReviewCriteria(type, true) + (options.occurrenceReview ? occurrenceMemberReview(record, options.membershipFinal, options.periodFinal) : "") + '<div class="form-grid">' + names.map((name) => editorField(type, name, fields[name], record[name], required.has(name) || conditionMatches(record, fields[name].requiredWhen), Boolean(entry), oneOf.has(name), activeOneOf.has(name), record.id)).join("") + '</div>' +
    activeMarkdown.map((markdown) => {
      const generated = !entry?.content?.[markdown.name];
      const source = entry?.content?.[markdown.name]?.source
        ?? (markdown.oneOf ? "" : "# " + (record.title || "New " + definition.title) + "\n\nDescribe this " + definition.title.toLowerCase() + " here.\n");
      const requiredNow = markdown.required || conditionMatches(record, markdown.requiredWhen);
      const requiredMark = markdown.required || markdown.requiredWhen
        ? '<span class="required-mark" ' + (requiredNow ? "" : "hidden") + '>Required</span>'
        : markdown.oneOf
          ? '<span class="required-mark" ' + (activeOneOf.has("$markdown:" + markdown.name) ? "" : "hidden") + '>One Required</span>'
          : "";
      return '<label class="content-editor-field" data-content-editor="' + esc(markdown.name) + '"><span>' + esc(markdown.label) + ' Markdown' + requiredMark + '</span><textarea data-markdown-slot="' + esc(markdown.name) + '" data-generated-content="' + generated + '" spellcheck="true" ' + (requiredNow ? "required" : "") + '>' + esc(source) + '</textarea></label>';
    }).join("") + renderRecordContentEditor(type, entry, options) +
    '<details class="advanced-editor"><summary>Advanced JSON</summary><p>Use this for optional fields, extensions, or bulk edits. Changes here replace the guided fields above.</p><textarea spellcheck="false" aria-label="Advanced resource JSON">' + esc(JSON.stringify(record, null, 2)) + '</textarea></details><div class="dialog-error" role="alert"></div><div class="save-status" role="status" aria-live="polite"></div><div class="dialog-actions"><button type="button" class="button" data-editor-dismiss>Cancel</button><button type="submit" class="button primary" id="save-record">' + esc(options.saveLabel || "Save file") + '</button></div></form>';
  document.body.append(dialog);
  dialog.showModal();
  const saveStatus = dialog.querySelector(".save-status");
  const fastResourceSave = !options.occurrenceReconciliation
    && !options.auditPopulationCorrection
    && !options.actionCompletion
    && !options.obligationCompletion;
  const repositoryPrefetch = fastResourceSave
    ? prefetchRepositoryForReview(saveStatus)
    : Promise.resolve(null);
  dialog.addEventListener("close", () => dialog.remove());
  dialog.querySelectorAll("[data-editor-dismiss]").forEach((button) => button.addEventListener("click", () => dialog.close()));
  wireEditorRequirements(dialog, record, fields, oneOfGroups, markdownDefinitions);
  wireStructuredObjectEditors(dialog);
  wireChoicePickers(dialog);
  dialog.querySelector(".advanced-editor textarea").addEventListener("input", () => {
    dialog.dataset.jsonDirty = "true";
    dialog.querySelector("form").noValidate = true;
  });
  if (!entry) {
    const titleInput = dialog.querySelector('[data-field-group="title"] input');
    let previousTitle = record.title;
    titleInput?.addEventListener("input", () => {
      const nextTitle = titleInput.value;
      const nextId = createResourceId(type, nextTitle, state.resources.map(({ record }) => record.id));
      const previousHeading = "# " + (previousTitle || "New " + definition.title);
      const nextHeading = "# " + (nextTitle || "New " + definition.title);
      dialog.querySelectorAll('[data-generated-content="true"]').forEach((textarea) => {
        if (textarea.value.startsWith(previousHeading + "\n")) {
          textarea.value = nextHeading + textarea.value.slice(previousHeading.length);
        }
      });
      record.id = nextId;
      record.title = nextTitle;
      dialog.querySelector(".advanced-editor textarea").value = JSON.stringify(record, null, 2);
      previousTitle = nextTitle;
    });
  }
  dialog.querySelector("form").addEventListener("submit", async (event) => {
    event.preventDefault();
    if (dialog.dataset.mutationBusy === "true") return;
    try {
      const advanced = dialog.dataset.jsonDirty === "true";
      if (!advanced && !dialog.querySelector("form").reportValidity()) return;
      const updated = advanced
        ? JSON.parse(dialog.querySelector(".advanced-editor textarea").value)
        : readGuidedRecord(dialog, record, fields);
      if (!advanced && options.occurrenceReview) applyOccurrenceMemberReview(dialog, updated, record);
      if (options.approvalChangeAssessment) {
        const preview = await fetchJson("/api/approval-change-assessments/preview", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ record: updated }) });
        if (!preview.conforming) throw new Error(preview.issues.map(issue => referenceTitle(issue.resourceId) + ": " + issue.message).join(" "));
        const original = preview.originalIndependentApproval;
        const confirmed = await confirmAction({ kicker: "Existing independent decision", title: "Confirm owner change conformance", confirmLabel: "Record owner assessment",
          message: "Original independent review: " + original.reviewedOn + " by " + original.reviewedByIds.map(referenceTitle).join(", ") + ". " + original.rationale + " "
            + preview.decisions.map(decision => "Original decision for " + referenceTitle(decision.resourceId) + ": " + decision.originalIndependentDecision.rationale + ". Current owner rule: " + referenceTitle(decision.currentOwnerRuleId) + ". Checks: " + decision.constraints.map(humanize).join(", ") + ".").join(" ")
            + " Owner assessment: " + updated.reviewedOn + " by " + updated.reviewedByIds.map(referenceTitle).join(", ") + ". " + updated.rationale + " The original independent approval and its dates remain unchanged." });
        if (!confirmed) return;
      }
      if (options.controlCoverageReview) {
        const previewResponse = await localFetch("/api/control-coverage-reviews/preview", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ record: updated }) });
        if (!previewResponse.ok) throw new Error(await responseMessage(previewResponse));
        const preview = await previewResponse.json();
        const confirmed = await confirmAction({ kicker: "Closed historical interval", title: "Review exact coverage and proof", confirmLabel: "Record owner review",
          message: preview.record.coverage.startsOn + " through " + preview.record.coverage.endsOn + " (" + preview.timezone + "). " + humanize(preview.record.conclusion) + ". "
            + "Control: " + referenceTitle(preview.record.controlId) + ". Scope: " + preview.record.scopeResourceIds.map(referenceTitle).join(", ") + ". "
            + (preview.record.requiredFrom ? "Actual duty applicability: " + preview.record.requiredFrom + ". " : "")
            + "Reviewed " + preview.record.reviewedOn + " by " + preview.record.reviewedByIds.map(referenceTitle).join(", ") + ". "
            + "Duty sources: " + preview.record.sourceResourceIds.map(referenceTitle).join(", ") + ". "
            + "Fixed proof: " + preview.proofSelections.map(referenceTitle).join(", ") + ". " + preview.record.evidenceLimitations + " " + preview.guidance });
        if (!confirmed) return;
        Object.assign(updated, preview.record);
      }
      if (type === "policy" && updated.status === "active" && entry?.record.status !== "active") {
        throw new Error("Approve the Policy here, then activate it from the Step 3 Controls-page cutover.");
      }
      const content = {};
      dialog.querySelectorAll("[data-markdown-slot]").forEach((textarea) => {
        const markdown = markdownDefinitions.find(({ name }) => name === textarea.dataset.markdownSlot);
        const existing = entry?.content?.[markdown.name];
        if (textarea.value.trim() || existing || markdown.required) {
          const path = markdownPathFor(updated.type, updated.id, markdown.name);
          content[path] = textarea.value;
        }
      });
      const recordContentSource = dialog.querySelector("[data-record-content]");
      if (recordContent && recordContentSource) {
        const existing = entry?.content?.[recordContent.slot];
        if (recordContentSource.value.trim() || existing) {
          const path = markdownPathFor(updated.type, updated.id, recordContent.slot);
          content[path] = recordContentSource.value;
        }
      }
      const url = options.approvalChangeAssessment ? "/api/approval-change-assessments" : options.controlCoverageReview ? "/api/control-coverage-reviews" : options.retentionApplication ? "/api/retention-applications" : options.occurrenceReconciliation
        ? "/api/obligation-occurrences"
        : options.auditPopulationCorrection
          ? "/api/audit-population-corrections"
        : entry
        ? "/api/resource/" + encodeURIComponent(type) + "/" + encodeURIComponent(entry.record.id)
        : options.actionCompletion
          ? "/api/action-completions"
          : options.obligationCompletion ? "/api/obligation-completions" : "/api/resources";
      const contentRevisions = Object.fromEntries([
        ...activeMarkdown.map(({ name }) => [entry?.content?.[name]?.path, entry?.content?.[name]?.revision]),
        [recordContentItem?.path, recordContentItem?.revision]
      ].filter(([path, revision]) => path && revision));
      setMutationBusy(dialog, true, "Saving…", options.saveLabel || "Save file");
      const prefetch = await repositoryPrefetch;
      if (prefetch?.error) throw prefetch.error;
      const response = await localFetch(url, {
        method: options.occurrenceReconciliation ? "POST" : entry ? "PUT" : "POST",
        headers: {
          "content-type": "application/json",
          ...(fastResourceSave ? { prefer: "respond-async" } : {})
        },
        body: JSON.stringify({
          record: updated,
          content,
          revision: entry?.revision || options.actionCompletion?.revision || options.obligationCompletion?.revision || options.occurrenceReconciliation?.revision || options.auditPopulationCorrection?.revision,
          contentRevisions,
          obligationId: options.obligationCompletion?.obligationId,
          completionContext: options.obligationCompletion?.completionContext,
          populationAsOf: options.obligationCompletion?.populationAsOf,
          actionItemId: options.actionCompletion?.actionItemId,
          completedOn: options.actionCompletion?.completedOn,
          prefetchToken: prefetch?.token
        })
      });
      if (!response.ok) throw new Error(await responseMessage(response));
      applyMutationState(await response.json());
      dialog.close();
      location.hash = "#/resource/" + encodeURIComponent(updated.type) + "/" + encodeURIComponent(updated.id);
      render();
    } catch (error) {
      setMutationBusy(dialog, false, "", options.saveLabel || "Save file");
      dialog.querySelector(".dialog-error").textContent = error.message;
    }
  });
}

function occurrenceMemberReview(record, membershipFinal = true, periodFinal = true) {
  const members = record.members || [];
  const pending = !periodFinal
    ? record.requiredCoverage?.endsOn
      ? '<p class="occurrence-pending">The full period remains open through ' + esc(record.requiredCoverage.endsOn) + '. Reconcile after its inclusive final day, even for zero or non-applicable populations.</p>'
      : '<p class="occurrence-pending">Review the required period end before reconciling this occurrence.</p>'
    : membershipFinal
    ? ""
    : record.membershipCutoffAt
      ? '<p class="occurrence-pending">Population remains open through ' + esc(record.membershipCutoffAt) + '. Review now, then reconcile after the cutoff.</p>'
      : '<p class="occurrence-pending">Record the date you actually observed this population. Reconcile after reviewing its members and proof.</p>';
  if (!members.length) {
    return '<section class="occurrence-review"><div class="occurrence-review-head"><strong>Population</strong><span>0 members</span></div>' + pending + '<p class="occurrence-empty">Confirm the zero population, then set the record to reconciled.</p></section>';
  }
  const rows = members.map((member) => {
    const source = state.resources.find(({ record: candidate }) => candidate.id === member.resourceId)?.record;
    const title = source?.title || member.resourceId;
    const result = member.disposition === "not-applicable"
      ? "not-applicable"
      : member.disposition === "exception" ? "exception" : member.result || "pending";
    return '<div class="occurrence-member" data-occurrence-member="' + esc(member.resourceId) + '"><div class="occurrence-member-name"><strong>' + esc(title) + '</strong><small>' + esc(member.resourceId) + '</small></div>'
      + '<label><span>Result</span><select data-member-result><option value="pending" ' + (result === "pending" ? "selected" : "") + '>Pending</option><option value="passed" ' + (result === "passed" ? "selected" : "") + '>Passed</option><option value="failed" ' + (result === "failed" ? "selected" : "") + '>Failed</option><option value="exception" ' + (result === "exception" ? "selected" : "") + '>Approved exception</option><option value="not-applicable" ' + (result === "not-applicable" ? "selected" : "") + '>Not applicable</option></select></label>'
      + '<label class="occurrence-proof"><span>Completion IDs</span><input data-member-completions value="' + esc((member.completionResourceIds || []).join(", ")) + '" placeholder="attestation-id"></label>'
      + '<label class="occurrence-proof"><span>Exception ID</span><input data-member-exception value="' + esc(member.exceptionId || "") + '" placeholder="exception-id"></label>'
      + '<label class="occurrence-rationale"><span>Rationale</span><input data-member-rationale value="' + esc(member.rationale || "") + '" placeholder="Required when not applicable"></label></div>';
  }).join("");
  return '<section class="occurrence-review"><div class="occurrence-review-head"><strong>Population</strong><span>' + members.length + ' members</span></div>' + pending + '<div class="occurrence-members">' + rows + '</div></section>';
}

function applyOccurrenceMemberReview(dialog, updated, original) {
  updated.members = [...dialog.querySelectorAll("[data-occurrence-member]")].map((row) => {
    const resourceId = row.dataset.occurrenceMember;
    const originalMember = (original.members || []).find((member) => member.resourceId === resourceId) || { resourceId };
    const selectedResult = row.querySelector("[data-member-result]").value;
    const completionResourceIds = row.querySelector("[data-member-completions]").value.split(",").map((value) => value.trim()).filter(Boolean);
    const exceptionId = row.querySelector("[data-member-exception]").value.trim();
    const rationale = row.querySelector("[data-member-rationale]").value.trim();
    if (selectedResult === "not-applicable" && !rationale) {
      throw new Error("A rationale is required when " + resourceId + " is not applicable.");
    }
    if (selectedResult === "exception" && !exceptionId) {
      throw new Error("An approved Exception ID is required for " + resourceId + ".");
    }
    const disposition = ["not-applicable", "exception"].includes(selectedResult) ? selectedResult : "expected";
    return {
      ...originalMember,
      disposition,
      result: ["not-applicable", "exception"].includes(selectedResult) ? "pending" : selectedResult,
      ...(completionResourceIds.length ? { completionResourceIds } : { completionResourceIds: [] }),
      ...(exceptionId && disposition === "exception" ? { exceptionId } : { exceptionId: undefined }),
      ...(rationale ? { rationale } : {})
    };
  });
  const expected = updated.members.filter(({ disposition }) => disposition === "expected");
  updated.expectedCount = expected.length;
  updated.completedCount = expected.filter(({ result }) => result === "passed").length;
  if (updated.status === "open") {
    delete updated.conclusion;
    delete updated.reconciledAt;
    delete updated.reviewedByIds;
    return;
  }
  updated.conclusion = updated.members.length === 0
    ? "zero-population"
    : updated.completedCount !== updated.expectedCount
      ? "incomplete"
      : updated.members.some(({ disposition }) => disposition !== "expected")
        ? "complete-with-exceptions"
        : "complete";
}

function implementationEditorDescription(type) {
  if (type === "person") {
    return "Record someone who owns, reviews, approves, or performs program work.";
  }
  if (type === "appointment") {
    return "Assign named authority to one person for a defined period.";
  }
  if (type === "program") {
    return "Choose the goal, scope, owners, criteria, controls, and risk method.";
  }
  if (type === "system") {
    return "Define the service boundary, owners, information, and recovery needs.";
  }
  if (type === "component") {
    return "Connect this Component to its Systems and select any evidence roles.";
  }
  if (type === "control") {
    return "Describe the procedure, Systems, Components, and evidence sources.";
  }
  if (type === "evidence") {
    return "Add a retained export, report, screenshot, signed file, or approved external reference.";
  }
  if (type === "audit") {
    return "Record a real CPA engagement or a customer deadline that requires audit planning.";
  }
  if (type === "audit-request") {
    return "Track one auditor request, owner, due date, response, and evidence.";
  }
  if (type === "vendor") {
    return "Record a material external provider relationship.";
  }
  if (type === "classification") {
    return "Define one information handling level and its rank.";
  }
  if (type === "information-type") {
    return "Name an information category and its default handling level.";
  }
  if (type === "policy") {
    return "Define a program rule, its scope, owner, reviewer, and dates.";
  }
  if (type === "obligation") {
    return "Schedule recurring or event-driven work.";
  }
  if (type === "risk") {
    return "Track one threat or business impact and its treatment.";
  }
  if (type === "risk-assessment") {
    return "Evaluate a defined scope with the Program risk method.";
  }
  if (type === "finding") {
    return "Track a confirmed gap that needs its own remediation.";
  }
  if (type === "exception") {
    return "Record an approved, time-bound departure from a Policy or Control.";
  }
  if (type === "action-item") {
    return "Assign one dated follow-up task and its completion proof.";
  }
  return "";
}

function conciseResourceDescription(definition) {
  const description = definition?.description?.trim() || "";
  return description.match(/^.*?[.!?](?:\s|$)/)?.[0]?.trim() || description;
}

function seedRecord(type, definition) {
  const record = { id: createResourceId(type, "new", state.resources.map(({ record }) => record.id)), type, title: "" };
  const fields = { ...state.model.commonFields, ...definition.fields };
  for (const name of definition.required || []) {
    const field = fields[name];
    if (record[name] !== undefined) continue;
    if (field.default !== undefined) record[name] = structuredClone(field.default);
    else if (field.relation) {
      const candidates = relationCandidates(field);
      record[name] = field.type === "array" ? (candidates.length === 1 ? [candidates[0].record.id] : []) : (candidates.length === 1 ? candidates[0].record.id : "");
    }
    else if (field.type === "array") record[name] = [];
    else if (field.type === "object") record[name] = {};
    else if (field.type === "boolean") record[name] = false;
    else if (field.type === "integer" || field.type === "number") record[name] = 0;
    else if (field.values?.length) record[name] = field.values[0];
    else record[name] = "";
  }
  for (const group of definition.oneOf || []) {
    const choices = Array.isArray(group) ? group : group.fields || [];
    if (!Array.isArray(group) && !conditionMatches(record, group.when)) continue;
    if (choices.some((name) => record[name] !== undefined)) continue;
    const name = choices.find((candidate) => fields[candidate]);
    if (name) record[name] = fields[name].type === "array" ? [] : "";
  }
  return record;
}

function dedicatedMarkdownDefinitions(type) {
  const definition = state.model.resources[type];
  const choices = new Set((definition.oneOf || [])
    .flatMap((group) => Array.isArray(group) ? group : group.fields || [])
    .filter((name) => name.startsWith("$markdown:"))
    .map((name) => name.slice("$markdown:".length)));
  return Object.entries(definition.markdown || {}).map(([name, markdown]) => ({
    name,
    label: markdown.label || humanize(name),
    primary: Boolean(markdown.primary),
    required: Boolean(markdown.required),
    requiredWhen: markdown.requiredWhen || null,
    oneOf: choices.has(name)
  }));
}

function markdownPathFor(type, id, name) {
  const definition = state.model.resources[type];
  const markdown = definition.markdown?.[name];
  const primary = markdown ? Boolean(markdown.primary) : !definition.markdown && name === state.model.recordContent.slot;
  const recordPath = definition.singleton || definition.collection + "/" + (definition.recordPath || "{id}.json").replaceAll("{id}", id);
  const slash = recordPath.lastIndexOf("/");
  const directory = slash === -1 ? "" : recordPath.slice(0, slash + 1);
  const filename = recordPath.slice(slash + 1).replace(/\.json$/, "");
  const suffix = primary ? "" : "-" + name.replace(/([a-z0-9])([A-Z])/g, "$1-$2").toLowerCase();
  return directory + filename + suffix + ".md";
}

function renderRecordContentEditor(type, entry, options) {
  const config = recordContentDefinition(type);
  if (!config) return "";
  const item = entry?.content?.[config.slot];
  const source = item?.source || "";
  const editor = '<label class="content-editor-field record-content-editor"><span>' + esc(config.label) + ' Markdown <small>optional</small></span><textarea data-record-content spellcheck="true" placeholder="' + esc(recordContentPlaceholder(type)) + '">' + esc(source) + '</textarea></label>';
  if (config.mode === "default") return editor;
  const open = item || options.addRecordContent;
  return '<details class="record-content-details" ' + (open ? "open" : "") + '><summary>' + (item ? "Record Markdown" : "Add Record Markdown") + '</summary><p>Use this when the structured fields do not capture the full record.</p>' + editor + '</details>';
}

function recordContentPlaceholder(type) {
  if (type === "system") return "Add architecture, dependencies, or boundary details.";
  if (type === "component") return "Add operating details or evidence retrieval steps.";
  return "Document the work, results, decisions, and follow-up.";
}

function editorField(type, name, field, value, required, editing, oneOfRequired = false, oneOfActive = oneOfRequired, currentRecordId = null) {
  const label = fieldLabel(type, name);
  const requiredMark = required || field.requiredWhen || oneOfRequired
    ? '<span class="required-mark" ' + (required || oneOfActive ? "" : "hidden") + '>' + (oneOfRequired ? "One Required" : "Required") + '</span>'
    : "";
  const relation = field.relation || state.model.relationGroups?.[field.relationGroup];
  const relationField = relation ? { ...field, relation } : field;
  const help = field.description || (name === "title"
    ? (editing ? "Renaming this record will not change its stable ID." : "A stable ID and file name will be generated from this value.")
    : relation ? relationHelp(relationField)
    : "");
  let control;
  if (field.managed) {
    control = '<textarea readonly spellcheck="false" placeholder="Filled when approval is saved">' + esc(value === undefined ? "" : JSON.stringify(value, null, 2)) + '</textarea>';
    return fieldWrap(name, "object", label, requiredMark, control, "Managed by filegrc from the exact companion Markdown revisions", false);
  }
  if (relation && field.type === "array") {
    const candidates = relationCandidates(relationField, type, name);
    control = candidates.length
      ? '<div class="checkbox-list">' + candidates.map(({ record }) => '<label><input type="checkbox" value="' + esc(record.id) + '" ' + ((value || []).includes(record.id) ? "checked" : "") + '><span>' + esc(record.title) + '<small>' + esc(state.model.resources[record.type].title) + '</small></span></label>').join("") + '</div>'
      : required ? '<select><option value="">No matching ' + esc(relationTypeLabel(relationField, true).toLowerCase()) + ' yet</option></select>' : '<div class="missing-options">No matching ' + esc(relationTypeLabel(relationField, true).toLowerCase()) + ' yet.</div>';
    return fieldWrap(name, "relation-array", label, requiredMark, control, help, required);
  }
  if (relation) {
    const candidates = relationCandidates(relationField, type, name).filter(({ record }) => (
      name !== "predecessorId" || record.id !== currentRecordId
    ));
    control = candidates.length
      ? '<select><option value="">Select ' + esc(relationTypeLabel(relationField).toLowerCase()) + '</option>' + candidates.map(({ record }) => '<option value="' + esc(record.id) + '" ' + (value === record.id ? "selected" : "") + '>' + esc(record.title) + ' · ' + esc(state.model.resources[record.type].title) + '</option>').join("") + '</select>'
      : required ? '<select><option value="">No matching ' + esc(relationTypeLabel(relationField, true).toLowerCase()) + ' yet</option></select>' : '<div class="missing-options">No matching ' + esc(relationTypeLabel(relationField, true).toLowerCase()) + ' yet.</div>';
    return fieldWrap(name, "relation", label, requiredMark, control, help, required);
  }
  if (name === "classificationId") {
    const classifications = resourcesOfType("classification").filter(({ record }) => record.status === "active");
    const values = classifications.length ? classifications.map(({ record }) => record.id) : Object.keys(state.workspace.classificationDefinitions || {});
    control = '<select><option value="">Select</option>' + values.map((item) => '<option value="' + esc(item) + '" ' + (value === item ? "selected" : "") + '>' + esc(properCase(item)) + '</option>').join("") + '</select>';
    return fieldWrap(name, "string", label, requiredMark, control, classifications.length ? "References an active Classification" : "Defined by Workspace classificationDefinitions", required);
  }
  if (field.type === "enum" || field.type === "rating" || field.type === "outcome") {
    const values = field.values || (field.type === "rating" ? state.model.primitives.rating : state.model.primitives.outcome) || [];
    const activationManagedType = ["policy", "document"].includes(type)
      || (type === "training" && Boolean(state.model.resources.training?.fields?.activatedContentRevisions));
    const editableValues = type === "obligation-rule" && name === "status" ? values.filter((item) => item !== "withdrawn" || item === value) : values;
    const availableValues = type === "reporting-route-set" && name === "status" && editing
      ? values.filter((item) => item === value)
      : activationManagedType && name === "status" && value !== "active"
        ? values.filter((item) => item !== "active")
        : editableValues;
    control = '<select><option value="">Select</option>' + availableValues.map((item) => '<option value="' + esc(item) + '" ' + (value === item ? "selected" : "") + '>' + esc(choiceLabel(type, name, item)) + '</option>').join("") + '</select>';
    const enumHelp = activationManagedType && name === "status"
      ? type === "document"
        ? "Approval ends at Approved. Activate program Documents from Step 3 after implementation, and engagement Documents from Step 5 after their Audit facts are complete."
        : type === "training"
          ? "Step 2 ends at Approved. Activate Training from Step 3 after its Controls and assignment Obligation are ready."
        : "Step 2 ends at Approved. Activate approved Policies from the Step 3 Controls-page cutover."
      : help;
    return fieldWrap(name, "string", label, requiredMark, control, enumHelp, required);
  }
  if (field.type === "boolean") {
    control = '<select><option value="">Not Set</option><option value="true" ' + (value === true ? "selected" : "") + '>Yes</option><option value="false" ' + (value === false ? "selected" : "") + '>No</option></select>';
    return fieldWrap(name, "boolean", label, requiredMark, control, help, required);
  }
  if (field.type === "object") {
    const schema = state.model.objectTypes[field.objectType];
    if (schema?.additionalProperties === false) {
      control = '<div class="structured-object-fields" data-object-type="' + esc(field.objectType) + '">' + objectPropertyFields(schema, value || {}) + '</div>';
      return fieldWrap(name, "structured-object", label, requiredMark, control, "Fill only the details that apply.", required);
    }
    if (schema?.additionalProperties?.type === "string") {
      control = stringMapEditor(value || {}, name, name === "reviewedSourceRevisions", type === "retention-schedule-item");
      const mapHelp = name === "reviewedSourceRevisions"
        ? "Bind exact current or independently approved cutover revisions after reviewing every selected record."
        : name === "sourceSectionHeadings"
          ? "Use a linked Policy or Document ID and its exact Markdown heading. The selected section governs this decision."
        : "Add one named value per row.";
      return fieldWrap(name, "string-map", label, requiredMark, control, mapHelp, required);
    }
    control = '<textarea spellcheck="false" placeholder="{ }">' + esc(value === undefined ? "" : JSON.stringify(value, null, 2)) + '</textarea>';
    return fieldWrap(name, "object", label, requiredMark, control, "JSON object", required);
  }
  if (field.type === "array") {
    if (field.items === "object") {
      const schema = state.model.objectTypes[field.itemObjectType];
      const items = Array.isArray(value) ? value : [];
      control = '<div class="object-array-items">' + items.map((item) => objectArrayItem(schema, item)).join("") + '</div><button class="button" type="button" data-add-object-item>Add ' + esc(humanize(field.itemObjectType || "item")) + '</button><template>' + objectArrayItem(schema, {}) + '</template>';
      return fieldWrap(name, "object-array", label, requiredMark, control, "Add one row for each relationship or scoped decision.", required);
    }
    if (name === "evidenceSourceKinds") {
      const selected = Array.isArray(value) ? value : [];
      const options = evidenceSourceRoleOptions();
      const summary = selected.length ? selected.length + " selected" : "Choose roles";
      control = '<details class="choice-picker"><summary><span data-choice-summary>' + esc(summary) + '</span></summary><div class="checkbox-list">' + options.map((option) => '<label><input type="checkbox" value="' + esc(option) + '" ' + (selected.includes(option) ? "checked" : "") + '><span>' + esc(properCase(option)) + '</span></label>').join("") + '</div></details>';
      return fieldWrap(name, "choice-array", label, requiredMark, control, "Select only roles this Component performs.", required);
    }
    control = '<textarea placeholder="One value per line">' + esc((value || []).join("\n")) + '</textarea>';
    return fieldWrap(name, "array", label, requiredMark, control, "One value per line", required);
  }
  if (["description", "statement", "scope", "rationale", "purpose"].some((part) => name.toLowerCase().includes(part))) {
    control = '<textarea>' + esc(value ?? "") + '</textarea>';
  } else {
    const inputType = field.type === "date" ? "date" : field.type === "number" || field.type === "integer" ? "number" : field.format === "email" ? "email" : "text";
    const placeholder = name === "title" && !editing ? ' placeholder="Enter ' + esc(label.toLowerCase()) + '"' : "";
    const minimum = field.minimum !== undefined ? ' min="' + esc(field.minimum) + '"' : "";
    const maximum = field.maximum !== undefined ? ' max="' + esc(field.maximum) + '"' : "";
    control = '<input type="' + inputType + '" value="' + esc(value ?? "") + '"' + placeholder + minimum + maximum + '>';
  }
  return fieldWrap(name, field.type, label, requiredMark, control, help, required);
}

function evidenceSourceRoleOptions() {
  return [...new Set((state.model.evidenceSourceFamilies || []).flatMap(({ sourceKinds }) => sourceKinds || []))].sort();
}

function wireChoicePickers(dialog) {
  dialog.querySelectorAll(".choice-picker").forEach((picker) => {
    const sync = () => {
      const count = picker.querySelectorAll('input[type="checkbox"]:checked').length;
      picker.querySelector("[data-choice-summary]").textContent = count ? count + " selected" : "Choose roles";
    };
    picker.addEventListener("change", sync);
    sync();
  });
}

function objectPropertyFields(schema, value = {}) {
  const required = new Set(schema?.required || []);
  return Object.entries(schema?.properties || {}).map(([name, property]) => {
    const requiredNow = required.has(name) && !property.requiredWhen;
    const mark = required.has(name) || property.requiredWhen
      ? '<span class="required-mark" ' + (requiredNow ? "" : "hidden") + '>Required</span>'
      : "";
    const stringMap = property.type === "object" && state.model.objectTypes[property.objectType]?.additionalProperties?.type === "string";
    let input;
    if (property.relation && property.type === "id") {
      const candidates = relationCandidates(property);
      input = '<select><option value="">Select ' + esc(relationTypeLabel(property).toLowerCase()) + '</option>' + candidates.map(({ record }) => '<option value="' + esc(record.id) + '" ' + (value[name] === record.id ? "selected" : "") + '>' + esc(record.title) + ' · ' + esc(state.model.resources[record.type].title) + '</option>').join("") + '</select>';
    } else if (property.relation && property.type === "array") {
      const candidates = relationCandidates(property);
      input = candidates.length
        ? '<div class="checkbox-list">' + candidates.map(({ record }) => '<label><input type="checkbox" value="' + esc(record.id) + '" ' + ((value[name] || []).includes(record.id) ? "checked" : "") + '><span>' + esc(record.title) + '<small>' + esc(state.model.resources[record.type].title) + '</small></span></label>').join("") + '</div>'
        : '<div class="missing-options">No matching ' + esc(relationTypeLabel(property, true).toLowerCase()) + ' yet.</div>';
    } else if (property.type === "array" && property.values) {
      input = '<div class="checkbox-list">' + property.values.map((option) => '<label><input type="checkbox" value="' + esc(option) + '" ' + ((value[name] || []).includes(option) ? "checked" : "") + '><span>' + esc(properCase(option)) + '</span></label>').join("") + '</div>';
    } else if (property.type === "array") {
      input = '<textarea placeholder="One value per line">' + esc((value[name] || []).join("\n")) + '</textarea>';
    } else if (property.type === "enum" || property.type === "rating") {
      const options = property.values || (property.registry ? Object.keys(state.model[property.registry] || {}) : state.model.primitives[property.type] || []);
      input = '<select><option value="">Select</option>' + options.map((option) => '<option value="' + esc(option) + '" ' + (value[name] === option ? "selected" : "") + '>' + esc(properCase(option)) + '</option>').join("") + '</select>';
    } else if (property.type === "object") {
      const nested = state.model.objectTypes[property.objectType];
      input = nested?.additionalProperties === false
        ? '<div class="structured-object-fields nested" data-object-type="' + esc(property.objectType) + '">' + objectPropertyFields(nested, value[name] || {}) + '</div>'
        : nested?.additionalProperties?.type === "string"
          ? stringMapEditor(value[name] || {}, name)
        : '<textarea spellcheck="false" placeholder="{ }">' + esc(value[name] === undefined ? "" : JSON.stringify(value[name], null, 2)) + '</textarea>';
    } else if (property.type === "boolean") {
      input = '<select><option value="">Not set</option><option value="true" ' + (value[name] === true ? "selected" : "") + '>Yes</option><option value="false" ' + (value[name] === false ? "selected" : "") + '>No</option></select>';
    } else {
      const multiline = ["rationale", "description", "notes"].some((part) => name.toLowerCase().includes(part));
      input = multiline
        ? '<textarea>' + esc(value[name] || "") + '</textarea>'
        : '<input type="' + (property.type === "date" ? "date" : property.type === "timestamp" ? "datetime-local" : ["integer", "number"].includes(property.type) ? "number" : "text") + '" value="' + esc(property.type === "timestamp" && value[name] ? String(value[name]).slice(0, 16) : value[name] ?? "") + '"' + (property.minimum !== undefined ? ' min="' + esc(property.minimum) + '"' : "") + '>';
    }
    return '<div class="object-property' + (stringMap ? " string-map-property" : "") + '" data-object-field="' + esc(name) + '" data-object-kind="' + esc(property.type) + '" data-object-required="' + (required.has(name) || property.requiredWhen ? "true" : "false") + '"' + (property.requiredWhen ? ' data-object-required-when="' + esc(JSON.stringify(property.requiredWhen)) + '"' : "") + (property.allowedWhen ? ' data-object-allowed-when="' + esc(JSON.stringify(property.allowedWhen)) + '"' : "") + '><span class="object-property-label">' + esc(property.label || humanize(name)) + mark + '</span>' + input + '</div>';
  }).join("");
}

function objectArrayItem(schema, value = {}) {
  return '<fieldset class="object-array-item"><legend>' + esc(humanize(schema?.title || "Relationship")) + '</legend><div class="structured-object-fields">' + objectPropertyFields(schema, value) + '</div><button type="button" class="text-button" data-remove-object-item>Remove</button></fieldset>';
}

function stringMapEditor(value = {}, name = "item", bindCurrent = false, approvedCutover = false) {
  const entries = Object.entries(value);
  const row = ([key = "", item = ""] = []) => '<div class="string-map-row"><input data-map-key value="' + esc(key) + '" placeholder="Name"><input data-map-value value="' + esc(item) + '" placeholder="Value"><button type="button" class="text-button" data-remove-string-map aria-label="Remove ' + esc(humanize(name).toLowerCase()) + '">Remove</button></div>';
  const bind = bindCurrent ? '<button type="button" class="button" data-bind-review-revisions>Bind current revisions</button>' + (approvedCutover ? '<button type="button" class="button" data-bind-review-revisions data-review-source-mode="approved-cutover">Bind approved cutover revisions</button><p>Review the exact approved successors, governing relationships, data classes and legal duties before saving cutover bindings. Changed retention rules require independent review.</p>' : "") : "";
  return '<div class="string-map-editor"><div class="string-map-items">' + (entries.length ? entries.map(row).join("") : row()) + '</div><div class="string-map-actions">' + bind + '<button type="button" class="button" data-add-string-map>Add ' + esc(humanize(name).replace(/s$/, "").toLowerCase()) + '</button></div><template>' + row() + '</template></div>';
}

function wireStructuredObjectEditors(dialog) {
  dialog.querySelectorAll('[data-kind="object-array"]').forEach((group) => {
    group.querySelector('[data-add-object-item]')?.addEventListener("click", () => {
      const template = group.querySelector("template");
      group.querySelector(".object-array-items").append(template.content.cloneNode(true));
      refresh(group.querySelector(".object-array-items > .object-array-item:last-child > .structured-object-fields"));
    });
    group.addEventListener("click", (event) => {
      const remove = event.target.closest("[data-remove-object-item]");
      if (!remove) return;
      remove.closest(".object-array-item")?.remove();
    });
  });
  dialog.querySelector("form").addEventListener("click", (event) => {
    const bind = event.target.closest("[data-bind-review-revisions]");
    if (bind) {
      bindCurrentReviewRevisions(dialog, bind).catch((error) => {
        dialog.querySelector(".dialog-error").textContent = error.message;
      });
      return;
    }
    const add = event.target.closest("[data-add-string-map]");
    if (add) {
      const editor = add.closest(".string-map-editor");
      editor.querySelector(".string-map-items").append(editor.querySelector("template").content.cloneNode(true));
      editor.querySelector(".string-map-row:last-child [data-map-key]").focus();
      return;
    }
    const remove = event.target.closest("[data-remove-string-map]");
    if (!remove) return;
    const editor = remove.closest(".string-map-editor");
    const rows = editor.querySelectorAll(".string-map-row");
    if (rows.length > 1) remove.closest(".string-map-row").remove();
    else rows[0].querySelectorAll("input").forEach((input) => { input.value = ""; });
  });
  const refresh = (container) => {
    const fields = [...container.querySelectorAll(":scope > [data-object-field]")];
    const values = Object.fromEntries(fields.map((field) => [field.dataset.objectField, readObjectProperty(field)]));
    const hasValue = Object.values(values).some((value) => value !== undefined && (!Array.isArray(value) || value.length) && (typeof value !== "object" || Array.isArray(value) || Object.keys(value).length));
    const group = container.closest("[data-field-group]");
    const active = Boolean(container.closest(".object-array-item")) || group?.dataset.required === "true" || hasValue;
    for (const field of fields) {
      const allowedWhen = field.dataset.objectAllowedWhen ? JSON.parse(field.dataset.objectAllowedWhen) : null;
      const requiredWhen = field.dataset.objectRequiredWhen ? JSON.parse(field.dataset.objectRequiredWhen) : null;
      field.hidden = Boolean(allowedWhen) && !conditionMatches(values, allowedWhen);
      const required = active && !field.hidden && (field.dataset.objectRequired === "true") && (!requiredWhen || conditionMatches(values, requiredWhen));
      field.querySelector(".required-mark")?.toggleAttribute("hidden", !required);
      const checkboxes = [...field.querySelectorAll(":scope > .checkbox-list input[type=checkbox]")];
      if (checkboxes.length) {
        const selected = checkboxes.findIndex((checkbox) => checkbox.checked);
        checkboxes.forEach((checkbox, index) => { checkbox.required = required && index === (selected < 0 ? 0 : selected); });
      } else {
        const map = field.querySelector(":scope > .string-map-editor");
        if (map) {
          [...map.querySelectorAll(".string-map-row")].forEach((row, index) => {
            const key = row.querySelector("[data-map-key]");
            const value = row.querySelector("[data-map-value]");
            const rowRequired = required && index === 0 || key.value.trim() || value.value.trim();
            key.required = Boolean(rowRequired);
            value.required = Boolean(rowRequired);
          });
          continue;
        }
        const control = field.querySelector(":scope > input, :scope > select, :scope > textarea");
        if (control) control.required = required;
      }
    }
  };
  dialog.querySelectorAll(".structured-object-fields").forEach(refresh);
  dialog.querySelector("form").addEventListener("input", (event) => {
    const container = event.target.closest(".structured-object-fields");
    if (container) refresh(container);
  });
  dialog.querySelector("form").addEventListener("change", (event) => {
    const container = event.target.closest(".structured-object-fields");
    if (container) refresh(container);
  });
}

async function bindCurrentReviewRevisions(dialog, button) {
  const selected = Object.fromEntries(["sourceResourceIds", "targetResourceIds", "informationTypeIds", "scopeResourceIds"].map((name) => [
    name,
    [...dialog.querySelectorAll('[data-field-group="' + name + '"] input[type="checkbox"]:checked')].map((input) => input.value)
  ]));
  const scheduleDocumentId = dialog.querySelector('[data-field-group="scheduleDocumentId"] select')?.value || "";
  const mapping = Boolean(dialog.querySelector('[data-field-group="targetResourceIds"]'));
  if (mapping && (!selected.sourceResourceIds.length || !selected.targetResourceIds.length)) {
    throw new Error("Select records on both sides of the Requirement Mapping before binding their current revisions.");
  }
  if (!mapping && (!scheduleDocumentId || !selected.informationTypeIds.length || !selected.scopeResourceIds.length)) {
    throw new Error("Select the retention schedule, Information Types, and operational scope before binding their current revisions.");
  }
  const ids = [...new Set(Object.values(selected).flat().concat(scheduleDocumentId, retentionUseReviewIds(dialog)).filter(Boolean))];
  setButtonBusy(button, true, "Binding…");
  let bound = false;
  try {
    const sections = [...dialog.querySelectorAll('[data-field-group="sourceSectionHeadings"] .string-map-row')]
      .map((row) => [row.querySelector('[data-map-key]')?.value?.trim(), row.querySelector('[data-map-value]')?.value?.trim()])
      .filter(([id, heading]) => id && heading);
    const reviewBasis = button.dataset.reviewSourceMode;
    const query = ids.map((id) => "id=" + encodeURIComponent(id))
      .concat(sections.map(([id, heading]) => "section=" + encodeURIComponent(id + ":" + heading)))
      .concat(mapping ? [] : ["reviewerType=retention-schedule-item"])
      .concat(reviewBasis ? ["basis=" + encodeURIComponent(reviewBasis)] : []).join("&");
    const response = await localFetch("/api/review-revisions?" + query);
    if (!response.ok) throw new Error(await responseMessage(response));
    const { revisions, sourceSelections = [] } = await response.json();
    const editor = button.closest(".string-map-editor");
    editor.querySelector("[data-approved-source-selection]")?.remove();
    if (reviewBasis) {
      const receipt = document.createElement("p");
      receipt.dataset.approvedSourceSelection = "true";
      receipt.textContent = "Approved cutover sources: " + sourceSelections.map((item) =>
        item.resourceId + (item.sourceId !== item.resourceId ? " → " + item.sourceId : "")
          + (item.approvedOn ? " (approved " + item.approvedOn + ")" : "")).join("; ")
        + ". Save only after reviewing these sources and confirming that the unchanged retention rule fits. This does not activate them.";
      editor.append(receipt);
    }
    const items = editor.querySelector(".string-map-items");
    items.replaceChildren();
    for (const [key, value] of Object.entries(revisions)) {
      items.append(editor.querySelector("template").content.cloneNode(true));
      const row = items.lastElementChild;
      row.querySelector("[data-map-key]").value = key;
      row.querySelector("[data-map-value]").value = value;
    }
    bound = true;
    dialog.querySelector(".dialog-error").textContent = "";
  } finally {
    setButtonBusy(button, false);
    if (bound) button.textContent = button.dataset.reviewSourceMode ? "Refresh approved cutover revisions" : "Refresh current revisions";
  }
}

function retentionUseReviewIds(dialog) {
  if (!dialog.querySelector('[data-field-group="scheduleDocumentId"]')) return [];
  const informationTypeIds = new Set([...dialog.querySelectorAll('[data-field-group="informationTypeIds"] input:checked')].map(({ value }) => value));
  const scopeIds = new Set([...dialog.querySelectorAll('[data-field-group="scopeResourceIds"] input:checked')].map(({ value }) => value));
  const records = state.resources.map(({ record }) => record);
  const programs = records.filter((record) => record.type === "program" && scopeIds.has(record.id));
  const useIds = [];
  for (const program of programs) {
    const systemIds = new Set(program.systemIds || []);
    const vendorIds = new Set(program.vendorIds || records
      .filter((record) => record.type === "vendor" && record.status !== "retired")
      .map(({ id }) => id));
    for (const record of records) {
      if (record.type === "system" && systemIds.has(record.id) && (record.informationTypeIds || []).some((id) => informationTypeIds.has(id))) useIds.push(record.id);
      if (record.type === "component" && record.status !== "retired" && (record.systemUses || []).some(({ systemId }) => systemIds.has(systemId)) && (record.informationUses || []).some(({ informationTypeId }) => informationTypeIds.has(informationTypeId))) useIds.push(record.id);
      if (record.type === "vendor" && vendorIds.has(record.id) && (record.informationTypeIds || []).some((id) => informationTypeIds.has(id))) useIds.push(record.id);
    }
  }
  return useIds;
}

function readObjectProperty(field) {
  if (field.hidden) return undefined;
  const kind = field.dataset.objectKind;
  if (kind === "array") {
    const checkboxes = [...field.querySelectorAll(":scope > .checkbox-list input[type=checkbox]")];
    if (checkboxes.length) return checkboxes.filter((checkbox) => checkbox.checked).map((checkbox) => checkbox.value);
    return (field.querySelector(":scope > textarea")?.value || "").split(/\n|,/).map((item) => item.trim()).filter(Boolean);
  }
  if (kind === "object") {
    const nested = field.querySelector(":scope > .structured-object-fields");
    if (nested) return readStructuredObject(nested);
    const map = field.querySelector(":scope > .string-map-editor");
    if (map) return readStringMap(map);
    const raw = field.querySelector(":scope > textarea")?.value.trim();
    return raw ? JSON.parse(raw) : undefined;
  }
  const raw = field.querySelector(":scope > input, :scope > select, :scope > textarea")?.value ?? "";
  if (raw === "") return undefined;
  if (kind === "boolean") return raw === "true";
  if (["integer", "number"].includes(kind)) return Number(raw);
  if (kind === "timestamp") return new Date(raw).toISOString();
  return raw;
}

function readStringMap(container) {
  return Object.fromEntries([...container.querySelectorAll(".string-map-row")]
    .map((row) => [row.querySelector("[data-map-key]").value.trim(), row.querySelector("[data-map-value]").value.trim()])
    .filter(([key, value]) => key && value));
}

function readStructuredObject(container) {
  return Object.fromEntries([...container.querySelectorAll(":scope > [data-object-field]")]
    .map((field) => [field.dataset.objectField, readObjectProperty(field)])
    .filter(([, value]) => value !== undefined && (!Array.isArray(value) || value.length) && (typeof value !== "object" || Array.isArray(value) || Object.keys(value).length)));
}

function fieldWrap(name, kind, label, requiredMark, control, help, required) {
  const labelId = "field-label-" + name;
  let labelledControl = control.replace(/^<([a-z]+)/, '<$1 aria-labelledby="' + esc(labelId) + '"');
  if (required && /^(input|select|textarea)$/.test(labelledControl.match(/^<([a-z]+)/)?.[1] || "")) {
    labelledControl = labelledControl.replace(/^<([a-z]+)/, "<$1 required");
  }
  return '<div class="form-field" data-field-group="' + esc(name) + '" data-kind="' + esc(kind) + '" data-required="' + (required ? "true" : "false") + '"><div class="field-label" id="' + esc(labelId) + '">' + esc(label) + requiredMark + '</div>' + labelledControl + (help ? '<small>' + esc(help) + '</small>' : "") + '</div>';
}

function wireEditorRequirements(dialog, base, fields, oneOfGroups, markdownDefinitions = []) {
  const refreshGroup = (group, required) => {
    group.dataset.required = required ? "true" : "false";
    const mark = group.querySelector(".required-mark");
    if (mark) mark.hidden = !required;
    const checkboxes = [...group.querySelectorAll('input[type="checkbox"]')];
    if (checkboxes.length) {
      const hasSelection = checkboxes.some((checkbox) => checkbox.checked);
      const requiredIndex = hasSelection ? checkboxes.findIndex((checkbox) => checkbox.checked) : 0;
      checkboxes.forEach((checkbox, index) => { checkbox.required = required && index === requiredIndex; });
      return;
    }
    const control = group.querySelector("input,select,textarea");
    if (control) control.required = required;
  };
  const currentValue = (name) => {
    const markdownName = name.startsWith("$markdown:") ? name.slice("$markdown:".length) : null;
    if (markdownName) return dialog.querySelector('[data-markdown-slot="' + CSS.escape(markdownName) + '"]')?.value;
    const group = dialog.querySelector('[data-field-group="' + CSS.escape(name) + '"]');
    if (!group) return base[name];
    if (group.dataset.kind === "relation-array") {
      return [...group.querySelectorAll('input[type="checkbox"]:checked')].map((input) => input.value);
    }
    const control = group.querySelector("input,select,textarea");
    if (!control) return base[name];
    if (group.dataset.kind === "boolean") return control.value === "" ? undefined : control.value === "true";
    if (group.dataset.kind === "integer" || group.dataset.kind === "number") return control.value === "" ? undefined : Number(control.value);
    return control.value;
  };
  const refresh = () => {
    for (const [name, field] of Object.entries(fields)) {
      const group = dialog.querySelector('[data-field-group="' + CSS.escape(name) + '"]');
      if (!group) continue;
      if (field.managed) {
        const visible = !field.allowedWhen || conditionMatchesValues(field.allowedWhen, currentValue);
        group.hidden = !visible;
        refreshGroup(group, false);
        continue;
      }
      if (field.allowedWhen && !conditionMatchesValues(field.allowedWhen, currentValue)) {
        group.hidden = true;
        refreshGroup(group, false);
        continue;
      }
      if (!field.requiredWhen) {
        group.hidden = false;
        continue;
      }
      const visible = !field.visibleWhen || conditionMatchesValues(field.visibleWhen, currentValue);
      const applicable = Object.entries(field.requiredWhen)
        .filter(([conditionName]) => conditionName !== "status")
        .every(([conditionName, expected]) => conditionValueMatches(currentValue(conditionName), expected));
      group.hidden = !visible || (!applicable && field.showWhenInactive !== true);
      const required = visible && applicable && conditionMatchesValues(field.requiredWhen, currentValue);
      refreshGroup(group, required);
    }
    for (const group of dialog.querySelectorAll('[data-kind="relation-array"][data-required="true"]')) {
      refreshGroup(group, true);
    }
    for (const markdown of markdownDefinitions) {
      if (!markdown.requiredWhen) continue;
      const required = conditionMatchesValues(markdown.requiredWhen, currentValue);
      const wrapper = dialog.querySelector('[data-content-editor="' + CSS.escape(markdown.name) + '"]');
      const control = wrapper?.querySelector("textarea");
      const mark = wrapper?.querySelector(".required-mark");
      if (control) control.required = required;
      if (mark) mark.hidden = !required;
    }
    for (const definition of oneOfGroups) {
      const names = definition.fields || [];
      const active = !definition.when || conditionMatchesValues(definition.when, currentValue);
      const choices = names.map((name) => {
        const markdownName = name.startsWith("$markdown:") ? name.slice("$markdown:".length) : null;
        const group = dialog.querySelector('[data-field-group="' + CSS.escape(name) + '"]');
        const value = currentValue(name);
        const present = Array.isArray(value) ? value.length > 0 : value !== undefined && value !== null && String(value).trim() !== "";
        return { control: markdownName ? dialog.querySelector('[data-markdown-slot="' + CSS.escape(markdownName) + '"]') : group?.querySelector("input,select,textarea"), present };
      }).filter(({ control }) => control);
      choices.forEach(({ control }) => {
        control.required = false;
        control.setCustomValidity("");
      });
      for (const name of names) {
        const markdownName = name.startsWith("$markdown:") ? name.slice("$markdown:".length) : null;
        const wrapper = markdownName
          ? dialog.querySelector('[data-content-editor="' + CSS.escape(markdownName) + '"]')
          : dialog.querySelector('[data-field-group="' + CSS.escape(name) + '"]');
        const mark = wrapper?.querySelector(".required-mark");
        if (mark) mark.hidden = !active;
      }
      if (!active) continue;
      const choice = choices.find(({ present }) => present) || choices[0];
      if (choice) {
        choice.control.required = true;
        choice.control.setCustomValidity(choice.present ? "" : "Provide at least one of: " + names.map((name) => humanize(name.replace(/^\$markdown:/, "") + (name.startsWith("$markdown:") ? " Markdown" : ""))).join(", ") + ".");
      }
    }
  };
  for (const group of dialog.querySelectorAll("[data-field-group]")) {
    refreshGroup(group, group.dataset.required === "true");
  }
  dialog.querySelector("form").addEventListener("input", refresh);
  dialog.querySelector("form").addEventListener("change", refresh);
  refresh();
}

function readGuidedRecord(dialog, base, fields) {
  const record = structuredClone(base);
  for (const group of dialog.querySelectorAll("[data-field-group]")) {
    const name = group.dataset.fieldGroup;
    if (group.hidden) continue;
    const kind = group.dataset.kind;
    let value;
    if (kind === "relation-array" || kind === "choice-array") value = [...group.querySelectorAll('input[type="checkbox"]:checked')].map((input) => input.value);
    else {
      const control = group.querySelector("input,select,textarea");
      const raw = control?.value ?? "";
      if (kind === "array") value = raw.split(/\n|,/).map((item) => item.trim()).filter(Boolean);
      else if (kind === "object-array") {
        value = [...group.querySelectorAll(".object-array-items > .object-array-item")]
          .map((item) => readStructuredObject(item.querySelector(":scope > .structured-object-fields")))
          .filter((item) => Object.keys(item).length);
      }
      else if (kind === "structured-object") value = readStructuredObject(group.querySelector(":scope > .structured-object-fields"));
      else if (kind === "string-map") value = readStringMap(group.querySelector(":scope > .string-map-editor"));
      else if (kind === "object") value = raw.trim() ? JSON.parse(raw) : undefined;
      else if (kind === "boolean") value = raw === "" ? undefined : raw === "true";
      else if (kind === "integer") value = raw === "" ? undefined : Number(raw);
      else if (kind === "number") value = raw === "" ? undefined : Number(raw);
      else value = raw;
    }
    const empty = value === ""
      || value === undefined
      || Array.isArray(value) && !value.length
      || value && typeof value === "object" && !Array.isArray(value) && !Object.keys(value).length;
    if (empty && group.dataset.required !== "true") delete record[name];
    else record[name] = value;
  }
  // Visibility controls the form, while allowedWhen controls stored facts.
  // Keep valid existing optional values when their editor is hidden.
  for (const [name, field] of Object.entries(fields)) {
    if (field.allowedWhen && !conditionMatchesValues(field.allowedWhen, (key) => record[key])) delete record[name];
  }
  return record;
}

function relationCandidates(field, resourceType, fieldName) {
  return state.resources.filter(({ record }) => {
    if (!(field.relation.includes("*") || field.relation.includes(record.type))) return false;
    if (resourceType === "retention-schedule-item" && fieldName === "scheduleDocumentId") {
      return record.documentKind === "schedule"
        && record.workflowScope === "program"
        && !["superseded", "retired"].includes(record.status);
    }
    return true;
  });
}

function relationTypeLabel(field, plural = false) {
  if (field.relation.includes("*")) return plural ? "Resources" : "resource";
  if (field.relation.length > 3) return plural ? "Resources" : "resource";
  const labels = field.relation.map((type) => (
    plural ? state.model.resources[type]?.pluralTitle : state.model.resources[type]?.title
  ) || humanize(type));
  if (labels.length < 2) return labels.join("");
  if (labels.length === 2) return labels.join(" or ");
  return labels.slice(0, -1).join(", ") + ", or " + labels.at(-1);
}

function relationHelp(field) {
  if (field.relation.includes("*")) return "References any resource";
  if (field.relation.length > 3) return "References supported records";
  const labels = field.relation.map((type) => state.model.resources[type]?.pluralTitle || type);
  if (labels.length < 2) return "References " + labels.join("");
  if (labels.length === 2) return "References " + labels.join(" or ");
  return "References " + labels.slice(0, -1).join(", ") + ", or " + labels.at(-1);
}

function openContentEditor(entry, name) {
  const item = entry.content[name];
  if (!item) return;
  const dialog = document.createElement("dialog");
  dialog.className = "editor content-dialog";
  dialog.setAttribute("aria-labelledby", "content-editor-title");
  dialog.innerHTML = '<form method="dialog"><div class="dialog-head"><div><p class="kicker">Edit Markdown</p><h2 id="content-editor-title">' + esc(titleCase(entry.record.title)) + '</h2></div><button value="cancel" class="icon-button" aria-label="Close">×</button></div><p><code>' + esc(item.path) + '</code></p><textarea class="markdown-source" spellcheck="true" aria-label="Markdown content">' + esc(item.source) + '</textarea><div class="dialog-error" role="alert"></div><div class="save-status" role="status" aria-live="polite"></div><div class="dialog-actions"><button value="cancel" class="button">Cancel</button><button type="button" class="button primary" id="save-content">Save Markdown</button></div></form>';
  document.body.append(dialog);
  dialog.showModal();
  const repositoryPrefetch = prefetchRepositoryForReview(dialog.querySelector(".save-status"));
  dialog.addEventListener("close", () => dialog.remove());
  dialog.querySelector("#save-content").addEventListener("click", async () => {
    if (dialog.dataset.mutationBusy === "true") return;
    try {
      setMutationBusy(dialog, true, "Saving…", "Save Markdown");
      const prefetch = await repositoryPrefetch;
      if (prefetch?.error) throw prefetch.error;
      const response = await localFetch("/api/content", { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify({ path: item.path, source: dialog.querySelector(".markdown-source").value, revision: item.revision, prefetchToken: prefetch?.token }) });
      if (!response.ok) throw new Error(await responseMessage(response));
      applyMutationState(await response.json());
      dialog.close();
      render();
    } catch (error) {
      setMutationBusy(dialog, false, "", "Save Markdown");
      dialog.querySelector(".dialog-error").textContent = error.message;
    }
  });
}

async function selectProgram(programId, destination = null) {
  const selectionGeneration = ++programSelectionGeneration;
  const response = await fetch("/api/state/bootstrap?programId=" + encodeURIComponent(programId));
  if (!response.ok) throw new Error(await responseMessage(response));
  if (selectionGeneration !== programSelectionGeneration) return;
  state = normalizeAppState(await response.json());
  stateSectionRequests.clear();
  if (destination) history.replaceState(null, "", destination);
  render();
  loadStateForRoute();
}

function bindCommon() {
  root.querySelector("[data-retry-state]")?.addEventListener("click", () => location.reload());
  root.querySelector("[data-program-select]")?.addEventListener("change", (event) => {
    selectProgram(event.currentTarget.value);
  });
  root.querySelectorAll(".nav-toggle, .nav-subgroup-toggle").forEach((button) => button.addEventListener("click", () => {
    const group = button.closest(".nav-group");
    const open = group.classList.toggle("open");
    setNavigationGroupOpen(group.dataset.group, open);
    button.setAttribute("aria-expanded", String(open));
    const label = button.closest(".nav-heading-row, .nav-subheading-row")?.querySelector(".nav-heading, .nav-subheading")?.textContent.trim() || "group";
    button.setAttribute("aria-label", (open ? "Collapse " : "Expand ") + label);
  }));
  const navButton = root.querySelector(".mobile-nav");
  const sidebar = root.querySelector(".sidebar");
  const workspace = root.querySelector(".workspace");
  const setNavigation = (open) => {
    sidebar.classList.toggle("shown", open);
    workspace.inert = open;
    navButton?.setAttribute("aria-expanded", String(open));
    navButton?.setAttribute("aria-label", open ? "Close navigation" : "Open navigation");
    if (open) sidebar.querySelector(".nav-close")?.focus();
  };
  navButton?.addEventListener("click", () => setNavigation(!sidebar.classList.contains("shown")));
  root.querySelector(".nav-close")?.addEventListener("click", () => {
    setNavigation(false);
    navButton?.focus();
  });
  root.querySelector(".nav-scrim")?.addEventListener("click", () => {
    setNavigation(false);
    navButton?.focus();
  });
  const searches = [...root.querySelectorAll("[data-global-search]")];
  const sidebarNavigation = root.querySelector(".sidebar-nav");
  sidebarNavigation?.addEventListener("scroll", () => {
    navigationScrollTop = sidebarNavigation.scrollTop;
    try {
      window.localStorage.setItem(NAV_SCROLL_STORAGE_KEY, String(navigationScrollTop));
    } catch {
      // Browser storage may be unavailable; navigation still preserves the position in memory.
    }
  }, { passive: true });
  searches.forEach((search) => search.addEventListener("keydown", (event) => {
    if (event.key === "Enter" && search.value.trim()) {
      event.preventDefault();
      if (search.closest(".sidebar")) setNavigation(false);
      globalSearch(search.value);
    }
  }));
  document.onkeydown = (event) => {
    if (event.key === "Escape" && sidebar.classList.contains("shown")) {
      setNavigation(false);
      navButton?.focus();
      return;
    }
    if (event.key === "/" && !/input|textarea/i.test(document.activeElement?.tagName)) {
      event.preventDefault();
      const mobile = window.matchMedia("(max-width: 760px)").matches;
      const search = root.querySelector(mobile ? ".mobile-sidebar-search input" : ".topbar-search input");
      if (mobile) setNavigation(true);
      search?.focus();
    }
  };
}

function globalSearch(query) {
  query = query.trim();
  const matches = state.resources.filter((entry) => entrySearchText(entry).includes(query.toLowerCase()));
  let pageNumber = 1;
  const dialog = document.createElement("dialog");
  dialog.className = "search-results";
  dialog.setAttribute("aria-labelledby", "search-results-title");
  dialog.innerHTML = '<div class="dialog-head"><div><p class="kicker">Search</p><h2 id="search-results-title">' + esc(query) + '</h2></div><button class="icon-button" aria-label="Close">×</button></div><div class="result-list"></div><nav class="pagination search-pagination" aria-label="Search result pages" hidden><button class="button" type="button" data-search-page="previous">Previous</button><span class="page-status" aria-live="polite"></span><button class="button" type="button" data-search-page="next">Next</button></nav>';
  document.body.append(dialog);
  dialog.showModal();
  const clearSearch = () => {
    root.querySelectorAll("[data-global-search]").forEach((search) => {
      if (search.value.trim() === query) search.value = "";
    });
  };
  dialog.querySelector(".icon-button").onclick = () => {
    clearSearch();
    dialog.close();
  };
  const results = dialog.querySelector(".result-list");
  const pagination = dialog.querySelector(".search-pagination");
  const previous = pagination.querySelector('[data-search-page="previous"]');
  const next = pagination.querySelector('[data-search-page="next"]');
  const pageStatus = pagination.querySelector(".page-status");
  const renderResults = () => {
    const totalPages = Math.max(1, Math.ceil(matches.length / SEARCH_PAGE_SIZE));
    const start = (pageNumber - 1) * SEARCH_PAGE_SIZE;
    const visible = matches.slice(start, start + SEARCH_PAGE_SIZE);
    results.innerHTML = visible.length ? visible.map(({ record }) => '<a href="#/resource/' + encodeURIComponent(record.type) + '/' + encodeURIComponent(record.id) + '"><strong>' + esc(record.title) + '</strong><small>' + esc(state.model.resources[record.type].title) + '</small></a>').join("") : empty("No matching records.");
    results.querySelectorAll("a").forEach((link) => link.onclick = () => {
      clearSearch();
      dialog.close();
    });
    pagination.hidden = totalPages === 1;
    previous.disabled = pageNumber === 1;
    next.disabled = pageNumber === totalPages;
    const firstVisible = matches.length ? start + 1 : 0;
    const lastVisible = Math.min(start + SEARCH_PAGE_SIZE, matches.length);
    pageStatus.textContent = "Page " + pageNumber + " of " + totalPages + " · " + firstVisible + "–" + lastVisible + " of " + matches.length;
  };
  previous.addEventListener("click", () => {
    pageNumber -= 1;
    renderResults();
    results.scrollTop = 0;
  });
  next.addEventListener("click", () => {
    pageNumber += 1;
    renderResults();
    results.scrollTop = 0;
  });
  renderResults();
  dialog.addEventListener("close", () => {
    clearSearch();
    dialog.remove();
  });
}

function auditProgress(audit) {
  const requests = resourcesOfType("audit-request").filter(({ record }) => record.auditId === audit.id);
  if (!requests.length) {
    return '<div class="audit-progress-empty"><strong>No audit requests yet</strong><span>Add them when the auditor sends the request list.</span></div>';
  }
  const complete = requests.filter(({ record }) => ["complete", "accepted", "closed"].includes(record.status)).length;
  const percentage = requests.length ? Math.round((complete / requests.length) * 100) : 0;
  return '<div class="audit-progress"><div class="progress-number"><strong>' + percentage + '%</strong><span>requests complete</span></div><div class="progress"><span style="width:' + percentage + '%"></span></div><div class="progress-meta"><span>' + complete + ' complete</span><span>' + (requests.length - complete) + ' open</span><span>' + requests.length + ' total</span></div></div>';
}

function metric(label, value, note, tone) {
  return '<section class="metric"><div class="metric-label"><span class="status-dot ' + tone + '"></span>' + esc(label) + '</div><strong>' + esc(value) + '</strong><small>' + esc(note) + '</small></section>';
}
function countOverdue(entries) { const today = currentDate(); return entries.filter(({ record }) => dueDate(record) && dueDate(record) < today).length; }
function dueDate(record) {
  const explicit = record.completionWindow?.dueOn
    || record.completionWindow?.dueAt?.slice(0, 10)
    || record.dueOn
    || record.expiresOn
    || record.scheduledFor;
  if (explicit) return explicit;
  if (record.type !== "obligation" || record.status !== "active") return null;
  const recurrence = record.recurrence?.anchorDate
    ? record.recurrence
    : { ...(record.recurrence || {}), anchorDate: record.startsOn };
  return nextCalendarOccurrence(recurrence, currentDate());
}
function currentDate() {
  try {
    const parts = new Intl.DateTimeFormat("en-US", { timeZone: state.workspace.timezone, year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(new Date());
    const values = Object.fromEntries(parts.map((part) => [part.type, part.value]));
    return values.year + "-" + values.month + "-" + values.day;
  } catch {
    return new Date().toISOString().slice(0, 10);
  }
}
function dateAfter(value) {
  const date = new Date(value + "T00:00:00Z");
  date.setUTCDate(date.getUTCDate() + 1);
  return date.toISOString().slice(0, 10);
}
function currentLocalDateTime() {
  const now = new Date();
  const local = new Date(now.getTime() - now.getTimezoneOffset() * 60000);
  return local.toISOString().slice(0, 16);
}
function formatCadence(value) {
  if (!value || typeof value !== "object") return "";
  if (value.mode === "calendar" && Number.isInteger(value.interval) && value.interval > 0 && value.unit) {
    return value.interval === 1 ? "Every " + value.unit : "Every " + value.interval + " " + value.unit + "s";
  }
  return value.mode ? humanize(value.mode) : "";
}
function resourcesOfType(type) { return state.resources.filter(({ record }) => record.type === type); }
function currentPeopleForParties(ids = [], seen = new Set()) {
  const people = [];
  for (const id of ids) {
    if (seen.has(id)) continue;
    seen.add(id);
    const party = state.resources.find(({ record }) => record.id === id)?.record;
    if (party?.type === "person" && ["active", "external"].includes(party.status)) people.push(party.id);
    if (party?.type === "team" && party.status === "active") {
      people.push(...currentPeopleForParties([...(party.memberIds || []), ...(party.chairIds || [])], seen));
    }
    if (party?.type === "appointment" && party.status === "active") {
      people.push(...currentPeopleForParties([party.holderId], seen));
    }
  }
  return [...new Set(people)];
}
function completionTeam(item) {
  const ownerIds = new Set(item.ownerIds || []);
  const teams = resourcesOfType("team").map(({ record }) => record);
  const ownedTeams = teams.filter((record) => ownerIds.has(record.id));
  return (ownedTeams.length ? ownedTeams : teams).find((record) => (
    record.status === "active"
    && currentPeopleForParties(record.chairIds || []).length
  )) || null;
}
function searchText(record) {
  const definition = state.model.resources[record.type];
  if (!definition) return "";
  const fields = { ...state.model.commonFields, ...definition.fields };
  const values = [record.id, record.type];
  Object.entries(fields).forEach(([name, field]) => {
    if (!field.search || record[name] === undefined) return;
    values.push(...(Array.isArray(record[name]) ? record[name] : [record[name]]));
  });
  return values.map(String).join(" ").toLowerCase();
}
function entrySearchText(entry) {
  return (searchText(entry.record) + " " + Object.values(entry.content || {}).map((item) => item.source || "").join(" ")).toLowerCase();
}
function readNavigationGroupState() {
  try {
    const value = JSON.parse(window.localStorage.getItem(NAV_GROUP_STORAGE_KEY) || "{}");
    if (!value || typeof value !== "object" || Array.isArray(value)) return {};
    return Object.fromEntries(Object.entries(value).filter(([, open]) => typeof open === "boolean"));
  } catch {
    return {};
  }
}
function readNavigationScrollTop() {
  try {
    const value = Number(window.localStorage.getItem(NAV_SCROLL_STORAGE_KEY));
    return Number.isFinite(value) && value >= 0 ? value : 0;
  } catch {
    return 0;
  }
}
function setNavigationGroupOpen(group, open) {
  navigationGroupState[group] = open;
  try {
    window.localStorage.setItem(NAV_GROUP_STORAGE_KEY, JSON.stringify(navigationGroupState));
  } catch {
    // Browser storage may be unavailable; the current page still keeps the state.
  }
}
function groupTitle(id) { return state.model.groups.find((group) => group.id === id)?.title || "Program"; }
function fieldDefinition(type, name) { return state.model.resources[type]?.fields?.[name] || state.model.commonFields[name]; }
function fieldLabel(type, name) {
  if (name === "$workQueueStatus") return "Work Queue";
  if (type === "obligation" && name === "status") return "Configuration";
  if (name === "title") return state.model.resources[type]?.titleLabel || state.model.commonFields.title.label;
  const recordContent = recordContentDefinition(type);
  if (recordContent && name === recordContent.slot) return recordContent.label;
  const markdown = dedicatedMarkdownDefinitions(type).find((item) => item.name === name);
  if (markdown) return markdown.label;
  return fieldDefinition(type, name)?.label || humanize(name);
}
function choiceLabel(type, field, value) { return fieldDefinition(type, field)?.valueLabels?.[value] || properCase(value); }
function filterOptionLabel(value, type, field) { return state.resources.find(({ record }) => record.id === value)?.record.title || choiceLabel(type, field, value); }
function humanize(value) { return String(value).replace(/[-_]+/g, " ").replace(/Ids?$/, "").replace(/([a-z])([A-Z])/g, "$1 $2").replace(/^./, (letter) => letter.toUpperCase()); }
function properCase(value) { return humanize(value).replace(/\b[a-z]/g, (letter) => letter.toUpperCase()).replace(/\bSoc 2\b/g, "SOC 2"); }
function displayStatus(record) {
  if (record?.type === "attestation"
    && record.status === "pending"
    && record.dueOn
    && state.asOf
    && record.dueOn < state.asOf) return "overdue";
  if (record?.type === "evidence"
    && ["collected", "verified"].includes(record.status)
    && record.expiresOn
    && state.asOf
    && record.expiresOn < state.asOf) return "expired";
  return record?.status;
}
function titleCase(value) {
  const words = String(value).split(/\s+/);
  return words.map((word, index) => {
    const bare = word.replace(/^[^A-Za-z0-9]+|[^A-Za-z0-9]+$/g, "");
    if ((/[A-Z]/.test(bare) && !/[a-z]/.test(bare)) || /^[A-Z]{2,}[a-z]?$/.test(bare) || /[a-z][A-Z]/.test(bare)) return word;
    if (index > 0 && index < words.length - 1 && TITLE_CASE_MINOR_WORDS.has(bare.toLowerCase())) return word.toLowerCase();
    return word.toLowerCase().replace(/(^|[-/])([a-z])/g, (_, boundary, letter) => boundary + letter.toUpperCase());
  }).join(" ");
}
function conditionMatches(record, condition) {
  return Boolean(condition) && Object.entries(condition).every(([name, expected]) => (
    Array.isArray(expected) ? expected.includes(record[name]) : record[name] === expected
  ));
}

function conditionMatchesValues(condition, valueFor) {
  return Boolean(condition) && Object.entries(condition).every(([name, expected]) => {
    const actual = valueFor(name);
    return conditionValueMatches(actual, expected);
  });
}

function conditionValueMatches(actual, expected) {
  return Array.isArray(expected) ? expected.includes(actual) : actual === expected;
}
function formatValue(value, field, type, compact = false, record = null) {
  if (value === undefined || value === null || value === "") return '<span class="muted">Not set</span>';
  const definition = fieldDefinition(type, field);
  if (type === "program" && field === "requirementApplicability" && Array.isArray(value)) {
    if (record && record.id !== state.selectedProgramId) {
      return '<button class="button" type="button" data-select-program-for-review="' + esc(record.id) + '">Select this Program to review applicability</button>';
    }
    const frameworkIds = new Set(record?.frameworkIds || activeProgram().frameworkIds || []);
    const requirementIds = state.resources.filter(({ record: candidate }) => (
      candidate.type === "requirement" && frameworkIds.has(candidate.frameworkId)
    )).map(({ record: candidate }) => candidate.id);
    const reviewed = requirementIds.filter((id) => state.applicabilityReviewStatuses?.[id] === "current").length;
    const stale = requirementIds.filter((id) => state.applicabilityReviewStatuses?.[id] === "stale").length;
    const pending = requirementIds.length - reviewed - stale;
    const label = reviewed + " reviewed" + (stale ? " · " + stale + " stale" : "") + (pending ? " · " + pending + " to review" : "");
    return '<a class="tag relation" href="#/resources/requirement' + (stale || pending ? "?review=1" : "") + '">' + esc(label) + '</a>';
  }
  if (definition?.type === "date") return esc(formatCalendarDate(value));
  if (definition?.type === "timestamp") return esc(formatLocalDateTime(value));
  if (type === "obligation" && field === "status") {
    const label = value === "active" ? "Enabled" : properCase(value);
    return '<span class="badge ' + (value === "active" ? "neutral" : "status-" + esc(String(value))) + '">' + esc(label) + '</span>';
  }
  if (field === "status" || field.endsWith("Rating") || field === "severity" || field === "outcome") return '<span class="badge status-' + esc(String(value)) + '">' + esc(choiceLabel(type, field, value)) + '</span>';
  if (Array.isArray(value) && definition?.items === "object") return formatObjectArray(value, definition.itemObjectType, compact);
  if (Array.isArray(value)) {
    if (!value.length) return '<span class="muted">None</span>';
    if (field === "evidenceSourceKinds") return value.map((item) => '<span class="tag choice-tag">' + esc(properCase(item)) + '</span>').join(" ");
    return value.map((item) => formatReference(item)).join(" ");
  }
  if (field === "sourceReference" && typeof value === "object") {
    const href = safeExternalUrl(value.url);
    if (href) return '<a class="external-source" href="' + esc(href) + '" target="_blank" rel="noopener noreferrer"><span><strong>' + esc(value.title || "Official source") + '</strong><small>' + esc(href) + '</small></span><b aria-hidden="true">↗</b></a>';
  }
  if (typeof value === "object") return '<pre class="compact-json">' + esc(JSON.stringify(value, null, 2)) + '</pre>';
  if (typeof value === "boolean") return value ? "Yes" : "No";
  const reference = state.resources.find(({ record }) => record.id === value);
  if (reference) return '<a class="tag relation" href="#/resource/' + encodeURIComponent(reference.record.type) + '/' + encodeURIComponent(reference.record.id) + '">' + esc(reference.record.title) + '</a>';
  if (definition?.type === "enum") return esc(choiceLabel(type, field, value));
  return esc(String(value));
}

function formatObjectArray(items, objectType, compact = false) {
  if (!items.length) return '<span class="muted">None</span>';
  const schema = state.model.objectTypes[objectType];
  if (!schema) return '<span class="muted">' + items.length + ' ' + pluralize("item", items.length) + '</span>';
  return '<div class="object-value-list ' + (compact ? "compact" : "") + '">' + items.map((item) => {
    const notes = [];
    const facts = Object.entries(schema.properties || {}).flatMap(([name, property]) => {
      const value = item[name];
      if (value === undefined || value === null || value === "" || Array.isArray(value) && !value.length) return [];
      if (["rationale", "description", "notes"].includes(name)) {
        notes.push(String(value));
        return [];
      }
      const label = property.label || humanize(name.replace(/Ids?$/, ""));
      const display = formatObjectProperty(value, property, compact);
      return ['<div class="object-value-fact"><b>' + esc(label) + '</b>' + display + '</div>'];
    });
    return '<div class="object-value"><div class="object-value-facts">' + facts.join("") + '</div>' + (!compact && notes.length ? '<small>' + esc(notes.join(" ")) + '</small>' : "") + '</div>';
  }).join("") + '</div>';
}
function formatObjectProperty(value, property, compact) {
  if (property.relation && property.type === "id") return formatReference(value);
  if (Array.isArray(value)) {
    if (property.itemObjectType) return formatObjectArray(value, property.itemObjectType, compact);
    if (property.relation) return value.map((id) => formatReference(id)).join(" ");
    return value.map((item) => formatObjectProperty(item, { type: property.items }, compact)).join(", ");
  }
  if (value && typeof value === "object") {
    if (state.model.objectTypes[property.objectType]?.properties) return formatObjectArray([value], property.objectType, compact);
    return '<pre class="compact-json">' + esc(JSON.stringify(value, null, 2)) + '</pre>';
  }
  if (property.type === "enum") return esc(properCase(value));
  if (property.type === "date") return esc(formatCalendarDate(value));
  if (property.type === "timestamp") return esc(formatLocalDateTime(value));
  if (typeof value === "boolean") return value ? "Yes" : "No";
  return esc(String(value));
}

function workQueueScheduleStatus(obligation) {
  const scheduleReview = state.collectionReviews?.obligation;
  const disposition = scheduleReview?.complete && scheduleReview.review?.scheduleDecisions?.find(({ obligationId }) => obligationId === obligation.id)?.disposition;
  if (["replaced", "retired", "inapplicable"].includes(disposition)) return disposition;
  if (obligation.status === "proposed") {
    const pendingRules = resourcesOfType("obligation-rule")
      .map(({ record }) => record)
      .filter((record) => record.obligationId === obligation.id && ["proposed", "approved"].includes(record.status));
    return pendingRules.length === 1 && pendingRules[0].status === "approved" ? "approved" : "proposed";
  }
  if (obligation.status === "paused") return "paused";
  if (obligation.status !== "active") return obligation.status;
  const programStatus = state.obligations?.programStatuses?.[obligation.id];
  if (!programStatus) return "not-evaluated";
  const rule = state.resources.find(({ record }) => record.id === obligation.activeRuleId)?.record;
  if (obligation.scheduleMode === "rule" && rule?.status !== "active") {
    return "proposed";
  }
  if (obligation.scheduleMode === "rule" && state.obligations?.effectiveRuleIds && !state.obligations.effectiveRuleIds[obligation.id]) return "waiting-schedule-effective";
  const asOf = state.obligations?.asOf || new Date().toISOString().slice(0, 10);
  const policies = (obligation.policyIds || []).map((id) => state.resources.find(({ record }) => record.id === id)?.record);
  if (policies.some((policy) => policy?.type !== "policy" || !["approved", "active"].includes(policy.status))) return "waiting-policy-approval";
  if (policies.some((policy) => policy.status !== "active")) return "waiting-policy-activation";
  if (policies.some((policy) => !policy.effectiveOn || policy.effectiveOn > asOf)) return "waiting-policy-effective";
  const linkedControls = (obligation.controlIds || []).map((id) => state.resources.find(({ record }) => record.id === id)?.record);
  const implemented = !linkedControls.length || linkedControls.some((record) => record?.type === "control" && record.status === "implemented");
  if (!implemented) return "waiting-control";
  return programStatus === "accepted" ? "running" : "waiting-prerequisites";
}
function obligationWorkQueueStatus(obligation) {
  const status = workQueueScheduleStatus(obligation);
  if (["replaced", "retired", "inapplicable"].includes(status)) return '<span class="operation-tracking"><strong>' + esc(properCase(status)) + '</strong><small>Approved Program schedule decision</small></span>';
  if (status === "proposed") return '<span class="operation-tracking"><strong>Proposed</strong><small>Review schedule before activation</small></span>';
  if (status === "approved") return '<span class="operation-tracking"><strong>Approved</strong><small>Activate schedule before operation</small></span>';
  if (status === "running") return '<span class="operation-tracking running"><strong>Running</strong><small>Enabled and policy effective</small></span>';
  if (status === "waiting-policy-approval") return '<span class="operation-tracking waiting"><strong>Waiting for policy approval</strong><small>Schedule enabled</small></span>';
  if (status === "waiting-policy-activation") return '<span class="operation-tracking waiting"><strong>Waiting for policy activation</strong><small>Policy approved</small></span>';
  if (status === "waiting-policy-effective") return '<span class="operation-tracking waiting"><strong>Waiting for effective date</strong><small>Policy active</small></span>';
  if (status === "waiting-schedule-effective") return '<span class="operation-tracking waiting"><strong>Waiting for schedule start</strong><small>Approved rule activates at its effective time</small></span>';
  if (status === "waiting-control") return '<span class="operation-tracking waiting"><strong>Waiting for control</strong><small>Implement a linked control</small></span>';
  if (status === "waiting-prerequisites") return '<span class="operation-tracking waiting"><strong>Waiting for prerequisites</strong><small>Check owner and governed content</small></span>';
  if (status === "not-evaluated") return '<span class="operation-tracking"><strong>Not assessed here</strong><small>Outside the selected program</small></span>';
  if (status === "paused") return '<span class="operation-tracking paused"><strong>Paused</strong><small>Schedule disabled</small></span>';
  return '<span class="operation-tracking"><strong>' + esc(properCase(status)) + '</strong></span>';
}
function formatReference(value) {
  const reference = state.resources.find(({ record }) => record.id === value);
  return reference ? '<a class="tag relation" href="#/resource/' + encodeURIComponent(reference.record.type) + '/' + encodeURIComponent(reference.record.id) + '">' + esc(reference.record.title) + '</a>' : '<span class="tag">' + esc(value) + '</span>';
}
function safeExternalUrl(value) {
  try {
    const url = new URL(String(value));
    return ["http:", "https:"].includes(url.protocol) ? url.href : "";
  } catch {
    return "";
  }
}
${createResourceId.toString()}
${parseCalendarDate.toString()}
${utcCalendarDate.toString()}
${formatCalendarDateUtc.toString()}
${validCalendarRecurrence.toString()}
${calendarOccurrence.toString()}
${calendarOccurrenceIndex.toString()}
${nextCalendarOccurrence.toString()}
${formatCalendarDate.toString()}
${formatLocalDateTime.toString()}
function empty(message) { return '<div class="empty">' + esc(message) + '</div>'; }
function pluralize(noun, count) {
  if (count === 1) return noun;
  if (noun === "criterion") return "criteria";
  if (/[^aeiou]y$/i.test(noun)) return noun.slice(0, -1) + "ies";
  return noun + "s";
}
function renderNotFound(main) {
  const route = parseRoute();
  const definition = route.type ? state.model.resources[route.type] : null;
  const recordMissing = route.name === "detail" && definition;
  const title = recordMissing ? definition.title + " Not Found" : "Page Not Found";
  const message = recordMissing ? "This record may have been renamed or deleted." : "This page does not exist.";
  const collectionLink = recordMissing
    ? '<a class="button primary" href="#/resources/' + encodeURIComponent(route.type) + '">Back to ' + esc(titleCase(definition.pluralTitle)) + '</a>'
    : "";
  main.innerHTML = '<div class="page"><section class="panel not-found"><p class="kicker">Not found</p><h2>' + esc(title) + '</h2><p>' + esc(message) + '</p><div class="page-actions">' + collectionLink + '<a class="button ' + (recordMissing ? "" : "primary") + '" href="#/">Program overview</a></div></section></div>';
}
function applyMutationState(result) {
  if (result?.state) {
    state = normalizeAppState(result.state);
  } else if (result?.stateRefresh) {
    applyFastMutationPatch(result);
    state.refreshingAfterMutation = true;
    state.readOnly = true;
    state.resources = state.resources.map((entry) => ({
      ...entry,
      content: {},
      history: undefined,
      detailsLoaded: false
    }));
    scheduleMutationStateRefresh();
    render();
  } else {
    throw new Error("The save response did not include the current workspace state.");
  }
  scheduleRepositorySyncPoll(result.synchronization);
}

function applyFastMutationPatch(result) {
  state.stateToken = null;
  if (result.deleted && result.type && result.id) {
    state.resources = state.resources.filter(({ record }) => record.type !== result.type || record.id !== result.id);
  }
  if (result.dataRelativePath && typeof result.source === "string") {
    for (const entry of state.resources) {
      for (const item of Object.values(entry.content || {})) {
        if (item.path !== result.dataRelativePath) continue;
        item.source = result.source;
        item.revision = result.revision;
        if (typeof result.html === "string") item.html = result.html;
      }
    }
  }
  if (result.operation === "collection-review" && result.assessment?.resourceType) {
    state.collectionReviews[result.assessment.resourceType] = result.assessment;
  }
  for (const record of result.changes?.update || []) {
    const entry = state.resources.find(({ record: current }) => current.id === record.id);
    if (entry) entry.record = record;
  }
  for (const record of result.changes?.create || []) {
    if (!state.resources.some(({ record: current }) => current.id === record.id)) {
      state.resources.push({ record, content: {}, history: [], detailsLoaded: false });
    }
  }
  const immediateRecords = [
    result.record,
    result.workspace,
    result.program,
    result.system,
    result.renderer,
    result.commitment,
    result.audit,
    result.event,
    result.created,
    result.linked,
    result.dismissal,
    result.result?.record,
    result.result?.created,
    result.result?.linked,
    ...(result.actions || [])
  ].filter((record) => record?.id && record?.type);
  for (const record of immediateRecords) {
    const entry = state.resources.find(({ record: current }) => current.id === record.id);
    if (entry) entry.record = record;
    else state.resources.push({ record, content: {}, history: [], detailsLoaded: false });
    if (record.type === "workspace") state.workspace = record;
  }
  if (result.synchronization) {
    state.repository = {
      ...state.repository,
      status: result.synchronization.status,
      label: result.synchronization.status === "syncing" ? "Syncing" : state.repository.label,
      currentCommit: result.synchronization.commit || state.repository.currentCommit,
      writesAllowed: result.synchronization.status !== "syncing",
      backgroundSynchronization: result.synchronization.status === "syncing" ? result.synchronization : null
    };
  }
  if (result.synchronization?.status === "syncing") state.readOnly = true;
}

function scheduleMutationStateRefresh(delay = 0) {
  mutationStateRefreshRequested = true;
  if (mutationStateRefreshTimer || mutationStateRefreshInFlight) return;
  mutationStateRefreshTimer = setTimeout(refreshMutationState, delay);
}

async function refreshMutationState() {
  mutationStateRefreshTimer = null;
  if (mutationStateRefreshInFlight) return;
  mutationStateRefreshInFlight = true;
  mutationStateRefreshRequested = false;
  let retry = false;
  try {
    const programQuery = state.selectedProgramId ? "?programId=" + encodeURIComponent(state.selectedProgramId) : "";
    const response = await fetch("/api/state/bootstrap" + programQuery);
    if (!response.ok) throw new Error(await responseMessage(response));
    state = normalizeAppState(await response.json());
    stateSectionRequests.clear();
    render();
    loadStateForRoute();
    scheduleRepositorySyncPoll();
  } catch {
    retry = true;
  } finally {
    mutationStateRefreshInFlight = false;
  }
  if (retry || mutationStateRefreshRequested) scheduleMutationStateRefresh(retry ? 1_000 : 0);
}

function prefetchRepositoryForReview(status = null) {
  if (state.repository?.mode !== "trunk" || state.repository?.developmentOverride) {
    return Promise.resolve(null);
  }
  if (status) setLoadingContent(status, "Checking repository…");
  return fetch("/api/git/prefetch", { method: "POST" })
    .then(async (response) => {
      if (!response.ok) throw new Error(await responseMessage(response));
      const result = await response.json();
      if (status) clearLoadingContent(status, result.status === "checked" ? "Repository checked" : "Ready to save");
      return result;
    })
    .catch((error) => {
      if (status) clearLoadingContent(status, "Repository check failed");
      return null;
    });
}

function scheduleRepositorySyncPoll(synchronization = state.repository?.backgroundSynchronization) {
  const syncing = synchronization?.status === "syncing"
    || state.repository?.status === "syncing";
  if (!syncing) {
    clearTimeout(repositorySyncPollTimer);
    repositorySyncPollTimer = null;
    return;
  }
  if (repositorySyncPollTimer || repositorySyncPollInFlight) return;
  repositorySyncPollTimer = setTimeout(pollRepositorySync, 400);
}

async function pollRepositorySync() {
  repositorySyncPollTimer = null;
  if (repositorySyncPollInFlight) return;
  repositorySyncPollInFlight = true;
  let continuePolling = false;
  try {
    const response = await localFetch("/api/git/sync-status");
    if (!response.ok) throw new Error(await responseMessage(response));
    const result = await response.json();
    const wasSyncing = state.repository?.status === "syncing";
    state.repository = result.repository;
    state.git = result.git;
    state.readOnly = result.readOnly;
    if (result.repository?.status === "syncing") {
      continuePolling = true;
    } else if (wasSyncing) {
      render();
    }
  } catch {
    continuePolling = true;
  } finally {
    repositorySyncPollInFlight = false;
  }
  if (continuePolling) {
    repositorySyncPollTimer = setTimeout(pollRepositorySync, 1_000);
  }
}

function setMutationBusy(dialog, busy, label, idleLabel) {
  clearTimeout(dialog._stillWorkingTimer);
  dialog._stillWorkingTimer = null;
  dialog.dataset.mutationBusy = busy ? "true" : "false";
  const button = dialog.querySelector("#save-record,#save-content,#activate-policy") || dialog.querySelector('button[type="submit"]');
  if (busy && button) setButtonBusy(button, true, label);
  dialog.querySelectorAll("button,input,select,textarea").forEach((control) => {
    if (control === button) return;
    if (busy) {
      control.dataset.mutationWasDisabled = control.disabled ? "true" : "false";
      control.disabled = true;
    } else if (control.dataset.mutationWasDisabled === "false") {
      control.disabled = false;
      delete control.dataset.mutationWasDisabled;
    }
  });
  if (!busy && button) {
    setButtonBusy(button, false);
    if (idleLabel) button.textContent = idleLabel;
  }
  const status = dialog.querySelector(".save-status");
  if (status) clearLoadingContent(status);
  if (busy) {
    dialog._stillWorkingTimer = setTimeout(() => {
      if (status) setLoadingContent(status, "Still working. Recalculating readiness and repository state.");
    }, 1_500);
  }
}

function showError(message) {
  const dialog = document.createElement("dialog");
  dialog.className = "alert-dialog";
  dialog.setAttribute("aria-labelledby", "alert-dialog-title");
  dialog.innerHTML = '<div class="dialog-head"><div><p class="kicker">Could not complete the action</p><h2 id="alert-dialog-title">Review the Record</h2></div><button class="icon-button" aria-label="Close">×</button></div><p>' + esc(message) + '</p><div class="dialog-actions"><button class="button primary">Close</button></div>';
  document.body.append(dialog);
  dialog.showModal();
  dialog.querySelectorAll("button").forEach((button) => button.addEventListener("click", () => dialog.close()));
  dialog.addEventListener("close", () => dialog.remove());
}

function confirmAction({ kicker, title, message, confirmLabel = "Confirm", danger = false }) {
  const dialog = document.createElement("dialog");
  dialog.className = "alert-dialog confirmation-dialog";
  dialog.setAttribute("aria-labelledby", "confirmation-dialog-title");
  dialog.setAttribute("aria-describedby", "confirmation-dialog-message");
  dialog.innerHTML = '<form><div class="dialog-head"><div><p class="kicker">' + esc(kicker) + '</p><h2 id="confirmation-dialog-title">' + esc(title) + '</h2></div><button type="button" class="icon-button" data-confirm-dismiss aria-label="Close">×</button></div><p id="confirmation-dialog-message">' + esc(message) + '</p><div class="dialog-actions"><button type="button" class="button" data-confirm-dismiss>Cancel</button><button type="submit" class="button ' + (danger ? "danger-action" : "primary") + '">' + esc(confirmLabel) + '</button></div></form>';
  document.body.append(dialog);
  return new Promise((resolve) => {
    let confirmed = false;
    dialog.querySelector("form").addEventListener("submit", (event) => {
      event.preventDefault();
      confirmed = true;
      dialog.close();
    });
    dialog.querySelectorAll("[data-confirm-dismiss]").forEach((button) => button.addEventListener("click", () => dialog.close()));
    dialog.addEventListener("close", () => {
      dialog.remove();
      resolve(confirmed);
    }, { once: true });
    dialog.showModal();
  });
}

async function responseMessage(response) {
  const source = await response.text();
  try { return JSON.parse(source).error || source; } catch { return source; }
}
// Pending reads share a bounded server calculation. Keep the loading state,
// rather than treating an ordinary cold calculation as failed Git or bad data.
async function pendingStateFetch(url) {
  const token = state.stateToken;
  const generation = programSelectionGeneration;
  const expiresAt = Date.now() + 135_000;
  while (true) {
    const response = await localFetch(url, { headers: { prefer: "respond-async" } });
    if (response.status !== 202) return response;
    const pending = await response.json();
    if (pending.status !== "pending" || pending.stateToken !== token) throw new Error("The workspace calculation returned an invalid pending response. Retry loading.");
    if (state.stateToken !== token || generation !== programSelectionGeneration) {
      return new Response(JSON.stringify({ error: "The workspace state changed. Retry loading." }), { status: 409 });
    }
    if (Date.now() >= expiresAt) throw new Error("This workspace calculation is taking too long. Retry loading.");
    await new Promise((resolve) => setTimeout(resolve, 1_000));
  }
}

async function localFetch(url, options) {
  const requestProgramId = state?.selectedProgramId || null;
  const requestProgramGeneration = programSelectionGeneration;
  const requestUrl = new URL(url, location.origin);
  if (state?.selectedProgramId && !requestUrl.searchParams.has("programId")) {
    requestUrl.searchParams.set("programId", state.selectedProgramId);
  }
  const scopedUrl = requestUrl.pathname + requestUrl.search + requestUrl.hash;
  const method = String(options?.method || "GET").toUpperCase();
  const mutation = ["POST", "PUT", "DELETE"].includes(method);
  const requestOptions = mutation
    ? {
        ...options,
        headers: {
          ...Object.fromEntries(new Headers(options?.headers || {}).entries()),
          prefer: "respond-async"
        }
      }
    : options;
  const synchronizing = state?.repository?.mode === "trunk"
    && mutation
    && !["/api/evidence-packet", "/api/git/prefetch", "/api/operating-preview"].includes(requestUrl.pathname);
  const chip = synchronizing ? document.querySelector(".repo-chip") : null;
  const previousChip = chip?.innerHTML;
  let repositoryRefreshed = false;
  if (chip) {
    chip.classList.add("is-loading");
    chip.setAttribute("aria-busy", "true");
    chip.innerHTML = loadingIndicator("Syncing");
  }
  try {
    const response = await fetch(scopedUrl, requestOptions);
    if (synchronizing && !response.ok) {
      try {
        const stateResponse = await fetch("/api/state?programId=" + encodeURIComponent(requestProgramId || ""));
        if (stateResponse.ok) {
          const refreshedState = normalizeAppState(await stateResponse.json());
          if (programSelectionGeneration !== requestProgramGeneration || (state?.selectedProgramId || null) !== requestProgramId) return response;
          state = refreshedState;
          repositoryRefreshed = true;
          scheduleRepositorySyncPoll();
          if (chip?.isConnected) {
            chip.innerHTML = '<span class="status-dot ' + repositoryStatusTone(state.repository.status) + '"></span>' + esc(state.repository.label);
          }
        }
      } catch {
        // The original response contains the useful mutation error.
      }
    }
    return response;
  } catch {
    throw new Error("The filegrc server is unavailable. Restart npm run serve, or pnpm dev in the monorepo, and try again.");
  } finally {
    if (chip?.isConnected) {
      chip.classList.remove("is-loading");
      chip.removeAttribute("aria-busy");
      if (!repositoryRefreshed && previousChip) chip.innerHTML = previousChip;
    }
  }
}
async function fetchJson(url, options) { const response = await localFetch(url, options); if (!response.ok) throw new Error(await responseMessage(response)); return response.json(); }
function esc(value) { return String(value ?? "").replace(/[&<>"']/g, (character) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[character]); }
`;

export const APP_STYLES = String.raw`
.hosted-automation-hero{position:relative;display:grid;grid-template-columns:minmax(0,1fr) 220px;gap:32px;overflow:hidden;margin:24px 0;padding:32px;border:1px solid #3838be;border-radius:16px;color:#fff;background:radial-gradient(ellipse at 95% 0%,rgba(96,113,255,.4),transparent 60%),linear-gradient(135deg,#0000a5 0%,#000070 48%,#000035 100%);box-shadow:0 12px 32px rgba(0,0,112,.2)}.hosted-automation-hero .kicker{color:#bfc9ff}.hosted-automation-hero h2{margin:10px 0 14px;color:#fff;font:500 clamp(30px,3vw,42px)/1.1 Georgia,serif;letter-spacing:-.025em}.hosted-automation-hero p{color:#dce2ff;font-size:13px;line-height:1.65}.hosted-automation-hero .hosted-automation-lead{max-width:650px;font-size:16px;color:#fff}.hosted-automation-details{align-self:center;padding-left:24px;border-left:1px solid rgba(255,255,255,.24)}.hosted-automation-hero .hosted-automation-price{margin:0;color:#fff;font:500 34px/1.2 Georgia,serif}.hosted-automation-price span{display:block;margin-top:8px;font:600 11px/1.5 Inter,system-ui,sans-serif}.hosted-automation-details small{display:block;color:#c2caff;font-size:11px;line-height:1.6}.hosted-automation-actions{display:flex;flex-wrap:wrap;gap:10px;margin:20px 0}.hosted-automation-hero .hosted-automation-primary{border-color:#fff;background:#fff;color:#000070;box-shadow:0 3px 12px rgba(0,0,0,.15)}.hosted-automation-hero .hosted-automation-secondary{border-color:rgba(255,255,255,.5);background:rgba(255,255,255,.08);color:#fff}.hosted-automation-hero .hosted-automation-primary:hover{background:#e7ebff}.hosted-automation-hero .hosted-automation-secondary:hover{background:rgba(255,255,255,.18)}.hosted-automation-hero .hosted-automation-note{margin-bottom:0;font-size:11px;color:#c2caff}.automation-nav-panel{flex:0 0 auto;margin:10px 0 0;padding:14px;border:1px solid rgba(255,255,255,.2);border-radius:10px;background:rgba(255,255,255,.06)}.automation-nav-panel p{margin:0 0 12px;color:#c5cae2;font-size:12px;line-height:1.5}.hosted-automation-nav{display:flex;align-items:center;justify-content:space-between;gap:12px;flex-shrink:0;margin:0;padding:10px 12px;border:1px solid #fff;border-radius:8px;background:#fff;color:#000070;font-size:14px;font-weight:700;text-decoration:none;box-shadow:0 4px 14px rgba(0,0,0,.18)}.hosted-automation-nav:hover{background:#e7ebff;border-color:#e7ebff}.hosted-automation-nav:focus-visible{outline:2px solid #fff;outline-offset:4px}@media(max-width:900px){.hosted-automation-hero{grid-template-columns:1fr;gap:22px;padding:24px}.hosted-automation-details{padding:20px 0 0;border-left:0;border-top:1px solid rgba(255,255,255,.24)}.hosted-automation-hero .hosted-automation-price{font-size:28px}.hosted-automation-price span{display:inline;margin-left:8px}.hosted-automation-actions .button{max-width:100%;white-space:normal;text-align:center}}

.finish-step{display:flex;align-items:center;justify-content:space-between;gap:24px;margin-top:24px;padding:20px 22px}.finish-step h2,.finish-step-heading h2{margin:5px 0 7px;font:500 24px Georgia,serif}.finish-step p:not(.kicker),.finish-step-heading p:not(.kicker){margin:0;color:var(--muted);font-size:12px;line-height:1.55}.finish-step.blocked{border-color:#d8bd78}.finish-step.complete{border-color:#b9dac6}.operating-preparation{padding:18px 20px;margin-top:14px}.operating-preparation h3{margin:10px 0}.operating-preparation p{font-size:12px;line-height:1.55}.operating-preparation details{margin:12px 0;font-size:12px;line-height:1.55}.operating-preparation li{margin:8px 0}.preparation-check{padding:14px 0;border-top:1px solid var(--line)}.preparation-check h4{margin:7px 0}.preparation-check pre{overflow:auto;font-size:11px;white-space:pre-wrap}.operating-preview{padding:16px 20px;margin-top:14px;font-size:12px;line-height:1.5}.operating-preview summary{font-weight:700;cursor:pointer}.operating-preview-table{overflow:auto;max-height:440px;margin-top:12px}.operating-preview table{width:100%;border-collapse:collapse;text-align:left}.operating-preview th,.operating-preview td{padding:10px;vertical-align:top;border-bottom:1px solid var(--line);min-width:130px}.operating-preview td small{display:block;margin-top:5px;color:var(--muted);font-size:10px}.finish-step-heading{margin-top:28px;padding:20px 22px;background:var(--accent-soft);border:1px solid #cbd3ff;border-radius:11px}
.finish-step.blocked>div{min-width:0;flex:1}.control-review-blockers{margin-top:13px}.control-review-blockers summary{cursor:pointer;color:var(--accent);font-size:11px;font-weight:700}.control-review-blockers ol{max-height:360px;overflow:auto;margin:10px 0 0;padding:0 14px 0 28px;border:1px solid var(--line);border-radius:8px;background:var(--surface-soft)}.control-review-blockers li{padding:11px 0;font-size:11px}.control-review-blockers li+li{border-top:1px solid var(--line)}.control-review-blockers li a{color:var(--accent)}.control-review-blockers li p{margin-top:4px!important}.stage-page-proposals{margin-top:auto!important;padding-top:12px;border-top:1px solid var(--line)}
:root{--ink:#151827;--muted:#5d6475;--line:#dfe3ef;--paper:#f6f7fb;--panel:#fff;--accent:#0000a5;--accent-soft:#eef1ff;--accent-light:#8aa1ff;--focus:#0000e0;--amber:#8a5200;--red:#a13a31;--sidebar:linear-gradient(135deg,#000070 0%,#000035 60%);--primary-gradient:linear-gradient(135deg,#000070 0%,#000035 60%);--surface-soft:#f2f4fa;--surface-muted:#eceff7;--field:#fff;--field-readonly:#eef0f6;--code-bg:#10162b;--code-ink:#e8ebff;--shadow:0 8px 28px rgba(0,0,53,.08);color-scheme:light dark;font-family:Inter,ui-sans-serif,system-ui,-apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif;color:var(--ink);background:var(--paper);font-synthesis:none}
*{box-sizing:border-box}body{margin:0;min-width:320px;background:var(--paper)}button,input,select,textarea{font:inherit}a{color:inherit}@keyframes spinner-rotate{to{transform:rotate(360deg)}}.spinner{display:inline-block;flex:0 0 auto;width:1em;height:1em;border:2px solid currentColor;border-right-color:transparent;border-radius:50%;animation:spinner-rotate .7s linear infinite}.spinner-large{width:30px;height:30px;border-width:3px}.loading,.detail-loading,.muted.is-loading,.save-status.is-loading,.onboarding-save-status.is-loading,.button.is-loading{display:flex;align-items:center;gap:9px}.loading{min-height:100vh;justify-content:center;color:var(--muted)}.state-loading{display:flex;align-items:flex-start;gap:16px}.state-loading>.spinner{margin-top:5px;color:var(--accent)}.state-loading h2{margin:5px 0 8px}.state-loading p:last-child{margin:0;color:var(--muted)}.skip-link{position:fixed;left:1rem;top:-4rem;z-index:100;padding:.7rem 1rem;background:#fff}.skip-link:focus{top:1rem}.loading,.fatal{padding:3rem}.shell{display:grid;grid-template-columns:248px 1fr;min-height:100vh}.sidebar{position:fixed;inset:0 auto 0 0;width:248px;background:var(--sidebar);color:#eef1ff;padding:25px 18px 18px;overflow:auto;z-index:20}.brand{display:flex;align-items:center;gap:12px;text-decoration:none;margin:0 7px 27px}.brand .mark{display:block;width:39px;height:39px;border-radius:10px}.brand strong,.brand small{display:block}.brand strong{color:#fff;font-size:18px}.brand small{font-size:13.2px;color:#c5cae2;margin-top:2px}.nav-home,.nav-items a{display:flex;justify-content:space-between;align-items:center;text-decoration:none;border-radius:7px;padding:8px 10px;font-size:15.6px;color:#d5d9ed}.nav-home{margin-bottom:9px}.nav-home:hover,.nav-items a:hover,.nav-home.current,.nav-items a.current{background:#202066;color:#fff}.nav-heading{width:100%;border:0;background:none;color:#b4bbdc;text-transform:uppercase;letter-spacing:.11em;font-size:12px;font-weight:750;display:flex;align-items:center;justify-content:space-between;padding:13px 10px 5px;cursor:pointer}.chevron{display:grid;place-items:center;width:14px;height:22px;font-size:0;line-height:1;transform:none}.chevron:before{content:"";width:6px;height:6px;border-right:1.5px solid currentColor;border-bottom:1.5px solid currentColor;transform:rotate(-45deg);transform-origin:center;transition:transform .15s}.nav-items{display:none}.nav-group.open .nav-items{display:block}.nav-items small{font-size:12px;color:#b8bed7}.side-foot{position:sticky;bottom:-18px;margin:25px -18px -18px;padding:17px 25px;background:#000024;border-top:1px solid #34345f;color:#cbd0e5;font-size:13.2px;display:flex;align-items:center;gap:8px}.status-dot{width:8px;height:8px;border-radius:50%;background:#9aa39f;display:inline-block;flex:0 0 auto}.status-dot.good,.badge.good{background:#6abf8c}.status-dot.warn,.badge.warn{background:#e9a445}.status-dot.bad,.badge.bad{background:#dc6c5d}.status-dot.neutral{background:#9aabff}.workspace{grid-column:2;min-width:0}.topbar{height:86px;background:rgba(255,255,255,.88);backdrop-filter:blur(10px);border-bottom:1px solid var(--line);padding:0 32px;display:flex;align-items:center;gap:23px;position:sticky;top:0;z-index:10}.topbar>div:first-of-type{min-width:190px}.topbar h1{font-size:20.4px;line-height:1.1;margin:3px 0 0}.eyebrow,.kicker{color:var(--accent);text-transform:uppercase;letter-spacing:.12em;font-weight:760;font-size:10.8px;margin:0}.search{height:39px;max-width:240px;flex:1;margin-left:auto;display:flex;align-items:center;gap:9px;background:#f2f4fa;border:1px solid #dfe3ef;border-radius:8px;padding:0 10px;color:#5d6475}.search input{border:0;outline:0;background:none;min-width:0;flex:1;font-size:15.6px}.search kbd{background:#fff;border:1px solid #dfe3ef;border-radius:4px;padding:1px 5px;font-size:12px}.mobile-sidebar-search{display:none}.repo-chip{display:flex;align-items:center;gap:8px;border:1px solid var(--line);border-radius:8px;padding:10px 12px;color:var(--muted);font-size:13.2px;white-space:nowrap;text-decoration:none}.mobile-nav{display:none}.page{padding:30px 34px 70px;max-width:1510px;margin:auto}.hero{color:#f8f9ff;background:linear-gradient(120deg,#000070,#000035);border-radius:13px;padding:28px 31px;display:flex;justify-content:space-between;align-items:end;min-height:158px;box-shadow:var(--shadow);position:relative;overflow:hidden}.hero:after{content:"";position:absolute;width:270px;height:270px;border:55px solid rgba(138,161,255,.1);border-radius:50%;right:-80px;top:-145px}.hero .kicker{color:#cbd3ff}.hero h2{font-family:Georgia,serif;font-weight:500;font-size:33.6px;margin:10px 0 8px;letter-spacing:-.02em}.hero p:not(.kicker){margin:0;color:#dde1f4;font-size:15.6px;max-width:650px}.hero-meta{display:flex;gap:15px;position:relative;z-index:1}.hero-meta span{font-size:12px;text-transform:uppercase;letter-spacing:.08em;color:#e6e8f7;border-left:1px solid #6874ab;padding-left:15px}.metrics{display:grid;grid-template-columns:repeat(4,1fr);gap:12px;margin:14px 0}.metric{background:#fff;border:1px solid var(--line);border-radius:10px;padding:16px 18px;box-shadow:0 2px 8px rgba(21,40,33,.025)}.metric-label{font-size:12px;text-transform:uppercase;letter-spacing:.08em;color:var(--muted);display:flex;align-items:center;gap:7px}.metric>strong{display:block;font-family:Georgia,serif;font-size:30px;font-weight:500;margin:8px 0 2px}.metric>small{font-size:12px;color:#697184}.dashboard-grid{display:grid;grid-template-columns:repeat(3,1fr);gap:14px}.panel{background:#fff;border:1px solid var(--line);border-radius:11px;padding:21px;min-width:0;box-shadow:0 2px 8px rgba(21,40,33,.025)}.span-2{grid-column:span 2}.panel-head{display:flex;align-items:start;justify-content:space-between;gap:15px;margin-bottom:18px}.panel-head h3{font-size:16.8px;margin:4px 0 0}.panel-head>a{font-size:13.2px;color:var(--accent);font-weight:700}.audit-progress{display:grid;grid-template-columns:105px 1fr;gap:11px 20px;align-items:end}.progress-number strong{font-family:Georgia,serif;font-size:36px;font-weight:500;display:block}.progress-number span{font-size:12px;color:var(--muted)}.progress{height:9px;background:#eceff7;border-radius:9px;overflow:hidden}.progress span{display:block;height:100%;background:linear-gradient(90deg,#0000a5,var(--accent-light));border-radius:9px}.progress-meta{grid-column:2;display:flex;justify-content:space-between;font-size:10.8px;text-transform:uppercase;letter-spacing:.08em;color:#5d6475}.due-list{display:grid}.due-list a{display:grid;grid-template-columns:60px 1fr;text-decoration:none;border-top:1px solid #e8ebf3;padding:10px 0;align-items:center}.due-list a:first-child{border:0;padding-top:0}.due-list time{font-size:12px;color:var(--accent);font-weight:750}.due-list strong,.due-list small{display:block}.due-list strong{font-size:13.2px}.due-list small{font-size:10.8px;color:var(--muted);margin-top:3px}.resource-bars{display:grid;gap:11px}.resource-bars a{display:grid;grid-template-columns:105px 1fr 20px;gap:9px;align-items:center;text-decoration:none;font-size:12px}.resource-bars i{height:5px;background:#e8ebf3;border-radius:5px;overflow:hidden}.resource-bars b{display:block;height:100%;background:#6676dd;border-radius:5px}.resource-bars strong{text-align:right}.catalog{display:grid;grid-template-columns:repeat(4,1fr);gap:7px}.catalog a{display:flex;justify-content:space-between;text-decoration:none;padding:9px 11px;background:#f2f4fa;border-radius:6px;font-size:12px}.catalog a:hover{background:var(--accent-soft)}.page-intro{display:flex;justify-content:space-between;align-items:end;margin-bottom:25px}.page-intro h2,.detail-head h2{font-family:Georgia,serif;font-size:37.2px;font-weight:500;margin:7px 0}.page-intro p:not(.kicker){color:var(--muted);max-width:700px;font-size:15.6px;margin:0}.button{border:1px solid #d0d5e3;background:#fff;border-radius:7px;padding:9px 13px;cursor:pointer;font-size:14.4px;font-weight:650}.button.primary{background:var(--accent);border-color:var(--accent);color:#fff}.button.danger{color:var(--red)}.list-tools{display:flex;align-items:center;gap:10px;margin-bottom:12px}.list-tools label{flex:1}.list-tools input,.list-tools select{width:100%;border:1px solid var(--line);border-radius:7px;background:#fff;padding:10px 12px;font-size:14.4px}.list-tools select{width:auto}.list-tools>span{color:var(--muted);font-size:12px}.record-table-wrap{background:#fff;border:1px solid var(--line);border-radius:10px;overflow:auto}.record-table{width:100%;border-collapse:collapse;font-size:13.2px}.record-table th{background:#f2f4fa;text-align:left;text-transform:uppercase;letter-spacing:.08em;color:#75817b;font-size:10.8px;padding:11px 14px;border-bottom:1px solid var(--line)}.record-table td{padding:13px 14px;border-bottom:1px solid #e8ebf3;vertical-align:top}.record-table tr:last-child td{border-bottom:0}.record-table code{font-size:10.8px;color:#5d6475}.record-title{display:block;color:var(--ink);font-weight:700;text-decoration:none}.record-table td>small{display:block;color:#6a7181;margin-top:3px}.record-table td[data-label="Description"]{min-width:260px;max-width:520px;color:var(--muted);line-height:1.45}.badge,.tag,.type-pill{display:inline-block;border-radius:99px;background:#eceff7;padding:3px 7px;font-size:10.8px;text-transform:uppercase;letter-spacing:.05em;white-space:nowrap}.tag{text-transform:none;margin:1px}.badge.status-active,.badge.status-approved,.badge.status-complete,.badge.status-passed,.badge.status-accepted{background:#ddefe5;color:#176143}.badge.status-open,.badge.status-high,.badge.status-critical,.badge.status-failed{background:#f5ded9;color:#8d352c}.badge.status-draft,.badge.status-planned,.badge.status-in-progress,.badge.status-medium{background:#f7e9cf;color:#855717}.breadcrumbs{display:flex;gap:8px;color:var(--muted);font-size:13.2px;margin-bottom:20px}.detail-head{display:flex;justify-content:space-between;align-items:end;margin-bottom:22px}.detail-head h2{margin-bottom:4px}.detail-head>div>code{font-size:12px;color:var(--muted)}.actions{display:flex;gap:7px}.detail-grid{display:grid;grid-template-columns:minmax(0,2fr) minmax(270px,1fr);gap:14px}.detail-grid aside{display:grid;gap:14px;align-content:start}.detail-main{padding:29px}.content-label{color:#75817b;text-transform:uppercase;letter-spacing:.08em;font-size:10.8px;border-bottom:1px solid var(--line);padding-bottom:13px;margin-bottom:23px}.markdown{max-width:790px}.markdown h1{font-family:Georgia,serif;font-size:34.8px;font-weight:500}.markdown h2{font-family:Georgia,serif;font-size:27.6px;font-weight:500;margin-top:1.8em}.markdown h3{font-size:18px;margin-top:1.7em}.markdown p,.markdown li{font-size:15.6px;line-height:1.65;color:#272c3b}.markdown code{background:#eef0f6;border-radius:3px;padding:1px 4px}.markdown pre{padding:15px;background:#10162b;color:#e8ebff;border-radius:7px;overflow:auto}.markdown blockquote{border-left:3px solid var(--accent-light);padding:4px 15px;color:var(--muted);margin-left:0}.pdf-blanks{display:table;margin:16px 0}.pdf-blanks>div{display:table-row}.pdf-blanks>div>span{display:table-cell;height:1.8em;padding-right:12px}.pdf-blanks .pdf-blank{min-width:150px;border-bottom:1px solid currentColor}.table-wrap{overflow:auto}.markdown table{border-collapse:collapse;width:100%;font-size:13.2px}.markdown th,.markdown td{border:1px solid var(--line);padding:8px;text-align:left}.metadata{margin:0}.metadata>div{display:grid;grid-template-columns:105px 1fr;gap:10px;border-top:1px solid #e8ebf3;padding:10px 0}.metadata>div:first-child{border-top:0;padding-top:0}.metadata dt{font-size:10.8px;text-transform:uppercase;letter-spacing:.06em;color:#5d6475}.metadata dd{margin:0;font-size:13.2px;min-width:0}.compact-json{white-space:pre-wrap;font-size:10.8px}.git-panel>code{font-size:10.8px;word-break:break-all}.git-panel p{font-size:12px;color:var(--muted)}.relation{color:var(--accent);text-decoration:none}.history{display:grid}.history>div{display:grid;grid-template-columns:60px 1fr;gap:8px;padding:8px 0;border-top:1px solid #e8ebf3}.history>div:first-child{border-top:0}.history code{font-size:10.8px;color:var(--accent)}.history strong,.history small{display:block}.history strong{font-size:12px}.history small{font-size:10.8px;color:var(--muted);margin-top:2px}.empty{padding:25px;color:#697184;text-align:center;font-size:13.2px;background:#f4f5fa;border-radius:7px}.changes{padding-left:18px}.changes li{margin:8px 0}.diagnostics>div{display:grid;grid-template-columns:max-content minmax(120px,180px) minmax(0,1fr);gap:10px;align-items:start;border-top:1px solid var(--line);padding:10px 0}.diagnostics p{margin:0;font-size:13.2px;overflow-wrap:anywhere}.diagnostics code{font-size:10.8px;overflow-wrap:anywhere}.editor,.search-results{width:min(760px,calc(100vw - 30px));border:0;border-radius:12px;padding:0;box-shadow:0 25px 80px rgba(0,0,24,.28)}dialog::backdrop{background:rgba(0,0,24,.55)}.editor form,.search-results{padding:23px}.dialog-head{display:flex;justify-content:space-between;align-items:start}.dialog-head h2{font-family:Georgia,serif;font-weight:500;margin:5px 0 0}.icon-button{border:0;background:#eceff7;width:32px;height:32px;border-radius:50%;font-size:26.4px;cursor:pointer}.editor form>p{font-size:13.2px;color:var(--muted)}.editor textarea{width:100%;height:440px;border:1px solid var(--line);border-radius:7px;background:#10162b;color:#e8ebff;padding:15px;font:13.2px/1.5 ui-monospace,SFMono-Regular,Menlo,monospace;tab-size:2px}.dialog-actions{display:flex;justify-content:end;gap:8px;margin-top:14px}.dialog-error{color:var(--red);font-size:13.2px;min-height:18px;margin-top:7px}.result-list{display:grid;margin-top:17px;max-height:60vh;overflow:auto}.result-list a{display:block;text-decoration:none;padding:11px;border-top:1px solid var(--line)}.result-list strong,.result-list small{display:block}.result-list small{color:var(--muted);margin-top:3px}.muted{color:#737a8b}.sr-only{position:absolute;width:1px;height:1px;padding:0;margin:-1px;overflow:hidden;clip:rect(0,0,0,0);white-space:nowrap;border:0}
.topbar-readiness{display:grid;grid-template-columns:minmax(0,1fr);gap:3px;flex:0 1 220px;min-width:155px;padding:5px 8px;border:1px solid transparent;border-radius:8px;color:var(--ink);text-decoration:none}.topbar-readiness:hover{border-color:var(--accent-light);background:var(--accent-soft)}.topbar-readiness-copy{display:grid;grid-template-columns:minmax(0,1fr) auto;gap:7px;align-items:center}.topbar-readiness-copy>span{overflow:hidden;color:var(--muted);font-size:9.6px;font-weight:700;text-overflow:ellipsis;text-transform:uppercase;letter-spacing:.08em;white-space:nowrap}.topbar-readiness-copy>strong{font-size:10.8px;line-height:1}.topbar-readiness>.progress{width:100%;height:5px}.topbar-status{display:flex;flex:1 1 auto;min-width:0;align-items:center;justify-content:flex-end;gap:8px;margin-left:auto}.program-select select{max-width:180px;border:1px solid var(--line);border-radius:8px;padding:9px 28px 9px 10px;background:var(--surface);color:var(--ink);font:inherit}.topbar-status .topbar-search{flex:0 1 240px;width:240px;min-width:140px;margin-left:0}.repo-chip,.validation-chip{display:flex;align-items:center;gap:8px;border:1px solid var(--line);border-radius:8px;padding:10px 12px;color:var(--muted);font-size:13.2px;white-space:nowrap;text-decoration:none}.repo-chip:hover,.validation-chip:hover{color:var(--ink);border-color:var(--accent-light)}
.metadata>div{grid-template-columns:minmax(140px,1fr) minmax(0,2.5fr)}.metadata dt{min-width:0;overflow-wrap:anywhere}.detail-grid>.detail-metadata-wide{grid-column:1/-1}.metadata>div:has(>dd>.object-value-list){grid-template-columns:minmax(0,1fr)}.editor textarea{tab-size:2}
.is-loading>.spinner,.state-loading>.spinner{align-self:center;margin-top:0}.state-loading,.repository-sync-alert.is-loading{align-items:center}.topbar-readiness.is-loading .topbar-readiness-copy>strong{display:flex;align-items:center;justify-content:center}
@media(prefers-reduced-motion:reduce){.spinner{animation:none}}
.audit-progress-empty{padding:11px 13px;border-radius:8px;background:var(--surface-soft)}.audit-progress-empty strong,.audit-progress-empty span{display:block}.audit-progress-empty strong{font-size:13.2px}.audit-progress-empty span{margin-top:4px;color:var(--muted);font-size:10.8px}
.icon-button{position:relative;display:grid;place-items:center;padding:0;color:var(--ink);font-size:0}.icon-button:before,.icon-button:after{content:"";position:absolute;width:13px;height:2px;border-radius:2px;background:currentColor;transform:rotate(45deg)}.icon-button:after{transform:rotate(-45deg)}
html,body{height:100%;overflow:hidden}.shell{grid-template-columns:248px minmax(0,1fr);height:100vh;min-height:0}.sidebar{display:flex;flex-direction:column;height:100vh;overflow:hidden;overscroll-behavior:contain}.workspace{height:100vh;overflow-x:hidden;overflow-y:auto;overscroll-behavior:contain;-webkit-overflow-scrolling:touch}
.topbar{height:63px}
.sidebar-nav{scrollbar-width:none;-ms-overflow-style:none}.sidebar-nav::-webkit-scrollbar{display:none}
.brand{flex:0 0 auto;margin-bottom:18px}.sidebar-nav{--nav-control-width:14px;flex:1;min-height:0;overflow-x:hidden;overflow-y:auto;overscroll-behavior:contain;padding-right:1px}.nav-home{margin-bottom:10px}.nav-stage>.nav-heading{display:grid;grid-template-columns:24px minmax(0,1fr) var(--nav-control-width);gap:6px;align-items:center;padding:7px 6px;border-radius:7px;color:#d5d9ed;text-align:left;text-transform:none;letter-spacing:0}.nav-stage>.nav-heading:hover{background:rgba(255,255,255,.08);color:#fff}.nav-stage-number{display:grid;place-items:center;width:22px;height:22px;border:1px solid rgba(255,255,255,.26);border-radius:50%;font-size:9.6px}.nav-stage-copy,.nav-stage-copy strong,.nav-stage-copy small{display:block;min-width:0}.nav-stage-copy strong{font-size:12px;line-height:1.25}.nav-stage-copy small{margin-top:2px;color:#aeb6d8;font-size:9.6px;line-height:1.25;font-weight:500}.nav-stage>.nav-items{margin:2px 0 8px 17px;padding:1px 0 5px 12px;border-left:1px solid rgba(255,255,255,.14)}.nav-subgroup>.nav-subheading,.nav-subgroup>.nav-items a{width:100%;display:grid;grid-template-columns:minmax(0,1fr) var(--nav-control-width);gap:6px;align-items:center;padding-right:6px}.nav-subgroup>.nav-subheading{border:0;background:none;padding-top:7px;padding-bottom:4px;padding-left:7px;color:#919bc4;text-align:left;text-transform:uppercase;letter-spacing:.09em;font-size:9.6px;font-weight:780;cursor:pointer}.nav-control,.nav-control-slot{justify-self:end;width:var(--nav-control-width);text-align:right}.nav-subgroup>.nav-items{padding:1px 0 4px 3px}.nav-subgroup>.nav-items a{padding-top:6px;padding-bottom:6px;padding-left:8px;font-size:13.2px}.nav-group.open>.nav-heading>.chevron:before,.nav-group.open>.nav-subheading>.chevron:before{transform:rotate(45deg)}.nav-stage.open>.nav-items>.nav-subgroup:not(.open)>.nav-items{display:none}.sidebar-footer{flex:0 0 auto;margin:10px -18px -18px;padding:10px 18px 14px;background:#000024;border-top:1px solid rgba(255,255,255,.14)}.organization-nav{display:grid;grid-template-columns:32px minmax(0,1fr) 12px;gap:9px;align-items:center;padding:8px;border-radius:8px;color:#eef1ff;text-decoration:none}.organization-nav:hover,.organization-nav.current{background:rgba(255,255,255,.11)}.organization-mark{display:grid;place-items:center;width:32px;height:32px;border:1px solid rgba(255,255,255,.25);border-radius:50%;background:rgba(255,255,255,.08);font-size:13.2px;font-weight:800}.organization-nav strong,.organization-nav small{display:block;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.organization-nav strong{font-size:12px}.organization-nav small{margin-top:2px;color:#aeb6d8;font-size:9.6px}.organization-arrow{color:#aeb6d8;font-size:19.2px}.organization-grid{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:14px}.organization-links{display:grid}.organization-links a{display:flex;align-items:center;justify-content:space-between;gap:12px;padding:12px 0;border-top:1px solid var(--line);text-decoration:none}.organization-links a:first-child{padding-top:0;border-top:0}.organization-links strong,.organization-links small{display:block}.organization-links strong{font-size:13.2px}.organization-links small{margin-top:3px;color:var(--muted);font-size:10.8px;line-height:1.4}.organization-links b{color:var(--accent);font-size:13.2px}.organization-links a:hover strong{color:var(--accent)}
.nav-stage>.nav-items>a.nav-direct{display:grid;grid-template-columns:minmax(0,1fr) var(--nav-control-width);gap:6px;align-items:center;width:100%;padding:6px 6px 6px 7px;font-size:13.2px}
.nav-heading-row{display:grid;grid-template-columns:minmax(0,1fr) 24px;gap:2px;align-items:stretch}.nav-heading-row>.nav-heading{display:grid;grid-template-columns:24px minmax(0,1fr);gap:6px;align-items:center;width:100%;padding:7px 6px;border-radius:7px;color:#d5d9ed;text-align:left;text-transform:none;letter-spacing:0;text-decoration:none}.nav-heading-row>.nav-heading:hover,.nav-heading-row>.nav-heading.current{background:rgba(255,255,255,.1);color:#fff}.nav-toggle{display:grid;place-items:center;width:24px;height:auto;min-height:100%;padding:0;border:0;border-radius:6px;background:none;color:#aeb6d8;cursor:pointer}.nav-toggle:hover{background:rgba(255,255,255,.1);color:#fff}.nav-chevron{display:block;width:12px;height:12px;place-self:center;fill:none;stroke:currentColor;stroke-width:1.5;stroke-linecap:round;stroke-linejoin:round;transition:transform .15s}.nav-subheading-row{display:grid;grid-template-columns:minmax(0,1fr) 22px;gap:2px;align-items:center;width:100%;padding:0;border:0;border-radius:6px;background:none;color:#919bc4;cursor:pointer}.nav-subheading-row:hover{background:rgba(255,255,255,.1);color:#fff}.nav-subheading-row>.nav-subheading{display:flex;align-items:center;min-width:0;padding:7px;color:inherit;text-align:left;text-transform:uppercase;letter-spacing:.09em;font-size:9.6px;font-weight:780}.nav-group.open>.nav-heading-row .nav-chevron,.nav-group.open>.nav-subheading-row .nav-chevron{transform:rotate(90deg)}
.stage-instructions{margin-top:14px;padding:0 18px;background:var(--panel);border:1px solid var(--line);border-radius:10px}.stage-instructions>summary{padding:14px 0;cursor:pointer;font-size:12px;font-weight:700}.stage-instructions-body{display:grid;grid-template-columns:repeat(auto-fit,minmax(240px,1fr));gap:18px;padding:2px 0 18px}.stage-instructions h3{margin:0 0 7px;font-size:12px}.stage-instructions ol{margin:0;padding-left:20px}.stage-instructions li{margin:0 0 6px;color:var(--muted);font-size:11px;line-height:1.5}
.stage-overview-hero{display:grid;grid-template-columns:minmax(0,1fr) 300px;gap:28px;align-items:center;padding:26px 28px;background:var(--panel);border:1px solid var(--line);border-radius:12px;box-shadow:var(--shadow)}.stage-overview-hero h2,.group-overview-head h2{font:500 37.2px Georgia,serif;margin:7px 0}.stage-overview-hero>div>p:not(.kicker),.group-overview-head>div>p:not(.kicker){max-width:760px;color:var(--muted);font-size:14.4px;line-height:1.55;margin:0}.stage-progress-card{padding:15px 17px;background:var(--paper);border:1px solid var(--line);border-radius:9px}.stage-progress-card>div:first-child{display:flex;align-items:center;justify-content:space-between;margin-bottom:11px}.stage-progress-card>div:first-child>strong{font:500 33.6px Georgia,serif}.stage-progress-card p{color:var(--muted);font-size:10.8px;line-height:1.45;margin:9px 0 0}.badge.neutral{background:#e5e8f2;color:#555e73}.stage-overview-layout{display:grid;grid-template-columns:320px minmax(0,1fr);gap:15px;margin-top:15px;align-items:start}.stage-plan ol,.group-plan ol{display:grid;gap:12px;padding-left:20px;margin:0}.stage-plan li,.group-plan li{padding-left:4px;color:var(--ink);font-size:13.2px;line-height:1.5}.stage-groups{min-width:0}.stage-groups>.section-head{margin:4px 0 13px}.stage-group-grid{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:10px}.stage-group-card{position:relative;display:block;min-height:138px;padding:18px 38px 17px 18px;background:var(--panel);border:1px solid var(--line);border-radius:10px;text-decoration:none;box-shadow:0 2px 8px rgba(21,40,33,.025)}.stage-group-card:hover{border-color:var(--accent-light)}.stage-group-card h3{font-size:15.6px;margin:0 0 7px}.stage-group-card p{color:var(--muted);font-size:12px;line-height:1.5;margin:0}.stage-group-card small{display:block;color:var(--accent);font-size:9.6px;font-weight:700;margin-top:12px}.stage-group-arrow{position:absolute;right:16px;top:16px;color:var(--accent);font-size:24px}.group-overview-head{display:flex;justify-content:space-between;align-items:end;gap:25px;margin-bottom:15px}.stage-status-link{display:grid;grid-template-columns:auto auto;align-items:center;gap:4px 12px;min-width:155px;padding:12px 14px;background:var(--panel);border:1px solid var(--line);border-radius:9px;text-decoration:none}.stage-status-link>strong{font:500 28.8px Georgia,serif;text-align:right}.stage-status-link>small{grid-column:1/-1;color:var(--muted);font-size:9.6px;text-align:right}.relationship-note{display:grid;grid-template-columns:250px minmax(0,1fr);gap:20px;align-items:center;margin-bottom:15px;padding:17px 20px;background:var(--accent-soft);border:1px solid #cbd3ff;border-radius:10px}.relationship-note h3{font-size:15.6px;margin:5px 0 0}.relationship-note>p{color:var(--muted);font-size:12px;line-height:1.55;margin:0}.relationship-note code{font-size:10.8px}.group-plan{margin-bottom:24px}.group-related-links{display:flex;align-items:center;gap:8px;margin-top:18px;padding-top:14px;border-top:1px solid var(--line)}.group-related-links>span{color:var(--muted);font-size:10.8px;margin-right:auto}.group-destinations>.section-head{margin-bottom:12px}.group-destination-grid{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:11px}.group-destination-card{display:grid;grid-template-columns:minmax(0,1fr) 100px;gap:16px;min-height:150px;padding:18px;background:var(--panel);border:1px solid var(--line);border-radius:10px;text-decoration:none;box-shadow:0 2px 8px rgba(21,40,33,.025)}.group-destination-card:hover{border-color:var(--accent-light)}.group-destination-card h3{font-size:15.6px;margin:5px 0 7px}.group-destination-card p:not(.kicker){color:var(--muted);font-size:10.8px;line-height:1.5;margin:0}.destination-rollup{align-self:center;text-align:right}.destination-rollup strong,.destination-rollup small{display:block}.destination-rollup strong{font:500 32.4px Georgia,serif}.destination-rollup small{color:var(--muted);font-size:9.6px;line-height:1.35;margin-top:3px}
.collection-review-panel{margin:16px 0 22px}.collection-review-panel.required{border-color:#d8bd78}.collection-review-panel.current{border-color:#b9dac6}.collection-review-head{display:flex;align-items:flex-start;justify-content:space-between;gap:24px}.collection-review-head h3{margin:4px 0 6px}.collection-review-head p:not(.kicker){max-width:900px;margin:0;color:var(--muted);font-size:11px;line-height:1.5}.collection-review-panel details{margin-top:13px;padding:10px 12px;border:1px solid var(--line);border-radius:7px;background:var(--surface-soft)}.collection-review-panel summary{cursor:pointer;font-size:11px;font-weight:750}.collection-review-panel ul,.collection-review-checks ul{margin:9px 0 0;padding-left:20px;color:var(--muted);font-size:10.4px;line-height:1.55}.collection-review-foot{display:flex;align-items:center;justify-content:space-between;gap:20px;margin-top:13px}.collection-review-result{display:flex;align-items:baseline;gap:8px;margin:0}.collection-review-result strong{font-size:11px}.collection-review-result span{color:var(--muted);font-size:10.4px}.collection-review-checks{margin:13px 0;padding:11px 13px;border:1px solid var(--line);border-radius:7px;background:var(--surface-soft)}.collection-review-checks>strong{font-size:11px}.event-dialog-steps.collection-review-checks{margin:15px 0 0;padding:10px;border:0}.collection-review-dialog textarea{box-sizing:border-box;width:100%;resize:vertical}.review-save-status{margin-right:auto;color:var(--muted);font-size:11px}.resource-review-criteria{margin:16px 0 22px;padding:13px 15px;border:1px solid var(--line);border-radius:8px;background:var(--panel)}.resource-review-criteria>strong{font-size:11px}.resource-review-criteria ul{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:5px 28px;margin:9px 0 0;padding-left:20px;color:var(--muted);font-size:10.4px;line-height:1.5}.commit-dialog .resource-review-criteria{margin:12px 0;background:var(--surface-soft)}.record-workflow-action{display:grid;grid-template-columns:auto minmax(140px,1fr);gap:7px;align-items:start;min-width:240px;text-decoration:none}.record-workflow-action strong,.record-workflow-action small{display:block}.record-workflow-action strong{font-size:10.4px}.record-workflow-action small{margin-top:2px;color:var(--muted);font-size:9.2px;line-height:1.35}.record-workflow-clear{color:var(--muted);font-size:10px;white-space:nowrap}.workflow-guidance{margin:16px 0 22px}.workflow-guidance .panel-head{align-items:flex-start;margin-bottom:12px}.workflow-guidance .panel-head h3{margin:4px 0}.workflow-guidance .panel-head p:not(.kicker){margin:4px 0 0;color:var(--muted);font-size:11px}.workflow-findings{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:7px}.workflow-findings>a,.workflow-findings>div{display:grid;grid-template-columns:auto minmax(0,1fr);gap:9px;align-items:start;padding:10px 11px;border:1px solid var(--line);border-radius:7px;background:var(--surface-soft);text-decoration:none}.workflow-findings strong,.workflow-findings small{display:block}.workflow-findings strong{font-size:11px}.workflow-findings small{margin-top:3px;color:var(--muted);font-size:9.6px;line-height:1.4}.workflow-finding-status{min-width:62px;padding:3px 5px;border-radius:99px;background:var(--accent-soft);color:var(--accent);font-size:8.4px;font-weight:750;text-align:center;text-transform:uppercase;letter-spacing:.04em}.workflow-finding-status.overdue,.workflow-finding-status.blocked{background:#f5ded9;color:#8d352c}.workflow-finding-status.ready,.workflow-finding-status.due,.workflow-finding-status.open{background:#f7e9cf;color:#855717}.workflow-finding-status.complete{background:#ddefe5;color:#176143}.workflow-guidance-more{margin:10px 0 0;color:var(--muted);font-size:9.6px}.workflow-guidance-more>summary{cursor:pointer;font-weight:750}.workflow-findings-more{margin-top:9px}.workflow-guidance-more>p{margin:8px 0 0}.context-workflow{display:flex;align-items:center;justify-content:space-between;gap:24px;margin:-8px 0 18px;padding:17px 19px;background:var(--accent-soft);border:1px solid #cbd3ff;border-radius:10px}.context-workflow h3{font-size:16px;margin:4px 0 5px}.context-workflow p:not(.kicker){color:var(--muted);font-size:12px;line-height:1.5;margin:0;max-width:850px}.context-workflow .button{white-space:nowrap}.policy-lifecycle-note{display:grid;grid-template-columns:minmax(0,1.5fr) minmax(260px,1fr);gap:24px;margin-top:18px}.policy-lifecycle-note h3{margin:5px 0 8px}.policy-lifecycle-note p:not(.kicker),.policy-library-proposals p{color:var(--muted);font-size:11px;line-height:1.55}.policy-library-proposals{display:grid;gap:8px}.policy-library-proposals article{padding:11px;border:1px solid var(--line);border-radius:8px;background:var(--surface-soft)}.policy-library-proposals p{margin:5px 0 8px}.policy-activation{display:grid;gap:12px;margin-top:22px}.policy-activation-grid{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:10px}.policy-activation-card{padding:17px 18px;border:1px solid #d8bd78;border-radius:10px;background:var(--panel)}.policy-activation-card.active-and-operating{border-color:#b9dac6}.policy-activation-card h3{margin:7px 0 0}.policy-activation-gaps{display:grid;gap:9px;margin-top:13px}.policy-activation-gaps>div{padding-top:8px;border-top:1px solid var(--line)}.policy-activation-gaps small{display:block;margin-bottom:6px;color:var(--muted);font-size:9.6px;font-weight:700;text-transform:uppercase;letter-spacing:.05em}.policy-activation-warning{margin:11px 0 0;padding:9px 10px;border-radius:7px;background:#f7e9cf;color:#6d4917;font-size:10.4px;line-height:1.45}.evidence-map{display:grid;gap:12px;margin-top:18px}.evidence-map-head{display:flex;align-items:center;justify-content:space-between;gap:24px;padding:20px 22px;background:var(--accent-soft);border:1px solid #cbd3ff;border-radius:11px}.evidence-map-head>div:first-child{max-width:760px}.evidence-map-head h2{font:500 24px Georgia,serif;margin:5px 0 7px}.evidence-map-head p:not(.kicker){color:var(--muted);font-size:12px;line-height:1.55;margin:0}.evidence-map-actions{display:flex;gap:8px}.evidence-map-card{padding:18px 20px;background:var(--panel);border:1px solid var(--line);border-radius:10px;box-shadow:0 2px 8px rgba(21,40,33,.025)}.evidence-map-card.complete{border-color:#b9dac6}.evidence-map-card-head{display:flex;align-items:start;justify-content:space-between;gap:20px}.evidence-map-card-head h3{font-size:16px;margin:7px 0 0}.evidence-map-card-head>small{color:var(--muted);font-size:10px;text-align:right}.evidence-map-card>p{color:var(--muted);font-size:12px;line-height:1.55;margin:12px 0}.evidence-map-expectation{display:grid;grid-template-columns:120px minmax(0,1fr);gap:12px;padding:8px 0;border-top:1px solid var(--line);font-size:11px;line-height:1.5}.evidence-map-expectation strong{color:var(--muted);font-size:9.6px;text-transform:uppercase;letter-spacing:.06em}.evidence-map-expectation code{background:var(--paper);border-radius:4px;padding:2px 5px}.evidence-map-links{display:grid;grid-template-columns:minmax(220px,1fr) minmax(280px,1.2fr);gap:20px;margin-top:13px;padding-top:13px;border-top:1px solid var(--line)}.evidence-map-links>div>small{display:block;color:var(--muted);font-size:9.6px;font-weight:700;text-transform:uppercase;letter-spacing:.06em;margin-bottom:7px}.evidence-map-references,.evidence-map-sources{display:flex;flex-wrap:wrap;gap:5px}.evidence-map-source{display:flex;align-items:center;gap:7px;padding:7px 9px;background:var(--paper);border:1px solid var(--line);border-radius:7px;font-size:11px;text-decoration:none}.evidence-map-source.complete{border-color:#b9dac6;background:#edf7f1}.evidence-map-source small{color:var(--muted);font-size:9px}.evidence-map-status{padding:9px 11px;background:var(--paper);border-radius:7px}.evidence-map-empty{padding:24px;background:var(--panel);border:1px solid var(--line);border-radius:10px}.evidence-map-empty h3{margin:6px 0}.evidence-map-empty p:not(.kicker){color:var(--muted);font-size:12px;margin:0 0 14px}.stage-pages{margin-top:24px}.stage-page-grid{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:10px}.stage-page-card{position:relative;display:flex;flex-direction:column;min-width:0;padding:18px;background:var(--panel);border:1px solid var(--line);border-radius:10px;box-shadow:0 2px 8px rgba(21,40,33,.025);transition:border-color .15s,box-shadow .15s}.stage-page-card:hover{border-color:var(--accent-light);box-shadow:0 5px 16px rgba(21,40,33,.07)}.stage-page-card.complete{border-color:#b9dac6}.stage-page-card-head{display:flex;align-items:center;justify-content:space-between;gap:18px}.stage-page-card-head h3{font-size:15.6px;line-height:1.35;margin:4px 0 0}.stage-page-card-head>div>small{display:block;color:var(--accent);font-size:9.6px;font-weight:700}.stage-page-card>p{color:var(--muted);font-size:12px;line-height:1.5;margin:13px 0 0}.stage-page-tasks{position:relative;z-index:2;display:grid;gap:6px;margin-top:13px}.stage-page-tasks>a{display:grid;grid-template-columns:auto minmax(0,1fr);gap:8px;align-items:start;padding:9px;border:1px solid var(--line);border-radius:7px;background:var(--surface-soft);text-decoration:none}.stage-page-tasks>a:hover{border-color:var(--accent-light)}.stage-page-tasks strong,.stage-page-tasks small{display:block}.stage-page-tasks strong{font-size:10.8px}.stage-page-tasks small{margin-top:2px;color:var(--muted);font-size:9.4px;line-height:1.35}.stage-page-tasks-more{color:var(--muted);font-size:9.4px}.stage-page-rollup{display:flex;flex:0 0 104px;flex-direction:column;justify-content:center;text-align:right}.stage-page-rollup strong,.stage-page-rollup small{display:block}.stage-page-rollup strong{font:500 24px Georgia,serif}.stage-page-rollup small{color:var(--muted);font-size:9.6px;line-height:1.35;margin-top:2px}.stage-page-card-foot{display:flex;align-items:center;justify-content:space-between;gap:10px;margin-top:auto;padding-top:15px}.stage-page-completion-state{color:var(--muted);font-size:10.8px}.stage-page-completion-state.complete{color:#176143;font-weight:700}.stage-page-open{color:var(--accent);font-size:12px;font-weight:700}.work-queue-section{margin-top:28px}.work-queue-section>.section-head{align-items:end}
.stage-page-card-actions{display:flex;align-items:center;gap:10px}.stage-page-card-actions .stage-page-open{white-space:nowrap}.stage-page-open::after{content:"";position:absolute;inset:0;z-index:1;border-radius:10px}.stage-page-open:focus-visible::after{outline:2px solid var(--focus);outline-offset:2px}.stage-page-open>span{position:relative;z-index:2}
.workflow-findings>a:hover{border-color:var(--accent-light);box-shadow:0 3px 9px rgba(21,40,33,.05)}.workflow-findings>a:focus-visible{outline:2px solid var(--focus);outline-offset:2px}.stage-page-card-head{align-items:flex-start}.stage-page-completion-state{flex:0 0 auto;max-width:150px;padding:5px 8px;border-radius:99px;background:#f7e9cf;color:#855717;font-size:9.6px;font-weight:750;line-height:1.25;text-align:right}.stage-page-completion-state.complete{background:#ddefe5;color:#176143}.obligation-card.workflow-target{outline:2px solid var(--focus);outline-offset:3px}.obligation-card-foot{flex-wrap:wrap}.obligation-card-foot .obligation-links{flex:1 1 120px}
.schedule-decisions{display:grid;gap:14px;margin:18px 0}.schedule-decisions fieldset{display:grid;gap:10px;padding:14px;border:1px solid var(--line);border-radius:8px}.schedule-decisions .schedule-confirmation{display:flex;align-items:flex-start;gap:8px;font-size:13px}.schedule-decisions .schedule-confirmation input[type="checkbox"]{width:16px;height:16px;min-height:0;flex:none;margin-top:2px}.schedule-unchanged{display:grid;gap:10px}.schedule-decisions legend{font-weight:700;font-size:13px}.schedule-decisions label{display:grid;gap:5px}.schedule-decisions select,.schedule-decisions textarea{width:100%}.schedule-decisions p{font-size:11px;color:var(--muted);margin:0}.collection-review-panel.current details{margin-top:8px}.collection-review-detail-content{margin-top:10px}.collection-review-complete-summary{display:flex;align-items:baseline;gap:10px}.collection-review-complete-summary>.kicker{margin:0;white-space:nowrap}.collection-review-panel.current .collection-review-foot{justify-content:flex-end;margin-top:8px}
.collection-review-change-list{margin:14px 0;padding:12px 14px;border:1px solid var(--line);border-radius:7px;background:var(--surface-soft)}.collection-review-change-list>strong{font-size:11px}.collection-review-change-list p{margin:7px 0 0;color:var(--muted);font-size:11px;line-height:1.5}.collection-review-change-list ul{max-height:180px;overflow:auto;margin:9px 0 0;padding-left:20px;font-size:11px;line-height:1.55}.collection-review-change-list li+li{margin-top:5px}.collection-review-change-list li span{color:var(--muted)}
.approval-owner-summary{margin-top:14px;padding-top:12px;border-top:1px solid var(--line)}.approval-owner-summary>p{margin:4px 0;font-size:12px;line-height:1.6}.approval-owner-summary>.kicker{font-size:10px}.collection-review-current-row{display:flex;align-items:center;gap:10px;flex-wrap:wrap}.collection-review-panel.current .collection-review-details{flex:0 0 auto;margin:0;padding:0;border:0;background:transparent}.collection-review-panel.current .collection-review-details>summary{color:var(--accent);white-space:nowrap}.collection-review-panel.current .collection-review-details[open]{flex-basis:100%;order:3;padding:10px 12px;border:1px solid var(--line);border-radius:7px;background:var(--surface-soft)}.collection-review-panel.current .collection-review-details[open]>summary{margin-bottom:10px}.collection-review-panel.current .collection-review-details[open] .collection-review-detail-content{margin-top:0}.collection-review-panel.current .button{margin-left:auto}
@media(max-width:520px){.collection-review-complete-summary{flex:1 1 180px;min-width:0;flex-wrap:wrap}.collection-review-complete-summary .collection-review-result{min-width:0;flex-wrap:wrap}.collection-review-complete-summary .collection-review-result span{overflow-wrap:anywhere}.collection-review-panel.current .button{margin-left:0}}
@media(max-width:520px){.stage-page-card-head{align-items:stretch;flex-direction:column;gap:10px}.stage-page-card-actions{justify-content:space-between}}
.evidence-attachments .panel-head{align-items:flex-start}.evidence-attachments .panel-head h3{margin:0}.evidence-attachments .panel-head p{margin:4px 0 0;color:var(--muted);font-size:10px}.evidence-attachments ul{list-style:none;margin:0;padding:0}.evidence-attachments li{display:flex;align-items:center;justify-content:space-between;gap:10px;padding:9px 0;border-top:1px solid var(--line)}.evidence-attachments li:first-child{border-top:0}.evidence-attachments strong,.evidence-attachments small{display:block}.evidence-attachments strong{font-size:11px}.evidence-attachments small{margin-top:2px;color:var(--muted);font-size:9px;overflow-wrap:anywhere}.evidence-attachments .attachment-empty{display:block;color:var(--muted);font-size:10px;line-height:1.45}.danger-text{color:var(--red)}
.policy-lifecycle-note.single{grid-template-columns:1fr}
.policy-content-table{margin-top:22px}.policy-content-table>.section-head{align-items:end}.policy-content-table>.section-head h2{font:500 27.6px Georgia,serif;margin:5px 0 6px}.policy-content-table>.section-head p:not(.kicker){max-width:720px;margin:0;color:var(--muted);font-size:12px;line-height:1.5}.policy-content-tools{display:flex;align-items:center;justify-content:flex-end;gap:9px;flex-wrap:wrap}.policy-content-tools input[type="search"]{min-width:210px;border:1px solid var(--line);border-radius:7px;background:var(--field);padding:9px 11px}.history-toggle{display:flex;align-items:center;gap:6px;color:var(--muted);font-size:11px}.policy-content-add{position:relative}.policy-content-add>summary{list-style:none}.policy-content-add>summary::-webkit-details-marker{display:none}.policy-content-add>div{position:absolute;right:0;z-index:5;display:grid;min-width:150px;margin-top:6px;padding:5px;border:1px solid var(--line);border-radius:8px;background:var(--panel);box-shadow:var(--shadow)}.policy-content-add button{border:0;border-radius:5px;background:transparent;padding:8px 10px;color:var(--ink);text-align:left;cursor:pointer}.policy-content-add button:hover{background:var(--accent-soft)}.policy-content-type span,.policy-content-approval span{display:block}.policy-content-type small,.policy-content-approval small{display:block;margin-top:3px;color:var(--muted);font-size:9.6px}.policy-content-filter-empty{margin:10px 0 0;padding:16px;border:1px dashed var(--line);border-radius:8px;color:var(--muted);font-size:12px;text-align:center}.policy-content-count{margin:9px 2px 0;color:var(--muted);font-size:10.8px;text-align:right}
.policy-stage-pages{margin-top:30px}.retention-schedule-page .page-intro{margin-bottom:18px}.retention-schedule-page .page-intro .actions{flex-wrap:wrap;justify-content:flex-end}.retention-summary{margin-bottom:28px;border-top:1px solid var(--line);border-bottom:1px solid var(--line)}.retention-summary>div{display:grid;grid-template-columns:150px minmax(0,1fr) auto;gap:16px;align-items:center;padding:13px 0}.retention-summary>div+div{border-top:1px solid var(--line)}.retention-summary-label{color:var(--muted);font-size:10.8px;font-weight:700;text-transform:uppercase;letter-spacing:.06em}.retention-summary a{text-decoration:none}.retention-summary strong,.retention-summary small{display:block}.retention-summary strong{font-size:13.2px}.retention-summary small{margin-top:3px;color:var(--muted);font-size:10.8px}.retention-rows h2,.retention-issues h2{font:500 24px Georgia,serif;margin:5px 0 7px}.retention-rows .section-head{align-items:end}.retention-rows .section-head p:not(.kicker){max-width:760px;margin:0;color:var(--muted);font-size:12px;line-height:1.55}.retention-table-tools{display:flex;align-items:center;justify-content:flex-end;gap:9px;flex-wrap:wrap}.retention-table-tools input[type="search"]{min-width:210px;border:1px solid var(--line);border-radius:7px;background:var(--field);padding:9px 11px}.retention-rows .record-table-wrap{margin-top:12px}.retention-rows .record-title+small{display:block;max-width:380px;margin-top:4px;color:var(--muted);font-size:9.6px;line-height:1.4}.retention-filter-empty{margin:10px 0 0;padding:16px;border:1px dashed var(--line);border-radius:8px;color:var(--muted);font-size:12px;text-align:center}.retention-row-count{margin:9px 2px 0;color:var(--muted);font-size:10.8px;text-align:right}.retention-issues{margin-top:28px}.retention-issue-list{border-top:1px solid var(--line)}.retention-issue-list>a{display:flex;align-items:center;justify-content:space-between;gap:24px;padding:12px 2px;border-bottom:1px solid var(--line);text-decoration:none}.retention-issue-list strong,.retention-issue-list small{display:block}.retention-issue-list strong{font-size:12px}.retention-issue-list small{margin-top:3px;color:var(--muted);font-size:10.4px;line-height:1.45}.retention-issue-list b{color:var(--accent);font-size:11px}.retention-schedule-page>.collection-review-panel{margin-top:28px;margin-bottom:0}
@media(max-width:760px){.retention-summary>div{grid-template-columns:1fr;gap:7px}.retention-summary>div>.badge{justify-self:start}.retention-schedule-page .page-intro .actions{justify-content:flex-start}}
.policy-library-proposals{min-width:0}.policy-library-proposals article,.policy-library-proposals details{min-width:0}.policy-library-proposals pre{box-sizing:border-box;max-width:100%;overflow:auto;padding:9px;border:1px solid var(--line);border-radius:6px;background:var(--paper);font-size:9px;line-height:1.45}
.program-activation{padding:20px 22px;background:var(--accent-soft);border:1px solid #cbd3ff;border-radius:11px}.program-activation>.evidence-map-head{padding:0;border:0;background:none}.program-activation>.activation-summary{margin:0}.activation-summary{font-size:12px;color:var(--muted);margin:14px 0}.activation-details>summary{cursor:pointer;font-size:12px;font-weight:600}.activation-details>.policy-activation-grid{margin-top:14px}
.policy-activation-actions{display:flex;justify-content:flex-end;margin-top:14px;padding-top:12px;border-top:1px solid var(--line)}
.policy-activation-review-warning{margin-top:14px;padding:12px 14px;border:1px solid #d8bd78;border-radius:8px;background:#fff8e8}.policy-activation-review-warning>strong{font-size:12px}.policy-activation-review-warning ul{display:grid;gap:5px;margin:9px 0;padding-left:20px;font-size:10.8px}.policy-activation-review-warning p{margin:9px 0 0;color:#6d4917;font-size:11px;line-height:1.5}
.policy-activation-selections{display:grid;gap:7px;margin:15px 0}.policy-activation-selection{display:grid!important;grid-template-columns:auto minmax(0,1fr);gap:10px;align-items:start;padding:11px 12px;border:1px solid var(--line);border-radius:8px;background:var(--surface-soft)}.event-dialog .policy-activation-selection input{width:18px;min-height:18px;height:18px;margin:1px 0 0}.policy-activation-selection strong,.policy-activation-selection small{display:block}.policy-activation-selection strong{font-size:11.5px}.policy-activation-selection small{margin-top:3px;color:var(--muted);font-size:10px;line-height:1.45}
.commit-dialog.program-activation-dialog{width:min(1040px,calc(100vw - 40px));max-width:1040px}.policy-activation-dialog .save-status{margin-right:auto}
.button{text-decoration:none}
.external-evidence-section{margin-top:28px}.external-evidence-list{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:8px}.external-evidence-list>.empty{grid-column:1/-1}.external-evidence-list>a{display:flex;align-items:center;justify-content:space-between;gap:14px;padding:13px 15px;background:var(--panel);border:1px solid var(--line);border-radius:8px;text-decoration:none}.external-evidence-list>a:hover{border-color:var(--accent-light)}.external-evidence-list>a>span:first-child{min-width:0}.external-evidence-list strong,.external-evidence-list small{display:block}.external-evidence-list strong{font-size:12px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.external-evidence-list small{color:var(--muted);font-size:9.6px;margin-top:4px}
.home-page{padding-top:16px;padding-bottom:16px}.overview-hero{min-height:72px;padding:10px 20px;align-items:center}.overview-hero h2{font-size:26.4px;margin:3px 0 2px}.overview-hero p:not(.kicker){font-size:12px}.home-page .readiness-map{padding:12px 15px}.home-page .readiness-map-head{margin-bottom:8px}.home-page .readiness-flow a{padding:7px}
.overview-grid{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:10px;margin-top:10px}.overview-grid>.audit-panel{grid-column:1/-1}
.overview-grid>.panel{padding:15px}.overview-grid .panel-head{margin-bottom:10px}.overview-grid .audit-progress{gap:7px 20px}.overview-grid .progress-number strong{font-size:31.2px}.overview-grid .audit-engagement{padding:8px 11px}
.nav-close,.nav-scrim{display:none}.pagination{display:flex;align-items:center;justify-content:center;gap:12px;margin-top:14px}.pagination[hidden]{display:none}.page-status{color:var(--muted);font-size:12px;min-width:150px;text-align:center}.button:disabled{cursor:not-allowed;opacity:.45}.search-pagination{padding-top:2px}
.list-tools{flex-wrap:wrap}.list-tools label{min-width:220px}.list-header-tools{flex:1;justify-content:flex-end;margin:0 0 0 28px}.list-header-tools label{flex:1 1 220px;max-width:360px}.list-header-tools select{max-width:190px}.list-header-tools .button{white-space:nowrap}
.setup-banner{margin:14px 0;background:#eef1ff;border:1px solid #ccd4ff;border-radius:11px;padding:19px 22px;display:grid;grid-template-columns:1fr auto;gap:25px;align-items:center}.setup-banner h3{margin:5px 0 6px;font-size:18px}.setup-banner p:not(.kicker){margin:0;color:var(--muted);font-size:13.2px;line-height:1.5}.setup-banner>.button{justify-self:end}.setup-draft-state{display:flex;align-items:center;justify-content:flex-end;gap:22px}.setup-draft-state span{min-width:100px}.setup-draft-state small,.setup-draft-state strong{display:block}.setup-draft-state small{color:var(--muted);font-size:9.6px;text-transform:uppercase;letter-spacing:.06em}.setup-draft-state strong{margin-top:3px;font-size:12px}.due-list time.overdue{color:var(--red)}.content-label{display:flex;align-items:center;justify-content:space-between;gap:12px}.text-button{border:0;background:none;color:var(--accent);font-size:10.8px;text-transform:uppercase;letter-spacing:.06em;font-weight:750;cursor:pointer;white-space:nowrap}.tag{white-space:normal;overflow-wrap:anywhere;max-width:100%}.editor{max-height:calc(100vh - 30px);overflow:auto}.form-grid{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:14px;margin:20px 0}.form-field>.field-label,.content-editor-field>span{display:flex;align-items:center;justify-content:space-between;gap:8px;color:#3e4557;font-size:12px;font-weight:700;margin-bottom:6px}.required-mark{font-size:9.6px;color:var(--accent);text-transform:uppercase;letter-spacing:.06em}.form-field input,.form-field select,.editor .form-field textarea{width:100%;height:auto;min-height:40px;border:1px solid var(--line);border-radius:7px;background:#fff;color:var(--ink);padding:9px 10px;font:14.4px/1.4 inherit}.editor .form-field textarea{height:82px}.form-field input[readonly]{background:#eef0f6;color:#5d6475}.form-field>small{display:block;color:#6a7181;font-size:10.8px;margin-top:5px}.checkbox-list{display:grid;gap:5px;max-height:145px;overflow:auto;border:1px solid var(--line);border-radius:7px;padding:7px}.checkbox-list label{display:flex;align-items:center;gap:8px;padding:5px;border-radius:5px}.checkbox-list input{width:16px;min-height:16px;padding:0;flex:0 0 auto}.checkbox-list label:hover{background:#f2f4fa}.checkbox-list span,.checkbox-list small{display:block;font-size:12px}.checkbox-list small{color:var(--muted);margin-top:2px}.choice-picker{border:1px solid var(--line);border-radius:7px;background:var(--field)}.choice-picker summary{min-height:40px;padding:10px;cursor:pointer;font-size:13.2px}.choice-picker .checkbox-list{max-height:220px;border:0;border-top:1px solid var(--line);border-radius:0}.structured-object-fields{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:9px;padding:10px;border:1px solid var(--line);border-radius:8px;background:var(--surface-soft)}.structured-object-fields.nested{grid-column:1/-1;background:var(--panel)}.object-property{min-width:0}.object-property-label{display:flex;align-items:center;justify-content:space-between;gap:6px;margin-bottom:4px;font-size:11px;font-weight:700}.string-map-editor,.string-map-items{display:grid;gap:7px}.string-map-row{display:grid;grid-template-columns:minmax(0,1fr) minmax(0,1fr) auto;gap:6px;align-items:center}.object-array-items{display:grid;gap:10px;margin-bottom:8px}.object-array-item{display:grid;gap:9px;border:1px solid var(--line);border-radius:8px;padding:10px}.object-array-item legend{padding:0 5px;color:var(--muted);font-size:11px;font-weight:750}.object-array-item>.structured-object-fields{padding:0;border:0;background:none}.missing-options{padding:11px;border:1px dashed #d7c8a9;background:#fbf5e9;color:#795b23;border-radius:7px;font-size:12px}.content-editor-field{display:block;margin:17px 0}.editor .content-editor-field textarea,.editor .markdown-source{height:260px;background:#10162b;color:#e8ebff;font:13.2px/1.5 ui-monospace,SFMono-Regular,Menlo,monospace}.advanced-editor{border-top:1px solid var(--line);margin-top:18px;padding-top:13px}.advanced-editor summary{cursor:pointer;color:var(--accent);font-size:13.2px;font-weight:750}.advanced-editor p{font-size:12px;color:var(--muted)}.editor .advanced-editor>textarea{height:320px}.alert-dialog{width:min(520px,calc(100vw - 30px));border:0;border-radius:12px;padding:23px;box-shadow:0 25px 80px rgba(0,0,24,.28)}.alert-dialog>p{font-size:14.4px;line-height:1.55;color:var(--muted)}.metadata dd{overflow-wrap:anywhere}
.record-content-action{display:flex;justify-content:flex-start;margin-top:20px}.record-content-details{border-top:1px solid var(--line);margin-top:18px;padding-top:13px}.record-content-details summary{cursor:pointer;color:var(--accent);font-size:13.2px;font-weight:750}.record-content-details>p{color:var(--muted);font-size:12px}.record-content-editor>span small{color:var(--muted);font-size:10.8px;font-weight:500}
.program-setup{grid-template-columns:minmax(250px,.75fr) minmax(440px,1.4fr)}.setup-steps{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:7px}.setup-steps a{display:grid;grid-template-columns:24px minmax(0,1fr);gap:9px;align-items:start;padding:10px;border:1px solid var(--line);border-radius:8px;background:var(--panel);color:var(--ink);text-decoration:none}.setup-steps a:hover{border-color:var(--accent-light)}.setup-steps a>span:first-child{display:grid;place-items:center;width:24px;height:24px;border-radius:50%;background:var(--accent-soft);color:var(--accent);font-size:12px}.setup-steps a.done>span:first-child{background:#dcefe4;color:#125733}.setup-steps strong,.setup-steps small{display:block}.setup-steps strong{font-size:12px}.setup-steps small{margin-top:3px;color:var(--muted);font-size:9.6px;line-height:1.4;font-weight:500}
.overview-section-status + .overview-section-status{margin-top:14px}.readiness-map{margin:14px 0;background:var(--panel);border:1px solid var(--line);border-radius:11px;padding:20px 22px;box-shadow:0 2px 8px rgba(21,40,33,.025)}.readiness-map-head{display:grid;grid-template-columns:minmax(220px,1fr) minmax(320px,420px);gap:28px;align-items:center;margin-bottom:17px}.readiness-map-head h3{font-size:18px;margin:5px 0 0}.readiness-progress-summary{display:grid;grid-template-columns:minmax(0,1fr) auto;gap:8px 14px;align-items:center}.readiness-progress-summary>div{display:grid;grid-template-columns:minmax(0,1fr) auto auto;gap:3px 8px;align-items:baseline}.readiness-progress-summary>div>span{color:var(--muted);font-size:9.6px;font-weight:700;text-transform:uppercase;letter-spacing:.08em}.readiness-progress-summary>div>strong{font-size:9.6px;font-weight:700;line-height:1.2}.readiness-progress-summary>div>.badge{font-size:8.4px}.readiness-progress-summary .progress,.readiness-progress-summary small{grid-column:1/-1}.readiness-progress-summary small{color:var(--muted);font-size:9.6px}.readiness-progress-summary>.button{white-space:nowrap}.readiness-flow{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:7px}.readiness-flow a{display:grid;grid-template-columns:23px minmax(0,1fr);column-gap:8px;align-content:start;min-width:0;padding:11px;border:1px solid var(--line);border-radius:8px;background:var(--surface-soft);text-decoration:none}.readiness-flow a:hover{border-color:var(--accent-light);background:var(--accent-soft)}.readiness-flow a>span{grid-row:1/4;display:grid;place-items:center;width:23px;height:23px;border-radius:50%;background:var(--primary-gradient);color:#fff;font-size:9.6px;font-weight:800}.readiness-flow strong{font-size:12px;line-height:1.25}.readiness-flow small{grid-column:2;color:var(--muted);font-size:9.6px;line-height:1.4;margin-top:3px}.readiness-state{grid-column:2;justify-self:start;margin-top:8px;padding:3px 6px;border-radius:99px;background:var(--surface-muted);color:var(--muted);font-size:8.4px;line-height:1.2}.readiness-state.good{background:#dcefe4;color:#125733}.readiness-state.warn{background:#f6e8c9;color:#79500f}.readiness-state.bad{background:#f7dfdc;color:#873027}.audit-engagement{display:grid;grid-template-columns:minmax(210px,1fr) minmax(260px,1.25fr) auto;gap:20px;align-items:center;padding:14px 15px;border-radius:8px;background:var(--surface-soft)}.audit-engagement strong{font-size:13.2px}.audit-engagement p,.audit-engagement li{color:var(--muted);font-size:10.8px;line-height:1.5}.audit-engagement p{margin:5px 0 0}.audit-engagement ul{margin:0;padding-left:18px}.audit-engagement .button{white-space:nowrap;text-decoration:none}.resource-directory{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:10px}.resource-directory>section{min-width:0;padding:12px;border-radius:8px;background:var(--surface-soft)}.resource-directory h4{margin:0 0 7px;color:var(--muted);font-size:10.8px;text-transform:uppercase;letter-spacing:.08em}.resource-directory a{display:flex;justify-content:space-between;gap:10px;padding:5px 0;border-top:1px solid var(--line);font-size:10.8px;text-decoration:none}.resource-directory a:first-of-type{border-top:0}.resource-directory a:hover span{color:var(--accent)}.resource-directory a strong{color:var(--muted);font-size:9.6px}.record-prose{max-width:790px}.record-prose section{padding:0 0 20px}.record-prose section+section{padding-top:20px;border-top:1px solid var(--line)}.record-prose h3{margin:0 0 7px;color:var(--muted);font-size:10.8px;text-transform:uppercase;letter-spacing:.08em}.record-prose p{margin:0;font-size:16.8px;line-height:1.65;white-space:pre-wrap}.connections-panel .panel-head>span{display:grid;place-items:center;min-width:22px;height:22px;border-radius:99px;background:var(--surface-muted);color:var(--muted);font-size:9.6px}.connections{display:grid}.connections a{display:block;padding:9px 0;border-top:1px solid var(--line);text-decoration:none}.connections a:first-child{padding-top:0;border-top:0}.connections strong,.connections small{display:block}.connections strong{font-size:12px}.connections small{margin-top:3px;color:var(--muted);font-size:9.6px;line-height:1.4}.connections a:hover strong{color:var(--accent)}.connections-more{margin:9px 0 0;color:var(--muted);font-size:9.6px;line-height:1.4}.external-source{display:flex;align-items:flex-start;justify-content:space-between;gap:8px;color:var(--accent);text-decoration:none}.external-source span,.external-source strong,.external-source small{display:block}.external-source strong{font-size:12px;line-height:1.35}.external-source small{margin-top:3px;color:var(--muted);font-size:9.6px;line-height:1.35;overflow-wrap:anywhere}.external-source b{font-size:13.2px}.external-source:hover strong{text-decoration:underline}
.readiness-map-head{display:flex;justify-content:space-between}.readiness-map-head>.button{flex:0 0 auto;white-space:nowrap}
.page-title-line{display:flex;align-items:center;gap:8px}.guide-trigger{display:grid;place-items:center;width:24px;height:24px;flex:0 0 auto;padding:0;border:1px solid var(--line);border-radius:50%;background:var(--panel);color:var(--muted);cursor:pointer}.guide-trigger svg{width:16px;height:16px;fill:none;stroke:currentColor;stroke-width:1.7;stroke-linecap:round}.guide-trigger:hover{border-color:var(--accent-light);color:var(--accent)}.guide-trigger:focus-visible{outline:2px solid var(--focus);outline-offset:2px}.page-guide{display:grid;grid-template-columns:1.05fr 1.25fr 1fr;gap:0;margin:0;background:var(--panel);border:1px solid var(--line);border-radius:10px;box-shadow:0 2px 8px rgba(21,40,33,.025)}.resource-guide-popover{position:fixed;z-index:40;overflow:auto;box-shadow:0 18px 50px rgba(0,0,24,.24)}.resource-guide-popover[hidden]{display:none}.page-guide>div{padding:14px 16px;border-left:1px solid var(--line);min-width:0}.page-guide>div:first-child{border-left:0}.page-guide>div>span{display:block;color:var(--accent);text-transform:uppercase;letter-spacing:.09em;font-size:9.6px;font-weight:780;margin-bottom:6px}.page-guide p{color:var(--muted);font-size:12px;line-height:1.5;margin:0}.page-guide>.guide-review{grid-column:1/-1;border-top:1px solid var(--line);border-left:0}.guide-review ul{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:5px 28px;margin:0;padding-left:18px;color:var(--muted);font-size:11px;line-height:1.45}.guide-links{display:flex;flex-wrap:wrap;gap:5px;margin-top:8px}.guide-links a{color:var(--accent);background:var(--accent-soft);border-radius:99px;padding:4px 7px;text-decoration:none;font-size:9.6px;font-weight:700}
.operation-tracking{display:grid;gap:2px;min-width:0;text-decoration:none}.operation-tracking strong,.operation-tracking small{display:block;overflow-wrap:anywhere}.operation-tracking small{color:var(--muted);line-height:1.35}.operation-tracking.running strong{color:#176143}.operation-tracking.waiting strong,.operation-tracking.mixed strong{color:var(--amber)}.operation-tracking.paused strong{color:var(--red)}a.operation-tracking:hover strong{text-decoration:underline}
.page-actions{display:flex;align-items:center;justify-content:flex-end;gap:7px;flex-wrap:wrap}.repository-sync-status{min-height:18px;margin:7px 0 0;color:var(--muted);font-size:13.2px}.repository-sync-status.error{color:var(--red)}.repository-sync-alert{display:flex;align-items:center;gap:9px;padding:10px 22px;border-bottom:1px solid #e9c888;background:#fff8e8;color:var(--ink);font-size:12px;line-height:1.45}.repository-sync-alert.syncing{border-color:var(--line);background:var(--surface-soft)}.repository-sync-alert a{margin-left:auto;white-space:nowrap}.repository-state-banner,.repository-override{display:flex;align-items:center;gap:13px;margin-bottom:14px}.repository-state-banner h3{margin:3px 0 5px}.repository-state-banner p:last-child,.repository-override p{margin:0;color:var(--muted);line-height:1.5}.repository-override{padding:14px 17px;border:1px solid #e9c888;border-radius:9px;background:#fff8e8;font-size:13.2px}.repository-override strong{display:block;margin-bottom:4px}.onboarding-dialog{width:min(470px,calc(100vw - 30px));max-height:calc(100vh - 32px);margin:0;border:1px solid var(--line);border-radius:13px;padding:0;background:var(--panel);color:var(--ink);box-shadow:0 28px 90px rgba(0,0,24,.38);overflow:hidden}.onboarding-dialog[open]{display:flex;flex-direction:column}.onboarding-dialog::backdrop{background:transparent;backdrop-filter:none}.onboarding-shade{position:fixed;inset:0;z-index:60;pointer-events:none}.onboarding-shade span{position:absolute;background:rgba(0,0,24,.58)}.onboarding-progress{display:grid;flex:0 0 auto;grid-template-columns:repeat(var(--onboarding-step-count),1fr);gap:5px;padding:18px 24px 0}.onboarding-progress span{height:3px;border-radius:3px;background:var(--surface-muted)}.onboarding-progress span.active{background:var(--accent-light)}.onboarding-scroll{min-height:0;overflow-y:auto}.onboarding-head{padding:22px 25px 0}.onboarding-head h2{font-family:Georgia,serif;font-size:30px;font-weight:500;letter-spacing:-.015em;margin:8px 0 0}.onboarding-body{color:var(--muted);font-size:14.4px;line-height:1.6;margin:13px 25px 0}.onboarding-body+.onboarding-body{margin-top:8px}.onboarding-points{display:grid;gap:9px;margin:18px 25px 4px;padding-left:19px}.onboarding-points li{font-size:13.2px;line-height:1.5;padding-left:3px}.onboarding-sections{display:grid;grid-template-columns:1fr 1fr;gap:10px;margin:16px 25px 4px}.onboarding-sections section{padding:13px;border:1px solid var(--line);border-radius:8px;background:var(--surface-soft)}.onboarding-sections strong{font-size:13.2px}.onboarding-sections p{margin:6px 0 0;color:var(--muted);font-size:12px;line-height:1.5}.onboarding-actions{flex:0 0 auto;flex-wrap:wrap;padding:12px 25px 23px;border-top:1px solid var(--line);background:var(--panel)}.onboarding-skip{margin-right:auto;color:var(--muted);text-transform:none;letter-spacing:0;font-size:13.2px}.onboarding-form{display:grid;grid-template-columns:1fr 1fr;gap:13px;margin:18px 25px 0}.onboarding-form label{display:block;min-width:0}.onboarding-form label.wide{grid-column:1/-1}.onboarding-form label>span{display:block;color:var(--ink);font-size:12px;font-weight:720;margin-bottom:6px}.onboarding-form input,.onboarding-form select,.onboarding-form textarea{width:100%;min-height:40px;border:1px solid var(--line);border-radius:7px;background:var(--field);color:var(--ink);padding:9px 10px;font-size:14.4px}.onboarding-form textarea{min-height:78px;resize:vertical}.onboarding-form small{display:block;color:var(--muted);font-size:10.8px;line-height:1.45;margin-top:5px}.onboarding-write-note{color:var(--muted);font-size:10.8px;line-height:1.5;margin:12px 25px 16px}.onboarding-scroll>.dialog-error{margin:8px 25px 0}.onboarding-focus{outline:4px solid var(--accent-light)!important;outline-offset:5px;scroll-margin-top:102px}
.reconciliation-panel>p{margin:0 0 12px;color:var(--muted);font-size:12px;line-height:1.5}.reconciliation-candidates{display:grid;gap:9px}.reconciliation-candidate{display:grid;grid-template-columns:minmax(0,1fr) minmax(280px,.8fr);gap:16px;padding:13px;border:1px solid var(--line);border-radius:8px;background:var(--surface-soft)}.reconciliation-candidate strong{margin-left:8px;font-size:13.2px}.reconciliation-candidate p{margin:7px 0;color:var(--muted);font-size:12px;line-height:1.5}.reconciliation-candidate small{display:block;overflow-wrap:anywhere;color:var(--muted);font-size:9.6px}.reconciliation-actions{display:grid;gap:8px;justify-items:end;align-content:center}.reconciliation-actions>code{max-width:100%;overflow-wrap:anywhere;color:var(--muted);font-size:9.6px;text-align:right}
.onboarding-save-status{color:var(--muted);font-size:10.8px;line-height:1.35}.onboarding-save-status:empty{display:none}.onboarding-save-status:not(:empty){order:-1;flex-basis:100%;margin-bottom:4px}.onboarding-retry-sync{margin-top:9px}.detail-loading{color:var(--muted)}
.save-status{min-height:16px;color:var(--muted);font-size:10.8px;line-height:1.35}
.page-intro,.detail-head{align-items:center;margin-bottom:12px}.actions{align-items:center;justify-content:flex-end;flex-wrap:wrap}.detail-head>div:first-child{min-width:0}.detail-head h2{margin:7px 0}.detail-head .header-breadcrumbs{margin:0;font-size:10.8px;line-height:normal;min-height:11px;align-items:center}.header-breadcrumbs span:last-child{overflow:hidden;text-overflow:ellipsis;white-space:nowrap;max-width:60ch}.record-overflow{position:relative;flex:0 0 auto;margin-left:auto}.record-overflow>summary{display:grid;place-items:center;width:38px;height:38px;border:1px solid var(--line);border-radius:7px;background:var(--panel);color:var(--ink);cursor:pointer;list-style:none}.record-overflow>summary::-webkit-details-marker{display:none}.record-overflow>summary svg{display:block;width:18px;height:4px;fill:currentColor}.record-overflow>summary:hover,.record-overflow[open]>summary{border-color:var(--accent-light);background:var(--accent-soft);color:var(--accent)}.record-overflow-menu{position:absolute;z-index:12;top:calc(100% + 6px);right:0;display:grid;width:190px;padding:6px;border:1px solid var(--line);border-radius:9px;background:var(--panel);box-shadow:0 14px 36px rgba(0,0,53,.16)}.record-overflow-menu button{width:100%;border:0;border-radius:6px;padding:9px 10px;background:none;color:var(--ink);font-size:13.2px;text-align:left;cursor:pointer}.record-overflow-menu button:hover{background:var(--surface-soft)}.record-overflow-menu button:disabled{cursor:wait;color:var(--muted)}.record-overflow-menu .danger-text{color:var(--red)}.record-overflow-separator{height:1px;margin:5px 4px;background:var(--line)}.record-utility-dialog{width:min(680px,calc(100vw - 30px));max-height:min(760px,calc(100vh - 30px));overflow:auto}.record-utility-body{display:grid;gap:12px;margin:19px 0}.record-utility-body>.panel{box-shadow:none}.record-info>div:first-child{border-top:0}.record-json{border-top:1px solid var(--line);padding-top:13px}.record-json summary{color:var(--accent);font-size:13.2px;font-weight:750;cursor:pointer}.record-json pre{max-height:360px;overflow:auto;margin:12px 0 0}.record-utility-dialog .history{max-height:none}
.not-found{max-width:620px;padding:28px}.not-found h2{font-family:Georgia,serif;font-size:37.2px;font-weight:500;margin:7px 0}.not-found>p:not(.kicker){margin:0;color:var(--muted);font-size:15.6px}.not-found .page-actions{justify-content:flex-start;margin-top:22px}
.button.danger-action{background:var(--red);border-color:var(--red);color:#fff}
@media(max-width:1200px){.readiness-flow{grid-template-columns:repeat(3,minmax(0,1fr))}.audit-engagement{grid-template-columns:1fr 1fr}.audit-engagement .button{grid-column:1/-1;justify-self:start}}
@media(max-width:1100px){.topbar-search{display:none}.topbar-status{margin-left:auto}.metrics{grid-template-columns:repeat(2,1fr)}.dashboard-grid,.organization-grid{grid-template-columns:repeat(2,1fr)}.catalog{grid-template-columns:repeat(3,1fr)}.span-2{grid-column:span 2}.resource-directory{grid-template-columns:repeat(2,minmax(0,1fr))}}
@media(max-width:920px){.topbar-status>.validation-chip,.topbar-status>.repo-chip{display:none}}
@media(max-width:760px){.shell{display:block}.sidebar{transform:translateX(-100%);transition:.2s;box-shadow:8px 0 30px rgba(0,0,0,.2)}.sidebar.shown{transform:translateX(0)}.workspace{min-width:0}.mobile-nav{display:block;border:0;background:none;font-size:24px}.topbar{height:72px;padding:0 16px}.topbar>div:first-of-type{flex:1;min-width:0}.topbar h1{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.topbar-search,.topbar-status>.validation-chip,.topbar-status>.repo-chip{display:none}.topbar-status{display:flex;margin-left:auto}.sidebar .mobile-sidebar-search{display:flex;flex:0 0 auto;width:100%;max-width:none;min-width:0;margin:0 0 14px;background:rgba(255,255,255,.1);border-color:rgba(255,255,255,.2);color:#d5d9ed}.mobile-sidebar-search input{color:#fff}.mobile-sidebar-search input::placeholder{color:#c5cae2}.topbar .eyebrow{display:none}.page{padding:20px 15px 60px}.hero{display:block;padding:23px}.hero-meta{margin-top:22px;flex-wrap:wrap}.metrics,.dashboard-grid,.organization-grid{grid-template-columns:1fr}.span-2{grid-column:auto}.catalog{grid-template-columns:repeat(2,1fr)}.detail-grid{grid-template-columns:1fr}.page-intro,.detail-head{display:block}.page-intro>.button,.actions{margin-top:15px}.page-intro>.list-header-tools{justify-content:flex-start;margin:15px 0 0}.list-header-tools label{max-width:none}.record-table{min-width:720px}.readiness-map{padding:17px}.readiness-map-head{grid-template-columns:1fr;gap:8px}.readiness-flow{grid-template-columns:repeat(2,minmax(0,1fr))}.audit-engagement{grid-template-columns:1fr}.audit-engagement .button{grid-column:auto}.resource-directory{grid-template-columns:1fr}}
@media(max-width:760px){.setup-banner,.page-guide,.stage-overview-hero,.relationship-note,.group-destination-card,.stage-page-grid,.evidence-map-expectation,.evidence-map-links,.external-evidence-list,.policy-lifecycle-note{grid-template-columns:1fr}.context-workflow,.evidence-map-head{align-items:stretch;flex-direction:column}.evidence-map-actions{flex-wrap:wrap}.page-guide>div{border-left:0;border-top:1px solid var(--line)}.page-guide>div:first-child{border-top:0}.group-overview-head{display:block}.stage-progress-card,.stage-status-link{margin-top:15px}.destination-rollup{text-align:left}.form-grid{grid-template-columns:1fr}.record-table{min-width:0}.record-table thead{display:none}.record-table,.record-table tbody,.record-table tr{display:block}.record-table tr{padding:8px 12px;border-bottom:1px solid var(--line)}.record-table tr:last-child{border-bottom:0}.record-table td:not([data-label]){display:block}.record-table td[data-label]{display:grid;grid-template-columns:105px minmax(0,1fr);gap:10px;border:0;padding:7px 0;align-items:start}.record-table td[data-label]::before{content:attr(data-label);color:#75817b;text-transform:uppercase;letter-spacing:.07em;font-size:9.6px;font-weight:700}.record-table td[data-primary-field]{display:block;padding:8px 0 10px}.record-table td[data-primary-field]::before{display:none}.content-label{align-items:flex-start}.editor form{padding:18px}.diagnostics>div{grid-template-columns:max-content minmax(0,1fr)}.diagnostics p{grid-column:1/-1}.changes code{overflow-wrap:anywhere}.onboarding-dialog{max-height:56vh}}
.detail-grid aside .panel{width:100%;max-height:min(520px,65vh);overflow:auto;overscroll-behavior:contain;scrollbar-gutter:stable}.detail-grid aside .workflow-guidance,.detail-grid aside .resource-review-criteria{margin:0}.detail-grid aside .resource-review-criteria{padding:21px}.detail-grid aside .detail-workflow-panel{max-height:min(440px,60vh)}.detail-grid aside .detail-review-panel{max-height:min(300px,50vh)}.detail-grid aside .workflow-findings,.detail-grid aside .resource-review-criteria ul{grid-template-columns:1fr}.detail-support-stack{display:grid;min-width:0;gap:14px;align-content:start}
@media(max-width:760px){.detail-grid aside{order:-1}}
@media(max-width:760px){.reconciliation-candidate{grid-template-columns:1fr}.reconciliation-actions{justify-items:start}.reconciliation-actions>code{text-align:left}}
@media(max-width:760px){.detail-grid-structured .detail-support-columns{display:flex;flex-direction:column}.detail-grid-structured .detail-support-stack{display:contents}}
@media(max-width:760px){.guide-review ul,.resource-review-criteria ul{grid-template-columns:1fr}.collection-review-head,.collection-review-foot{align-items:stretch;flex-direction:column}.record-workflow-action{min-width:0}}
@media(max-width:760px){.policy-content-table>.section-head{display:block}.policy-content-tools{justify-content:flex-start;margin-top:15px}.policy-content-tools>label:first-child{flex:1 1 100%;width:100%}.policy-content-tools input[type="search"]{width:100%;min-width:0}}
@media(max-width:520px){.onboarding-form,.onboarding-sections,.setup-steps{grid-template-columns:1fr}.onboarding-form label.wide{grid-column:auto}.onboarding-actions{flex-wrap:wrap}.onboarding-skip{width:100%;order:3;margin:3px 0 0}.readiness-flow{grid-template-columns:1fr}.obligation-card-foot{align-items:flex-start;flex-direction:column}.obligation-action{align-self:flex-start}}
@media(min-width:761px){.detail-grid{grid-template-columns:minmax(270px,1fr) minmax(0,2fr)}.detail-grid aside{grid-column:1;grid-row:1}.detail-main{grid-column:2;grid-row:1}}
@media(min-width:761px){.detail-grid.detail-grid-structured{grid-template-columns:1fr}.detail-grid-structured aside{grid-column:1;grid-row:1}.detail-grid-structured .detail-support-columns{grid-template-columns:repeat(2,minmax(0,1fr))}}
@media(max-width:760px){.sidebar{visibility:hidden;transition:transform .2s,visibility 0s .2s}.sidebar.shown{visibility:visible;transition-delay:0s}.nav-close{display:grid;place-items:center;position:absolute;top:25px;right:18px;width:34px;height:34px;border:1px solid #5966a4;border-radius:50%;background:#11174a;color:#eef1ff;font-size:24px;cursor:pointer}.nav-scrim{display:block;position:fixed;inset:0;border:0;background:rgba(0,0,24,.38);opacity:0;pointer-events:none;transition:opacity .2s;z-index:15}.sidebar.shown+.nav-scrim{opacity:1;pointer-events:auto}.pagination{justify-content:space-between;gap:8px}.page-status{min-width:0}}
@media(max-width:760px){.topbar{height:56px}.topbar>div:first-of-type{display:none}.topbar-readiness{flex:0 1 220px;min-width:120px}.nav-close{font-size:0}.nav-close:before,.nav-close:after{content:"";position:absolute;width:13px;height:2px;border-radius:2px;background:currentColor;transform:rotate(45deg)}.nav-close:after{transform:rotate(-45deg)}}

.connection-group+.connection-group{margin-top:15px;padding-top:13px;border-top:1px solid var(--line)}.connection-group h4{margin:0 0 8px;color:var(--muted);font-size:9.6px;text-transform:uppercase;letter-spacing:.08em}
body,button,input,select,textarea,dialog{color:var(--ink)}
button,input,select,textarea{accent-color:var(--accent)}
:focus-visible{outline:3px solid var(--focus);outline-offset:2px}
::selection{background:var(--accent-light);color:#000035}
.skip-link{background:var(--panel);color:var(--ink);box-shadow:var(--shadow)}
.sidebar{background:var(--sidebar);color:#eef1ff}
.brand .mark{background:transparent}
.brand small{color:#c5cae2}
.nav-home,.nav-items a{color:#d5d9ed}
.nav-home:hover,.nav-items a:hover,.nav-home.current,.nav-items a.current{background:rgba(255,255,255,.11);color:#fff}
.nav-heading{color:#b4bbdc}
.nav-items small{color:#b8bed7}
.side-foot{background:#000024;border-color:rgba(255,255,255,.14);color:#cbd0e5;z-index:1}
.topbar{background:rgba(255,255,255,.9)}
.search{background:var(--surface-soft);border-color:var(--line);color:var(--muted)}
.search kbd{background:var(--panel);border-color:var(--line);color:var(--ink)}
.hero{color:#f8f9ff;background:var(--primary-gradient)}
.hero:after{border-color:rgba(138,161,255,.16)}
.hero .kicker{color:#cbd3ff}
.hero p:not(.kicker){color:#dde1f4}
.hero-meta span{color:#e6e8f7;border-color:#6874ab}
.metric,.panel,.record-table-wrap{background:var(--panel)}
.metric>small,.progress-meta,.content-label,.record-table th,.record-table code,.record-table td>small,.metadata dt{color:var(--muted)}
.progress,.resource-bars i{background:var(--surface-muted)}
.progress span{background:linear-gradient(90deg,#0000a5,var(--accent-light))}
.due-list a,.record-table td,.metadata>div,.history>div,.diagnostics>div,.result-list a{border-color:var(--line)}
.resource-bars b{background:#6676dd}
.catalog a,.record-table th,.empty{background:var(--surface-soft)}
.catalog a:hover{background:var(--accent-soft)}
.button{background:var(--panel);border-color:var(--line);color:var(--ink)}
.button.primary{background:var(--primary-gradient);border-color:#000070;color:#fff}
.button.primary:hover{filter:brightness(1.18)}
.list-tools input,.list-tools select,.form-field input,.form-field select,.editor .form-field textarea{background:var(--field);border-color:var(--line);color:var(--ink)}
input::placeholder,textarea::placeholder{color:var(--muted);opacity:1}
.badge,.tag,.type-pill,.markdown code,.icon-button{background:var(--surface-muted)}
.badge.good{background:#dcefe4;color:#125733}
.badge.warn{background:#f6e8c9;color:#79500f}
.badge.bad{background:#f7dfdc;color:#873027}
.badge.status-active,.badge.status-approved,.badge.status-complete,.badge.status-passed,.badge.status-accepted{background:#dcefe4;color:#125733}
.badge.status-open,.badge.status-high,.badge.status-critical,.badge.status-failed{background:#f7dfdc;color:#873027}
.badge.status-draft,.badge.status-planned,.badge.status-in-progress,.badge.status-medium{background:#f6e8c9;color:#79500f}
.markdown p,.markdown li{color:var(--ink)}
.markdown pre,.editor textarea,.editor .content-editor-field textarea,.editor .markdown-source{background:var(--code-bg);color:var(--code-ink)}
.markdown blockquote{border-color:var(--accent-light)}
.empty{color:var(--muted)}
.editor,.search-results,.alert-dialog{background:var(--panel);color:var(--ink);box-shadow:var(--shadow)}
dialog::backdrop{background:rgba(0,0,24,.62)}
.muted,.form-field>small{color:var(--muted)}
.setup-banner{background:var(--accent-soft);border-color:#ccd4ff}
.form-field>.field-label,.content-editor-field>span{color:var(--ink)}
.form-field input[readonly]{background:var(--field-readonly);color:var(--muted)}
.checkbox-list{border-color:var(--line)}
.checkbox-list label:hover{background:var(--surface-soft)}
.missing-options{border-color:#d5ad55;background:#fff7dc;color:#6d4707}
.nav-close{border-color:rgba(255,255,255,.28);background:rgba(255,255,255,.1);color:#fff}
.nav-scrim{background:rgba(0,0,24,.52)}
.record-table td[data-label]::before{color:var(--muted)}
.commit-dialog{width:min(560px,calc(100vw - 30px));max-height:calc(100vh - 32px);border:1px solid var(--line);border-radius:13px;padding:0;background:var(--panel);color:var(--ink);box-shadow:var(--shadow);overflow:auto}
.commit-dialog form{padding:23px}
.commit-dialog form>p{color:var(--muted);font-size:13.2px;line-height:1.55}
.commit-dialog label>span{display:block;font-size:12px;font-weight:720;margin-bottom:6px}
.commit-dialog input{width:100%;min-height:40px;border:1px solid var(--line);border-radius:7px;background:var(--field);color:var(--ink);padding:9px 10px;font-size:14.4px}
.commit-files{display:grid;gap:5px;max-height:160px;overflow:auto;margin-top:14px;padding:10px;background:var(--surface-soft);border-radius:7px}
.commit-files code{font-size:10.8px;overflow-wrap:anywhere}
.onboarding-progress{grid-template-columns:repeat(var(--onboarding-step-count),1fr)}
.onboarding-git-status{display:flex;align-items:center;gap:9px;margin:14px 25px 0;padding:10px 12px;border:1px solid var(--line);border-radius:7px;background:var(--surface-soft)}.onboarding-git-status strong,.onboarding-git-status small{display:block}.onboarding-git-status strong{font-size:12px}.onboarding-git-status small{color:var(--muted);font-size:10.8px;line-height:1.45;margin-top:3px}.onboarding-git-status code{font-size:10.8px}
.badge.status-overdue,.badge.status-blocked{background:#f7dfdc;color:#873027}.badge.status-due{background:#f6e8c9;color:#79500f}.badge.status-upcoming,.badge.status-proposed{background:var(--accent-soft);color:var(--accent)}.badge.status-waiting{background:#e8ebed;color:#4b5960}.badge.status-complete{background:#dcefe4;color:#125733}
.obligation-preview,.event-reminder-preview{display:grid;gap:8px}.obligation-preview a{display:flex;align-items:center;gap:9px;text-decoration:none;padding:7px 0;border-top:1px solid var(--line)}.obligation-preview a:first-child{border-top:0;padding-top:0}.obligation-preview strong,.obligation-preview small,.event-reminder-preview strong,.event-reminder-preview small{display:block}.obligation-preview strong,.event-reminder-preview strong{font-size:12px}.obligation-preview small,.event-reminder-preview small{font-size:10.8px;color:var(--muted);margin-top:2px}.event-reminder-preview{grid-template-columns:repeat(2,minmax(0,1fr))}.event-reminder-preview a{padding:10px;border-radius:7px;background:var(--surface-soft);text-decoration:none}
.obligation-board{display:grid;grid-template-columns:repeat(auto-fit,minmax(210px,1fr));gap:14px;align-items:start}.obligation-column{min-width:0}.obligation-column-head{display:flex;align-items:center;justify-content:space-between;margin:5px 1px 10px}.obligation-column-head>strong{font:500 26.4px Georgia,serif}.obligation-cards{display:grid;gap:9px}.obligation-card{background:var(--panel);border:1px solid var(--line);border-left:4px solid var(--accent-light);border-radius:9px;padding:14px;box-shadow:0 2px 8px rgba(21,40,33,.025)}.obligation-card.status-overdue,.obligation-card.status-blocked{border-left-color:var(--red)}.obligation-card.status-due{border-left-color:#d89021}.obligation-card-head{display:flex;justify-content:space-between;gap:8px;text-transform:uppercase;letter-spacing:.06em;font-size:9.6px;color:var(--muted)}.obligation-card-head strong{color:var(--ink);text-align:right}.obligation-card h3{font-size:14.4px;margin:9px 0 7px}.obligation-card h3 a{text-decoration:none}.obligation-card p{font-size:10.8px;line-height:1.5;color:var(--muted);margin:0}.obligation-links{margin-top:10px}.workflow-section{margin-top:30px}.operation-gate{display:flex;align-items:center;justify-content:space-between;gap:24px;padding:22px;border:1px solid var(--accent-light);border-radius:12px;background:var(--accent-wash)}.operation-gate h2{margin:5px 0 7px;font:500 25px Georgia,serif}.operation-gate p:not(.kicker){margin:0;max-width:680px;color:var(--muted)}.operation-setup-preview>summary{margin-top:18px;padding:14px 16px;border:1px solid var(--line);border-radius:9px;background:var(--panel);font-weight:700;cursor:pointer}.operation-setup-preview[open]>summary{margin-bottom:0}.section-head{display:flex;justify-content:space-between;margin-bottom:13px}.section-head h2{font:500 28.8px Georgia,serif;margin:6px 0}.section-head p:not(.kicker){font-size:13.2px;color:var(--muted);margin:0;max-width:720px}.policy-event-feedback{display:grid;grid-template-columns:auto minmax(0,1fr) auto auto;gap:10px;align-items:center;margin-top:14px;padding:12px 14px;border:1px solid #9ccfb2;border-radius:8px;background:#e7f5ec}.policy-event-feedback strong,.policy-event-feedback p{display:block}.policy-event-feedback strong{font-size:12px}.policy-event-feedback p{margin:3px 0 0;color:#315d44;font-size:10.8px}.policy-event-feedback .icon-button{width:30px;height:30px}.policy-event-list{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:8px}.policy-event-more{margin-top:10px}.policy-event-row{position:relative;display:flex;align-items:center;justify-content:space-between;gap:10px;min-width:0;padding:9px 10px;border:1px solid var(--line);border-radius:8px;background:var(--panel)}.policy-event-row[hidden]{display:none}.policy-event-name{min-width:0}.policy-event-title{display:flex;align-items:center;gap:6px;min-width:0}.policy-event-title>strong{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.policy-event-guide{display:inline-flex;flex:0 0 auto}.policy-event-guide .guide-trigger{width:20px;height:20px}.policy-event-guide .guide-trigger svg{width:14px;height:14px}.policy-event-name strong,.policy-event-name>small{display:block}.policy-event-name strong{font-size:12px}.policy-event-name>small{margin-top:2px;color:var(--muted);font-size:9.6px;line-height:1.35;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}.policy-event-row>.button{flex:none;padding:7px 9px;font-size:10.8px}.policy-event-tooltip{position:absolute;z-index:8;top:calc(100% + 7px);left:0;width:min(420px,calc(100vw - 48px));padding:12px 14px;border:1px solid var(--line);border-radius:8px;background:var(--panel);box-shadow:var(--shadow);opacity:0;visibility:hidden;transform:translateY(-3px);transition:opacity .12s,transform .12s,visibility 0s .12s;pointer-events:none}.policy-event-row:nth-child(3n) .policy-event-tooltip{right:0;left:auto}.policy-event-row:hover,.policy-event-row:focus-within{z-index:9}.policy-event-guide:hover .policy-event-tooltip,.policy-event-guide:focus-within .policy-event-tooltip{opacity:1;visibility:visible;transform:none;transition-delay:0s}.policy-event-tooltip>strong{font-size:12px}.policy-event-tooltip ol{display:grid;gap:7px;margin:9px 0 0;padding-left:20px}.policy-event-tooltip li span,.policy-event-tooltip li small{display:block}.policy-event-tooltip li span{font-size:10.8px}.policy-event-tooltip li small{margin-top:2px;color:var(--muted);font-size:9.6px;line-height:1.4}
.obligation-card-foot{display:flex;align-items:flex-end;justify-content:space-between;gap:9px;margin-top:10px}.obligation-card-foot .obligation-links{margin-top:0;min-width:0}.obligation-action{flex:0 0 auto;border:0;border-radius:6px;background:var(--accent-soft);color:var(--accent);padding:7px 9px;font-family:inherit;font-size:10.8px;font-weight:700;line-height:1;text-decoration:none;cursor:pointer}.obligation-action:hover{filter:brightness(1.08)}.obligation-action.blocked{background:var(--surface-muted);color:var(--muted)}.obligation-more{width:100%;margin-top:9px}.workflow-section{scroll-margin-top:92px}
.occurrence-review{margin:14px 0;border:1px solid var(--line);border-radius:8px;overflow:hidden}.occurrence-review-head{display:flex;justify-content:space-between;gap:12px;padding:10px 12px;background:var(--surface-soft);font-size:10.8px}.occurrence-review-head span,.occurrence-member small{color:var(--muted)}.occurrence-members{display:grid}.occurrence-member{display:grid;grid-template-columns:minmax(150px,1.4fr) minmax(110px,.7fr) minmax(170px,1.2fr) minmax(150px,1fr);gap:8px;align-items:end;padding:10px 12px;border-top:1px solid var(--line)}.occurrence-member:first-child{border-top:0}.occurrence-member-name{align-self:center;min-width:0}.occurrence-member-name strong,.occurrence-member-name small{display:block;overflow:hidden;text-overflow:ellipsis}.occurrence-member label span{display:block;margin-bottom:4px;color:var(--muted);font-size:9.6px}.occurrence-member input,.occurrence-member select{width:100%}.occurrence-empty,.occurrence-pending{margin:0;padding:12px;color:var(--muted);font-size:10.8px}.occurrence-pending{border-bottom:1px solid var(--line);background:#fff7df;color:#765410}
.activation-review{display:grid;grid-template-columns:1fr 1fr;gap:8px;margin:14px 0}.activation-review>div{padding:10px 12px;border:1px solid var(--line);border-radius:7px;background:var(--surface-soft)}.activation-review .full{grid-column:1/-1}.activation-review span,.activation-review strong,.activation-review small{display:block}.activation-review span{color:var(--muted);font-size:9.6px;text-transform:uppercase;letter-spacing:.06em}.activation-review strong{margin-top:4px;font-size:12px}.activation-review small{margin-top:3px;color:var(--muted);font-size:9.6px}.confirmation{display:flex!important;align-items:flex-start;gap:8px}.confirmation input{flex:none;width:auto!important;margin-top:2px}.cutover-note{margin:12px 0;padding:9px 11px;border-radius:7px;background:#fff7df;color:#765410;font-size:10.8px}
.rule-withdrawal .field-group{display:grid;gap:6px;min-width:0}.rule-withdrawal .form-grid>.full{grid-column:1/-1}.rule-withdrawal fieldset{border:0;margin:0;padding:0}.rule-withdrawal legend{margin-bottom:6px}.rule-withdrawal input[type="date"]{width:100%;min-height:40px;border:1px solid var(--line);border-radius:7px;background:var(--field);padding:9px 10px}.rule-withdrawal select{width:100%;min-height:40px;border:1px solid var(--line);border-radius:7px;background:var(--field);color:var(--ink);padding:9px 10px;font:inherit}.rule-withdrawal textarea{height:96px;min-height:80px;max-height:150px;font:inherit;background:var(--field);color:var(--ink);padding:10px;resize:vertical}.rule-withdrawal .withdrawal-preview{padding:18px;margin-top:16px}.rule-withdrawal .withdrawal-preview h3{margin:0 0 10px}.rule-withdrawal .withdrawal-preview p:last-child{margin-bottom:0}
.nonmaterial-current-panel{margin-bottom:16px;padding:20px}.nonmaterial-current-panel .metadata{margin-bottom:12px}.nonmaterial-amendment-dialog .form-field.full{grid-column:1/-1}.nonmaterial-amendment-dialog .form-field>span{display:block;margin-bottom:6px}.nonmaterial-amendment-dialog .form-field.confirmation{display:flex;align-items:center;gap:10px}.nonmaterial-amendment-dialog .form-field.confirmation>span{margin:0}.nonmaterial-amendment-dialog .form-field.confirmation input{width:auto;min-height:0}.nonmaterial-amendment-dialog .form-field textarea{height:100px;min-height:100px;font:inherit;resize:vertical}.nonmaterial-amendment-dialog .checkbox{display:flex;align-items:center;gap:8px;margin-top:8px}.nonmaterial-amendment-dialog .checkbox input{width:auto}
.event-dialog label{display:block;margin-top:13px}.event-dialog label[hidden]{display:none}.event-dialog label>span{display:block;font-size:12px;font-weight:720;margin-bottom:6px}.event-dialog input,.event-dialog select,.event-dialog textarea{width:100%;min-height:40px;border:1px solid var(--line);border-radius:7px;background:var(--field);color:var(--ink);padding:9px 10px;font-size:14.4px}.event-dialog textarea{resize:vertical}.commit-dialog .form-grid label.full{grid-column:1/-1}.workflow-preview{margin-top:14px;padding:0 12px;border-radius:7px;background:var(--surface-soft)}.workflow-preview:not(:empty){padding-top:10px;padding-bottom:10px}.workflow-preview strong,.workflow-preview p{display:block;margin:0}.workflow-preview p{margin-top:5px;color:var(--muted);font-size:12px;line-height:1.5}.event-dialog-steps{display:grid;gap:6px;margin-top:15px;padding:10px;background:var(--surface-soft);border-radius:7px}.event-dialog-steps strong,.event-dialog-steps small{display:block}.event-dialog-steps strong{font-size:12px}.event-dialog-steps small{font-size:9.6px;color:var(--muted);margin-top:2px}
.applicability-dialog{width:min(980px,calc(100vw - 30px));max-height:calc(100vh - 32px);border:0;border-radius:12px;padding:0;background:var(--panel);color:var(--ink);box-shadow:0 25px 80px rgba(0,0,24,.28)}.applicability-dialog form{padding:23px}.applicability-dialog form>p{color:var(--muted);font-size:13.2px}.applicability-dialog form>.applicability-baseline-note{padding:10px 12px;border-radius:7px;background:var(--accent-soft);color:var(--ink)}.review-context label>span{display:block;font-size:12px;font-weight:720;margin-bottom:6px}.review-context input,.review-context select,.applicability-row input,.applicability-row select{width:100%;min-height:38px;border:1px solid var(--line);border-radius:7px;background:var(--field);color:var(--ink);padding:8px 9px;font-size:13.2px}.review-context label.full{grid-column:1/-1}.applicability-rows{display:grid;gap:7px;max-height:46vh;overflow:auto;margin-top:16px;padding-right:4px}.applicability-row{display:grid;grid-template-columns:minmax(210px,1fr) 180px minmax(240px,1.3fr);gap:9px;align-items:center;padding:9px;border:1px solid var(--line);border-radius:8px}.applicability-row strong,.applicability-row small{display:block}.applicability-row small{margin-top:3px;color:var(--muted);font-size:10.8px}.applicability-row .applicability-constraint{color:var(--accent);line-height:1.35}
.object-value-list{display:grid;gap:7px}.object-value{min-width:0;padding:7px 8px;border:1px solid var(--line);border-radius:7px;background:var(--surface-soft)}.object-value-facts{display:flex;flex-wrap:wrap;gap:5px 10px}.object-value-facts>.object-value-fact{display:flex;align-items:baseline;gap:5px;min-width:0;font-size:11px}.object-value-fact:has(>.object-value-list){display:grid;flex-basis:100%;align-items:start}.object-value-facts b{color:var(--muted);font-size:8.8px;text-transform:uppercase;letter-spacing:.05em}.object-value>small{display:block;margin-top:6px;color:var(--muted);font-size:10px;line-height:1.45}.object-value-list.compact .object-value{padding:0;border:0;background:none}.object-value-list.compact .object-value-facts{display:grid;gap:5px}.object-value-list.compact .object-value-facts>.object-value-fact{display:grid;gap:2px;font-size:10px}
.resource-review-criteria.compact{margin:12px 0;padding:10px 12px;background:var(--surface-soft)}.resource-review-criteria.compact summary{cursor:pointer;font-size:11px;font-weight:750}.resource-review-criteria.compact ul{margin-bottom:0}.evidence-map-more{justify-self:center;margin:2px 0 8px}
.packet-builder form{display:grid;grid-template-columns:repeat(3,minmax(0,1fr)) auto;gap:12px;align-items:end}.packet-builder label>span{display:block;font-size:10.8px;font-weight:720;margin-bottom:6px}.packet-builder input,.packet-builder select{width:100%;min-height:40px;border:1px solid var(--line);border-radius:7px;background:var(--field);color:var(--ink);padding:9px 10px;font-size:13.2px}.packet-note,.packet-output>p{font-size:12px;color:var(--muted);margin:12px 0 0}.packet-output{margin:14px 0}.packet-output h3{overflow-wrap:anywhere}.packet-gaps{display:grid}.packet-gaps>div{display:grid;grid-template-columns:max-content 1fr;align-items:start;gap:10px;border-top:1px solid var(--line);padding:10px 0}.packet-gaps>div:first-child{border-top:0}.packet-gaps .badge{display:inline-flex;align-items:center;justify-content:center;line-height:1.2}.packet-gaps p{font-size:12px;margin:0}.packet-list{display:grid}.packet-list a{display:block;text-decoration:none;border-top:1px solid var(--line);padding:9px 0}.packet-list a:first-child{border-top:0}.packet-list strong,.packet-list small{display:block}.packet-list strong{font-size:12px}.packet-list small{font-size:9.6px;color:var(--muted);margin-top:2px}
.packet-preflight{display:grid;grid-template-columns:repeat(5,minmax(0,1fr));gap:8px;margin-bottom:12px}.packet-preflight a{display:flex;align-items:center;gap:9px;padding:10px 12px;border:1px solid var(--line);border-radius:8px;background:var(--panel);text-decoration:none}.packet-preflight small,.packet-preflight strong{display:block}.packet-preflight small{color:var(--muted);font-size:9.6px;text-transform:uppercase;letter-spacing:.07em}.packet-preflight strong{margin-top:3px;font-size:12px}.audit-evidence-paths{margin-bottom:12px}.audit-evidence-paths .panel-head p:not(.kicker){margin:4px 0 0;color:var(--muted);font-size:10.8px}.audit-evidence-path-grid{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:8px;margin-top:12px}.audit-evidence-path-grid>a{display:block;padding:14px;border:1px solid var(--line);border-radius:8px;background:var(--surface-soft);text-decoration:none}.audit-evidence-path-grid h4{margin:7px 0 5px;font-size:13.2px}.audit-evidence-path-grid p{margin:0;color:var(--muted);font-size:10.8px;line-height:1.55}
.audit-preparation{margin-bottom:12px}.audit-preparation .panel-head{align-items:flex-start}.audit-preparation .panel-head h3{margin:3px 0}.audit-preparation .panel-head p:not(.kicker){margin:4px 0 0;color:var(--muted);font-size:10.8px}.preparation-progress{height:5px;margin:12px 0 0;border-radius:99px;background:var(--surface-muted);overflow:hidden}.preparation-progress span{display:block;height:100%;border-radius:inherit;background:var(--primary-gradient)}.audit-preparation-note{margin:9px 0 0;color:var(--muted);font-size:10.8px;line-height:1.5}.preparation-stages{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:8px;margin-top:12px}.preparation-stage{border:1px solid var(--line);border-radius:8px;background:var(--surface-soft);overflow:hidden}.preparation-stage summary{display:flex;justify-content:space-between;gap:12px;align-items:center;padding:11px 12px;cursor:pointer;list-style:none}.preparation-stage summary::-webkit-details-marker{display:none}.preparation-stage summary span,.preparation-stage summary strong,.preparation-stage summary small{display:block}.preparation-stage summary strong{font-size:12px}.preparation-stage summary small{margin-top:3px;color:var(--muted);font-size:9.6px;line-height:1.4}.preparation-stage summary b{flex:none;color:var(--muted);font-size:9.6px;font-weight:650}.preparation-items{border-top:1px solid var(--line);background:var(--panel)}.preparation-items>a,.preparation-items>div{display:grid;grid-template-columns:22px minmax(0,1fr);gap:9px;padding:10px 12px;border-top:1px solid var(--line);text-decoration:none}.preparation-items>:first-child{border-top:0}.preparation-items strong,.preparation-items small{display:block}.preparation-items strong{font-size:10.8px}.preparation-items small{margin-top:3px;color:var(--muted);font-size:9.6px;line-height:1.45}.preparation-status{display:grid;place-items:center;width:20px;height:20px;border-radius:50%;background:var(--surface-muted);color:var(--muted);font-size:10.8px;font-weight:800}.preparation-status.complete{background:#dcefe4;color:#125733}.preparation-status.action{background:#f7dfdc;color:#873027}.preparation-status.later{background:#f6e8c9;color:#79500f}.preparation-status.external,.preparation-status.info{background:var(--accent-soft);color:var(--accent)}.audit-preparation-error:empty{display:none}
@media(max-width:900px){.obligation-board{grid-template-columns:1fr}.policy-event-list{grid-template-columns:repeat(2,minmax(0,1fr))}.policy-event-row:nth-child(3n) .policy-event-tooltip{right:auto;left:0}.policy-event-row:nth-child(2n) .policy-event-tooltip{right:0;left:auto}.packet-builder form,.packet-preflight{grid-template-columns:1fr 1fr}.packet-builder .button{align-self:end}}
@media(max-width:900px){.occurrence-member{grid-template-columns:1fr 1fr}.occurrence-member-name,.occurrence-proof{grid-column:1/-1}}
@media(max-width:1000px){.stage-overview-layout{grid-template-columns:1fr}.stage-page-grid,.group-destination-grid,.policy-activation-grid{grid-template-columns:1fr}}
@media(max-width:760px){.preparation-stages{grid-template-columns:1fr}}
@media(max-width:900px){.overview-grid{grid-template-columns:1fr}.overview-grid>.audit-panel{grid-column:auto}}
@media(max-width:520px){.event-reminder-preview,.policy-event-list,.packet-builder form,.packet-preflight,.audit-evidence-path-grid{grid-template-columns:1fr}.policy-event-row:nth-child(n) .policy-event-tooltip{right:auto;left:0}.packet-metrics{grid-template-columns:1fr}.obligation-card-head{display:block}.obligation-card-head strong{display:block;text-align:left;margin-top:3px}}
@media(max-width:520px){.policy-event-feedback{grid-template-columns:auto minmax(0,1fr) auto}.policy-event-feedback>.button{grid-column:2}.policy-event-feedback>.icon-button{grid-column:3;grid-row:1}}
@media(max-width:520px){.applicability-dialog form{padding:18px}.applicability-row{grid-template-columns:1fr}.applicability-rows{max-height:42vh}}
@media(max-width:760px){.workflow-findings{grid-template-columns:1fr}}
.choice-tag{overflow-wrap:normal;font-size:10px}.form-field[data-kind="structured-object"],.string-map-property{grid-column:1/-1}.string-map-row .text-button{text-transform:none;letter-spacing:0;color:var(--muted);font-size:11px}
.form-field[data-kind="string-map"]{grid-column:1/-1}.string-map-actions{display:flex;flex-wrap:wrap;gap:7px}
.form-field[data-field-group="sourceSectionHeadings"] .string-map-row{grid-template-columns:minmax(0,1fr) minmax(0,2fr) auto}
@media(max-width:760px){.setup-banner>.button{justify-self:start}.setup-draft-state{justify-content:flex-start;flex-wrap:wrap;gap:12px 22px}.setup-draft-state .button{width:100%}}
@media(max-width:760px){.string-map-row{grid-template-columns:1fr 1fr}.string-map-row .text-button{grid-column:1/-1;justify-self:start}}

@media(prefers-color-scheme:dark){
  :root{--ink:#f4f5ff;--muted:#b8bfd3;--line:#343d5c;--paper:#000;--panel:#141a2e;--accent:#aab7ff;--accent-soft:#252e52;--accent-light:#9aabff;--focus:#bdc7ff;--amber:#ffd08a;--red:#ffaaa0;--surface-soft:#1b2238;--surface-muted:#252d48;--field:#11172a;--field-readonly:#1c2338;--shadow:0 12px 34px rgba(0,0,0,.3)}
  .topbar{background:rgba(0,0,0,.9)}
  .badge.good{background:#173b2b;color:#a8edc4}
  .badge.warn{background:#483714;color:#ffd991}
  .badge.bad{background:#4a252a;color:#ffb5ad}
  .badge.neutral{background:#252d48;color:#c8cff0}
  .badge.status-active,.badge.status-approved,.badge.status-complete,.badge.status-passed,.badge.status-accepted{background:#173b2b;color:#a8edc4}
  .badge.status-open,.badge.status-high,.badge.status-critical,.badge.status-failed{background:#4a252a;color:#ffb5ad}
  .badge.status-draft,.badge.status-planned,.badge.status-in-progress,.badge.status-medium{background:#483714;color:#ffd991}
  .badge.status-overdue,.badge.status-blocked{background:#4a252a;color:#ffb5ad}
  .badge.status-due{background:#483714;color:#ffd991}
  .badge.status-waiting{background:#e8ebed;color:#4b5960}.badge.status-complete{background:#173b2b;color:#a8edc4}
  .repository-override,.repository-sync-alert{border-color:#77612f;background:#382f19}
  .repository-override code{color:#ffe2a3}
  .workflow-finding-status.ready,.workflow-finding-status.due,.workflow-finding-status.open,.stage-page-completion-state,.readiness-state.warn,.preparation-status.later{background:#483714;color:#ffd991}
  .workflow-finding-status.overdue,.workflow-finding-status.blocked,.readiness-state.bad,.preparation-status.action{background:#4a252a;color:#ffb5ad}
  .workflow-finding-status.complete,.stage-page-completion-state.complete,.readiness-state.good,.preparation-status.complete{background:#173b2b;color:#a8edc4}
  .stage-page-card.complete,.evidence-map-card.complete{border-color:#315f48}
  .collection-review-panel.required{border-color:#77612f}
  .collection-review-panel.current{border-color:#315f48}
  .evidence-map-source.complete{border-color:#315f48;background:#183426}
  .operation-tracking.running strong{color:#a8edc4}
  .policy-activation-review-warning{border-color:#77612f;background:#382f19}.policy-activation-review-warning p{color:#ffdc92}
  .policy-event-feedback{border-color:#315f48;background:#183426}.policy-event-feedback p{color:#b7d8c3}
  .missing-options{border-color:#77612f;background:#382f19;color:#ffdc92}
  .status-dot.neutral{background:#9aabff}
}
.record-table td:has(.relation){min-width:150px}
.record-table .relation{border-radius:7px;line-height:1.35;overflow-wrap:anywhere;word-break:normal}
@media(max-width:760px){.record-table td:has(.relation){min-width:0}.record-table td[data-label]>.relation{grid-column:2}}
@media(max-width:760px){.diagnostics>div{grid-template-columns:max-content minmax(0,1fr)}}
.workflow-guidance .workflow-status{margin:4px 0 12px;color:var(--muted);font-size:10px}.workflow-completion-requirements{display:inline;appearance:none;-webkit-appearance:none;white-space:nowrap;padding:0;border:0;background:none;color:var(--accent);font:inherit;font-weight:750;cursor:pointer;text-decoration:underline;text-underline-offset:2px}.workflow-completion-requirements:focus-visible{outline:2px solid var(--focus);outline-offset:2px}.completion-requirements-dialog ul{margin:14px 0 0;padding-left:20px;color:var(--muted);font-size:12px;line-height:1.55}
.control-next-steps{margin:8px 0 9px;padding-left:18px;font-size:12px;line-height:1.5}.control-next-steps li+li{margin-top:7px}.detail-control aside .detail-workflow-panel{max-height:none;overflow:visible}
.record-completion-state{background:var(--surface-soft)}.record-completion-state h3{margin:4px 0 5px;font-size:16.8px}.record-completion-state p:last-child{margin:0;color:var(--muted);font-size:11px;line-height:1.45}
`;

function safeJson(value) {
  return JSON.stringify(value).replaceAll("<", "\\u003c").replaceAll("\u2028", "\\u2028").replaceAll("\u2029", "\\u2029");
}
