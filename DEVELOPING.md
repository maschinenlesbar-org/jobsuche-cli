# Developing & integrating

This document covers `jobsuche-cli` as a **TypeScript library**, plus its
architecture, testing and release setup. If you just want to use the
command-line tool, start with the **[README](README.md)** and
**[Usage.md](Usage.md)** instead.

The package ships both a CLI (`jobsuche`) and a typed API client
(`JobsucheClient`) for the
[Bundesagentur für Arbeit Jobsuche API](https://jobsuche.api.bund.dev/)
(`rest.arbeitsagentur.de/jobboerse/jobsuche-service`).

**Design goals**

- **Zero runtime HTTP dependencies** — built on Node's built-in `http`/`https` (no axios, no fetch polyfill).
- **One small dependency** for the CLI: [`commander`](https://github.com/tj/commander.js).
- **Strongly typed** — typed search params, listing summaries and the client options.
- **Well tested** — unit tests on Node's built-in test runner (`node --test`), every HTTP response mocked.

## Build from source

```bash
npm install
npm run build        # compiles every workspace (tsc -b) to its dist/
```

Run the locally built CLI without a global install:

```bash
node apps/cli/dist/src/cli/index.js --help    # or: npm start -- --help
# or, after `npm link --workspace apps/cli`:
jobsuche --help
```

## Library usage

```ts
import { JobsucheClient, JobsucheApiError } from "@maschinenlesbar.org/jobsuche-cli";

const client = new JobsucheClient({ apiKey: "jobboerse-jobsuche" });

const page = await client.search({ was: "Informatiker", wo: "Berlin", size: 10 });
const first = page.ergebnisliste?.[0]; // absent when nothing matched
const detail = first ? await client.details(first.referenznummer) : undefined;

// Override the key if you have your own:
const custom = new JobsucheClient({ apiKey: "my-key" });

try {
  await client.details("does-not-exist");
} catch (err) {
  if (err instanceof JobsucheApiError) console.error(err.status, err.detail);
}
```

### Client options

```ts
new JobsucheClient({
  apiKey: "jobboerse-jobsuche",   // X-API-Key — required; no default is bundled
  baseUrl: "https://rest.arbeitsagentur.de",
  timeoutMs: 15_000,
  maxRetries: 3,
  maxResponseBytes: 50 << 20,
  userAgent: "my-app/1.0",
  transport: customTransport,
});
```

Every optional field of the option types (`JobsucheClientOptions`, `EngineOptions`,
`JobSearchParams`, `SearchOptions`, `ObtainKeyOptions`) is declared `?: T | undefined`,
and an option given as `undefined` means its default, as an omitted one does. So
`{ apiKey: process.env.JOBSUCHE_API_KEY }` compiles in a consumer that sets
`exactOptionalPropertyTypes` (`packages/client/test/types.test.ts` compiles one).

### Methods

`client.search(params)` (`/pc/v6/jobs`; the listings are `ergebnisliste`, keyed by
`referenznummer`) and `client.details(refnr)` (`/pc/v4/jobdetails`). `details` takes a
reference number (`refnr`, e.g. `"10001-1002716922-S"` or a purely numeric
`"1002716922"`) and base64-encodes it into the API's `encryptedJobCode` for you.
An already-encoded `encryptedJobCode` is detected (by exact base64 round-trip to
a refnr: a digit first, then printable ASCII, so the `_` and `:` of live refnrs
pass too; not charset sniffing) and passed through unchanged. An empty/whitespace `refnr`
is rejected before any request. The same rule is exported: `refnrOf(value)` is the reference
number a value names (a code decoded), `jobCode(value)` the code its details are requested by;
the MCP server's `getJob` answers and links the refnr and cites the code it sent.

### What the library rejects

The client checks its input before any request and rejects with a
`JobsucheValidationError` (`Invalid <name>: <reason>`); the CLI applies the same
rules (exit `2`). The checks are exported from the package root, so a caller can
run them up front.

- **Request values, by kind** (decision D8 of the 2026-10-21 round, the kit's rules). Every
  value that goes into a request passes one library function for its kind. The four text
  filters (`was`, `wo`, `berufsfeld`, `arbeitgeber`) and the string value of a parameter sent
  with `allowUnknownParams` are **text**: `textProblem` refuses a value that is blank — empty,
  only whitespace, or only invisible characters and combining marks (`isBlank`): dropping it
  would silently widen the search or run it unfiltered —, a lone surrogate, a control
  character other than TAB/LF/CR and a format character other than ZWJ/ZWNJ (a zero-width
  space, a soft hyphen, a bidi control), and they go out trimmed and in composed Unicode, NFC
  (`normalizeText`, applied by `normalizeSearchParams` before the check, so a value blank once
  trimmed is still refused): a pasted `" München\n"` or a decomposed "München" (u plus
  U+0308) searches the same as `München`. Leave a filter out (`undefined`) to not filter by
  it. The reference number of `details()` and the name of an unknown parameter are
  **tokens**: `tokenProblem` refuses the same and every control or format character, and the
  refnr goes out as `normalizeToken` makes it (trimmed, NFC), then base64-encoded. This API
  has no list option; `splitList`/`listProblem` (a comma list item by item, an empty item
  refused and named) are exported for library callers, as the kit has them. Codes and numbers
  are never text-normalised. Each refusal quotes the value visibly (`quoteValue`).
  `woNote` compares the place in NFC on both sides.
- **Numeric search parameters out of range.** `veroeffentlichtseit` must be an
  integer `0`..`MAX_VEROEFFENTLICHT_SEIT` (100; the API ignores a larger value and
  returns the unfiltered set), `angebotsart` one of `ANGEBOTSART_CODES` (1, 2, 4, 34;
  any other code gets a false empty result), `page` an integer `>= 1` (the API
  answers `page=0` with HTTP 400), `umkreis` an integer `0`..`MAX_UMKREIS` (200; the
  API answers 201 and above with HTTP 400), and `size` a non-negative integer.
  `NaN`, `Infinity` and fractions are rejected too (`validateSearchParams`,
  `intRangeProblem`, `angebotsartProblem`). The CLI's `--veroeffentlicht-seit`,
  `--angebotsart` and `--page` parsers use the same constants and rules.
- **Unknown search parameters.** `search()` rejects a key that is not one of
  `SEARCH_PARAMS` (`searchParamKeyProblem`): the API ignores a name it doesn't
  know (`wos`, `Was`, `extra`) and answers with the unfiltered set. A filter the
  client does not model (`befristung`, `arbeitszeit`, from the facets) can still be
  sent with `search(params, { allowUnknownParams: true })`, as one string, number
  or boolean; `__proto__` and `constructor` never. The CLI makes a repeated option
  (`--wo Berlin --wo Hamburg`, `onceOnly`) and `--zeitarbeit` with
  `--no-zeitarbeit` usage errors instead of "last one wins".
  `apps/cli/test/conformance-p10-strict-filters.test.ts` is the shared check.
- **Wrong-typed input.** `search()` takes an object (a string or a number used to
  run the search unfiltered); a text filter must be a string, `zeitarbeit` a
  boolean (`"false"` used to be sent as given). `details()` takes a non-blank
  string (`refnrProblem`; `undefined`, a number or an object used to fail as a raw
  `TypeError`). The client and `obtainKey()` take an options object (or nothing);
  `apiKey` must be a string, `defaultHeaders` an object, `transport` and `sleep`
  functions. Every such input is a `JobsucheValidationError`, never a raw
  `TypeError` or `RangeError`.
- **Engine options out of range** (constructor, and `obtainKey()`): see *Engine
  option ranges* below.
- **A malformed base URL** (constructor). `baseUrl` must be an absolute http(s)
  URL, checked on the raw value: no surrounding or inner whitespace or control
  characters (`new URL()` would silently trim them), no query and no fragment, no
  backslash (WHATWG ends an http(s) host at one, so `https://u:pw@a.example\@b.example` is
  a.example to the parser and b.example to code that reads the text; the message never
  quotes the value), and the scheme followed by exactly `//` and the host (`http:host`,
  `http:/host`, `http:///host`, which WHATWG repairs silently into `http://host`:
  `Expected an absolute http(s) URL ("https://" and the host).`) (`baseUrlProblem`,
  `validateBaseUrl`). Requests go to the base URL as WHATWG parses it (`validateBaseUrl`
  returns its `href` without trailing slashes): the host lower-cased, a default port dropped,
  the path percent-encoded where WHATWG does it; messages show that spelling and a custom
  transport gets it. `credentialsIn` reads a userinfo where WHATWG does: after any slashes and
  backslashes a special scheme skips (`http:///u:pw@h`, `https:\\u:pw@h`, `http:u:pw@h`), up to
  a backslash too. Only `undefined` selects `DEFAULT_BASE_URL`. `obtainKey()`
  checks its `sourceUrl` with the same rule, a query allowed (`httpUrlProblem`).
  A path prefix and userinfo are fine, but a `%` in the userinfo must start a
  valid escape (`%25` for a literal one): Node decodes it for the Authorization
  header and would otherwise fail at request time. Userinfo is never echoed in a
  message: a value typed without `<scheme>://` (`alice:pw@host`, `T0ken:@host`, which parse
  as a URL whose scheme is the user name, lower-cased) is refused as `Expected an absolute
  http(s) URL.` without naming that scheme, and one that doesn't parse at all
  (`my_user:pw@host`) is quoted with its userinfo as `***@`. The
  CLI's `--base-url` parser calls the same rule. This is a configuration error, not
  a `JobsucheNetworkError`: the default transport keeps that class for its per-hop
  scheme check, which also covers redirect targets.
- **An API key that cannot be sent** (constructor). `apiKey` is trimmed first; a
  blank key means "no key", and a key with an inner control character or a
  character above U+00FF is rejected (`headerValueProblem`).
- **Header values that cannot be sent** (constructor, and `obtainKey()`).
  `userAgent` and every `defaultHeaders` value must be non-blank, free of C0
  control characters (tab allowed) and DEL, and within Latin-1
  (`headerValueProblem`); header names must be HTTP tokens (`headerNameProblem`).
  Only `undefined` selects `DEFAULT_USER_AGENT`, in the client and in
  `obtainKey()` alike; a blank `userAgent` is rejected rather than replaced. The
  CLI's `--user-agent` parser calls the same rule.

## Authentication internals

The API requires a static, publicly-documented `X-API-Key` (`jobboerse-jobsuche`)
on every request. The key is **not bundled** — pass it via `apiKey` (library),
`--api-key` (CLI) or one of the sources below; a blank/whitespace key is treated as absent (header
omitted), and the API then answers `401`/`403`. The `JobsucheClient` constructor
owns the key's normalisation: it trims the key (a key read from a file keeps its
trailing newline), checks the trimmed key with `headerValueProblem` and sends it,
so `apiKey`, `--api-key` and `JOBSUCHE_API_KEY` give the same `X-API-Key` header or
the same `JobsucheValidationError` (CLI exit `2`; a key from a file that cannot be used exits `1`).

Finding the key is the apps' job, with one function of the client, `resolveCredentials`
([`credentials.ts`](packages/client/src/credentials.ts), internal, not part of the library's public
surface), so that the CLI and the MCP server agree. Precedence: *command line > environment variable or its `_FILE` > `$CREDENTIALS_DIRECTORY` > credentials file > none*. The later sources are not
even read once one gives a key, and a key that cannot be used is an error naming its source, never a
reason to try the next. What differs per API (the name, the variable, the rule for a value) is
[`credentials-spec.ts`](packages/client/src/credentials-spec.ts); the rest is the workspace's shared
kit, the same file in every CLI that needs a credential.

- **The credentials file** (`jobsuche config`): JSON of name → value or `{ "helper": "<command>" }`,
  0600 in a 0700 directory, replaced atomically under a lock. It reaches the CLI through
  `CliDeps.credentials`, which only `defaultDeps` sets, and the server only when it runs from its
  bin: a test never reads a user's file.
- **A `_FILE` or systemd credential** is a regular file of at most 4 KiB, in UTF-8, one trailing line
  break dropped. Its owner and mode are not checked: an orchestrator mounts it as root's, 0444, or
  through a link.
- **A helper** runs through `/bin/sh -c` without stdin, 60 s at most; the first line counts. Only one
  the user stored is ever run; nothing here asks a keychain by itself. Its stderr goes to the terminal in
  the CLI, nowhere in the server, whose stderr is the log.
- **Secrets**: a value is handed to `CliDeps.addSecret` before it is checked, and replaced in every
  record from then on.
- **`config set`** reads through `CliIO.readSecret` (`readSecretFrom` in the CLI's `credentials.ts`:
  raw mode without echo on a terminal, the whole input from a pipe, at most 64 KiB either way), never
  from argv. On a terminal it drops escape sequences (arrow keys, bracketed-paste markers), keeps
  every other character (so a tab is refused, as from a pipe) and refuses a paste with more after its
  first line break. `obtain-key --save` stores through the same function.
- **The 401/403 hint**: `action()` records where the key came from in `CliDeps.keyPlace`, so the ERROR
  names the source of the key that was sent, and the empty-403 hint knows whether one was sent.

Prefer the `JOBSUCHE_API_KEY` env var over `--api-key`: a value passed on the
command line is visible to other local users through the process table (`ps`) and
is recorded in shell history. The customary key for this API is public, so the
exposure is low, but the env var is the recommended path and the `--help` text
says so. The key is only ever carried as a request header — never placed in a URL,
log line, error message, or output — and is stripped on a cross-origin redirect.

**Secrets in the CLI's output** (`redactionFor`, `withRedactedOutput` and
`usageErrorMask` in `run.ts`). Commander echoes a rejected value in its usage errors
and names an unknown command, surplus argument or unknown option as typed, so `run()`
wraps `deps.io` first and gives the log the stderr redactor, applied to each message.
The userinfo of every URL argument (`credentialsIn`, which finds it whether the value
parses or not, then `redactCredentials`) becomes `***@` on stdout and stderr. Only a
URL with a scheme counts (a bare `a:b@c` is a search text, a place or a User-Agent as often
as a credential), except as the `--base-url` value; it is found anywhere in an argument
(`urlsWithin`, linear: each `://` found with indexOf, at most 64 URLs per argument), not only
at its start, since a text filter is sent trimmed: a padded
`" https://user:pw@host"`, one after a dash or inside a phrase reached the request URL, the
`--wo` note and the dash-guard refusal; the `--api-key` value and the `JOBSUCHE_API_KEY` value become
`***` on stderr (`redactSecrets`) — not on stdout, where `obtain-key` prints the
key. The forms a server echoes a userinfo back in are replaced too: the `Basic` value
and the decoded `user:password` on stdout and stderr, the password alone (4 characters
or more; for a user name without a password, `TOKEN@host`, the token, sent as Basic
`TOKEN:`) on stderr only, since it may well occur in the data. A key read from the
credentials file becomes a secret of the run the moment it is
read (`deps.addSecret`, by `action()`, `config get` and `config set`), like the flag and
the env value. `config get --reveal` alone writes through the unredacted stdout
(`io.outRaw`): the value as stored is what was asked for, and the run's redaction (a
credential from a flag that happens to occur in it) would hand a script a wrong value. Commander's own error text additionally masks every argv token that is not a
short value, a lower-case word or an option name (`OrgKey-55` → `Org…`, a URL →
the URL without userinfo), so a key pasted where a command belongs is never
echoed; an `--api-key` value there is `***`. The value of `--log-format`, a format
name, is shown as typed (the record escapes it). An invalid `JOBSUCHE_API_KEY` is
reported by the variable's name and the reason, without the value.
`apps/cli/test/conformance-p1-cli-redaction.test.ts` is the shared check (ten passwords,
seven URL shapes, every echo path, plus the key by flag, by environment and typed
without its flag).

A base URL (`--base-url`, and the environment variable where the CLI reads one) is read as
a URL however its scheme is typed (`typedUrlCredentials`): missing (`alice:pw@host`) or
mistyped (`http//alice:pw@host`, the colon left out, whose userinfo is everything between the
first slashes and the last `@`), so commander's echo of a refused one shows no password.

The key is publicly documented and can be fetched out-of-band (for CI or local
live testing — never from production) with the bundled script:

```bash
npm run obtain-key                                      # prints the current public key
JOBSUCHE_API_KEY="$(npm run --silent obtain-key)" jobsuche search --was Informatiker
```

`obtainKey()` (the `obtain-key` command) reads the key from the upstream
[bundesAPI README](https://github.com/bundesAPI/jobsuche-api) at run time. It
accepts only a value in the documented key format (`keyFormatProblem`:
lower-case letters and digits in hyphen-joined words, 8–64 characters, as the
published key has always been) and never a placeholder (`YOUR-API-KEY.`,
`your-api-key`, `xxx`, `...`, `e.g.`), a flag (`-`, `--help`), `<key>`, `$KEY` or a
value with control characters: such a value is skipped, and a source that states
no real key makes the command fail (non-zero exit, nothing on stdout) rather than
print a non-key that would make every request fail as the ambiguous empty 403.
After a same-origin redirect, the result (and the CLI's stderr note) names the
document the key was actually read from.

**Redirect safety.** When the API issues a redirect that crosses an origin
boundary (a different scheme, host, or port — `http:` → `https:` included), the
client **drops the credentials** (`X-API-Key`, the base URL's userinfo,
`Authorization`, `Cookie`) for the rest of the chain, so your key is never
forwarded to another host; see *Credentials per hop* below. Same-origin redirects
keep the key.

## Architecture

The repository is an **npm workspace** with two folders: `apps/` holds the programs it
publishes, `packages/` the libraries they are built from.

```
package.json         # private workspace manifest: no version, never packed
apps/cli/            # @maschinenlesbar.org/jobsuche-cli — the published package
  package.json       # its version, bin, files (no workspace package in dependencies)
  src/index.ts       # library entry: re-exports @maschinenlesbar.org/jobsuche-client
  src/cli/           # the CLI (below)
  test/              # CLI tests and every conformance-*.test.ts
packages/client/     # @maschinenlesbar.org/jobsuche-client — private, shipped inside the CLI's tarball
  src/               # the API client (below)
  test/              # tests that only touch the client, + the transport helpers and fixtures (recorded.ts: recorded answers)
apps/mcp/            # @maschinenlesbar.org/jobsuche-mcp — the MCP server, released with the CLI
packages/log/        # the log records (text/jsonl), shared by both apps
tools/image/         # the container images of both apps (build, push, smoke, SBOM)
tools/interop/       # the built MCP server against the official MCP client (own lockfile)
tools/pack/          # prepack/postpack: ship the client (dist/node_modules) and commander in the tarball
tools/bump.mjs       # version bump + commit + tag of every published app (npm run bump)
tools/sbom/          # the CycloneDX SBOM tool, own lockfile (release.yml's sbom job only)
tsconfig.docs.json   # TypeDoc only: the package entry, with the client read from its sources
```

- **The client is its own package** so the MCP app shares it with the CLI. It is
  never published on its own: `apps/cli`'s `prepack` copies it into
  `apps/cli/dist/node_modules/`, where the CLI's imports find it, and the tarball ships it
  as plain files — so npm lists only commander (bundled) as a dependency, never the
  private client. `apps/cli/package.json` therefore doesn't name the client; prepack finds
  it through `apps/cli/tsconfig.json`'s project references. The library
  entry re-exports the client's `"."`, so `import { JobsucheClient } from
  "@maschinenlesbar.org/jobsuche-cli"` is unchanged.
- **The client's exports:** `"."` is the public library surface (`src/index.ts`);
  `"./internal/*"` maps to any module (`…/jobsuche-client/internal/engine`) for what
  the CLI needs beyond that; `"./test/*"` reaches the client's test helpers and fixtures from
  the CLI's tests (not bundled). Only `"."` is part of the library.
- **Dependencies point one way:** the app depends on the client, the client on nothing
  in the workspace. `obtainKey()` (fetching the published key document), the credentials
  file's store and the lookup of the key are client code, which both apps use; the `obtain-key` and `config` commands are
  the CLI's.
- **The version lives in `apps/cli/package.json`** (and, the same, in `apps/mcp/package.json`).
  The root has none; a plain `npm version` at the root is refused. Release with
  `npm run bump -- <patch|minor|major>`, which bumps every published app together, commits (the
  bare version as the message) and tags `vX.Y.Z`.
- **TypeScript:** `tsconfig.base.json` holds the compiler options; every workspace has a
  `tsconfig.json` (`src/`) and a `tsconfig.test.json` (`test/`), and the root
  `tsconfig.json`/`tsconfig.test.json` reference them, built with `tsc -b`.

The client (`packages/client/src/`) and the CLI (`apps/cli/src/`):

```
packages/client/src/
    types.ts     # Stellenangebot / JobSearchResult (the /pc/v6/jobs shape) + search params
    query.ts     # dependency-free query-string builder
    validate.ts  # input rules (Problem functions) + assertValid, shared by library and CLI
    http.ts      # the Transport interface + default node:http/https transport
    engine.ts    # URL building, retry/backoff, redirects (strips creds cross-origin), default headers (auth), decoding, errors
    errors.ts    # JobsucheError / JobsucheApiError / JobsucheNetworkError / JobsucheParseError / JobsucheValidationError
    client.ts    # JobsucheClient — search + details over the engine (injects X-API-Key)
    obtain-key.ts # obtainKey(): reads the public key from the document it is published in
    credentials.ts # the credentials file, secret files, helpers, resolveCredentials (internal)
    credentials-spec.ts # this API's credential: name, variable, flag, rule (internal)
    operations.ts # the skills' use cases: findJobs / watchEmployer / scanMarket / searchJobs
    index.ts     # the client's public surface (the library entry re-exports it)
apps/cli/src/cli/
    io.ts        # injectable I/O seam (stdout/stderr, secret prompt) + injectable env + credentials file, the logger and the clock
    log.ts       # the stderr log: records with ts, level, topic; --log-format text|jsonl
    credentials.ts # reading a secret without argv (prompt, stdin), storing one
    limits.ts    # the container's cgroup limits (memory -> response cap, pids)
    shared.ts    # option parsers, global-option resolver (incl. --api-key), JSON renderer
    commands/    # search / details, obtain-key, config
    program.ts   # assembles the commander program from injectable deps
    run.ts       # parses argv -> exit code (no process.exit; testable)
    index.ts     # #! bin shim
```

**Design notes**

- The engine accepts `defaultHeaders` that are merged into every request — the seam used to inject the `X-API-Key`. The CLI surfaces it as `--api-key` (or another source of the key, found by `action()`).
- On a cross-origin redirect the engine strips credential headers (`X-API-Key`/`Authorization`/`Cookie`) so the key never leaks to another host.
- The HTTP layer is a single `Transport` function; the default uses `node:http`/`node:https` and tests inject a mock.
- The CLI is built around injectable `CliDeps`, so the whole program can be driven in-process by tests.

### Library / technical terms

**API client.** [`JobsucheClient`](packages/client/src/client.ts) — the typed wrapper
over the API (`search` + `details`). Usable as a library independently of the
CLI.

**Request engine.** [`RequestEngine`](packages/client/src/engine.ts) — builds URLs,
serialises queries, applies retry/backoff, follows redirects (stripping
credentials cross-origin), decodes JSON/raw responses and maps errors. Sits
between the client and the transport. `DEFAULT_BASE_URL` is
`https://rest.arbeitsagentur.de`. Caps response size (`maxResponseBytes`,
default 100 MiB) to defend against memory exhaustion.

**Transport.** A single function `(HttpRequest) => Promise<HttpResponse>`
([`http.ts`](packages/client/src/http.ts)). The default (`nodeHttpTransport`) uses
Node's built-in `http`/`https`; tests inject a mock. This is the only HTTP seam.

**The transport contract is enforced by the engine** (`exchange()` in
`engine.ts`, used for every hop and by `obtainKey()`), so the documented limits
hold for any transport a library user writes (`fetch`, a node:http wrapper, a
test double), not only the built-in one:

- `timeoutMs`: the request carries an `AbortSignal` (`HttpRequest.signal`) that
  fires at the deadline, with the timeout error as its reason; the call rejects then
  (`JobsucheNetworkError`) whether the transport stops or not. The built-in transport
  stops with the signal's reason, and for a signal some other caller aborted (the MCP
  server's tool call: its deadline, a cancellation) it says "Request aborted by its
  caller before it finished", never a timeout it didn't have.
- `maxResponseBytes`: checked on the body that came back; the message names the
  option and the CLI flag. Over the cap is a `JobsucheResponseTooLargeError` (a
  `JobsucheNetworkError`, with the cap in `maxResponseBytes`), from the default transport and
  from the engine alike: the API was reached and answered, so the CLI says that and names
  `--max-response-bytes` instead of "could not reach the API".
- Response shapes: `headers` may be a plain object with names in any case, a
  `Headers` instance or a `Map` (read lower-cased, into a record without a prototype, so a
  header named `__proto__` is an ordinary one); `body` may be a Buffer, any
  ArrayBuffer view (a `Uint8Array`, from any realm), an ArrayBuffer or a string.
  A missing or non-HTTP status, no headers or no body is a `JobsucheNetworkError`.
- Whatever a transport throws (a `TypeError: fetch failed`, a string, `null`, a
  synchronous throw) becomes a `JobsucheNetworkError` naming the request, the
  original as `cause`. Every network error reads `<METHOD> <url> failed: <reason>`
  (userinfo never in it): a reset, a timeout (the transport's or the engine's
  deadline), the size cap, a refused connection and a DNS failure alike, and
  `obtainKey()`'s name the key source's URL the same way.
- A reset connection (`ECONNRESET`, `EPIPE`, `ECONNABORTED`, undici's
  `UND_ERR_SOCKET`, anywhere in the `cause` chain; `isTransientNetworkError`) is
  retried like a 503 for a GET, within `maxRetries`. A refused connection, a DNS
  failure or a timeout is not.
- Each retry is announced: the engine option `onRetry(event: RetryEvent)` (exported type:
  `{ retry` (1-based), `maxRetries`, `delayMs`, `status?` (absent for a reset), `url` (userinfo
  redacted) `}`) is called once per retry right before the sleep, never when there is none, and
  a throw in it is swallowed. The CLI's `action()` sets it to log one `WARN` record of
  `jobsuche.http`, `HTTP 503 from <host>: retry 1 of 3 in 2 s` (`retryMessage`; host only, whole
  seconds, ms under 1 s). Tests: `packages/client/test/engine.test.ts`, `apps/cli/test/retry-log.test.ts`.
- An answer delivered changed (invalid text replaced with U+FFFD, see *Text is never changed
  silently*) is reported through the engine option `onWarning(message)`; the CLI logs it as a
  `WARN` record of `jobsuche.api`.
- `transport`, `sleep`, `onRetry` and `onWarning` must be functions (else `JobsucheValidationError`).

`apps/cli/test/conformance-p5-transport-contract.test.ts` is the shared check;
`apps/cli/test/conformance-p8-p9-p13-responses-and-errors.test.ts` covers the charset, the
response shapes and the wrong-typed inputs.

**Secrets in library objects and errors.** The engine keeps the base URL and the
default headers (the `X-API-Key`) in real `#private` fields, so `console.log`,
`util.inspect` and `JSON.stringify` of a client never show the key or a
base-URL password. Server and transport text is scrubbed of them before it
reaches an error (`secretScrubber`, `scrubCause`), together with the forms a server
echoes a userinfo back in (the `Basic` value, in Latin-1 as the engine sends it and in UTF-8,
the decoded `user:password`, the password alone from 4 characters, or the user name when there
is no password, a token sent as Basic `TOKEN:`: `echoedCredentialForms`):
an error body that echoes the request, a transport message such as fetch's "Request cannot be
constructed from a URL that includes credentials: http://user:pw@…", and the `cause` chain.
The key is a credential header's value whole (an inner space included) and after a scheme
(`Bearer <token>`); the userinfo is taken as typed and as WHATWG spells it in the request URL
(`p%22%C3%A4` for a typed `p"ä`), and every form also percent-encoded, as a server puts it into
a URL it quotes. A `detail` is scrubbed again once decoded (a JSON escape, `\"` or `\u00e4`, hid
an echo from the scrub of the body as sent), and `JobsucheApiError.body` stays as sent (scrubbed)
unless it is JSON with an escape whose decoded text still holds a secret: then it is the decoded
JSON written again with the secret replaced (`scrubBody`; `""` for such a body too deeply nested
to write again). A value the client quotes from a 2xx answer is scrubbed before it is cut: the
text of an error envelope a shape error quotes (`searchResultProblem`/`jobDetailsProblem` take
the engine's scrub), the place `JobsucheClient.woNote` names, the number literal, the
Content-Type and charset, and a non-JSON body's snippet. API code quotes a server value with
`RequestEngine.quoteServerValue` (scrubbed, then `quoteValue`) and stores one with
`scrubServerValue`. URLs
in messages go through `redactUrl`, which also cuts the userinfo out of a value
that doesn't parse. `obtainKey()` names a `user:password@` source as `***@` in its
errors and in `sourceUrl`, and scrubs every echoed form of its userinfo from them. `apps/cli/test/conformance-p2-library-redaction.test.ts` is the
shared check.

**Default headers.** The engine merges `defaultHeaders` into every request —
the seam that injects `X-API-Key`. Because no default key is bundled, the CLI
omits the header entirely when no source gives one.

**Credentials per hop.** The engine attaches the credentials itself, per hop:
the credential headers (`X-API-Key`, `Authorization`, `Cookie`) and the base
URL's userinfo, sent as `Authorization: Basic` (`splitUserinfo`) — a transport
never sees a URL with userinfo. They go to the start URL's origin only: a
same-origin redirect (a relative or an absolute `Location`) keeps them; one to
another scheme, host or port drops them for the rest of the chain, `http:` →
`https:` on the same host included, and `RawResponse.credentialsDropped` /
`JobsucheApiError.credentialsDropped` record where. A `401`/`403` after that names
the redirect (`credentialsDroppedHint`: "use an https base URL (…)" for
http→https), and the CLI prints that instead of its key hints (still exit `3`).
`HttpRequest.redirect` is `"manual"`: a transport must not follow redirects
(`fetch(url, { redirect: req.redirect })`). If it does and reports the final URL
(`HttpResponse.url`, fetch's `response.url`) on another origin, the request fails
as a `JobsucheNetworkError` (`followedElsewhere`) instead of being trusted; a
transport that follows redirects and reports nothing cannot be detected, so pass
`redirect` through. A non-http(s) `Location` (`file:`, `data:`) is never followed.
`obtainKey()` applies the same rules to its source (same-origin redirects only).
After a redirect, every message (and `onRetry`'s `url`, a `JobsucheApiError`'s `url` and
`location`, `credentialsDropped.to`) names the request as the engine shows it, not as it was
sent: the `Location` with the base URL's credentials and the API key scrubbed as the server
sent it, then resolved (`shownTarget`; `obtainKey` does the same for a source's credentials,
its `sourceUrl` too). Resolving first would spell an echoed password anew (`'` as `%27` in a
query), which no scrub matches. A transport's text that names the URL it was given has it
replaced by the shown one. The request itself still goes to the `Location` as sent.
A base URL on plain `http:` to a host other than loopback (`localhost`, `127.0.0.0/8`,
`::1`) gets one stderr warning per run, before the first request (`cleartextProblem`,
exported), a `WARN` record of `jobsuche.http`: `requests to <host> are sent unencrypted (http:, not https:)`, or naming
"the API key" / "the base URL's credentials" when they travel — never their value. Help,
version and usage errors never warn; `cleartextCredentialsProblem` stays as a deprecated
alias.
`apps/cli/test/conformance-p3-redirect-credentials.test.ts` is the shared check.

**Retry / backoff.** Transient `429` (rate limit) and `503` responses are
retried automatically, up to `maxRetries` / `--max-retries` (default 2, at most
`MAX_RETRIES`, 10). `JobsucheApiError` exposes `isRetryable` (true for
`429`/`503`). Each retry waits `retryDelayMs * attempt` (linear; `retryDelayMs`
defaults to 200 and is at most `MAX_RETRY_AFTER_MS`, 30 000), or the server's
`Retry-After` when that is longer (`parseRetryAfter`: delay-seconds or an
IMF-fixdate; a malformed value falls back to the backoff). A `Retry-After` can
lengthen a wait, never shorten it, so `Retry-After: 0` or a date in the past is
no zero-delay burst. One above `MAX_RETRY_AFTER_MS` is **not retried at all**: the
`JobsucheApiError` surfaces at once and its message names the requested wait
("the server asked to wait 3600 s (Retry-After) … retrying sooner won't help").
Until 0.2.0 this repo ignored `Retry-After` (11 requests in 11 s against a
server asking for an hour); it now follows the portfolio default, failing early
above the cap rather than waiting it, because the BA gateway should not be asked
again inside the window it named.
`apps/cli/test/conformance-p6-retry-policy.test.ts` is the shared check.

**Server text in messages** (an error `detail`, a Content-Type, a charset, a redirect
target, a transport's text) goes through `sanitizeServerText` (engine.ts): it reads at most
the first 16 384 characters, drops whole terminal escape sequences (an OSC title goes with
its sequence), the remaining C0/C1 controls and DEL and every format character, and folds
whitespace to one line, each step a linear regex replace (a 16 MB error detail, cleaned one
character at a time, exhausted a small heap). Answer text the engine rebuilds (`scanNumbers`,
the lone-surrogate repair) is put together in a `TextBuilder` (errors.ts), never one `+=`
per piece. The detail is then cut at 500 characters ("…"; a quoted error envelope or body snippet at 200), never
inside a surrogate pair (`cutText`), so the message stays well-formed; any other value
an own message quotes from a server answer or the user's input (a redirect target, a
charset or Content-Type, a search parameter name, a base URL, the places of the `--wo`
note) is cut at `MAX_QUOTED_LENGTH` (200, `cutForMessage`), so `err.message` stays
bounded for a library caller, and so a hostile or buggy body cannot flood stderr or
a CI log; `JobsucheApiError.body` keeps the full text. A refusal that quotes the value (a
search parameter name, an invalid URL, the CLI's dash-leading text value) does so visibly
(`quoteValue`, exported): as JSON quotes it, plus DEL, C1, every format character (a zero-width
space, a soft hyphen, a bidi control), U+2028/2029 and a lone surrogate as `\uXXXX`, cut at 200
characters with the "…" after the closing quote (`"wo\u200b"`); the CLI escapes commander's
own echo of a rejected argument the same way (`escapeTerminalText` in `run.ts`), and the run's
redaction knows both escaped forms of a key.

**What the API did with `wo`.** The API never fails on a place: it corrects a
typo, may resolve a garbled name to another town, or answers `suchmodus:
"UNGUELTIG"` with an empty result — all HTTP 200. `client.woNote(wo, result)` (the free
`woNote(wo, result, scrub?)` in `client.ts`, exported, without the client's scrub) returns a sentence when the place used
(`woOutput.bereinigterOrt`) neither contains nor is contained in the `wo` asked
for (NFC, case-insensitive, blanks collapsed), or when it was not recognised; the
`search` command logs it as a `WARN` record of `jobsuche.api` on stderr and keeps exit `0`.

**Response shape.** `search()` and `details()` check a 2xx body before returning
it (`searchResultProblem`, `jobDetailsProblem` in `validate.ts`): a search
result is an object with an integer `maxErgebnisse` and, when present, an
`ergebnisliste` array of listings with a string `referenznummer`; a listing is an
object with a string `referenznummer`. Anything else — `null`, `{}`, an array, an
error envelope such as `{"message": "quota exceeded"}` — is a `JobsucheParseError`
(CLI exit `1`) quoting what the server said, never data or "nothing found"
(`GET <url>: unexpected response shape: not a search result (no maxErgebnisse count; the
server said: quota exceeded).`).

Every error about an answer names the request, `GET <url>: …`, with the URL as the engine's
`describeUrl` gives it (absolute, so a `--base-url` mirror's host is named; userinfo shown as
`***@`; cut at 500 characters), like a network error: the shape errors above, a body that is
not JSON (`the answer is not valid JSON.`), one with another Content-Type (`expected a JSON
answer, got Content-Type "text/html".`), an empty body (`empty response body.`, never "nothing
found"), an inexact number and an unknown charset (`unsupported response charset "…".`).

A body with a number JSON.parse cannot carry exactly — one out of a double's range
(`1e400`, which printed as `null`), one past 2^53 that it rounds, in any form
(`12345678901234567890`, `12345678901234567890.0`, `9007199254740993e0`,
`9007199254740992.5`), a non-zero one too small for a double (`1e-400`, which became
`0`), or a subnormal one (below 2.2250738585072014e-308) that does not print as written
(`3e-324`, which became `5e-324`) — is a `JobsucheParseError` too (`GET <url>: the number …
cannot be represented exactly.`, `firstInexactNumber` in `getJson`), never a changed
value; below 2^53 and above the subnormal range a decimal fraction keeps a double's usual
precision. Past 2^53 and below the smallest normal double the number
as printed (`String(value)`, the shortest decimal that reads back as the same double) is
compared with the number as written (`exactAtTheEdges`/`decimalOf`, no BigInt):
`12345678901234567890` prints as `12345678901234567000` and is refused, while `1E23` or
`1.7976931348623157E308`, a double a server printed in its own shortest form, prints as the
same number and passes. The scan (`scanNumbers`, linear, skipping strings, no reviver) can also
deliver declared big integers: the engine option `bigIntegerKeys` (a set of member names) makes
the value of each such member its exact literal, as a JSON string, whatever its size. This
API's answers carry no number past 2^53 (every live search and listing passed the check), so
the client declares none; every undeclared number keeps the rule above.

**Charset.** A body is decoded by the charset its `Content-Type` names (UTF-8
when it names none; `decodeBody`, a `TextDecoder`), so an `iso-8859-1` answer
keeps its umlauts and a byte order mark added by a proxy is dropped instead of
breaking `JSON.parse`. An unknown charset label is a `JobsucheParseError` naming
it. `obtainKey()` decodes its source the same way.

**Text is never changed silently.** Bytes that are not valid in the declared (or default
UTF-8) charset (`decodeBody` decodes with a `fatal` TextDecoder first, then lossily, and
counts what it replaced; it returns `{ text, replaced }`) and lone surrogates written as JSON
escapes (`"\ud800"`, `wellFormedEscapes`, one linear pass) become U+FFFD, so the result is
well-formed text that `jq` reads. One bad character never sinks a whole answer: it is not an
error, but the engine option `onWarning(message)` is told the count and the request (`GET
<url>: 2 characters of the answer were not valid text (invalid bytes or a lone surrogate) and
replaced with U+FFFD.`), and the CLI's `action()` logs it as a `WARN` record of `jobsuche.api`.
A throw in the hook is swallowed. In `obtainKey()` a key holding a U+FFFD does not match the
key format. `apps/cli/test/conformance-p27-big-and-odd-answers.test.ts` (P27) checks it on both
sides.

**maxResponseBytes.** A cap on the response body size in bytes (`0` = unlimited;
default 100 MiB), guarding against unbounded responses. The built-in transport joins a body's
small chunks as they arrive (`COALESCE_CHUNKS`, 1024 of them, or `COALESCE_BYTES`, 64 KiB), so
its memory follows the bytes, not the number of chunks a server sends (a Buffer per one-byte
chunk held about 210 bytes of heap each). A body too large to become one string
(512 MB and more, possible only with `maxResponseBytes: 0` or `--max-response-bytes 0`) is a
`JobsucheParseError`, `GET <url>: the answer is too large to read as text (N bytes; the longest
string is 536870888 characters).`, not a plain `Error` ("Unexpected error" in the CLI); an error
status with such a body keeps its `JobsucheApiError`, without the body.

**Engine option ranges.** The `RequestEngine` constructor (and so
`new JobsucheClient(...)`) throws a `JobsucheValidationError` for a numeric option
that is not an integer in its range: `maxRetries` `0`..`MAX_RETRIES` (10),
`maxRedirects` `0`..`MAX_REDIRECTS` (10), `timeoutMs` and `maxResponseBytes` any
non-negative integer, `retryDelayMs` `0`..`MAX_RETRY_AFTER_MS`
(`intOption`, `intRangeProblem`); a `timeoutMs` above `MAX_TIMEOUT_MS` stays
allowed and is capped at it.
`obtainKey()` applies the same rule to its `timeoutMs` and `maxResponseBytes`. A
`NaN`, negative or fractional value would otherwise silently disable the timeout or
the size cap, and `Infinity` would retry without end. The CLI's `--max-retries`
parser uses the same constant and rule.

**RawResponse.** The engine's raw-response shape (`data`/`contentType`/`status`)
— exported for completeness; the job endpoints return decoded JSON.

**Query builder.** [`buildQueryString`](packages/client/src/query.ts) — a dependency-free
serialiser: omits `undefined`/`null`, repeats keys for arrays, renders booleans
as `true`/`false`, dates as ISO-8601, and encodes spaces as `%20` (not `+`).

**CliDeps / CliIO.** The dependency-injection seam for the CLI
([`io.ts`](apps/cli/src/cli/io.ts)): a client factory plus an I/O object (`out`/`err`)
an injectable `env` (for `JOBSUCHE_API_KEY`) and an optional `credentials` store
(`jobsuche config`; only `defaultDeps` sets it). Lets the whole CLI run in
tests with a mocked client and captured output — no subprocess.

**Rendering** (`renderJson` in [`shared.ts`](apps/cli/src/cli/shared.ts)). An answer that
can't be printed is an `OutputError`, an ERROR record of `jobsuche.output` (exit `1`) that names
the cause, never a stack overflow or "Unexpected error": "The answer is nested too deeply to
pretty-print" (or "to print" with `--compact`), or "The answer is too large (more than 536870888
characters of JSON) to pretty-print", V8's longest string. "; try --compact" is added only when
the compact form of that very answer prints: it is probed, not assumed, because that depends on
the Node version and the stack. `--compact` takes V8's fast path (`JSON.stringify(value)`)
unless the answer holds a string or key of 64 Mi characters or more (`holdsHugeString`:
iterative, linear, an array walked by index and an object by `for…in`, nothing allocated per
value, so 8 M numbers print within a 256 MB heap), which goes through the gap path (an empty
gap, the same text): on Node 26 the fast path aborts the process on a ~250 MB string from
JSON.parse, but it is also the only path that prints very deep nesting there.

Printed JSON is terminal-safe (`escapeControlChars` in `shared.ts`): DEL, the C1 range, U+2028,
U+2029 and the bidi controls, which `JSON.stringify` leaves raw, are written as `\uXXXX`; the
output parses to the same value. Each becomes six characters, so the function counts them
first and refuses a text that escaped would pass V8's longest string ("The answer is too large
to print (N characters once its control characters are escaped).", an ERROR of
`jobsuche.output`), and builds the rest in 64 Ki chunks joined once, so 20 MB of DEL characters
print within a 512 MB heap.

**Closed pipes.** The bin shim installs `handleOutputErrors()` (in `io.ts`) before
`run()`. An EPIPE on stdout (`| head`, `| jq` exiting early) exits `0` at once,
quietly; an EPIPE on stderr is ignored, so a failed run keeps its exit code — a
usage error piped through `2>&1 | head` still exits `2`. Any other stdout write error
is an ERROR record of `jobsuche.output` (`Could not write to stdout: …`, in the format
argv asks for: `processLogger`) and exits `1` — also a write cut short when stdout is a regular
file (`> out.json` under a file-size limit or on a full disk: EFBIG, ENOSPC), which
`stdoutWriter` (`io.ts`) writes with `writeAll` and reports as stdout's `error`, where Node's
stream ignored the short count and exited `0`; any other stderr write error exits `1`. `apps/cli/test/conformance-p7-pipes-exit-codes.test.ts` spawns the built bin to
check both.

**Input validation.** [`validate.ts`](packages/client/src/validate.ts) — the library owns
every rule about what a request may contain. A rule is a pure, exported
`…Problem(value)` function that returns the reason a value is invalid (or
`undefined`); `assertValid(name, value, problem)` turns a reason into a
`JobsucheValidationError` with the message `Invalid <name>: <reason>`. Client
methods check their input before any request, and a method that returns a promise
rejects rather than throwing synchronously. The CLI's value-parsers call the same
functions, and `run.ts` maps a `JobsucheValidationError` to exit `2`
(an `ERROR` record of `jobsuche.cli`), so CLI and library accept and reject the same inputs.

**Error types.** [`errors.ts`](packages/client/src/errors.ts): `JobsucheApiError`
(non-2xx, carries `status`/`detail`/`url`/`body`, with an `isRetryable` getter
for 429/503; `detail` comes from the body's `detail`/`message`, or from the
gateway's `messages: [{code, path, detail}]` as `path: detail (code)`), `JobsucheNetworkError` (transport failure/timeout;
its subclass `JobsucheResponseTooLargeError` for an answer over `maxResponseBytes`),
`JobsucheParseError` (bad JSON), `JobsucheValidationError` (an input rejected
before any request, including a bad base URL or client option), all extending
`JobsucheError`.

**refnr / encryptedJobCode.** `details` accepts a `refnr` (e.g.
`"10001-1002716922-S"` or purely numeric `"1002716922"`) and base64-encodes it
into the API's `encryptedJobCode`. An already-encoded code is detected by an
exact base64 round-trip (not charset sniffing) and passed through unchanged.

## Testing

```bash
npm test          # builds, then runs `node --test` over each workspace's dist/test
npm run coverage  # the same tests in one run, with a coverage report
node --test apps/cli/dist/test/cli.test.js   # one file, after a build
```

The client's tests are in `packages/client/test/` (`query`, `http`, `engine`, `client`, `types`),
with the transport helpers (`helpers.ts`, which `apps/cli/test/helpers.ts` re-exports next
to the CLI's own helpers) and the recorded answers (`fixtures.ts`); everything that drives
the CLI is in `apps/cli/test/`.

- **`query.test.ts`** — query-string serialisation.
- **`http.test.ts`** — the default transport against a real loopback `http.createServer`.
- **`engine.test.ts`** — URL building, JSON decoding, error mapping, 429/503 retry, and redirect handling (incl. credential-header stripping on cross-origin redirects) — mocked transport.
- **`types.test.ts`** — a consumer compiled by `tsc` with `exactOptionalPropertyTypes` can pass `undefined` for every option (starts a process, 30 s), and an option given as `undefined` means its default.
- **`client.test.ts`** — the X-API-Key header, search params and the refnr base64 encoding (incl. hyphenless numeric refnrs and empty-refnr rejection) — mocked transport.
- **`cli.test.ts`** — command parsing, `--api-key` / `JOBSUCHE_API_KEY` precedence, 401/403 and other exit codes — mocked client.
- **`validate.test.ts`** — `assertValid`, the exit-2 mapping of `JobsucheValidationError`, and the CLI ↔ library parity tests. `parity()` in `apps/cli/test/helpers.ts` runs one input through `run()` and through the library on one recording mock transport; a parity test asserts both reject without a request, or both send the identical request.
- **`obtain-key.test.ts`** — the key source parser (the documented key format, placeholders, conflicting keys), redirects, limits and the `--export` line.
- **`io.test.ts`** — `handleOutputErrors` (EPIPE on stdout and stderr).
- **`log.test.ts`** — the record helpers of `apps/cli/src/cli/log.ts` on their own
  (`escapeForRecord`, `formatLogRecord`); the CLI-level checks are P23's.
- **`config.test.ts`** — `jobsuche config` and the credentials file in a temporary directory: set/get/list/unset, no value from argv, flag > env > file precedence, a file others can read refused only when needed, links, invalid JSON, `readSecretFrom` on a pipe.

The **conformance tests** (`apps/cli/test/conformance-p*.test.ts`) are shared across the
`*-cli` repos (`.reviews/2026-10-06-fix-patterns.md` in the workspace); each is
copied as is and differs only in its adapter block at the top:

- `p1-cli-redaction` — no password or key in anything the CLI prints;
- `p2-library-redaction` — none in a logged client or error either;
- `p3-redirect-credentials` — credentials only to the base URL's origin, the http→https hint;
- `p4-p19-config-validation` — a `%` in the userinfo, help with a bad `JOBSUCHE_API_KEY`;
- `p5-transport-contract` — timeouts, size cap, body and header shapes for any transport;
- `p6-retry-policy` — `Retry-After`, never a zero-delay burst;
- `p7-pipes-exit-codes` — closed pipes (spawns the built bin);
- `p8-p9-p13-responses-and-errors` — charset, response shapes, wrong-typed input;
- `p10-strict-filters` — unknown parameters and repeated options;
- `p20-cleartext-warning` — one stderr warning for a plain-`http:` base URL (follow-up round
  2026-10-06);
- `p21-readme-links` — a relative README link points only at a file `files` ships (npmjs.com
  shows the README); every other document is linked by its absolute GitHub URL;
- `p23-log-format` — every stderr line is a log record (timestamp, level, topic),
  `--log-format text|jsonl`; since the 2026-10-09 fixes also: one line with nothing raw,
  well-formed and bounded, the frame untouched by redaction, commander's help one record
  per line, the format commander parsed, malformed answers under `api`, echoed
  credentials replaced, an `a:b@c` value that is no URL left alone;
- `p24-input-corpus` — one corpus of tricky values through every text filter (`--was`,
  `--wo`, `--berufsfeld`, `--arbeitgeber`) and the reference number of `details`, on the CLI
  and in the library: both refuse it before any request, or both send it in canonical form
  (a text trimmed and in NFC; the reference number trimmed, in NFC and base64-encoded, so no
  dot segment or slash reaches the path); a value of only invisible characters, or one with a
  control, format or half character, is refused on both sides, the character shown escaped
  (this API has no list option, so the list cases are empty);
- `p25-response-corpus` — a number a double can't carry exactly, and an empty answer, are a
  parse error (exit `1`, an ERROR record of `jobsuche.api` naming the request), never a
  changed value;
- `p26-output-integrity` — stdout redirected to a file and cut short (`ulimit -f`) is an
  `ERROR` of `jobsuche.output` with exit `1`, never exit `0`; its `-o` tests are skipped
  (`HAS_OUTPUT_OPTION = false`: this CLI has no `-o`);
- `p27-big-and-odd-answers` — big and odd answers: 8 M numbers print with `--compact` within a
  256 MB heap, 20 MB of DEL characters within 512 MB, 90 MB of them (past V8's longest string
  once escaped) are an `ERROR` of `jobsuche.output`, two million one-byte chunks are read within
  256 MB; a lone surrogate or invalid bytes become U+FFFD with one `WARN` of
  `jobsuche.api`, never silent or fatal;
- `p28-hostile-error-answers` (security audit 2026-10-27, reference `create-cli-template`, as
  P29–P31) — a number with a long run of zeros checked in linear time; server text cut before it
  is cleaned; a 16 MB error message one `ERROR` record and millions of lone surrogates repaired
  within a small heap, both in the bin (30 s); the base URL's credentials scrubbed from decoded
  error text, from a 2xx error envelope the shape check quotes and from a redirect's Location,
  whose 302 loop ends at the redirect limit;
- `p29-base-url-credentials` — a token userinfo scrubbed, a backslash and a repaired scheme
  refused, requests to the parsed host, linear stdout redaction; the glued-URL case is skipped
  (this CLI's stdout redaction matches argv's userinfo exactly and has no pattern pass);
- `p30-output-links` — all skipped, `HAS_OUTPUT_OPTION = false` (no `-o`; the adapter has
  stand-ins for the shapes the body uses);
- `p31-release-pipeline` — the release workflow and `tools/sbom/`, read as text;
- `p33-credentials-file` — the credentials file and the other sources of the key: which one a run
  sends, `config` never takes or repeats a value from argv, a refused file, no secret in a record or
  in `--help`, helpers (fake ones only).

The API key is scrubbed by the same code as the base URL's credentials; the client's
`client.test.ts` checks it for the escaped echo, the quoted envelope, `woNote` and the Location.

Cases that don't apply here are skipped in the adapter with the reason (no
base-URL environment variable; `obtain-key` does not verify the key; no `-o`, so P23's
`OUTPUT_OPTION` is undefined and P26 runs only its stdout case; P23's `VALUE_OPTION` is `--log-format`, because
`usageErrorMask` shows any other rejected value only as its first three characters).

## Continuous integration

GitHub Actions workflows under `.github/workflows/`:

- **ci.yml** — type-check, build and test on Node 22/24/26 for every push and PR; then pack each
  published app (the CLI and the MCP server), check the pack left nothing behind, install it
  globally with the registry out of reach and run its bins; its `interop` job runs the MCP server
  against the official client.
- **images.yml** — builds, smoke-tests and scans both container images on every push and weekly
  (see [Container image](#container-image)).
- **release.yml** — on a `v*` tag (made by `npm run bump`), three jobs. **pack** (read-only):
  verify the tag matches `apps/cli/package.json`, test, `npm pack --workspace apps/cli`, record
  the tarball's and the notes' sha256 as job outputs. **sbom** (read-only): `npm ci
  --ignore-scripts`, then the CycloneDX tool from the isolated, lockfile-pinned `tools/sbom/`
  toolchain (`npm ci --ignore-scripts --prefix tools/sbom`, run from its `node_modules/.bin`,
  never `npx`), two SBOMs scoped to the `apps/cli` workspace. **release** (the only job with
  `contents: write`): download both artifacts, check them against the pack job's digests,
  create the GitHub Release with `gh` (tarball, SBOMs, notes). So no third-party code runs
  where the tarball is built or where the write token is. Update the tool by changing its
  version in `tools/sbom/package.json` and running `npm install --package-lock-only
  --ignore-scripts` there; don't chain its install into an npm script.
  `apps/cli/test/conformance-p31-release-pipeline.test.ts` (P31) reads the workflow and the
  lockfile and checks it. The release also carries both apps' tarballs, both image archives,
  their SBOMs, `SHA256SUMS` and signed provenance (P32 checks the image pipeline).
- **publish.yml** — manual dispatch from the release tag (`gh workflow run publish.yml --ref vX.Y.Z`; the version is the tag's): publishes the release's own files, each checked first against the immutable release and the provenance `release.yml` signed: both tarballs to npm via OIDC **Trusted Publishing** (no stored `NPM_TOKEN`) with provenance, and both images to ghcr.io.
- **docs.yml** — build the project website (`site/`, English and German) with the TypeDoc API docs
  under `/api/`, and deploy both to GitHub Pages on each `v*` tag.
  TypeDoc runs from the isolated, lockfile-pinned `tools/docs/` toolchain because it
  needs the TypeScript 6 compiler API, which TypeScript 7 no longer ships; locally,
  run `npm ci --prefix tools/docs` once before `npm run docs`.

## MCP server (apps/mcp)

`apps/mcp` is the second published app, `@maschinenlesbar.org/jobsuche-mcp` (bin
`jobsuche-mcp`), released in lockstep with the CLI: `npm run bump` bumps every published app
under `apps/` together, one version, one tag. Its npm README is the root `MCP.md` (prepack packs
`<APP>.md` for an app that has one).

**The API key.** The kit's credentials hook (`apps/mcp/src/mcp/credentials.ts`) asks `api.ts`'s
`findCredentials` once, at the first tool call that needs the client, and builds the client with
what it returns. `findCredentials` takes the key as the CLI does, through the client's
`resolveCredentials` (`JOBSUCHE_API_KEY` or its `_FILE`, a systemd credential, and, only when the
server runs from its bin, never in a test, the credentials file), else the published key through the client's `obtainKey` (as `jobsuche
obtain-key`), over the server's limited transport and inside the call's deadline. A key that
cannot be used, or a file `jobsuche config` would refuse, is the call's error naming its source and
the fix, never skipped. A lookup that fails is tried again at the next call; its error keeps the reason and, in place of the client's advice for the CLI ("by hand"), says how to give the server a key (`OBTAIN_HINT`). Not at start: the handshake, the
tool list, the image's smoke test and the tests that start the bin need neither the network nor a
credentials file. One INFO record of `jobsuche-mcp.config` names the source, never the key; every
form of the key is a secret from then on, replaced with `***` in every record the server logs
(`redactingLog`), every result (`Secrets.redactAll`) and every error message (`Secrets` in the kit's
`credentials.ts`: a value under 16 characters only as a whole occurrence, not inside a run of
letters and digits of any script, as the client's `redactSecrets` does; a longer one wherever it
stands). The server has no option for the key (argv shows in `ps`), and HTTP needs no authentication
for a public key. A 401/403 is a tool error that says what the gateway's empty 403 can mean and what
to check (`withHints` in `tools.ts`, which also says what to do on a 429 or 5xx and on a request
without an answer).

| Module | Role |
|---|---|
| `packages/client/src/operations.ts` | The skills' use cases as library functions, with their traps built in. `searchParams` checks the filters (a radius needs a place, ranges, the offer type by name, temp agencies include/exclude/only) before any request. `findJobs`: one search of 100, re-posts (title, employer and first address: city, postcode, street, house number; folded) merged keeping the direct posting (no `externeURL`) else the newest, their refnrs in the pick's `reposts`, sorted by distance with a place (ties: newest, employer) or newest first, the top `details` picks enriched with `pickDetails` (description cut at 1200 characters, pay, home office, working time, contract, start, where to apply), a pick whose details request fails a note on that pick (`detailsError`: gone since the search for a 404 or 410, else the error), never the end of the shortlist. `watchEmployer`: the exact registered name first; none found, `employerCandidates` reads the `arbeitgeber` facet of a keyword search (size 0) and keeps the names that have every word of the text at the start of one of their words (an equal one but for case wins alone): the name itself among them is `empty` saying that the other filters matched nothing, else one is used (`resolvedFrom`), several are `ambiguous`, none `empty` with what to try; the profile from the facets (`rankFacet`: places, occupations, fields by count; cumulative freshness with today as bucket 0; apprenticeships); every page up to `maxPages` (also without `known`: the snapshot `refnrs`, each listing once, the same set a comparison reads; a page that adds nothing new ends it), with `known` then `new` and, when all were read, `gone`. `scanMarket`: one search of size 0, the facets ranked, staffing agencies marked `agencyLike` (at least half of an employer's listings flagged as temp-agency work, read from a second size-0 search with `zeitarbeit=true` when there are such listings, or a name that reads as an agency), pay cadence, contract (1 fixed-term, 2 permanent, 3 undocumented), working time, temp-agency and private-placement counts. A search with matches whose facets lack the core ones (employer, place, occupation, field, freshness) or have a facet without `counts` is a `JobsucheParseError` in both (`checkFacets`), never an overview of zeros. `searchJobs`: a slice (offset, limit) read in pages of 100, ending at the API's 10,000th match (`MAX_LISTED`: it refuses page 101 with a 400), where `reason` says to narrow the search. Every answer says what was searched, whether temp-agency listings were in, and what the API did with the place (`client.woNote`). Public API of both packages. |
| `packages/log` | The log records (text/jsonl), shared by both apps; `createLogger({ program })`. |
| `src/mcp/tools.ts` | This repo's: the five tools (flat input schemas with limits, no root combinators; one object output schema each; descriptions under 2000 characters; `source` a path, or made from the arguments, the API base and the tool's answer), the instructions, the licence (the BA's terms and a link: not open data), the hints the server's messages give (the deadline's names each option with the tools that take it), `withHints` (a refused key, a 429 or 5xx, a request without an answer: what to do); watchEmployer's `keepWhole: ["refnrs"]` (the size cap never cuts the snapshot: the other lists give way, else the size error names it); `watchWithSnapshot` (drops the size entry a snapshot of 0.11.0 began with from `known`, so it still compares); `getJob` passes texts up to 20 000 characters (`maxFieldLength`, `JOB_TEXT_LENGTH`: a description is the whole ad). |
| `src/mcp/api.ts` | This repo's: how the kit reaches the client (`JobsucheClient` as `Client`, `JobsucheError` as `ClientError`, `JobsucheNetworkError` as `NetworkError`, `apiBase` with the service path `/jobboerse/jobsuche-service`) and `findCredentials` (the key, above). This client is built without a key, so it exports no `CHECK_CLIENT_OPTIONS`: `config.ts` builds one at start to check `--base-url` and `--user-agent`, so a value the client's constructor refuses is a usage error (exit 2), never a crash. |
| `src/mcp/credentials.ts`, `auth.ts` | The kit's credentials hook: `findCredentials` read from `api.ts` when it exports one, `Secrets` (the values never shown), `redactingLog`; the HTTP bearer token of `--auth-token-file` (read once at start: no link, owned by the server's user, mode 600, one token of at least 32 characters, a regular file opened non-blocking, so a FIFO is refused at once instead of blocking the start). |
| `src/mcp/server.ts` | The McpServer factory (the client built at once, or at the first call once the credentials are found), the tool types, `callTool`: deadline (`--call-timeout`, after which a tool has a moment to answer with the part it has read) plus the client's cancellation, cleaned (a text over 2000 characters cut with a mark and `truncated`; a tool that passes long text on purpose allows more with `maxFieldLength`), redacted and fitted answers, `source` naming another origin a redirect fetched the answer from (the limiter notes each hop of the client, which follows redirects), failures as `isError` results (an upstream answer over the 16 MiB read limit says that narrower options don't help, not the result cap's `SIZE_HINT`). |
| `src/mcp/result.ts` | `cleanStrings` (control, bidi, zero-width, tag and other invisible characters dropped in values and keys, an emoji's joiners kept), `fitResult` (answers fitted under `--max-result-chars`: the page's entries dropped first, then long texts cut further, then other lists' entries, which `reason` names; `nextOffset` only for a page that lost entries; a list keeps its first entry, `notes` stay whole, and so do the lists or objects a tool names in `keepWhole` (a snapshot or a dictionary, of which a part would be wrong data; not the page); a tool error when that is not enough, naming the kept ones). |
| `src/mcp/limiter.ts` | One per process around the upstream transport: 2 in flight, 120 a minute, a pause of at most 30 s on 429 for the origin that sent it, a bounded queue; a request they would hold past its deadline refused at once. |
| `src/mcp/http.ts` | node:http adapter for the SDK's `createMcpHandler`: POST /mcp, /healthz, Host and Origin checks (the SDK does neither) and CORS for an allowed origin, 1 MiB body, 8 requests at once, timeouts. |
| `src/mcp/stdio.ts` | stdio that answers the requests it has read when stdin ends, and a line that isn't JSON-RPC with an error (-32700, -32600) and a WARN record. |
| `src/mcp/config.ts`, `run.ts`, `index.ts` | Options (`node:util` parseArgs), argv -> exit code, the bin (console into log records, SIGINT/SIGTERM, stdin's end; the environment and the credentials file for the key, from here only). |

The protocol is the SDK's: `@modelcontextprotocol/server` 2.5.0, bundled with its core, zod and `@opentelemetry/api` (telemetry stays off)
(prepack). It serves the 2026-07-28 revision and the 2025 handshake (2025-11-25, 2025-06-18)
statelessly, on stdio (`serveStdio`) and HTTP. The SDK bundles AJV 8.18 into its own code to
validate tool arguments against the input schemas; an SBOM doesn't list that copy.

**The kit.** Everything in `apps/mcp` but `tools.ts`, `api.ts`, `test/helpers.ts`,
`test/tools.test.ts` and the conformance tests' adapter blocks, plus `packages/log`,
`apps/cli/src/cli/limits.ts`, `tools/image/` (but `smoke.json`), `tools/interop/` (but
`interop.json`), `tools/bump.mjs`, `tools/pack/` and the workflows `ci.yml`, `images.yml`,
`release.yml` and `publish.yml`, is the kit of `create-cli-template` (in the api-cli workspace),
the same in every repository with an MCP server: a fix lands there first and comes here with
`npm run sync-kit -- ../jobsuche-cli` (run in create-cli-template; `--check` lists the drift).

Tests (`apps/mcp/test`) run in-process over the SDK's InMemoryTransport with raw JSON-RPC (the kit's
`harness.ts`, which gives every server `helpers.ts`'s `TEST_ENV`, a test key, unless a test passes
its own environment: no test reads a credentials file or obtains a key over the network). The rules
every server follows are the shared conformance tests `conformance-m1-…` to `conformance-m12-…`,
each with an adapter block naming this repo's calls and mock answers (M12: the HTTP bearer token of
`--auth-token-file`, `auth.ts`, optional here: the key is public, so `api.ts` doesn't export
`HTTP_NEEDS_AUTH_TOKEN`); M11 covers the key: nothing looked up before the first call, the
environment's key sent with one INFO record, the key never in a record, a result or an error even
when the upstream echoes it, the published key obtained once and tried again after a failure.
`tools.test.ts` holds this server's own. The mock (`jobsucheApi` in `helpers.ts`) answers the search
and the details paths with the client's `test/recorded.ts`: a market scan of Pflege around Berlin
(facets only), the first ten listings for Data Engineer around München, six listings of Deutsche
Bahn AG, the no-match answer for "Deutsche Bahn", the employers among the listings that mention it,
and one listing's details, recorded on 2026-11-20 and cut down; the operation tests
(`packages/client/test/operations.test.ts`) add the traps' variants (a re-post, an unrecognised or
replaced place, a gone listing, a snapshot, a slice across a page border). `tools/interop/` checks
the built server against the official client 2.5.0 (stdio and HTTP; legacy, auto and pinned
2026-07-28) in ci.yml's `interop` job, with its own lockfile; `interop.json` gives both servers a
test key (`env`) and answers every search with the same two listings.

## Container image

`tools/image/` builds both apps' images (Dockerfile targets `cli` and `mcp`) from their release
tarballs (`npm pack` output), never from source: `ADD` unpacks it onto distroless Node 24 (Debian
13, `nonroot`, uid 65532), so the image holds exactly the files npm users get. The base,
BuildKit, the test registry, skopeo (local runs only), syft and grype are pinned in `pins.json`;
bump them in the deps round. A Node or Debian security fix reaches the image only through a new
base digest, so it means a patch release.

| Script | What it does |
|---|---|
| `build.mjs` | Multi-arch OCI archive (amd64, arm64), reproducible: no provenance or SBOM attestation, timestamps from `SOURCE_DATE_EPOCH` (default: the HEAD commit's time). Two builds give the same index digest; compare index digests, not files. |
| `push.mjs` | Copies the archive to a registry with skopeo (`--all --preserve-digests`) and checks the digest the registry serves. Used for the local test registry and for ghcr.io. |
| `smoke.mjs` | First checks the image as it ships: its configured user, and the process's uid and gid without `--user`, must be 65532 (the Dockerfile's own `USER 65532:65532`, which holds even on a base without that user). Then runs it read-only, without capabilities, as an arbitrary uid: `--version`, `--help`, a network error (exit 1, one ERROR record), one request to a mock upstream (`smoke.json`: `search --was "Data Engineer" --size 1` against a recorded listing; the mock asks for no key, so none is sent), and `docker stop`, which must end a waiting call with 143 in under 5 s. The MCP image's checks make no tool call, so the server looks up no key. |
| `sbom.mjs` | One CycloneDX SBOM per platform with syft, and with `--gate true` grype over them: a fixable high or critical finding fails. Accepted findings go into `.grype.yaml` with a reason. CI only. |

Locally (colima; the scripts never read your docker config, so no credential helper is asked;
on macOS port 5000 is often taken by the AirPlay receiver, hence 5055):

```bash
export DOCKER_HOST=unix://$HOME/.colima/default/docker.sock
npm pack --workspace apps/cli --pack-destination dist-artifacts
node tools/image/build.mjs --app cli --tarball dist-artifacts/<tarball>.tgz --out dist-artifacts/cli.oci.tar
docker run -d -p 127.0.0.1:5055:5000 <registry pin from pins.json>
node tools/image/push.mjs --archive dist-artifacts/cli.oci.tar --to 127.0.0.1:5055/jobsuche-cli:dev
node tools/image/smoke.mjs --app cli --image 127.0.0.1:5055/jobsuche-cli@<index digest>
```

In CI: `images.yml` does all of it on every push and weekly, with the arm64 image smoke-tested on
an arm64 runner and the vulnerability gate. In `release.yml` the job `image` builds from the
checked tarball and records the archive's digest, `image-sbom` makes the SBOMs (no gate: the
scanner's database changes daily), `attest` signs build provenance for the tarball, the archive
and the image index, and the release attaches the archive, the image SBOMs and `SHA256SUMS`.

## Website

The project website — <https://maschinenlesbar.org/jobsuche-cli/> in English and
<https://maschinenlesbar.org/jobsuche-cli/de/> in German — is built from `site/` with
[Jekyll](https://jekyllrb.com/), [banira](https://sebs.github.io/banira/) web components and
[Fylgja](https://fylgja.dev/) CSS, and deployed by `docs.yml` together with the TypeDoc API
reference under `/api/`. Its content comes from this repository: the README intro and quick
start, the command tree of the built CLI (`site/scripts/cli-reference.mjs`), `Usage.md`,
`GLOSSARY.md` and its German version `GLOSSARY.de.md`, the skills, and the skill examples in
`EXAMPLE.md` and `EXAMPLE.de.md`. The only repo-specific files are `site/_config.yml`
(which also says where the published manifest and the built program are:
`manifest: apps/cli/package.json`, `program: apps/cli/dist/src/cli/program.js`) and
`site/_data/project.yml` (the German intro and the access requirements); the rest of `site/` is
identical in every maschinenlesbar.org CLI. Its originals are in `kit/` of the organisation
website's repository (`maschinenlesbar-org.github.io`): change them there and copy them into
every CLI with `node kit/sync.mjs`. `site/kit.json` holds the kit's version and the
checksums; the site build stops if a shared file was edited here. When the README intro
changes, update the German intro in `site/_data/project.yml`.

The build also writes `sitemap.xml`: every page in both languages, and `/api/`. Crawlers
find it through `robots.txt` at the root of maschinenlesbar.org, which only the
organisation website can serve; its `site/_data/sites.yml` lists every site's sitemap, so a
new CLI gets a line there.

Every page carries a description and Open Graph tags for link previews, and the home
pages schema.org JSON-LD (`SoftwareApplication`); the preview image and the icons are the
organisation website's. `site/404.html` is this site's not-found page, in both languages.

```bash
npm run build                        # the CLI, for the command reference
cd site && npm ci && bundle install  # once (Node >= 22.12, Ruby 3.4, Bundler)
npm run serve                        # http://127.0.0.1:4000/jobsuche-cli/
```

## License

Licensed under **[AGPL-3.0-or-later](LICENSE)** — see
**[LICENSING.md](LICENSING.md)**. This project does **not** accept external code
contributions; see **[CONTRIBUTING.md](CONTRIBUTING.md)**.

## The log on stderr

Every diagnostic line on stderr is a log record (`apps/cli/src/cli/log.ts`): a timestamp, a level
(`ERROR`, `WARN`, `INFO`) and a topic, `jobsuche.<area>`. `--log-format text` (the default)
writes it log4j style, `<ISO 8601 UTC> <LEVEL padded to 5> [<topic>] <message>`;
`--log-format jsonl` writes one JSON object per line with exactly `ts`, `level`, `topic`
and `msg`. A record is always one line: `formatLogRecord` runs `escapeForRecord` over
the message (text) or the whole JSON object (jsonl), which writes CR and LF as `\r`/`\n`,
every other C0 control but TAB, DEL and C1 as `\u00XX`, and U+2028, U+2029 and the bidi
controls as `\uXXXX`, so no text that reaches a record, by whatever path, can split it,
forge another one or steer the terminal. Before that a lone surrogate (half a
character, which jq rejects, stopping the whole stream) becomes U+FFFD (`toWellFormed`),
and a message longer than `MAX_RECORD_MESSAGE` (4000 characters, exported) is cut at a
code point and ends in `… (N more characters)`. The areas are `cli` (usage errors, commander's messages, unexpected errors), `api` (the API's answers: HTTP errors, the 401/403 hints, the `--wo` warning, and a malformed answer, a `JobsucheParseError`: bad JSON, the wrong shape or content type, an unknown charset; and text replaced with U+FFFD, as `WARN`), `http` (the connection, the cleartext warning, one WARN per retry before it waits), `config` (the credentials file and the `config` commands: what they stored or removed, and every failure of the file — `CredentialsError` —, whichever command read it; a usage error of a `config` command stays `cli`), `obtain-key` and `output` (a stdout write error, an answer too deeply nested or too large to print). The no-echo prompt of `config set` stays plain. Code logs through `logOf(deps)` and never writes diagnostics
with `io.err` directly. `run()` builds the logger from argv before commander parses it
(`logFormatFromArgv`: the first `--log-format`, the value of one of the program's own value options
skipped, used only for the records of a parse error; a `preAction` hook then sets the
format commander parsed, so `--user-agent --log-format=jsonl` logs text),
so commander's own usage errors are records too: its `error: …` an ERROR of `cli` (a
`(Did you mean …?)` line joined to it), the help it shows after one an INFO record per
line, and the program or a command group run without its subcommand an ERROR "missing
command: `jobsuche config <subcommand>`" before that help, so every failed run has an
ERROR record (`writeCommanderErr`). The logger replaces the secrets of the
run (`redactionFor`) in each record's message before the record is cut and escaped, and
writes to the raw stderr, so a secret is kept out of the log in either format and the
frame (time, level, topic) is never touched — a key equal to `jobsuche`, a year or
`ERROR` cannot corrupt it. Node's own process warnings (`NODE_TLS_REJECT_UNAUTHORIZED=0`)
are WARN records of `jobsuche.cli` too: the bin shim installs `installWarningLog`, which
removes Node's default `warning` listener and logs `(node) <name>: <message>` through
`processLogger(argv)`. In `defaultDeps` a record waits for stdout (`stderrAfterStdout`):
it is held while stdout has a backlog and written, in order, once it is gone, so with
`2>&1 |` and a slow reader it never lands inside the data. `CliDeps.now` makes the timestamps
testable. stdout carries data only. Conformance test P23 checks all of this, and its
body is shared across the *-cli repos.
