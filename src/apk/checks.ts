import type { X509Certificate } from "node:crypto";
import { stat } from "node:fs/promises";
import type { ApkMetadata, CheckResult, CheckStatus } from "../types.js";
import { parseAndroidManifest, type AndroidManifest } from "./axml-parser.js";
import { readSignature, type SignatureInfo } from "./signing-block.js";
import { ZipReader } from "./zip-reader.js";

export const MAX_APK_SIZE = 2_147_483_648;
const RECOMMENDED_TARGET_SDK = 33;
const MAX_MANIFEST_SIZE = 16 * 1024 * 1024;
const PACKAGE_NAME = /^[a-zA-Z]\w*(\.[a-zA-Z]\w*)+$/;

const TITLES = {
  "APK-001": "Valid .apk file",
  "APK-002": "APK size is 2 GB or less",
  "APK-003": "Package name and version",
  "APK-004": "Release build (not debuggable)",
  "APK-005": "Release signature",
  "APK-006": "arm64-v8a support",
  "APK-007": "Modern target SDK",
} as const;
type ApkCheckId = keyof typeof TITLES;

function result(
  id: ApkCheckId,
  status: CheckStatus,
  message: string,
  extra: Pick<CheckResult, "fix" | "details"> = {},
): CheckResult {
  return { id, group: "apk", status, title: TITLES[id], message, ...extra };
}

const errorText = (error: unknown) => (error instanceof Error ? error.message : String(error));

export async function checkApk(path: string, now: Date): Promise<{ checks: CheckResult[]; metadata: ApkMetadata }> {
  const metadata: ApkMetadata = {
    packageName: null,
    versionCode: null,
    versionName: null,
    sha256: null,
    signingSchemes: [],
    abis: [],
  };
  const size = checkSize((await stat(path)).size);

  let zip: ZipReader;
  try {
    zip = await ZipReader.open(path);
  } catch (error) {
    const invalid = isBundleName(path)
      ? bundleResult()
      : result("APK-001", "fail", `This file is not a readable APK: ${errorText(error)}.`, {
          fix: "Rebuild the release APK, or copy it again if the file was cut short.",
        });
    return { checks: [invalid, size, ...skipped("the file could not be read")], metadata };
  }

  try {
    if (isBundleName(path) || zip.entries.has("base/manifest/AndroidManifest.xml")) {
      return { checks: [bundleResult(), size, ...skipped("the file is not an APK")], metadata };
    }
    if (!zip.entries.has("AndroidManifest.xml")) {
      const missing = result("APK-001", "fail", "This ZIP file has no AndroidManifest.xml, so it is not an APK.", {
        fix: "Pass the .apk file produced by your release build.",
      });
      return { checks: [missing, size, ...skipped("the file is not an APK")], metadata };
    }

    const checks = [result("APK-001", "pass", "The file is a readable APK."), size];
    let manifest: AndroidManifest | null = null;
    try {
      manifest = parseAndroidManifest(await zip.readEntry("AndroidManifest.xml", MAX_MANIFEST_SIZE));
      metadata.packageName = manifest.packageName;
      metadata.versionCode = typeof manifest.versionCode === "number" ? manifest.versionCode : null;
      metadata.versionName =
        manifest.versionName && manifest.versionName !== "unresolved" ? manifest.versionName.text : null;
      checks.push(checkIdentity(manifest), checkDebuggable(manifest));
    } catch (error) {
      checks.push(
        result("APK-003", "fail", `The Android manifest could not be read: ${errorText(error)}.`, {
          fix: "Rebuild the release APK with the standard Android build tools.",
        }),
        result("APK-004", "skip", "Not checked: the Android manifest could not be read."),
      );
    }

    checks.push(await checkSignature(zip, metadata, now));
    checks.push(checkAbis(zip, metadata));
    checks.push(
      manifest
        ? checkTargetSdk(manifest)
        : result("APK-007", "skip", "Not checked: the Android manifest could not be read."),
    );
    return { checks, metadata };
  } finally {
    await zip.close();
  }
}

const isBundleName = (path: string) => /\.aab$/i.test(path);

function bundleResult(): CheckResult {
  return result("APK-001", "fail", "This is an Android App Bundle (.aab). The dApp Store only accepts a signed APK.", {
    fix: 'Build an APK instead: "./gradlew assembleRelease", or "buildType": "apk" in eas.json with Expo.',
  });
}

function skipped(reason: string): CheckResult[] {
  return (["APK-003", "APK-004", "APK-005", "APK-006", "APK-007"] as const).map((id) =>
    result(id, "skip", `Not checked: ${reason}.`),
  );
}

export function checkSize(bytes: number): CheckResult {
  const details = { bytes, maxBytes: MAX_APK_SIZE };
  if (bytes <= MAX_APK_SIZE) {
    return result("APK-002", "pass", `The file is ${(bytes / 1024 / 1024).toFixed(2)} MB.`, { details });
  }
  return result("APK-002", "fail", "The file is over 2 GB. The Publisher Portal will refuse it.", {
    fix: "Move large assets out of the APK and download them from the app.",
    details,
  });
}

function checkIdentity(manifest: AndroidManifest): CheckResult {
  const problems: string[] = [];
  const unresolved: string[] = [];
  if (!manifest.packageName || !PACKAGE_NAME.test(manifest.packageName)) {
    problems.push("the package name is missing or invalid");
  }
  if (manifest.versionCode === "unresolved") unresolved.push("versionCode");
  else if (!manifest.versionCode) problems.push("versionCode is missing or 0");
  if (manifest.versionName === "unresolved") unresolved.push("versionName");
  else if (!manifest.versionName?.text.trim()) problems.push("versionName is missing or empty");

  if (problems.length > 0) {
    return result("APK-003", "fail", `Android cannot identify this release: ${problems.join(", ")}.`, {
      fix: "Set applicationId, versionCode (1 or more) and versionName in your Gradle file, then rebuild.",
    });
  }
  if (unresolved.length > 0) {
    return result("APK-003", "warn", `Could not read ${unresolved.join(" and ")}: the value is stored in resources.`, {
      fix: 'Check it with "aapt2 dump badging app-release.apk".',
    });
  }
  return result("APK-003", "pass", "Package name, versionCode and versionName are set.");
}

function checkDebuggable(manifest: AndroidManifest): CheckResult {
  if (manifest.debuggable === true) {
    return result("APK-004", "fail", "This is a debug build (android:debuggable=true). The dApp Store rejects it.", {
      fix: 'Build the release variant: "./gradlew assembleRelease".',
    });
  }
  if (manifest.debuggable === "unresolved") {
    return result("APK-004", "warn", "android:debuggable points to a resource, so its value could not be read.", {
      fix: "Remove android:debuggable from AndroidManifest.xml and let Gradle set it.",
    });
  }
  return result("APK-004", "pass", "The APK is not debuggable.");
}

async function checkSignature(zip: ZipReader, metadata: ApkMetadata, now: Date): Promise<CheckResult> {
  let signature: SignatureInfo;
  try {
    signature = await readSignature(zip);
  } catch (error) {
    return result("APK-005", "fail", `The APK signature could not be read: ${errorText(error)}.`, {
      fix: "Sign the APK again with your release key (apksigner sign).",
    });
  }
  const { schemes, certificate } = signature;
  if (!certificate) {
    return result("APK-005", "fail", "The APK is not signed. It cannot be installed or submitted.", {
      fix: "Sign it with your release key: apksigner sign --ks <your.keystore> app-release.apk",
    });
  }
  metadata.signingSchemes = schemes;
  metadata.sha256 = certificate.fingerprint256;
  return evaluateCertificate(certificate, schemes, now);
}

function evaluateCertificate(certificate: X509Certificate, schemes: string[], now: Date): CheckResult {
  const details = { sha256: certificate.fingerprint256, signingSchemes: schemes, validTo: certificate.validTo };
  if (certificate.subject?.split("\n").includes("CN=Android Debug")) {
    return result("APK-005", "fail", "The APK is signed with the Android debug key. The dApp Store rejects it.", {
      fix: "Sign it with your own release key, and use that same key for every future update.",
      details,
    });
  }
  if (new Date(certificate.validTo) < now) {
    return result("APK-005", "fail", `The signing certificate expired on ${certificate.validTo}.`, {
      fix: "For a new app, create a new release key. For a published app, contact Solana Mobile before changing keys.",
      details,
    });
  }
  if (schemes.every((scheme) => scheme === "v1")) {
    return result("APK-005", "warn", "The APK only has a v1 signature. Recent Android versions may refuse to install it.", {
      fix: "Sign it with apksigner, which adds v2 and v3 signatures (jarsigner only writes v1).",
      details,
    });
  }
  const modern = schemes.filter((scheme) => scheme !== "v1").join(", ");
  const legacy = schemes.includes("v1") ? " A v1 signature is also present, for old Android versions only." : "";
  return result("APK-005", "pass", `Release certificate found (signature ${modern}).${legacy}`, { details });
}

function checkAbis(zip: ZipReader, metadata: ApkMetadata): CheckResult {
  const abis = new Set<string>();
  for (const name of zip.entries.keys()) {
    const abi = /^lib\/([^/]+)\/.+\.so$/.exec(name)?.[1];
    if (abi) abis.add(abi);
  }
  metadata.abis = [...abis].sort();
  if (abis.size === 0) return result("APK-006", "pass", "No native code: the app runs on any processor.");
  if (abis.has("arm64-v8a")) return result("APK-006", "pass", "Native code includes arm64-v8a.");
  return result("APK-006", "fail", `Native code is built for ${metadata.abis.join(", ")} only, not for the Seeker.`, {
    fix: 'Add "arm64-v8a" to ndk.abiFilters (or reactNativeArchitectures), then rebuild.',
  });
}

function checkTargetSdk({ targetSdk }: AndroidManifest): CheckResult {
  const fix = `Set targetSdk to ${RECOMMENDED_TARGET_SDK} or higher in your Gradle file, then test the app again.`;
  if (targetSdk === "unresolved") {
    return result("APK-007", "warn", "targetSdkVersion could not be read.", { fix });
  }
  if (targetSdk === null) {
    return result("APK-007", "warn", "targetSdkVersion is not set, so Android runs the app in an old compatibility mode.", { fix });
  }
  const details = { targetSdk, recommended: RECOMMENDED_TARGET_SDK };
  if (targetSdk < RECOMMENDED_TARGET_SDK) {
    return result("APK-007", "warn", `targetSdkVersion is ${targetSdk}, so Android runs the app in a compatibility mode.`, { fix, details });
  }
  return result("APK-007", "pass", `targetSdkVersion is ${targetSdk}.`, { details });
}
