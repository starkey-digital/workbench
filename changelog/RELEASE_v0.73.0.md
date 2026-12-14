# Release v0.73.0

**Released:** 2026-12-14
**Previous version:** v0.72.0

Workbench now has a file editor, and it works on the desktop, on remote hosts and on the phone. The git, GitHub and Scripts sidebar now works when you're connected to another machine. A Claude chat can start and drive other Claude and Codex sessions as workers.

## New Features

- **File editor.** A Files tab in the right sidebar opens files in editor tabs next to your terminals. The editor has a file tree, syntax highlighting, search across files, go to file (⌘P, or Ctrl+Shift+P on other systems) and go to line. Saving checks that the file hasn't changed on disk. If it has, you choose to reload or overwrite. It works on remote hosts, and the phone has its own Files screen (#387)
- Files named in a chat now open in the editor: tool cards, diffs, code spans and relative links each have an open button. The changes panel can open files too (#387)
- **Remote sidebar.** The git, GitHub and Scripts sidebar now works on remote hosts. You can stage, commit, push, check out pull requests, rerun checks and run scripts on the machine you're connected to (#386)
- **Worker agents.** A Claude chat can start Claude or Codex workers in this project's worktrees. It can read them, message them, wait for them and stop them. It reaches only the workers it started, and workers can't start their own (#385)
- **Line notes.** You can add a note to lines in the Changes panel. Your notes are sent to the agent as one message, with the lines quoted (#381)

## Improvements

- The worker tools' key now reaches only the `claude` it was made for, through that launch's own settings file. A key that is claimed twice is withdrawn (#388)

## Bug Fixes

- Fixed diff notes losing part of a multi-line selection (#382)
- Fixed Esc in a diff note stopping the agent's turn (#382)
- Fixed a diff note's heading disappearing once you typed in the composer (#383)
