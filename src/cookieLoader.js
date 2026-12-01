/**
 * @file cookieLoader.js
 * @description Zero-dependency cookie parser and loader for Google Maps requests.
 *              Supports raw Cookie headers, Copy as cURL (bash & Windows cmd),
 *              Cookie-Editor JSON exports, and Netscape cookies.txt files.
 */

const fs = require("fs");
const path = require("path");

const AUTH_COOKIE_NAMES = [
  "SID",
  "HSID",
  "SSID",
  "__Secure-1PSID",
  "__Secure-3PSID",
];

/**
 * Unescape Windows cmd.exe caret-escaped strings (e.g., `^"`, `^&`, `^%`, `^^`).
 *
 * @param {string} str
 * @returns {string}
 */
function unescapeCmdCarets(str) {
  return str.replace(/\^([\s\S])/g, "$1");
}

/**
 * Parse a cookie input string from any supported format into a normalized
 * HTTP `Cookie` header string (`name=value; name2=value2`).
 *
 * @param {string} raw
 * @returns {string | null}
 */
function parseCookieInput(raw) {
  if (!raw || typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;

  // 1. JSON array or object (e.g., Cookie-Editor export)
  if (trimmed.startsWith("[") || trimmed.startsWith("{")) {
    try {
      const parsed = JSON.parse(trimmed);
      const list = Array.isArray(parsed)
        ? parsed
        : Array.isArray(parsed?.cookies)
          ? parsed.cookies
          : null;
      if (list) {
        const pairs = list
          .filter((c) => c && typeof c.name === "string" && c.value !== undefined)
          .map((c) => `${c.name}=${c.value}`);
        return pairs.length ? pairs.join("; ") : null;
      }
    } catch {
      // Fall through to other formats if not valid JSON
    }
  }

  // 2. Copy as cURL (bash or Windows cmd)
  if (/^curl\s/i.test(trimmed) || /\s(?:-H|-b|--cookie)\s/i.test(trimmed)) {
    const normalized =
      trimmed.includes('^"') || trimmed.includes("^^")
        ? unescapeCmdCarets(trimmed)
        : trimmed;

    const headerMatch =
      normalized.match(/-H\s+'cookie:\s*([^']+)'/i) ||
      normalized.match(/-H\s+"cookie:\s*([^"]+)"/i);
    if (headerMatch?.[1]) {
      return headerMatch[1].replace(/[\r\n]+/g, " ").trim() || null;
    }

    const flagMatch =
      normalized.match(/(?:-b|--cookie)\s+'([^']+)'/i) ||
      normalized.match(/(?:-b|--cookie)\s+"([^"]+)"/i);
    if (flagMatch?.[1]) {
      return flagMatch[1].replace(/[\r\n]+/g, " ").trim() || null;
    }
  }

  // 3. Netscape cookies.txt format (7 tab-separated columns)
  const lines = trimmed.split(/\r?\n/);
  const netscapePairs = [];
  let looksLikeNetscape = false;
  for (const line of lines) {
    const l = line.trim();
    if (!l) continue;
    if (l.startsWith("#") && !l.startsWith("#HttpOnly_")) continue;
    const cols = l.split("\t");
    if (cols.length >= 7) {
      looksLikeNetscape = true;
      const domain = cols[0].replace(/^#HttpOnly_/, "").toLowerCase();
      const name = cols[5];
      const value = cols[6];
      if (domain.includes("google.com") && name) {
        netscapePairs.push(`${name}=${value}`);
      }
    }
  }
  if (looksLikeNetscape) {
    return netscapePairs.length ? netscapePairs.join("; ") : null;
  }

  // 4. Raw Cookie header
  const cleaned = trimmed
    .replace(/^cookie:\s*/i, "")
    .replace(/[\r\n]+/g, " ")
    .trim();

  return cleaned || null;
}

/**
 * Load Google Maps cookies from explicit string, file, env var, or `.cookie.txt`.
 *
 * @param {Object} [options]
 * @param {string} [options.cookie]
 * @param {string} [options.cookieFile]
 * @param {string} [options.cwd]
 * @returns {{ cookieHeader: string | null, source: string | null }}
 */
function loadCookie({ cookie, cookieFile, cwd = process.cwd() } = {}) {
  if (cookie && typeof cookie === "string") {
    const cookieHeader = parseCookieInput(cookie);
    return { cookieHeader, source: cookieHeader ? "argument" : null };
  }

  if (cookieFile) {
    const resolved = path.resolve(cwd, cookieFile);
    if (!fs.existsSync(resolved)) {
      throw new Error(`Cookie file not found: ${resolved}`);
    }
    const raw = fs.readFileSync(resolved, "utf8");
    const cookieHeader = parseCookieInput(raw);
    return { cookieHeader, source: cookieHeader ? resolved : null };
  }

  if (process.env.GOOGLE_MAPS_COOKIE) {
    const cookieHeader = parseCookieInput(process.env.GOOGLE_MAPS_COOKIE);
    return { cookieHeader, source: cookieHeader ? "env:GOOGLE_MAPS_COOKIE" : null };
  }

  const defaultPath = path.join(cwd, ".cookie.txt");
  if (fs.existsSync(defaultPath)) {
    const raw = fs.readFileSync(defaultPath, "utf8");
    const cookieHeader = parseCookieInput(raw);
    return { cookieHeader, source: cookieHeader ? defaultPath : null };
  }

  return { cookieHeader: null, source: null };
}

/**
 * Check whether the Cookie header contains standard Google authenticated session cookies.
 *
 * @param {string | null | undefined} cookieHeader
 * @returns {boolean}
 */
function hasGoogleAuthCookies(cookieHeader) {
  if (!cookieHeader || typeof cookieHeader !== "string") return false;
  const names = new Set(
    cookieHeader
      .split(";")
      .map((part) => part.trim().split("=")[0]?.trim())
      .filter(Boolean)
  );
  return AUTH_COOKIE_NAMES.some((name) => names.has(name));
}

module.exports = {
  parseCookieInput,
  loadCookie,
  hasGoogleAuthCookies,
};
