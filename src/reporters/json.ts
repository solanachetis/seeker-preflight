import type { PreflightReport } from "../types.js";

export const formatJson = (report: PreflightReport): string => JSON.stringify(report, null, 2) + "\n";
