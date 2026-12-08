#!/usr/bin/env node
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

function parseArgs(argv) {
  const opts = {
    paperDir: "",
    texFile: "main.tex",
    author: "Muja Kayadan",
    sandbox: false,
    dryRun: false,
    newVersion: false,
    updateMetadataOnly: false,
  };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--paper-dir") opts.paperDir = argv[++i] ?? "";
    else if (arg === "--tex-file") opts.texFile = argv[++i] ?? "main.tex";
    else if (arg === "--author") opts.author = argv[++i] ?? "Muja Kayadan";
    else if (arg === "--sandbox") opts.sandbox = true;
    else if (arg === "--dry-run") opts.dryRun = true;
    else if (arg === "--new-version") opts.newVersion = true;
    else if (arg === "--update-metadata-only") opts.updateMetadataOnly = true;
    else throw new Error(`Unknown argument: ${arg}`);
  }
  if (!opts.paperDir) {
    throw new Error("Missing required --paper-dir <path>");
  }
  if (opts.newVersion && opts.updateMetadataOnly) {
    throw new Error("Cannot combine --new-version and --update-metadata-only");
  }
  return opts;
}

function findMatchingBrace(str, openIdx) {
  let depth = 0;
  for (let i = openIdx; i < str.length; i++) {
    const ch = str[i];
    if (ch === "\\" && i + 1 < str.length) {
      i++;
      continue;
    }
    if (ch === "{") depth++;
    else if (ch === "}") {
      depth--;
      if (depth === 0) return i;
    }
  }
  return -1;
}

function extractLatexArg(tex, cmdName) {
  const re = new RegExp(`\\\\${cmdName}\\s*\\{`);
  const match = re.exec(tex);
  if (!match) return null;
  const openIdx = tex.indexOf("{", match.index + match[0].length - 1);
  if (openIdx === -1) return null;
  const closeIdx = findMatchingBrace(tex, openIdx);
  if (closeIdx === -1) return null;
  return tex.slice(openIdx + 1, closeIdx);
}

export function cleanLatexText(text) {
  if (!text) return "";
  let s = text;
  // Remove citation/reference and layout-only macros
  s = s.replace(/\\(?:cite|citep|citet|ref|eqref)\{[^{}]*\}/g, "");
  s = s.replace(/\\(?:noindent|centering|medskip|bigskip|smallskip)\b/g, "");
  // Unwrap formatting macros iteratively from innermost braces outward
  const macroRe = /\\(?:textbf|emph|textit|texttt|text|textrm|textsc|mbox)\{([^{}]*)\}/g;
  for (let i = 0; i < 8; i++) {
    const next = s.replace(macroRe, "$1");
    if (next === s) break;
    s = next;
  }
  s = s
    .replace(/\\\\/g, " ")
    .replace(/---/g, "\u2014")
    .replace(/--/g, "\u2013")
    .replace(/~/g, " ")
    .replace(/\\[,;: ]/g, " ")
    .replace(/\\%/g, "%")
    .replace(/\\&/g, "&")
    .replace(/\\\$/g, "$")
    .replace(/\\_/g, "_")
    .replace(/``|''/g, '"')
    .replace(/\s+/g, " ")
    .trim();
  return s;
}

function extractAbstract(tex) {
  const match = /\\begin\{abstract\}([\s\S]*?)\\end\{abstract\}/.exec(tex);
  return match ? match[1] : "";
}

function stampDoiInTex(texContent, reservedDoi) {
  if (texContent.includes(reservedDoi)) {
    return { updated: texContent, changed: false };
  }
  const doiSnippet = `DOI: \\texttt{${reservedDoi}}`;
  let updated = texContent;
  if (/\\href\{https:\/\/doi\.org\/[^\s}]+\}\{10\.[0-9]+\/zenodo\.[0-9]+\}/.test(updated)) {
    updated = updated.replace(
      /\\href\{https:\/\/doi\.org\/[^\s}]+\}\{10\.[0-9]+\/zenodo\.[0-9]+\}/,
      `\\texttt{${reservedDoi}}`,
    );
  } else if (/\\texttt\{10\.[0-9]+\/zenodo\.[0-9]+\}/.test(updated)) {
    updated = updated.replace(/\\texttt\{10\.[0-9]+\/zenodo\.[0-9]+\}/, `\\texttt{${reservedDoi}}`);
  } else {
    const existingDate = extractLatexArg(updated, "date");
    if (existingDate !== null) {
      const dateRe = /\\date\s*\{/;
      const m = dateRe.exec(updated);
      const openIdx = updated.indexOf("{", m.index + m[0].length - 1);
      const closeIdx = findMatchingBrace(updated, openIdx);
      const inner = existingDate.trim();
      const newDate = inner ? `\\date{${inner} \\quad ${doiSnippet}}` : `\\date{${doiSnippet}}`;
      updated = updated.slice(0, m.index) + newDate + updated.slice(closeIdx + 1);
    } else {
      updated = updated.replace(
        /(\\begin\{document\})/,
        `\\date{\\today \\quad ${doiSnippet}}\n$1`,
      );
    }
  }
  return { updated, changed: updated !== texContent };
}

function runTexCmd(cmd, args, cwd) {
  try {
    execFileSync(cmd, args, { cwd, stdio: ["ignore", "pipe", "pipe"], encoding: "utf8" });
  } catch (err) {
    const out = `${err.stdout ?? ""}\n${err.stderr ?? ""}`.trim().split("\n");
    console.error(out.slice(-20).join("\n"));
    throw new Error(`${cmd} ${args.join(" ")} failed`);
  }
}

function compilePdf(resolvedDir, texFile, texContent) {
  const jobName = path.basename(texFile, path.extname(texFile));
  runTexCmd("pdflatex", ["-interaction=nonstopmode", "-halt-on-error", texFile], resolvedDir);
  const hasBib = fs.readdirSync(resolvedDir).some((f) => f.endsWith(".bib"));
  if (hasBib) {
    if (texContent.includes("\\addbibresource")) {
      runTexCmd("biber", [jobName], resolvedDir);
    } else {
      runTexCmd("bibtex", [jobName], resolvedDir);
    }
  }
  runTexCmd("pdflatex", ["-interaction=nonstopmode", "-halt-on-error", texFile], resolvedDir);
  runTexCmd("pdflatex", ["-interaction=nonstopmode", "-halt-on-error", texFile], resolvedDir);
}

async function zenodoRequest(url, { method = "GET", token, body, rawBytes } = {}) {
  const headers = {
    Authorization: `Bearer ${token}`,
    "User-Agent": "mujakayadan-papers-publisher/1.0 (+https://github.com/mujakayadan/papers)",
  };
  let fetchBody;
  if (body !== undefined) {
    headers["Content-Type"] = "application/json";
    fetchBody = JSON.stringify(body);
  } else if (rawBytes !== undefined) {
    headers["Content-Type"] = "application/octet-stream";
    fetchBody = rawBytes;
  }
  const res = await fetch(url, { method, headers, body: fetchBody });
  if (!res.ok) {
    const text = await res.text();
    throw new Error(`Zenodo ${method} ${url} failed (${res.status}): ${text}`);
  }
  if (res.status === 204) return null;
  const ct = res.headers.get("content-type") ?? "";
  return ct.includes("application/json") ? res.json() : res.text();
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  const resolvedDir = path.resolve(opts.paperDir);
  let texFile = opts.texFile;
  let texPath = path.join(resolvedDir, texFile);
  if (
    !fs.existsSync(texPath) &&
    texFile === "main.tex" &&
    fs.existsSync(path.join(resolvedDir, "paper.tex"))
  ) {
    texFile = "paper.tex";
    texPath = path.join(resolvedDir, texFile);
  }
  if (!fs.existsSync(texPath)) {
    throw new Error(`${texFile} not found in ${resolvedDir}`);
  }

  const jobName = path.basename(texFile, path.extname(texFile));
  const pdfFileName = `${jobName}.pdf`;
  const pdfPath = path.join(resolvedDir, pdfFileName);
  const metaPath = path.join(resolvedDir, "meta.json");

  const texContent = fs.readFileSync(texPath, "utf8");
  const metaObj = fs.existsSync(metaPath)
    ? JSON.parse(fs.readFileSync(metaPath, "utf8").replace(/^\uFEFF/, ""))
    : null;

  const rawTitle = metaObj?.title || extractLatexArg(texContent, "title");
  if (!rawTitle) {
    throw new Error(`Could not determine title from meta.json or ${texFile}`);
  }
  const title = cleanLatexText(rawTitle);
  const rawDesc = extractAbstract(texContent) || title;
  const description = cleanLatexText(rawDesc);
  const keywords = Array.isArray(metaObj?.tags) ? metaObj.tags.map(String) : [];

  const baseUrl = opts.sandbox ? "https://sandbox.zenodo.org" : "https://zenodo.org";
  const expectedPrefix = opts.sandbox ? "10.5072" : "10.5281";
  const doiRegex = new RegExp(`${expectedPrefix.replace(".", "\\.")}/zenodo\\.(\\d+)`);

  let existingDoi = null;
  let existingDepId = null;
  if (metaObj?.doi && doiRegex.test(String(metaObj.doi))) {
    const m = doiRegex.exec(String(metaObj.doi));
    existingDoi = m[0];
    existingDepId = m[1];
  } else if (doiRegex.test(texContent)) {
    const m = doiRegex.exec(texContent);
    existingDoi = m[0];
    existingDepId = m[1];
  }

  const metadata = {
    title,
    upload_type: "publication",
    publication_type: "article",
    description,
    creators: [{ name: opts.author }],
    ...(keywords.length > 0 ? { keywords } : {}),
  };

  console.log(`PaperDir : ${resolvedDir}`);
  console.log(`Target   : ${baseUrl}`);
  console.log(`Title    : ${title}`);
  console.log(`Desc     : ${description}`);
  console.log(`Author   : ${opts.author}`);
  if (keywords.length > 0) console.log(`Keywords : ${keywords.join(", ")}`);
  if (existingDoi) console.log(`Existing : ${existingDoi} (deposition ${existingDepId})`);

  if (opts.dryRun) {
    const mode = existingDepId
      ? opts.newVersion
        ? "existing -> newversion"
        : opts.updateMetadataOnly
          ? "existing -> edit metadata"
          : "existing -> check submitted/reuse draft"
      : "new deposition (prereserve_doi=true)";
    console.log(`[dry-run] Mode: ${mode}`);
    console.log(`[dry-run] Would compile ${pdfFileName}, upload to bucket, and publish.`);
    return;
  }

  const token = process.env.ZENODO_TOKEN;
  if (!token) {
    throw new Error("ZENODO_TOKEN is not set in environment.");
  }

  let depId;
  let bucketUrl;
  let reservedDoi;

  if (existingDepId) {
    const existing = await zenodoRequest(`${baseUrl}/api/deposit/depositions/${existingDepId}`, {
      token,
    });
    if (existing.submitted === true) {
      if (opts.updateMetadataOnly) {
        console.log(`Updating metadata on published deposition ${existingDepId}...`);
        await zenodoRequest(`${baseUrl}/api/deposit/depositions/${existingDepId}/actions/edit`, {
          method: "POST",
          token,
        });
        await zenodoRequest(`${baseUrl}/api/deposit/depositions/${existingDepId}`, {
          method: "PUT",
          token,
          body: { metadata },
        });
        const republished = await zenodoRequest(
          `${baseUrl}/api/deposit/depositions/${existingDepId}/actions/publish`,
          { method: "POST", token },
        );
        console.log(`Metadata updated! Live DOI: https://doi.org/${republished.doi}`);
        return;
      }
      if (!opts.newVersion) {
        console.log(`Already published: https://doi.org/${existing.doi ?? existingDoi} — skipping.`);
        return;
      }
      console.log(`Creating new version from deposition ${existingDepId}...`);
      const nv = await zenodoRequest(
        `${baseUrl}/api/deposit/depositions/${existingDepId}/actions/newversion`,
        { method: "POST", token },
      );
      const draftUrl = nv.links?.latest_draft;
      if (!draftUrl) throw new Error("Zenodo newversion response missing links.latest_draft");
      const draft = await zenodoRequest(draftUrl, { token });
      depId = draft.id;
      bucketUrl = draft.links?.bucket;
      reservedDoi = draft.metadata?.prereserve_doi?.doi;
      await zenodoRequest(`${baseUrl}/api/deposit/depositions/${depId}`, {
        method: "PUT",
        token,
        body: { metadata: { ...metadata, prereserve_doi: true } },
      });
    } else {
      console.log(`Reusing unpublished draft deposition ${existingDepId}...`);
      depId = existing.id;
      bucketUrl = existing.links?.bucket;
      reservedDoi = existing.metadata?.prereserve_doi?.doi ?? existingDoi;
      await zenodoRequest(`${baseUrl}/api/deposit/depositions/${depId}`, {
        method: "PUT",
        token,
        body: { metadata: { ...metadata, prereserve_doi: true } },
      });
    }
  } else {
    console.log("1. Creating draft deposition with prereserve_doi=true...");
    const created = await zenodoRequest(`${baseUrl}/api/deposit/depositions`, {
      method: "POST",
      token,
      body: { metadata: { ...metadata, prereserve_doi: true } },
    });
    depId = created.id;
    bucketUrl = created.links?.bucket;
    reservedDoi = created.metadata?.prereserve_doi?.doi;
  }

  if (!reservedDoi || !bucketUrl) {
    throw new Error("Zenodo response missing prereserve_doi.doi or links.bucket");
  }
  console.log(`   Deposition ID : ${depId}`);
  console.log(`   Reserved DOI  : ${reservedDoi}`);

  if (metaObj) {
    metaObj.doi = reservedDoi;
    fs.writeFileSync(metaPath, `${JSON.stringify(metaObj, null, 2)}\n`, "utf8");
    console.log(`2a. Stamped doi into ${metaPath}`);
  }

  const { updated, changed } = stampDoiInTex(texContent, reservedDoi);
  if (changed) {
    fs.writeFileSync(texPath, updated, "utf8");
    console.log(`2b. Stamped DOI into ${texPath}`);
  } else {
    console.log(`2b. DOI already present in ${texPath}`);
  }

  console.log(`3. Compiling ${pdfFileName}...`);
  compilePdf(resolvedDir, texFile, updated);
  if (!fs.existsSync(pdfPath)) {
    throw new Error(`Compiled PDF not found at ${pdfPath}`);
  }

  console.log(`4. Uploading ${pdfFileName} to Zenodo bucket...`);
  const pdfBytes = fs.readFileSync(pdfPath);
  await zenodoRequest(`${bucketUrl}/${pdfFileName}`, {
    method: "PUT",
    token,
    rawBytes: pdfBytes,
  });

  console.log(`5. Publishing deposition ${depId}...`);
  const published = await zenodoRequest(
    `${baseUrl}/api/deposit/depositions/${depId}/actions/publish`,
    { method: "POST", token },
  );
  console.log(`Published! Live DOI: https://doi.org/${published.doi}`);
}

main().catch((err) => {
  console.error(err.message);
  process.exit(1);
});
