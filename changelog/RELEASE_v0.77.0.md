# Release v0.77.0

**Released:** 2026-12-21
**Previous version:** v0.76.0

Chats can now watch their own pull request and deal with problems as they come up.

## New Features

- Added Watch PR to the chat menu, on desktop and phone. While it's on, Claude or Codex is told when the branch's pull request has failed checks, conflicts with its base branch, gets review feedback or is merged, and starts working on it. It runs on the host, so it keeps going with the apps closed. It turns itself off after 10 prompts for one pull request, and comments from people outside the repository never start anything (#401)

## Improvements

- Added a notice when macOS is blocking Workbench's notifications, with a button that opens System Settings. Allowing them now takes effect without a restart (#400)

## Bug Fixes

- Fixed new models, such as Opus 5.6, staying hidden in the model picker for up to an hour after a Claude Code update (#400)
- Fixed projects that aren't git repositories filling the log with errors on every refresh (#400)

## Security

- Updated the development tooling to fix a remote code execution flaw in Vite's dev server. Released versions of Workbench don't include it and were never affected (#399)
