# Release v0.70.0

**Released:** 2026-12-08
**Previous version:** v0.69.0

Workbench now works fully on Team and Enterprise machines where Claude Code's built-in `cc-plugin-sec-default` runs first. Workbench's Claude Code plugin is now installed from this repository as a regular plugin, pinned to the version Workbench was released with, so an organization can list it alongside its other approved plugins.

## New Features

- Workbench now installs its Claude Code plugin from this repository (`workbench@workbench`) for every Claude account it uses, at the version Workbench was released with, and updates it when Workbench updates. An organization can list it in its managed settings so it runs alongside the plugins the organization approves (README §Claude Code plugin) (#365)
- Workbench now checks the plugin before it starts Claude, and before a chat restarts. If the plugin is missing, turned off, broken, or a different version, Workbench tells you why instead of starting a chat that can't connect (#365)

## Bug Fixes

- Fixed the project refreshing after edits and after `git`/`gh` commands, and the hook log, on machines where `cc-plugin-sec-default` skipped Workbench's hooks (#364)
- Fixed auto mode's denials not showing a card in the chat on those machines (#364)

## Upgrade notes

- Workbench 0.69 and older remove the `workbench` plugin marketplace when they start. Update every copy of Workbench that shares a Claude config before an organization lists the plugin.
