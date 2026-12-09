# Release v0.71.1

**Released:** 2026-12-09
**Previous version:** v0.71.0

Fixes for organizations that list Workbench's Claude Code plugin in their managed settings. The first launch on a new machine no longer stalls, and an account where Workbench added the plugin before the organization listed it now repairs itself instead of failing to start Claude.

## Bug Fixes

- Fixed Claude sessions refusing to start on an account whose organization lists Workbench's plugin before Claude Code had installed it. Workbench now lets the launch go ahead so Claude Code can install the plugin itself, and explains what to do if nothing has been installed after a few minutes (#369)
- Fixed "Claude Code couldn't load its Workbench plugin … Marketplace workbench is added but ignored" on accounts where Workbench added the plugin before the organization listed it. Workbench now re-adds the marketplace from the source the organization's settings list and updates the plugin from there. When it can't do that itself, for example when the organization uses a mirror, the message gives the exact command to run (#370)
