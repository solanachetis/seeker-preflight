import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, expect, it } from "vitest";
import { main } from "../src/main.js";
import { createApk } from "./fixtures/apk.js";

let folder: string;
const path = (name: string) => join(folder, name);
beforeAll(async () => {
  folder = await mkdtemp(join(tmpdir(), "seeker preflight "));
  await writeFile(path("good.apk"), createApk());
  await writeFile(path("old.apk"), createApk({ manifest: { targetSdk: 30 } }));
  await writeFile(path("debug.apk"), createApk({ manifest: { debuggable: true, versionName: "1\u001b[2J" } }));
});
afterAll(() => rm(folder, { recursive: true, force: true }));

async function run(...args: string[]) {
  let out = "";
  let err = "";
  const code = await main(args, {
    stdout: (text) => void (out += text),
    stderr: (text) => void (err += text),
    color: false,
    fetchPage: async () => new Response("text"),
    now: new Date("2026-12-22T00:00:00Z"),
  });
  return { code, out, err };
}

it("exits with 0, or 1 on a failure, or 1 on a warning with --strict", async () => {
  expect((await run(path("good.apk"), "--strict", "--privacy", "https://example.com/p")).code).toBe(0);
  expect((await run(path("debug.apk"))).code).toBe(1);
  expect((await run(path("old.apk"))).code).toBe(0);
  expect((await run("--apk", path("old.apk"), "--strict")).code).toBe(1);
});

it.each([
  [[]],
  [["missing.apk"]],
  [["--project", "missing-folder"]],
  [["--unknown"]],
  [["a.apk", "b.apk"]],
  [["--privacy", "https://example.com", "--timeout", "soon"]],
])("exits with 2 on wrong usage: %o", async (args) => {
  const { code, out, err } = await run(...args);
  expect(code).toBe(2);
  expect(out).toBe("");
  expect(err).not.toBe("");
});

it("prints a JSON report that follows the 1.0 schema", async () => {
  const report = JSON.parse((await run(path("old.apk"), "--terms", "https://example.com/t", "--json")).out);
  expect(report).toMatchObject({
    schemaVersion: "1.0",
    toolVersion: "0.1.0",
    timestamp: "2026-12-22T00:00:00.000Z",
    summary: { status: "warn", pass: 7, warn: 1, fail: 0, skip: 0 },
    metadata: { packageName: "com.example.app" },
  });
  expect(report.checks).toHaveLength(8);
});

it("prints plain ASCII and neutralises control characters from the APK", async () => {
  const { out } = await run(path("debug.apk"));
  expect(out).toMatch(/^[\x20-\x7e\n]*$/);
  expect(out).toContain("FAIL  APK-004");
  expect(out).toContain("Fix: ");
});

it("prints help and version", async () => {
  expect(await run("--help")).toMatchObject({ code: 0, err: "" });
  expect((await run("-v")).out).toBe("0.1.0\n");
});
