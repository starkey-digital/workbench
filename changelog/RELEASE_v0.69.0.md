# Release v0.69.0

**Released:** 2026-12-08
**Previous version:** v0.68.3

Claude chats now use more of what Claude Code 2.1.339 offers. Messages sent while Claude is working reach it the way typed ones do, the keep-warm uses Claude Code's own prompt-cache timing, and the chat's connection to its terminal cancels requests that hang.

## New Features

- A message sent from the chat while Claude is working now reaches Claude the way one typed in the terminal does: it joins the running turn at its next step, or runs as the next turn if that turn ends first. It is now also answered after you press Stop, instead of being left unsent (#362)
- The chat's prompt-cache keep-warm now uses Claude Code's own cache timing (how long the cache lives and when it expires) instead of estimating it from the session file after every turn (#360)

## Improvements

- Requests between a Claude session and Workbench now ask Claude Code to cancel any that hang, so a stuck request no longer stays open for up to 30 seconds (#361)

## Bug Fixes

- Fixed messages typed in the terminal while Claude was working not showing in the chat on Claude Code 2.1.339 (#362)
