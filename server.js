const http = require("http");
const fs = require("fs");
const path = require("path");
const os = require("os");
const crypto = require("crypto");
const { WebSocketServer } = require("ws");
const pty = require("node-pty");

const HOST = process.env.HOST || "0.0.0.0";
const PORT = Number(process.env.PORT || 7681);
const DIST_DIR = path.join(__dirname, "dist");
const SETTINGS_FILE = process.env.WTERM_SETTINGS_FILE || path.join(__dirname, "settings.json");
const SHELL = process.env.SHELL || (os.platform() === "win32" ? "powershell.exe" : "/bin/bash");
const MAX_SCROLLBACK_BYTES = 256 * 1024;

const VALID_THEMES = new Set(["dark", "light", "system"]);
const VALID_COLOR_PALETTES = new Set([
  "default",
  "tokyo-night",
  "dracula",
  "catppuccin-mocha",
  "nord",
  "gruvbox-dark",
  "monokai",
  "solarized-dark",
  "solarized-light",
  "one-light",
]);
const VALID_TAB_LAYOUTS = new Set(["horizontal", "vertical"]);

const DEFAULT_DISPLAY_SETTINGS = {
  theme: "dark",
  colorPalette: "default",
  tabLayout: "horizontal",
  fontSize: 14,
};

const MIME_TYPES = {
  ".html": "text/html; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".mjs": "application/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".wasm": "application/wasm",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".ico": "image/x-icon",
  ".map": "application/json; charset=utf-8",
};

const sessions = new Map();
let nextSessionNumber = 1;

function clampInt(value, min, max, fallback) {
  const n = Number.parseInt(value, 10);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, n));
}

function sanitizeDisplaySettings(raw, base = DEFAULT_DISPLAY_SETTINGS) {
  const next = { ...base };
  if (!raw || typeof raw !== "object") return next;

  if (typeof raw.theme === "string" && VALID_THEMES.has(raw.theme)) {
    next.theme = raw.theme;
  }
  if (typeof raw.colorPalette === "string" && VALID_COLOR_PALETTES.has(raw.colorPalette)) {
    next.colorPalette = raw.colorPalette;
  }
  if (typeof raw.tabLayout === "string" && VALID_TAB_LAYOUTS.has(raw.tabLayout)) {
    next.tabLayout = raw.tabLayout;
  }
  if (raw.fontSize !== undefined) {
    next.fontSize = clampInt(raw.fontSize, 10, 28, next.fontSize);
  }
  return next;
}

function loadDisplaySettings() {
  try {
    const text = fs.readFileSync(SETTINGS_FILE, "utf8");
    const parsed = JSON.parse(text);
    return sanitizeDisplaySettings(parsed, DEFAULT_DISPLAY_SETTINGS);
  } catch {
    return { ...DEFAULT_DISPLAY_SETTINGS };
  }
}

let displaySettings = loadDisplaySettings();

function saveDisplaySettings(nextSettings) {
  displaySettings = sanitizeDisplaySettings(nextSettings, displaySettings);
  try {
    const dir = path.dirname(SETTINGS_FILE);
    fs.mkdirSync(dir, { recursive: true });
    const tmpPath = `${SETTINGS_FILE}.tmp`;
    fs.writeFileSync(tmpPath, `${JSON.stringify(displaySettings, null, 2)}\n`, "utf8");
    fs.renameSync(tmpPath, SETTINGS_FILE);
  } catch (err) {
    console.error("Failed to save display settings:", err);
  }
  return { ...displaySettings };
}

function serializeSession(session) {
  return {
    id: session.id,
    defaultTitle: session.defaultTitle,
    customTitle: session.customTitle,
    cols: session.cols,
    rows: session.rows,
    createdAt: session.createdAt,
  };
}

const MAX_OSC52_PAYLOAD = 2 * 1024 * 1024;

function createOsc52Parser(onClipboard) {
  let state = 0; // 0: idle, 1: saw ESC, 2: saw ESC ], 3: saw '5', 4: saw '2', 5: saw ';', 6: reading payload, 7: saw ESC in payload
  let payload = "";

  function finishPayload() {
    const semi = payload.indexOf(";");
    if (semi !== -1) {
      const b64 = payload.slice(semi + 1).replace(/\s+/g, "");
      if (b64 && b64 !== "?") {
        try {
          const text = Buffer.from(b64, "base64").toString("utf8");
          onClipboard(text);
        } catch {
          // Ignore malformed base64.
        }
      }
    }
    payload = "";
    state = 0;
  }

  return function feed(text) {
    for (let i = 0; i < text.length; i++) {
      const ch = text[i];
      if (state === 0) {
        if (ch === "\x1b") state = 1;
      } else if (state === 1) {
        if (ch === "]") state = 2;
        else if (ch === "\x1b") state = 1;
        else state = 0;
      } else if (state === 2) {
        if (ch === "5") state = 3;
        else if (ch === "\x1b") state = 1;
        else state = 0;
      } else if (state === 3) {
        if (ch === "2") state = 4;
        else if (ch === "\x1b") state = 1;
        else state = 0;
      } else if (state === 4) {
        if (ch === ";") {
          payload = "";
          state = 6;
        } else if (ch === "\x1b") {
          state = 1;
        } else {
          state = 0;
        }
      } else if (state === 6) {
        if (ch === "\x07") {
          finishPayload();
        } else if (ch === "\x1b") {
          state = 7;
        } else if (payload.length < MAX_OSC52_PAYLOAD) {
          payload += ch;
        } else {
          payload = "";
          state = 0;
        }
      } else if (state === 7) {
        if (ch === "\\") {
          finishPayload();
        } else if (ch === "\x1b") {
          // Handle doubled ESC (\x1b\x1b\\) from tmux DCS passthrough.
          state = 7;
        } else {
          // Aborted OSC sequence; restart from this char.
          payload = "";
          state = ch === "]" ? 2 : 0;
        }
      }
    }
  };
}

function trackTerminalModes(session, text) {
  const combined = session.modeScanTail + text;
  const re = /\x1b\[\?2004([hl])/g;
  let match;
  while ((match = re.exec(combined)) !== null) {
    session.bracketedPaste = match[1] === "h";
  }
  session.modeScanTail = combined.length > 16 ? combined.slice(-16) : combined;
}

function appendScrollback(session, chunkBuf) {
  session.scrollbackChunks.push(chunkBuf);
  session.scrollbackBytes += chunkBuf.length;

  while (session.scrollbackBytes > MAX_SCROLLBACK_BYTES && session.scrollbackChunks.length > 1) {
    const removed = session.scrollbackChunks.shift();
    session.scrollbackBytes -= removed.length;
  }

  if (session.scrollbackBytes > MAX_SCROLLBACK_BYTES && session.scrollbackChunks.length === 1) {
    const only = session.scrollbackChunks[0];
    session.scrollbackChunks[0] = only.subarray(only.length - MAX_SCROLLBACK_BYTES);
    session.scrollbackBytes = session.scrollbackChunks[0].length;
  }
}

function createSession({ cols = 80, rows = 24, customTitle = null } = {}) {
  const id = crypto.randomUUID();
  const num = nextSessionNumber++;
  const defaultTitle = `Shell ${num}`;
  const safeCols = clampInt(cols, 10, 500, 80);
  const safeRows = clampInt(rows, 5, 200, 24);

  const ptyProcess = pty.spawn(SHELL, [], {
    name: "xterm-256color",
    cols: safeCols,
    rows: safeRows,
    cwd: process.env.HOME || process.cwd(),
    env: {
      ...process.env,
      TERM: "xterm-256color",
      COLORTERM: "truecolor",
    },
  });

  const session = {
    id,
    defaultTitle,
    customTitle: typeof customTitle === "string" && customTitle.trim() ? customTitle.trim() : null,
    cols: safeCols,
    rows: safeRows,
    createdAt: Date.now(),
    pty: ptyProcess,
    clients: new Set(),
    scrollbackChunks: [],
    scrollbackBytes: 0,
    bracketedPaste: false,
    modeScanTail: "",
    exited: false,
  };

  sessions.set(id, session);

  const feedOsc52 = createOsc52Parser((text) => {
    const payload = JSON.stringify({ type: "clipboard", text });
    for (const client of session.clients) {
      if (client.readyState === client.OPEN) {
        client.send(payload);
      }
    }
  });

  ptyProcess.onData((data) => {
    trackTerminalModes(session, data);
    feedOsc52(data);
    const buf = Buffer.from(data, "utf8");
    appendScrollback(session, buf);
    for (const client of session.clients) {
      if (client.readyState === client.OPEN) {
        client.send(buf);
      }
    }
  });

  ptyProcess.onExit(({ exitCode }) => {
    session.exited = true;
    sessions.delete(id);
    const payload = JSON.stringify({ type: "exit", code: exitCode });
    for (const client of session.clients) {
      if (client.readyState === client.OPEN) {
        client.send(payload);
        client.close();
      }
    }
    session.clients.clear();
  });

  return session;
}

function destroySession(id) {
  const session = sessions.get(id);
  if (!session) return false;

  sessions.delete(id);
  for (const client of session.clients) {
    if (client.readyState === client.OPEN) {
      client.close(1000, "Session closed");
    }
  }
  session.clients.clear();

  try {
    session.pty.kill();
  } catch {
    // Process may have already exited.
  }

  return true;
}

function readJsonBody(req) {
  return new Promise((resolve) => {
    let raw = "";
    req.on("data", (chunk) => {
      raw += chunk;
      if (raw.length > 64 * 1024) {
        req.destroy();
      }
    });
    req.on("end", () => {
      if (!raw) return resolve({});
      try {
        resolve(JSON.parse(raw));
      } catch {
        resolve({});
      }
    });
    req.on("error", () => resolve({}));
  });
}

function sendJsonResponse(res, statusCode, data) {
  res.writeHead(statusCode, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
  });
  res.end(JSON.stringify(data));
}

async function handleApi(req, res, url) {
  const pathname = url.pathname;

  if (pathname === "/api/settings" && req.method === "GET") {
    sendJsonResponse(res, 200, { settings: { ...displaySettings } });
    return true;
  }

  if (pathname === "/api/settings" && (req.method === "PATCH" || req.method === "PUT")) {
    const body = await readJsonBody(req);
    const updated = saveDisplaySettings(body);
    sendJsonResponse(res, 200, { settings: updated });
    return true;
  }

  if (pathname === "/api/sessions" && req.method === "GET") {
    const list = Array.from(sessions.values()).map(serializeSession);
    sendJsonResponse(res, 200, { sessions: list });
    return true;
  }

  if (pathname === "/api/sessions" && req.method === "POST") {
    const body = await readJsonBody(req);
    const session = createSession({
      cols: body.cols,
      rows: body.rows,
      customTitle: body.customTitle,
    });
    sendJsonResponse(res, 201, { session: serializeSession(session) });
    return true;
  }

  const match = pathname.match(/^\/api\/sessions\/([^/]+)$/);
  if (match) {
    const id = decodeURIComponent(match[1]);

    if (req.method === "PATCH") {
      const session = sessions.get(id);
      if (!session) {
        sendJsonResponse(res, 404, { error: "Session not found" });
        return true;
      }
      const body = await readJsonBody(req);
      if (Object.prototype.hasOwnProperty.call(body, "customTitle")) {
        session.customTitle =
          typeof body.customTitle === "string" && body.customTitle.trim()
            ? body.customTitle.trim()
            : null;
      }
      sendJsonResponse(res, 200, { session: serializeSession(session) });
      return true;
    }

    if (req.method === "DELETE") {
      const existed = destroySession(id);
      sendJsonResponse(res, existed ? 200 : 404, { ok: existed });
      return true;
    }
  }

  return false;
}

function serveStatic(req, res, url) {
  let pathname = decodeURIComponent(url.pathname);
  if (pathname === "/") pathname = "/index.html";

  const resolvedPath = path.resolve(DIST_DIR, `.${pathname}`);
  if (!resolvedPath.startsWith(DIST_DIR)) {
    res.writeHead(403, { "Content-Type": "text/plain" });
    res.end("Forbidden");
    return;
  }

  fs.stat(resolvedPath, (err, stat) => {
    const filePath = !err && stat.isFile() ? resolvedPath : path.join(DIST_DIR, "index.html");
    const ext = path.extname(filePath).toLowerCase();
    const contentType = MIME_TYPES[ext] || "application/octet-stream";

    fs.readFile(filePath, (readErr, data) => {
      if (readErr) {
        res.writeHead(404, { "Content-Type": "text/plain" });
        res.end("Not found. Run `npm run build` first.");
        return;
      }
      res.writeHead(200, { "Content-Type": contentType });
      res.end(data);
    });
  });
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://${req.headers.host || "localhost"}`);
  if (url.pathname.startsWith("/api/")) {
    const handled = await handleApi(req, res, url);
    if (handled) return;
    sendJsonResponse(res, 404, { error: "Not found" });
    return;
  }
  serveStatic(req, res, url);
});

const wss = new WebSocketServer({ server, path: "/ws" });

wss.on("connection", (ws, req) => {
  const url = new URL(req.url, `http://${req.headers.host || "localhost"}`);
  const requestedId = url.searchParams.get("id");
  const cols = clampInt(url.searchParams.get("cols"), 10, 500, 80);
  const rows = clampInt(url.searchParams.get("rows"), 5, 200, 24);

  let session = null;
  if (requestedId) {
    session = sessions.get(requestedId);
    if (!session) {
      ws.close(4004, "Session not found");
      return;
    }
  } else {
    session = createSession({ cols, rows });
  }

  session.clients.add(ws);

  // Replay buffered output so reconnecting clients restore screen state and history.
  if (session.scrollbackChunks.length > 0) {
    ws.send(Buffer.concat(session.scrollbackChunks));
  }
  if (session.bracketedPaste) {
    ws.send(Buffer.from("\x1b[?2004h", "utf8"));
  }

  ws.send(JSON.stringify({ type: "session", session: serializeSession(session) }));

  if (cols !== session.cols || rows !== session.rows) {
    session.cols = cols;
    session.rows = rows;
    try {
      session.pty.resize(cols, rows);
    } catch {
      // Ignore resize errors on exiting PTY.
    }
  }

  ws.on("message", (raw, isBinary) => {
    if (session.exited) return;

    if (isBinary) {
      session.pty.write(Buffer.from(raw).toString("binary"));
      return;
    }

    try {
      const msg = JSON.parse(raw.toString("utf8"));
      if (msg.type === "input" && typeof msg.data === "string") {
        session.pty.write(msg.data);
      } else if (msg.type === "resize") {
        const nextCols = clampInt(msg.cols, 10, 500, session.cols);
        const nextRows = clampInt(msg.rows, 5, 200, session.rows);
        if (nextCols !== session.cols || nextRows !== session.rows) {
          session.cols = nextCols;
          session.rows = nextRows;
          session.pty.resize(nextCols, nextRows);
        }
      }
    } catch {
      session.pty.write(raw.toString("utf8"));
    }
  });

  // Disconnect detaches the client while keeping the PTY session alive.
  ws.on("close", () => {
    session.clients.delete(ws);
  });
});

function getLocalUrls(port) {
  const urls = [`http://localhost:${port}`];
  const interfaces = os.networkInterfaces();
  for (const entries of Object.values(interfaces)) {
    if (!entries) continue;
    for (const info of entries) {
      if (info.family === "IPv4" && !info.internal) {
        urls.push(`http://${info.address}:${port}`);
      }
    }
  }
  return urls;
}

server.listen(PORT, HOST, () => {
  console.log(`wterm server listening on ${HOST}:${PORT}`);
  for (const url of getLocalUrls(PORT)) {
    console.log(`  -> ${url}`);
  }
});
