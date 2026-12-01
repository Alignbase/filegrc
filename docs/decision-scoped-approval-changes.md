# Decision-scoped approval changes

An independent approval governs the decision actually reviewed. Owners may later make operating choices within their existing authority, but changing a record does not prove that the choice conforms to the approved duty.

From FileGRC 0.24.0, an optional model v13 Approval Change Assessment records that owner judgment separately. It preserves the original approval, reviewer, date, rationale and committed scope. Automated constraints determine whether the existing decision still governs the changed implementation. A narrative claim that a change is nonmaterial cannot override a failed constraint.

## Supported schedule choices

The first adapter, `schedule-timing`, supports a native `replace-initial-window` calendar correction of an unrecorded, still-open point-review duty. It checks the entire retained successor chain back to the independently reviewed rule, including an earlier calendar alignment.

The duty, companion requirements, owner, scope, frequency, source IDs and completion proof must remain unchanged. The native correction must retain the proven operating start, shorten the initial deadline, preserve existing work and produce nonoverlapping calendar cycles. An active duty owner or scoped Policy Owner must have authorized each changed rule. This uses existing owner authority; it does not infer a delegation from the independent reviewer.

After accounting for only those timing choices and existing supported governed-content lifecycle normalization, every other source relevant to that decision must still match the original approved design. Changed content, cadence, scope, proof, owners, discarded work, overdue deadlines and unsupported cutovers require their normal review. Whole-period duties cannot use this route.

## Native workflow

Upgrade and restart all local and hosted readers before adopting a declared and locked FileGRC 0.24.0 dependency. Commit the adoption and actual source changes first. Existing workspaces need no model migration, and unchanged earlier records retain their approvals.

```sh
npx filegrc assess-approval-change ORIGINAL_REVIEW_ID --scaffold --json > /tmp/approval-change.json
```

The scaffold selects changed adopted schedule decisions. Keep only the decisions actually assessed. Fill the actual `reviewedByIds`, `reviewedOn`, `effectiveOn` and `rationale`. The effective date is the actual final successor cutover date, and the review must occur on or after that change. Do not backdate the review.

```sh
npx filegrc assess-approval-change ORIGINAL_REVIEW_ID /tmp/approval-change.json --preview --json > /tmp/approval-change-preview.json
```

Inspect `conforming`, `issues`, `decisions` and `originalIndependentApproval`. Each decision shows the original rationale, current owner rule, complete successor chain and checked constraints. If a constraint fails, resolve the named issue or obtain independent review of the changed decision.

```sh
npx filegrc assess-approval-change ORIGINAL_REVIEW_ID /tmp/approval-change-preview.json --yes --json
npx filegrc validate --json
git diff --check
git diff
```

Commit the assessment after checking its source facts. The browser offers **Assess owner schedule change** on the original schedule review, then previews the same constraints before recording the owner assessment. CLI, HTTP, workflow, validation and packets use the same calculation.

## Currency and history

One assessment can cover several decisions when the same reviewers and actual dates apply. Each decision binds its own relevant source revision. An unrelated schedule change does not erase a conforming assessment, and an assessment never approves another changed decision. The complete collection revision in the mutation envelope is only a preview concurrency check.

Finalized assessments are immutable. Retire one through its normal lifecycle or create a dated successor with `supersedesId`; preserve all prior records. A partial successor replaces only the decisions it names. Later substantive source corrections remain writable and make the relevant assessment stale, so historical owner decisions cannot freeze truthful facts.

Readiness, the review UI and evidence packet manifest distinguish the original independent approval from subsequent owner assessments. The current owner-authorized rule is never presented as newly independently approved by the original reviewer.
