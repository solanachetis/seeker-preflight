import type { CheckResult } from "../types.js";

export type FetchLike = (url: string, init: RequestInit) => Promise<Response>;

const LOCAL_HOST = /^(localhost|.*\.localhost|127\..*|0\.0\.0\.0|\[::1\]|10\..*|192\.168\..*|172\.(1[6-9]|2\d|3[01])\..*)$/i;

/** WEB-004: the Publisher Portal needs a public HTTPS page for each legal link. */
export async function checkLegalPage(
  label: "Privacy policy" | "Terms of use",
  input: string,
  timeoutMs: number,
  fetchPage: FetchLike,
): Promise<CheckResult> {
  const base = { id: "WEB-004", group: "web" as const, title: `${label} page` };
  const fail = (message: string, fix: string, details: Record<string, unknown> = {}): CheckResult => ({
    ...base,
    status: "fail",
    message,
    fix,
    details: { url: input, ...details },
  });

  let url: URL;
  try {
    url = new URL(input);
  } catch {
    return fail("This is not a valid address.", "Use the full address, for example https://example.com/privacy");
  }
  if (url.protocol !== "https:") {
    return fail("The link does not use HTTPS. The Publisher Portal requires a public HTTPS page.", "Use an https:// address.");
  }
  if (LOCAL_HOST.test(url.hostname)) {
    return fail("This address only works on your own machine or network.", "Use the public address of the page.");
  }

  try {
    const response = await fetchPage(url.href, {
      redirect: "follow",
      signal: AbortSignal.timeout(timeoutMs),
      headers: { "user-agent": "seeker-preflight", accept: "text/html,*/*" },
    });
    const { status } = response;
    if (status !== 200) {
      await response.body?.cancel();
      const blocked = status === 403 || status === 429 || status === 503;
      return fail(
        `The page answered with HTTP ${status} instead of 200. Broken legal links are a common cause of rejection.`,
        blocked
          ? "Open the page in a private window. If it works there, your bot protection may also block the store's own check."
          : "Publish the page, or correct the link.",
        { httpStatus: status },
      );
    }
    if (response.url && !response.url.startsWith("https://")) {
      await response.body?.cancel();
      return fail("The page redirects to an address without HTTPS.", "Make every redirect stay on https://.");
    }
    if (!(await hasContent(response))) {
      return fail("The page is empty.", "Publish the text of the page.", { httpStatus: status });
    }
    return { ...base, status: "pass", message: "The page is online over HTTPS.", details: { url: input, httpStatus: status } };
  } catch (error) {
    const timedOut = error instanceof Error && error.name === "TimeoutError";
    return fail(
      timedOut ? `The page did not answer within ${timeoutMs} ms.` : "The page could not be reached.",
      "Open the address in a browser. If it works there, check your connection and try again.",
    );
  }
}

async function hasContent(response: Response): Promise<boolean> {
  if (!response.body) return false;
  const decoder = new TextDecoder();
  const reader = response.body.getReader();
  for (;;) {
    const { done, value } = await reader.read();
    if (done) return false;
    if (decoder.decode(value, { stream: true }).trim() !== "") {
      await reader.cancel();
      return true;
    }
  }
}
