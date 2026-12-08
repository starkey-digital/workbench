# Release v0.68.2

**Released:** 2026-12-08
**Previous version:** v0.68.1

The Android app feels much more like a native app: smoother sheets and screens, a terminal you can drive without the keyboard, and fixes for spinners that never showed and screens that forgot where you were.

## Improvements

- Sheets slide away when they close, and you can close one by dragging its handle down (#355)
- Opening a chat or terminal slides it in, and Home fades back when you return (#355)
- The terminal header now matches the chat header: back chevron, name, a status dot with its word, and Take control. The duplicate "Same conversation in the Claude CLI" bar is gone (#355)
- The terminal's key row has larger keys and a Ctrl key that applies to the next character you type. It also gains Page Up, Page Down and Enter, so you can drive a full-screen app with the keyboard closed (#355)
- A quick flick keeps the terminal scrollback moving and slows it down gradually (#355)
- While a session starts, its screen shows a spinner and a "Back to Home" button (#355)
- The update bar only appears when there is an update to act on. "Check for updates" moved to Settings, next to the app version. Notifications are now a switch (#355)
- The status and navigation bars match the app's own light or dark theme instead of a stock purple, and the app no longer flashes on launch (#355)
- Taps no longer flash, long-presses no longer select button text, and scrolling inside a sheet no longer drags the page behind it (#355)

## Bug Fixes

- Fixed Home losing your project search, open projects and scroll position each time you came back from a chat or terminal (#355)
- Fixed the busy spinner in Running and on "Cloning…", which never showed up (#355)
- Fixed the terminal raising the keyboard every time it reconnected, for example after unlocking the phone (#355)
- Allow and Deny now respond the moment you tap them, so a request can't be answered twice by accident (#355)
