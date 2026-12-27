# jobsuche-cli

[![CI](https://github.com/maschinenlesbar-org/jobsuche-cli/actions/workflows/ci.yml/badge.svg)](https://github.com/maschinenlesbar-org/jobsuche-cli/actions/workflows/ci.yml)
[![Release](https://github.com/maschinenlesbar-org/jobsuche-cli/actions/workflows/release.yml/badge.svg)](https://github.com/maschinenlesbar-org/jobsuche-cli/actions/workflows/release.yml)
[![npm](https://img.shields.io/npm/v/@maschinenlesbar.org/jobsuche-cli)](https://www.npmjs.com/package/@maschinenlesbar.org/jobsuche-cli)

**Website:** [English](https://maschinenlesbar.org/jobsuche-cli/) · [Deutsch](https://maschinenlesbar.org/jobsuche-cli/de/) — command reference, guides and API docs

Search Germany's federal **job database** from your terminal. `jobsuche` is a
small command-line tool over the
[Bundesagentur für Arbeit Jobsuche API](https://jobsuche.api.bund.dev/)
(`rest.arbeitsagentur.de/jobboerse/jobsuche-service`): find job listings by
keyword, location, radius or employer, and fetch the full record for any posting
— as clean JSON you can pipe straight into
[`jq`](https://jqlang.github.io/jq/).

- **Just two commands** — `search` and `details`.
- **Clean JSON output** — pretty-printed by default, `--compact` for one-line/scripting.
- **Needs one short setup step** — supply the public, freely available API key once (see [Authentication](#authentication) below).
- **Full-detail lookups** — pass a listing's reference number (`referenznummer`, the *refnr*) from any search result; the CLI base64-encodes it for the API automatically.

> Want to use this as a TypeScript library or understand how it's built?
> See **[DEVELOPING.md](https://github.com/maschinenlesbar-org/jobsuche-cli/blob/main/DEVELOPING.md)**.

## Install

```bash
npm i -g @maschinenlesbar.org/jobsuche-cli
```

This installs the **`jobsuche`** command. Requires **Node.js 22.12+**.

Check it works:

```bash
jobsuche --help
```

### Docker

From 0.10.0 every release is also a container image for linux/amd64 and linux/arm64 on the
GitHub Container Registry, made from the same tarball as the npm package. It needs no Node.js and no
install. Pass the key through the environment (the image has no credentials file):

```bash
docker run --rm --read-only --cap-drop ALL --security-opt no-new-privileges \
  -e JOBSUCHE_API_KEY ghcr.io/maschinenlesbar-org/jobsuche-cli:latest search --was Pflege --wo Berlin --size 5
```

The image's entrypoint is the program, so the command follows the image name directly;
`… jobsuche-cli:latest jobsuche search …` works too.

In a container with a memory limit (`--memory`) the default `--max-response-bytes` is an eighth
of that limit (at most the usual 100 MiB), so an oversized answer is refused with a clear
error instead of the container being killed for memory. The CLI needs at least 12 processes and
threads (`--pids-limit 12`): below that it refuses with an error, and with 4 or fewer Node.js
itself hangs before the CLI can check.

`latest` is the newest release. For scripts, name a release and pin its digest, which the
[release notes](https://github.com/maschinenlesbar-org/jobsuche-cli/releases) give:
`…/jobsuche-cli:0.10.0@sha256:<digest>`. Each image carries signed build provenance;
check it with

```bash
gh attestation verify oci://ghcr.io/maschinenlesbar-org/jobsuche-cli:latest \
  --repo maschinenlesbar-org/jobsuche-cli
```

### MCP server

From 0.10.0 the Jobsuche is also an [MCP](https://modelcontextprotocol.io/) server for AI
agents, `@maschinenlesbar.org/jobsuche-mcp` (command `jobsuche-mcp`, image
`ghcr.io/maschinenlesbar-org/jobsuche-mcp`): five read-only tools, to find and rank jobs for a
candidate (re-posts merged, the top picks with pay, home office and how to apply), watch an
employer's openings and what is new there, scan the market for a role in a region (top employers,
places, pay cadence, freshness), page through listings and get one in full, on stdio or Streamable
HTTP. The tools handle the skills' traps: a place the API didn't recognise, temp-agency listings
included by default, an employer name that must match exactly. The server finds the public key by
itself: `JOBSUCHE_API_KEY` (or `JOBSUCHE_API_KEY_FILE`), else a systemd credential, else the key stored with `jobsuche config set api-key`, else the
published one, obtained at the first call (never bundled). Setup for Claude Code, Claude Desktop
and VS Code: [MCP.md](https://github.com/maschinenlesbar-org/jobsuche-cli/blob/main/MCP.md).

```bash
npm i -g @maschinenlesbar.org/jobsuche-mcp
claude mcp add jobsuche -- jobsuche-mcp
```

Every result carries the Bundesagentur für Arbeit's terms: the data is not open data, and running
the server as a service for others may need the BA's permission.

## Authentication

The Jobsuche API requires a static `X-API-Key`. **No key is bundled with this
package**; with none the header is omitted and the API answers `401`/`403` (exit code `3`).
You do not have to find the key yourself: see **[Obtain key](#obtain-key)**.

The CLI looks for a key in this order, and the first source that has one wins:
*command line > environment variable or its `_FILE` > `$CREDENTIALS_DIRECTORY` > credentials file > none*.

- **On the command line**: `--api-key <key>` (visible in `ps` and kept in the shell history).
- **In the environment**: `JOBSUCHE_API_KEY`, or `JOBSUCHE_API_KEY_FILE` naming a file that holds the key
  (Docker's and Kubernetes' secrets). Setting both is a usage error (exit `2`); a blank variable
  counts as unset.
- **From systemd**: a file named `api-key` in `$CREDENTIALS_DIRECTORY`
  (`LoadCredential=api-key:<path>`).
- **Stored once**, in a credentials file of its own:

```bash
jobsuche obtain-key --save                       # the published key, stored without being shown
jobsuche config set api-key                      # or your own: typed at a prompt, without echo, or piped in
jobsuche config get api-key                      # masked: **** (abcd…wxyz from 20 characters; --reveal prints it whole)
jobsuche config list                             # what is stored, and where
jobsuche config unset api-key
```

`config set` never takes the value from the command line, so it reaches neither shell history
nor `ps`. The file is `$XDG_CONFIG_HOME/jobsuche/credentials` (else
`~/.config/jobsuche/credentials`): mode 0600 in a directory of mode 0700, replaced
atomically by one writer at a time (`credentials.lock` beside it). A link (as the file and as the
`jobsuche` directory alike), another user's file or one others can read is refused, naming the fix.
A value edited into the file by hand that `config set` would refuse (blank, whitespace inside, a
line break, an escape sequence, a character no header can carry) is refused when it is read, by the
data commands, `config get` and `config list` alike, naming the file (exit `1`).

The file holds the key in plain text. To keep a key of your own in a password manager instead, store a
command that prints it:

```bash
jobsuche config set api-key --helper 'pass show example'
```

The command runs through `/bin/sh` each time the key is needed: the first line it prints is the key,
it has 60 seconds, and its own prompt can show on the terminal. `config get` and `config list` show
the command, not the key (`config get --reveal` runs it). Not on Windows. Nothing here asks a
password manager or keychain by itself.

A blank/whitespace key
is ignored (no header sent), and surrounding whitespace such as a trailing newline
is trimmed, the same from the flag, the env var and the library. A key with an
inner control character is a usage error (exit `2`).

## Obtain key

The Bundesagentur für Arbeit publishes one static key for public use. It is
**not a secret** — it is the same value for everyone, printed in the upstream
[bundesAPI/jobsuche-api](https://github.com/bundesAPI/jobsuche-api) README — but
finding and copying it shouldn't be your job either. `obtain-key` reads it from
that published source at run time and prints it:

```bash
jobsuche obtain-key          # -> jobboerse-jobsuche  (provenance note on stderr)
```

**From obtaining the key to having it where it is used, in one line:**

```bash
# this shell only
eval "$(jobsuche obtain-key --export)"

# or stored in the credentials file: every later run finds it
jobsuche obtain-key --save

# or in the shell profile — appends one `export …` line to your shell profile
jobsuche obtain-key --export >> ~/.zshrc     # ~/.bashrc on bash
```

`--export` prints a single shell-quoted `export JOBSUCHE_API_KEY='…'` line on
stdout (the "obtained from …" note goes to stderr, so it never lands in your
profile). `--save` stores the key as `jobsuche config set api-key` would, replacing a stored one, and
prints only where it went; the two cannot be combined. The plain form composes too:

```bash
export JOBSUCHE_API_KEY="$(jobsuche obtain-key)"
```

Because the key is fetched rather than compiled in, a rotated key needs no
release of this CLI. If the upstream source is unreachable or stops publishing a
key, `obtain-key` fails loudly with a non-zero exit rather than printing a guess
— it will never invent a value, and it prints only a value in the documented key
format (lower-case words joined by hyphens), never a placeholder such as
`YOUR-API-KEY` or `xxx` from an example. It uses the same `--timeout` (default 30 s) and
`--max-response-bytes` (default 100 MiB) as the API commands, so a stalled source
cannot hang `eval "$(jobsuche obtain-key --export)"`.

## Quickstart

With the key set in your environment, your first search:

```bash
jobsuche search --was Informatiker --wo Berlin --size 10
```

`--was` is the keyword/title, `--wo` the location. The result is a JSON object
with `ergebnisliste` (the listings array — absent, not empty, when nothing
matched), `maxErgebnisse` (total matches), `page`, `size` and `facetten`. A `200`
answer without that shape — `null`, `{}`, or a proxy's `{"message": "quota
exceeded"}` — is an error (exit `1`), never printed as "nothing found". Pull
out just the titles with `jq`:

```bash
jobsuche search --was Informatiker --wo Berlin --size 10 \
  | jq '[.ergebnisliste[]? | {titel: .stellenangebotsTitel, firma, ort: .stellenlokationen[0].adresse.ort}]'
```

Take a listing's `referenznummer` from those results and fetch its full record:

```bash
jobsuche details 10001-1002716922-S
```

## Commands

```text
search   [filters…]     search job listings
details  <refnr>        full details for one listing
```

### `search` filters

| Flag | Meaning |
| --- | --- |
| `--was <text>` | job title / keyword (*was*) |
| `--wo <text>` | location (*wo*). The API never rejects a place: when it searched around another one (`woOutput.bereinigterOrt`) or did not recognise it (`suchmodus` `UNGUELTIG`), a `WARN` record on stderr says so (exit `0`) |
| `--umkreis <km>` | radius in km around `--wo` (*Umkreis*; `0`–`200`, the API rejects a larger one) |
| `--berufsfeld <text>` | occupational field (*Berufsfeld*) |
| `--arbeitgeber <text>` | employer name (*Arbeitgeber*), matched exactly and case-sensitively against the registered name (`"Siemens AG"`, not `"Siemens"`) |
| `--veroeffentlicht-seit <days>` | published within the last N days (`0`–`100`) |
| `--angebotsart <code>` | offer type code: `1` regular vacancy, `2` self-employment, `4` apprenticeship / dual study, `34` internship / trainee (others are rejected) |
| `--zeitarbeit` | **only** temp-work / staffing-agency listings (by default they are included with the rest) |
| `--no-zeitarbeit` | leave temp-work / staffing-agency listings out |
| `--page <n>` | 1-based page index (`1` or more) |
| `--size <n>` | page size |

The text filters go out trimmed and in composed Unicode; a blank value, or one with a
control, format or half character (a zero-width space, a soft hyphen), is a usage error
(exit `2`). Each flag takes one value: giving one twice (`--wo Berlin --wo Hamburg`), or
`--zeitarbeit` together with `--no-zeitarbeit`, is a usage error (exit `2`) rather
than "the last one wins". The flag names mirror the API's German field names — the
**[Glossary](https://github.com/maschinenlesbar-org/jobsuche-cli/blob/main/GLOSSARY.md)** decodes every one.

### `details <refnr>`

Pass the `refnr` from any search result (e.g. `10001-1002716922-S`, a hex form
like `14225-dafcdd47aabe512d-S`, or a purely numeric `1002716922`). The CLI
base64-encodes it into the API's `encryptedJobCode` for you. An
already-encoded code is also accepted and passed through unchanged. The refnr is sent
trimmed and in composed Unicode; one with an invisible or control character in it (a
zero-width space from a copied page) is a usage error, the character shown escaped.

## Common tasks

A few recipes to get going — see **[Usage.md](https://github.com/maschinenlesbar-org/jobsuche-cli/blob/main/Usage.md)** for the full,
use-case-driven set.

```bash
# Jobs within 50 km of a city
jobsuche search --was Pflegefachkraft --wo "München" --umkreis 50

# Only listings published in the last 7 days
jobsuche search --was Data --wo Hamburg --veroeffentlicht-seit 7

# Regular vacancies vs. apprenticeships (angebotsart code)
jobsuche search --was Mechatroniker --wo Stuttgart --angebotsart 1
jobsuche search --was Mechatroniker --wo Stuttgart --angebotsart 4

# Page through a large result set (1-based pages)
jobsuche search --was Kaufmann --size 25 --page 1
jobsuche search --was Kaufmann --size 25 --page 2

# Search at a specific employer
jobsuche search --arbeitgeber "Deutsche Bahn AG" --wo Frankfurt --umkreis 30
```

## Output & scripting

Every command prints **pretty JSON to stdout**. Errors and diagnostics go to
stderr, so piping stdout into `jq` stays clean.

Each line on stderr is a **log record**: a timestamp (UTC), a level (`ERROR`, `WARN`,
`INFO`) and a topic, the program and the area it comes from (`jobsuche.cli` for usage
errors, `jobsuche.api` for the API's answers, a malformed one included, `jobsuche.http` for the connection,
`jobsuche.config` for the credentials file, its failures included, `jobsuche.obtain-key`,
`jobsuche.output` for a failed or cut-short write to stdout — `> out.json` on a full disk is
exit `1`, never a silently cut file — and an answer too deeply nested or too large to print). An error about an answer names the request
(`GET <url>: the answer is not valid JSON.`). Text in an answer is never changed silently:
bytes that are not valid in its charset and half characters (lone surrogates) are replaced
with U+FFFD, so the output stays readable for `jq`, and a `WARN` record of `jobsuche.api`
says how many. By default it is written log4j style;
`--log-format jsonl` writes one JSON object per line instead. A record is always one
line: a line break, a control character or a bidi control in a message (a server's
text, a value you typed, a transport error) is written as an escape (`\n`, `\u001b`,
`\u202e`), so it can neither split a record nor forge another one, nor steer the
terminal; a message longer than 4000 characters is cut and ends in
`… (N more characters)`:

```text
2026-10-09T14:03:12.481Z WARN  [jobsuche.http] requests to mirror.test are sent unencrypted (http:, not https:)
2026-10-09T14:03:12.700Z WARN  [jobsuche.http] HTTP 503 from rest.arbeitsagentur.de: retry 1 of 2 in 200 ms
2026-10-09T14:03:12.902Z ERROR [jobsuche.api] HTTP 404 for GET https://rest.arbeitsagentur.de/jobboerse/jobsuche-service/pc/v4/jobdetails/…
```

```bash
jobsuche --log-format jsonl details 10001-0000000000-S 2>log.jsonl   # {"ts":"…","level":"ERROR","topic":"jobsuche.api","msg":"HTTP 404 …"}
```

```bash
# How many total matches for a query?
jobsuche search --was Pflege --wo Berlin | jq '.maxErgebnisse'

# Sort radius results by distance (km, a number)
jobsuche search --was Pflege --wo "München" --umkreis 50 \
  | jq '.ergebnisliste | sort_by(.entfernung)
        | .[] | {titel: .stellenangebotsTitel, ort: .stellenlokationen[0].adresse.ort, km: .entfernung}'

# Chain search → details without copy-pasting a reference number
jobsuche details "$(jobsuche search --was Informatiker --wo Berlin --size 1 \
  | jq -r '.ergebnisliste[0].referenznummer')"
```

Use `--compact` for single-line JSON in pipelines and logs:

```bash
jobsuche --compact search --was Informatiker --size 5
```

`--compact` (and every global option) works **before or after** the command —
both `jobsuche --compact search …` and `jobsuche search … --compact` do the
same thing.

**Exit codes** make the CLI easy to use in scripts:

| Code | Meaning |
| --- | --- |
| `0` | success (also `--help` / `--version`) |
| `2` | bad usage / invalid argument (nothing was sent) |
| `3` | request rejected (`401`/`403`) — a missing or wrong API key, a refused network, or a redirect to another origin that dropped the key (the message says which) |
| `4` | listing not found (`404`) |
| `1` | any other error (network/transport failure, JSON parse error, etc.) |

## Troubleshooting

- **`command not found: jobsuche`** — the global npm bin directory isn't on
  your `PATH`. Run `npm prefix -g` and add its `bin/` subdirectory (on Windows,
  the directory itself), or run via
  `npx @maschinenlesbar.org/jobsuche-cli …`.
- **Exit `3` / "request rejected"** — the API declined the request. Check that
  `JOBSUCHE_API_KEY` is set and non-empty, that a key is stored
  (`jobsuche config get api-key`), or pass `--api-key` explicitly —
  `jobsuche obtain-key` gives you the current public value (see
  [Obtain key](#obtain-key)). A `403` with an empty body is ambiguous: the gateway
  sends the same response for a wrong key, for a network it refuses, and now and
  then for a valid key. If the key matches what `obtain-key` returns, retry once,
  then try from another network. The ERROR names where the rejected key came from
  (`--api-key`, `JOBSUCHE_API_KEY`, or a file by its path; for the credentials file with
  `jobsuche obtain-key --save` to store the current one); when
  no key was sent at all, the hint says so.
- **Exit `3` / "… use an https base URL"** — `--base-url` starts with `http://`;
  the gateway redirects to `https://`, and the key is not sent across that change
  of scheme, so the request arrived without it. The key is fine: use the `https://`
  URL the message names.
- **Exit `4` / "not found"** — the listing no longer exists. Listings expire;
  re-run a fresh `search` to get current `referenznummer` values.
- **Exit `1` / "could not reach the API"** — connectivity, DNS, or a timeout. Try again
  or raise the limit with `--timeout 60000`.
- **Exit `1` / "Response exceeded maxResponseBytes"** — the API answered, but with more
  than the size cap (100 MiB by default) allows; the message says so. Raise it with
  `--max-response-bytes` (`0` = no limit), or ask for less (`--size`).
- **No `ergebnisliste` in the result** — the search matched nothing (the key is
  left out rather than sent empty, and so is `facetten`); broaden `--was`, widen
  `--umkreis`, or drop filters.

## Global options

These apply to every command and may be given before *or* after it:

| Option | Description |
| --- | --- |
| `-V, --version` | Print the version number |
| `-h, --help` | Show help for the program or a command |
| `--compact` | Print JSON on a single line instead of pretty-printed |
| `--log-format <format>` | How errors, warnings and notes are written to stderr: `text` (default; log4j style, `2026-10-09T14:03:12.481Z WARN  [jobsuche.http] …`) or `jsonl` (one JSON object per line: `ts`, `level`, `topic`, `msg`). stdout is not affected |
| `--api-key <key>` | Override or supply the `X-API-Key` (else `JOBSUCHE_API_KEY` or the file `JOBSUCHE_API_KEY_FILE` names, else the key stored with `jobsuche config set api-key`). A key with control characters or characters above U+00FF is a usage error (exit `2`) that never repeats the key, from the flag or the env var |
| `--base-url <url>` | API base URL (default `https://rest.arbeitsagentur.de`; http(s), a path prefix is fine, no `?query` or `#fragment`, no backslash, no surrounding or inner whitespace, the scheme followed by exactly `//` and the host (`http:host` and `http:///host` are usage errors); requests go to the URL as a URL parser reads it (host lower-cased, a default port dropped); a `%` in a `user:password@` part must be an escape, `%25` for a literal one). A `user:password@` part is sent but shown as `***@` in everything the CLI prints, usage errors included. Plain `http:` to a host other than loopback (`localhost`, `127.0.0.0/8`, `::1`) logs one `WARN` record of `jobsuche.http` (`… sent unencrypted to <host> (http:, not https:)`) on stderr per run, naming the API key and the base URL's credentials when they travel (never their value); stdout and the exit code are unchanged |
| `--timeout <ms>` | Time limit per request, reading the whole response included (default `30000`; at most `2147483647`) |
| `--user-agent <ua>` | `User-Agent` header value (not blank; no control characters or characters above U+00FF, which a header cannot carry) |
| `--max-retries <n>` | Retries for transient `429`/`503` responses (default `2`, at most `10`). Each retry waits the server's `Retry-After` (up to 30 s; a longer one is not retried, and the error names it) or else backs off linearly. Each retry logs one WARN record of `jobsuche.http` before it waits (`HTTP 503 from host: retry 1 of 3 in 2 s`) |
| `--max-response-bytes <n>` | Cap response body size in bytes (`0` = unlimited; default 100 MiB). A larger answer is an error (exit `1`) that names this option |

### Advanced — pointing at a proxy or staging host

If you need to point at a proxy or staging server instead of the live API:

```bash
jobsuche --base-url https://proxy.internal.example search --was Pflege
```

If the API redirects across an origin boundary (different scheme/host/port),
the tool **strips your key** before following, so it never leaks to another
host. That includes `http:` → `https:`: the gateway answers a plain-`http` base
URL with a redirect to `https`, which then arrives without the key, and the
`403` says so ("use an https base URL") rather than blaming the key. The CLI also
warns when a key or a `user:password@` would go to a plain-`http` host other
than `localhost`. A `user:password@` in the base URL is sent as
`Authorization: Basic`, to that origin only.

## Learn more

- **[SKILLS.md](https://github.com/maschinenlesbar-org/jobsuche-cli/blob/main/SKILLS.md)** — Claude Code Agent Skills bundled with this repo
  (market scan, job hunt, employer watch), installable as a plugin.
- **[Usage.md](https://github.com/maschinenlesbar-org/jobsuche-cli/blob/main/Usage.md)** — full use-case-driven cookbook.
- **[GLOSSARY.md](https://github.com/maschinenlesbar-org/jobsuche-cli/blob/main/GLOSSARY.md)** — every flag and domain term explained.
- **[DEVELOPING.md](https://github.com/maschinenlesbar-org/jobsuche-cli/blob/main/DEVELOPING.md)** — TypeScript library usage, architecture, testing, CI.
- **[MCP.md](https://github.com/maschinenlesbar-org/jobsuche-cli/blob/main/MCP.md)** — the same use cases as the tools of the MCP server, for any MCP client.

## Data license

This CLI is a **client** — it accesses data it does not own or redistribute. The
upstream data is © its provider and licensed **separately from this tool's code**.
See **[DATA_LICENSE.md](DATA_LICENSE.md)**.

> [!WARNING]
> **Not open data.** Bundesagentur für Arbeit — full copyright, use restricted to
> job-placement purposes, automated access forbidden by the terms. Personal lookup
> only; no redistribution or commercial reuse. Records may contain personal data
> (GDPR applies).

## License

**[AGPL-3.0-or-later](LICENSE)**. Note the AGPL's §13 network clause: if you run a
modified version as a network service, you must offer that modified source to the
service's users.

See **[LICENSING.md](LICENSING.md)** for details, and **[CONTRIBUTING.md](CONTRIBUTING.md)**
for the contribution policy (this project does not accept external code
contributions).
