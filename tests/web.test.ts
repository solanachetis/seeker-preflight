import { expect, it } from "vitest";
import { checkLegalPage, type FetchLike } from "../src/web/checks.js";

const URL_OK = "https://example.com/privacy";
const answer = (body: string | null, status = 200, url = URL_OK): FetchLike => async () => {
  const response = new Response(body, { status });
  Object.defineProperty(response, "url", { value: url });
  return response;
};
const check = (url: string, fetchPage: FetchLike) => checkLegalPage("Privacy policy", url, 50, fetchPage);

it("accepts a public page with content", async () => {
  expect((await check(URL_OK, answer("<h1>Privacy</h1>"))).status).toBe("pass");
});

it.each([
  ["404", answer("no", 404)],
  ["403", answer("no", 403)],
  ["empty", answer("")],
  ["blank", answer("  \n ")],
  ["no body", answer(null)],
  ["HTTP redirect", answer("ok", 200, "http://example.com/privacy")],
  ["network error", async () => Promise.reject(new TypeError("fetch failed"))],
] as [string, FetchLike][])("rejects: %s", async (_name, fetchPage) => {
  const result = await check(URL_OK, fetchPage);
  expect(result.status).toBe("fail");
  expect(result.fix).toBeTruthy();
});

it("reports a timeout", async () => {
  const slow: FetchLike = (_url, init) =>
    new Promise((_resolve, reject) => init.signal!.addEventListener("abort", () => reject(init.signal!.reason)));
  expect((await check(URL_OK, slow)).message).toContain("50 ms");
});

it("rejects non-public addresses without any request", async () => {
  const never: FetchLike = () => {
    throw new Error("must not be called");
  };
  for (const url of ["privacy", "http://example.com", "https://localhost/p", "https://127.0.0.1", "https://192.168.1.4/p", "https://[::1]/"]) {
    const result = await check(url, never);
    expect(result.status).toBe("fail");
    expect(result.message).not.toContain("could not be reached");
  }
});
