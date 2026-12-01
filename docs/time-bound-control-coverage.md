# Time-bound Control coverage

An evolving Program can introduce a duty or replace a procedure during a candidate period. Keep the actual implementation dates and earlier approved records. A Control coverage review records management's bounded assessment of the earlier interval, with fixed proof and exact committed source facts. Without a review, FileGRC retains its existing whole-period coverage checks.

This optional model v13 resource requires FileGRC 0.22.1 or later. Upgrade every editable local, hosted and service reader, including the workspace manifest and lockfile, before adopting it. No migration or existing-record reapproval is required. Older compatibility lines reject the upgraded workspace before writing.

Open a Control and choose **Review historical coverage**, or use:

```sh
npx filegrc review-control-coverage CONTROL_ID --scaffold > /tmp/coverage.json
# Fill the actual facts, dates, scope, owner review and retained proof.
npx filegrc review-control-coverage CONTROL_ID /tmp/coverage.json --preview --json > /tmp/coverage-preview.json
# Save the exact record returned by preview, including its calculated bindings.
npx filegrc review-control-coverage CONTROL_ID /tmp/coverage-preview.json --yes --json
```

Coverage dates and timestamp boundaries use the committed Workspace timezone. A timezone change requires a fresh owner assessment; the original source snapshot retains its earlier calendar context.

Commit the duty sources and fixed Evidence first. The review interval must have ended before the actual review date. Preview binds source revisions, selected duties and exact Markdown sections, reviewer authority, and immutable proof to the committed snapshot. The browser uses the same preview and save functions.

Choose a conclusion supported by actual facts:

- **New scope** requires a genuinely new duty and its actual adoption date, management's fixed assertion, and corroborating source evidence. A newly written procedure does not establish that a longstanding duty began later. Earlier contracts and duties remain relevant after retirement.
- **Predecessor covered** requires the exact historical Control or same-ID procedure revision, complete earlier operating proof, and actual operation proof for the replacement. Written procedures or configuration samples alone do not demonstrate operation. Gaps remain gaps.
- **No trigger** requires an already implemented event-driven Control, a fixed management assertion, and a complete, accurate zero population export for the elapsed interval. It cannot waive an always-on authorization or readiness gate.
- **Deficiency** records a genuine gap and leaves coverage incomplete. Later remediation does not erase it.

One fixed artifact may contain both the assertion and corroborating register review, provided it states the methods and limits of each. Missing records alone do not prove that no activity occurred. A management assessment is not independent auditor corroboration, and it does not predict a future zero population.

A legitimate dated change after the closed interval can preserve the assessment. Undated changes, contradictory earlier facts, meaning-bearing title or source changes, and uncertain incident occurrence dates require a current correction. Discovery after the interval does not prove an incident occurred later. Retain the original review and use **Record coverage correction** to create a dated successor; current-source staleness affects workflow coverage rather than making the historical record structurally invalid. Frozen source and proof integrity remains validated after supersession or retirement.

An assessment made later is not applied to an `--as-of` date before its actual review date. Current corrections are evaluated conservatively; this is not a reconstruction of everything management knew at each historical instant.

The review does not change implementation dates, independent approvals, candidate dates, or engagement scope. Audit checks use the engagement's selected Controls and criteria. The evidence packet retains the dated review and its fixed proof for the auditor's separate work.

The [AICPA SOC 2 Guide (2022)](https://assets.ctfassets.net/rb9cdnjh59cm/2paxzm46AxmwDDSZGkdtFS/c01813c67d26de154898653c121a92ea/AAGSOP22E.pdf), sections 3.74, 3.134, 3.155, 3.175 and 4.24, discusses significant changes, predecessor and replacement Controls, and auditor corroboration when triggering events do not occur. These records support management's preparation; they do not replace the auditor's judgment or testing.
