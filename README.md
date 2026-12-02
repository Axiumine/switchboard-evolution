# Switchboard Evolution

Run and manage your coding-agent sessions (Claude Code, Codex, OpenCode) across every project, from your computer and from your phone.

Downloads, install notes and every release: **[vivi7.github.io/switchboard-evolution](https://vivi7.github.io/switchboard-evolution/)**.

![Switchboard Evolution](docs/screenshots/desktop-hero.png)

Switchboard Evolution is a desktop app (macOS, Windows, Linux) and a phone app (Android, iOS) that work together:

- **Projects** with their plans, todos, tracks and sessions in one place.
- **Sessions that survive a restart**: terminals run in herdr-core, so quitting the app leaves them running and the next start picks them up again.
- **Git built in**: a full Git Graph with its actions, staging of hunks and lines, comparing 2–4 commits step by step, worktrees, pull requests and GitHub Actions.
- **Files**: an explorer for the project and its attached folders, project-wide search and replace, and an editor. `Ctrl` + mouse wheel (`Cmd` too on macOS) over the text or a Markdown preview makes it larger or smaller.
- **A Task Manager** with the RAM each session uses, and disk space by project.
- **Themes for the whole app**, on the computer and the phone: one Theme setting, with the app's own look, Visual Studio Code themes and Ghostty, light and high contrast ones included; side bar, editors, diffs and terminals follow. The accent color is yours to pick with the app's own look. Their sources and licences are in [packages/shared/THEME-LICENSES.md](packages/shared/THEME-LICENSES.md).
- **Your fonts**, on the computer: an Interface Font (Inter, as in WebStorm, or the system's, as in VS Code) and a Code Font (JetBrains Mono, Fira Code, Source Code Pro, Inconsolata, or VS Code's Menlo and Consolas) for everything but the terminals. The app carries the open ones, under the SIL Open Font License.
- **Sessions that start sessions**: Claude Code, Codex and OpenCode sessions get tools to start other sessions in your projects, wait for them, read them, stop them and message them, as a squad; **New squad…** starts a lead, developers and a reviewer on one goal. On by default and turned off per folder; [what it does, its limits and its risks](apps/desktop/README.md#sessions-that-start-sessions).
- **A command catalog in every terminal**: the slash commands, skills, custom commands, MCP servers, flags and keys of Claude Code, Codex and OpenCode, searchable, with what each one takes, to insert or run in the session; on the phone too, in the chat and in the terminal, where typing `/` suggests them.
- **Your phone as a second seat**: see which session needs you, answer it, start new ones, review diffs, stage and commit. The phone talks to your computer over your local network or Tailscale, encrypted end to end, with no cloud relay. Cloudflare or ngrok tunnels are optional.

> **Independent, unofficial project.** Switchboard Evolution grows out of [Switchboard](https://github.com/doctly/switchboard) by Doctly (MIT license). It is not affiliated with or endorsed by Doctly. If you want the official app, go to [doctly/switchboard](https://github.com/doctly/switchboard).

## What it adds to Switchboard

Switchboard Evolution has all of upstream Switchboard, plus about 120 changes of its own: phone access and the mobile app, herdr-core sessions, the Git Graph with actions, staging, commit compare, worktrees, the Files explorer with search and replace, the Task Manager, project tabs in windows of their own, the Node Knowledge tab (the project's repositories as code graphs, with codebase-memory-mcp), and the Env tab (a `local.env.sh` for the project and for each attached folder, sourced before every session). The full list is in [docs/evolution-vs-switchboard.md](docs/evolution-vs-switchboard.md).

Several of these were offered upstream as pull requests, and some are merged there (see [Upstream](#upstream)).

## Screenshots

| | |
|---|---|
| ![Project overview](docs/screenshots/desktop-project.png)<br>A project: tracks, sessions, plan, todos | ![Git History](docs/screenshots/desktop-git-history.png)<br>Git History with a commit's files |
| ![Compare commits](docs/screenshots/desktop-git-compare.png)<br>Compare commits step by step | ![Stage lines](docs/screenshots/desktop-git-staging.png)<br>Stage hunks or chosen lines |
| ![Search and replace](docs/screenshots/desktop-files-search.png)<br>Search and replace across the project | ![Worktrees](docs/screenshots/desktop-worktrees.png)<br>Worktrees of every repository |
| ![Task Manager](docs/screenshots/desktop-task-manager.png)<br>RAM per session, disk per project | |

On the phone:

| | | | |
|---|---|---|---|
| <img src="docs/screenshots/phone-projects.png" width="200" alt="Projects on the phone"><br>Projects, and who is waiting for you | <img src="docs/screenshots/phone-conversation.png" width="200" alt="A session on the phone"><br>A session: read it and pick it up | <img src="docs/screenshots/phone-git-graph.png" width="200" alt="Git Graph on the phone"><br>The Git Graph | <img src="docs/screenshots/phone-git-diff.png" width="200" alt="A diff on the phone"><br>Review a diff, stage hunks |

All screenshots use made-up demo projects.

## Repository

```
apps/desktop     the Electron app (main process at the root of the folder, renderer in public/)
apps/mobile      the Expo app (Android and iOS), the desktop's companion
packages/shared  modules both apps use, copied into them by scripts/sync-shared.mjs
docs/            the parity list for the coming redesign, screenshots, the comparison with Switchboard
scripts/         sync-shared.mjs, upstream-sync.sh
```

## Branches

- **`master`** is Switchboard Evolution. All development happens here and both apps are built from it; it is the default branch.
- **`main`** is an exact copy of upstream [doctly/switchboard](https://github.com/doctly/switchboard) `main`, in upstream's own layout (the desktop app at the root). Nothing is committed to it by hand: the [Upstream sync](.github/workflows/upstream-sync.yml) moves it forward. Changes offered to Doctly start from it (see [Upstream](#upstream)).

## Build and run

The desktop and the phone app share one version, 1.28.0 today, tagged `v1.28.0` when it is released. A version tag builds the desktop app for macOS, Windows and Linux and the Android APK on GitHub Actions, into a draft release ([releasing](apps/mobile/docs/releasing.md)). Locally, build from source on `master`:

```bash
# desktop
cd apps/desktop
npm ci
npm run electron-dev     # a development instance with its own data folder (~/.switchboard-dev)
npm run build:mac        # or build:win, build:linux; macOS builds are ad-hoc signed, not notarized

# mobile
cd apps/mobile
npm ci
npx expo start
npm run build:apk        # an Android APK built on your computer, signed with your own key
```

The Mac and Linux builds carry herdr-core (`apps/desktop/scripts/after-pack-herdr.js`), which keeps sessions running when the app quits and lets a new version pick them up; a build that cannot fetch it stops rather than ship without it. Every build, Windows too, also carries the GitHub CLI (`apps/desktop/scripts/after-pack-gh.js`) for the Git tab's Pull Requests and Actions views: a `gh` installed on the computer comes first, and the one in the app is used when there is none. A Mac build makes a dmg for Apple silicon (`-arm64`) and one for Intel (`-x64`): on an Apple silicon Mac install the arm64 one, as the Intel one runs under Rosetta, slower.

Turn on **Mobile app access** in the desktop app, choose **Add a device** and scan the QR code with the phone app to pair.

At the root of the repository:

```bash
npm test             # shared copies up to date, desktop tests (node --test), mobile tests (jest)
npm run typecheck    # mobile
npm run lint         # mobile
npm run sync-shared  # copy packages/shared into both apps
```

## Upstream

`apps/desktop` is derived from [doctly/switchboard](https://github.com/doctly/switchboard). This repository keeps a real link with it:

- **History.** On `master`, upstream `main` is recorded as merged into `apps/desktop`, so git knows the common base.
- **Staying in step.** Once a week the [Upstream sync](.github/workflows/upstream-sync.yml) workflow moves `main` to upstream's latest commit and merges the new upstream commits into `apps/desktop` on `master` with a subtree merge. A clean merge opens a pull request to `master`; a merge with conflicts opens an issue listing the files. To do it by hand, on `master`: `scripts/upstream-sync.sh` (it moves `main` too, and stops at the conflicts for you to resolve), then `git push origin master main`.
- **Giving back.** Changes go to Doctly as pull requests from the fork [vivi7/switchboard](https://github.com/vivi7/switchboard), since GitHub takes pull requests only from a fork. The branches start from `main` in this repository; the fork's own `main` stays identical to upstream.

  Merged upstream: [#98](https://github.com/doctly/switchboard/pull/98), [#99](https://github.com/doctly/switchboard/pull/99), [#109](https://github.com/doctly/switchboard/pull/109). Open: [#105](https://github.com/doctly/switchboard/pull/105), [#106](https://github.com/doctly/switchboard/pull/106), [#107](https://github.com/doctly/switchboard/pull/107), [#108](https://github.com/doctly/switchboard/pull/108), [#110](https://github.com/doctly/switchboard/pull/110), [#111](https://github.com/doctly/switchboard/pull/111), [#112](https://github.com/doctly/switchboard/pull/112), [#113](https://github.com/doctly/switchboard/pull/113).

To offer a change upstream, in this repository:

```bash
git remote add fork https://github.com/vivi7/switchboard.git   # once
git switch -c feat/my-change main

# the commits of master that touch the desktop app, as patches relative to apps/desktop;
# leave out Switchboard Evolution's name and icons
git format-patch --relative=apps/desktop --stdout <first>^..<last> -- apps/desktop | git am -3

git push fork feat/my-change
gh pr create -R doctly/switchboard --head vivi7:feat/my-change
```

## License

MIT. See [LICENSE](LICENSE): it keeps Doctly's copyright for the code that comes from Switchboard. Every desktop build carries Doctly's licence and those of the software it includes: in the app, Settings › About & licenses. The phone app shows its own in Settings › Computer › Licenses.
