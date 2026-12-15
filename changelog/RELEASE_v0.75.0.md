# Release v0.75.0

**Released:** 2026-12-15
**Previous version:** v0.74.0

The workspace header has fewer buttons, and every right sidebar tab now fits on screen.

## Improvements

- **One New menu.** Nine toolbar icons are now a Go to file button (⌘P) and a New button. New opens a terminal in one click. Its arrow opens a menu that starts a Claude or Codex session or an agent action, resumes a past session, or splits the view (#392)
- **Terminal | Chat on the tab.** The switch between a session's terminal and its chat is now on the session's tab, not in the corner of the pane. A highlight slides to the current view (#392)
- **Sidebar tabs fit.** The right sidebar's tabs show icons, and the open tab also shows its name, so Scripts and Boards no longer run off the edge. The GitHub dot pulses while checks are running (#392)
- Small press and fade animations on the new controls. They turn off when the system's Reduce Motion setting is on (#392)

## Bug Fixes

- Menus no longer open behind native (SwiftTerm) terminals on macOS (#392)
