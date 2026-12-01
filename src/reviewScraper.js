/**
 * @file reviewScraper.js
 * @description Ultra-lite Google Maps review scraper using system Chrome/Edge
 *              via native Node.js CDP WebSocket (zero Puppeteer/Playwright).
 *              Blocks heavy images/fonts and intercepts `batchexecute` (`qv9Egd`)
 *              JSON responses directly from network traffic while scrolling.
 */

const { spawn } = require("child_process");
const fs = require("fs");
const path = require("path");
const {
  findSystemBrowser,
  getFreePort,
  killProcessTree,
  interactiveGoogleLogin,
} = require("./browserLogin");

const USER_AGENT =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) " +
  "AppleWebKit/537.36 (KHTML, like Gecko) " +
  "Chrome/131.0.0.0 Safari/537.36";

const BATCHEXECUTE_URL =
  "https://www.google.com/maps/_/MapsWizUi/data/batchexecute";

const FEATURE_ID_RE = /(0x[0-9a-f]+:0x[0-9a-f]+)/i;

function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Extract the Google Maps `0x...:0x...` feature ID from a place object or URL.
 *
 * @param {Object|string} place
 * @returns {Promise<string | null>}
 */
async function extractFeatureId(place) {
  const candidates =
    typeof place === "string"
      ? [place]
      : [place?.featureId, place?.href, place?.placeUrl].filter(Boolean);

  for (const raw of candidates) {
    const direct = String(raw).match(FEATURE_ID_RE);
    if (direct) return direct[1];
    try {
      const decoded = decodeURIComponent(String(raw));
      const decMatch = decoded.match(FEATURE_ID_RE);
      if (decMatch) return decMatch[1];
    } catch {
      // Ignore malformed URI sequences
    }
  }

  const fallbackUrl =
    typeof place === "string" ? place : place?.href || place?.placeUrl;
  if (fallbackUrl && /^https?:\/\//i.test(fallbackUrl)) {
    try {
      const res = await fetch(fallbackUrl, {
        headers: { "User-Agent": USER_AGENT },
        redirect: "follow",
      });
      if (res.ok) {
        const html = await res.text();
        const match = html.match(FEATURE_ID_RE);
        if (match) return match[1];
      }
    } catch {
      // Ignore network fallback failure
    }
  }

  return null;
}

/**
 * Best-effort fetch of WIZ_global_data session tokens (`at`, `f.sid`, `bl`).
 */
async function fetchSessionContext(cookieHeader, hl = "id") {
  const ctx = { at: null, fSid: null, bl: null };
  try {
    const headers = {
      "User-Agent": USER_AGENT,
      "Accept-Language": "id-ID,id;q=0.9,en;q=0.8",
    };
    if (cookieHeader) headers.Cookie = cookieHeader;

    const res = await fetch(
      `https://www.google.com/maps/?hl=${encodeURIComponent(hl)}`,
      { headers }
    );
    if (!res.ok) return ctx;

    const html = await res.text();
    const atMatch = html.match(/"SNlM0e":"([^"]+)"/);
    const fSidMatch = html.match(/"FdrFJe":"([^"]+)"/);
    const blMatch = html.match(/"cfb2h":"([^"]+)"/);

    if (atMatch?.[1]) ctx.at = atMatch[1];
    if (fSidMatch?.[1]) ctx.fSid = fSidMatch[1];
    if (blMatch?.[1]) ctx.bl = blMatch[1];
  } catch {
    // Best-effort only
  }
  return ctx;
}

/**
 * Parse a `batchexecute` (`qv9Egd`) response body into structured reviews,
 * pagination cursor, and limited-view status.
 *
 * @param {string} rawText
 * @returns {{
 *   nextPageToken: string | null,
 *   isLimitedView: boolean,
 *   rawReviews: Array<any>,
 *   reviews: Array<Object>
 * }}
 */
function parseQv9EgdResponse(rawText) {
  const stripped = String(rawText || "").replace(/^\)\]\}'\r?\n?/, "");
  const lines = stripped.split(/\r?\n/);

  let inner = null;
  for (const line of lines) {
    const t = line.trim();
    if (!t.startsWith("[[")) continue;
    try {
      const outer = JSON.parse(t);
      if (!Array.isArray(outer)) continue;
      const entry = outer.find(
        (item) =>
          Array.isArray(item) &&
          item[0] === "wrb.fr" &&
          item[1] === "qv9Egd" &&
          typeof item[2] === "string"
      );
      if (entry) {
        inner = JSON.parse(entry[2]);
        break;
      }
    } catch {
      // Skip non-JSON or partial chunks
    }
  }

  if (!Array.isArray(inner)) {
    throw new Error("Could not locate qv9Egd payload in batchexecute response");
  }

  const nextPageToken =
    typeof inner[1] === "string" && inner[1].length > 0 ? inner[1] : null;
  const isLimitedView = Boolean(inner[5]);
  const rawReviews = Array.isArray(inner[2]) ? inner[2] : [];

  const reviews = rawReviews
    .map((item) => {
      const rev = item?.[0];
      if (!rev) return null;
      return {
        reviewId: rev[0] ?? null,
        reviewerName: rev[1]?.[4]?.[5]?.[0] ?? null,
        reviewerProfileUrl: rev[1]?.[4]?.[5]?.[2]?.[0] ?? null,
        reviewerReviewCount: rev[1]?.[4]?.[5]?.[10]?.[0] ?? null,
        rating: rev[2]?.[0]?.[0] ?? null,
        createdAt:
          typeof rev[1]?.[2] === "number"
            ? new Date(Math.floor(rev[1][2] / 1000)).toISOString()
            : null,
        relativeDate: rev[1]?.[6] ?? null,
        reviewText: rev[2]?.[15]?.[0]?.[0] ?? null,
        photoCount: Array.isArray(rev[2]?.[2]) ? rev[2][2].length : 0,
        ownerReply: rev[3]?.[14]?.[0]?.[0] ?? null,
        ownerReplyDate: rev[3]?.[3] ?? null,
      };
    })
    .filter(Boolean);

  return { nextPageToken, isLimitedView, rawReviews, reviews };
}

/**
 * Direct HTTP `batchexecute` call (kept for backwards compatibility / unauth tests).
 */
async function fetchReviewPage({
  featureId,
  pageToken = "",
  pageSize = 20,
  sortBy = 1,
  hl = "id",
  cookieHeader = null,
  sessionCtx = {},
  reqId = 10000,
}) {
  const sortParam = sortBy && sortBy !== 1 ? [sortBy] : null;
  const innerReq = JSON.stringify([
    [[featureId], null, null, null, null, [null, null, null, [[1], [3]]]],
    [pageSize, pageToken],
    sortParam,
    null,
    ["", null, null, null, null, null, 81],
    null,
    null,
    [null, 1, 1, null, 1, null, 1, null, null, null, null, [1, 1, null, [[1]]]],
    null,
    null,
    [3, 1, null, null, null, [2]],
    null,
    [1],
  ]);

  const fReq = JSON.stringify([[["qv9Egd", innerReq, null, "generic"]]]);
  const params = new URLSearchParams({
    rpcids: "qv9Egd",
    hl,
    authuser: "0",
    _reqid: String(reqId),
    rt: "c",
  });
  if (sessionCtx?.fSid) params.set("f.sid", sessionCtx.fSid);
  if (sessionCtx?.bl) params.set("bl", sessionCtx.bl);

  const url = `${BATCHEXECUTE_URL}?${params.toString()}`;
  const body =
    `f.req=${encodeURIComponent(fReq)}` +
    (sessionCtx?.at ? `&at=${encodeURIComponent(sessionCtx.at)}` : "&");

  const headers = {
    "Content-Type": "application/x-www-form-urlencoded;charset=utf-8",
    "User-Agent": USER_AGENT,
    Origin: "https://www.google.com",
    Referer: "https://www.google.com/maps/",
    "Accept-Language": "id-ID,id;q=0.9,en;q=0.8",
    "X-Same-Domain": "1",
  };
  if (cookieHeader) headers.Cookie = cookieHeader;

  const res = await fetch(url, { method: "POST", headers, body });
  if (!res.ok) {
    throw new Error(`HTTP ${res.status} ${res.statusText} from batchexecute`);
  }
  return parseQv9EgdResponse(await res.text());
}

/**
 * Lightweight native CDP wrapper over system Chrome/Edge (no Puppeteer/Playwright).
 */
class CdpBrowser {
  constructor(profileDir) {
    this.profileDir = profileDir;
    this.child = null;
    this.exited = false;
    this.ws = null;
    this.port = null;
    this.nextId = 1;
    this.pending = new Map();
    this.qvReqIds = new Set();
    this.inFlightBodies = new Set();
    this.onQvPage = null;
  }

  async launch() {
    const browserPath = findSystemBrowser();
    if (!browserPath) {
      throw new Error(
        "Could not find Chrome, Edge, or Brave installed on this computer."
      );
    }
    if (!fs.existsSync(this.profileDir)) {
      fs.mkdirSync(this.profileDir, { recursive: true });
    }

    this.port = await getFreePort();
    this.exited = false;
    this.child = spawn(
      browserPath,
      [
        "--headless=new",
        `--remote-debugging-port=${this.port}`,
        `--user-data-dir=${this.profileDir}`,
        "--no-first-run",
        "--no-default-browser-check",
        "--disable-gpu",
        "--disable-extensions",
        "--disable-background-networking",
        "--mute-audio",
        "--window-size=1024,768",
        "about:blank",
      ],
      { stdio: "ignore", detached: false }
    );

    this.child.on("exit", () => {
      this.exited = true;
    });

    let pageWsUrl = null;
    for (let i = 0; i < 50 && !this.exited; i++) {
      try {
        const res = await fetch(`http://127.0.0.1:${this.port}/json/list`);
        if (res.ok) {
          const tabs = await res.json();
          const page = Array.isArray(tabs)
            ? tabs.find((t) => t.type === "page" && t.webSocketDebuggerUrl)
            : null;
          if (page) {
            pageWsUrl = page.webSocketDebuggerUrl;
            break;
          }
        }
      } catch {
        // Not ready yet
      }
      await delay(300);
    }

    if (!pageWsUrl) {
      await this.close();
      throw new Error("Timed out waiting for Chrome CDP page target.");
    }

    this.ws = new WebSocket(pageWsUrl);
    await new Promise((resolve, reject) => {
      this.ws.onopen = resolve;
      this.ws.onerror = () => reject(new Error("Failed to connect to CDP WebSocket"));
    });

    this.ws.addEventListener("message", (ev) => {
      let msg;
      try {
        msg = JSON.parse(ev.data);
      } catch {
        return;
      }

      if (msg.id && this.pending.has(msg.id)) {
        const { resolve, reject } = this.pending.get(msg.id);
        this.pending.delete(msg.id);
        if (msg.error) reject(new Error(msg.error.message || "CDP error"));
        else resolve(msg.result);
        return;
      }

      if (msg.method === "Network.responseReceived") {
        const url = msg.params?.response?.url || "";
        if (url.includes("rpcids=qv9Egd")) {
          this.qvReqIds.add(msg.params.requestId);
        }
      } else if (
        msg.method === "Network.loadingFinished" &&
        this.qvReqIds.has(msg.params?.requestId)
      ) {
        const requestId = msg.params.requestId;
        this.qvReqIds.delete(requestId);
        const task = (async () => {
          try {
            const res = await this.send("Network.getResponseBody", { requestId });
            const parsed = parseQv9EgdResponse(res.body);
            if (typeof this.onQvPage === "function") {
              this.onQvPage(parsed);
            }
          } catch {
            // Ignore body read error if page navigated away
          }
        })();
        this.inFlightBodies.add(task);
        task.finally(() => this.inFlightBodies.delete(task));
      }
    });

    await this.send("Network.enable");
    await this.send("Page.enable");
    await this.send("Network.setUserAgentOverride", {
      userAgent: USER_AGENT,
      acceptLanguage: "id-ID,id;q=0.9,en;q=0.8",
    });
    await this.send("Network.setBlockedURLs", {
      urls: [
        "*lh3.googleusercontent.com*",
        "*lh5.googleusercontent.com*",
        "*streetviewpixels*",
        "*ggpht.com*",
        "*.woff2*",
      ],
    });
  }

  send(method, params = {}) {
    return new Promise((resolve, reject) => {
      if (!this.ws || this.ws.readyState !== WebSocket.OPEN) {
        reject(new Error("CDP WebSocket is not open"));
        return;
      }
      const id = this.nextId++;
      this.pending.set(id, { resolve, reject });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }

  async evaluate(expression) {
    const res = await this.send("Runtime.evaluate", {
      expression,
      returnByValue: true,
    });
    return res?.result?.value;
  }

  async flushInFlight() {
    if (this.inFlightBodies.size > 0) {
      await Promise.allSettled(Array.from(this.inFlightBodies));
    }
  }

  async close() {
    this.onQvPage = null;
    for (const [, { reject }] of this.pending) {
      reject(new Error("CDP browser closed"));
    }
    this.pending.clear();

    try {
      if (this.ws && this.ws.readyState === WebSocket.OPEN) {
        await Promise.race([
          this.send("Browser.close").catch(() => {}),
          delay(800),
        ]);
      }
    } catch {
      // Ignore
    }
    try {
      if (this.ws) this.ws.close();
    } catch {
      // Ignore
    }
    this.ws = null;

    if (this.child && !this.exited) {
      await delay(500);
      if (!this.exited) {
        killProcessTree(this.child);
      }
    }
    this.child = null;
  }
}

function ensureHlId(rawUrl) {
  try {
    const u = new URL(rawUrl);
    if (!u.searchParams.has("hl")) u.searchParams.set("hl", "id");
    return u.toString();
  } catch {
    return rawUrl;
  }
}

/**
 * Scrape reviews for a single place using CDP network interception.
 */
async function scrapePlaceReviewsCdp(cdp, place, options = {}) {
  const {
    maxReviews = Infinity,
    maxPages = 500,
    delayMs = 850,
    onPage = null,
  } = options;

  const featureId = place.featureId || (await extractFeatureId(place));
  const placeName = place?.name || "Unknown Place";
  const placeUrl = place?.href || place?.placeUrl || null;
  if (!placeUrl) {
    return { featureId, reviews: [], isLimitedView: false, pages: 0 };
  }

  const collected = [];
  const seenIds = new Set();
  let pages = 0;
  let isLimitedView = false;
  let lastHasNext = null;

  cdp.qvReqIds.clear();
  cdp.onQvPage = (parsed) => {
    pages += 1;
    if (parsed.isLimitedView) isLimitedView = true;
    lastHasNext = Boolean(parsed.nextPageToken);

    for (const r of parsed.reviews) {
      const key = r.reviewId || `${r.reviewerName}|${r.createdAt}|${r.rating}`;
      if (seenIds.has(key)) continue;
      seenIds.add(key);
      collected.push({
        placeName,
        placeUrl,
        featureId,
        ...r,
      });
    }
  };

  try {
    await cdp.send("Page.navigate", { url: ensureHlId(placeUrl) });

    // Wait up to 15s for place tabs to render
    let tabsReady = false;
    for (let w = 0; w < 30; w++) {
      const count = await cdp
        .evaluate(`document.querySelectorAll('[role="tab"]').length`)
        .catch(() => 0);
      if (count >= 2) {
        tabsReady = true;
        break;
      }
      await delay(500);
    }

    if (!tabsReady) {
      await cdp.send("Page.navigate", { url: "about:blank" }).catch(() => {});
      return { featureId, reviews: [], isLimitedView: false, pages: 0 };
    }

    // Allow Maps JS to hydrate before clicking Ulasan tab
    await delay(1500);

    const clickUlasanScript = `(() => {
      const tabs = Array.from(document.querySelectorAll('[role="tab"]'));
      const t = tabs.find(x => /ulasan|review/i.test((x.textContent || "") + " " + (x.getAttribute("aria-label") || "")));
      if (t) { t.click(); return true; }
      return false;
    })()`;

    const clicked = await cdp.evaluate(clickUlasanScript).catch(() => false);
    if (!clicked) {
      await cdp.send("Page.navigate", { url: "about:blank" }).catch(() => {});
      return { featureId, reviews: [], isLimitedView: false, pages: 0 };
    }

    // Wait up to 6s for first qv9Egd page; retry click once at 3s if needed
    let retriedClick = false;
    for (let w = 0; w < 12; w++) {
      await delay(500);
      if (pages > 0) break;
      if (w === 5 && !retriedClick) {
        retriedClick = true;
        await cdp.evaluate(clickUlasanScript).catch(() => false);
      }
    }

    await cdp.flushInFlight();

    if (pages === 0) {
      await cdp.send("Page.navigate", { url: "about:blank" }).catch(() => {});
      return { featureId, reviews: [], isLimitedView: false, pages: 0 };
    }

    if (typeof onPage === "function") {
      onPage({
        page: pages,
        totalForPlace: Math.min(collected.length, maxReviews),
        hasMore: lastHasNext !== false,
      });
    }

    if (isLimitedView) {
      await cdp.send("Page.navigate", { url: "about:blank" }).catch(() => {});
      return {
        featureId,
        reviews: collected.slice(0, maxReviews),
        isLimitedView: true,
        pages,
      };
    }

    let prevPages = pages;
    let staleCount = 0;

    while (
      collected.length < maxReviews &&
      lastHasNext !== false &&
      staleCount < 12 &&
      pages < maxPages
    ) {
      await cdp
        .evaluate(`(() => {
          const scrollers = Array.from(document.querySelectorAll(".m6QErb"))
            .filter(el => el.scrollHeight > el.clientHeight + 20);
          scrollers.forEach(c => { c.scrollTop = c.scrollHeight; });
          return document.querySelectorAll(".jftiEf").length;
        })()`)
        .catch(() => 0);

      await delay(delayMs + Math.floor(Math.random() * 200));
      await cdp.flushInFlight();

      if (pages > prevPages) {
        staleCount = 0;
        prevPages = pages;
        if (typeof onPage === "function") {
          onPage({
            page: pages,
            totalForPlace: Math.min(collected.length, maxReviews),
            hasMore: lastHasNext !== false,
          });
        }
      } else {
        staleCount += 1;
      }
    }

    await delay(300);
    await cdp.flushInFlight();
  } finally {
    cdp.onQvPage = null;
    await cdp.send("Page.navigate", { url: "about:blank" }).catch(() => {});
  }

  return {
    featureId,
    reviews: collected.slice(0, maxReviews),
    isLimitedView,
    pages,
  };
}

function saveCheckpoint(checkpointPath, data) {
  if (!checkpointPath) return;
  const dir = path.dirname(checkpointPath);
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
  const tmp = `${checkpointPath}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(data), "utf8");
  fs.renameSync(tmp, checkpointPath);
}

function deduplicateReviews(reviews) {
  const seen = new Set();
  return reviews.filter((r) => {
    const key = `${r.featureId || r.placeName}::${r.reviewId || `${r.reviewerName}|${r.createdAt}|${r.rating}`}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

/**
 * Scrape all reviews for an array of places using ultra-lite native CDP.
 *
 * @param {Array<Object>} places
 * @param {Object} [options]
 * @returns {Promise<Array<Object>>}
 */
async function scrapeReviews(places, options = {}) {
  const {
    logger = console,
    profileDir = path.join(process.cwd(), ".auth-profile"),
    maxReviews = Infinity,
    maxPages = 500,
    delayMs = 850,
    placeDelayMs = 600,
    checkpointPath = null,
    resume = true,
    allowLimited = false,
    noLogin = false,
    recycleEvery = 12,
  } = options;

  let completedFeatureIds = new Set();
  let allReviews = [];

  if (resume && checkpointPath && fs.existsSync(checkpointPath)) {
    try {
      const cp = JSON.parse(fs.readFileSync(checkpointPath, "utf8"));
      if (Array.isArray(cp.completedFeatureIds)) {
        completedFeatureIds = new Set(cp.completedFeatureIds);
      }
      if (Array.isArray(cp.reviews)) {
        allReviews = cp.reviews;
      }
      logger.info(
        `Resuming from checkpoint: ${completedFeatureIds.size} places done, ${allReviews.length} reviews loaded.`
      );
    } catch {
      logger.warn("Checkpoint file unreadable; starting fresh.");
    }
  }

  let cdp = new CdpBrowser(profileDir);
  let activeCdp = cdp;

  const onSigint = async () => {
    if (activeCdp) await activeCdp.close().catch(() => {});
    process.exit(130);
  };
  process.once("SIGINT", onSigint);

  let retriedLogin = false;
  let processedSinceRecycle = 0;

  try {
    await cdp.launch();

    for (let i = 0; i < places.length; i++) {
      const place = places[i];
      const placeName = place?.name || `Place #${i + 1}`;
      const featureId = await extractFeatureId(place);

      if (!featureId && !(place?.href || place?.placeUrl)) {
        logger.warn(`  [${i + 1}/${places.length}] Skipping "${placeName}" — no URL`);
        continue;
      }

      if (featureId && completedFeatureIds.has(featureId)) {
        logger.dim(
          `  [${i + 1}/${places.length}] "${placeName}" — already in checkpoint, skipping`
        );
        continue;
      }

      logger.info(`  [${i + 1}/${places.length}] "${placeName}"`);

      try {
        const res = await scrapePlaceReviewsCdp(
          cdp,
          { ...place, featureId },
          {
            maxReviews,
            maxPages,
            delayMs,
            onPage: ({ page, totalForPlace, hasMore }) => {
              if (page === 1 || page % 5 === 0 || !hasMore) {
                logger.dim(`    ↳ page ${page}: ${totalForPlace} reviews`);
              }
            },
          }
        );

        if (res.isLimitedView && !allowLimited) {
          if (!noLogin && !retriedLogin) {
            retriedLogin = true;
            logger.warn(
              "Google Maps returned Limited View (5-review cap). Opening sign-in window..."
            );
            await cdp.close();
            await interactiveGoogleLogin({
              cwd: process.cwd(),
              profileDir,
              logger,
            });
            cdp = new CdpBrowser(profileDir);
            activeCdp = cdp;
            await cdp.launch();
            i -= 1;
            continue;
          }

          if (checkpointPath) {
            saveCheckpoint(checkpointPath, {
              updatedAt: new Date().toISOString(),
              completedFeatureIds: Array.from(completedFeatureIds),
              reviews: allReviews,
            });
          }
          logger.warn(
            `Google Maps returned Limited View at "${placeName}". Progress saved (${completedFeatureIds.size} places, ${allReviews.length} reviews).`
          );
          break;
        }

        allReviews.push(...res.reviews);
        if (featureId) completedFeatureIds.add(featureId);
        processedSinceRecycle += 1;

        logger.info(
          `    ↳ ${res.reviews.length} reviews extracted (${res.pages} page${res.pages === 1 ? "" : "s"}${res.isLimitedView ? ", limited view" : ""})`
        );

        if (checkpointPath) {
          saveCheckpoint(checkpointPath, {
            updatedAt: new Date().toISOString(),
            completedFeatureIds: Array.from(completedFeatureIds),
            reviews: allReviews,
          });
        }

        // Recycle Chrome periodically or after a large place to keep RAM low
        if (
          i < places.length - 1 &&
          (processedSinceRecycle >= recycleEvery || res.reviews.length >= 500)
        ) {
          processedSinceRecycle = 0;
          await cdp.close();
          cdp = new CdpBrowser(profileDir);
          activeCdp = cdp;
          await cdp.launch();
        }
      } catch (err) {
        logger.warn(`  ⚠ Failed for "${placeName}": ${err.message}`);
        // Relaunch CDP browser if it crashed or disconnected
        if (!cdp.ws || cdp.ws.readyState !== WebSocket.OPEN) {
          await cdp.close().catch(() => {});
          cdp = new CdpBrowser(profileDir);
          activeCdp = cdp;
          await cdp.launch();
        }
      }

      if (i < places.length - 1) {
        await delay(placeDelayMs + Math.floor(Math.random() * 250));
      }
    }
  } finally {
    process.removeListener("SIGINT", onSigint);
    await cdp.close().catch(() => {});
  }

  return deduplicateReviews(allReviews);
}

module.exports = {
  extractFeatureId,
  fetchSessionContext,
  parseQv9EgdResponse,
  fetchReviewPage,
  scrapeReviews,
};
