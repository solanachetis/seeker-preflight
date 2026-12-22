import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, expect, it } from "vitest";
import { runAction } from "../src/github/action.js";
import { createApk } from "./fixtures/apk.js";

// Tries every way out: a log command, both output formats, a table cell, HTML and a link.
const HOSTILE = "1\n::error::pwned\r\n##[add-path]/evil\nstatus=pass\nEOF\n| x | <img src=x> [a](https://evil.example) %0A \u202e";

let folder: string;
let runs = 0;
const path = (name: string) => join(folder, name);
beforeAll(async () => {
  folder = await mkdtemp(join(tmpdir(), "seeker action "));
  await writeFile(path("good.apk"), createApk());
  await writeFile(path("old.apk"), createApk({ manifest: { targetSdk: 30 } }));
  await writeFile(path("hostile.apk"), createApk({ manifest: { debuggable: true, versionName: HOSTILE, packageName: HOSTILE } }));
});
afterAll(() => rm(folder, { recursive: true, force: true }));

async function run(inputs: Record<string, string>) {
  const outputFile = path(`output-${++runs}`);
  const summaryFile = path(`summary-${runs}`);
  await Promise.all([writeFile(outputFile, ""), writeFile(summaryFile, "")]);
  const env: Record<string, string> = { GITHUB_OUTPUT: outputFile, GITHUB_STEP_SUMMARY: summaryFile };
  for (const [name, value] of Object.entries(inputs)) env[`INPUT_${name.toUpperCase()}`] = value;
  let log = "";
  const code = await runAction({
    env,
    stdout: (text) => void (log += text),
    fetchPage: async () => new Response("text"),
    now: new Date("2026-12-22T00:00:00Z"),
  });
  const summary = await readFile(summaryFile, "utf8");
  return { code, commands: activeCommands(log), log, outputs: parseOutputs(await readFile(outputFile, "utf8")), summary };
}

/** Lines that GitHub would run, following ActionCommand.cs and ActionCommandManager.cs. */
function activeCommands(log: string): string[] {
  const commands: string[] = [];
  let token: string | null = null;
  for (const line of log.split(/\r\n|\r|\n/)) {
    if (token !== null) {
      if (line === `::${token}::`) token = null;
      continue;
    }
    const stop = /^::stop-commands::(.+)$/.exec(line);
    if (stop) token = stop[1]!;
    else if (line.trimStart().startsWith("::") || line.includes("##[")) commands.push(line);
  }
  expect(token).toBeNull();
  return commands;
}

/** Reads GITHUB_OUTPUT the way GitHub does. */
function parseOutputs(text: string): Record<string, string> {
  const outputs: Record<string, string> = {};
  const lines = text.split("\n");
  while (lines.length > 1) {
    const [name, delimiter] = lines.shift()!.split("<<");
    expect(delimiter).toMatch(/^end_[0-9a-f]{32}$/);
    const end = lines.indexOf(delimiter!);
    expect(end).toBeGreaterThan(-1);
    outputs[name!] = lines.splice(0, end + 1).slice(0, -1).join("\n");
  }
  return outputs;
}

it("passes a good APK, with its outputs and a summary", async () => {
  const { code, commands, log, outputs, summary } = await run({ apk: path("good.apk"), privacy: "https://example.com/p", strict: "true" });
  expect(code).toBe(0);
  expect(commands).toEqual([]);
  expect(log).toContain("PASS  APK-001");
  expect(outputs["status"]).toBe("pass");
  expect(JSON.parse(outputs["report"]!)).toMatchObject({ schemaVersion: "1.0", metadata: { packageName: "com.example.app" } });
  expect(summary).toContain("com&#46;example&#46;app");
  expect(summary).toContain("The store review still decides.");
});

it("warns without failing, unless strict is true", async () => {
  const relaxed = await run({ apk: path("old.apk"), strict: "false" });
  expect(relaxed.code).toBe(0);
  expect(relaxed.outputs["status"]).toBe("warn");
  expect(relaxed.commands).toEqual([expect.stringMatching(/^::warning title=APK-007 /)]);

  const strict = await run({ apk: path("old.apk"), strict: "TRUE" });
  expect(strict.code).toBe(1);
  expect(strict.commands).toEqual([expect.stringMatching(/^::warning /), expect.stringMatching(/^::error title=Strict mode::/)]);
});

it("keeps a hostile APK from running commands, adding outputs or changing the summary", async () => {
  const { code, commands, outputs, summary } = await run({ apk: path("hostile.apk") });
  expect(code).toBe(1);
  expect(commands.length).toBeGreaterThan(0);
  for (const command of commands) expect(command).toMatch(/^::(error|warning) title=APK-00\d /);
  expect(Object.keys(outputs)).toEqual(["status", "report"]);
  expect(outputs["status"]).toBe("fail");
  expect(JSON.parse(outputs["report"]!).metadata.versionName).toBe(HOSTILE);

  expect(summary).not.toMatch(/<(?!br>)|\]\(|https:|\u202e/);
  for (const row of summary.split("\n").filter((line) => line.startsWith("|"))) {
    expect([3, 4]).toContain(row.split("|").length - 1);
  }
});

it.each([
  [{}, "Set at least one"],
  [{ apk: "  " }, "Set at least one"],
  [{ apk: "missing\n::error::pwned" }, "APK file not found"],
  [{ project: "missing-folder" }, "Project folder not found"],
  [{ privacy: "https://example.com", timeout: "soon" }, "timeout must be"],
  [{ privacy: "https://example.com", strict: "yes" }, "strict input must be true or false"],
])("fails with one clear message on wrong inputs: %o", async (inputs, message) => {
  const { code, commands, outputs } = await run(inputs as Record<string, string>);
  expect(code).toBe(1);
  expect(commands).toHaveLength(1);
  expect(commands[0]).toContain(message);
  expect(outputs).toEqual({});
});

it("declares in action.yml exactly the inputs and outputs that the code uses", async () => {
  const yaml = await readFile(new URL("../action.yml", import.meta.url), "utf8");
  const section = (name: string) => [...yaml.split(`\n${name}:\n`)[1]!.split(/\n(?=\S)/)[0]!.matchAll(/^ {2}(\w+):/gm)].map((m) => m[1]);
  expect(section("inputs")).toEqual(["apk", "privacy", "terms", "project", "strict", "timeout"]);
  expect(section("outputs")).toEqual(["status", "report"]);
});
