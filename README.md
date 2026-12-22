# seeker-preflight

Checks your app in a few seconds before you submit it to the Solana dApp Store.
It needs Node.js 20 or newer. It does not need Android Studio, `keytool` or `apksigner`.

This is an unofficial community tool. It is not made or endorsed by Solana Mobile.

## Use

The tool is not on npm yet: these commands run it straight from GitHub.

```sh
# The APK alone
npx github:solanachetis/seeker-preflight app-release.apk

# The APK, the legal pages and the source folder
npx github:solanachetis/seeker-preflight app-release.apk \
  --privacy https://example.com/privacy \
  --terms https://example.com/terms \
  --project .
```

| Option | Effect |
| --- | --- |
| `-a`, `--apk <path>` | APK to check (same as the first argument) |
| `--privacy <url>` | Privacy policy page |
| `--terms <url>` | Terms of use page |
| `-p`, `--project <dir>` | Source folder to scan for exposed secrets |
| `--json` | Print a JSON report |
| `--strict` | Exit with code 1 on warnings too |
| `--timeout <ms>` | Limit for each page (default 10000) |
| `--no-color` | Plain output (`NO_COLOR=1` also works) |

Exit codes: `0` no failure, `1` at least one failure, `2` wrong usage.

## What it checks

| ID | Check | Result if it is wrong |
| --- | --- | --- |
| APK-001 | The file is an APK, not an `.aab` bundle | Fail |
| APK-002 | The size is 2 GB or less | Fail |
| APK-003 | Package name, `versionCode` and `versionName` are set | Fail |
| APK-004 | The build is not debuggable | Fail |
| APK-005 | A release certificate is present: not the debug key, not expired | Fail (v1 signature only: warning) |
| APK-006 | Native code, if there is any, includes `arm64-v8a` | Fail |
| APK-007 | `targetSdkVersion` is 33 or higher | Warning (advice, not a store rule) |
| WEB-004 | The legal pages are online over HTTPS and not empty | Fail |
| CODE-003 | No keystore, Solana keypair or `DAPP_STORE_API_KEY` is exposed to Git | Fail (outside a Git repository: warning) |

## What it does not check

- It reads the signing certificate but does not verify the signature. A file changed after signing
  can still pass. Use `apksigner verify` for that.
- It does not compare the key or the version with the release you already published.
- It does not look for every kind of secret, only those used to publish on the dApp Store.
- It cannot judge your content, your listing or how the app behaves. A clean report does not
  mean that the store will accept the app.

Read the official [publisher policy](https://docs.solanamobile.com/dapp-store/publisher-policy) too.

## Privacy

Everything runs on your machine. The only network requests go to the pages you pass with
`--privacy` and `--terms`. Secrets are reported by file name and line, never by value.

## GitHub Actions

```yaml
name: dApp Store preflight
on: [push]
permissions:
  contents: read
jobs:
  preflight:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v7
      # Build and sign your release APK here.
      - id: preflight
        uses: solanachetis/seeker-preflight@v1
        with:
          apk: app/build/outputs/apk/release/app-release.apk
          privacy: https://example.com/privacy
          terms: https://example.com/terms
          project: .
          strict: true
```

Problems appear as annotations, and the run page shows a summary table. The step fails if a check
fails, or on warnings too with `strict: true`. The action is tested on Linux and Windows runners.

| Input | Effect |
| --- | --- |
| `apk` | Release APK to check |
| `privacy` | Privacy policy page |
| `terms` | Terms of use page |
| `project` | Source folder to scan for exposed secrets |
| `strict` | Fail on warnings too (default `false`) |
| `timeout` | Limit for each page in milliseconds (default `10000`) |

Set at least one of the first four.

| Output | Value |
| --- | --- |
| `status` | `pass`, `warn` or `fail` |
| `report` | The full JSON report, for example `fromJSON(steps.preflight.outputs.report).metadata.versionName` |

The report holds text read from the APK. If you use it in a `run` script, pass it through `env`
instead of writing `${{ }}` inside the script.

## Development

```sh
npm install
npm run typecheck
npm test
npm run build
```

Commit the `dist` folder with your change: GitHub runs the action from it.

MIT licence.
