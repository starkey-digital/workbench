# Release v0.72.0

**Released:** 2026-12-13
**Previous version:** v0.71.1

Chats can now show what each message changed and put files back when you rewind. The host stays awake while agents work, so a turn started from your phone isn't cut off by the sleep timer. Terminals now handle emoji widths and copy from nvim and tmux correctly.

## New Features

- Each message in a chat now saves a checkpoint of the worktree. A new Changes panel shows the diff for one turn, for uncommitted work, or for the whole branch. Open it from the composer's diff button, `/diff`, or a message's "Changes from this message" (#377)
- Rewinding a chat can now restore files. Workbench previews what will change, restores files changed or deleted since that message, and removes files created since. The worktree is backed up first and put back if anything fails (#377)
- The host now stays awake while an agent works, and for 2 minutes after: a chat turn, a running subagent or a Codex turn. Closing the lid or choosing Sleep still sleeps the machine. Turn it off under Settings → General → Power (#373, #375)
- ⌘S / Ctrl+S in the chat composer sets a draft aside, attachments included. Press it again on an empty composer to bring the draft back. Stashed drafts survive restarts (#376)
- Large text pastes (32 KB up to 256 KB) are now attached as a text file instead of filling the message. ⌘⇧V / Ctrl+Shift+V still pastes inline (#376)
- Programs in the terminal can now copy to the clipboard (OSC 52), for example nvim, tmux and ssh sessions. Terminal output can never read the clipboard (#374)

## Improvements

- The phone's folder review now uses the same numbered, foldable diff view as the desktop (#377)
- Terminals now use the same xterm.js setup as VS Code: Unicode 11 character widths, better text contrast, and glyphs that fit their cells (#374)
- Removed the Throughput mode terminal setting, which no longer did anything (#374)

## Bug Fixes

- Fixed Claude launches being refused after an update on accounts without an organization plugin listing. The Workbench plugin now updates on those accounts (#372)
- Fixed emoji and some symbols drawing one cell wide in terminals, which drifted the cursor and garbled Claude Code and Codex output (#374)
- Fixed terminals losing older scrollback when you switched tabs (#374)
- Fixed Shift+Enter printing `^[[200~` in shells and REPLs that don't use bracketed paste (#374)
- Fixed a crash when closing a terminal pane (#378)
- Fixed false "chat drift" reports when a turn started just as a chat pane was shown (#378)
- Failed update checks are no longer reported as app errors. The update dialog still shows them (#378)
