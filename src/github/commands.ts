import { randomBytes } from "node:crypto";

// GitHub runs any log line that looks like a "::command::", even indented, or that contains
// "##[command]". Names and versions read from an APK must never be able to do that.

const escapeData = (text: string) => text.replace(/%/g, "%25").replace(/\r/g, "%0D").replace(/\n/g, "%0A");
const escapeProperty = (text: string) => escapeData(text).replace(/:/g, "%3A").replace(/,/g, "%2C");
const removeControls = (text: string) => text.replace(/[^\P{C}\n]/gu, "?");

export function annotation(level: "error" | "warning", title: string, message: string): string {
  return `::${level} title=${escapeProperty(removeControls(title))}::${escapeData(removeControls(message))}\n`;
}

/** Prints text while GitHub ignores commands: only the random token turns them on again. */
export function withoutCommands(text: string): string {
  const token = randomBytes(16).toString("hex");
  return `::stop-commands::${token}\n${text.replace(/\n?$/, "\n")}::${token}::\n`;
}
