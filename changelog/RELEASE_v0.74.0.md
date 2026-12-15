# Release v0.74.0

**Released:** 2026-12-15
**Previous version:** v0.73.0

The file editor now renders Markdown. This release also fixes the editor showing the wrong file after you switched between file tabs.

## New Features

- **Markdown preview.** `.md`, `.markdown` and `.mdx` files open rendered in the editor. An Edit | Preview switch in the header changes between the two, and the preview shows unsaved edits. Links to other files open in the editor, including `#section` links. A file opened at a line, from a search result or a `#L42` link, opens in Edit at that line. HTML in a file is shown as text, and remote images are never loaded. This works on the desktop, on remote hosts and on the phone (#390)

## Bug Fixes

- Fixed the editor staying on the first file you opened after you picked another file tab (#390)
- In chat, a `docs/x.md#heading` path and a bare `.markdown` file name now open in the editor (#390)
