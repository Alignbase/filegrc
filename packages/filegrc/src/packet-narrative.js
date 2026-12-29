import { openPlaceholderCount, substantiveMarkdown } from "./content-readiness.js";
import { renderMarkdown, withoutPdfBlanks } from "./markdown.js";

export async function buildPacketNarrative(packet, byId, readIncludedContent) {
  const records = packet.records.map(({ id }) => byId.get(id)).filter(Boolean);
  const contents = new Map();
  const read = async (record) => {
    if (!record) return [];
    if (!contents.has(record.id)) {
      contents.set(record.id, (await readIncludedContent(record))
        .map(({ path, source }) => ({ path, source: withoutPdfBlanks(source, true).trim().replace(/^# [^\n]+\n+/, "") }))
        .filter(({ source }) => source));
    }
    return contents.get(record.id);
  };
  const line = (value) => String(value ?? "").replace(/\s+/g, " ").trim();
  const markdownText = (value) => line(value).replace(/[\\`*_[\]<>]/g, "\\$&");
  const title = (record) => markdownText(record.title || record.id);
  const names = (ids = []) => ids.map((id) => byId.get(id)?.title || id).map(markdownText).join(", ");
  const blocks = [];
  async function section(heading, record, notes = []) {
    if (!record) return;
    const source = await read(record);
    const description = markdownText(record.description);
    const body = [...notes.filter(Boolean), ...(source.length ? source.map(({ source }) => source) : [description].filter(Boolean))];
    if (body.length) blocks.push({ heading, body: body.join("\n\n") });
  }

  const program = byId.get(packet.programId);
  const systemIds = packet.audit?.systemIds || program?.systemIds || [];
  const systems = records.filter(({ id, type }) => type === "system" && systemIds.includes(id));
  const audit = byId.get(packet.audit?.id);
  const description = byId.get(audit?.systemDescriptionDocumentId);
  const descriptionBlocks = description && description.template !== true
    ? (await read(description)).filter(({ source }) => substantiveMarkdown(source) && openPlaceholderCount(source) === 0)
    : [];
  if (descriptionBlocks.length) {
    const status = `Document status **${markdownText(description.status)}**. ${description.effectiveOn ? `Effective ${markdownText(description.effectiveOn)}.` : ""}`;
    blocks.push({
      heading: "Management’s system description",
      body: [status, ...descriptionBlocks.map(({ source }) => source)].join("\n\n")
    });
  }
  for (const system of descriptionBlocks.length && systems.length === 1 ? [] : systems) {
    const source = await read(system);
    if (source.length && source.every(({ source }) => descriptionBlocks.some((block) => block.source.includes(source)))) continue;
    await section(title(system), system);
  }
  await section("How the program is governed", program, [
    program?.ownerIds?.length ? `Program owners ${names(program.ownerIds)}.` : ""
  ]);

  const scope = [
    packet.audit?.scope && markdownText(packet.audit.scope),
    systems.length ? `Systems in scope are ${systems.map(title).join(", ")}.` : "",
    packet.audit?.subserviceMethod ? `Subservice treatment ${markdownText(packet.audit.subserviceMethod)}.` : "",
    ...(packet.audit?.subserviceTreatments || []).map((treatment) => {
      const who = names([treatment.vendorId].filter(Boolean));
      const method = markdownText(treatment.method);
      const rationale = markdownText(treatment.rationale);
      return who ? `- ${who}${method ? ` (${method})` : ""}${rationale ? ` — ${rationale}` : ""}` : "";
    })
  ].filter(Boolean);
  if (scope.length) blocks.push({ heading: "Examination boundary", body: scope.join("\n\n") });

  const commitments = records.filter(({ type, status, commitmentKind, effectiveOn, systemIds: commitmentSystems }) =>
    type === "commitment" && status === "active"
    && (!commitmentKind || commitmentKind === "service" || commitmentKind === "system-requirement")
    && (!effectiveOn || effectiveOn <= packet.period.end)
    && (!systemIds.length || !commitmentSystems?.length || commitmentSystems.some((id) => systemIds.includes(id))));
  if (commitments.length) {
    const rows = commitments.map((item) => {
      const detail = markdownText(item.statement || item.description || item.commitment || item.requirement);
      return `- **${title(item)}**${detail ? ` — ${detail}` : ""}`;
    });
    blocks.push({ heading: "Current service commitments and requirements", body: rows.join("\n") });
  }

  const configurations = records.filter(({ type }) => type === "component").filter((component) =>
    component.systemUses?.some(({ systemId }) => systemIds.includes(systemId)));
  if (configurations.length) blocks.push({
    heading: "Technology and operating functions linked to in-scope systems",
    body: configurations.map((component) => {
      const detail = markdownText(component.description || component.componentKind);
      return `- **${title(component)}** (${markdownText(component.status || "status unrecorded")})${detail ? ` — ${detail}` : ""}`;
    }).join("\n")
  });

  const reconciled = packet.populations.filter(({ status }) => status === "reconciled");
  const populationRows = packet.populations.map((item) => {
    const source = markdownText(item.sourceComponent || item.sourceSystem || "Source not selected");
    const count = item.populationCount == null ? "count pending" : `${item.populationCount} rows`;
    return `- **${markdownText(item.title)}** — ${source}, ${count}, ${markdownText(item.conclusion || item.status)}.`;
  });
  blocks.push({ heading: "Dated records and linked evidence", body: [
    `This packet maps ${packet.summary.controls} controls to ${packet.summary.requirements} criteria. It includes ${packet.summary.filegrcRecords} dated operating records, ${packet.summary.evidence} evidence artifacts, ${packet.summary.obligationOccurrences} recurring occurrences, and ${packet.summary.eventRuns} event workflows.`,
    `Management has reconciled ${reconciled.length} of ${packet.populations.length} population records in this packet. See the population index for coverage, exact queries, results, and evidence references.`,
    ...(populationRows.length ? [populationRows.join("\n")] : [])
  ].join("\n\n") });

  if (reconciled.length) {
    blocks.push({ heading: "How populations were obtained and checked", body: reconciled.map((item) => [
      `### ${markdownText(item.title)}`,
      item.queryDescription && `**Extraction** ${markdownText(item.queryDescription)}`,
      item.completenessValidation && `**Completeness check** ${markdownText(item.completenessValidation)}`,
      item.accuracyValidation && `**Accuracy check** ${markdownText(item.accuracyValidation)}`
    ].filter(Boolean).join("\n\n")).join("\n\n") });
  }

  const issues = records.filter(({ type }) => type === "exception" || type === "finding");
  if (issues.length) blocks.push({
    heading: "Recorded exceptions and findings",
    body: issues.map((item) => {
      const detail = markdownText(item.summary || item.description || item.rationale);
      return `- **${title(item)}** (${markdownText(item.type)}, ${markdownText(item.status || "status pending")})${detail ? ` — ${detail}` : ""}`;
    }).join("\n")
  });

  const byCode = new Map();
  for (const gap of packet.gaps) {
    const entry = byCode.get(gap.code) || { count: 0, severity: gap.severity, message: gap.message };
    entry.count++;
    byCode.set(gap.code, entry);
  }
  if (byCode.size) {
    const items = [...byCode.values()].sort((a, b) => b.count - a.count);
    blocks.push({ heading: "Items requiring review", body: [
      `The packet flags ${packet.readiness.errors} errors and ${packet.readiness.warnings} warnings across ${items.length} categories. These include preparation and documentation checks. See the review register for the affected records and whether work remains.`,
      items.slice(0, 8).map((item) => `- ${item.count} ${markdownText(item.severity)}${item.count === 1 ? "" : "s"}. ${markdownText(item.message)}`).join("\n")
    ].join("\n\n") });
  }

  const evidenceById = new Map(packet.evidence.map((item) => [item.id, item]));
  const operatingIds = new Set(packet.filegrcRecords.map(({ id }) => id));
  const selectedIds = new Set(packet.records.map(({ id }) => id));
  const controls = (await Promise.all(packet.controlCoverage.map(async (control) => {
    const record = byId.get(control.id);
    if (!record) return null;
    const source = await read(record);
    const criteria = (control.requirementIds || []).map((id) => byId.get(id)?.reference || id).map(markdownText);
    const proof = control.evidenceIds.map((id) => evidenceById.get(id)).filter(Boolean);
    return {
      heading: `${markdownText(control.code || control.id)} · ${title(record)}`,
      body: [
        `**Current implementation at the packet revision** ${markdownText(control.status)}${control.effectiveOn ? `, effective ${markdownText(control.effectiveOn)}` : ""}. ${record.ownerIds?.length ? `Owners ${names(record.ownerIds)}.` : ""}`,
        criteria.length ? `**Criteria** ${criteria.join(", ")}.` : "",
        control.statement && `**Control statement** ${markdownText(control.statement)}`,
        control.activity && `**Operating activity** ${markdownText(control.activity)}`,
        ...source.map(({ source }) => source),
        ...(control.temporalCoverage?.intervals || []).map(({ start, end, kind, reviewId }) =>
          `- **Recorded coverage** ${start} through ${end} (${kind}${reviewId ? `, ${reviewId}` : ""}).`),
        `**Linked records in this packet** ${control.operatingRecordIds.filter((id) => operatingIds.has(id)).length} operating records, ${proof.length} evidence artifacts (${proof.filter(({ status }) => status === "verified").length} marked reviewed), and ${control.tests.filter(({ id }) => selectedIds.has(id)).length} control tests.`,
        ...(proof.length ? ["**Evidence examples**"] : []),
        ...proof.slice(0, 4).map((item) => `- ${markdownText(item.title)} — ${markdownText(item.status)}${item.collectedOn ? `, collected ${markdownText(item.collectedOn)}` : ""}.`)
      ].filter(Boolean).join("\n\n")
    };
  }))).filter(Boolean);

  const markdown = (sections) => sections.map(({ heading, body }) => `## ${heading}\n\n${body}`).join("\n\n");
  const overview = markdown(blocks);
  const controlText = markdown(controls);
  return {
    overview,
    controls: controlText,
    overviewHtml: renderMarkdown(overview),
    controlsHtml: renderMarkdown(controlText)
  };
}
