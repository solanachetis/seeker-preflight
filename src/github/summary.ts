import type { CheckStatus, PreflightReport } from "../types.js";

const LABELS: Record<CheckStatus, string> = { pass: "✅ Pass", warn: "⚠️ Warning", fail: "❌ Fail", skip: "➖ Skipped" };
const MAX_LENGTH = 1000;

/** Every symbol becomes an HTML entity, so that no value can add HTML, an outside link, an image or a table cell. */
function text(value: string): string {
  const short = value.length > MAX_LENGTH ? `${value.slice(0, MAX_LENGTH)}...` : value;
  return short
    .replace(/\s+/g, " ")
    .replace(/\p{C}/gu, "?")
    .replace(/[!-/:-@[-`{-~]/g, (symbol) => `&#${symbol.charCodeAt(0)};`);
}

export function formatSummary(report: PreflightReport, options: { strict: boolean }): string {
  const { metadata, summary } = report;
  const blocked = summary.fail > 0 || (options.strict && summary.warn > 0);
  const lines = [
    "## Seeker preflight",
    "",
    blocked
      ? "**Fix the points below before you submit.**"
      : summary.warn > 0
        ? "**Nothing blocking, but read the warnings.** The store review still decides."
        : "**No problem found by these checks.** The store review still decides.",
    "",
  ];
  if (metadata) {
    lines.push(
      "| App | |",
      "| --- | --- |",
      `| Package | ${text(metadata.packageName ?? "unknown")} |`,
      `| Version | ${text(metadata.versionName ?? "unknown")} (code ${metadata.versionCode ?? "unknown"}) |`,
      `| SHA-256 | ${text(metadata.sha256 ?? "none")} |`,
      "",
    );
  }
  lines.push("| Result | Check | Details |", "| --- | --- | --- |");
  for (const { id, status, title, message, fix } of report.checks) {
    lines.push(`| ${LABELS[status]} | ${id} ${text(title)} | ${text(message)}${fix ? `<br>Fix: ${text(fix)}` : ""} |`);
  }
  lines.push("", `Unofficial community tool, seeker-preflight ${text(report.toolVersion)}.`, "");
  return lines.join("\n");
}
