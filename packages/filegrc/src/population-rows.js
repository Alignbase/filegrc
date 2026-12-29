export function populationRowsPath(evidence) {
  const candidates = (evidence?.filePaths || []).filter((path) => /\.(?:csv|json)$/i.test(path));
  return evidence?.populationFilePath || (candidates.length === 1 ? candidates[0] : null);
}

export function parsePopulationRows(source, format) {
  const text = source.toString("utf8").replace(/^\uFEFF/, "");
  if (format === "json") {
    const rows = JSON.parse(text);
    if (!Array.isArray(rows) || rows.some((row) => !row || typeof row !== "object" || Array.isArray(row))) {
      throw new Error("Use a JSON array of population rows.");
    }
    return rows;
  }
  const records = [];
  let fields = [];
  let field = "";
  let quoted = false;
  let closed = false;
  for (let index = 0; index < text.length; index++) {
    const char = text[index];
    if (quoted) {
      if (char !== '"') field += char;
      else if (text[index + 1] === '"') { field += char; index++; }
      else { quoted = false; closed = true; }
      continue;
    }
    if (char === "," || char === "\n" || char === "\r") {
      fields.push(field);
      field = "";
      closed = false;
      if (char !== ",") {
        records.push(fields);
        fields = [];
        if (char === "\r" && text[index + 1] === "\n") index++;
      }
      continue;
    }
    if (closed || (char === '"' && field)) throw new Error("The population CSV contains a malformed quoted field.");
    if (char === '"') quoted = true;
    else field += char;
  }
  if (quoted) throw new Error("The population CSV has an unclosed quoted field.");
  if (fields.length || field || closed) records.push([...fields, field]);
  const header = records.shift();
  if (!header || header.some((name) => !name) || new Set(header).size !== header.length
    || records.some((row) => row.length !== header.length)) {
    throw new Error("Population CSV needs a unique header and a value for each column in every row.");
  }
  return records.map((row) => Object.fromEntries(header.map((name, index) => [name, row[index]])));
}
