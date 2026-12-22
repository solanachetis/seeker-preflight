import { X509Certificate } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { checkApk, checkSize, MAX_APK_SIZE } from "../src/apk/checks.js";
import { createApk, createZip, type ApkOptions } from "./fixtures/apk.js";
import { createCertificate } from "./fixtures/certificate.js";

const NOW = new Date("2026-12-22T00:00:00Z");
let folder: string;
beforeAll(async () => void (folder = await mkdtemp(join(tmpdir(), "seeker preflight "))));
afterAll(() => rm(folder, { recursive: true, force: true }));

async function check(content: Buffer, name = "app.apk") {
  const path = join(folder, name);
  await writeFile(path, content);
  const { checks, metadata } = await checkApk(path, NOW);
  return { metadata, checks, status: Object.fromEntries(checks.map((c) => [c.id, c.status])) };
}
const checkOptions = (options: ApkOptions) => check(createApk(options));

describe("a valid release APK", () => {
  it("passes every check and reports its identity", async () => {
    const certificate = createCertificate();
    const { status, metadata } = await checkOptions({
      signers: { v2: certificate, v3: certificate },
      libs: ["lib/arm64-v8a/libapp.so", "lib/armeabi-v7a/libapp.so"],
      comment: "a ZIP comment",
    });
    expect(new Set(Object.values(status))).toEqual(new Set(["pass"]));
    expect(Object.keys(status)).toHaveLength(7);
    expect(metadata).toEqual({
      packageName: "com.example.app",
      versionCode: 7,
      versionName: "1.2.0",
      sha256: new X509Certificate(certificate).fingerprint256,
      signingSchemes: ["v2", "v3"],
      abis: ["arm64-v8a", "armeabi-v7a"],
    });
  });

  it("reads UTF-16 manifests", async () => {
    const { metadata } = await checkOptions({ manifest: { utf16: true, versionName: "2.0 été" } });
    expect(metadata).toMatchObject({ packageName: "com.example.app", versionName: "2.0 été" });
  });
});

describe("APK-001 format", () => {
  it("rejects bundles by extension and by content", async () => {
    const byName = await check(Buffer.from("anything"), "app.aab");
    const byContent = await check(createZip({ "base/manifest/AndroidManifest.xml": Buffer.from("x") }));
    for (const { checks, status } of [byName, byContent]) {
      expect(status["APK-001"]).toBe("fail");
      expect(checks[0]?.message).toContain("App Bundle");
      expect(status["APK-005"]).toBe("skip");
    }
  });

  it("rejects empty, random, truncated and unrelated files", async () => {
    const apk = createApk();
    const files = [Buffer.alloc(0), Buffer.alloc(500, 1), apk.subarray(0, apk.length - 40), createZip({ a: Buffer.from("b") })];
    for (const file of files) expect((await check(file)).status["APK-001"]).toBe("fail");
  });

  it("never throws on damaged files", async () => {
    const apk = createApk({ v1: createCertificate() });
    for (let i = 0; i < apk.length; i += 3) {
      const damaged = Buffer.from(apk);
      damaged[i] = damaged[i]! ^ 0xff;
      expect((await check(damaged)).checks).toHaveLength(7);
    }
  });
});

it("APK-002 accepts exactly 2 GB and rejects one more byte", () => {
  expect(checkSize(MAX_APK_SIZE).status).toBe("pass");
  expect(checkSize(MAX_APK_SIZE + 1).status).toBe("fail");
});

describe("APK-003 identity", () => {
  it.each([{ packageName: "app" }, { packageName: "" }, { versionCode: 0 }, { versionName: "" }])("rejects %o", async (manifest) => {
    expect((await checkOptions({ manifest })).status["APK-003"]).toBe("fail");
  });
  it("warns when the version name is a resource", async () => {
    const { status } = await checkOptions({ manifest: { versionName: { reference: 0x7f010001 } } });
    expect(status["APK-003"]).toBe("warn");
  });
});

it("APK-004 rejects debuggable builds only", async () => {
  expect((await checkOptions({ manifest: { debuggable: true } })).status["APK-004"]).toBe("fail");
  expect((await checkOptions({ manifest: { debuggable: false } })).status["APK-004"]).toBe("pass");
});

describe("APK-005 signature", () => {
  it("rejects unsigned, debug and expired APKs", async () => {
    const debug = createCertificate({ debug: true });
    const expired = createCertificate({ validTo: "2025-01-01" });
    for (const signers of [null, { v2: debug }, { v3: expired }]) {
      expect((await checkOptions({ signers })).status["APK-005"]).toBe("fail");
    }
  });
  it("warns when only v1 is present", async () => {
    const v1 = createCertificate();
    const { status, metadata } = await checkOptions({ signers: null, v1 });
    expect(status["APK-005"]).toBe("warn");
    expect(metadata.signingSchemes).toEqual(["v1"]);
    expect(metadata.sha256).toBe(new X509Certificate(v1).fingerprint256);
  });
  it("mentions a v1 signature apart from the modern ones", async () => {
    const certificate = createCertificate();
    const { checks, status } = await checkOptions({ signers: { v2: certificate }, v1: certificate });
    expect(status["APK-005"]).toBe("pass");
    expect(checks.find(({ id }) => id === "APK-005")?.message).toBe(
      "Release certificate found (signature v2). A v1 signature is also present, for old Android versions only.",
    );
  });
  it("reports the newest certificate after a key rotation", async () => {
    const [old, rotated] = [createCertificate(), createCertificate()];
    const { metadata } = await checkOptions({ signers: { v2: old, v3: old, "v3.1": rotated } });
    expect(metadata.signingSchemes).toEqual(["v2", "v3", "v3.1"]);
    expect(metadata.sha256).toBe(new X509Certificate(rotated).fingerprint256);
  });
});

it("APK-006 accepts no native code and rejects 32-bit only", async () => {
  expect((await checkOptions({})).status["APK-006"]).toBe("pass");
  expect((await checkOptions({ libs: ["lib/armeabi-v7a/libapp.so"] })).status["APK-006"]).toBe("fail");
});

it("APK-007 warns below SDK 33 or when it is missing", async () => {
  for (const [targetSdk, expected] of [[33, "pass"], [32, "warn"], [null, "warn"]] as const) {
    expect((await checkOptions({ manifest: { targetSdk } })).status["APK-007"]).toBe(expected);
  }
});
