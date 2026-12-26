# Dependency & Build QA (`apps/mobile`)

Last verified: 2026-12-26 against `apps/mobile/package.json` and `apps/mobile/package-lock.json`.

## Summary of Changes

- Updated `papaparse` from `5.5.3` to `5.7.2` (exact pin) in `apps/mobile/package.json` and `apps/mobile/package-lock.json` to resolve high-severity advisory `GHSA-2m3w-6mh6-8j3w` (quadratic-time quoted CSV parsing DoS affecting `<5.7.1`).
- Preserved the existing Jest `30.5.2` / `jest-expo ~58.0.18` configuration (`preset: "jest-expo"`, `testMatch: ["**/*.test.tsx"]`) and avoided `--force` / `--legacy-peer-deps` or unnecessary reinstall churn.

## Direct Dependencies & Licenses

All 35 direct entries in `apps/mobile/package.json` use permissive OSI-approved licenses (34 `MIT`, 1 `Apache-2.0`).

### Runtime `dependencies` (25)

| Package | Specifier | Resolved | License |
| --- | --- | --- | --- |
| `@expo/vector-icons` | `^15.0.2` | `15.1.1` | MIT |
| `@types/react` | `~19.3.0` | `19.3.4` | MIT |
| `expo` | `~58.1.5` | `58.1.5` | MIT |
| `expo-clipboard` | `~58.0.4` | `58.0.4` | MIT |
| `expo-constants` | `~58.0.16` | `58.0.16` | MIT |
| `expo-document-picker` | `~58.0.5` | `58.0.5` | MIT |
| `expo-file-system` | `~58.0.18` | `58.0.18` | MIT |
| `expo-font` | `~58.0.12` | `58.0.12` | MIT |
| `expo-haptics` | `~58.0.8` | `58.0.8` | MIT |
| `expo-linking` | `~58.0.18` | `58.0.18` | MIT |
| `expo-router` | `~58.1.2` | `58.1.2` | MIT |
| `expo-sharing` | `~58.0.25` | `58.0.25` | MIT |
| `expo-sqlite` | `~58.0.20` | `58.0.20` | MIT |
| `expo-status-bar` | `~58.0.6` | `58.0.6` | MIT |
| `papaparse` | `5.7.2` | `5.7.2` | MIT |
| `react` | `19.3.0` | `19.3.0` | MIT |
| `react-dom` | `19.3.0` | `19.3.0` | MIT |
| `react-native` | `0.88.2` | `0.88.2` | MIT |
| `react-native-gesture-handler` | `~3.3.0` | `3.3.0` | MIT |
| `react-native-reanimated` | `4.7.1` | `4.7.1` | MIT |
| `react-native-safe-area-context` | `~5.11.1` | `5.11.1` | MIT |
| `react-native-screens` | `~4.31.0` | `4.31.0` | MIT |
| `react-native-worklets` | `0.13.3` | `0.13.3` | MIT |
| `ts-fsrs` | `6.0.1` | `6.0.1` | MIT |
| `typescript` | `~6.0.3` | `6.0.3` | Apache-2.0 |
| `zustand` | `^5.0.8` | `5.1.1` | MIT |

### `devDependencies` (9)

| Package | Specifier | Resolved | License |
| --- | --- | --- | --- |
| `@testing-library/react-native` | `^14.1.1` | `14.1.1` | MIT |
| `@types/jest` | `^30.0.0` | `30.0.0` | MIT |
| `@types/node` | `^26.6.12` | `26.6.12` | MIT |
| `@types/papaparse` | `^5.5.3` | `5.5.3` | MIT |
| `jest` | `^30.5.2` | `30.5.2` | MIT |
| `jest-expo` | `~58.0.18` | `58.0.18` | MIT |
| `prettier` | `^3.10.3` | `3.10.3` | MIT |
| `test-renderer` | `^1.3.4` | `1.3.4` | MIT |
| `tsx` | `^4.23.16` | `4.23.16` | MIT |

## Transitive License Inventory

Lockfile scan across all `1,179` installed entries in `apps/mobile/package-lock.json`:

| License | Package Count |
| --- | ---: |
| `MIT` | 1,009 |
| `ISC` | 86 |
| `BSD-3-Clause` | 33 |
| `BlueOak-1.0.0` | 16 |
| `MPL-2.0` | 12 |
| `Apache-2.0` | 8 |
| `BSD-2-Clause` | 5 |
| `(MIT OR CC0-1.0)` | 2 |
| `Unlicense` | 2 |
| `MIT-0` | 1 |
| `Python-2.0` | 1 |
| `CC-BY-4.0` | 1 |
| `(MIT OR Apache-2.0)` | 1 |
| `0BSD` | 1 |
| `(BSD-3-Clause OR GPL-2.0)` | 1 |

Notable non-MIT/BSD/ISC/Apache transitive packages (all build/CLI/dev tooling, not mobile app runtime libraries):

- `node-forge@1.4.5` (`(BSD-3-Clause OR GPL-2.0)`): dual-licensed (usable under `BSD-3-Clause`); pulled in by `@expo/code-signing-certificates` and `@expo/cli`.
- `lightningcss` + 11 platform binary packages at `1.33.0` (`MPL-2.0`): weak file-level copyleft; pulled in by `@expo/metro-config`.
- `caniuse-lite@1.0.30001835` (`CC-BY-4.0`): pulled in by `browserslist`.
- `argparse@2.0.1` (`Python-2.0`): pulled in by `js-yaml`.
- `@csstools/color-helpers@5.1.0` (`MIT-0`): dev-only via `@csstools/css-color-parser`.

No packages with missing licenses or GPL-only / AGPL licenses were found.

## Security Audit (`npm audit`)

- **Before**: `26` vulnerabilities (`20` moderate, `6` high, `0` critical).
- **After (`papaparse` -> `5.7.2`)**: `24` vulnerabilities (`20` moderate, `4` high, `0` critical).
- **`npm audit --omit=dev`**: `20` moderate, `0` high, `0` critical. All high-severity findings are resolved in app runtime dependencies; the remaining findings live in dev/test and Expo CLI tooling and cannot be upgraded without breaking Expo SDK 58 or Jest 30:

| Advisory Package | Severity | Advisories | Dependency Path | Why Kept As-Is |
| --- | --- | --- | --- | --- |
| `parse5` (`7.3.0`) | High | `GHSA-wp8c-jm64-5g84` | `jest-expo@58.0.18` -> `jest-environment-jsdom@30.5.2` -> `jsdom@26.1.0` (`^7.2.1`) & `@types/jsdom@21.1.7` (`^7.0.0`) | Fix is in `parse5@8.1.1` (major); `npm audit fix --force` downgrades `jest-expo` to `47.0.1` (breaks Expo 58). Test-only. |
| `minimatch` (`10.2.6`, `9.0.9`) | Moderate | `GHSA-g3hv-75wg-m249`, `GHSA-c859-jr93-m5j4` | `expo@58.1.5` -> `@expo/fingerprint@0.22.0` (`^10.2.6`), plus `jest` / `test-exclude@7.0.2` | Fix is in `minimatch@11.0.8+`; `npm audit fix --force` downgrades `expo` to `52.0.49` (breaks Expo 58). CLI/test tooling only. |
| `glob` (`13.0.7`, `10.5.0`) | Moderate | `GHSA-3g3m-2fjr-6pw4`, `GHSA-qxr8-q827-836c` | `jest@30.5.2` (`@jest/reporters`, `jest-config`, `jest-runtime` require `^13.0.6`) and `babel-plugin-istanbul@8.0.0` -> `test-exclude@7.0.2` | `npm audit fix --force` downgrades `jest` to `30.4.2` and `npm audit fix` introduces `30.4.1`/`30.5.2` Jest package skew without resolving `glob@13.0.7`. Test-only. |

## Verification

All checks ran in `apps/mobile` after updating `papaparse` to `5.7.2`:

- `npx.cmd expo install --check`: `Dependencies are up to date` (exit `0`)
- `npx.cmd expo-doctor`: `20/20 checks passed. No issues detected!` (exit `0`)
- `npm.cmd run typecheck`: `tsc --noEmit` passed (exit `0`)
- `npm.cmd test`: `Test Suites: 1 passed, 1 total`, `Tests: 17 passed, 17 total` (`src/__tests__/Feed.test.tsx`) (exit `0`)
- `npm.cmd audit`: `24 vulnerabilities (20 moderate, 4 high)` (exit `1`, expected due to upstream Expo 58 / Jest 30 transitive ranges above)
## Quizlet clipboard handoff

The iOS paste control uses `expo-clipboard` 58.0.4 (MIT), the version bundled for Expo SDK 58. It receives text through the system paste button. The regular text field remains available on devices without that button. [Expo Clipboard reference](https://docs.expo.dev/versions/v58.0.0/sdk/clipboard/)
