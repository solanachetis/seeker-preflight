import { readFileSync } from "node:fs";
import { stat } from "node:fs/promises";
import { parseArgs } from "node:util";
import { formatJson } from "./reporters/json.js";
import { formatTerminal } from "./reporters/terminal.js";
import { runPreflight } from "./runner.js";
import type { PreflightOptions } from "./types.js";
import type { FetchLike } from "./web/checks.js";

const HELP = `Usage: seeker-preflight [app-release.apk] [options]

Checks an app before you submit it to the Solana dApp Store.

  -a, --apk <path>      APK to check (same as the first argument)
      --privacy <url>   Privacy policy page
      --terms <url>     Terms of use page
  -p, --project <dir>   Source folder to scan for exposed secrets
      --json            Print a JSON report
      --strict          Exit with code 1 on warnings too
      --timeout <ms>    Limit for each page (default 10000)
      --no-color        Plain output
  -h, --help            Show this help
  -v, --version         Show the version

Exit codes: 0 no failure, 1 at least one failure, 2 wrong usage.
`;

export interface Environment {
  stdout: (text: string) => void;
  stderr: (text: string) => void;
  color: boolean;
  fetchPage: FetchLike;
  now: Date;
}

class UsageError extends Error {}

export async function main(args: string[], env: Environment): Promise<0 | 1 | 2> {
  try {
    const values = parse(args);
    const toolVersion = readVersion();
    if (values.help) {
      env.stdout(HELP);
      return 0;
    }
    if (values.version) {
      env.stdout(`${toolVersion}\n`);
      return 0;
    }
    const options = await toOptions(values);
    if (!options) {
      env.stderr(HELP);
      return 2;
    }
    const report = await runPreflight(options, { fetchPage: env.fetchPage, now: env.now, toolVersion });
    const strict = values.strict === true;
    const color = env.color && !values["no-color"];
    env.stdout(values.json ? formatJson(report) : formatTerminal(report, { color, strict }));
    return report.summary.fail > 0 || (strict && report.summary.warn > 0) ? 1 : 0;
  } catch (error) {
    env.stderr(`Error: ${error instanceof Error ? error.message : String(error)}\n`);
    if (error instanceof UsageError) env.stderr("Run seeker-preflight --help to see the options.\n");
    return 2;
  }
}

function parse(args: string[]) {
  try {
    const { values, positionals } = parseArgs({
      args,
      allowPositionals: true,
      options: {
        apk: { type: "string", short: "a" },
        privacy: { type: "string" },
        terms: { type: "string" },
        project: { type: "string", short: "p" },
        json: { type: "boolean" },
        strict: { type: "boolean" },
        timeout: { type: "string" },
        "no-color": { type: "boolean" },
        help: { type: "boolean", short: "h" },
        version: { type: "boolean", short: "v" },
      },
    });
    if (positionals.length + (values.apk === undefined ? 0 : 1) > 1) throw new Error("Pass only one APK.");
    return { ...values, apk: values.apk ?? positionals[0] };
  } catch (error) {
    throw new UsageError(error instanceof Error ? error.message : String(error));
  }
}

type Targets = Partial<Record<"apk" | "project" | "privacy" | "terms" | "timeout", string | undefined>>;

/** Null when there is nothing to check. */
export async function toOptions(values: Targets): Promise<PreflightOptions | null> {
  const { apk, project, privacy, terms } = values;
  const timeoutMs = Number(values.timeout ?? 10_000);
  if (!Number.isInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 600_000) {
    throw new UsageError("timeout must be a whole number of milliseconds between 1 and 600000.");
  }
  if ([apk, project, privacy, terms].every((target) => target === undefined)) return null;
  if (apk !== undefined && !(await stat(apk).catch(() => null))?.isFile()) {
    throw new UsageError(`APK file not found: ${apk}`);
  }
  if (project !== undefined && !(await stat(project).catch(() => null))?.isDirectory()) {
    throw new UsageError(`Project folder not found: ${project}`);
  }
  return { apk, project, privacy, terms, timeoutMs };
}

export function readVersion(): string {
  const text = readFileSync(new URL("../package.json", import.meta.url), "utf8");
  return (JSON.parse(text) as { version: string }).version;
}
