// `obtain-key`: the command that fetches the public X-API-Key at run time.
// No key is bundled, so this path must never invent one — every failure mode
// below asserts that it fails loudly instead.

import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CredentialStore } from "../src/cli/credentials.js";
import { run } from "../src/cli/run.js";
import { JobsucheClient } from "@maschinenlesbar.org/jobsuche-client/internal/client";
import type { CliDeps } from "../src/cli/io.js";
import type { HttpRequest, HttpResponse } from "@maschinenlesbar.org/jobsuche-client/internal/http";
import { API_KEY_ENV_VAR, KEY_SOURCE_URL, obtainKey, shellQuoteSingle } from "@maschinenlesbar.org/jobsuche-client/internal/obtain-key";
import {
  JobsucheError,
  JobsucheNetworkError,
  JobsucheParseError,
  JobsucheValidationError,
} from "@maschinenlesbar.org/jobsuche-client/internal/errors";
import { makeMockTransport, rawResponse } from "./helpers.js";

const README = [
  "# jobsuche-api",
  "",
  "```bash",
  'curl -H "X-API-Key: jobboerse-jobsuche" https://rest.arbeitsagentur.de/...',
  "```",
].join("\n");

function makeCli(responder: (req: HttpRequest) => HttpResponse) {
  const out: string[] = [];
  const err: string[] = [];
  const mt = makeMockTransport(responder);
  const deps: CliDeps = {
    io: { out: (s) => out.push(s), err: (s) => err.push(s) },
    createClient: (opts) => new JobsucheClient({ ...opts, transport: mt.transport }),
    env: {},
    transport: mt.transport,
  };
  return { deps, out, err, mt };
}

test("obtainKey reads the key from the published source", async () => {
  const mt = makeMockTransport(() => rawResponse(README, "text/plain"));
  const result = await obtainKey({ transport: mt.transport });
  assert.equal(result.key, "jobboerse-jobsuche");
  assert.equal(result.sourceUrl, KEY_SOURCE_URL);
  assert.equal(mt.last().url, KEY_SOURCE_URL);
  assert.equal(mt.last().method, "GET");
});

test("obtainKey throws when the source is unreachable", async () => {
  const mt = makeMockTransport(() => rawResponse("nope", "text/plain", 503));
  await assert.rejects(() => obtainKey({ transport: mt.transport }), JobsucheError);
});

test("obtainKey throws when the source no longer states a key", async () => {
  const mt = makeMockTransport(() => rawResponse("# readme with no key", "text/plain"));
  await assert.rejects(() => obtainKey({ transport: mt.transport }), JobsucheParseError);
});

test("obtain-key prints only the key on stdout, provenance on stderr", async () => {
  const cli = makeCli(() => rawResponse(README, "text/plain"));
  const code = await run(["obtain-key"], cli.deps);
  assert.equal(code, 0);
  assert.deepEqual(cli.out, ["jobboerse-jobsuche"]);
  assert.match(cli.err.join("\n"), new RegExp(KEY_SOURCE_URL.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")));
});

test("obtain-key --save stores the key, replaces the old one and prints nothing on stdout", async () => {
  const dir = mkdtempSync(join(tmpdir(), "jobsuche-save-"));
  try {
    const store = new CredentialStore(join(dir, "jobsuche", "credentials"));
    store.set("api-key", "an-older-key");
    // Nothing obtained, nothing stored.
    const failing = makeCli(() => rawResponse("# no key here", "text/plain"));
    assert.equal(await run(["obtain-key", "--save"], { ...failing.deps, credentials: () => store }), 1);
    assert.equal(store.stored("api-key")?.value, "an-older-key");

    const cli = makeCli(() => rawResponse(README, "text/plain"));
    assert.equal(await run(["obtain-key", "--save"], { ...cli.deps, credentials: () => store }), 0);
    assert.equal(store.stored("api-key")?.value, "jobboerse-jobsuche");
    assert.deepEqual(cli.out, []);
    assert.match(cli.err.join("\n"), /INFO  \[jobsuche\.config\] Stored api-key \(\*\*\*\*\) in .*credentials\.$/m);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("obtain-key --save with --export, or without a credentials file, fails before any request", async () => {
  const both = makeCli(() => rawResponse(README, "text/plain"));
  assert.equal(await run(["obtain-key", "--save", "--export"], both.deps), 2);
  const none = makeCli(() => rawResponse(README, "text/plain"));
  assert.equal(await run(["obtain-key", "--save"], none.deps), 1);
  for (const cli of [both, none]) {
    assert.equal(cli.mt.calls.length, 0);
    assert.deepEqual(cli.out, []);
  }
});

test("obtain-key --export emits a quoted, eval-safe export line", async () => {
  const cli = makeCli(() => rawResponse(README, "text/plain"));
  const code = await run(["obtain-key", "--export"], cli.deps);
  assert.equal(code, 0);
  assert.deepEqual(cli.out, [`export ${API_KEY_ENV_VAR}='jobboerse-jobsuche'`]);
});

test("a quote in the source never escapes into the shell", async () => {
  // The key pattern accepts no whitespace, quote or backtick, so a payload that
  // needs any of them cannot even be captured; what is left before the quote ("a")
  // is not in the key format, so nothing is printed at all.
  const cli = makeCli(() => rawResponse(`X-API-Key: a'$(touch /tmp/pwned)'b`, "text/plain"));
  const code = await run(["obtain-key", "--export"], cli.deps);
  assert.notEqual(code, 0);
  assert.deepEqual(cli.out, []);
});

test("a quote-free shell payload is not taken for a key", async () => {
  const cli = makeCli(() => rawResponse("X-API-Key: a$(id)b", "text/plain"));
  const code = await run(["obtain-key", "--export"], cli.deps);
  assert.notEqual(code, 0);
  assert.deepEqual(cli.out, []);
});

test("shellQuoteSingle keeps a payload inert inside single quotes", () => {
  // Single-quoted, so `eval` treats $(id) as literal text, not a substitution.
  assert.equal(shellQuoteSingle("a$(id)b"), "'a$(id)b'");
  assert.equal(shellQuoteSingle("a'b"), `'a'\\''b'`);
});

// The pattern took the first non-blank token after "X-API-Key:", so control
// characters reached the terminal and a placeholder example was printed as the key.
test("obtainKey skips placeholders and control characters", async () => {
  const ESC = String.fromCharCode(0x1b);
  const BEL = String.fromCharCode(0x07);
  for (const bad of [`X-API-Key: ${ESC}]0;PWN${BEL}abc`, "X-API-Key: <key>", "curl -H X-API-Key: $KEY"]) {
    const mt = makeMockTransport(() => rawResponse(bad, "text/plain"));
    await assert.rejects(() => obtainKey({ transport: mt.transport }), JobsucheParseError, bad);
    const withReal = makeMockTransport(() => rawResponse(`${bad}\n${README}`, "text/plain"));
    assert.equal((await obtainKey({ transport: withReal.transport })).key, "jobboerse-jobsuche", bad);
  }
});

test("obtainKey reads the README's clientId line and ignores prose", async () => {
  const doc = [
    "Die Authentifizierung funktioniert über die clientId:",
    "",
    "**clientId:** jobboerse-jobsuche",
    "",
    "Bei folgenden GET-requests ist die clientId als Header-Parameter 'X-API-Key' zu übergeben.",
    'Falls client_id nicht funktioniert kann man stattdessen "X-API-KEY: jobboerse-jobsuche" verwenden',
    README,
  ].join("\n");
  const mt = makeMockTransport(() => rawResponse(doc, "text/plain"));
  assert.equal((await obtainKey({ transport: mt.transport })).key, "jobboerse-jobsuche");
});

test("obtainKey refuses a source that states two different keys", async () => {
  const mt = makeMockTransport(() => rawResponse(`**clientId:** jobboerse-other\n${README}`, "text/plain"));
  await assert.rejects(() => obtainKey({ transport: mt.transport }), /conflicting keys \(jobboerse-other, jobboerse-jobsuche\)/);
});

test("obtain-key needs no configured key and sends none", async () => {
  const cli = makeCli(() => rawResponse(README, "text/plain"));
  const code = await run(["obtain-key"], cli.deps);
  assert.equal(code, 0);
  assert.equal(cli.mt.last().headers?.["X-API-Key"], undefined);
});

test("a failing obtain-key exits non-zero rather than printing a guess", async () => {
  const cli = makeCli(() => rawResponse("", "text/plain", 404));
  const code = await run(["obtain-key"], cli.deps);
  assert.notEqual(code, 0);
  assert.deepEqual(cli.out, []);
});

test("obtainKey rejects a non-http(s) source URL before the transport sees it", async () => {
  for (const sourceUrl of ["file:///etc/passwd", "ftp://example.org"]) {
    const mt = makeMockTransport(() => rawResponse(README, "text/plain"));
    await assert.rejects(() => obtainKey({ transport: mt.transport, sourceUrl }), JobsucheValidationError);
    assert.equal(mt.calls.length, 0);
  }
});

// obtain-key had no timeout unless --timeout was given and no size cap at all,
// so a stalled or endless source hung `eval "$(jobsuche obtain-key --export)"`.
test("obtainKey applies the client's default timeout and size cap", async () => {
  const mt = makeMockTransport(() => rawResponse(README, "text/plain"));
  await obtainKey({ transport: mt.transport });
  assert.equal(mt.last().timeoutMs, 30_000);
  assert.equal(mt.last().maxResponseBytes, 100 * 1024 * 1024);
});

test("obtainKey takes explicit limits, and 0 turns one off", async () => {
  const mt = makeMockTransport(() => rawResponse(README, "text/plain"));
  await obtainKey({ transport: mt.transport, timeoutMs: 5000, maxResponseBytes: 100_000 });
  assert.equal(mt.last().timeoutMs, 5000);
  assert.equal(mt.last().maxResponseBytes, 100_000);
  // The cap holds even for a transport that ignores it (the engine checks the body).
  await assert.rejects(
    obtainKey({ transport: mt.transport, maxResponseBytes: 10 }),
    // A JobsucheNetworkError still; its own class says the server answered (03 Bug 3 of 2026-10-21).
    (e: unknown) => e instanceof JobsucheNetworkError && e.name === "JobsucheResponseTooLargeError" && /maxResponseBytes \(10 bytes/.test(e.message),
  );
  await obtainKey({ transport: mt.transport, timeoutMs: 0, maxResponseBytes: 0 });
  assert.equal("timeoutMs" in mt.last(), false);
  assert.equal("maxResponseBytes" in mt.last(), false);
});

test("obtain-key passes --timeout and --max-response-bytes to the request", async () => {
  const cli = makeCli(() => rawResponse(README, "text/plain"));
  assert.equal(await run(["--timeout", "1234", "--max-response-bytes", "100000", "obtain-key"], cli.deps), 0);
  assert.equal(cli.mt.last().timeoutMs, 1234);
  assert.equal(cli.mt.last().maxResponseBytes, 100000);
});

function redirectTo(location: string, status = 301): HttpResponse {
  return { status, headers: { location }, body: Buffer.alloc(0) };
}

// raw.githubusercontent.com answers a renamed repository with a 301, which
// obtain-key reported as "Could not read the key source (HTTP 301)".
test("obtainKey follows a same-origin redirect and cites the final URL", async () => {
  const moved = "https://raw.githubusercontent.com/bundesAPI/jobsuche/main/README.md";
  const mt = makeMockTransport((req) => (req.url === KEY_SOURCE_URL ? redirectTo(moved) : rawResponse(README, "text/plain")));
  const result = await obtainKey({ transport: mt.transport });
  assert.equal(result.key, "jobboerse-jobsuche");
  assert.equal(result.sourceUrl, moved);
  assert.equal(mt.calls.length, 2);
});

test("obtainKey does not follow a redirect to another host", async () => {
  const mt = makeMockTransport(() => redirectTo("https://evil.example/README.md", 302));
  await assert.rejects(() => obtainKey({ transport: mt.transport }), /HTTP 302/);
  assert.equal(mt.calls.length, 1);
});

test("obtainKey stops a redirect loop", async () => {
  const mt = makeMockTransport(() => redirectTo(KEY_SOURCE_URL));
  await assert.rejects(() => obtainKey({ transport: mt.transport }), /HTTP 301/);
  assert.equal(mt.calls.length, 6);
});

// 2026-10-05 sweep, 04 Bug 1 / note 7: with a fetch transport the cross-origin hop
// happened inside fetch, and obtainKey cited the original URL as the source of a key
// read from another host.
test("obtainKey tells the transport not to follow redirects and rejects one it followed anyway", async () => {
  const mt = makeMockTransport((req) => ({ ...rawResponse(README, "text/plain"), url: req.url }));
  await obtainKey({ transport: mt.transport });
  assert.equal(mt.last().redirect, "manual");
  const elsewhere = makeMockTransport(() => ({ ...rawResponse(README, "text/plain"), url: "https://evil.example/README.md" }));
  await assert.rejects(obtainKey({ transport: elsewhere.transport }), (e: unknown) => {
    assert.ok(e instanceof Error && e.name === "JobsucheNetworkError", String(e));
    assert.match((e as Error).message, /another origin/);
    return true;
  });
});

test("obtainKey sends a source's userinfo as Basic auth, never in the URL", async () => {
  const mt = makeMockTransport(() => rawResponse(README, "text/plain"));
  const result = await obtainKey({ transport: mt.transport, sourceUrl: "https://ci:pw-s3cret@mirror.example/README.md" });
  assert.equal(mt.last().url, "https://mirror.example/README.md");
  assert.equal(mt.last().headers?.["Authorization"], `Basic ${Buffer.from("ci:pw-s3cret").toString("base64")}`);
  assert.equal(result.sourceUrl, "https://mirror.example/README.md");
});

// 2026-10-05 sweep, 04 Bug 6: `YOUR-API-KEY.`, `...`, `e.g.`, `xxx`, `-` and `--help`
// passed the old shape check and were printed as the key (exit 0).
test("obtainKey accepts only a value in the documented key format, never a placeholder", async () => {
  const lines = [
    "X-API-Key: YOUR-API-KEY.",
    "X-API-Key: your-api-key",
    "clientId: ...",
    "clientId: e.g.",
    "X-API-Key: xxx",
    "X-API-Key: xxx-xxx-xxx",
    "clientId: -",
    "clientId: --help",
    "clientId: <your-client-id>",
    "X-API-Key: $JOBSUCHE_API_KEY",
    "X-API-Key: ABCDEF-123456",
    "clientId: a-b",
  ];
  for (const line of lines) {
    const mt = makeMockTransport(() => rawResponse(line, "text/plain"));
    await assert.rejects(() => obtainKey({ transport: mt.transport }), JobsucheParseError, line);
    // Next to the real key, the placeholder is skipped and the real key wins.
    const both = makeMockTransport(() => rawResponse(`${line}\n${README}`, "text/plain"));
    assert.equal((await obtainKey({ transport: both.transport })).key, "jobboerse-jobsuche", line);
  }
  // The CLI prints nothing on stdout and exits non-zero for a placeholder-only source.
  const cli = makeCli(() => rawResponse("X-API-Key: YOUR-API-KEY.", "text/plain"));
  assert.notEqual(await run(["obtain-key"], cli.deps), 0);
  assert.deepEqual(cli.out, []);
});

test("a key source behind Basic auth: a transport's text echoing its credentials keeps none of their forms (security audit class D)", async () => {
  // Only `user:password@` was cut from the text; the Basic value, the decoded pair and the
  // password alone, as a server or a proxy echoes them, stayed in the message.
  const pw = "s3cret-Pw";
  const basic = Buffer.from(`alice:${pw}`, "latin1").toString("base64");
  const transport = async (): Promise<HttpResponse> => {
    throw new Error(`denied: Basic ${basic} (alice:${pw}) ${pw}`);
  };
  const err = await obtainKey({ sourceUrl: `https://alice:${pw}@mirror.example/key`, transport }).catch((caught: unknown) => caught);
  assert.ok(err instanceof JobsucheNetworkError, String(err));
  for (const secret of [basic, `alice:${pw}`, pw]) assert.ok(!err.message.includes(secret), err.message);
  // A refused charset is quoted without the source's password.
  const charset = await obtainKey({
    sourceUrl: `https://alice:${pw}@mirror.example/key`,
    transport: async () => rawResponse("x", `text/plain; charset=x-${pw}`),
  }).catch((caught: unknown) => caught);
  assert.ok(charset instanceof JobsucheParseError && /charset/.test(charset.message), String(charset));
  assert.ok(!charset.message.includes(pw), charset.message);
});

test("a key source behind Basic auth: a credential echoed in a redirect's Location never names the request (security audit class D2)", async () => {
  // A password a query spells anew once resolved (`'` as %27): scrubbed as sent, then resolved.
  const pw = "pä\"s's-W0rd";
  const base = `https://alice:${encodeURIComponent(pw)}@mirror.example/key`;
  const percentDecoded = (text: string): string =>
    text.replace(/(?:%[0-9a-fA-F]{2})+/g, (run) => {
      try {
        return decodeURIComponent(run);
      } catch {
        return run;
      }
    });
  for (const location of [`/login?pw=${pw}`, `/login?pw=${encodeURIComponent(pw)}`, `/${encodeURIComponent(`alice:${pw}`)}/key`]) {
    // Followed (same origin) and then a 500, a loop, a reset naming the URL, or the key: the
    // source named is the followed one, as shown.
    for (const then of ["500", "302", "reset", "key"] as const) {
      let calls = 0;
      const transport = async (req: HttpRequest): Promise<HttpResponse> => {
        calls += 1;
        if (calls === 1 || then === "302") return { status: 302, headers: { location }, body: Buffer.alloc(0) };
        if (then === "reset") throw Object.assign(new Error(`socket hang up (${req.url})`), { code: "ECONNRESET" });
        return then === "key" ? rawResponse(README, "text/plain") : rawResponse("", "text/plain", 500);
      };
      const result = await obtainKey({ sourceUrl: base, transport }).catch((caught: unknown) => caught);
      const seen = percentDecoded(result instanceof Error ? result.message : (result as { sourceUrl: string }).sourceUrl);
      assert.ok(then === "key" ? !(result instanceof Error) : result instanceof JobsucheError, String(result));
      assert.ok(!seen.includes(pw), `${location} ${then}: ${seen}`);
    }
  }
});
