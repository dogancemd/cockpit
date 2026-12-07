# Cockpit

A lightweight, self-hosted web terminal built to run behind **Tailscale** or a **Cloudflare Tunnel**—making shell access easy from any browser (desktop or mobile) with persistent, headless terminal sessions.

## Why

- **Accessible shell over the web** — reach your machine without needing a local SSH client on every device.
- **Headless, persistent sessions** — closing the browser or switching devices detaches cleanly while your PTY sessions keep running on the server; reconnecting replays buffered scrollback.
- **Zero built-in auth by design** — meant to be protected at the network/edge layer (Tailscale, Cloudflare Tunnel + Access, or an authenticating reverse proxy).

## Features

- **Multi-tab persistent PTY sessions** with custom tab names, horizontal top bar or resizable vertical sidebar, and automatic session restore.
- **Display settings tab** (`⚙` → **More**):
  - **Server-stored options** (`settings.json`): UI theme (`Dark`, `Light`, `System`), 10 terminal color palettes with live preview, tab layout, and font size.
  - **Local-only background image**: stored in your browser via IndexedDB (never uploaded to the server) with tint opacity and blur controls.
- **Clickable links** for both plain-text URLs and OSC 8 hyperlinks, plus right-click *Open link* / *Copy link*.
- **Clipboard sync (OSC 52)** so copying from `tmux`, `vim`/`neovim`, and other terminal apps syncs to your browser clipboard.
- **Mobile-friendly**: responsive layout, slide-over tab drawer, touch accessory keybar (`ESC`, `TAB`, sticky `CTRL`/`ALT`, `^C`, arrows, `HOME`/`END`/`PGUP`/`PGDN`, `PASTE`), and touch scrolling across scrollback, TUI apps (`tmux`, `vim`, `htop`), and pagers (`less`, `man`).

## Quick Start

```bash
npm install
npm run build
npm start
```

By default, the server listens on `0.0.0.0:7681`.

For frontend development with Vite (with `/api` and `/ws` proxied to `127.0.0.1:7681`):

```bash
npm start      # backend on :7681
npm run dev    # Vite dev server on :5173
```

## Configuration

| Environment Variable | Default | Description |
| --- | --- | --- |
| `HOST` | `0.0.0.0` | Interface to bind (`127.0.0.1` recommended behind a local tunnel/proxy) |
| `PORT` | `7681` | HTTP/WebSocket port |
| `SHELL` | `$SHELL` or `/bin/bash` | Shell binary spawned for new sessions |
| `WTERM_SETTINGS_FILE` | `./settings.json` | Path for server-stored display settings |

## Keyboard Shortcuts

| Action | Shortcut |
| --- | --- |
| New tab | `Alt` / `Option` + `T` |
| Close tab | `Alt` / `Option` + `W` |
| Previous / Next tab | `Alt` / `Option` + `[` / `]` |
| Jump to tab 1–9 | `Alt` / `Option` + `1`–`9` |

## Security Note

Cockpit provides direct shell access and does **not** include built-in authentication. Do not expose it directly to the public internet—bind it to localhost or your Tailscale interface and put it behind **Tailscale** or **Cloudflare Tunnel (with Cloudflare Access)**.
