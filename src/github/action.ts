import { randomBytes } from "node:crypto";
import { appendFile } from "node:fs/promises";
import { readVersion, toOptions } from "../main.js";
import { formatTerminal } from "../reporters/terminal.js";
import { runPreflight } from "../runner.js";
import type { FetchLike } from "../web/checks.js";
import { annotation, withoutCommands } from "./commands.js";
import { formatSummary } from "./summary.js";

export interface ActionEnvironment {
  env: Record<string, string | undefined>;
  stdout: (text: string) => void;
  fetchPage: FetchLike;
  now: Date;
}

/** Entry point of the GitHub Action. Returns the exit code: 0 success, 1 failed step. */
export async function runAction({ env, stdout, fetchPage, now }: ActionEnvironment): Promise<0 | 1> {
  const input = (name: string) => env[`INPUT_${name.toUpperCase()}`]?.trim() || undefined;
  try {
    const strict = readBoolean("strict", input("strict"));
    const options = await toOptions({
      apk: input("apk"),
      privacy: input("privacy"),
      terms: input("terms"),
      project: input("project"),
      timeout: input("timeout"),
    });
    if (!options) throw new Error("Set at least one of these inputs: apk, privacy, terms, project.");

    const report = await runPreflight(options, { fetchPage, now, toolVersion: readVersion() });
    stdout(withoutCommands(formatTerminal(report, { color: false, strict })));
    for (const { id, status, title, message, fix } of report.checks) {
      if (status !== "fail" && status !== "warn") continue;
      stdout(annotation(status === "fail" ? "error" : "warning", `${id} ${title}`, fix ? `${message}\nFix: ${fix}` : message));
    }
    const failedByStrict = strict && report.summary.fail === 0 && report.summary.warn > 0;
    if (failedByStrict) stdout(annotation("error", "Strict mode", "Warnings fail this step because strict is true."));

    if (env["GITHUB_OUTPUT"]) {
      await appendFile(env["GITHUB_OUTPUT"], output("status", report.summary.status) + output("report", JSON.stringify(report)));
    }
    if (env["GITHUB_STEP_SUMMARY"]) await appendFile(env["GITHUB_STEP_SUMMARY"], formatSummary(report, { strict }));
    return report.summary.fail > 0 || failedByStrict ? 1 : 0;
  } catch (error) {
    stdout(annotation("error", "seeker-preflight could not run", error instanceof Error ? error.message : String(error)));
    return 1;
  }
}

function readBoolean(name: string, value = "false"): boolean {
  if (/^true$/i.test(value)) return true;
  if (/^false$/i.test(value)) return false;
  throw new Error(`The ${name} input must be true or false.`);
}

/** The random delimiter stops a value from closing its own block and adding other outputs. */
function output(name: string, value: string): string {
  const delimiter = `end_${randomBytes(16).toString("hex")}`;
  return `${name}<<${delimiter}\n${value}\n${delimiter}\n`;
}
