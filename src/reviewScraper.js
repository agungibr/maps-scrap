/**
 * @file reviewScraper.js
 * @description Scrapes ALL reviews for each place found on Google Maps.
 *
 * Strategy:
 *  1. Navigate to each place's URL (placeUrl from enrichment, or href).
 *  2. Click the "Reviews" tab to open the reviews panel.
 *  3. Sort by "Newest" so we don't miss paginated reviews.
 *  4. Auto-scroll the reviews panel until no new review cards appear.
 *  5. Extract every review: author, rating, date, text, owner reply.
 *  6. Return a flat array where each row is tied to its place via placeName / placeUrl.
 */

const puppeteer = require("puppeteer");

// ── helpers ───────────────────────────────────────────────────────────────────

/**
 * Scroll a panel element until its child count stops growing.
 *
 * @param {import('puppeteer').Page} page
 * @param {string} panelSel   - CSS selector for the scrollable container
 * @param {string} itemSel    - CSS selector for individual items inside the panel
 * @param {number} [maxWait=60000] - Hard timeout in ms
 */
async function scrollUntilDone(page, panelSel, itemSel, maxWait = 60_000) {
  const deadline = Date.now() + maxWait;
  let previous = 0;

  while (Date.now() < deadline) {
    await page.evaluate((sel) => {
      const el = document.querySelector(sel);
      if (el) el.scrollTop = el.scrollHeight;
    }, panelSel);

    await new Promise((r) => setTimeout(r, 1800));

    const count = await page.evaluate(
      (panel, item) =>
        document.querySelector(panel)?.querySelectorAll(item).length ?? 0,
      panelSel,
      itemSel
    );

    if (count === previous) break;
    previous = count;
  }
}

/**
 * Expand all "More" / "Selengkapnya" buttons in the review panel so full
 * review text is captured.
 *
 * @param {import('puppeteer').Page} page
 */
async function expandReviewTexts(page) {
  await page.evaluate(() => {
    document
      .querySelectorAll('button[aria-label="See more"], button.w8nwRe, button[jsaction*="pane.review.expandReview"]')
      .forEach((btn) => btn.click());
  });
  await new Promise((r) => setTimeout(r, 600));
}

/**
 * Extract all visible review cards from the page.
 *
 * @param {import('puppeteer').Page} page
 * @param {string} placeName  - Place name (denormalised into every review row)
 * @param {string} placeUrl   - Place URL  (denormalised into every review row)
 * @returns {Promise<Array<Object>>}
 */
async function extractReviews(page, placeName, placeUrl) {
  return page.evaluate(
    (pName, pUrl) => {
      // Google Maps uses [data-review-id] or class "jftiEf" for review cards
      const cards = Array.from(
        document.querySelectorAll(
          '[data-review-id], .jftiEf, [jsaction*="mouseover:pane.review"]'
        )
      );

      return cards.map((card) => {
        // ── Reviewer ────────────────────────────────────────────────────────
        const reviewerName =
          card.querySelector(".d4r55")?.textContent?.trim() ||
          card.querySelector(".X43Kjb")?.textContent?.trim() ||
          card.querySelector("[class*='reviewer'] span")?.textContent?.trim() ||
          null;

        const reviewerProfileUrl =
          card.querySelector("a[href*='contrib']")?.href || null;

        const reviewerReviewCount =
          card.querySelector(".RfnDt span:last-child")?.textContent?.trim() ||
          null;

        // ── Rating ──────────────────────────────────────────────────────────
        const ratingEl = card.querySelector("[aria-label*='star'], [aria-label*='bintang']");
        const ratingRaw = ratingEl?.getAttribute("aria-label") || null;
        // Extract numeric part, e.g. "4 stars" → "4"
        const rating = ratingRaw?.match(/[\d.]+/)?.[0] ?? null;

        // ── Date ────────────────────────────────────────────────────────────
        const relativeDate =
          card.querySelector(".rsqaWe")?.textContent?.trim() ||
          card.querySelector(".dehysf")?.textContent?.trim() ||
          null;

        // ── Review text ──────────────────────────────────────────────────────
        // Try span.wiI7pd (full text after "More" is clicked) first
        const reviewText =
          card.querySelector(".wiI7pd")?.textContent?.trim() ||
          card.querySelector(".MyEned span")?.textContent?.trim() ||
          card.querySelector("[jsaction*='review'] span")?.textContent?.trim() ||
          null;

        // ── Photos attached to review ────────────────────────────────────────
        const photoCount =
          card.querySelectorAll("button[jsaction*='photo']").length || 0;

        // ── Owner reply ──────────────────────────────────────────────────────
        const ownerReplyEl = card.querySelector(".CDe7pd");
        const ownerReply = ownerReplyEl?.textContent?.trim() || null;

        const ownerReplyDate =
          ownerReplyEl
            ?.closest("[data-reply-date], .GNtFK")
            ?.querySelector(".rsqaWe, .dehysf")
            ?.textContent?.trim() || null;

        // ── Visited period (sometimes shown) ────────────────────────────────
        const visitedPeriod =
          card.querySelector(".DU9Pgb")?.textContent?.trim() || null;

        // ── Review ID (for deduplication) ───────────────────────────────────
        const reviewId =
          card.getAttribute("data-review-id") ||
          card.getAttribute("data-hveid") ||
          null;

        return {
          placeName: pName,
          placeUrl: pUrl,
          reviewId,
          reviewerName,
          reviewerProfileUrl,
          reviewerReviewCount,
          rating,
          relativeDate,
          reviewText,
          photoCount,
          visitedPeriod,
          ownerReply,
          ownerReplyDate,
        };
      });
    },
    placeName,
    placeUrl
  );
}

// ── main export ───────────────────────────────────────────────────────────────

/**
 * Scrape ALL reviews for every place in the provided list.
 *
 * Re-uses a single browser session and opens each place URL directly.
 * Sorts reviews by "Newest" to ensure full coverage.
 *
 * @param {Array<{ name: string, placeUrl?: string, href?: string }>} places
 * @param {{ headless?: boolean, logger?: object }} [opts]
 * @returns {Promise<Array<Object>>} - Flat array of review objects
 */
async function scrapeReviews(places, { headless = true, logger = console } = {}) {
  const allReviews = [];

  const browser = await puppeteer.launch({
    headless,
    args: [
      "--no-sandbox",
      "--disable-setuid-sandbox",
      "--disable-blink-features=AutomationControlled",
      "--lang=id-ID",
    ],
    defaultViewport: { width: 1366, height: 900 },
  });

  const page = await browser.newPage();

  await page.setUserAgent(
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) " +
      "AppleWebKit/537.36 (KHTML, like Gecko) " +
      "Chrome/124.0.0.0 Safari/537.36"
  );
  await page.setExtraHTTPHeaders({ "accept-language": "id-ID,id;q=0.9,en;q=0.8" });

  for (let i = 0; i < places.length; i++) {
    const place = places[i];
    const placeUrl = place.placeUrl || place.href;
    const placeName = place.name || `Place #${i + 1}`;

    if (!placeUrl) {
      logger.warn(`  ⚠  Skipping "${placeName}" — no URL available`);
      continue;
    }

    logger.info(
      `  [${i + 1}/${places.length}] Scraping reviews for: ${placeName}`
    );

    try {
      await page.goto(placeUrl, { waitUntil: "networkidle2", timeout: 60_000 });
      await new Promise((r) => setTimeout(r, 1500));

      // ── Open the Reviews tab ─────────────────────────────────────────────
      const reviewTabClicked = await page.evaluate(() => {
        // Try buttons with aria-label containing "review" or tab index
        const tabs = [...document.querySelectorAll("button[aria-label], [role='tab']")];
        const reviewTab = tabs.find(
          (t) =>
            t.getAttribute("aria-label")?.toLowerCase().includes("review") ||
            t.textContent?.toLowerCase().includes("review") ||
            t.textContent?.toLowerCase().includes("ulasan")
        );
        if (reviewTab) { reviewTab.click(); return true; }
        return false;
      });

      if (!reviewTabClicked) {
        logger.warn(`    ↳ Could not find Reviews tab for "${placeName}"`);
        continue;
      }

      await new Promise((r) => setTimeout(r, 1500));

      // ── Sort by Newest ───────────────────────────────────────────────────
      await page.evaluate(() => {
        // Find the sort dropdown button
        const sortBtns = [...document.querySelectorAll("button[aria-label], [data-value]")];
        const sortBtn = sortBtns.find(
          (b) =>
            b.getAttribute("aria-label")?.toLowerCase().includes("sort") ||
            b.getAttribute("data-value") === "newestFirst"
        );
        if (sortBtn) sortBtn.click();
      });

      await new Promise((r) => setTimeout(r, 800));

      // Click "Newest" option in the dropdown
      await page.evaluate(() => {
        const options = [...document.querySelectorAll("[role='menuitemradio'], [role='option'], li[data-index]")];
        const newest = options.find(
          (o) =>
            o.textContent?.toLowerCase().includes("newest") ||
            o.textContent?.toLowerCase().includes("terbaru")
        );
        if (newest) newest.click();
      });

      await new Promise((r) => setTimeout(r, 1200));

      // ── Auto-scroll reviews panel ────────────────────────────────────────
      // The reviews panel selector: a scrollable div inside the detail pane
      const REVIEW_PANEL = 'div[jsaction*="pane.review"], [role="main"] .m6QErb[aria-label], [data-tab-index="1"] .m6QErb';
      const REVIEW_ITEM  = '[data-review-id], .jftiEf';

      await scrollUntilDone(page, REVIEW_PANEL, REVIEW_ITEM, 90_000);

      // ── Expand all truncated texts ───────────────────────────────────────
      await expandReviewTexts(page);

      // ── Extract ──────────────────────────────────────────────────────────
      const reviews = await extractReviews(page, placeName, placeUrl);

      // Deduplicate by reviewId within this place
      const seen = new Set();
      const unique = reviews.filter((r) => {
        const key = r.reviewId || `${r.reviewerName}|${r.relativeDate}`;
        if (seen.has(key)) return false;
        seen.add(key);
        return true;
      });

      logger.info(`    ↳ ${unique.length} reviews collected`);
      allReviews.push(...unique);
    } catch (err) {
      logger.warn(
        `  ⚠  Failed scraping reviews for "${placeName}": ${err.message}`
      );
    }
  }

  await browser.close();
  return allReviews;
}

module.exports = { scrapeReviews };
