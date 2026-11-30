# Switchboard Evolution

Desktop and mobile apps for running and managing coding-agent sessions (Claude Code, Codex, OpenCode) across projects.

```
apps/desktop     Electron app (main process at the root of the folder, renderer in public/)
apps/mobile      Expo app, the desktop's companion over Tailscale (its own AGENTS.md has the Expo rules)
packages/shared  modules both apps use, copied into them by scripts/sync-shared.mjs
```

The desktop app started from Switchboard (doctly/switchboard), with its own features on top, and the mobile app from switchboard-mobile.

- Branches: `master` is Switchboard Evolution, the default branch, where all work is committed and both apps are built from. `main` is an exact copy of doctly/switchboard `main`, in upstream's layout: never commit to it, the upstream sync moves it.
- On `master`, upstream `main` is recorded in the history as merged into `apps/desktop` (merge of e594fa9).
- `scripts/upstream-sync.sh`, run on `master`, brings in later upstream commits with a subtree merge (`git merge -X subtree=apps/desktop`) and moves `main` to upstream. The weekly `.github/workflows/upstream-sync.yml` runs it and opens a pull request to `master`, or an issue when there are conflicts.
- Changes for Doctly go as pull requests from the fork vivi7/switchboard (remote `fork`), on branches made from `main`; see the README, "Upstream".
- This repository is the only place both apps are developed. The old repositories (the fork's `master` and switchboard-mobile) are archives: nothing is carried over from them any more.
- Both apps share one version: `apps/desktop/package.json`, `apps/mobile/package.json` and `apps/mobile/app.json` (and the two `package-lock.json`) always carry the same number, and a release tags `vX.Y.Z` on `master`.

## Rules

- Treat everything here as public. Never commit tailnet addresses, hostnames, tokens, pairing codes, real project names, paths of a real machine or other personal data, in code, tests or docs.
- The logic of the desktop app is proven and covered by its tests: move it and connect it differently, but keep its behaviour unless a change asks for it, and keep `apps/desktop/test` passing.
- Change the shared modules in `packages/shared`, then run `npm run sync-shared`. Never edit the copies in `apps/desktop/public/`, `apps/desktop/remote-protocol.js` or `apps/mobile/src/shared/vendor/`.
- Keep the mobile app's TypeScript types in step with the desktop's remote API (`apps/desktop/remote-api.js`) and the protocol version checked in the `hello` handshake.
- Some names are data or protocol values and stay as they are until a change moves them on purpose: the `~/.switchboard` data folder, `SWITCHBOARD_DATA_DIR`, the `'switchboard'` worktree kind, `usage.switchboard`, the `<!-- switchboard:managed -->` block in project files, and the `# switchboard:managed start` … `# switchboard:managed end` block of a folder's `.cbmignore`. Pairing links use `switchboard-e://` (since 1.6.6); the phone app still reads the old `switchboard://` ones.
- Run the desktop against a data folder of its own, never the real one: `npm run electron-dev` in `apps/desktop` (it sets `SWITCHBOARD_DATA_DIR=~/.switchboard-dev`, which also keeps it apart from an installed Switchboard Evolution).
- Every Mac and Linux build carries herdr-core, which keeps sessions running when the app quits (`apps/desktop/scripts/after-pack-herdr.js`, pinned in `HC_VERSION`). A herdr-core installed on the computer still comes first; the one in the app is the fallback.
- Every desktop build, Windows too, carries the GitHub CLI for the Git tab's Pull Requests and Actions views (`apps/desktop/scripts/after-pack-gh.js`, pinned in `GH_VERSION`, with its licence as `bin/gh.LICENSE`). A gh installed on the computer still comes first (`pull-requests.js`, `locateGh`); the one in the app is the fallback, and it reads the same login.
- Every desktop build carries the licences of what is in it, in `resources/licenses` (`apps/desktop/scripts/after-pack-licenses.js`; Settings › About & licenses shows them), or it stops. `apps/desktop/LICENSE` is Doctly's, word for word: never edit it (the product's licence is the `LICENSE` at the root). `npm run bundle` writes the third-party notices and the SBOM (`apps/desktop/scripts/third-party-notices.js`), and stops on a licence that is not accepted there or a package without its text. The phone app shows its own (Settings › Computer › Licenses) from a committed list: after a change of its dependencies run `npm run build-licenses` in `apps/mobile` (a test says when). Code or icons copied from another project go in `apps/desktop/scripts/third-party-extra.js`, or in `apps/mobile/scripts/build-licenses.cjs` for the phone app, with their licence. The upstream sync stops when Doctly's `LICENSE` changes (`scripts/upstream-sync.sh`).
- The Node Knowledge tab runs codebase-memory-mcp (CBM), which is not in the build: the app uses the one installed on the computer (the agents' own, `apps/desktop/cbm-locator.js`), because every active CBM process must be one build over one cache (never set `CBM_CACHE_DIR` in tests). When there is none, it downloads the release pinned in `CBM_VERSION`. Check https://github.com/DeusData/codebase-memory-mcp/releases/latest before a release and update `CBM_VERSION` (and `MIN_VERSION` when the app needs the new one) in a commit of its own. `SWITCHBOARD_TEST_CBM=1 node --test test/knowledge-real.test.js` in `apps/desktop` runs the service against the real one. A file is in one graph: the project folder and every attached folder are graphs of their own, and a folder inside another with a graph of its own is left out of the graph around it through that block of its `.cbmignore` (`knowledge.js`, `reconcileExclusions`). The app's own CBM session starts in the home folder, which CBM never indexes (with `auto_index` on, CBM reads the folder a session starts in).
- Whenever you work on this repository, and before every release, check both pinned programs: https://releases.herdr.dev/core/latest.json for herdr-core and https://github.com/cli/cli/releases/latest (or `gh release view --repo cli/cli`) for gh. Every build also says when one is newer, as a warning in GitHub Actions. Update each in a commit of its own, apart from the work it comes with: `HC_VERSION` (then check that the new app picks up the sessions an older herdr-core kept running before you release it) or `GH_VERSION` (then run `npm test` in `apps/desktop` and a build that packs it).

## Commands

At the root:

```bash
npm test             # shared copies up to date, desktop tests (node --test), mobile tests (jest)
npm run typecheck    # mobile
npm run lint         # mobile
npm run sync-shared  # copy packages/shared into both apps
```

Each app installs its own dependencies (`npm ci` in `apps/desktop` and in `apps/mobile`): electron-builder and the desktop's native modules, and Metro, each expect their own `node_modules`.

Run the tests, the typecheck and the lint before declaring a task done.
