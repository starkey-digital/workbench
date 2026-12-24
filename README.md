# Workbench

A desktop terminal manager built with Tauri v2 and Svelte 5. Add local project folders, and each project gets a tabbed workspace with real shell terminals, Claude Code + Codex integration, and git worktree support.

[Website](https://workbench.starkeydigital.com/) · [Download](https://github.com/starkey-digital/workbench/releases/latest)

The public landing page lives in `site/` and deploys to GitHub Pages. See [landing page development](docs/LANDING_PAGE.md).

## Installation

Download the latest release from the [Releases page](https://github.com/starkey-digital/workbench/releases/latest):

- **macOS (Universal)** — `Workbench_x.x.x_universal.dmg`

Open the `.dmg` and drag Workbench to your Applications folder.

> macOS is the primary target. Linux and Windows support is planned.

### Claude Code plugin

Workbench tracks Claude session activity and runs its chats with its own Claude Code plugin ([`plugins/workbench`](plugins/workbench)), published with each release at this repo's tag `plugin-v<version>` (a Claude Code marketplace). Workbench installs its own version itself (`claude plugin marketplace add starkey-digital/workbench#plugin-v<version>`, then `claude plugin install workbench@workbench`), moves it along when the app updates, and starts Claude only with that exact version, so there's nothing to install by hand. Workbench 0.69 and older remove a `workbench` marketplace at startup, so don't run one beside a newer Workbench under the same Claude config.

**Team and Enterprise organizations:** Claude Code's built-in `cc-plugin-sec-default` passes every classic hook over plugins a person installs, which costs Workbench its chat approvals, titles and more. List the plugin in the organization's managed settings (claude.ai admin settings → Claude Code → managed settings) instead, so it runs in the organization's tier:

```json
{
	"extraKnownMarketplaces": {
		"workbench": {
			"source": { "source": "github", "repo": "starkey-digital/workbench", "ref": "release" }
		}
	},
	"enabledPlugins": { "workbench@workbench": true }
}
```

Claude Code installs the organization's copy itself as it starts, so the first Claude Workbench starts after the listing goes ahead without its version check; from then on a launch needs that copy at Workbench's version. Where Workbench had already added the marketplace at its own release, it re-adds it from the organization's source. Claude Code applies the organization's settings a moment into each session, so one `classic.SessionStart` hook still shows as skipped at its start; Workbench reports the session's start another way. The `release` branch follows the newest release, so the organization's machines need the newest Workbench: an older one refuses to start Claude with a newer plugin and asks to be updated. Leave `autoUpdate` off: Workbench updates the plugin when it updates, so a newer plugin never reaches an older app.

## Features

- **Project sidebar** — add, edit, remove, and reorder local project folders
- **Tabbed workspaces** — each project gets its own workspace with multiple terminal tabs
- **Terminal splitting** — horizontal and vertical panes with resizable grid layout
- **Real shell terminals** — native PTY sessions via `portable-pty` + `xterm.js`
- **Claude Code integration** — start new Claude sessions, resume previous ones, and view session history per project
- **Codex integration** — start and resume Codex sessions alongside Claude, with full session discovery
- **Git worktree support** — create and manage worktrees with isolated workspaces per branch
- **Startup commands** — auto-run commands when opening a project
- **Sentry dashboard** — every unresolved issue across your Sentry accounts, organizations and projects on one page; link them to projects and start a Claude session on an issue
- **VS Code integration** — open any project or worktree in VS Code
- **Claude Code settings** — view and edit Claude settings (user, project, local scopes) directly from Workbench
- **Persistent config** — projects and workspaces saved to `~/.workbench/`

## Stack

- [Tauri v2](https://v2.tauri.app/) (Rust backend + webview)
- [Svelte 5](https://svelte.dev/) (frontend, runes-based reactivity)
- [xterm.js](https://xtermjs.org/) + `portable-pty` (terminal emulation)
- [Tailwind CSS v4](https://tailwindcss.com/) + [shadcn-svelte](https://www.shadcn-svelte.com/)
- [Bun](https://bun.sh/) (package manager)

## Development

### Prerequisites

- [Rust](https://www.rust-lang.org/tools/install) (for Tauri backend)
- [Bun](https://bun.sh/) (for frontend dependencies)
- macOS (primary development target)

### Getting Started

```bash
bun install
bun run dev
```

This runs `tauri dev`, which starts the Vite dev server on port 1420 and opens the Tauri window.

### Commands

| Command                  | Description                        |
| ------------------------ | ---------------------------------- |
| `bun install`            | Install dependencies               |
| `bun run dev`            | Start dev server + Tauri window    |
| `bun run build`          | Build production `.app` and `.dmg` |
| `bun run check`          | Run `svelte-check` type checking   |
| `bun run lint`           | Run Prettier + ESLint checks       |
| `bun run format`         | Auto-format with Prettier          |
| `bun run test`           | Run all tests (frontend + Rust)    |
| `bun run test:unit`      | Run frontend unit tests only       |
| `bun run test:component` | Run frontend component tests only  |

Rust tests can be run separately:

```bash
cargo test --manifest-path src-tauri/Cargo.toml
```

### Project Structure

```
src/                    # Svelte frontend
  lib/
    components/         # Shared UI components (shadcn-svelte)
    features/           # Feature modules (projects, workspaces, terminal, claude, worktrees)
    stores/             # Svelte context-based stores
    utils/              # Shared utilities
  types/                # TypeScript type definitions
src-tauri/              # Rust backend
  src/
    commands.rs         # Tauri IPC command handlers
    config.rs           # Project/workspace persistence
    codex.rs            # Codex session discovery and config
    claude_sessions.rs  # Claude session discovery and hooks
    git.rs              # Git CLI wrappers (branches, worktrees)
    settings.rs         # Claude Code settings CRUD
    paths.rs            # Path helpers and atomic file writes
```

## License

This project is licensed under the [GNU Affero General Public License v3.0](LICENSE).
