#!/usr/bin/env node
/**
 * @file index.js
 * @description CLI entry-point for the Google Maps scraper.
 *
 * Usage:
 *   node index.js [keyword] [location] [--headful] [--no-enrich] [--no-reviews]
 *
 * Defaults:
 *   keyword  = "foto studio"
 *   location = "Banyumas"
 *
 * Examples:
 *   node index.js
 *   node index.js "foto studio" "Purwokerto"
 *   node index.js "foto studio" "Banyumas" --headful
 *   node index.js "cafe" "Banyumas" --no-enrich
 *   node index.js "foto studio" "Banyumas" --no-reviews
 */

const { scrape }                  = require("./src/scraper");
const { scrapeReviews }           = require("./src/reviewScraper");
const { exportResults,
        exportReviews }           = require("./src/exporter");
const { deduplicate }             = require("./src/utils");
const logger                      = require("./src/logger");

// ── CLI argument parsing ──────────────────────────────────────────────────────
const args       = process.argv.slice(2);

const keyword    = args.find((a) => !a.startsWith("--")) || "foto studio";
const location   = args.filter((a) => !a.startsWith("--"))[1] || "Banyumas";
const headless   = !args.includes("--headful");
const enrich     = !args.includes("--no-enrich");
const doReviews  = !args.includes("--no-reviews");
// ─────────────────────────────────────────────────────────────────────────────

(async () => {
  logger.info(`Google Maps Scraper — maps-scrap`);
  logger.dim(`Keyword    : ${keyword}`);
  logger.dim(`Location   : ${location}`);
  logger.dim(`Headless   : ${headless}`);
  logger.dim(`Enrich     : ${enrich}`);
  logger.dim(`Scrape reviews: ${doReviews}`);
  console.log();

  // ── Step 1: Scrape places ─────────────────────────────────────────────────
  let results;

  try {
    results = await scrape({ keyword, location, headless, enrich });
  } catch (err) {
    logger.error(`Scraping failed: ${err.message}`);
    process.exit(1);
  }

  // De-duplicate by name
  const unique = deduplicate(results);

  if (unique.length < results.length) {
    logger.warn(
      `Removed ${results.length - unique.length} duplicate(s). ` +
        `Kept ${unique.length} unique results.`
    );
  }

  // Print summary table
  logger.printSummary(unique);

  // Export places
  const { jsonPath, csvPath } = exportResults(unique, keyword, location);
  logger.success(`Places JSON → ${jsonPath}`);
  logger.success(`Places CSV  → ${csvPath}`);

  // ── Step 2: Scrape reviews ────────────────────────────────────────────────
  if (doReviews && unique.length > 0) {
    console.log();
    logger.info(`📝  Scraping ALL reviews for ${unique.length} place(s)…`);
    logger.dim(`   This may take several minutes depending on review count.`);
    console.log();

    let reviews = [];

    try {
      reviews = await scrapeReviews(unique, { headless, logger });
    } catch (err) {
      logger.error(`Review scraping failed: ${err.message}`);
    }

    if (reviews.length > 0) {
      const { jsonPath: rJson, csvPath: rCsv } = exportReviews(
        reviews,
        keyword,
        location
      );
      console.log();
      logger.success(`Reviews JSON → ${rJson}`);
      logger.success(`Reviews CSV  → ${rCsv}`);
      logger.success(`Total reviews collected: ${reviews.length}`);
    } else {
      logger.warn(`No reviews were collected.`);
    }
  }
})();
