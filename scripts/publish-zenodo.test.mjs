import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  cleanLatexText,
  computeRetryDelayMs,
  createZenodoClient,
  DEFAULT_DELAY_MS,
  DEFAULT_MAX_RETRIES,
  isWafBlockedResponse,
  MAX_BACKOFF_WAIT_MS,
  parseArgs,
  parseRateLimitResetDelayMs,
  parseRetryAfterMs,
  USER_AGENT,
} from "./publish-zenodo.mjs";

function makeResponse(status, body, headers = {}) {
  const normalizedHeaders = new Headers(headers);
  const bodyStr = typeof body === "string" ? body : JSON.stringify(body);
  return new Response(bodyStr, { status, headers: normalizedHeaders });
}

describe("parseArgs", () => {
  it("applies expected defaults", () => {
    const opts = parseArgs(["--paper-dir", "papers/demo"]);
    assert.equal(opts.paperDir, "papers/demo");
    assert.equal(opts.delayMs, DEFAULT_DELAY_MS);
    assert.equal(opts.maxRetries, DEFAULT_MAX_RETRIES);
    assert.equal(opts.skipPublish, false);
    assert.equal(opts.dryRun, false);
    assert.equal(opts.sandbox, false);
  });

  it("parses --delay-ms, --max-retries, and --skip-publish", () => {
    const opts = parseArgs([
      "--paper-dir",
      "papers/demo",
      "--delay-ms",
      "0",
      "--max-retries",
      "5",
      "--skip-publish",
    ]);
    assert.equal(opts.delayMs, 0);
    assert.equal(opts.maxRetries, 5);
    assert.equal(opts.skipPublish, true);
  });

  it("rejects invalid --delay-ms and --max-retries values", () => {
    assert.throws(() => parseArgs(["--paper-dir", "p", "--delay-ms", "-1"]), /--delay-ms/);
    assert.throws(() => parseArgs(["--paper-dir", "p", "--delay-ms", "abc"]), /--delay-ms/);
    assert.throws(() => parseArgs(["--paper-dir", "p", "--delay-ms"]), /Missing value/);
    assert.throws(() => parseArgs(["--paper-dir", "p", "--max-retries", "-1"]), /--max-retries/);
    assert.throws(() => parseArgs(["--paper-dir", "p", "--max-retries", "11"]), /--max-retries/);
    assert.throws(() => parseArgs(["--paper-dir", "p", "--max-retries", "1.5"]), /--max-retries/);
    assert.throws(
      () => parseArgs(["--paper-dir", "p", "--skip-publish", "--update-metadata-only"]),
      /Cannot combine --skip-publish and --update-metadata-only/,
    );
  });
});

describe("header & rate-limit helpers", () => {
  it("parses Retry-After integer seconds and HTTP dates", () => {
    assert.equal(parseRetryAfterMs("7", 1_000_000), 7000);
    assert.equal(parseRetryAfterMs("0", 1_000_000), 0);
    const futureDate = new Date(1_000_000 + 4500).toUTCString();
    assert.ok(parseRetryAfterMs(futureDate, 1_000_000) >= 4000);
    assert.equal(parseRetryAfterMs("invalid", 1_000_000), null);
  });

  it("parses X-RateLimit-Remaining=0 and X-RateLimit-Reset cleanly with cap", () => {
    const nowMs = 1_700_000_000_000;
    const headers = new Headers({
      "X-RateLimit-Remaining": "0",
      "X-RateLimit-Reset": String(Math.floor(nowMs / 1000) + 5),
    });
    assert.equal(parseRateLimitResetDelayMs(headers, nowMs), 5250);

    const hugeReset = new Headers({
      "X-RateLimit-Remaining": "0",
      "X-RateLimit-Reset": String(Math.floor(nowMs / 1000) + 600),
    });
    assert.equal(parseRateLimitResetDelayMs(hugeReset, nowMs), MAX_BACKOFF_WAIT_MS);

    const remainingOk = new Headers({
      "X-RateLimit-Remaining": "12",
      "X-RateLimit-Reset": String(Math.floor(nowMs / 1000) + 5),
    });
    assert.equal(parseRateLimitResetDelayMs(remainingOk, nowMs), null);
  });

  it("computes bounded jittered backoff honoring Retry-After", () => {
    const delay = computeRetryDelayMs({
      attempt: 0,
      minDelayMs: 1500,
      retryAfterHeader: "10",
      random: () => 0.5,
    });
    assert.equal(delay, 10_250);

    const capped = computeRetryDelayMs({
      attempt: 3,
      minDelayMs: 1500,
      retryAfterHeader: "300",
      random: () => 0,
    });
    assert.equal(capped, MAX_BACKOFF_WAIT_MS);
  });

  it("detects HTML 403 and WAF unusual traffic challenges", () => {
    assert.equal(isWafBlockedResponse(403, "text/html; charset=utf-8", "<html>blocked</html>"), true);
    assert.equal(
      isWafBlockedResponse(403, "text/plain", "Request blocked due to unusual traffic."),
      true,
    );
    assert.equal(isWafBlockedResponse(403, "application/json", '{"message":"Forbidden"}'), false);
    assert.equal(isWafBlockedResponse(429, "text/html", "<html>rate limited</html>"), false);
  });
});

describe("createZenodoClient", () => {
  it("sets User-Agent and Accept: application/json for JSON/GET and omits Accept for rawBytes", async () => {
    const seenCalls = [];
    const client = createZenodoClient({
      minDelayMs: 0,
      fetchImpl: async (url, init) => {
        seenCalls.push({ url, init });
        return makeResponse(200, { ok: true }, { "content-type": "application/json" });
      },
      sleep: async () => {},
    });

    await client.request("https://zenodo.org/api/deposit/depositions", { token: "tok" });
    await client.request("https://zenodo.org/api/bucket/file.pdf", {
      method: "PUT",
      token: "tok",
      rawBytes: Buffer.from("pdf"),
    });

    assert.equal(seenCalls.length, 2);
    assert.equal(seenCalls[0].init.headers["User-Agent"], USER_AGENT);
    assert.equal(seenCalls[0].init.headers.Accept, "application/json");
    assert.ok(seenCalls[0].init.signal instanceof AbortSignal);

    assert.equal(seenCalls[1].init.headers["User-Agent"], USER_AGENT);
    assert.equal(seenCalls[1].init.headers["Content-Type"], "application/octet-stream");
    assert.equal(seenCalls[1].init.headers.Accept, undefined);
  });

  it("paces sequential requests by minDelayMs and waits when X-RateLimit-Remaining reaches 0", async () => {
    let fakeNow = 1_700_000_000_000;
    const sleeps = [];
    let callNum = 0;

    const client = createZenodoClient({
      minDelayMs: 1500,
      now: () => fakeNow,
      sleep: async (ms) => {
        sleeps.push(ms);
        fakeNow += ms;
      },
      warn: () => {},
      fetchImpl: async () => {
        callNum++;
        if (callNum === 1) {
          return makeResponse(200, { step: 1 }, { "content-type": "application/json" });
        }
        if (callNum === 2) {
          return makeResponse(
            200,
            { step: 2 },
            {
              "content-type": "application/json",
              "X-RateLimit-Remaining": "0",
              "X-RateLimit-Reset": String(Math.floor(fakeNow / 1000) + 4),
            },
          );
        }
        return makeResponse(200, { step: 3 }, { "content-type": "application/json" });
      },
    });

    await client.request("https://zenodo.org/api/1", { token: "tok" });
    await client.request("https://zenodo.org/api/2", { token: "tok" });
    await client.request("https://zenodo.org/api/3", { token: "tok" });

    assert.deepEqual(sleeps, [1500, 3750]);
  });

  it("retries 429 with Retry-After and transient 503 with bounded backoff", async () => {
    let fakeNow = 1_700_000_000_000;
    const sleeps = [];
    const statuses = [429, 503, 200];

    const client = createZenodoClient({
      minDelayMs: 1500,
      maxRetries: 3,
      now: () => fakeNow,
      random: () => 0,
      sleep: async (ms) => {
        sleeps.push(ms);
        fakeNow += ms;
      },
      warn: () => {},
      fetchImpl: async () => {
        const status = statuses.shift();
        if (status === 429) {
          return makeResponse(429, "Too Many Requests", {
            "content-type": "text/plain",
            "Retry-After": "3",
          });
        }
        if (status === 503) {
          return makeResponse(503, "Service Unavailable", { "content-type": "text/plain" });
        }
        return makeResponse(200, { id: 42 }, { "content-type": "application/json" });
      },
    });

    const result = await client.request("https://zenodo.org/api/deposit/depositions", {
      token: "tok",
    });
    assert.deepEqual(result, { id: 42 });
    assert.deepEqual(sleeps, [3000, 3000]);
  });

  it("fails fast with zero retries on WAF 403 HTML / unusual traffic block", async () => {
    let calls = 0;
    const sleeps = [];
    const client = createZenodoClient({
      minDelayMs: 1500,
      maxRetries: 3,
      sleep: async (ms) => sleeps.push(ms),
      fetchImpl: async () => {
        calls++;
        return makeResponse(
          403,
          "<html><body>We detected unusual traffic from your IP</body></html>",
          { "content-type": "text/html" },
        );
      },
    });

    await assert.rejects(
      () => client.request("https://zenodo.org/api/deposit/depositions", { token: "tok" }),
      (err) => {
        assert.match(err.message, /blocked by WAF/);
        assert.match(err.message, /\.github\/workflows\/publish-zenodo\.yml/);
        return true;
      },
    );
    assert.equal(calls, 1);
    assert.deepEqual(sleeps, []);
  });

  it("fails cleanly when maxRetries is exhausted on 502", async () => {
    let calls = 0;
    const sleeps = [];
    const client = createZenodoClient({
      minDelayMs: 500,
      maxRetries: 2,
      random: () => 0,
      sleep: async (ms) => sleeps.push(ms),
      warn: () => {},
      fetchImpl: async () => {
        calls++;
        return makeResponse(502, "Bad Gateway", { "content-type": "text/plain" });
      },
    });

    await assert.rejects(
      () => client.request("https://zenodo.org/api/deposit/depositions", { token: "tok" }),
      /failed \(502\): Bad Gateway/,
    );
    assert.equal(calls, 3);
    assert.deepEqual(sleeps, [1000, 2000]);
  });

  it("cleanLatexText strips macros cleanly", () => {
    assert.equal(
      cleanLatexText("\\textbf{Hello} -- \\emph{world}\\cite{k1} 100\\%"),
      "Hello \u2013 world 100%",
    );
  });
});
