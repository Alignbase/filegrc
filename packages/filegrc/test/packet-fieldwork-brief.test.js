import assert from "node:assert/strict";
import test from "node:test";
import { renderDocument } from "../src/document-pdf.js";
import { buildPacketFieldworkBrief } from "../src/packet-fieldwork-brief.js";

test("links legacy population rows and renders only visible evidence in the brief", async () => {
  const populationFile = "evidence/evidence-population/frozen (approved).csv";
  const evidencePath = "content/evidence/evidence-check/evidence.md";
  const packet = {
    workspace: { organizationName: "Example", timezone: "UTC" },
    period: { basis: "period", start: "2026-01-01", end: "2026-02-01" },
    revision: {}, readiness: { status: "draft" },
    summary: { controls: 1, requirements: 1, evidence: 2, populations: 1, errors: 0, warnings: 0 },
    records: [{ id: "evidence-check", type: "evidence", contentPaths: [{ path: `data/${evidencePath.slice(8)}` }] }],
    controlCoverage: [{ id: "control-access", evidenceIds: ["evidence-check"], tests: [] }],
    populations: [{
      id: "audit-population-example", title: "Access log", status: "reconciled",
      conclusion: "complete", sourceEvidenceId: "evidence-population", populationCount: 0
    }],
    evidence: [
      { id: "evidence-population", filePaths: [populationFile], artifactKind: "population-export" },
      {
        id: "evidence-check", title: "Access verification", status: "collected",
        sourceDescription: "Hidden input: {{pdf-field:unexpected}}",
        filePaths: []
      }
    ]
  };
  const wideRow = ["before", "30 days", ...Array(20).fill("Discard extra column")].join(" | ");
  const content = `<!-- hidden

## Results
Never render this hidden comment.

-->
## Cutover
| Period | Rule |
| --- | --- |
| ${wideRow} |

The table explains the cutover.

## Results
A verified value was observed.

A long repeat of the same result.

## Alert test
The alert reached the configured route.`;
  const files = new Set([evidencePath, `attachments/${populationFile}`, "index.html"]);
  const brief = await buildPacketFieldworkBrief(packet, new Map(), files, [], async () => content);
  assert.match(brief.source, /\| before \| 30 days \|/);
  assert.match(brief.source, /A verified value was observed/);
  assert.match(brief.source, /The alert reached the configured route/);
  assert.doesNotMatch(brief.source, /Never render|Discard extra|The table explains|A long repeat|\{\{pdf-field/);
  assert.match(brief.source, /\| 0 \| reconciled \/ complete \| \[Export\]/);
  const pdf = renderDocument({ title: "Audit fieldwork brief", ...brief }).toString("latin1");
  assert.match(pdf, /\/URI \(attachments\/evidence\/evidence-population\/frozen%20%28approved%29\.csv\)/);
  assert.doesNotMatch(pdf, /\/Subtype \/Widget/);
});
