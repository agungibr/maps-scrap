#!/usr/bin/env node
/**
 * @file index.js
 * @description CLI entry-point for the Google Maps scraper.
 *
 * Usage:
 *   node index.js [keyword] [location] [--headful] [--no-enrich]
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
 */

const { scrape }        = require("./src/scraper");
const { exportResults } = require("./src/exporter");
const { deduplicate }   = require("./src/utils");
const logger            = require("./src/logger");

// ── CLI argument parsing ──────────────────────────────────────────────────────
const args     = process.argv.slice(2);

const keyword  = args.find((a) => !a.startsWith("--")) || "foto studio";
const location = args.filter((a) => !a.startsWith("--"))[1] || "Banyumas";
const headless = !args.includes("--headful");
const enrich   = !args.includes("--no-enrich");
// ─────────────────────────────────────────────────────────────────────────────

(async () => {
  logger.info(`Google Maps Scraper — maps-scrap`);
  logger.dim(`Keyword : ${keyword}`);
  logger.dim(`Location: ${location}`);
  logger.dim(`Headless: ${headless}`);
  logger.dim(`Enrich  : ${enrich}`);
  console.log();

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

  // Export to files
  const { jsonPath, csvPath } = exportResults(unique, keyword, location);
  logger.success(`JSON saved → ${jsonPath}`);
  logger.success(`CSV  saved → ${csvPath}`);
})();
