# Release v0.78.0

**Released:** 2026-12-21
**Previous version:** v0.77.0

The phone app's menus have been redesigned: projects and settings now have their own screens.

## New Features

- Added a screen for each project on the phone. Pick the main checkout or a worktree at the top, and everything below applies to it: open sessions, past conversations, uncommitted changes, files and GitHub. Claude, Codex and Terminal sit at the bottom, within reach of your thumb (#404)
- Added a settings screen on the phone, split into this phone, the connected machine and the app. The machine's Workbench update is there too, and the gear on Home shows a dot when there is one (#404)

## Improvements

- Adding a folder or cloning a repository from the phone now saves the project at once and opens its screen. The clone box takes a search, a URL or `owner/repo` (#404)
- A project's name, group and Claude account are now together in Project settings on the phone, and groups are picked from a list (#404)
- Made buttons, rows and text fields larger in the phone's menus and file browser (#404)

## Bug Fixes

- Fixed some diffs being shown on a single line, on desktop and phone (#404)
- Fixed the phone offering changes and worktrees for folders that aren't git repositories (#404)
- Fixed a slow refresh undoing a worktree you had just created or removed on a connected machine, on desktop and phone (#404)
- Fixed new worktrees not being recognised when the project was added through a symlinked folder (#404)
