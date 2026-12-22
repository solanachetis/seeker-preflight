import { execFileSync } from "node:child_process";
import { readdir, readFile, stat } from "node:fs/promises";
import { join } from "node:path";
const IGNORED_DIRECTORIES = new Set(["node_modules", ".git", ".next", ".open-next", ".gradle", "dist", "build", "out"]);
const TEXT_FILE = /(\.(ts|tsx|js|jsx|mjs|cjs|json|kt|kts|java|gradle|properties|ya?ml|toml|sh|ps1|bat|cmd|md|txt|xml)|(^|\/)\.env[^/]*)$/i;
const TEST_FILE = /\.(test|spec)\.[^/]+$/i;
const KEYSTORE = /\.(keystore|jks)$/i;
const MAX_TEXT_SIZE = 1024 * 1024;
// React Native ships this one on purpose: its password is public.
const isDebugKeystore = (path) => /(^|\/)debug\.keystore$/i.test(path);
const API_KEY_QUOTED = /DAPP_STORE_API_KEY["'\]]*\s*(?:[:=]|\|\||\?\?)\s*(["'`])([^"'`\r\n]{8,})\1/g;
const API_KEY_BARE = /DAPP_STORE_API_KEY\s*[:=]\s*([A-Za-z0-9_-]{16,})\s*$/gm;
const PLACEHOLDER = /your|xxx|example|placeholder|change.?me|replace|\*{3}|\.{3}|[<>]|\$\{|\$\(|^\$/i;
// A Solana CLI keypair is a JSON array of 64 bytes.
const SOLANA_KEYPAIR = /^\s*\[\s*(?:\d{1,3}\s*,\s*){63}\d{1,3}\s*\]\s*$/;
/** CODE-003. Reports file names and line numbers only: a secret value never leaves this module. */
export async function checkSecrets(root) {
    const base = { id: "CODE-003", group: "code", title: "No exposed dApp Store secrets" };
    const git = readGit(root);
    const files = new Set([...(await listFiles(root)), ...(git?.tracked ?? [])]);
    const keyFiles = [];
    const apiKeys = [];
    for (const file of files) {
        if (KEYSTORE.test(file)) {
            if (!isDebugKeystore(file))
                keyFiles.push(file);
            continue;
        }
        if (/(^|\/)publisher-keypair\.json$/i.test(file)) {
            keyFiles.push(file);
            continue;
        }
        if (!TEXT_FILE.test(file) || TEST_FILE.test(file))
            continue;
        const text = await readSmallText(join(root, file));
        if (text === null)
            continue;
        if (/\.json$/i.test(file) && SOLANA_KEYPAIR.test(text))
            keyFiles.push(file);
        else
            for (const line of findApiKeys(text))
                apiKeys.push({ file, line });
    }
    const ignored = git ? git.ignored([...keyFiles, ...apiKeys.map(({ file }) => file)]) : new Set();
    const exposedFiles = keyFiles.filter((file) => !ignored.has(file)).sort();
    const exposedKeys = apiKeys.filter(({ file }) => !ignored.has(file));
    if (exposedFiles.length === 0 && exposedKeys.length === 0) {
        return { ...base, status: "pass", message: "No signing key or dApp Store API key is exposed in this project." };
    }
    const list = [...exposedFiles, ...exposedKeys.map(({ file, line }) => `${file}:${line}`)];
    const details = { keyFiles: exposedFiles, apiKeys: exposedKeys };
    if (!git) {
        return {
            ...base,
            status: "warn",
            message: `Secrets found, and this folder is not a Git repository, so .gitignore could not be checked: ${list.join(", ")}.`,
            fix: "Keep these files out of any repository, archive or shared folder.",
            details,
        };
    }
    return {
        ...base,
        status: "fail",
        message: `Secrets are not protected by .gitignore: ${list.join(", ")}.`,
        fix: "Move them out of the project or add them to .gitignore. If one was already pushed, removing it is not enough: revoke the API key, and treat a signing key as stolen.",
        details,
    };
}
function findApiKeys(text) {
    const lines = new Set();
    const add = (value, index) => {
        // A value made only of words is an example, in any language. Real keys contain digits.
        if (PLACEHOLDER.test(value) || !/\d/.test(value))
            return;
        lines.add(text.slice(0, index).split("\n").length);
    };
    for (const match of text.matchAll(API_KEY_QUOTED))
        add(match[2], match.index);
    for (const match of text.matchAll(API_KEY_BARE))
        add(match[1], match.index);
    return [...lines].sort((a, b) => a - b);
}
async function readSmallText(path) {
    try {
        const info = await stat(path);
        return info.isFile() && info.size <= MAX_TEXT_SIZE ? await readFile(path, "utf8") : null;
    }
    catch {
        return null; // tracked by Git but deleted, or not readable
    }
}
async function listFiles(root, prefix = "") {
    const files = [];
    let entries;
    try {
        entries = await readdir(join(root, prefix), { withFileTypes: true });
    }
    catch (error) {
        if (prefix === "")
            throw error;
        return files;
    }
    for (const entry of entries) {
        const path = prefix + entry.name;
        if (entry.isDirectory()) {
            if (!IGNORED_DIRECTORIES.has(entry.name))
                files.push(...(await listFiles(root, `${path}/`)));
        }
        else if (entry.isFile()) {
            files.push(path);
        }
    }
    return files;
}
function readGit(root) {
    const run = (args, input) => execFileSync("git", ["-c", "core.fsmonitor=false", "-C", root, ...args], {
        input,
        encoding: "utf8",
        stdio: ["pipe", "pipe", "ignore"],
        maxBuffer: 256 * 1024 * 1024,
        windowsHide: true,
    });
    let tracked;
    try {
        tracked = new Set(run(["ls-files", "-z"]).split("\0").filter(Boolean));
    }
    catch {
        return null; // Git is not installed, or this is not a repository
    }
    return {
        tracked,
        /** A tracked file stays exposed even when .gitignore lists it: check-ignore already leaves it out. */
        ignored(files) {
            if (files.length === 0)
                return new Set();
            try {
                return new Set(run(["check-ignore", "-z", "--stdin"], files.join("\0") + "\0").split("\0").filter(Boolean));
            }
            catch {
                return new Set(); // exit code 1: nothing is ignored
            }
        },
    };
}
