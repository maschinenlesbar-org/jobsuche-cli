// What credentials.ts (the kit) needs to know about this API: its credentials, their variables and
// flags, and the names messages use. Per repository.

import { headerValueProblem } from "./validate.js";
import type { CredentialSpec } from "./credentials.js";

export { JobsucheError as ClientError, JobsucheValidationError as UsageError } from "./errors.js";

/** The CLI's command, as messages name it (`jobsuche config set …`), in the MCP server too. */
export const PROGRAM = "jobsuche";

/** The directory of the credentials file, below $XDG_CONFIG_HOME or ~/.config. */
export const CONFIG_DIR_NAME = "jobsuche";

/** What the credentials are, in the middle of a sentence. */
export const SUBJECT = "the Jobsuche API key";

/** An example of piping a value into `config set`, for its help. */
export const PIPE_EXAMPLE = "jobsuche obtain-key | jobsuche config set api-key";

/** `--api-key` takes the key itself: it is public, the same for everybody (`jobsuche obtain-key`). */
export const CREDENTIALS: readonly CredentialSpec[] = [
  { name: "api-key", env: "JOBSUCHE_API_KEY", flag: "--api-key", argv: "value", kind: "key", problem: headerValueProblem },
];
