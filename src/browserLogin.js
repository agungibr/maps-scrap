/**
 * @file browserLogin.js
 * @description Zero-dependency one-time Google Sign-In helper using the user's
 *              system Chrome/Edge via native Node.js CDP WebSocket.
 *              Captures Google session cookies into `.cookie.txt`, waits for
 *              redirect to Google Maps, and cleanly closes the browser tree.
 */

const { spawn, execFileSync } = require("child_process");
const fs = require("fs");
const net = require("net");
const path = require("path");
const { hasGoogleAuthCookies } = require("./cookieLoader");

const GOOGLE_LOGIN_URL =
  "https://accounts.google.com/ServiceLogin?continue=" +
  encodeURIComponent("https://www.google.com/maps/?hl=id") +
  "&hl=id";

function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Find an installed system Chromium-based browser (Chrome, Edge, or Brave).
 *
 * @returns {string | null}
 */
function findSystemBrowser() {
  const candidates = [];

  if (process.platform === "win32") {
    const pf = process.env.ProgramFiles || "C:\\Program Files";
    const pf86 = process.env["ProgramFiles(x86)"] || "C:\\Program Files (x86)";
    const local = process.env.LocalAppData || "";
    candidates.push(
      path.join(pf, "Google\\Chrome\\Application\\chrome.exe"),
      path.join(pf86, "Google\\Chrome\\Application\\chrome.exe"),
      local && path.join(local, "Google\\Chrome\\Application\\chrome.exe"),
      path.join(pf, "Microsoft\\Edge\\Application\\msedge.exe"),
      path.join(pf86, "Microsoft\\Edge\\Application\\msedge.exe"),
      local && path.join(local, "Microsoft\\Edge\\Application\\msedge.exe"),
      path.join(pf, "BraveSoftware\\Brave-Browser\\Application\\brave.exe"),
      local && path.join(local, "BraveSoftware\\Brave-Browser\\Application\\brave.exe")
    );
  } else if (process.platform === "darwin") {
    candidates.push(
      "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
      "/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge",
      "/Applications/Brave Browser.app/Contents/MacOS/Brave Browser"
    );
  } else {
    candidates.push(
      "/usr/bin/google-chrome",
      "/usr/bin/google-chrome-stable",
      "/usr/bin/chromium",
      "/usr/bin/chromium-browser",
      "/usr/bin/microsoft-edge"
    );
  }

  for (const p of candidates) {
    if (p && fs.existsSync(p)) return p;
  }
  return null;
}

/**
 * Bind an ephemeral TCP port on 127.0.0.1 and return it.
 *
 * @returns {Promise<number>}
 */
function getFreePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.listen(0, "127.0.0.1", () => {
      const addr = server.address();
      const port = typeof addr === "object" && addr ? addr.port : null;
      server.close(() => {
        if (port) resolve(port);
        else reject(new Error("Could not allocate a free local port"));
      });
    });
    server.on("error", reject);
  });
}

/**
 * Force-kill a spawned browser process and all its child processes.
 *
 * @param {import("child_process").ChildProcess} child
 */
function killProcessTree(child) {
  if (!child || !child.pid) return;
  try {
    if (process.platform === "win32") {
      execFileSync("taskkill", ["/PID", String(child.pid), "/T", "/F"], {
        stdio: "ignore",
      });
    } else {
      child.kill("SIGKILL");
    }
  } catch {
    // Process may have already exited
  }
}

function domainPriority(domain) {
  const d = String(domain || "").toLowerCase();
  if (d === "www.google.com") return 3;
  if (d === ".google.com" || d === "google.com") return 2;
  return 1;
}

/**
 * Filter CDP cookies for Google domains, discard expired entries,
 * deduplicate by name (preferring `www.google.com` over `.google.com`),
 * and return an HTTP `Cookie` header string.
 *
 * @param {Array<Object>} cookies
 * @returns {string | null}
 */
function buildCookieHeaderFromCdp(cookies) {
  if (!Array.isArray(cookies) || cookies.length === 0) return null;
  const nowSec = Date.now() / 1000;
  const byName = new Map();

  for (const c of cookies) {
    if (!c || !c.name) continue;
    const domain = String(c.domain || "").toLowerCase();
    const isGoogle =
      domain === "google.com" ||
      domain === ".google.com" ||
      domain === "www.google.com" ||
      domain.endsWith(".google.com");
    if (!isGoogle) continue;

    if (c.expires && c.expires !== -1 && c.expires <= nowSec) continue;

    const existing = byName.get(c.name);
    if (
      !existing ||
      domainPriority(domain) > domainPriority(existing.domain)
    ) {
      byName.set(c.name, c);
    }
  }

  if (byName.size === 0) return null;
  return Array.from(byName.values())
    .map((c) => `${c.name}=${c.value}`)
    .join("; ");
}

/**
 * Launch system Chrome/Edge for one-time Google Sign-In, wait for Google auth
 * cookies + redirect to Google Maps, save `.cookie.txt`, and close browser cleanly.
 *
 * @param {Object} [options]
 * @returns {Promise<{ cookieHeader: string, cookieOutPath: string, profileDir: string }>}
 */
async function interactiveGoogleLogin({
  cwd = process.cwd(),
  profileDir = path.join(cwd, ".auth-profile"),
  cookieOutPath = path.join(cwd, ".cookie.txt"),
  timeoutMs = 300_000,
  logger = console,
} = {}) {
  const browserPath = findSystemBrowser();
  if (!browserPath) {
    throw new Error(
      "Could not find Chrome, Edge, or Brave installed on this computer. " +
        "Please install Chrome/Edge or save your cookie manually to .cookie.txt."
    );
  }

  if (!fs.existsSync(profileDir)) {
    fs.mkdirSync(profileDir, { recursive: true });
  }

  const port = await getFreePort();
  logger.info(`Opening sign-in window (${path.basename(browserPath)})...`);
  logger.dim("  Please sign in to your Google account in the browser window.");
  logger.dim("  It will close automatically once Google Maps finishes loading.");

  const child = spawn(
    browserPath,
    [
      `--remote-debugging-port=${port}`,
      `--user-data-dir=${profileDir}`,
      "--no-first-run",
      "--no-default-browser-check",
      "--window-size=520,720",
      GOOGLE_LOGIN_URL,
    ],
    { stdio: "ignore", detached: false }
  );

  let exited = false;
  child.on("exit", () => {
    exited = true;
  });

  let ws = null;
  let nextCmdId = 1;

  function sendCdp(method, params = {}) {
    return new Promise((resolve, reject) => {
      if (!ws || ws.readyState !== WebSocket.OPEN) {
        reject(new Error("CDP WebSocket is not open"));
        return;
      }
      const id = nextCmdId++;
      const onMessage = (ev) => {
        try {
          const msg = JSON.parse(ev.data);
          if (msg.id === id) {
            ws.removeEventListener("message", onMessage);
            if (msg.error) reject(new Error(msg.error.message || "CDP error"));
            else resolve(msg.result);
          }
        } catch {
          // Ignore malformed frames
        }
      };
      ws.addEventListener("message", onMessage);
      ws.send(JSON.stringify({ id, method, params }));
    });
  }

  const cleanupBrowser = async () => {
    try {
      if (ws && ws.readyState === WebSocket.OPEN) {
        await Promise.race([
          sendCdp("Browser.close").catch(() => {}),
          delay(800),
        ]);
      }
    } catch {
      // Ignore
    }
    try {
      if (ws) ws.close();
    } catch {
      // Ignore
    }
    if (!exited) {
      await delay(500);
      if (!exited) {
        killProcessTree(child);
      }
    }
  };

  const onSigint = async () => {
    await cleanupBrowser();
    process.exit(130);
  };
  process.once("SIGINT", onSigint);

  try {
    // Wait up to 15s for CDP endpoint
    let wsUrl = null;
    for (let i = 0; i < 50 && !exited; i++) {
      try {
        const res = await fetch(`http://127.0.0.1:${port}/json/version`);
        if (res.ok) {
          const ver = await res.json();
          if (ver?.webSocketDebuggerUrl) {
            wsUrl = ver.webSocketDebuggerUrl;
            break;
          }
        }
      } catch {
        // Not ready yet
      }
      await delay(300);
    }

    if (!wsUrl) {
      throw new Error(
        exited
          ? "Login window was closed before browser debugger started."
          : "Timed out waiting for browser debugger to start."
      );
    }

    ws = new WebSocket(wsUrl);
    await new Promise((resolve, reject) => {
      ws.onopen = resolve;
      ws.onerror = () => reject(new Error("Failed to connect to browser CDP"));
    });

    const deadline = Date.now() + timeoutMs;
    let authLogged = false;

    while (Date.now() < deadline && !exited) {
      await delay(1500);
      if (exited) break;

      let cookiesRes = null;
      try {
        cookiesRes = await sendCdp("Storage.getCookies");
      } catch {
        continue;
      }

      let cookieHeader = buildCookieHeaderFromCdp(cookiesRes?.cookies || []);
      if (!hasGoogleAuthCookies(cookieHeader)) {
        continue;
      }

      if (!authLogged) {
        authLogged = true;
        logger.dim("  Google sign-in detected — waiting for Google Maps redirect...");
      }

      let onMaps = false;
      try {
        const tabsRes = await fetch(`http://127.0.0.1:${port}/json/list`);
        if (tabsRes.ok) {
          const tabs = await tabsRes.json();
          onMaps = Array.isArray(tabs)
            ? tabs.some(
                (t) =>
                  t.type === "page" &&
                  typeof t.url === "string" &&
                  t.url.includes("google.com/maps")
              )
            : false;
        }
      } catch {
        // Ignore tab check failure
      }

      if (onMaps) {
        // Wait 2.5s so Chrome flushes session cookies to .auth-profile
        await delay(2500);
        try {
          const finalCookies = await sendCdp("Storage.getCookies");
          const freshHeader = buildCookieHeaderFromCdp(finalCookies?.cookies || []);
          if (freshHeader) cookieHeader = freshHeader;
        } catch {
          // Use previously captured cookieHeader
        }

        const outDir = path.dirname(cookieOutPath);
        if (!fs.existsSync(outDir)) fs.mkdirSync(outDir, { recursive: true });
        fs.writeFileSync(cookieOutPath, cookieHeader, "utf8");
        logger.success("Signed in to Google Maps! Session saved.");
        logger.dim(`  Profile: ${profileDir}`);
        await cleanupBrowser();
        return { cookieHeader, cookieOutPath, profileDir };
      }
    }

    if (exited) {
      throw new Error("Login window was closed before Google sign-in completed.");
    }
    throw new Error("Timed out waiting for Google sign-in.");
  } finally {
    process.removeListener("SIGINT", onSigint);
    await cleanupBrowser();
  }
}

module.exports = {
  findSystemBrowser,
  getFreePort,
  killProcessTree,
  buildCookieHeaderFromCdp,
  interactiveGoogleLogin,
};
