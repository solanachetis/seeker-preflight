import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { checkSecrets } from "../src/code/checks.js";

const FAKE_KEY = "fake0key1for2tests3only";
const KEYPAIR = JSON.stringify(Array.from({ length: 64 }, (_, i) => i));
let root: string;
beforeEach(async () => void (root = await mkdtemp(join(tmpdir(), "seeker preflight "))));
afterEach(() => rm(root, { recursive: true, force: true }));

const git = (...args: string[]) => execFileSync("git", ["-C", root, ...args], { stdio: "ignore" });
async function project(files: Record<string, string>, repository = true) {
  for (const [path, content] of Object.entries(files)) {
    await mkdir(dirname(join(root, path)), { recursive: true });
    await writeFile(join(root, path), content);
  }
  if (repository) git("init");
}

describe("CODE-003 key files", () => {
  it("fails on exposed keystores and keypairs, whatever the keypair is called", async () => {
    await project({ "android/release.keystore": "x", "my.jks": "x", "publisher-keypair.json": "{}", "wallet/id.json": KEYPAIR });
    const result = await checkSecrets(root);
    expect(result.status).toBe("fail");
    expect(result.details?.["keyFiles"]).toEqual([
      "android/release.keystore",
      "my.jks",
      "publisher-keypair.json",
      "wallet/id.json",
    ]);
  });
  it("passes when they are ignored", async () => {
    await project({ ".gitignore": "*.keystore\nid.json\n", "a/release.keystore": "x", "id.json": KEYPAIR });
    expect((await checkSecrets(root)).status).toBe("pass");
  });
  it("still fails when an ignored file is already tracked, even in a build folder", async () => {
    await project({ "build/release.keystore": "x" });
    git("add", "-f", "build/release.keystore");
    await writeFile(join(root, ".gitignore"), "*.keystore\n");
    expect((await checkSecrets(root)).status).toBe("fail");
  });
  it("accepts the public React Native debug keystore and ordinary JSON", async () => {
    await project({ "android/app/debug.keystore": "x", "numbers.json": "[1,2,3]" });
    expect((await checkSecrets(root)).status).toBe("pass");
  });
  it("only warns outside a Git repository", async () => {
    await project({ "release.keystore": "x" }, false);
    expect((await checkSecrets(root)).status).toBe("warn");
  });
});

describe("CODE-003 API key", () => {
  it.each([
    ["publish.ts", `const x = 1;\nconst DAPP_STORE_API_KEY = "${FAKE_KEY}";`],
    ["publish.js", `const a = 1;\nconst key = process.env.DAPP_STORE_API_KEY ?? '${FAKE_KEY}';`],
    [".env", `A=1\nDAPP_STORE_API_KEY=${FAKE_KEY}\n`],
    ["ci.yml", `env:\r\n  DAPP_STORE_API_KEY: ${FAKE_KEY}\r\n`],
    ["publish.ps1", `# x\n$env:DAPP_STORE_API_KEY = "${FAKE_KEY}"`],
    ["config.json", `{\n"DAPP_STORE_API_KEY": "${FAKE_KEY}"}`],
  ])("finds it in %s with its line, and never prints it", async (file, content) => {
    await project({ [file]: content });
    const result = await checkSecrets(root);
    expect(result.status).toBe("fail");
    expect(result.details?.["apiKeys"]).toEqual([{ file, line: 2 }]);
    expect(JSON.stringify(result)).not.toContain(FAKE_KEY);
  });
  it("accepts references and placeholders", async () => {
    await project({
      "a.ts": "const key = process.env.DAPP_STORE_API_KEY;\nconst DAPP_STORE_API_KEY = process.env.STORE_KEY;",
      "ci.yml": "DAPP_STORE_API_KEY: ${{ secrets.DAPP_STORE_API_KEY }}",
      ".env.example": "DAPP_STORE_API_KEY=your-api-key-goes-here-1\n",
      "README.md": "export DAPP_STORE_API_KEY=<your-api-key>",
      "LISEZMOI.md": '$env:DAPP_STORE_API_KEY="ta_cle_api_ici"',
      "a.sh": 'DAPP_STORE_API_KEY="$STORE_KEY_VALUE"',
    });
    expect((await checkSecrets(root)).status).toBe("pass");
  });
  it("accepts a real key in an ignored .env file", async () => {
    await project({ ".gitignore": ".env\n", ".env": `DAPP_STORE_API_KEY=${FAKE_KEY}\n` });
    expect((await checkSecrets(root)).status).toBe("pass");
  });
});
