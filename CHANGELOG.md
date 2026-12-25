# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/).

## Hard fork - 2026-08-02

Renamed project from `marky` to `marque`. New home at [superbiche/marque](https://github.com/superbiche/marque) (public since 2026-11). Upstream tracking with `GRVYDEV/marky` has ended.

## [Unreleased]

### Added
- Live reload for any open file: a file opened on its own (command line, ⌘O, drag and drop, link), or one in a hidden or ignored directory of a folder workspace, now reloads when it changes on disk.
- Math: `$…$` renders inline and `$$…$$` as display math, with KaTeX. Styles and fonts ship with the app, so nothing is fetched. A formula is copied, highlighted and exported as its TeX source; a highlight saved over a formula's text before it was rendered is still found. Prose such as "$5 and $10" or "$HOME" stays text.

### Fixed
- Copy as markdown: a selection that stops inside a block now copies exactly the selected text, also when it spans several blocks, instead of the whole source lines. A selection that covers its first and last block in full still copies markdown, and no longer drags in the rest of a list or table, or a following block that nothing is selected in (triple click).
- Folder sidebar: directories left expanded are restored after a restart; they are kept in `settings.json`.
- Windows: tabs, pinned files and search results show the file's name instead of the full path; "Collapse all" closes the subfolders too; relative links and local images in a document now resolve. A link or image that names a server share is not followed.
- Linux: opening a file from a folder workspace, or anything else that read the folder, no longer set off an endless cycle of tree rebuilds and reloads, a few per second, each rewriting `settings.json`.
- With Marque already running, `marque notes.md` opens the `notes.md` of the folder it is run from; a relative path was read from the folder the app had been started in.
- Windows: a file is now spelled `C:\…` however it is opened, so the command line or a folder workspace and the file dialog share one tab, with its highlights and pin. Paths stored as `\\?\C:\…` are converted at the first start; `settings.json` and `highlights.json` are first copied to `*.pre-plain-paths-<time>`.
- Windows: a palette search typed with `/` finds files in subfolders.
- A file reloaded because it changed on disk keeps its place among the recent files.
- A file reached through a symbolic link or a mapped drive opens in one tab, however it is opened. A tab opened from the command line through a link is named after the link.
- Windows: "Collapse all" also closes the subfolders remembered under another letter case of the folder's path.
- A link that starts with a drive letter is read as a path, not as a web address: on Windows a full path (`D%3A/notes/a.md`) opens the document, and `C%3Aname` does nothing.
- An open file that is deleted or renamed is now reported; its tab keeps the last version read.
- A link that leads nowhere (a server share in a Windows document, for one) does nothing: the window could navigate away from the app.

### Changed
- Dependencies: DOMPurify 3.5.1, the direct copy and Mermaid's, and `cookie` 0.18.4 under Tauri, for GHSA-hrxw-jjj6-2g2j (high), GHSA-qm7q-q8h9-jg8q and GHSA-8wcq-xq25-7fhm (medium).

## [0.4.12] - 2026-11-12

### Changed
- Command palette: actions (theme, zoom, split panes, highlights panel, open file, add folder) are searchable while you type. Up to five matching actions show above the file results and Enter runs the selected one; with an empty query the full list shows as before. "highl" finds "Toggle Highlights Panel", "dark" finds "Theme: Dark".
- Command palette: file results show exactly what the Rust (nucleo) index returns, in its order; the palette no longer re-ranks them in JavaScript.

### Fixed
- Printing from the dark theme no longer switches the app theme around the print call: print styles force the light theme, code blocks included. On macOS, where the print sheet opens without telling the app when it closes, the theme could come back dark before the page was captured. A second ⌘P while a print sheet is open no longer opens another sheet.
- Bold, italic and underlined text inside a code block (for example a markdown fence showing `**bold**`) keeps its styling on screen and in print.

## [0.4.11] - 2026-11-12

### Added
- Highlights: select a passage within one block (a paragraph, list item, table cell or heading) to mark it in one of five colours and attach a note. The highlights panel (toolbar highlighter button, or the command palette) groups them by colour, copies them as agent-ready blocks (one, one colour, or all) and offers a 5-second undo after a deletion. A highlight whose passage is no longer in the document stays listed as not found, with its note. `~/.config/marque/highlights.json` stores line anchors, a keyed fingerprint of each passage and your notes, never the document's text; the fingerprint key lives in `~/.config/marque/highlights.key` (mode 0600 on Linux and macOS), and without that key stored passages cannot be re-found. (Ported from GRVYDEV/marky#9 by @JohnnyBonk, with storage reduced to references and notes.)

## [0.4.10] - 2026-11-12

### Added
- macOS: a native menu bar (File, Edit, View, Window, Help) carries marque's actions and shortcuts; Linux and Windows are unchanged. (Remaining part of GRVYDEV/marky#15 by @cjthompson, adapted.)

### Fixed
- macOS: printing (⌘P or the toolbar printer button) opens the print dialog. Tauri routes `window.print()` through its webview print command on macOS, which the app capability did not allow, so nothing happened.
- The welcome page shows the split shortcuts as **⌘\\** and **⌘⇧\\**; the backslash used to escape the closing emphasis.
- Windows: the NSIS installer registers a `QuietUninstallString`, so `winget uninstall` and other package managers remove Marque silently instead of opening the interactive uninstaller.

## [0.4.9] - 2026-11-11

### Added
- Package managers: a Homebrew tap (`brew install --cask superbiche/tap/marque`, the app plus the `marque` command) and a Scoop bucket (`scoop install superbiche/marque`). Both update themselves from each release after checking its build provenance and installing it on a macOS or Windows runner.
- Each release carries a signed [packslip](https://packslip.dev) (`packslip.sigstore.json`) describing every installer, so `mise use -g packslip:github.com/superbiche/marque` installs the `marque` command on Linux and `packslip verify` checks any download.

### Changed
- README: Marque is presented as an independently maintained fork of marky, not endorsed by its author, for Linux, macOS and Windows.

## [0.4.8] - 2026-11-11

### Added
- Release builds for macOS (universal `.dmg`, ad-hoc signed, not notarized), Windows x64 (NSIS installer and MSI, unsigned) and Linux arm64 (deb, rpm, AppImage), alongside Linux x86_64. (Upstream requests: GRVYDEV/marky#10 and GRVYDEV/marky#12 for macOS, GRVYDEV/marky#11 for Windows.)
- Markdown file association: the deb and rpm register Marque for `text/markdown` and pass the opened file through (`Exec=marque %F`), and the macOS and Windows bundles declare `.md`, `.markdown` and `.mdx`. (From GRVYDEV/marky#15 by @cjthompson.)
- Verifiable releases: the release workflow refuses a tag that is not signed by the maintainer's key, lists every asset in `SHA256SUMS` with an SPDX SBOM, attaches GitHub build provenance to every file, and publishes a release only after every asset is uploaded and its digest re-checked.

### Changed
- CI checks that each Tauri crate and its npm package agree on major.minor (a mismatch made `tauri build` fail the first 0.4.6 release run) and runs the backend tests on macOS and Windows for every pull request.

### Fixed
- The release workflow's publication script was not executable, so the signed `v0.4.7` tag built and attested every asset but published nothing. CI now checks that every release script is executable.

## [0.4.7] - 2026-11-11 (tagged, not published)

The signed `v0.4.7` tag exists but has no release: its publication step failed (see Fixed above). Its changes ship in the next release.

## [0.4.6] - 2026-11-11

### Changed
- The repository is public. CI and the release job run on GitHub-hosted runners; actions are pinned by commit SHA.
- The release workflow no longer interpolates workflow expressions (dispatch input, ref name, step outputs) into shell; they are passed through the environment.
- Dependencies: `pnpm audit` reports no known vulnerability and `cargo audit` is clean (two documented transitive ignores). Runtime: DOMPurify 3.4.17, markdown-it 15 with markdown-it-anchor 10, Mermaid 12, lucide-react 1.x, tailwind-merge 3, Vite 7.3.7; Rust: tauri 2.12.5 with its build/plugin family, notify 8 with notify-debouncer-full 0.7 (drops the unmaintained `instant` crate); tooling: TypeScript 7, vitest 5, happy-dom 21.

### Added
- Local images: `![](diagram.png)`, `./img/a.png`, `../shared/logo.svg`, absolute paths and `file://` URLs now render, for markdown images and raw `<img>` tags alike. Marque serves them through the Tauri asset protocol with a scope extended at open time to the document's registered folder (or, for a standalone file, its own directory), widened to the enclosing git repository when there is one — never a repository rooted at your home directory or above; nothing else on disk becomes readable, so an image outside that scope stays blank until an enclosing directory is open as a folder. (Upstream report: GRVYDEV/marky#19.)
- Sidebar sort by last modified, newest first, as a persisted toggle next to Group by repository (ported from [GRVYDEV/marky#18](https://github.com/GRVYDEV/marky/pull/18) by @andys8).
- User-defined folder group labels: right-click a folder in the sidebar to set a group label (with suggestions from existing labels) or remove a folder from its group, and right-click a group header in the grouped view to rename the group. Folders sharing a label collect under one header even when they come from different repositories; unlabeled folders keep the automatic repository grouping, and an unlabeled folder whose repository name matches a label joins it. (Upstream request: GRVYDEV/marky#7.)
- Open-source project files: `CONTRIBUTING.md`, `SECURITY.md` with private vulnerability reporting, `CODE_OF_CONDUCT.md`, `NOTICE`, issue and pull request templates, Dependabot (npm, cargo, GitHub Actions) and a CodeRabbit review configuration.

## [0.4.5] - 2026-08-25

### Changed
- Paper-friendly print output: body type set at 10.5pt with tighter line spacing and heading margins (instead of inheriting the screen's larger metrics), 15–16mm page margins instead of near edge-to-edge text, and orphan/widow control across page breaks.

## [0.4.4] - 2026-08-25

### Added
- Pin files to the sidebar: right-click a tab or a file in a folder tree to pin it, and pinned files get their own section above the folder list, independent of folder workspaces. Pins persist across sessions.
- The toolbar's action buttons are grouped by category — file, find, content, layout, settings — with thin separators between the groups.

## [0.4.3] - 2026-08-24

### Added
- View file location: the toolbar folder button, or the new right-click menu on a tab, opens the file's directory in the system file manager with the file selected.
- Copy content: the toolbar copy button, or the tab right-click menu, puts the open document's markdown source on the clipboard. The same menu can copy the file's path instead.

## [0.4.2] - 2026-08-24

### Added
- Print the open document: toolbar printer button or ⌘P. Output always uses the light theme (code blocks and mermaid diagrams bake their colors in, so a dark document would print unreadable), and app chrome, sidebars and the unfocused pane of a split are left off the page — the persisted theme choice is untouched.

### Fixed
- Switching theme now re-highlights code blocks: previously they kept the old theme's colors until the file was reopened (and the stale markup could get cached under the new theme).

## [0.4.1] - 2026-08-05

### Added
- Content font setting: Geist (default), Inter, iA Writer Quattro, Literata, or System — applies to rendered markdown only

### Changed
- Softened dark theme: warm dark-gray surfaces instead of near-black, foreground dimmed below pure white for less glare

## [0.4.0] - 2026-08-04

### Added
- Drag files out of Marque: sidebar file rows and tabs can be dragged into any drop target (a browser upload zone, a file manager, a chat app)
- Collapse-all button on each sidebar folder header (visible on hover) — folds every subdirectory of that folder

### Changed
- File/folder pickers now use the XDG desktop portal, so KDE (and other non-GNOME desktops) get their native dialog instead of the GTK one
- Sidebar folders remember which subdirectories were expanded: folding a folder (or its workspace header) and reopening it restores the exact expansion state instead of auto-unfolding the first level. Directories now start collapsed.

## [0.3.0] - 2026-08-03

### Added
- Marque logo — app icon set and README banner
- Content zoom, separate from UI scaling: Ctrl/⌘ +/−/0, toolbar zoom buttons, and a "Content Text Size" control in Settings (70–200%)
- Content width modes: Narrow (860px), Wide (1200px), Full
- Working document links: relative and absolute links to other markdown files open in a tab (with `#heading` scroll), in-page anchors scroll, external URLs open the system browser, other file links open in the system handler
- Release workflow: every `v*` tag builds and uploads Linux bundles (deb, rpm, AppImage)

### Changed
- Settings "Text Size" renamed to "UI Size" (it scales the whole UI, not just text)
- Copying a partial selection inside a block now copies exactly the selected text; full-block and multi-block selections still copy the original markdown source
- Render path memoized and processed documents cached per tab — settings interactions no longer re-render the sidebar tree, and revisiting a tab restores instantly instead of re-highlighting

### Fixed
- Editing a `.gitignore` now reconciles the watch set (newly ignored directories unwatched, newly visible ones watched)
- Watch-limit warning shows the folder name instead of its id
- A folder change arriving while that folder's tree is being fetched is no longer dropped

## [0.2.0] - 2026-08-03

First marque release. Cold-launches in under 2 seconds with large folders registered and never stalls the UI on watcher rebuilds.

### Added
- Adjustable text size — scales all text app-wide (sidebar, toolbar, command palette, markdown content) via Settings dropdown or Cmd+Plus/Cmd+Minus/Cmd+0
- Resizable sidebars — drag the edge of the folder sidebar or table of contents to resize; double-click to reset to default
- Copy contents as markdown
- Settings migration from marky (`~/.local/share/marky` → `~/.config/marque`) on first run
- Notification surface: corrupt-settings notice and watch-limit warnings (with folder name)
- Root React error boundary — a render crash no longer white-screens the app
- CI (frontend + Rust jobs) green on every push

### Changed
- Startup is metadata-only; folders hydrate in the background per folder after the window paints
- File watching is ignore-aware and non-recursive, capped at 10,000 directories per folder, with dynamic watches for new directories and diff-based reconciliation when a `.gitignore` changes
- Folder walks parallelized; search reads per-folder Arc'd index slices — ⌘K stays instant while typing
- Sidebar loads each folder's tree lazily on expand; refreshes arriving mid-fetch are queued, not dropped
- Syntax highlighting moved to shiki fine-grained core (4.4.1) on the JavaScript regex engine — dist shrank from 13 MB / 329 chunks to 6.6 MB / 97 files, no WASM
- Corrupt `settings.json` is renamed aside and surfaced instead of silently overwritten

### Fixed
- CLI not opening files when the app is already running
- Files not refreshing when edited from outside the app
- Stale-closure bug that broke sidebar scroll-to-folder for CLI targets
- Rejected shiki/mermaid singletons now retry instead of caching the failure forever
- Contact link

## [0.1.1] - 2026-04-16

### Fixed
- Folders not working correctly

## [0.1.0] - 2026-04-16

### Added
- Tauri v2 desktop markdown viewer
- Folder sidebar with file tree (Obsidian-style)
- Cmd+K command palette with fuzzy search
- Split panes and tabs
- In-document search
- Syntax highlighting via Shiki
- KaTeX math rendering
- Mermaid diagram support
- Light/dark theme with shadcn UI
- File watching with live reload
- CLI launcher (`marky FILE` or `marky FOLDER`)
- Homebrew tap distribution
