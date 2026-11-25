/**
 * @file scraper.js
 * @description Core Puppeteer scraper for Google Maps.
 *              Searches for a keyword in a given location and
 *              extracts ALL business listings from the sidebar.
 */

const puppeteer = require("puppeteer");
const { buildSearchUrl } = require("./utils");

/**
 * Scroll the Google Maps results panel until no new items appear.
 *
 * @param {import('puppeteer').Page} page        - Active Puppeteer page
 * @param {string}                   panelSel    - CSS selector for the results panel
 * @param {number}                   [timeout=30000] - Max ms to wait for new items
 * @returns {Promise<void>}
 */
async function autoScroll(page, panelSel, timeout = 30_000) {
  const deadline = Date.now() + timeout;

  let previousCount = 0;

  while (Date.now() < deadline) {
    // Scroll the panel to the bottom
    await page.evaluate((sel) => {
      const panel = document.querySelector(sel);
      if (panel) panel.scrollTop = panel.scrollHeight;
    }, panelSel);

    await new Promise((r) => setTimeout(r, 1500));

    // Count current result items
    const count = await page.evaluate((sel) => {
      const panel = document.querySelector(sel);
      if (!panel) return 0;
      return panel.querySelectorAll('[role="article"]').length;
    }, panelSel);

    if (count === previousCount) break; // No new items loaded → done
    previousCount = count;
  }
}

/**
 * Extract all listing data visible in the results panel.
 *
 * @param {import('puppeteer').Page} page - Active Puppeteer page
 * @returns {Promise<Array<Object>>}       - Array of raw place objects
 */
async function extractListings(page) {
  return page.evaluate(() => {
    const articles = Array.from(document.querySelectorAll('[role="article"]'));

    return articles.map((el) => {
      const name =
        el.querySelector(".fontHeadlineSmall")?.textContent?.trim() ||
        el.querySelector("h3")?.textContent?.trim() ||
        null;

      const rating =
        el.querySelector(".MW4etd")?.textContent?.trim() || null;

      const reviewCount =
        el.querySelector(".UY7F9")?.textContent?.replace(/[()]/g, "").trim() ||
        null;

      const category =
        el.querySelector(".W4Efsd span:first-child")?.textContent?.trim() ||
        null;

      const address =
        el.querySelector(".W4Efsd:last-of-type span:last-child")
          ?.textContent?.trim() || null;

      const phone =
        [...el.querySelectorAll(".W4Efsd span")].find((s) =>
          /^\+?[\d\s\-().]{7,}$/.test(s.textContent.trim())
        )?.textContent?.trim() || null;

      // Extract href from the anchor that wraps the article
      const href =
        el.closest("a")?.href ||
        el.querySelector("a")?.href ||
        null;

      return { name, rating, reviewCount, category, address, phone, href };
    });
  });
}

/**
 * Click each listing to open its detail panel and enrich the data
 * with phone number, website, and full address.
 *
 * @param {import('puppeteer').Page} page     - Active Puppeteer page
 * @param {Array<Object>}            listings - Listings array to enrich in-place
 * @returns {Promise<Array<Object>>}
 */
async function enrichListings(page, listings) {
  const enriched = [];

  for (let i = 0; i < listings.length; i++) {
    const item = listings[i];

    try {
      // Click the i-th article card
      await page.evaluate((idx) => {
        const cards = document.querySelectorAll('[role="article"]');
        if (cards[idx]) cards[idx].click();
      }, i);

      // Wait for detail panel
      await page
        .waitForSelector('[data-section-id="ap"] button', { timeout: 6000 })
        .catch(() => {});

      await new Promise((r) => setTimeout(r, 1200));

      const detail = await page.evaluate(() => {
        const getText = (sel) =>
          document.querySelector(sel)?.textContent?.trim() || null;

        // Phone — look for a button with aria-label containing "Phone"
        const phoneBtn = [
          ...document.querySelectorAll("button[aria-label]"),
        ].find((b) => b.getAttribute("aria-label")?.toLowerCase().includes("phone"));

        const phone =
          phoneBtn
            ?.getAttribute("aria-label")
            ?.replace(/^phone:\s*/i, "")
            ?.trim() || null;

        // Website
        const websiteBtn = [
          ...document.querySelectorAll("a[aria-label]"),
        ].find((a) => a.getAttribute("aria-label")?.toLowerCase().includes("website"));
        const website = websiteBtn?.href || null;

        // Full address
        const addressBtn = [
          ...document.querySelectorAll("button[aria-label]"),
        ].find((b) =>
          b.getAttribute("aria-label")?.toLowerCase().includes("address")
        );
        const fullAddress =
          addressBtn
            ?.getAttribute("aria-label")
            ?.replace(/^address:\s*/i, "")
            ?.trim() || null;

        // Open / hours status
        const hours = getText(".o0Svhf") || getText('[jsaction*="pane.openhours"]');

        // Plus code or place URL
        const placeUrl = window.location.href;

        return { phone, website, fullAddress, hours, placeUrl };
      });

      enriched.push({ ...item, ...detail });

      // Navigate back to the list
      const backBtn = await page.$('button[aria-label="Back"]');
      if (backBtn) await backBtn.click();
      await new Promise((r) => setTimeout(r, 800));
    } catch (err) {
      console.warn(`  ⚠  Could not enrich listing #${i + 1}: ${err.message}`);
      enriched.push(item);
    }
  }

  return enriched;
}

/**
 * Main scrape function.
 *
 * @param {Object} options
 * @param {string} options.keyword   - Search keyword (e.g. "foto studio")
 * @param {string} options.location  - Location string  (e.g. "Banyumas")
 * @param {boolean} [options.headless=true] - Run browser headlessly
 * @param {boolean} [options.enrich=true]   - Click each card to get extra details
 * @returns {Promise<Array<Object>>}         - Array of place objects
 */
async function scrape({ keyword, location, headless = true, enrich = true }) {
  const url = buildSearchUrl(keyword, location);
  console.log(`\n🔍  Searching: "${keyword}" in "${location}"`);
  console.log(`🌐  URL: ${url}\n`);

  const browser = await puppeteer.launch({
    headless,
    args: [
      "--no-sandbox",
      "--disable-setuid-sandbox",
      "--disable-blink-features=AutomationControlled",
      "--lang=id-ID",          // request Indonesian locale
    ],
    defaultViewport: { width: 1366, height: 768 },
  });

  const page = await browser.newPage();

  // Mimic a real browser
  await page.setUserAgent(
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) " +
      "AppleWebKit/537.36 (KHTML, like Gecko) " +
      "Chrome/124.0.0.0 Safari/537.36"
  );

  await page.setExtraHTTPHeaders({ "accept-language": "id-ID,id;q=0.9,en;q=0.8" });

  try {
    await page.goto(url, { waitUntil: "networkidle2", timeout: 60_000 });

    // Dismiss the cookie / consent banner if present
    const consentBtn = await page
      .$('button[aria-label*="Accept"], form:has(button[jsname="higCR"]) button')
      .catch(() => null);
    if (consentBtn) {
      await consentBtn.click();
      await new Promise((r) => setTimeout(r, 1000));
    }

    // Panel selector — the scrollable list container on the left
    const PANEL_SEL = '[role="feed"]';

    // Wait for first results
    await page.waitForSelector(PANEL_SEL, { timeout: 30_000 });

    console.log("⏳  Scrolling through all results...");
    await autoScroll(page, PANEL_SEL);

    console.log("📋  Extracting listings...");
    let listings = await extractListings(page);
    console.log(`✅  Found ${listings.length} listings.\n`);

    if (enrich && listings.length > 0) {
      console.log("🔎  Enriching each listing with detail data...");
      listings = await enrichListings(page, listings);
    }

    return listings.filter((l) => l.name); // remove empties
  } finally {
    await browser.close();
  }
}

module.exports = { scrape };
