# @switchboard-e/shared

Modules both apps use, written once here:

- `remote-protocol.js`: the phone handshake and encryption.
- `session-config.js`: the options of a new session.
- `plan-parser.js`: `plan-tracker.md` and `todos.md` as data.
- `snooze.js`: snooze times.
- `git-graph-layout.js`: the lanes of the Git graph.
- `git-diff-model.js`, `text-search.js`, `file-icons.js`: staging part of a diff, find and replace, file icons.
- `usage-chart.js`: the Task Manager's memory and disk rings and the status bar's RAM and disk line.
- `file-selection.js`: ticking files in the Files tab and trashing them together.
- `git-change-actions.js`: discarding changes and adding to `.gitignore` from the Git tab's Changes, with the dialog texts.
- `star-tints.js`: the color of each pinned session's star.
- `pinned-order.js`: the order you give the starred projects and each project's pinned sessions by dragging them.
- `session-view-model.js`: how a list of sessions is filtered, sorted and grouped (the choices, their defaults and what each does), as the desktop's Session Overview and a project's Cards apply them.
- `donate.js`: the amounts of the donation box, the PayPal page each one opens, and when the box shows (an hour of use, then a month after its X).
- `knowledge-model.js`: the Node Knowledge tab's view of codebase-memory-mcp's answers (tables, symbols, the trace tree and its layout, impact, architecture, comparison).
- `actions-model.js`: the Git tab's Actions view (states and their words, what started a run, the run search, the job graph from the workflow file, the "Run workflow" fields, log lines).
- `repo-colors.js`: the color of each repository of a project, the same in every view of the Git tab and on both apps.
- `repo-selection.js`: which repositories the Git tab shows (one or several), and how their commits or pull requests merge into one list.
- `action-icons.js`: the icons of the actions that open something (a folder in the app, the file manager, the default application, a window of its own).
- `command-catalog-model.js`: the command catalog of a session (its tabs, the search, what a pick types into the session, when Run is allowed and what it asks first).
- `env-files-model.js`: the `local.env.sh` of a project and of its folders (the name, what a new one holds, and the loading rules the Env tab shows).
- `prompt-improver-model.js`: the prompt improver (its settings and their checks, the improver prompt and its placeholders, the context block the app adds, reading the rewritten prompt from the reply).
- `markdown-links.js`: what a link of a Markdown file points at (a file, a section, the web), and the anchors of its headings.
- `terminal-links.js`: the file paths in a terminal's lines (xterm's buffer), which the desktop's terminal turns into links and the phone's terminal opens with a tap.
- `settings-model.js`: the catalog of the app's settings and the checks of every save. It needs `session-config.js` and `app-themes.js`.
- `app-themes.js`, `app-theme-data.js`: the app themes (below).
- `earlier-messages.js`: the button that loads a conversation's earlier messages (how many it offers, and which number a press held and slid up is on).

Each one runs as a classic browser script, a CommonJS module and an ES import, so for now the apps keep a copy:
the desktop in `public/` (and `remote-protocol.js` at its root), the mobile app in `src/shared/vendor/` with the
`.d.ts` files. Change them here, then run `npm run sync-shared` at the repository root; `npm run check-shared` fails
when a copy is out of date.

## App themes

The global setting `appTheme` is saved on the computer and read by both apps. `switchboard`, the default, is the
app's own look: `getAppTheme` gives null for it, `createRecolor(null)` changes nothing and the palettes are null.
`app-theme-data.js` holds the other themes (Visual Studio Code's built-in ones and community ones), whose sources and
licences are in `THEME-LICENSES.md`; the same notices are in `AppThemes.LICENSE_NOTICES`. A classic script loads
`app-theme-data.js`, then `app-themes.js`, then `settings-model.js`.

- `listAppThemes()`, `getAppTheme(id)`, `isLight(theme)`.
- `accentOf(theme)`: the theme's accent. The accent setting is the default theme's alone.
- `createRecolor(theme)`: `color(value, property)` maps one colour of the app's dark palette to the theme,
  `text(css)` a style sheet, declarations or a value. `text` also puts the theme's accent in
  `--accent`, picks readable text on solid fills and leaves literal white boxes (QR code, web previews) white.
  `color` cannot know what is behind a colour: for text on an accent or status fill use `readableOn(fill)`.
- `regionColors(theme)`: side bar, activity bar, title bar, tabs, status bar, panel, widgets, inputs,
  buttons, badge, selection, hover, border and focus, to paint the regions as VS Code does.
- `terminalPalette(theme)`: a whole xterm.js theme: the terminals' colours.
- `editorPalette(theme)`: the editors' colours and the code's, as `tokens` and as `rules` by Lezer tag
  (`lezerTags(rule.tags, tags)`). `codeRules()` gives those rules' kinds and tags without a theme, in the same order,
  for code highlighted once and coloured by whatever theme is chosen later.
