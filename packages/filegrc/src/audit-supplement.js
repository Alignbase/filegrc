import { parsePopulationRows } from "./population-rows.js";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, readdir, rename, rm, stat, writeFile } from "node:fs/promises";
import { dirname, extname, join } from "node:path";
import { serializeWorkspaceMutation } from "./mutation.js";
import { isCanonicalDataPath, resolveDataPath, resolveWorkspacePath } from "./paths.js";
import { packetReadyForDelivery } from "./evidence-packet.js";
import { parseCalendarDate } from "./recurrence.js";
import { validateWorkspace } from "./validate.js";
import { coverageStart, coverageEnd, coverageOverlaps } from "./coverage.js";

const digest = (bytes) => createHash("sha256").update(bytes).digest("hex");
const idPattern = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const MAX_BUNDLE_BYTES = 96 * 1024 * 1024;
const safeRelative = (path) => isCanonicalDataPath(path) && path.split("/").every((segment) => segment && !["..", "."].includes(segment) && !/[\u0000-\u001f\u007f]/u.test(segment));

export function exportAuditSupplement(input, requestId, selection) {
  return serializeWorkspaceMutation(input, async (root) => {
    if (!selection || typeof selection !== "object") throw new Error("Provide a sample selection object.");
    if (!idPattern.test(requestId) || !safeRelative(selection.packet) || !selection.packet.startsWith(".filegrc/")
      || !/^[a-f0-9]{64}$/.test(selection.manifestSha256 || "")
      || !Array.isArray(selection.samples) || !selection.samples.length
      || typeof selection.response !== "string" || !selection.response.trim()) {
      throw new Error("Provide the packet directory, exact manifest SHA-256, response, and selected sample rows.");
    }
    let readBytes = 0;
    const readBounded = async (file) => {
      const info = await stat(file);
      if (!info.isFile() || info.size > 32 * 1024 * 1024 || readBytes + info.size > MAX_BUNDLE_BYTES) {
        throw new Error("Use regular files of up to 32 MiB, with at most 96 MiB of input per supplement.");
      }
      const bytes = await readFile(file);
      readBytes += bytes.length;
      if (bytes.length !== info.size) throw new Error("A supplement input changed while being read.");
      return bytes;
    };
    const readFrozen = async (path) => {
      const file = resolveWorkspacePath(root, `${selection.packet}/${path}`);
      return readBounded(file);
    };
    const manifestBytes = await readFrozen("manifest.json");
    if (digest(manifestBytes) !== selection.manifestSha256) throw new Error("The packet manifest does not match the selected revision.");
    const manifest = JSON.parse(manifestBytes);
    const draft = !manifest.readiness || !packetReadyForDelivery(manifest);
    if (draft && selection.allowDraftPacket !== true) {
      throw new Error("Use a delivery-ready packet, or explicitly allow a draft packet for a rehearsal.");
    }
    const checksumBytes = await readFrozen("SHA256SUMS");
    if (!/^[a-f0-9]{64}$/.test(selection.checksumsSha256 || "") || digest(checksumBytes) !== selection.checksumsSha256) {
      throw new Error("The packet checksum index does not match the selected revision.");
    }
    const expected = new Map(checksumBytes.toString("utf8").trimEnd().split("\n").map((line) => [line.slice(66), line.slice(0, 64)]));
    if (expected.get("manifest.json") !== selection.manifestSha256) throw new Error("The packet checksum index does not cover the selected manifest.");
    const validation = await validateWorkspace(root);
    if (!validation.ok) throw new Error("Resolve workspace validation errors before creating an audit supplement.");
    const { resources } = validation.loaded;
    const byId = new Map(resources.map((record) => [record.id, record]));
    const request = byId.get(requestId);
    if (request?.type !== "audit-request" || request.auditId !== manifest.audit?.id) {
      throw new Error("Select an Audit Request for the same engagement as the frozen packet.");
    }

    const populations = new Map();
    const samples = [];
    const unique = new Set();
    const evidenceIds = new Set();
    for (const sample of selection.samples) {
      const { populationId, attachment, key, rowId, evidenceIds: proof, limitation } = sample;
      const format = typeof attachment === "string" ? extname(attachment).slice(1).toLowerCase() : null;
      if (!idPattern.test(populationId) || !safeRelative(attachment)
        || !["json", "csv"].includes(format) || typeof key !== "string" || !key
        || typeof rowId !== "string" || !rowId || !Array.isArray(proof)
        || (!proof.length && (typeof limitation !== "string" || !limitation.trim()))) {
        throw new Error("Each sample needs a population, CSV or JSON attachment, key, row ID, and proof or a limitation.");
      }
      const frozen = manifest.populations.find(({ id }) => id === populationId);
      const source = manifest.evidence.find(({ id }) => id === frozen?.sourceEvidenceId);
      const relativePath = `attachments/evidence/${source?.id}/${attachment}`;
      if (frozen?.status !== "reconciled" || !["complete", "complete-with-exceptions"].includes(frozen.conclusion)
        || source?.status !== "verified" || source.artifactKind !== "population-export"
        || !source.filePaths.includes(relativePath.slice("attachments/".length))) {
        throw new Error("The sample must refer to a verified, reconciled population attachment in the frozen packet.");
      }
      if (request.controlIds?.length && !frozen.controlIds.some((id) => request.controlIds.includes(id))) {
        throw new Error("The selected population is outside the controls on the Audit Request.");
      }
      if (request.coverage && !coverageOverlaps(frozen.coverage, coverageStart(request.coverage), coverageEnd(request.coverage))) {
        throw new Error("The selected population window does not overlap the Audit Request.");
      }
      if (request.coverage && (coverageStart(frozen.coverage) < coverageStart(request.coverage)
        || coverageEnd(frozen.coverage) > coverageEnd(request.coverage))) {
        const dateKey = sample.dateKey;
        if (typeof dateKey !== "string" || !dateKey) throw new Error("Name the selected row’s date column when the request covers a narrower period.");
      }
      const candidates = source.filePaths.filter((path) => /\.(?:csv|json)$/i.test(path));
      const chosen = source.populationFilePath || (candidates.length === 1 ? candidates[0] : null);
      if (chosen !== relativePath.slice("attachments/".length)) {
        throw new Error("Sample from the frozen population rows attachment. Identify the authoritative CSV or JSON export before freezing a multi-file population.");
      }
      if (!populations.has(relativePath)) {
        const bytes = await readFrozen(relativePath);
        if (digest(bytes) !== expected.get(relativePath)) throw new Error("The frozen population attachment failed its checksum.");
        const rows = parsePopulationRows(bytes, format);
        if (rows.length !== source.populationCount) throw new Error("The frozen export row count differs from its reconciled count.");
        populations.set(relativePath, { rows, indexes: new Map(), digest: digest(bytes) });
      }
      const population = populations.get(relativePath);
      if (!population.indexes.has(key)) {
        const index = new Map();
        for (const [offset, row] of population.rows.entries()) {
          if (!Object.hasOwn(row, key) || !["number", "string"].includes(typeof row[key])
            || (typeof row[key] === "number" && !Number.isSafeInteger(row[key]))
            || !String(row[key]).trim() || index.has(String(row[key]))) {
            throw new Error("Use a stable, unique ID for every row. Represent large numeric IDs as text.");
          }
          index.set(String(row[key]), offset);
        }
        population.indexes.set(key, index);
      }
      const offset = population.indexes.get(key).get(rowId);
      const identity = JSON.stringify([relativePath, offset]);
      if (offset === undefined || unique.has(identity)) throw new Error("Each request row must uniquely identify an item in the frozen export.");
      unique.add(identity);
      const row = population.rows[offset];
      if (sample.dateKey !== undefined) {
        const date = row[sample.dateKey];
        if (typeof date !== "string" || !parseCalendarDate(date)
          || (request.coverage && (date < coverageStart(request.coverage) || date > coverageEnd(request.coverage)))
          || date < coverageStart(frozen.coverage) || date > coverageEnd(frozen.coverage)) {
          throw new Error("The selected row's calendar date falls outside the frozen population or Audit Request coverage.");
        }
      }
      for (const id of proof) {
        const evidence = byId.get(id);
        if (!request.evidenceIds?.includes(id) || evidence?.type !== "evidence" || evidence.status !== "verified"
          || evidence.artifactKind === "population-export" || (!evidence.filePaths?.length && !evidence.externalReference)) {
          throw new Error("Link substantively reviewed sample evidence to the Audit Request before exporting the response.");
        }
        evidenceIds.add(id);
      }
      samples.push({ populationId, attachment, populationSha256: population.digest, key, rowId,
        ...(sample.dateKey ? { dateKey: sample.dateKey } : {}),
        row, evidenceIds: proof, limitation: limitation || null });
    }

    const evidence = [...evidenceIds].map((id) => byId.get(id));
    const outputPath = resolveWorkspacePath(root, ".filegrc/audit-supplements");
    await mkdir(outputPath, { recursive: true, mode: 0o700 });
    const files = new Map();
    const add = (path, bytes) => files.set(path, Buffer.from(bytes));
    add("README.md", [
      "# Audit request supplement", "", ...(draft ? ["Draft rehearsal. Do not deliver.", ""] : []), `Request: ${request.requestReference}`, "",
      selection.response.trim(), "", `${samples.length} selected rows. See manifest.json for the row-to-proof index.`, "",
      "External references are listed in the manifest for delivery through the approved auditor channel.", ""
    ].join("\n"));
    for (const item of evidence) {
      for (const path of item.filePaths || []) {
        if (!safeRelative(path) || !path.startsWith(`evidence/${item.id}/`)) {
          throw new Error("Sample attachment does not belong to its Evidence record.");
        }
        add(`attachments/${path}`, await readBounded(resolveDataPath(root, path)));
      }
    }
    add("manifest.json", JSON.stringify({
      draft, requestId, requestReference: request.requestReference, auditId: request.auditId,
      frozenPacket: { manifestSha256: selection.manifestSha256, checksumsSha256: selection.checksumsSha256 },
      samples, evidence: evidence.map(({ id, title, filePaths, externalReference, classificationId, verifierIds, verifiedOn, coverage }) => ({ id, title, filePaths, externalReference, classificationId, verifierIds, verifiedOn, coverage }))
    }, null, 2) + "\n");
    const checksums = [...files].map(([path, bytes]) => `${digest(bytes)}  ${path}`).join("\n") + "\n";
    add("SHA256SUMS", checksums);
    const output = `.filegrc/audit-supplements/${requestId}-${digest(checksums)}`;
    const directory = resolveWorkspacePath(root, output);
    const staging = await mkdtemp(join(outputPath, ".supplement-"));
    try {
      for (const [path, bytes] of files) {
        const target = join(staging, path);
        await mkdir(dirname(target), { recursive: true, mode: 0o700 });
        await writeFile(target, bytes, { flag: "wx", mode: 0o600 });
      }
      try {
        await rename(staging, directory);
      } catch (error) {
        if (!["EEXIST", "ENOTEMPTY", "EPERM"].includes(error.code)) throw error;
        const actual = await listSupplementFiles(directory);
        if (actual.length !== files.size || actual.some((path) => !files.has(path))) {
          throw new Error("An existing supplement contains unexpected files.");
        }
        for (const [path, bytes] of files) {
          if (!(await readFile(resolveWorkspacePath(root, `${output}/${path}`))).equals(bytes)) {
            throw new Error("An existing supplement has changed or is incomplete.");
          }
        }
      }
    } finally {
      await rm(staging, { recursive: true, force: true });
    }
    return { output, samples: samples.length, files: [...files.keys()] };
  });
}

async function listSupplementFiles(root, prefix = "") {
  const entries = await readdir(join(root, prefix), { withFileTypes: true });
  const paths = [];
  for (const entry of entries) {
    const path = `${prefix}${entry.name}`;
    if (entry.isDirectory()) paths.push(...await listSupplementFiles(root, `${path}/`));
    else if (entry.isFile()) paths.push(path);
    else throw new Error("An existing supplement contains a non-regular file.");
  }
  return paths;
}
