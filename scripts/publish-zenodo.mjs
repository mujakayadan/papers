#!/usr/bin/env node
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";

export const USER_AGENT =
  "mujakayadan-papers-publisher/1.0 (+https://github.com/mujakayadan/papers)";
export const DEFAULT_DELAY_MS = 1500;
export const DEFAULT_MAX_RETRIES = 3;
export const MAX_BACKOFF_WAIT_MS = 65_000;
export const REQUEST_TIMEOUT_MS = 60_000;

const RETRYABLE_STATUS_CODES = new Set([429, 502, 503, 504]);
const TRANSIENT_NETWORK_CODES = new Set([
  "ECONNRESET",
  "ETIMEDOUT",
  "ECONNREFUSED",
  "EAI_AGAIN",
  "ENOTFOUND",
  "UND_ERR_CONNECT_TIMEOUT",
  "UND_ERR_SOCKET",
]);
const WAF_BODY_RE =
  /unusual traffic|<!doctype\s+html|<html[\s>]|cloudflare|bot detection|access denied|security check/i;

function readArgValue(argv, index, flag) {
  const value = argv[index];
  if (value === undefined) {
    throw new Error(`Missing value for ${flag}`);
  }
  return value;
}

export function parseArgs(argv) {
  const opts = {
    paperDir: "",
    texFile: "main.tex",
    author: "Muja Kayadan",
    sandbox: false,
    dryRun: false,
    newVersion: false,
    updateMetadataOnly: false,
    skipPublish: false,
    delayMs: DEFAULT_DELAY_MS,
    maxRetries: DEFAULT_MAX_RETRIES,
  };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--paper-dir") opts.paperDir = readArgValue(argv, ++i, "--paper-dir");
    else if (arg === "--tex-file") opts.texFile = readArgValue(argv, ++i, "--tex-file");
    else if (arg === "--author") opts.author = readArgValue(argv, ++i, "--author");
    else if (arg === "--sandbox") opts.sandbox = true;
    else if (arg === "--dry-run") opts.dryRun = true;
    else if (arg === "--new-version") opts.newVersion = true;
    else if (arg === "--update-metadata-only") opts.updateMetadataOnly = true;
    else if (arg === "--skip-publish") opts.skipPublish = true;
    else if (arg === "--delay-ms") {
      const raw = readArgValue(argv, ++i, "--delay-ms").trim();
      const n = Number(raw);
      if (!raw || !Number.isFinite(n) || !Number.isInteger(n) || n < 0) {
        throw new Error(`Invalid --delay-ms value "${raw}": must be an integer >= 0`);
      }
      opts.delayMs = n;
    } else if (arg === "--max-retries") {
      const raw = readArgValue(argv, ++i, "--max-retries").trim();
      const n = Number(raw);
      if (!raw || !Number.isFinite(n) || !Number.isInteger(n) || n < 0 || n > 10) {
        throw new Error(
          `Invalid --max-retries value "${raw}": must be an integer between 0 and 10`,
        );
      }
      opts.maxRetries = n;
    } else {
      throw new Error(`Unknown argument: ${arg}`);
    }
  }
  if (!opts.paperDir) {
    throw new Error("Missing required --paper-dir <path>");
  }
  if (opts.newVersion && opts.updateMetadataOnly) {
    throw new Error("Cannot combine --new-version and --update-metadata-only");
  }
  if (opts.skipPublish && opts.updateMetadataOnly) {
    throw new Error("Cannot combine --skip-publish and --update-metadata-only");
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

const LATEX_SYMBOL_MAP = [
  [/\\iff(?![A-Za-z])/g, "\u21d4"],
  [/\\implies(?![A-Za-z])/g, "\u21d2"],
  [/\\rightarrow(?![A-Za-z])|\\to(?![A-Za-z])/g, "\u2192"],
  [/\\leftarrow(?![A-Za-z])/g, "\u2190"],
  [/\\times(?![A-Za-z])/g, "\u00d7"],
  [/\\cdot(?![A-Za-z])/g, "\u00b7"],
  [/\\pm(?![A-Za-z])/g, "\u00b1"],
  [/\\leq?(?![A-Za-z])/g, "\u2264"],
  [/\\geq?(?![A-Za-z])/g, "\u2265"],
  [/\\neq?(?![A-Za-z])/g, "\u2260"],
  [/\\approx(?![A-Za-z])/g, "\u2248"],
  [/\\sim(?![A-Za-z])/g, "\u223c"],
  [/\\succ(?![A-Za-z])/g, "\u227b"],
  [/\\prec(?![A-Za-z])/g, "\u227a"],
  [/\\infty(?![A-Za-z])/g, "\u221e"],
  [/\\partial(?![A-Za-z])/g, "\u2202"],
  [/\\nabla(?![A-Za-z])/g, "\u2207"],
  [/\\top(?![A-Za-z])/g, "\u22a4"],
  [/\\alpha(?![A-Za-z])/g, "\u03b1"],
  [/\\beta(?![A-Za-z])/g, "\u03b2"],
  [/\\gamma(?![A-Za-z])/g, "\u03b3"],
  [/\\delta(?![A-Za-z])/g, "\u03b4"],
  [/\\Delta(?![A-Za-z])/g, "\u0394"],
  [/\\varepsilon(?![A-Za-z])|\\epsilon(?![A-Za-z])/g, "\u03b5"],
  [/\\theta(?![A-Za-z])/g, "\u03b8"],
  [/\\Theta(?![A-Za-z])/g, "\u0398"],
  [/\\kappa(?![A-Za-z])/g, "\u03ba"],
  [/\\lambda(?![A-Za-z])/g, "\u03bb"],
  [/\\Lambda(?![A-Za-z])/g, "\u039b"],
  [/\\mu(?![A-Za-z])/g, "\u03bc"],
  [/\\nu(?![A-Za-z])/g, "\u03bd"],
  [/\\pi(?![A-Za-z])/g, "\u03c0"],
  [/\\rho(?![A-Za-z])/g, "\u03c1"],
  [/\\sigma(?![A-Za-z])/g, "\u03c3"],
  [/\\Sigma(?![A-Za-z])/g, "\u03a3"],
  [/\\tau(?![A-Za-z])/g, "\u03c4"],
  [/\\varphi(?![A-Za-z])|\\phi(?![A-Za-z])/g, "\u03c6"],
  [/\\Phi(?![A-Za-z])/g, "\u03a6"],
  [/\\omega(?![A-Za-z])/g, "\u03c9"],
  [/\\Omega(?![A-Za-z])/g, "\u03a9"],
  [/\\(?:cos|sin|tan|ln|log|exp)(?![A-Za-z])/g, (m) => m.slice(1)],
];

const BLACKBOARD_MAP = { Z: "\u2124", R: "\u211d", C: "\u2102", N: "\u2115", Q: "\u211a" };

export function cleanLatexText(text, { html = false } = {}) {
  if (!text) return "";
  let s = text;
  // Preserve escaped \$ before stripping math delimiters
  s = s.replace(/\\\$/g, "\u0000DOLLAR\u0000");
  // Remove citation/reference and layout-only macros
  s = s.replace(/\\(?:cite|citep|citet|ref|eqref)\{[^{}]*\}/g, "");
  s = s.replace(/\\(?:noindent|centering|medskip|bigskip|smallskip)\b/g, "");
  // Convert common LaTeX accents
  s = s
    .replace(/\\v\{r\}/g, "\u0159")
    .replace(/\\v\{R\}/g, "\u0158")
    .replace(/\\'e/g, "\u00e9")
    .replace(/\\'\{e\}/g, "\u00e9")
    .replace(/\\`e/g, "\u00e8")
    .replace(/\\"([ou])/gi, (_, c) => ({ o: "\u00f6", O: "\u00d6", u: "\u00fc", U: "\u00dc" })[c])
    .replace(/\\c\{c\}/g, "\u00e7")
    .replace(/\\dot\{([^{}]+)\}/g, "$1\u0307");
  // Convert blackboard bold and square roots
  s = s.replace(/\\mathbb\{([A-Z])\}/g, (_, ch) => BLACKBOARD_MAP[ch] ?? ch);
  s = s.replace(/\\sqrt\{([^{}]*)\}/g, "\u221a($1)");
  // Unwrap formatting and math-font macros iteratively from innermost braces outward
  const unwrapRe =
    /\\(?:textbf|texttt|text|textrm|textsc|mbox|mathcal|mathrm|mathbf|mathit|operatorname)\{([^{}]*)\}/g;
  const italicRe = /\\(?:emph|textit)\{([^{}]*)\}/g;
  for (let i = 0; i < 8; i++) {
    let next = s.replace(unwrapRe, "$1");
    next = next.replace(italicRe, html ? "<em>$1</em>" : "$1");
    if (next === s) break;
    s = next;
  }
  for (const [re, replacement] of LATEX_SYMBOL_MAP) {
    s = s.replace(re, replacement);
  }
  if (html) {
    s = s
      .replace(/_\{([^{}]+)\}/g, "<sub>$1</sub>")
      .replace(/\^\{([^{}]+)\}/g, "<sup>$1</sup>")
      .replace(/_([A-Za-z0-9*\u0370-\u03ff]+)/g, "<sub>$1</sub>")
      .replace(/\^([A-Za-z0-9+\-\u0370-\u03ff\u22a4]+)/g, "<sup>$1</sup>");
  }
  s = s
    .replace(/\$/g, "")
    .replace(/\u0000DOLLAR\u0000/g, "$")
    .replace(/\\\\/g, " ")
    .replace(/---/g, "\u2014")
    .replace(/--/g, "\u2013")
    .replace(/~/g, " ")
    .replace(/\\[,;: ]/g, " ")
    .replace(/\\%/g, "%")
    .replace(/\\&/g, "&")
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

const defaultSleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

export function isWafBlockedResponse(status, contentType, bodyText) {
  if (status !== 403) return false;
  const ct = (contentType ?? "").toLowerCase();
  if (ct.includes("text/html")) return true;
  return WAF_BODY_RE.test(bodyText ?? "");
}

export function parseRetryAfterMs(headerValue, nowMs = Date.now()) {
  if (!headerValue) return null;
  const trimmed = String(headerValue).trim();
  if (!trimmed) return null;
  if (/^\d+(?:\.\d+)?$/.test(trimmed)) {
    const secs = Number(trimmed);
    return Number.isFinite(secs) && secs >= 0 ? Math.ceil(secs * 1000) : null;
  }
  const dateMs = Date.parse(trimmed);
  if (Number.isFinite(dateMs)) {
    return Math.max(0, dateMs - nowMs);
  }
  return null;
}

export function parseRateLimitResetDelayMs(headers, nowMs = Date.now()) {
  if (!headers || typeof headers.get !== "function") return null;
  const remRaw = headers.get("x-ratelimit-remaining");
  const resetRaw = headers.get("x-ratelimit-reset");
  if (remRaw === null || resetRaw === null) return null;
  const remaining = Number.parseInt(String(remRaw).trim(), 10);
  const resetVal = Number(String(resetRaw).trim());
  if (!Number.isFinite(remaining) || remaining > 0) return null;
  if (!Number.isFinite(resetVal) || resetVal <= 0) return null;

  let resetAtMs;
  if (resetVal > 1e12) {
    resetAtMs = resetVal;
  } else if (resetVal > 1e9) {
    resetAtMs = resetVal * 1000;
  } else {
    resetAtMs = nowMs + resetVal * 1000;
  }
  const waitMs = Math.ceil(resetAtMs - nowMs);
  if (waitMs <= 0) return 0;
  return Math.min(waitMs + 250, MAX_BACKOFF_WAIT_MS);
}

export function computeRetryDelayMs({
  attempt,
  minDelayMs = DEFAULT_DELAY_MS,
  retryAfterHeader = null,
  rateLimitResetWaitMs = null,
  nowMs = Date.now(),
  random = Math.random,
}) {
  const baseMs = Math.max(minDelayMs, 1000);
  const expMs = baseMs * 2 ** attempt;
  const jitterMs = Math.floor(random() * 500);
  let delayMs = expMs + jitterMs;

  const retryAfterMs = parseRetryAfterMs(retryAfterHeader, nowMs);
  if (retryAfterMs !== null) {
    delayMs = Math.max(delayMs, retryAfterMs + jitterMs);
  }
  if (rateLimitResetWaitMs !== null && rateLimitResetWaitMs > 0) {
    delayMs = Math.max(delayMs, rateLimitResetWaitMs);
  }
  return Math.min(delayMs, MAX_BACKOFF_WAIT_MS);
}

function isTransientNetworkError(err) {
  if (!err || typeof err !== "object") return false;
  if (err.name === "TimeoutError" || err.name === "AbortError") return true;
  const code = err.cause && typeof err.cause === "object" ? err.cause.code : err.code;
  if (typeof code === "string" && TRANSIENT_NETWORK_CODES.has(code)) return true;
  return err instanceof TypeError && /fetch failed/i.test(err.message);
}

export function createZenodoClient({
  minDelayMs = DEFAULT_DELAY_MS,
  maxRetries = DEFAULT_MAX_RETRIES,
  timeoutMs = REQUEST_TIMEOUT_MS,
  fetchImpl = fetch,
  sleep = defaultSleep,
  now = () => Date.now(),
  random = Math.random,
  warn = (msg) => console.warn(msg),
} = {}) {
  let nextAllowedAtMs = 0;

  async function request(url, { method = "GET", token, body, rawBytes } = {}) {
    const headers = {
      Authorization: `Bearer ${token}`,
      "User-Agent": USER_AGENT,
    };
    let fetchBody;
    if (body !== undefined) {
      headers["Content-Type"] = "application/json";
      headers.Accept = "application/json";
      fetchBody = JSON.stringify(body);
    } else if (rawBytes !== undefined) {
      headers["Content-Type"] = "application/octet-stream";
      fetchBody = rawBytes;
    } else {
      headers.Accept = "application/json";
    }

    for (let attempt = 0; attempt <= maxRetries; attempt++) {
      const waitMs = nextAllowedAtMs - now();
      if (waitMs > 0) {
        if (waitMs > minDelayMs) {
          warn(`Rate-limit pacing: waiting ${waitMs}ms before ${method} ${url}`);
        }
        await sleep(waitMs);
      }

      let res;
      try {
        res = await fetchImpl(url, {
          method,
          headers,
          body: fetchBody,
          signal: AbortSignal.timeout(timeoutMs),
        });
      } catch (err) {
        if (minDelayMs > 0) {
          nextAllowedAtMs = Math.max(nextAllowedAtMs, now() + minDelayMs);
        }
        if (attempt < maxRetries && isTransientNetworkError(err)) {
          const retryWaitMs = computeRetryDelayMs({
            attempt,
            minDelayMs,
            nowMs: now(),
            random,
          });
          warn(
            `Transient error on ${method} ${url} (${err.message}); retrying in ${retryWaitMs}ms (${attempt + 1}/${maxRetries})`,
          );
          await sleep(retryWaitMs);
          nextAllowedAtMs = now();
          continue;
        }
        throw err;
      }

      const contentType = res.headers.get("content-type") ?? "";
      const resetWaitMs = parseRateLimitResetDelayMs(res.headers, now());
      if (minDelayMs > 0) {
        nextAllowedAtMs = Math.max(nextAllowedAtMs, now() + minDelayMs);
      }
      if (resetWaitMs !== null && resetWaitMs > 0) {
        nextAllowedAtMs = Math.max(nextAllowedAtMs, now() + resetWaitMs);
      }

      if (res.ok) {
        if (res.status === 204) return null;
        return contentType.includes("application/json") ? res.json() : res.text();
      }

      const text = await res.text();
      if (isWafBlockedResponse(res.status, contentType, text)) {
        throw new Error(
          `Zenodo ${method} ${url} blocked by WAF (HTTP 403 / unusual traffic). Failing fast with zero retries to protect IP reputation. Use .github/workflows/publish-zenodo.yml or upload manually via https://zenodo.org.`,
        );
      }

      if (RETRYABLE_STATUS_CODES.has(res.status) && attempt < maxRetries) {
        const retryWaitMs = computeRetryDelayMs({
          attempt,
          minDelayMs,
          retryAfterHeader: res.headers.get("retry-after"),
          rateLimitResetWaitMs: resetWaitMs,
          nowMs: now(),
          random,
        });
        warn(
          `Zenodo ${method} ${url} returned HTTP ${res.status}; retrying in ${retryWaitMs}ms (${attempt + 1}/${maxRetries})`,
        );
        await sleep(retryWaitMs);
        nextAllowedAtMs = now();
        continue;
      }

      throw new Error(`Zenodo ${method} ${url} failed (${res.status}): ${text}`);
    }
  }

  return { request };
}

const defaultClient = createZenodoClient();

export async function zenodoRequest(url, options = {}) {
  return defaultClient.request(url, options);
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
  const title = cleanLatexText(rawTitle, { html: false });
  const rawDesc = metaObj?.description || extractAbstract(texContent) || title;
  const description = cleanLatexText(rawDesc, { html: true });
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
    console.log(
      `[dry-run] Pacing: delayMs=${opts.delayMs}, maxRetries=${opts.maxRetries}, skipPublish=${opts.skipPublish}`,
    );
    if (opts.skipPublish) {
      console.log(
        `[dry-run] Would compile ${pdfFileName} and upload to bucket (--skip-publish: leaving as draft).`,
      );
    } else {
      console.log(`[dry-run] Would compile ${pdfFileName}, upload to bucket, and publish.`);
    }
    return;
  }

  const token = process.env.ZENODO_TOKEN?.trim();
  if (!token) {
    throw new Error("ZENODO_TOKEN is not set in environment.");
  }

  const client = createZenodoClient({
    minDelayMs: opts.delayMs,
    maxRetries: opts.maxRetries,
  });

  let depId;
  let bucketUrl;
  let reservedDoi;

  if (existingDepId) {
    const existing = await client.request(`${baseUrl}/api/deposit/depositions/${existingDepId}`, {
      token,
    });
    if (existing.submitted === true) {
      if (opts.updateMetadataOnly) {
        console.log(`Updating metadata on published deposition ${existingDepId}...`);
        await client.request(`${baseUrl}/api/deposit/depositions/${existingDepId}/actions/edit`, {
          method: "POST",
          token,
        });
        await client.request(`${baseUrl}/api/deposit/depositions/${existingDepId}`, {
          method: "PUT",
          token,
          body: { metadata },
        });
        const republished = await client.request(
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
      const nv = await client.request(
        `${baseUrl}/api/deposit/depositions/${existingDepId}/actions/newversion`,
        { method: "POST", token },
      );
      const draftUrl = nv.links?.latest_draft;
      if (!draftUrl) throw new Error("Zenodo newversion response missing links.latest_draft");
      const draft = await client.request(draftUrl, { token });
      depId = draft.id;
      bucketUrl = draft.links?.bucket;
      reservedDoi = draft.metadata?.prereserve_doi?.doi;
      await client.request(`${baseUrl}/api/deposit/depositions/${depId}`, {
        method: "PUT",
        token,
        body: { metadata: { ...metadata, prereserve_doi: true } },
      });
    } else {
      console.log(`Reusing unpublished draft deposition ${existingDepId}...`);
      depId = existing.id;
      bucketUrl = existing.links?.bucket;
      reservedDoi = existing.metadata?.prereserve_doi?.doi ?? existingDoi;
      await client.request(`${baseUrl}/api/deposit/depositions/${depId}`, {
        method: "PUT",
        token,
        body: { metadata: { ...metadata, prereserve_doi: true } },
      });
    }
  } else {
    console.log("1. Creating draft deposition with prereserve_doi=true...");
    const created = await client.request(`${baseUrl}/api/deposit/depositions`, {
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
  await client.request(`${bucketUrl}/${pdfFileName}`, {
    method: "PUT",
    token,
    rawBytes: pdfBytes,
  });

  if (opts.skipPublish) {
    console.log(
      `5. --skip-publish set. Draft left at: ${baseUrl}/deposit/${depId} (reserved DOI: ${reservedDoi})`,
    );
    return;
  }

  console.log(`5. Publishing deposition ${depId}...`);
  const published = await client.request(
    `${baseUrl}/api/deposit/depositions/${depId}/actions/publish`,
    { method: "POST", token },
  );
  console.log(`Published! Live DOI: https://doi.org/${published.doi}`);
}

const isDirectExecution =
  process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url;

if (isDirectExecution) {
  main().catch((err) => {
    console.error(err.message);
    process.exit(1);
  });
}
