import { basename } from "node:path";
import { parseMarkdownBlocks } from "./markdown.js";
import { populationRowsPath } from "./population-rows.js";

const contextTypes = new Set(["policy", "document", "retention-schedule-item"]);
const cutoverHeading = /cutover|which rule applied|effective dates|transition|retention changes/i;
const resultsHeading = /results|reconciliation|backfill|alert test|verification|exceptions/i;

function text(value, limit = 450) {
  const cleaned = String(value ?? "")
    .replace(/<!--.*?-->/gs, "")
    .replace(/\[([^\]]+)\]\([^)]+\)/g, "$1")
    .replace(/[\x00-\x1f\x7f\[\]{}<>*_`|]/g, " ")
    .replace(/\s+/g, " ").trim();
  return cleaned.length > limit ? cleaned.slice(0, limit - 1).trimEnd() + "…" : cleaned;
}

function dates(start, end) {
  if (!start) return "Dates pending";
  return end && start !== end ? `${start} through ${end}` : start;
}

function cells(rows) {
  return rows.map((row) => `| ${row.join(" | ")} |`).join("\n");
}

function evidenceExcerpt(source) {
  const blocks = parseMarkdownBlocks(source.replace(/<!--[^]*?(?:-->|$)/g, ""));
  let section = "";
  const output = [];
  const excerptedSections = new Set();
  let tableIncluded = false;
  for (const block of blocks) {
    if (block.kind === "heading") section = block.text;
    if (!cutoverHeading.test(section) && !resultsHeading.test(section)) continue;
    if (block.kind === "table" && cutoverHeading.test(section) && !tableIncluded
      && block.rows.length >= 2 && block.rows[0].length <= 4) {
      const header = block.rows[0].map((cell) => text(cell, 80));
      output.push(cells([header, header.map(() => "---"), ...block.rows.slice(1, 4).map((row) => header.map((_, index) => text(row[index], 240)))]));
      tableIncluded = true;
    }
    if (block.kind === "paragraph" && excerptedSections.size < 2 && !excerptedSections.has(section)
      && !(tableIncluded && cutoverHeading.test(section))) {
      const excerpt = text(block.text);
      if (excerpt) {
        output.push(`**${text(section, 90)}** · ${excerpt}`);
        excerptedSections.add(section);
      }
    }
  }
  return output;
}

export async function buildPacketFieldworkBrief(packet, byId, files, screenshots, readFile) {
  const packetLinks = new Set();
  const link = (label, path) => {
    if (!path || !files.has(path)) return label;
    const href = path.split("/").map((part) => encodeURIComponent(part)
      .replace(/[!'()*]/g, (character) => `%${character.charCodeAt(0).toString(16).toUpperCase()}`)).join("/");
    packetLinks.add(href);
    return `[${label}](${href})`;
  };
  const entries = new Map(packet.records.map((item) => [item.id, item]));
  const recordLink = (entry, label) => link(label, entry && `records/${entry.type}/${entry.id}.json`);
  const contentPath = (entry) => entry?.contentPaths.map(({ path }) => `content/${path.replace(/^data\//, "")}`).find((path) => files.has(path));
  const artifacts = new Map(packet.evidence.map((item) => [item.id, item]));
  const description = entries.get(byId.get(packet.audit?.id)?.systemDescriptionDocumentId);
  const proof = new Map();
  for (const control of packet.controlCoverage) {
    for (const id of control.evidenceIds) {
      if (!proof.has(id)) proof.set(id, []);
      proof.get(id).push(text(control.code || control.title || control.id, 60));
    }
  }

  const lines = [
    `**${text(packet.workspace.organizationName)}**`,
    `${packet.period.basis === "as-of" ? "As of" : "Coverage"} ${dates(packet.period.start, packet.period.end)} (${text(packet.workspace.timezone)})`,
    `Engagement ${text(packet.audit?.title || "unscoped")} · Status ${text(packet.readiness.status)}`,
    `Revision ${packet.revision.commit || "uncommitted"}`,
    "Management-prepared fieldwork material. The auditor selects samples and determines examination results.",
    "## Scope and operating context",
    text(packet.audit?.scope, 650),
    ...(packet.audit?.systemIds || []).slice(0, 8).map((id) => {
      const system = byId.get(id);
      return `- **${text(system?.title || id)}** · ${text(system?.description)}`;
    }),
    description && link("Management’s system description", contentPath(description)),
    `${packet.summary.controls} controls, ${packet.summary.requirements} criteria, ${packet.summary.evidence} evidence artifacts, and ${packet.summary.populations} populations. The packet flags ${packet.summary.errors} errors and ${packet.summary.warnings} warnings.`,
    "## Open the evidence bundle",
    "Keep this PDF beside the packet files. If your viewer blocks local links, open the named file from the extracted bundle.",
    [
      link("Packet index and review findings (index.html)", "index.html"),
      link("Evidence index (evidence-index.csv)", "evidence-index.csv"),
      link("Population index (population-index.csv)", "population-index.csv"),
      link("Control matrix (control-matrix.csv)", "control-matrix.csv"),
      link("Retrieval guide (RETRIEVAL.md)", "RETRIEVAL.md"),
      link("Operating narrative (CONTROL-NARRATIVE.md)", "CONTROL-NARRATIVE.md"),
      link("Handling instructions (HANDLING.md)", "HANDLING.md"),
      link("File integrity (SHA256SUMS)", "SHA256SUMS")
    ].map((item) => `- ${item}`).join("\n")
  ];

  const changes = packet.records.filter(({ type, id }) => {
    const effective = byId.get(id)?.effectiveOn;
    return (contextTypes.has(type) || type === "control") && effective >= packet.period.start && effective <= packet.period.end;
  }).sort((a, b) => byId.get(b.id).effectiveOn.localeCompare(byId.get(a.id).effectiveOn));
  if (changes.length) lines.push("## Dated changes in scope",
    ...changes.slice(0, 10).map((entry) => `- ${byId.get(entry.id).effectiveOn} · ${recordLink(entry, text(entry.title || entry.id))}`),
    changes.length > 10 && "See the packet index and committed history for more records.");

  if (packet.populations.length) {
    const rows = packet.populations.slice(0, 20).map((item) => {
      const artifact = artifacts.get(item.sourceEvidenceId);
      const rowsPath = artifact && populationRowsPath(artifact);
      const exportPath = rowsPath && `attachments/${rowsPath}`;
      return [
        recordLink(entries.get(item.id), text(item.title, 100)),
        `${text(item.sourceComponent || item.sourceSystem || "Source pending", 90)} · ${dates(item.periodStart, item.periodEnd)}`,
        item.populationCount == null ? "Pending" : String(item.populationCount),
        text(item.conclusion ? `${item.status} / ${item.conclusion}` : item.status),
        exportPath && files.has(exportPath) ? link("Export", exportPath) : artifact ? recordLink(entries.get(artifact.id), "Source record") : "Pending"
      ];
    });
    lines.push("## Population status and sampling",
      "Check reconciliation and coverage before selecting from an export.",
      cells([["Population", "Source and coverage", "Count", "Reconciliation", "Proof"], ["---", "---", "---", "---", "---"], ...rows]),
      packet.populations.length > 20 && link("All populations and queries (population-index.csv)", "population-index.csv"));
  }

  const tests = packet.controlCoverage.flatMap((control) => control.tests.map((test) => ({ control, test })));
  if (tests.length) lines.push("## Recorded control tests",
    ...tests.slice(0, 12).map(({ control, test }) => {
      const entry = entries.get(test.id);
      return `- ${text(control.code || control.title)} · ${recordLink(entry, text(entry?.title || test.id))} · ${text(test.status)}${test.outcome ? `, outcome ${text(test.outcome)}` : ""}${test.sampleSize != null ? `, ${test.sampleSize} sampled` : ""}${test.exceptionCount != null ? `, ${test.exceptionCount} exceptions` : ""}.`;
    }),
    tests.length > 12 && link("Full test index (control-matrix.csv)", "control-matrix.csv"));

  const chosen = new Set(screenshots.flatMap(({ path }) => packet.evidence.filter((item) =>
    item.filePaths.some((file) => `attachments/${file}` === path)).map(({ id }) => id)));
  const material = (item) => item.sourceResourceIds?.some((id) => contextTypes.has(entries.get(id)?.type));
  const priority = (item) => 4 * Number(chosen.has(item.id)) + 2 * Number(material(item)) + Number(item.status === "verified");
  const highlights = packet.evidence.filter((item) => ["collected", "verified"].includes(item.status)
    && (proof.has(item.id) || chosen.has(item.id)) && item.artifactKind !== "population-export")
    .sort((a, b) => priority(b) - priority(a) || (b.collectedOn || "").localeCompare(a.collectedOn || "")).slice(0, 6);
  if (highlights.length) lines.push("## Evidence highlights",
    "These excerpts summarize management’s records. Follow the links for the original evidence and its scope.");
  for (const item of highlights) {
    const entry = entries.get(item.id);
    const path = contentPath(entry);
    const source = path && await readFile(path);
    const files = item.filePaths.map((file) => link(text(basename(file), 95), `attachments/${file}`));
    lines.push(`### ${text(item.title)}`,
      `${item.status === "verified" ? "Reviewed" : "Collected"} · ${item.collectedOn || "Date pending"} · Controls ${proof.get(item.id)?.join(", ") || "unlinked"}`,
      text(item.sourceDescription), ...(source ? evidenceExcerpt(source) : []),
      [recordLink(entry, "Evidence record"), path && link("Full evidence narrative", path), ...files].filter(Boolean).join(" · "));
  }
  if (screenshots.length) lines.push("## Selected screenshot originals",
    ...screenshots.map(({ caption, path }) => `- ${link(text(caption), path)}`));

  return { source: lines.filter(Boolean).join("\n\n") + "\n", packetLinks };
}
