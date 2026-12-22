import type { CheckGroup, CheckStatus, PreflightReport } from "../types.js";

// ASCII only: Windows PowerShell 5.1 breaks many other characters.
const GROUPS: [CheckGroup, string][] = [
  ["apk", "APK"],
  ["web", "WEB"],
  ["code", "CODE"],
];
const COLORS: Record<CheckStatus, number> = { pass: 32, warn: 33, fail: 31, skip: 90 };

/** Values from an APK are untrusted: control characters could rewrite the terminal. */
const clean = (text: string) => text.replace(/[\u0000-\u001f\u007f-\u009f]/g, "?");

export function formatTerminal(report: PreflightReport, options: { color: boolean; strict: boolean }): string {
  const paint = (code: number, text: string) => (options.color ? `\u001b[${code}m${text}\u001b[0m` : text);
  const lines = [`seeker-preflight ${report.toolVersion}`];

  const { metadata, summary } = report;
  if (metadata) {
    lines.push("");
    lines.push(`Package  ${clean(metadata.packageName ?? "unknown")}`);
    lines.push(`Version  ${clean(metadata.versionName ?? "unknown")} (code ${metadata.versionCode ?? "unknown"})`);
    lines.push(`SHA-256  ${metadata.sha256 ?? "none"}`);
  }

  for (const [group, title] of GROUPS) {
    const checks = report.checks.filter((check) => check.group === group);
    if (checks.length === 0) continue;
    lines.push("", title);
    for (const check of checks) {
      lines.push(`  ${paint(COLORS[check.status], check.status.toUpperCase())}  ${check.id}  ${check.title}`);
      lines.push(`        ${clean(check.message)}`);
      if (check.fix) lines.push(`        Fix: ${clean(check.fix)}`);
    }
  }

  const counts = `${summary.pass} passed, ${summary.warn} warnings, ${summary.fail} failed, ${summary.skip} skipped`;
  const blocked = summary.fail > 0 || (options.strict && summary.warn > 0);
  const verdict = blocked
    ? paint(COLORS.fail, "Fix the points above before you submit.")
    : summary.warn > 0
      ? paint(COLORS.warn, "Nothing blocking, but read the warnings.")
      : paint(COLORS.pass, "No problem found by these checks. The store review still decides.");
  lines.push("", counts, verdict, "");
  return lines.join("\n");
}
