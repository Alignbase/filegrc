# FileGRC Architecture and Delivery Plan

## Status

The first end-to-end implementation is in place. Model v1, validation, Git metadata, search, filtering, atomic CRUD, policy obligations, Policy Events, evidence packets, the local web app, static builds, onboarding, the generator, a minimal SOC 2 Security Policy, training, attestations, and tests all run from this monorepo.

Later passes can add licensed framework content, deeper control mappings, and guided evidence capture.

## Product

FileGRC is a Git-native GRC workspace for SOC 2 programs. Engineers and agents maintain plain files, while a small Node.js engine renders an audit overview and provides validation, search, filtering, and CRUD utilities.

The system has three layers:

1. Files under `data/` hold canonical GRC records.
2. Git records who changed those files, when they changed, why they changed, and exactly what changed.
3. The `filegrc` package validates and renders the current files together with their Git history.

There is no application database. A fresh clone contains the complete current record set and its available audit trail.

### Product principles

- Git exclusively owns version-control facts: authors, commit timestamps, messages, diffs, revisions, renames, and prior file versions. FileGRC records business dates, approvals, effective decisions, and exact Git bindings only when a domain or audit fact must identify reviewed source content.
- Each mutable program fact has one authoritative resource. Policies and governed documents state durable rules and outcomes, then reference the current people, vendors, systems, reporting channels, schedules, targets, inventories, and other facts instead of copying their values. A Reporting Channel Set holds the normal and fallback ways people send a report for one purpose.
- An Obligation occurrence stays rolled up when one queue-level owner, window, population rule, and reconciliation conclusion govern the work. Its reconciliation holds member operating records, evidence, completion, exception, and non-applicability facts. Separate Obligations or Action Items exist only when a member needs its own queue owner, deadline, conclusion, or follow-up lifecycle.
- Derive next actions from the model, source records, relationships, and Git state before proposing setup or a new record. Reuse existing workflows. Distinguish documented design, configured implementation, and dated proof of operation. Ask users only for facts or decisions available sources cannot verify. Use the same conclusion across browser, HTTP API, and CLI; show plain checks to people and record context to agents.
- Headline progress counts independently completable human workflow events, not records or derived checks. When a collection has a distinct record-proposal phase, preparing and reviewing a nonempty collection as a batch contributes one preparation unit and one review unit regardless of its size; collections without that phase and empty collections contribute only their review. Data Retention Schedule rows are an explicit exception because the owner completes each row decision before one whole-schedule approval. Derived coverage and relationship checks explain or block work without adding progress units.

## Scope

The project manages:

- Governance documents and approvals
- Control definitions, mappings, tests, and evidence
- Service commitments, system requirements, and complementary controls
- Risk, vendor, asset, access, vulnerability, and incident registers
- Recurring reviews, exercises, training, and follow-up work
- Audit periods, requests, evidence, findings, and status

The project does not replace operational security systems. Organizations still need appropriate identity, infrastructure logging, alerting, endpoint, backup, deployment, vulnerability, and incident-detection controls. This repository can record those systems and their evidence.

## Monorepo

```text
/
├── AGENTS.md
├── README.md -> packages/create-filegrc/template/README.md
├── docs/
│   ├── architecture.md
│   └── data-model.md
├── package.json
└── packages/
    ├── filegrc/
    │   ├── package.json
    │   ├── bin/
    │   ├── model/
    │   │   ├── index.js
    │   │   ├── v1.json
    │   │   └── v2.json
    │   ├── src/
    │   └── test/
    └── create-filegrc/
        ├── package.json
        ├── src/
        ├── test/
        ├── template-parameters.json
        └── template/
            ├── README.md
            ├── AGENTS.md
            ├── package.json
            ├── data/
            └── docs/
                ├── filegrc-home.png
                └── filegrc-audit.png
```

The template README is the source for the monorepo root README. Root `docs/` symlinks expose its screenshots without copying them.

## Package responsibilities

### `filegrc`

`filegrc` is a zero-dependency Node.js package with no build step. It owns:

- The authoritative, versioned GRC data model
- Data discovery and parsing
- Schema and relationship validation
- Git history queries
- Search and filtering
- Safe file creation, editing, and deletion
- Model-driven agent guides and record scaffolds
- Revision-safe JSON and Markdown mutation exports
- Evidence attachment and removal utilities
- Local HTTP serving
- Static audit-overview generation
- Recurring and event-driven obligation planning
- Program readiness and evidence-source test checks
- Audit-period evidence packet generation
- HTML, CSS, and browser JavaScript assets

Commands:

```text
Discovery:    help, version, model, types, describe, guide
Read:         list, get, search, references, content
Write:        scaffold, create, update, content, attach, detach, delete
Program work: obligations, complete, trigger, complete-action, complete-event, program-readiness
Audit work:   prepare-audit, audit-readiness, evidence-packet
Rendering:    serve, build
Verification: validate
```

`filegrc serve` provides the interactive local view and CRUD operations. `filegrc build` creates a read-only static view. `filegrc validate` is suitable for local use and CI.

### Browser repository transactions

FileGRC recommends one dedicated private repository per organization. Browser editing creates frequent focused commits for records, onboarding, approvals, evidence, recurring work, and renderer settings. A standalone repository keeps that compliance history separate from application development commits. Monorepos remain supported, and the scaffolder never creates a nested repository inside an existing worktree or relocates an existing workspace.

New renderer settings use trunk mode with `main` as the authoritative branch and `origin` as the remote. Model v2 requires every renderer setting to choose trunk or manual mode explicitly. Record lifecycle fields represent draft, proposed, approved, and retired states; Git branches do not represent approval. Approved Policies and governed Documents bind their approval to the SHA-256 revision of each companion Markdown file. Editing bound content requires moving the record back through review and recording a new approval.

Calculated review revisions follow the facts being reviewed. A source binding includes an applicability decision but excludes its reviewer, date, rationale, and scope hash. Program scope bindings include selected systems and requirement decisions, so adding an unrelated Control does not invalidate retention rows. Ordinary Collection Reviews record setup completion and retain the original population as history. Later changes use affected records, event work, and scheduled reviews. A Data Retention Schedule approval still binds to exact document and row decisions, while each row's source tokens are checked separately. Governed-content reviewer and activation metadata, including proposed and actual adoption dates, do not alter downstream source bindings; Policy, Document, and Training approval and activation bindings still use exact Markdown bytes.

When an older binding is stale only because its calculation included review bookkeeping, FileGRC checks committed Git history for the original revision and compares the reviewed facts with the current files. This can clear a spurious stale result without changing a record or recording another approval. Run `filegrc validate` and inspect `review-bindings` or `review-collection --scaffold` with the current engine. Keep the full Git history available; a missing historical source or a changed commitment, applicability decision, retention decision, or governed Markdown leaves the review stale and calls for the normal review workflow.

Public workflow and Program readiness assessments share a bounded calculation cache for the lifetime of one invocation. Nested assessments reuse it, while parallel and subsequent calls receive separate caches. This avoids rebuilding the same retention review graph and parsing the same Markdown for every schedule row. Ordinary calls discard the cache after success or failure, so changes to records and Markdown remain visible on the next assessment. Verified state sessions keep their existing snapshot cache and live-source verification.

Historical review calculations share a workspace-scoped history context. Parsed records are reused by their exact committed source bytes, models are loaded once per historical version, and reconstructed snapshots retain an ID index. Applicability recovery reuses both successful and unsuccessful matches for the same record, Program, model version, current scope revision, and stored review revision. The current scope is recalculated before reuse, and lifecycle and decision checks still run first. New workspace loads receive a fresh context, so these caches remain disposable and cannot replace source validation. The page-loading deadline stays at ten seconds. Bulk applicability calculations build a resource and Program-selection index once, then read only each record’s linked Requirements, Frameworks, and decisions. Current calculations rebuild this index at their boundary; immutable historical snapshots reuse it. Indexing preserves input order and duplicates so stored revision hashes remain unchanged.

Historical JSON classification uses the complete owning Evidence state at each Git revision. Owned attachments remain source bytes, including JSON exports, rather than domain records. Ownership changes recheck unchanged files, and record renames and deletions retain their historical identities. An unreadable historical record reports its commit and path; the same immutable failure is reused while HEAD stays unchanged, and legacy review recovery does not reread every historical workspace after that failure.

Rule-based operating completion saves its dated result and occurrence links in one validated batch. Fixed scopes without a selector need no temporal Collection Review. Dynamic populations retain their cutoff and committed population requirements. Automatic fixed-scope reconciliation uses the actual reviewer named on a completion that covers every expected member. Separate member completions and dynamic populations keep the normal population reconciliation workflow. Partial work stays open. Initial windows use the later rule or governing-content cutover, and finalized proof is evaluated at reconciliation rather than against later evidence expiration. Browser and CLI completions bind the scaffolded rule and occurrence revisions and preserve identical retries.

Open selector occurrences retain members proven eligible in committed snapshots of the same Program, rule, window and cutoff. A later service retirement or Vendor termination preserves that in-window work. Shared population calculations verify the original eligibility through Git instead of trusting arbitrary recorded IDs. New eligible inventory enters the derived queue immediately; source edits remain writable while the owner refreshes the open occurrence, but previously recorded eligible members cannot be deleted. Cutoff reconciliation combines the exact temporal Collection Review population with proven prior members, bounded by that review's scope revision. Finalized proof keeps its existing immutable binding.



Program Overview renders its scope, navigation, and program path from bootstrap while verified readiness and scheduled work load. Pending and failed checks remain explicit. Overview summaries use the shared Program Readiness stages; detailed workflow and Audit preparation load on the pages that need them. Audit status is not inferred from an unloaded assessment.

State sessions reuse section calculations within a token. New bootstrap requests independently fingerprint all source records, governed Markdown, and attachments and check repository state before sharing the unchanged loaded snapshot and a bounded Git read cache. Retaining the exact snapshot also reuses its historical review comparisons; current lifecycle and decision checks still run. Async reads share in-flight work and retain successful bounded output; writes and failed reads are never cached. Section responses still verify the live files and Git after calculation. A rejected revision verification retires the shared cache and every token using it, including when source files are subsequently restored. Browser mutations retire sessions and the server cache before and after writing. Time-sensitive readiness, validation, and Obligation calculations run again for each bootstrap rather than carrying an earlier clock forward. Program state calculates Collection Reviews once and passes the same assessments into readiness. Bounded timezone formatter and exact local-time conversion caches reuse stable timezone rules. They do not cache the current date or bypass checks for ambiguous and nonexistent local times; implicit host timezones and failed conversions remain uncached.

Browser read calculations run in one server-owned worker, which stops with the server. Validation, readiness, obligations, audit checks, and workflow use the same domain functions as direct callers. Repository synchronization and mutations stay on the HTTP server. Each snapshot crosses the worker boundary once; subsequent jobs send its ID. Both sides retain at most two registered snapshots and clear registrations when the worker stops. Evicted snapshots are sent again when needed. Within a snapshot, bounded calculation results reuse collection assessments, source indexes and graphs, parsed Markdown, applicability projections, and historical-equivalence results. Shared resource indexes also serve type, ID, and relationship lookups across applicability, reviewer selection, Obligations, and workflow. Review basis keys retain section selection, projection modes, source revisions, and Program identity. Exact content approvals and substantive comparisons still apply. Ordinary workflow and Program readiness calls share a fresh cache only within their invocation and discard it afterward. The [scaling benchmark](performance.md) measures calculation growth, memory, and cloning at increasing record counts.

Repository signatures include effective configuration, system and global attributes, worktree and common-directory attributes, and every relevant in-tree `.gitattributes` source, including ignored files. Attribute checks reuse successful results only inside verified read calculations. Git versions that cannot report the system attribute file keep those checks uncached and verify effective attributes in repository signatures. Every section still verifies the live snapshot before returning, so edits to an already-dirty attribute file also retire cached calculations.

Set `FILEGRC_TIMING=1` to log section calculations, file and Git verification, and request durations when profiling a local server. Concurrent requests can wait behind synchronous calculations or a verification already in progress, so similar response times alone do not identify the expensive section.


Each trunk-mode browser mutation runs under one server-side serialization lock. It checks Git availability, the authoritative checkout, the configured remote and upstream, repository operations, the whole worktree, and ahead commits. It fetches the remote, fast-forwards only, reloads the target, applies optimistic revisions, calls the existing domain mutation, validates, stages only the FileGRC workspace, commits a generated message, and pushes. Onboarding uses the same transaction for its system, workspace, and renderer writes.

Fetch or fast-forward failure occurs before a write. Stale revisions and validation errors roll back the FileGRC mutation. Commit failure leaves the changed files visible and blocks later browser changes. Push failure keeps the focused local commit and reports `Not synced`; Retry sync is available only when every ahead commit changes files inside the FileGRC workspace. FileGRC never pushes an ahead commit that includes another monorepo path, and it never switches branches, merges, rebases, resets external files, or resolves conflicts.

Detached and non-authoritative checkouts are read-only. `filegrc serve --allow-non-authoritative-writes` is an explicit development override that restores local browser writes without automatic fetch, commit, or push. CLI and agent mutations keep their existing Git behavior.

### Headless agent contract

A generated workspace must be operable by an agent that knows Git and JSON but has no FileGRC context. The root `AGENTS.md` explains the program and Git behavior. `data/AGENTS.md` defines the universal record workflow. Collection-level instruction files add compact rules for areas where a wrong action could weaken an audit, lose evidence, or expose data.

`filegrc program-path --next --json` is the compact headless entry point for the renderer’s lifecycle. It reports the current step and first action. `--summary` reports compact status across all five steps, `--current` reports the full current-step data, and the unfiltered command reports every step. Human-readable output shows short stage and page summaries plus links to type guides. Structured output keeps the detailed Instructions, Use, Policy Basis, commands, and next actions for agents that ask for the full contract. `filegrc guide --json` is the compact action and type index. A type-specific guide adds current relationship candidates, timing guidance, storage location, Markdown slots, and the detailed checks needed for that resource. The shared definitions in `src/program-path.js` keep renderer and headless guidance aligned at each level. `filegrc scaffold` produces an incomplete `{ record, content }` mutation with a generated ID and explicit missing values. Scaffolds remain in a non-final lifecycle state and must not contain fabricated compliance facts.

`filegrc get <id> --mutation` exports the complete record, existing Markdown, and their revisions. `filegrc update` consumes that shape and rejects a stale JSON or Markdown revision. Create and update therefore use the same payload and domain functions as the HTTP and browser paths.

Every model resource must have automated guide and scaffold coverage. Tests require every renderer instruction to match its headless guide. Multi-record commands must validate their domain rules and write through one serialized mutation. This includes obligation completion, Policy Event creation and closure, audit preparation, and evidence attachment management. Program Readiness must use the same domain calculation in the CLI, HTTP state, static state, and browser.

Local tests run in explicit unit and integration tiers. The unit tier does not start Git, CLI, or server subprocesses. Integration tests cover filesystem, Git, CLI, server, packet, and generator boundaries. A built-in scheduler runs each test file in an isolated worker thread, limits active workers through a machine-wide permit pool shared by all worktrees, records per-file timings, and reuses successful exact-input results outside CI. Comprehensive workspace fixtures are built once per worker and copied with filesystem copy-on-write support when available. Git-dependent domain logic accepts a scoped command adapter so most state combinations do not require a real repository, while contract tests continue to cover the native Git boundary.

## Model registry

The `filegrc` package is the only source of truth for the data model:

```text
packages/filegrc/model/v1.json
packages/filegrc/model/v2.json
```

The registry defines:

- Shared primitives
- Resource types and fields
- Required and conditional fields
- Enums and defaults
- Relationship targets and cardinality
- Lifecycle states
- File and content rules
- Search, filter, list, and form metadata

The registry structures only values needed for validation, filters, relationships, lifecycle rules, due-date calculations, and audit-period completeness. Variable procedures, questionnaires, interviews, per-item analysis, and provider-specific result tables remain Record Markdown in implicit companion files. The model's `recordContent` settings decide which result-bearing resources show this body by default. A source form is evidence for a workflow, not a schema to copy field for field.

The engine loads the complete active registry directly. Each published model registry is standalone and frozen after a later model ships, so the active model never inherits behavior from an older registry. Validation, CRUD forms, relationship pickers, list columns, filters, search indexing, CLI descriptions, and generated reference documentation all use the same definitions.

Each relationship has one stored authority. Inbound references and reverse lists are derived by scanning the current records. Teams store their membership and chairs, Control Tests store their Audit, Evidence Artifacts store applicable Audits, Commitments store their Systems and Controls, Controls store governing Policies, Requirements, bounded Systems, operating Components, and evidence-source Components, Risks store treating Controls, and Components store their System uses and primary Vendor. Audit-time subservice treatments stay on the Audit because they are engagement-specific.

`packages/filegrc/model/index.js` loads the registry and exposes a stable Node.js API.

Generated repositories contain only their records and one required `dataModelVersion` in `data/workspace.json`. Individual records do not repeat a schema version. Unknown top-level record fields are errors; organization-specific values belong under `extensions`. Generated repositories do not receive copied schema files.

`docs/data-model.md` is generated from the active model v11. `npm run validate` fails when the generated document differs from the registry. The migration command previews and applies each model upgrade as a separate atomic step, including the explicit v3-to-v4 System classification and relationship rewrite, the v4-to-v5 governed Document lifecycle split, the v5-to-v6 Training lifecycle and scheduling split, the v6-to-v7 cleanup of model-version lifecycle labels, the v7-to-v8 structured retention, mapping, and supplemental-source review work, the v8-to-v9 rolled-up Obligation and temporal Collection Review workflow, the v9-to-v10 Reporting Route Set workflow, and the v10-to-v11 Control oversight change.

The registry may expose a JSON Schema projection for editors and outside tools, but that projection is generated output. It is not a second schema authority.

### `create-filegrc`

`create-filegrc` creates a standalone repository on `main` with:

- A private `package.json`
- One dependency, `filegrc`
- A lockfile
- Scripts for serving, building, and validation
- Generic seed records
- A high-level README
- Detailed consumer instructions in `AGENTS.md`
  - A `data/` directory using the current data-model version
  - Trunk repository settings for `main` and `origin`

The generator resolves the current `filegrc` release and records a normal semver range. This keeps initial output current while the lockfile makes installs repeatable.

The generator reads `packages/create-filegrc/template-parameters.json` and asks for four values:

- Company name
- Initial program lead name
- Initial program lead organization job title
- Security contact email

It defaults the program lead email from the security contact, defaults the timezone from the local environment, and generates the initial effective date from the current date. Create-time values populate their authoritative Workspace, Person, Appointment, and Reporting Channel Set records. Governed Markdown refers to those authorities instead of copying their current values. Creation fails if the template contains an undeclared token or if any token remains after rendering.

This is the smallest useful initial prompt set. The company name identifies the program and appears in policy text. The lead name and job title create an accurate Person record, while a separate dated Policy Owner Appointment gives the starter records an accountable party. The security email gives people one report and escalation route. Timezone defaults to UTC, and users can edit it later. Jurisdiction, industry, risk scoring, retention periods, other control owners, system scope, and audit plans do not need create-time prompts.

## Starter SOC 2 baseline

`create-filegrc` generates a Security-category baseline before organization-specific onboarding:

- The AICPA 2017 Trust Services Criteria with revised points of focus (2022)
- All 33 Common Criteria reference IDs from CC1.1 through CC9.2
- The AICPA 2018 SOC 2 Description Criteria with revised implementation guidance (2022)
- All nine Description Criteria reference IDs from DC1 through DC9
- A planned control catalog mapped to the Common Criteria and one starter Information Security Policy
- A planned security and risk oversight team that still needs a chair and membership.
- A Person with their actual organization job title, an active Policy Owner Appointment, and a planned Independent Policy Reviewer Appointment scoped to the program
- Recurring and event Obligations that are the sole authority for review, scan, test, training, and meeting schedules
- Event obligations for workforce starts, role changes, departures, personal devices, vendor access and reassessment, material system or data-use changes, and incidents
- One general Security Awareness Training record. Add role-specific modules only when the current people, access, and duties require them.
- A governed data retention schedule plus annual and material-change review work
- Annual incident-response and end-to-end alert-path testing
- A default 5x5 likelihood-and-impact risk method
- Public, Internal, Confidential, and Restricted classification definitions

The baseline does not redistribute licensed criteria text. It stores reference IDs and an official source link. Program and audit readiness require all 33 Security Common Criteria and all nine Description Criteria to remain applicable and in scope. A criterion from an included optional Trust Services Category may be marked not relevant only with a recorded rationale for the limited circumstances and a DC8 disclosure. The baseline also does not create organization-specific systems, vendors, risks, audit periods, or evidence. Optional renderer onboarding collects one initial system boundary and an optional management goal, stores them on the workspace, and creates one planned service-commitment prompt linked to that system. The prompt does not assert a customer promise and must be replaced with the actual commitment before activation. Onboarding does not create an audit engagement, appoint the independent management reviewer, add optional trust categories, or claim that the initial scope is complete.

Every starter control is `planned`. Its owner must establish the real system scope, procedure, operation pattern, evidence source, implementation date, mappings, and required Work Queue schedules before marking it implemented. The agent inspects existing records and available sources, prepares changes, and asks management only for a specific material fact or decision it cannot establish. It then continues the workflow after the answer. Implementation records the working design and configuration; dated operating records and Evidence prove later cycles or events. Starter calendar Obligations remain `proposed` and carry sensible starting cadences, including the former common scan, testing, review, and recovery intervals. Management may edit those values, and only enabling the Obligation records its choice. Bracketed retention and recovery values work the same way: the document remains incomplete until management chooses a value and removes the prompt. A policy statement alone does not prove that a control operates.

The starter uses one annual Vendor Review occurrence for all active Vendors, with risk setting review depth and one dated Vendor Review and evidence set per member. Its explicit activation-relative calendar anchor starts the 30-day completion window at the rule cutover and at each annual anniversary. Existing fixed calendar anchors retain their behavior. Onboarding and material-change reviews keep their own 30-day event deadlines; routine Vendor, contract, data-use, and risk updates share the reassessment conclusion. The annual governed-plan review includes emergency contacts and recovery responsibilities. Access reviews retain quarterly and annual windows, while training, competence, risk assessment, Control oversight, and recovery tests retain their distinct completion proof or accountable owner. Starter calendar intervals do not exceed one year. Unfinished Work Queue items sort by deadline, including timestamp deadlines, and the browser places overdue and due columns first.

Security starter engineering guidance defines outcomes: changes are authorized, tested, approved before implementation, recoverable, and supported by code and security review and deployment evidence traceable to the changed and deployed revisions. Management chooses review methods and security checks in its procedures. Vulnerability guidance maps host, network, dependency, web, and advisory coverage to actual source Components, reconciles them in one periodic occurrence, distinguishes findings from execution failures, and preserves reports before source or CI artifact expiry. Proposed Obligation intervals remain editable starting points. Library proposals recognize exact prior defaults and require explicit acceptance; adopted or customized content remains authoritative.

The basis is AICPA's [2017 Trust Services Criteria with revised points of focus](https://www.aicpa-cima.com/resources/download/2017-trust-services-criteria-with-revised-points-of-focus-2022), especially CC6.8, CC7.1 through CC7.3, and CC8.1. Those criteria require protection against unauthorized software, detection and evaluation of vulnerabilities and events, and controlled changes. Their points of focus describe periodic scanning and approval before implementation without specifying a reviewer count, a separate high-risk review workflow, or a pre/post-merge scan. Adjacent review and exercise guidance uses approved risk-based schedules; management must still meet applicable commitments and retain evidence of operation.


## Storage

Structured resources use JSON because Node.js can parse it without dependencies and tools can edit it reliably. All internally authored long-form content uses Markdown, including policies, charters, plans, procedures, minutes, system descriptions, assertions, narratives, templates, and audit responses.

Signed forms, third-party reports, screenshots, and immutable exports are evidence rather than canonical documents. These files may remain PDF, image, CSV, or another fixed format when that representation is part of the proof. Evidence records describe every supporting file or external reference.

```text
data/
├── workspace.json
├── renderer.json
├── AGENTS.md
├── people/
├── service-accounts/
├── teams/
├── systems/
├── assets/
├── documents/
├── evidence/
├── obligations/
├── obligation-events/
├── frameworks/
├── requirements/
├── commitments/
├── complementary-controls/
├── controls/
├── control-tests/
├── findings/
├── exceptions/
├── action-items/
├── policies/
├── policy-reviews/
├── attestations/
├── meetings/
├── training/
├── risks/
├── risk-assessments/
├── vendors/
├── vendor-reviews/
├── access-grants/
├── access-reviews/
├── vulnerabilities/
├── vulnerability-scans/
├── incidents/
├── exercises/
├── backup-tests/
├── penetration-tests/
├── data-requests/
├── audits/
├── audit-populations/
└── audit-requests/
```

Most records are one JSON file. Long-form content is a Markdown companion beside that JSON file, and the model names each supported Markdown slot. The primary companion uses the JSON basename with `.md`; secondary companions add a semantic suffix such as `-agenda.md`. Records do not store Markdown paths. The renderer and CLI derive them from the stable record location. Evidence that includes local files gets its own directory containing `evidence.json`, an optional `evidence.md`, and the files it describes.

Policies and other authored documents do not carry embedded change-control tables. Git is their change history. A human-facing policy version remains available when it has contractual or organizational meaning.

Generated or cached data never belongs in these directories.

## Policy obligations

An `obligation` is a reusable policy rule. Its own `active` status means the schedule is enabled and ready for cutover. Work remains dormant until every governing Policy and required program Document is active and effective and, when it names Controls, at least one linked Control is implemented. Calendar obligations define a recurrence whose anchor is the first day of a compliant cycle. If a governing Policy or required program Document takes effect after the stored recurrence anchor, the latest applicable effective date becomes the first cycle anchor. This prevents a later activation from creating overdue work for a period before cutover. Audit Documents do not affect this program gate because their lifecycle belongs to Step 5. Unless the Policy narrows it, the allowed completion window runs through the day before the next cycle and becomes overdue on the next cycle’s first day. A dated record explicitly linked through `completionResourceIds` satisfies the occurrence whose window contains that date. An Obligation may be proposed, active, paused, or retired. Blocking is authoritative only on an assigned Action Item, which must name its blocking resources. The shared planner preserves that state and exposes the same blocker titles and resolution action in browser, CLI, HTTP, and agent output.

Event obligations define an `eventType`, a prompt, owners, completion record types, and a due window relative to the event. The model-owned activity registry limits each activity’s recurrence modes and scope resource types. The Policy Event registry limits subject resource types and their cardinality, such as exactly one Person for a departure or exactly one Vendor for reassessment. FileGRC rejects an event while a governing policy is still a proposal. Starting an active event creates an `obligation-event` and all required `action-item` records as one validated write. Day windows preserve policies such as “within 30 days.” Hour windows preserve exact timestamps for rules such as same-time or 24-hour access removal. The starter obligations use policy-specific cutoffs. FileGRC applies a 30-day deadline when a custom event obligation omits one, so every generated action can become overdue.

`planObligations` is the shared calculation used by the dashboard, obligation board, HTTP API, and `filegrc obligations` CLI command. `createObligationEvent` is the shared write path used by the UI, API, and `filegrc trigger`. Calendar completion uses one validated mutation to create the dated operating record and append it to the obligation's `completionResourceIds`; the obligation board, API, and `filegrc complete` use that same transaction. `filegrc complete --scaffold` and `complete-action --scaffold` select the model-defined completion type, prefill the occurrence, scope, actors, review candidates, dates, and current target revision, and keep missing actual facts visible. The planner does not write derived occurrence records for calendar schedules.

## Git metadata

The engine derives the following for each record:

- First commit and first committed timestamp
- Latest commit and latest committed timestamp
- Commit authors
- Commit messages
- Diffs and prior versions
- Current uncommitted state

These are presentation fields, not data fields. Operational dates remain explicit because a commit timestamp does not say when an incident occurred, a review was approved, or a test completed.

The engine follows file renames when possible. A resource ID remains the durable identity if a path changes.

Domain CRUD operations write files atomically and do not create commits. Record and Markdown updates use content revisions, so a stale browser cannot overwrite a newer filesystem change. Deleting a draft also deletes authored Markdown that no other resource references. The trunk-mode browser wraps those domain writes in the authoritative-branch transaction described above. Manual-mode browser, CLI, and agent writes stay local until the user or agent manages Git.

## Program readiness

Program Readiness answers whether management can begin a candidate Type 2 period. It has no audit ID or CPA firm requirement. The stages are:

1. Define scope.
2. Review Policies, program Documents, and Training on the Policies page; define the Data Retention Schedule document and rows on its page; and independently approve each governed revision.
3. Implement Controls and approved governed-content requirements, complete authoritative evidence sources, configure Obligations, verify those sources against the approved Data Retention Schedule, activate unchanged approved Documents and Training with separate dates and revision bindings, and activate Policies at the cutover.
4. Operate the program.

Policy approval records management's approval of the requirements and exact content. It does not assert that linked Controls are implemented, and an approved Policy may remain inactive while implementation finishes. FileGRC does not infer technical implementation from policy prose. Configuration facts belong in Controls, Components, Systems, Obligations, and Evidence.

The Evidence Ready gate requires an assurance goal, selected Systems, reviewed criteria and service commitments, active and effective required Policies, separately approved and activated required program Documents and Training, implemented Controls, complete authoritative evidence sources, and enabled Obligations. Step 2 checks owners, independent approvers, approval dates, intended values, and approved content revisions. Step 3 separately checks linked Control implementation, Training assignment Obligations, the active Person who performed activation, activation dates, effective dates, and activation revisions. `workflowScope` assigns each Document to the program path or one engagement; Document kind names no longer decide that lifecycle. Every selected Control family must point to active authoritative Components with the required evidence roles, current evidence access owners, and repeatable retrieval instructions in Record Markdown. These checks are part of Control implementation in `assessProgramReadiness`. The Step 3 browser overview shows program Document, Training, and Policy activation assessments beside the source-family results, and the CLI and HTTP API expose the same data. Step 4 begins operation and evidence collection only after the program gate. Engagement-scoped Audit Documents remain in Step 5 and are checked by Audit Readiness instead of the program gate.

Scheduled operating records use `scheduledFor` separately from their actual completion date or timestamp. Completed reviews, assessments, scans, tests, and exercises must name the model-defined actors, result, evidence, review, and coverage fields. Validation rejects missing completion proof, terminal-only fields on unfinished work, and completion or review dates in the wrong order. Each Vendor Review covers one Vendor so its decision, evidence, coverage, and follow-up remain unambiguous.

The renderer adds Audit as the fifth and final lifecycle stage. That stage covers the CPA firm, formal period, FileGRC Evidence, Evidence Artifacts, fieldwork, evidence packet, and report. Criteria remain part of Program scope because management must decide what applies before adopting policies.

The Program keeps management’s `candidateCoverage`: `{ "kind": "as-of", "on": "YYYY-MM-DD" }` for a Type 1 target or `{ "kind": "range", "startsOn": "YYYY-MM-DD", "endsOn": "YYYY-MM-DD" }` for a Type 2 target. An Audit record keeps the separate CPA-agreed date or period. Candidate coverage does not establish the report period.

## Audit evidence

Auditors commonly receive screenshots of rendered GRC pages for the audit period. The engine therefore provides a stable evidence view for every list and detail page.

An evidence snapshot records:

- The rendered route and filters
- The audit and evidence period
- The exact Git commit
- The capture timestamp and method
- The source resource IDs
- The screenshot or fixed export

The engine can prepare deterministic evidence views and metadata without a browser dependency. A user or approved capture tool may create the screenshot. The evidence record and image are committed together.

The evidence-packet engine supports a Type 1 as-of date and a Type 2 period. It selects records explicitly related to the engagement, its scope, systems, controls, criteria, policies, dependencies, and evidence, so an unrelated dated record is not disclosed just because it falls in the date range. Type 2 adds recurring obligation coverage, Policy Event workflows, complete populations, and samples. Delivery-ready checks cover management's work and packet integrity. They do not claim that the engagement team found the evidence sufficient or appropriate.

Packet output is derived under `.filegrc/evidence-packets/`. It contains an auditor-oriented HTML index, a machine-readable manifest, a control matrix, source-system index, external-evidence delivery index, evidence index, Type 2 population index, raw JSON source records, governed Markdown, fixed local attachments, committed historical versions, and per-file SHA-256 checksums. External references are listed but never fetched and keep the packet in review-required state. The packet records the source revision and whether the worktree was clean, so incomplete or uncommitted output is visibly marked as a draft.

The model registry owns the four management-document definitions, ten standard population kinds, and authoritative source-Component guidance used by every interface. `prepareAuditWorkspace` creates engagement-specific documents from the local starter templates. For Type 2, it also creates missing population records, maps starter Controls by code, and selects a source Component when exactly one cataloged Component has the required evidence role. It does not approve or complete the resulting records. `assessAuditPreparation` begins with Program Readiness, then checks the CPA engagement, firm-agreed period, fieldwork records, and auditor-owned steps. It provides the same scoped checklist to the renderer, CLI, static build, and packet readiness checks.

Each `audit-population` records management’s reconciliation state for one complete population. The population and its linked `population-export` Evidence Artifact must name the same cataloged source Component. The Evidence Artifact records the exact query or report parameters, timezone, generation timestamp, record count, and completeness and accuracy validation. Split populations when source Components or queries differ. A zero-event population still needs a fixed source export and query. A population linked to an in-scope Control cannot be dismissed as not applicable.

`assessAuditPreparation`, `prepareEvidencePacket`, `generateEvidencePacket`, and `writeEvidencePacket` are shared by the audit page, HTTP API, CLI, and static state. UI and headless callers therefore receive the same management checklist, selected records, and coverage gaps. Packet generation waits for in-flight workspace writes and blocks new ones until its source snapshot is copied and checked.

People who do not have repository access may acknowledge policies, training, or tasks with a signed PDF or image. The corresponding attestation records the signer, signing date, acknowledgement statement, exact content revisions, and evidence file. Repository collaborators may use a reviewed Git commit as an attestation when the workflow permits it.

Training material is canonical Markdown. A reusable `training` record defines its audience and assignment trigger. An Obligation defines recurring or event-driven assignments. One `attestation` per assigned person records completion, the exact training revision, and any signed evidence.

## Rendering

The homepage includes a program progress tracker and an Evidence Collection Running milestone. Its five-step path is Define Scope, Approve Policies, Implement Controls, Operate the Program, and Audit. Each step links to its overview page rather than a separate readiness checklist. Continue opens the first step page with unfinished work. Page completion comes from source-record state, explicit reviewed decisions, current collection confirmations, and the shared readiness calculation. Program Readiness checks whether Control implementation includes complete authoritative evidence sources before management begins reliable evidence collection. Audit remains last, though the Audit area stays available when a customer deadline needs early CPA input. Validation and Git status remain visible in the top bar.

The sidebar groups records by their job:

- Define Scope: people and the oversight team, criteria, commitments, material vendors, and in-scope systems, including evidence roles, access owners, and retrieval instructions for Systems that produce Control evidence
- Approve Policies: independent approval of Policies, program Documents, Training, and the Data Retention Schedule document and structured rows, without requiring implementation or activation
- Implement Controls: the starter control set, authoritative evidence source mappings and readiness, retention implementation coverage, implementation fields, enabled Obligations, complementary customer or subservice controls, operation-tracking status, and the Policy activation cutover
- Operate the Program: risk assessments and risks, the Work Queue, Evidence Artifacts, data requests, asset inventory, vendor reviews, governance, access, security, resilience, training, confirmed findings, and exceptions
- Audit: engagements and requests, populations, tests, FileGRC Evidence and Evidence Artifact review, packet preparation, fieldwork, and reports

Resource types are nested only when the extra grouping adds meaning. Organization settings remain anchored at the bottom.

The Controls page explains what the generated workspace already supplies and what management must tailor before a planned Control becomes implemented. Its operation-tracking column distinguishes Controls linked to recurring or event work in FileGRC from Controls supported by Evidence Artifacts, and it always shows authoritative evidence-source mappings. A Control owner records implementation without a separate per-Control approval, so that status change raises readiness immediately. The Step 2 overview links to separate Policies and Data Retention Schedule pages. The Policies page combines Policies, program Documents, and Training for individual content approval. The Data Retention Schedule page presents the governed schedule document, derived coverage gaps, structured rows, and one Git-bound schedule review whose collection revision includes the document Markdown and rows. Step 3 links, in order, to Controls, Complementary Controls, Evidence Sources, and Obligations. Evidence Sources is a derived coverage page whose fixes remain in canonical Control and Component records, and Step 3 retains derived checks that implemented sources follow the approved schedule. The Finish Step 3 row shows the next blocker, reveals one Git-bound Control collection review when implementation is ready, then reveals one Activation box as management's final cutover. Its review dialog selects eligible approved Policies, program Documents, and Training by default and applies the selection in one atomic batch. Unavailable records and readiness gaps remain visible in the content disclosure. Policy gaps remain disclosed, and Document and Training prerequisites and exact approval revisions still gate activation. Browser, HTTP API, and CLI use the same domain operations and readiness calculations.

Evidence Artifacts belong in Step 4 because management should create one only when a real export, report, screenshot, signed file, or approved external reference exists. The standard page creates and filters these records. Users select the source Component, link Controls and source operating records, attach or reference the result, record collection facts, and obtain verification before audit use. Risk, governance, vendor review, training and acknowledgement, vulnerability testing, backup and recovery testing, exception, and finding evidence stays on the Step 4 operating records. Fixed artifacts remain behind Evidence Artifact records and are linked from those operating records.

Step 5 reviews both evidence paths for the formal audit date or period. It also completes, independently approves, and separately activates engagement terms and management Documents through an Audit-scoped activation operation. An approved or active engagement Document belongs to exactly one Audit and cannot govern reusable Policy or Obligation work. Approval actors, dates, and revisions become immutable after approval; activation actors, dates, effective dates, and revisions become immutable after activation. A changed decision returns the Document to draft or approved for a new lifecycle event.

FileGRC Evidence is the set of dated Step 4 operating records, their Markdown, and Git history. Evidence Artifacts are verified `evidence` records, fixed attachments, and approved external references from authoritative Components. Audit Readiness reports coverage for both. The packet includes matching FileGRC records, Evidence Artifacts, Control links, delivery indexes, historical revisions, and checksums. Model v5 packets also include `document-lifecycle-index.csv`, which lists each governed engagement Document's Audit role, status, owners, approvers, activators, event dates, effective date, and exact approval and activation content revisions.

Each of the five lifecycle steps has its own overview route. Clicking a step label opens that page, while its separate chevron expands or collapses the step in place. Nested subgroup rows toggle their drawers and do not have separate overview pages. Every step links its records or working pages in order and derives completion from the active model, source records, policy content, and Git state. No page stores a manual completion flag. Step 3 also shows the derived evidence-source readiness results. Step 4 is an operating board. It puts compact Policy Event triggers above the Work Queue. Each trigger shows every resulting task, owner, due window, and required proof in a tooltip, then creates the event and all linked Work Queue tasks atomically. Other open Action Items also appear in Work Queue. Step 4 progress comes from period state and the Work Queue, including named blocked work.

Findings are the global register for confirmed gaps that need their own owner, due date, remediation state, or verified closure. The review, test, assessment, incident, meeting, or audit record keeps the report and observations in Markdown. A Finding points back to that source through `sourceResourceId`; the source does not maintain a reverse list. Straightforward remediation stays on the Finding. Create an Action Item only when part of the follow-up needs a separate assignee, deadline, and completion proof. Action Items point to their source and appear in Work Queue, but do not need a separate sidebar destination.

Third-party software commonly needs both a `system` and a `vendor`. The application is the System because it operates controls and produces evidence. The provider is the Vendor because contracts, due diligence, and supplier risk belong to the relationship. `system.vendorId` connects them, and evidence names the System as its source.

For enabled Obligations whose governing Policies, required program Documents, and Training are active and effective and that have an implemented linked Control, the dashboard derives calendar occurrences from the reviewed recurrence rule and its proven original operating context. Later governed-content activation does not restart an existing calendar. Exact committed occurrences retain their original windows and populations, and unrecorded overdue work retains its original deadline. A compatible keep-open successor preserves that clock; a changed cadence applies prospectively while prior unfinished work remains due. New duties keep their own initial activation boundary. Current content readiness, material-change assessment and event work remain separate gates, so an old completed snapshot never proves that later-added scope was reviewed. The scheduling continuity repair requires FileGRC 0.22.2 for new inherited-window writes. Upgrade and restart every reader before those writes; older readers reject such newly saved windows instead of granting operating authority. Existing records and model versions require no migration. Explicit operational due dates take precedence. Each completed occurrence remains a separate operating record with its own evidence. Starter Obligations can be enabled during implementation but remain dormant until activation.

Each resource type gets a responsive list page with search and filters, plus a detail page that combines the current record, linked resources, Markdown, and Git history. Progressive disclosure keeps orientation separate from execution: a stage hero states one outcome, each page card states one purpose, and detailed checks appear only in the current record, action, confirmation, or guide. A list row shows that record’s actionable issue and links to the best place to resolve it. Collection-level To-do panels do not repeat those row actions. For model-defined collections where FileGRC cannot infer that management reviewed the complete or empty set, the page shows one Scope Confirmation with type-specific review criteria, conclusion, reviewer, date, scope revision, and calculated collection revision. Later operating changes do not reopen setup confirmation. The Data Retention Schedule keeps its exact content approval. List-page guides show Instructions, Use, Policy Basis, and any resource-specific review criteria. The type-specific CLI guide returns the same text and adds timing, fields, relationships, paths, Markdown slots, and collection review state. When the workspace contains the referenced policies, documents, or recurring obligations, the renderer links to those current records and schedules. The dashboard reports data validity, Program Readiness, evidence collection, and Audit Readiness separately, so a valid starter schema is not presented as an operating program or active engagement.

The local app generates guided fields and relationship pickers from the model, with advanced JSON available for optional fields and extensions. Global and list search include authored Markdown. Static builds provide the same browsing, search, and filter flows without write actions.

New generated workspaces include `data/renderer.json` with `showOnboarding` set to `true` and trunk settings for `main` and `origin`. The local renderer explains the file and Git model, the program path, policy obligations, and Policy Events before covering report types and the final audit stage. The setup step collects the initial service boundary, owner, business criticality, highest data classification, internet exposure, and optional Type 1 or Type 2 management goal. It creates or updates one system, adds that system and the goal to the workspace, and sets `showOnboarding` to `false`. It does not select frameworks, requirements, or controls, link every control to the service, create evidence, or create an audit. The headless `setup --preview` command reports the same planned writes without saving, and `setup --summary --json` returns compact agent output. The final browser screen opens the Step 1 overview so management can add the real reviewers and operators, finish the oversight team, and confirm the criteria, commitments, vendors, and systems before approving policies. Skipping also sets the flag to `false`. In trunk mode, browser onboarding validates, commits, and pushes its related writes together. Headless setup remains a normal CLI mutation and leaves Git to the user or agent.

Onboarding never runs in a read-only build or a trunk-mode checkout that cannot synchronize safely. It can be restarted from Repository, or bypassed entirely by editing the same data files through an agent or other tooling. Repositories created before the renderer settings record remain valid and do not start onboarding automatically.

The static build is read-only. Search and filtering run in the browser against a generated index. CRUD is available only from the local server.

Audit pages also show:

- Scope, criteria, period, and report opinion
- The management assertion and system description
- Controls and applicable criteria
- Management and service-auditor test procedures
- Samples, results, exceptions, and management responses
- Controls not exercised or tested during the period and the reason
- Complementary user-entity and subservice-organization controls
- Subservice organizations and the method used to include or exclude them

## Guided SOC 2 workflow architecture

The product starts with every known piece of work already represented. A new user does not need to read a policy, infer a record type, and invent a checklist before FileGRC can tell them what to do.

Represent work in three forms:

- Source records hold organization facts and reviewed decisions.
- Assigned-work records hold real commitments with an owner, deadline, and completion proof, such as an Action Item, Audit Request, or reusable Obligation.
- Derived checklist items explain what is missing, blocked, scheduled, or next. They are calculated and never become a second source of truth.

Starter source records may be incomplete prompts, and starter Obligations may remain proposals, but they must stay in a non-final state and must not assert organization-specific facts. Do not create an Action Item, Audit Request, or other assignment until its real owner, deadline or due rule, and completion expectation are known. The engine derives checklist items, finalization checks, period coverage, and next actions from the source records, assigned work, model, policy content, and Git history.

A Work Item is the common read model used by queues and search. It may project an assigned-work record, a derived obligation occurrence, or a dated source-record deadline. It has a deterministic key derived from its source, subject, and due window so every interface can refer to the same item. It is never another stored record type.

Assigned work may be canceled or superseded only with an actor, date, and reason. Preserve its history and assess the effect on policy, control, and period coverage. Cancellation removes work from the active queue only after the shared assessment accepts the disposition.

The same derived workflow contract must drive the browser, HTTP API, CLI, direct-file guidance, and agent guidance. A source file does not need to repeat generic audit-readiness instructions. `guide`, `scaffold`, `get`, list and search results, mutation responses, program readiness, audit readiness, and the browser should expose the same calculation. Persist a task only when it is an authoritative assigned record, such as an Action Item or Audit Request.

### Shared workflow contract

Add one model-driven assessment kernel. Record finalization, Program Readiness, Period Health, Audit Readiness, delivery readiness, and closure must be named assessments over the same facts and rules, not separate implementations. Its result returns:

- Separate assessment results for structural validity, program configuration, Evidence Readiness, period health, audit readiness, delivery readiness, and audit closure. Do not collapse them into one green or red lifecycle state.
- Required, conditional, and optional work for the current record and program stage
- Explicit applicability decisions, including reviewed `not-applicable` outcomes with reason, reviewer, and date
- Blocking dependencies in a useful order, including every record and relationship needed to resolve the block
- Derived checklist items with `blocked`, `ready`, `scheduled`, `waiting-external`, `not-applicable`, `overdue`, and `complete` states
- `blocked` only when named prerequisite records prevent the item from proceeding; immediately actionable creation, editing, review, and management decisions use `ready` even when they prevent an assessment from passing
- Fields, Markdown, relationships, actors, dates, evidence, and independent review still needed to finalize a record
- A stable next action, suggested command or route, candidate relationships, and machine-readable error codes and field paths
- A compact machine-readable context for each recommended action that names existing connected records, the work phase and unmet checks, and whether to inspect before creating; linked records alone do not prove operation
- A mutation preview that shows validation, readiness, due-work, period-continuity, and created-record changes before a write
- A `workflowDelta` after every write so a browser or agent can continue without calculating the next step again
- A versioned result-envelope contract that can evolve independently of the data model
- The input scope, explicit evaluation date or timestamp, timezone, date or period, model version, contract version, and Git revision needed to reproduce the result

The kernel is one public contract over small evaluators owned by the model, resource lifecycle, obligation planner, period coverage, and audit workflow. Each evaluator emits normalized findings with a stable code, subject references, state, severity, dependencies, and resolution actions. One aggregator orders and summarizes them for every interface. Do not build one large function or copy a rule into several readiness commands.

Do not add a UI-only dismiss or completion control for a derived finding. Resolve it by changing its source facts, recording a reviewed applicability decision, accepting an explicit Exception where policy allows one, or completing authoritative assigned work.

Replace manual page-completion flags with derived completion. Global search, resource lists, and `get` include assessment state and derived blockers without writing duplicate TODO files. Resource rows carry record-specific work. Model-defined Collection Reviews preserve the management fact that a complete or empty setup collection was checked and the exact revision reviewed. Later operating work does not rewrite that fact; Data Retention Schedule approval remains bound to current content. Applicability batch flows preserve per-record decisions. Derive batch progress from saved source decisions rather than storing a parallel session checklist.

Add scaffold and preview support for multi-record operations, obligation completions, and Policy Events. A suggested next action must describe the full ordered dependency bundle. For example, adding a reviewer to the oversight team may require a Person, a planned Appointment, and Team membership rather than one partial update.

Rank next actions consistently: expired and overdue work first, then work that threatens an active period or external deadline, blocking prerequisites, ready assigned work, and future scheduled work. Show one recommended next action by default and keep the complete backlog available. Explain the rule that placed an item first.

Apply one presentation pattern everywhere:

- A stage overview shows its named assessment, blocking prerequisites, recommended next action, and complete checklist.
- A list page shows expected coverage, missing or conditional records, reviewed zero or not-applicable decisions, externally managed coverage, and the create or batch action.
- A detail and edit page shows the record's finalization checks, downstream effect, and allowed next transitions.
- An empty page explains whether records are required, conditional, externally managed, or reviewed as zero. It never stops at a record count.
- CLI, HTTP, static, and agent output expose the same information at an appropriate level of detail.

Browser and HTTP mutations must reach parity with CLI operations, including Action Item completion, Policy Event completion, evidence attachment and removal, and every future atomic transition. The CLI and HTTP API should return the same stable JSON result. Generated `AGENTS.md`, collection guidance, model documentation, CLI help, and browser copy need contract tests against the active model so field names and commands cannot drift.

Domain transition commands create their source change, Policy Event, and assigned Action Items in one atomic mutation. A direct file edit cannot provide that transaction. After a file edit, `validate`, `get`, and the shared assessments must identify the incomplete transition and return the same proposed bundle. A `reconcile --preview` path shows the missing records. `reconcile --apply` requires explicit event facts and confirmation before it creates them. When a candidate is a false positive, `reconcile --dismiss` records the reviewer, review date, rationale, and exact transition fingerprint in an immutable Reconciliation Dismissal. Only that fingerprint is suppressed, so a later source change requires a new review. FileGRC must never infer that a real-world event occurred merely because two field values differ. Static output exposes the same assessment and recovery instructions without write actions.

### Starter work and governance

Create one starter Appointment record for every model-defined authority role. Start Policy Owner active and keep the other records planned:

- Policy Owner
- Independent Policy Reviewer

Treat Policy Owner and Independent Policy Reviewer as the core Appointments required by the starter control design. SOC 2 does not prescribe these or any other job titles. The Policy Owner coordinates incident, recovery, executive, communications, audit, insurance, privacy, and legal input unless the company delegates a function. FileGRC does not require in-house counsel, a standing legal retainer, or separate role records merely because a plan names a function. Let users create custom Appointments for real delegations. One Person may hold several compatible Appointments. Enforce separation only where the workflow requires independent challenge, approval, collection, or verification.

Allow an Appointment to remain `planned` without a holder. Require the holder, effective dates, authority scope, and any required independence before it becomes active. Keep the person's actual job title separate from appointed authority. Do not create placeholder Person records for unfilled slots.

Add a guided external-reviewer bundle for any organization without a suitable internal reviewer. It creates the minimum external reviewer identity, Appointment, oversight-chair assignment, Team membership, and independent approval path. The reviewer record should collect only the data needed for the program. Do not infer company size from the number of Person records in FileGRC.

Create first-class initial work for:

- Selecting the assurance goal and candidate dates
- Reviewing the service boundary and all relevant system components, infrastructure, software, people, procedures, data, locations, vendors, and dependencies
- Deciding whether Security alone applies or whether Availability, Confidentiality, Processing Integrity, or Privacy applies based on service commitments and system requirements
- Reviewing all criteria rather than treating every starter requirement as accepted
- Reviewing the full starter control catalog rather than treating all planned controls as selected
- Recording legal, contractual, privacy, regulatory, and security duties as Framework, Requirement, or Commitment records, then mapping each applicable duty to an owner and controls
- Deciding whether commitments, subservice organizations, complementary user-entity controls, and complementary subservice-organization controls exist
- Completing the initial risk assessment and recording resulting risks, treatments, and control changes
- Reviewing the model-required source-family coverage for the selected scope and controls
- Assigning every policy, control, obligation, system, source family, and governed document to a real accountable party

Commitment and complementary-control records need a planned state, or the workflow needs a reviewed applicability decision on an existing source record, so starter prompts do not assert organization-specific facts. Do not add a generic decision record unless several workflows prove that the existing resource types cannot retain the decision cleanly.

Bind each applicability decision to its own material decision inputs. Re-review it when those inputs change. Route other service, System, provider, Policy, and Control changes through affected operating records, impact assessments, or scheduled reviews.

Keep the default Security starter focused on an early-stage program designed to support a SOC 2 examination for a founder-led technical team: one required Information Security Policy, one combined Security Incident and Recovery Plan, one focused Data Retention Schedule, and one Security Awareness Training record. Readiness still depends on scoped, implemented Controls and sufficient operating Evidence. Do not generate employment, anti-bribery, Privacy, Confidentiality, Availability, Processing Integrity, or other broader GRC records until management deliberately adds that scope. Existing workspaces keep their established records and receive review proposals instead of silent rewrites.

Draft policies and governed documents must not receive a factual `effectiveOn` date before approval. Use no effective date while draft, or model a clearly named proposed date. Warn when a proposed date has passed and never advise users to backdate adoption. Approval must bind the exact Markdown revision, use a reviewer separate from the owner, and move changed approved content back through review. A Policy says what the company commits to do by the date it takes effect. Approval means the company accepts those commitments. It does not prove the work is done. Controls and operating records describe how the company meets them and provide the proof.

### Authoritative systems and external recordkeeping

Model authoritative recordkeeping once at the model-owned source-family and scoped-System level, then roll it up into controls, operating domains, program stages, and audits. Do not ask for the same source-of-record decision on every page, control, or obligation.

Derive applicable source families from selected controls, policies, systems, and audit scope. Families may cover workforce, access, changes, incidents, vulnerabilities, assets, vendors, training, backups, monitoring, findings, or exceptions. Require coverage only for applicable families. Each applicable family uses FileGRC records, an external authoritative System, or a reviewed not-applicable decision. An external path must name:

- The authoritative System
- The exact scope it covers and any excluded population
- The people who can retrieve records
- Retrieval instructions in Record Markdown
- Collection cadence and retention
- Reconciliation method
- Valid-from and valid-through dates
- A reviewed reason when the domain does not apply

An empty FileGRC collection must not look complete when the facts live elsewhere. The derived workflow should direct the user to the selected system and require period reconciliation.

Before a candidate Type 2 period begins, require a real evidence-retrieval dry run for every distinct retrieval method used by the selected source families. One dry run may cover several families only when the authoritative System, query or procedure, access path, and retained artifact are the same. Preserve a sample export or report, collection facts, access confirmation, covered families, and verification result. Mark it as a pre-period readiness test so it cannot satisfy audit-period control operation.

Track source-system and evidence-mapping history. A control may change systems, queries, access owners, or retrieval steps during a period, so current mappings alone cannot prove continuous coverage.

### Policies, controls, and training

The Policy activation assessment has four states: Approved, implementation pending; Ready to activate; Active with implementation gaps; and Active and operating. Before activation it reports planned or partial Controls, missing Components or evidence sources, missing schedules, and unresolved Exceptions. The user may still activate with a documented gap or approved Exception. The warning must remain visible, and Evidence Readiness must remain incomplete while required implementation is missing.

The policy activation flow creates or resolves:

- Owner and independent reviewer appointments
- Exact revision approval
- Effective date and activation cutover
- Related governed-document approvals
- Required training and acknowledgement assignments
- Recurring obligations and Policy Events
- Material-change and annual-review work

Distinguish whether an Obligation is configured from whether it is proposed, blocked, running, due, overdue, paused, or retired. A source record marked `active` must not imply that work runs while its policy and controls remain incomplete.

Add a control implementation flow for each selected control. It should require owner, in-scope systems, requirement mappings, actual procedure, operation mode and frequency, evidence-source families, authoritative systems, retrieval dry runs, initial applicability decision, implementation date, and Work Queue schedules. A not-applicable control needs a reason, approver, decision date, and a clear statement of the resulting criteria-coverage effect.

Bind a control procedure to an effective Git revision. A material procedure change during a Type 2 period needs a dated change decision, re-review, new effective revision, and a period-impact assessment.

Training content needs the same governed revision lifecycle. Active training should name its effective revision. Each completion or signed attestation must bind the exact revision assigned to that person.

### Operating work and atomic transitions

Define one derived Work Item projection with source type and ID, title, owner, due or scheduled date, state, blocking reason, scope, required completion profile, and next action. Project all open Action Items, Audit Requests, risks, vulnerabilities, exceptions, findings, expiring access, service accounts, vendor artifacts, contracts, insurance, penetration tests, certifications, and other dated work into that shape. The Work Queue, CLI, API, agent output, and search consume the same projection rather than maintaining type-specific queue logic.

Recurring obligations that apply per person, Vendor, System, or other scope item stay as one rolled-up Work Item when the owner, window, population rule, and reconciliation conclusion are shared. The activity profile defines the eligibility rule and evaluation date. Retain the scope revision or population evidence needed to reconstruct the expected members, then reconcile each member to its operating record, approved Exception, or reviewed non-applicability decision. Split the work only when a member needs a separate owner, deadline, conclusion, or follow-up lifecycle.

Add first-class scheduled or event work for:

- High and critical risk treatment and review
- Policy and governed-document material change and reapproval
- Emergency-change post-review
- Exception expiry and compensating-control review
- Vulnerability remediation deadlines by confirmed severity
- Service-account review, expiry, and non-expiring justification
- Asset disposal
- Data-retention disposal
- Vendor renewal, termination, reassessment, and assurance-report expiry
- Commitment and system-requirement change
- Finding remediation and verified closure
- Lost devices and personal-device approval
- Business continuity or disaster recovery activation

Use atomic transition workflows when changing a source record should trigger policy work. Cover workforce start, role change, departure, vendor activation or termination, vendor access, material system change, material data-use change, incident closure, high-risk departure, policy revision, emergency change, exception expiry, service-account creation or expiry, vulnerability confirmation or overdue status, asset disposal, and continuity activation.

Use one departure flow with a risk flag and conditional steps rather than separate normal and high-risk events that can be missed or duplicated. A direct file edit, CLI command, API write, or browser form must receive the same required-transition result. Do not block a truthful late or emergency update. Domain mutations create the required event and actions atomically. Direct file edits leave the transition visibly unfinished with an exact reconciliation action.

Several recurring activities currently accept an Evidence record as the completion itself. Define model-owned completion profiles for inventory reviews, log reviews, network reviews, continuity reviews, performance reviews, personal-device approvals, and security scans. Each profile must select an existing operating record type that captures performer, scope, method, result, exceptions, review, completion time, follow-up, and supporting Evidence. When an external system owns the activity facts, support a structured external-activity reference and reconciliation instead of forcing a duplicate local record. Add a generic control-activity resource only if repeated implementation shows that no specific record type can represent a stable shared workflow.

Add missing model facts:

- Risk treatment target and next review dates
- Vulnerability confirmation, severity-assignment, target-remediation, and severity-change dates and reasons
- Access Grant business need
- Service Account privilege, authentication method, review date, expiry, and non-expiring rationale
- A System finalization profile that checks existing relationships, calculated evidence-source readiness, and required Markdown sections for variable boundary, data, dependency, and recovery detail. Add structured System fields only when validation, filtering, relationships, or readiness calculations need them.
- Requirement applicability reviewer and review date
- Evidence provenance that separates business event time, source generation time, collection time, verification time, and first Git entry time

Support a reviewed zero-population conclusion for organizations with no employees, vendors, incidents, vulnerabilities, or another applicable population. Do not require fictional records. Preserve source evidence that supports the zero count.

### Period health and change control

Extend the shared assessment kernel across a date range for policies, controls, procedures, systems, evidence sources, Appointments, obligations, and scoped populations. Program Readiness is the current-state assessment. Period Health applies the same rules across a candidate or formal Type 2 period and reports mid-period changes, pauses, owner gaps, missing occurrences, and source changes.

Once evidence collection begins, a mutation that reduces readiness should preview the period impact. Allow the truthful change, then mark the affected period at risk and require the applicable material-change, exception, incident, or remediation flow. Never silently preserve a green state after a control, source, policy, or accountable role stops being ready.

Add milestone-aware CI checks backed by the same assessment kernel. Structural `validate` should continue to allow honest drafts. A workspace that declares Evidence Ready or starts a candidate period should also run a stage check that fails on readiness regressions, overdue work, or period gaps.

Check contemporaneity without rewriting history. Compare explicit business dates with the first Git commit and flag late-entered events, retroactive approvals, and evidence created after the fact. Preserve a management explanation. Check whether available Git history spans the candidate or audit period, including shallow, replaced, or newly initialized history.

Keep overlapping services, audit scopes, and periods isolated. A completion, evidence record, or population must not satisfy unrelated controls or engagements merely because its date falls inside both periods.

### Audit engagement and fieldwork

Create an engagement wizard only after a real CPA engagement exists, or earlier when a customer deadline requires coordination. Force management to confirm or intentionally carry forward:

- Type 1 or Type 2
- Firm-agreed date or period
- Included services, systems, locations, and data
- Trust Services Categories and criteria
- Controls and commitments
- Subservice organizations and inclusive or carve-out method
- Complementary user-entity and subservice-organization controls
- Management owners and authorized signatories
- Auditor and engagement contact
- Management deadlines and auditor-owned steps

Initialize scope from the current workspace, show the diff, and require a reviewed decision. An audit with no selected controls must not produce a reassuring empty evidence result.

Run a period-feasibility check before fieldwork. Compare the formal period with the candidate-ready date, Git history, policy and control effective dates, source-system coverage, and available external history. Permit a retrospective period only when the source history supports it, and show every gap when it does not.

Derive expected evidence from each control's operation pattern and frequency. One dated operating record per control is not enough when the control operates per event, daily, monthly, quarterly, or continuously. Show expected occurrences, configuration snapshots, population coverage, samples, and missing intervals.

Require zero-event population proof during Period Health, not only after the period ends. Cover workforce changes, incidents, vendors, vulnerabilities, access, changes, and every other selected event family.

Build first-class subservice assurance work for assurance-report coverage dates, bridge letters, current vendor review, report exceptions, complementary subservice controls, complementary user-entity controls, and the inclusive or carve-out conclusion.

Support an external-authority path on Audit Requests when the CPA firm's portal is authoritative. Reuse the normal Audit Request lifecycle and external-reference pattern. FileGRC should retain the request reference, owner, due date, response revision, delivery evidence, status, and reconciliation without duplicating confidential portal contents.

Audit readiness must include open Audit Requests and Findings before an audit can become complete. Management representation and assertion documents must require signers with active authority Appointments. Record the CPA firm's engagement terms and management's acknowledgement while keeping the firm's professional judgments outside FileGRC.

Before report issue, require a subsequent-events and significant-changes review for the period between the Type 2 period end or Type 1 date and the report date. Reconfirm incidents, changes, findings, subservice coverage, management representations, and system-description disclosures.

### Delivery, closure, and the next cycle

The packet-delivery approval flow records:

- Classification and least-disclosure review
- Redaction decision
- Approved recipient and delivery system
- Exact packet revision and checksum manifest
- Authorized management approval
- Delivery date and receipt

Generating a packet is preparation, not delivery. A delivery-ready packet should remain separate from a delivered packet.

Audit lifecycle findings guide each transition through planning, fieldwork, report draft, issue, delivery, and closure. A completed audit links the issued report, records the auditor's opinion and report date, resolves or accepts open requests and findings, records retention and distribution, and includes an explicit carry-forward action list, including an empty list when no next-period work remains. Modified opinions and final findings use management responses, remediation, customer communication, and next-period carryover. After report issue, track authorized distribution, retention, approved bridge letters, customer requests, and report expiry.

Audit closure should require resolved or accepted requests and findings, final management documents, issued report details, delivery record, retention decision, and carry-forward work. Then create or propose the next candidate period and audit cycle, reconfirm scope and Trust Services Categories, renew policy and vendor evidence, and preserve the completed report's exact coverage.

Add a Type 1 to Type 2 transition that carries forward approved scope and control design, starts the operating period after the as-of date, and detects later changes rather than rebuilding the program.

Do not require a separate Commitment for every supporting System. Support service-level commitments and system requirements, then require an explicit reviewed decision when a supporting System has no separate customer commitment.

### Model and release boundary

The guided workflow first shipped in model v3. Model v4 separated Workspace identity, Program scope, bounded Systems, operational Components, Vendors, Assets, and Evidence Artifacts. Model v5 separated governed Document approval from activation and assigned Documents to program or engagement workflow scope. Model v6 applied the same approval and activation split to Training and made Obligations the only source for assignment timing. Model v7 gave issued legacy engagement Documents the neutral `historical` basis, returned legacy Training to approved until a current activation is recorded, and kept migration mechanics out of compliance entities. Model v8 added structured retention decisions, reviewed Requirement Mappings, supplemental Commitment tracing, and review invalidation when their source facts change. Model v9 added reviewed Obligation rules, rolled-up occurrence reconciliation, and Git-bound temporal Collection Reviews. Model v10 replaced separate primary and alternate Reporting Routes with one revisioned Reporting Channel Set per Program and purpose. Model v11 is current. It lets owners record Control implementation directly and uses one Collection Review to finish setup before activation. Later oversight follows affected Controls and scheduled reviews. Governed-content approvals remain independent.

The v2-to-v3 migration must provide preview and explicit apply modes. Classify every proposed change as automatic, review required, or unsupported. Preserve source facts and historical records. Never invent an approval, Appointment holder, applicability decision, evidence-source conclusion, control operation, event, or historical date.

The migration should:

- Add only facts that are mechanically derivable from existing records
- Keep migration mechanics, model versions, and FileGRC guidance in the preview, result, and Git history. Generated resource descriptions, rationales, summaries, purpose, boundary, and Markdown must state only compliance facts.
- Leave new decisions unreviewed and expose them through derived checklist items
- Preserve questionable draft effective dates and other ambiguous facts for human review rather than silently deleting or reinterpreting them
- Convert compatible existing source mappings, obligations, and audit scope without widening their coverage
- Stop reading obsolete manual page-completion state. If it exists in committed source, preview its removal before applying the migration.
- Validate the proposed post-migration workspace with the complete target-model validator before reporting that the migration is ready
- Apply target-model creates and updates in one whole-workspace batch that names the target model and changes `dataModelVersion`
- Produce a reviewable file diff and the same post-migration assessments in browser, CLI, and agent output
- Keep v1-to-v2 migration support separate and deterministic

### Verification plan

Test the roadmap as one contract across domain functions, CLI, HTTP, browser, static output, and direct-file agent guidance:

- Every resource type returns useful guide, scaffold, finalization, and next-action output
- Every starter assertion has a generated-workspace contract test
- Every multi-record workflow has atomicity and stale-revision tests
- Every browser mutation has an equivalent CLI and HTTP path
- Every derived checklist item, Work Item, and assessment state is identical across interfaces
- Every stage has empty, partial, complete, not-applicable, external-system, overdue, and regressed fixtures
- Type 1, Type 2, external-reviewer, no-employee, no-vendor, fully outsourced, multi-service, overlapping-audit, late-entry, shallow-history, and mid-period-change fixtures cover the edge paths
- Packet tests cover subservice reports, bridge letters, zero populations, external audit portals, subsequent events, delivery approval, modified opinions, and next-cycle carryover
- Browser journey tests start from a fresh generated repository and prove that a SOC 2 newcomer can follow only surfaced TODOs to each milestone
- Agent journey tests start with no FileGRC context and reach the same milestones using only structured guide, scaffold, references, mutation preview, write, and verification output

Implement and verify the plan in vertical slices:

1. Assessment foundation. Add the shared assessment kernel, reproducible result envelope, derived checklist items, Work Item projection, mutation preview, and `workflowDelta`. Replace manual page completion. Keep all interfaces on the same read-only calculation.
2. Model v3 and starter migration. Add reviewed applicability facts, core Appointments, custom Appointment support, completion profiles, missing lifecycle fields, starter prompts, and the v2-to-v3 migration. Generate and validate fresh and migrated workspaces.
3. Guided program operation. Add batch flows, policy and control finalization, source-coverage dry runs, atomic domain transitions, direct-file reconciliation, obligation fanout, and complete Work Queue mutations across every interface.
4. Period Health. Apply the assessment kernel across candidate and formal periods, add effective-revision and source-history coverage, detect regressions and contemporaneity gaps, and enforce milestone-aware CI.
5. Audit lifecycle. Add engagement scope diffing, period feasibility, expected-occurrence coverage, populations, subservice assurance, external Audit Requests, subsequent events, delivery approval, closure, Type 1-to-Type 2 transition, and next-cycle carryover.

A slice is complete only when domain, CLI, HTTP, browser, static, generated guidance, migration, and fixture tests agree. Do not defer headless or browser parity to a later cleanup phase.

## Safety

- Resolve and validate all paths against the repository root.
- Reject duplicate IDs and broken references.
- Write to a temporary sibling file, flush it, and rename it into place.
- Bind the editable server to loopback by default. Any network deployment needs authentication in front of it.
- Do not follow external links or download evidence automatically.
- Escape rendered content by default.
- Treat Markdown as untrusted input and allow only a small supported subset.
- Never render raw secrets into generated output.
- Make evidence classification visible before export.

## Versioning contract

Models v1 through v10 are published and frozen. Model v11 is current. It removes per-Control implementation review fields and adds Control Collection Reviews while preserving governed-content approval independence. Compatible additions can update the active model with its starter data, generated docs, and tests. New workspaces receive current starter-library content. Existing workspaces receive exact, reviewable diffs only for unchanged starter defaults, and FileGRC requires explicit acceptance of the named proposal and its exact revision before writing them. Acceptance fails when the proposal changes after review. Customized or adopted Policy content and organization-owned Retention Schedule Items remain untouched. Accepting a starter proposal does not approve governed content, activate it, select a retention period or disposition, or mark a Control implemented. Keep packaged policy-library Markdown byte-identical to the corresponding create-workspace template and enforce that relationship in tests. A change that would make an existing workspace invalid needs a new model version, an explicit preview and apply migration, and agent-discoverable upgrade guidance.

Package versions stay unchanged during normal development and move together when both published packages change. Before 1.0, a release with any breaking published change increments the minor version. A release containing only backward-compatible published changes increments the patch version. A migration path helps users adopt a breaking data-model release, but the release still receives a minor version increment. Publish `filegrc` before `create-filegrc` so the generator can resolve its matching engine release.

Repository protection requires a pull request and the GitHub Actions `clean-install` check on current `main`. It requires no human approval because the sole maintainer cannot approve their own PR. Agent review stays in the PR conversation. PR validation also checks package contents and runs a short compatibility matrix on Node 20, 22, and 24 across Linux and macOS, plus Windows CLI and domain smoke tests. Release tags matching `v*` cannot be updated or deleted. Both release publication and manual Publish dispatch require an existing `vX.Y.Z` tag whose commit is on `main` and whose version matches all package manifests. Manual dispatch must target that tag as its Git ref, for example `gh workflow run publish.yml --ref vX.Y.Z -f tag=vX.Y.Z`. Publish keeps npm OIDC trusted publishing. Inline jobs in Validate and Publish send results and run links to Slack through the `SLACK_WEBHOOK_URL` repository secret. Failure messages mention the channel; successful Publish runs send a message without a mention.

Validation assigns each check to its purpose. PRs run the supported-platform matrix and package-content checks. Main pushes run full Node 24 validation and generated-file checks against the landed commit. Compatibility jobs run unit and development-script tests; generated model documentation and README assets are checked once in the full validation job. Release publishing keeps independent full validation and package inspection at the tagged commit. No passing test result is reused across commits.

## Delivery state

Implemented:

- Versioned model registry and generated model documentation
- npm workspace and both zero-build packages
- Generic policy, plan, acknowledgement, and training Markdown
- Data discovery, schema checks, relationship checks, and path checks
- Git repository state and per-file history
- Overview, list, detail, repository, search, and filter views
- Guided live JSON and Markdown CRUD, safe related-content deletion, stale-write detection, and a read-only static build
- Prompt-driven repository creation, sentence-safe template substitution, registry or local-package dependency resolution, lockfile creation, and Git initialization
- A six-record foundation profile and the default SOC 2 Security starter layer, with optional combined noninteractive service setup
- Full resource fixtures and unit and end-to-end tests using Node.js built-ins
- Browser journey checks and reviewed desktop, mobile, light, and dark screenshots for the main user flows
- SOC 2 Security Common Criteria and Description Criteria references, planned controls, core Appointments, recurring and event obligations, risk defaults, source-family coverage, and classification defaults in newly generated workspaces
- Model v3 with explicit v2-to-v3 migration preview and apply modes
- One shared workflow contract for browser, HTTP, CLI, static, direct-file, and agent use, including named assessments, deterministic Work Items, finalization checks, ranked next actions, mutation previews, and workflow deltas
- Guided applicability review, external independent review, event-risk, direct-file reconciliation, milestone, Period Health, audit transition, delivery, and closure flows
- Browser and HTTP parity for Action Item and Policy Event completion plus evidence attachment and removal

Next:

- Add licensed criteria content and optional trust-category mappings
- Add optional signing of the checksum manifest with an organization-controlled key

## Decisions still open

- Evidence size limits and confidential-evidence policy

### Repository notification contacts

Core exposes `getWorkItems()` over the shared workflow assessment, preserving owner IDs and notification contacts resolved through active People, Teams, and Appointments. Contacts contain Person IDs and optional current Person email addresses, deduplicated and sorted by Person ID. Workflow HTTP and CLI output expose the same contacts. Core does not load or validate repository notification settings or Slack identities. Autopilot stores notification settings and Person-to-Slack links in its database and uses contact Person IDs to resolve Slack destinations.

## FileGRC Autopilot

The product name is FileGRC Autopilot, with Autopilot used for short labels. Its lead is “Run your SOC 2 program automatically.” Machine identifiers, commands, and configuration paths retain their existing names.

Core derives an optional FileGRC Autopilot recommendation after Step 3 implementation and the Control collection review, before approved program content activation. `program-readiness`, `program-path`, the shared workflow, and the renderer expose the same recommendation. It stays outside readiness items and counts, so activation, CI, CLI use, and audit checks work offline and without payment. No tracked setup preference is needed: users may continue directly to the existing cutover, and a setup link never asserts verified delivery.

The persistent renderer entry links to the Autopilot setup guide when no valid connection marker exists. An always-visible Autopilot button sits in a compact explanatory box above the organization area at the bottom of the sidebar and opens setup before signup or the dashboard when a valid `.filegrc/hosted-automation.json` v1 marker exists. Configured repositories omit the page-level hosted offers and connection descriptions. Shared domain logic exposes configured local state through the browser, recommendations, and `filegrc automation`; live status remains unknown. Dashboard links include an optional normalized GitHub origin repository hint, never a raw remote or credential. Invalid and unsupported markers produce warnings without blocking local work. Removing the marker does not disconnect service. The hosted service reads Git content and sends follow-up while the local app is closed. Its dashboard manages connections, billing, confirmed person links, and delivery health. Core has no hosted credentials, dependencies, or automatic policy writes. Program contacts remain in Git; the service database holds notification settings, Person-to-Slack links, credentials, and operational delivery state. Source systems and local users still perform and record the work.

At the Step 3 cutover, `program-path --next` names FileGRC Autopilot as `step.nextAction` and `primaryRecommendation`. `secondaryAction` names Continue to content activation without Autopilot and preserves the required activation action, context, and commands. The recommendation remains outside readiness calculations. Step 4 retains the prominent recommended offer beside the Work Queue for later opt-in, while `step.nextAction` continues to name operating work. The shared operating recommendation is discoverable through text and JSON `obligations` and `workflow` output, with the local Work Queue as the continuation path. Both Step 3 and Step 4 explain that owner reminders continue when the local app is closed, with email first and optional Slack escalation. They use the same blue gradient hero treatment; neither tracks a clicked link as setup completion.

## Pre-activation review in model v12

Reporting Channel Set proposals require committed independent approval during Step 1. Step 3 checks the approved revision, live support, and exact effective interval at content cutover. The same derived reporting check runs in activation planners and validation.

Reporting Channel Set approval distinguishes fixed configuration support from proof of a dated decision. A linked file Evidence Artifact with `artifactKind: configuration-export` may retain an earlier `as-of` observation date. It needs complete verification by People independent of its collectors and the ongoing channel authority, after the exact proposal exists and by the approval date. Exact collection and verification timestamps, when present, must also precede approval; verification cannot precede the proposal timestamp. Attachments must already be committed and unchanged. The managed approval binds the unchanged proposal JSON and Markdown to the real approval and effectiveness timestamps. The verification date does not change observation coverage or claim that approval occurred on the capture date.

Dated approval-event proof keeps event-day coverage requirements. Configuration and population exports cannot substitute for cancellation or predecessor cancellation proof. Generation time alone does not prove an event occurred that day. Dependency Exceptions, historical authority support, requirement decisions, operational coverage, and audit intervals retain their existing temporal checks. Approval Evidence metadata and attachments remain bound to the first committed approval; a later edit or later verification cannot repair a past decision silently. Historical assessment checks proposal clock plausibility against the current clock, then reports uncovered intervals against the requested historical time. A genuine later proposal does not become a future-dated commit merely because a Policy activated earlier.


Each Program has an exact-revision Obligation Collection Review. Its complete population includes linked active schedules, unresolved proposals, and retired duplicates. Per-schedule decisions distinguish adopted rules, adopted replacements, retired schedules, and intentional inapplicability. Pending alternative rule proposals need explicit exclusion. Changes to schedules, rules, selected scope, or governing content invalidate this approval; the approved-to-active content transition preserves its design binding. Ordinary setup Collection Reviews retain their existing historical confirmation semantics.

Schedule-set and Control collection reviewer eligibility distinguish Obligation queue ownership from personal work assignments. Team membership and chairing a Team-owned review queue do not establish that a Person operates the Controls. Control ownership still resolves Team members and Appointment holders, and personal or Appointment assignments on Obligations remain conflicts. Governed content approval keeps its full owner separation checks, including Team membership. A reviewer who also owns implementation work remains ineligible.

Readiness keeps shared prerequisites separate from individual implementation work. A Program schedule-set approval is one action with its selected Controls as dependents. Each Control retains the approval check and cannot pass the readiness gate until it clears, but otherwise complete implementation checks do not produce another action or reduce implementation progress. Mapped evidence-source setup is also one action per source; missing Control mappings remain individual gaps. Workflow findings, recommendations, progress, CLI output, and browser checklists share these bindings. Source-family items remain evidence-map rollups rather than duplicate setup actions.

Core owns runtime compatibility for hosted and local use. Stable pre-1.0 versions share a minor compatibility line; stable 1.0 and later versions share a major line. Runtime compatibility assessment exposes installed and repository versions, supported line, workspace model support, API contract support, and a named failure reason. CLI, server startup, previews, mutations, and workspace evaluation use this policy. Version files remain authoritative and are never rewritten by compatibility checks. Missing or malformed managed lockfiles and unresolved linked dependencies fail closed. Explicit model migrations retain their unsupported-model preview path. Releases within a line must preserve both existing record reads and generated record interchange; a breaking format or contract belongs in a new line.

### Operating preparation at the Step 3 cutover

Model v13 owns operating preparation; published v12 remains frozen and supported. The explicit v12 to v13 migration changes only the Workspace version, preserves historical dates and reviews, and reports current repair work without inventing facts. This workflow change requires a pre-1.0 minor release.

The shared operating preparation assessment returns concrete checks with named real work, missing fields, existing candidates, acceptance conditions, destinations, approval requirements and normal CLI mutation commands. Browser, HTTP, program readiness, workflow, guides and agents consume that contract. The two root tasks use progressive detail for baseline collection and operating ownership. Source checks distinguish access and extraction setup, actual retrieval rehearsal, scoped preservation and real adopted test execution. Existing Evidence and operating-record lifecycles govern actors, review and proof; no blanket independent rehearsal verification or new handoff approval is added.

The normal Obligation completion evaluator and planner govern scoped baseline results, first eligible cycles and occurrence reuse. Applicability/cadence reviews remain decisions, and adopted tests require actual execution or supported zero-population reconciliation. Frozen occurrences and activation dates remain recorded. Active programs keep adopted work available while repairing current gaps, and unchanged historical Control oversight does not need another launch review. Only changed governed content, schedules or retention decisions follow their existing independent approval workflows.

## Complete baseline and shared navigation calculation

Model v13 includes selected-Control baseline profiles for full-program risk assessment, current workforce training and acknowledgements, and actual provider-access reconciliation. These refinements ship within the 0.18 release line and existing v13 repositories need no new model migration. The v12 to v13 migration preserves records and reports present-day repair work; it does not infer baseline results, reset activation or create new approvals. Baseline results must have real actors, completion dates, current scope and proof. Adopted calendar windows constrain reuse. Operating completion also updates its occurrence atomically; population review and superseding corrections remain available through their normal workflows.

A risk baseline covers every selected System, active Component, material provider, active Commitment and current Risk, with the existing separate assessor/reviewer process. Workforce baseline checks expose person-by-subject gaps and exact current content bindings, including signed or external completion proof. Provider baseline checks compare actual checked per-source account exports with active Access Grants, including Service Accounts and zero counts, and require normal completed review decisions and approval. Export rehearsal proof cannot satisfy these completed-work checks.

Operating ownership can use existing implemented Control procedures and approved program Documents. Dated rehearsal Evidence selects the procedures actually used, or management selects their IDs on the Program. Existing Document approval revisions and normal Control oversight remain authoritative. Material changes follow the existing review process; no separate Document or duplicate independent approval is introduced solely for this group.

Tokenized resource navigation projects the same snapshot-scoped workflow section used by root navigation. Previously, detail requests repeated full synchronous workflow and Git-history work on the HTTP thread after the shared worker had already calculated it. Detail now joins or reuses that worker calculation, retains each caller's deadline and verifies live file and Git signatures before responding. Cold section and resource calculations have a separate two-minute aggregate budget, while every individual Git subprocess remains limited to ten seconds. Browser reads opt into `Prefer: respond-async`: after a one-second response wait, a still-running shared calculation returns `202` with a token-bound pending status and `Retry-After: 1`. Polls join that same bounded read, retain loading UI, and deliver data only after live snapshot verification. Actual failures remain errors with an explicit Retry loading action. Other HTTP clients retain the wait-for-completion contract. Tests cover concurrent pending sections and details, effective subprocess limits, bounded failures, explicit retries and source-change invalidation.

Finalized operating proof freezes explicit completion, Evidence, Exception and Attestation relationships at the owner's first finalized Git revision. Evidence source-resource links describe context, so current Controls, inventories and ongoing reviews can evolve without rewriting that proof. Source links to Evidence, Exceptions and Attestations still protect those proof records. Mutation guards and historical validation share the same traversal; historical validation resolves the traversal from committed records rather than current links. Evidence packets retain committed source versions alongside current context.

## Retention rule applications

The independent Data Retention Schedule review binds rule semantics and governing
sources. Its original committed revision remains verifiable after routine service
inventory growth. Owner-reviewed `retention-application` records separately bind
an approved rule to service data use, purpose and practical disposal. They name the
actual Policy Owner, authority and review date, retain the committed independent
approval, and confirm the full cutoff, disposition, holds and duties.

The shared domain verifies the original approval before comparing rule semantics.
Changed rule notes, Markdown or governing decisions require independent review.
New or materially changed service uses require an explicit applicability decision;
provider or agreement changes invalidate prior disposal-fit review. Service labels
and unrelated metadata do not change the fit. Applications do not change original
approved rows and do not add approval requirements for equivalent service mappings.
Periodic independent schedule review exposes the current applications for oversight.

Retiring a Component or terminating a Vendor ends its current processing inventory.
That lifecycle status and the Vendor termination date do not amend an unchanged
approved retention rule for previously received data. Literal rule scope, original
source bindings and owner application history remain intact. Retirement alone
does not prove data disposal, release a hold or change a cutoff, period, agreement,
Information Type or disposition duty. Such material changes keep their existing
reviews. Retire obsolete owner applications through the dated owner transition;
this never reactivates or rewrites the original decision.

Model v13 adds these optional records in FileGRC 0.19.2. Shared validation rejects
adoption until the consumer manifest and lockfile support them, including generic
CRUD and hand-edited source files. Hosted runtimes must upgrade before repositories
publish applications. Preview binds current service facts; save rejects changed
bindings. Retirement records the actual owner, date and reason, preserves the
original decision and cannot reactivate an old application.


FileGRC 0.20 extends the model v13 application scope to explicit Source Coverage
populations. It introduces a compatibility line because older readers reject that
scope relationship, while preserving every existing field and record. Core 0.20
continues to read and operate unchanged 0.18 and 0.19 repositories with API contract
1. Adoption of a Source Coverage application requires the repository manifest and
lockfile to select 0.20 before its first committed decision. Upgrading later does
not legitimize an application created under an unsupported runtime.

Source Coverage applications use a separate exact projection of the source family,
coverage kind, source Component, declared population, collection and retrieval
methods, validity and preservation decisions. The existing service projections
remain unchanged so prior applications keep their exact bindings. Shared retention
resolution serves retention readiness, evidence-source completeness and operating
preparation; no interface infers proof retention from a resource type. Source data
expiration remains separate from retained control proof. The application names the
approved Information Types, purpose, cutoff fit, disposal implementation and holds,
without editing the rule or its independent approval.

### Operating work and historical context

The shared workflow distinguishes a live duty from dormant planning and historical proof. After setup review, a planned inventory proposal stays scheduled unless an implemented Control, active information processing or another live dependency makes pre-use work necessary. Provisioned setup accounts remain separately accountable without activating a service. Supporting inventory narrative changes remain context; real typed processing, scope and exposure changes keep their normal checks. Open reviewed Risks remain scheduled to their actual review or treatment checkpoint; keeping a Risk open does not itself create a completion assignment.

A finalized superseding Obligation occurrence can replace a historical proof assignment only through the exact Program, Obligation, coverage and member chain. The successor must have passed with completed proof. The former proof remains immutable, and another live assignment keeps it actionable.

Git commit counts are context, not evidence that a business change needs remediation. Period-impact checks compare operating facts and every Markdown companion, including the first substantive in-period change. Label-only edits, trailing whitespace and added rehearsal Evidence links do not create impact work. A dated `periodImpactReview` binds the current substantive revision, actual reviewers, effective business date, conclusion and continuity rationale. A later substantive edit makes that review stale. Its binding includes ordered meaningful source states, so a change and return to old bytes still needs review; unrelated commits, harmless formatting and committing already-reviewed working facts do not stale it. Exact normal Control design reviews and owner data-use decisions can satisfy the same checks when their accepted proof and source snapshots cover the current semantic lineage. A no-material-change decision also answers only the explicitly listed reconciliation materiality questions, bound to their exact transitions; it cannot suppress a different or later change. The review does not approve governed content, waive source coverage, accept Risk or complete a Policy Event. Required approvals, interval checks and event dispositions keep their separate normal checks.

Never-effective Obligation Rules may be withdrawn with actual actors, date and reason. This preserves any prior approval without inventing an effective interval. Active or operated rules require normal retirement and prospective replacement. Withdrawal of an unchanged proposal explicitly excluded from an independently approved schedule set does not reopen that approval.

Raw edit-envelope export reads the target JSON and its companion bytes and revisions only. It does not calculate unrelated workflow or Git history. Actual mutation validation and stale-write protection remain unchanged.

The new optional source shapes require explicit adoption of a dependency and lockfile for FileGRC 0.21.6 or newer. Shared actions and structural validation enforce the same minimum; unchanged older workspaces remain readable. Correcting a mistaken older pin restores current validity without rewriting business decisions. Historical snapshots retain their actual reader limitation and cannot supply a typed review as though the older reader supported it.


### Authorization history and selected coverage

Approval authorizes an exact proposed revision. Activation and effective dates determine when that revision governs operation. A pending or approved successor does not pause a valid, still-effective predecessor. Operating checks resolve the actual lineage and cutovers; an invalid claimed cutover cannot borrow the predecessor to conceal a gap.

A first recorded approval does not establish that a channel or control failed before that date. Reporting diagnostics describe missing authorization evidence with an exact Program and interval. When a valid baseline resolves that limitation wholly before selected coverage, validation retains it as `info`, with no current action. A resolved limitation wholly after an earlier examination is retained as subsequent information. Overlapping or unresolved evidence limitations remain actionable. Actual invalid changes, missing approvals and stale proof retain their normal checks.

The selected Audit's agreed range or as-of date takes precedence over a management candidate period. `validateWorkspace` accepts optional `programId`, `auditId` and `coverage` context; shared workflow and packet checks use the same classification. Cached information is restored to its original diagnostic before assessing a different Program or examination interval. Global structural errors remain visible. Validation counts report `information` separately from errors and warnings.

Same-ID revisions follow the same rule. Returning governed content to draft or approving its next revision leaves the last valid committed operating edition in force until its actual cutover. Shared scheduling, readiness, workforce acknowledgments and examination coverage read that edition's own JSON, approval, activation and Markdown from Git. They do not attach current proposed text or expanded scope to an older approval. Actual retirement and invalid implemented revisions stop fallback. Historical queries cannot borrow descendants of their selected commit.

Evidence packets retain current source proposals in the normal record and content export. When a different committed edition still operates at the selected period end, `operatingBaselines` identifies its commit, lifecycle dates and exported files under `operating-baselines/`. Those exact JSON and Markdown files join the packet checksum manifest; the existing history export retains intervening revisions.

A content revision does not restart an unchanged adopted schedule. Its Obligation Rule keeps its anchor, recorded completions and still-open earlier windows. Shared planning and occurrence validation use the first actual relevant governing operation together with the rule's own cutover. Initial content activation and real rule amendments retain their boundaries; this does not waive gaps in period authorization or evidence.

Owner retention applicability uses the same operating schedule edition. Source Coverage, existing applications and new application previews use its exact rule and procedure, while present service and source fingerprints remain current. A proposed period or disposal change does not stale an application before cutover. The browser displays the approved values being applied; actual activation of a changed rule requires reassessing an old application when its binding no longer matches.

### Evidence review and independence

Evidence collection and substantive review are distinct. The existing `verified` status and verification metadata record a real review, which an authorized collector may perform. The browser labels this state Reviewed. A separate reviewer is required only by a governing approved policy, Control, Commitment or legal requirement; scoped reporting-configuration proof checks continue to enforce their own independence conditions. Policy and risk-assessment approvals and CPA independence are unchanged. Completed Vendor Reviews may retain collected supporting proof without reopening vendor work. Packet delivery still checks actual review, source, scope, chronology, integrity and retained artifacts. Existing JSON fields, statuses, diagnostic codes and CSV column names stay compatible; historical verification facts are never rewritten by an upgrade.

## Audit collection and fieldwork delivery

Use `filegrc import-evidence imports.json` to import local exports and their
metadata in one validated write. Supply an array of objects with `record`,
optional Markdown `content`, and `files` containing local paths relative to
the working directory. Start the record with `filegrc scaffold evidence`.
Review the exact files and classification before importing. The command uses
the supplied review status and reviewer facts and never fetches references.
Keep one Evidence record per export, with all of its supporting files attached.

For a Type 2 audit, use separate populations when sources or queries differ.
For distinct queries from the same source, give each population a stable
`populationKey`. Give each export stable row IDs and reconcile its count
against the source.
Attach a CSV with unique column names or a JSON array of objects for sample
selection. When one Evidence record includes multiple CSV or JSON files, set
`populationFilePath` to the authoritative rows attachment before freezing it.
A corrected population has a separate version and does not change
an earlier export.

Run `filegrc evidence-packet --audit AUDIT_ID --fieldwork --pdf` or choose **Export PDF**
in Prepare Fieldwork. Omit `--fieldwork` when exporting the closing archive. Use `--screenshots ATTACHMENT_PATH[,ATTACHMENT_PATH]` to include
up to five explicitly chosen RGB or RGBA PNG attachments in the PDF. Use
paths as stored in the Evidence record, such as `evidence/evidence-example/check.png`. The
originals also remain in the bundle. The PDF and `FIELDWORK-BRIEF.md` summarize
scope, dated changes, population coverage and reconciliation, recorded tests,
and selected evidence. Open the PDF beside the extracted bundle to follow its
relative links. The full control narrative, records, population rows, and
original attachments remain in the bundle. Start with `index.html` or `README.md`
and use `RETRIEVAL.md` to locate source procedures, ownership, and queries.

An Evidence record’s source references preserve provenance and document history.
Control coverage comes from its explicit Control links and from scoped operating
records, tests, audit requests, or populations that link the Evidence as proof.
Use the packet preview for internal management readiness and workspace checks.
The exported bundle keeps its original delivery status and includes substantive
factual notes in the manifest’s `coverageNotes` field and in the packet index.
The manifest’s `gaps` key mirrors those notes for existing readers. Repository
housekeeping, management preparation, and evidence review tasks stay in preview.
Evidence review status remains on the individual artifact records. Review the generated packet
before delivering it through the approved channel.

Preserve the delivered packet and the SHA-256 digests of `manifest.json` and
`SHA256SUMS`. Record auditor follow-up in an Audit Request. Link reviewed
Evidence to the request, then use
`filegrc audit-supplement REQUEST_ID selection.json`. The selection file has
`packet` (the workspace-relative packet directory), `manifestSha256`,
`checksumsSha256`, a `response` note, and a `samples` array. Each sample
names its `populationId`, attachment filename, key column, selected `rowId`
as text, and `evidenceIds`. When the request covers a narrower period, provide
`dateKey` for the export column containing the selected row’s calendar date. If proof is unavailable, include a `limitation`.
Any selected row must match exactly one item in the frozen export. For a dry run,
set `allowDraftPacket` to true to produce an explicitly marked rehearsal bundle. FileGRC
writes a checksummed supplement containing selected rows and their proof.
Record submission and acceptance on the request as they happen.
