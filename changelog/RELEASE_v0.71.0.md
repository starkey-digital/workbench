# Release v0.71.0

**Released:** 2026-12-09
**Previous version:** v0.70.0

The chat view now shows what your other Claude Code mods are doing. Their status lines appear as pills above the composer, and their toasts are kept in the conversation, so you can see them after a restart and on your phone.

## New Features

- Other mods running in a chat now show a pill above the composer with their current status line, on desktop and mobile (#367)
- Toasts from other mods are now saved in the session and shown in the conversation with the mod's name, so their history survives restarts and resumes and appears on every device. A toast that updates in place, such as progress, is kept once, with its final text (#367)
- Tapping a mod's pill shows the band it draws above the prompt and its open panes, read-only, with a shortcut to the Terminal to use them. Bands and panes are mirrored only when Workbench's plugin runs ahead of that mod, for example when your organization lists it (#367)

## Improvements

- The chat stays connected after an outage: Workbench now sends queued updates in batches small enough for the server to accept, and delivers a session's last updates in order before it disconnects (#367)
