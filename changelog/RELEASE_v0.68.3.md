# Release v0.68.3

**Released:** 2026-12-08
**Previous version:** v0.68.2

Claude chats now stay connected while a hook runs its own `claude`, and switching a chat's account works on Claude Code 2.1.339. Workbench is now tested against Claude Code 2.1.339.

## Bug Fixes

- Fixed a Claude chat dropping out for a few seconds every time a hook ran its own `claude` (for example a code reviewer before a commit). Approvals that hook asked for in that window never reached the chat. The other `claude` can no longer post to the chat, answer for it or end it (#357)
- Fixed switching a chat to another Claude account stopping at Claude Code 2.1.339's new "this session belongs to another account" question in the terminal (#358)
