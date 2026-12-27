# Release v0.79.0

**Released:** 2026-12-27
**Previous version:** v0.78.0

Workbench now has a Sentry page, on the desktop and the phone: every unresolved issue across all your accounts, organizations and projects in one place.

## New Features

- Added a Sentry page to the desktop app, opened from the left rail. Projects with new, regressed or escalating issues come first, and issues can be filtered by organization, project and environment. Open one to see its latest stack trace, releases and tags, and resolve or ignore it from there (#407)
- Added the Sentry page to the phone. Home shows how many issues got worse, and opens the same projects, issues, filters and actions. The phone reads them through the connected machine, so both apps need this version, and accounts are added on the desktop (#408)
- Added support for several Sentry accounts, on sentry.io or your own server. Each needs a personal token with `org:read`, `event:read` and `event:write`, which stays on your machine (#407)
- Added links between Workbench projects and Sentry projects. One Workbench project can have several (#407)
- Added Fix with Claude, which starts a session on a Sentry issue in its linked project, from the desktop or the phone (#407, #408)
- Claude chats can now list your projects, create, add or clone new ones, and start workers in any of them. Sandboxed chats can only list projects. Chats that are already open need a restart to get this (#409)

## Bug Fixes

- Fixed a slow refresh undoing a project you had just added, edited or removed on a connected machine, on desktop and phone (#408)
- Fixed workers being refused a worktree Claude had just created, when the project was added through a symlinked folder (#409)
- Fixed a clone or copy that couldn't be added as a project deleting its folder, even if it was in use by then (#409)

## Security

- Fixed sandboxed Claude sessions being able to read your saved Trello credentials (#406)
