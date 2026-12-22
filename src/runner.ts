import { checkApk } from "./apk/checks.js";
import { checkSecrets } from "./code/checks.js";
import type { ApkMetadata, CheckResult, PreflightOptions, PreflightReport } from "./types.js";
import { checkLegalPage, type FetchLike } from "./web/checks.js";

export interface RunnerDependencies {
  fetchPage: FetchLike;
  now: Date;
  toolVersion: string;
}

export async function runPreflight(options: PreflightOptions, deps: RunnerDependencies): Promise<PreflightReport> {
  const checks: CheckResult[] = [];
  let metadata: ApkMetadata | null = null;

  if (options.apk !== undefined) {
    const apk = await checkApk(options.apk, deps.now);
    metadata = apk.metadata;
    checks.push(...apk.checks);
  }
  const pages: Promise<CheckResult>[] = [];
  if (options.privacy !== undefined) {
    pages.push(checkLegalPage("Privacy policy", options.privacy, options.timeoutMs, deps.fetchPage));
  }
  if (options.terms !== undefined) {
    pages.push(checkLegalPage("Terms of use", options.terms, options.timeoutMs, deps.fetchPage));
  }
  checks.push(...(await Promise.all(pages)));
  if (options.project !== undefined) checks.push(await checkSecrets(options.project));

  const count = (status: CheckResult["status"]) => checks.filter((check) => check.status === status).length;
  const fail = count("fail");
  const warn = count("warn");
  return {
    schemaVersion: "1.0",
    toolVersion: deps.toolVersion,
    timestamp: deps.now.toISOString(),
    summary: {
      status: fail > 0 ? "fail" : warn > 0 ? "warn" : "pass",
      pass: count("pass"),
      warn,
      fail,
      skip: count("skip"),
    },
    metadata,
    checks,
  };
}
