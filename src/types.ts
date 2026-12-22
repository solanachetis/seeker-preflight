export type CheckStatus = "pass" | "warn" | "fail" | "skip";
export type CheckGroup = "apk" | "web" | "code";

export interface CheckResult {
  id: string;
  group: CheckGroup;
  status: CheckStatus;
  title: string;
  message: string;
  fix?: string;
  details?: Record<string, unknown>;
}

export interface ApkMetadata {
  packageName: string | null;
  versionCode: number | null;
  versionName: string | null;
  sha256: string | null;
  signingSchemes: string[];
  abis: string[];
}

export interface PreflightOptions {
  apk?: string;
  project?: string;
  privacy?: string;
  terms?: string;
  timeoutMs: number;
}

export interface PreflightReport {
  schemaVersion: "1.0";
  toolVersion: string;
  timestamp: string;
  summary: { status: "pass" | "warn" | "fail"; pass: number; warn: number; fail: number; skip: number };
  metadata: ApkMetadata | null;
  checks: CheckResult[];
}
