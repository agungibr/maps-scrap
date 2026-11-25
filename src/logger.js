/**
 * @file logger.js
 * @description Simple coloured console logger.
 */

const RESET  = "\x1b[0m";
const BOLD   = "\x1b[1m";
const GREEN  = "\x1b[32m";
const YELLOW = "\x1b[33m";
const RED    = "\x1b[31m";
const CYAN   = "\x1b[36m";
const DIM    = "\x1b[2m";

/** @param {string} msg */
const info  = (msg) => console.log(`${CYAN}ℹ${RESET}  ${msg}`);
/** @param {string} msg */
const success= (msg) => console.log(`${GREEN}${BOLD}✓${RESET}  ${msg}`);
/** @param {string} msg */
const warn  = (msg) => console.warn(`${YELLOW}⚠${RESET}  ${msg}`);
/** @param {string} msg */
const error = (msg) => console.error(`${RED}✖${RESET}  ${msg}`);
/** @param {string} msg */
const dim   = (msg) => console.log(`${DIM}${msg}${RESET}`);

/**
 * Print a formatted summary table of scraped results.
 *
 * @param {Array<Object>} results
 */
function printSummary(results) {
  console.log("\n" + "─".repeat(60));
  console.log(`${BOLD}  SCRAPING SUMMARY${RESET}`);
  console.log("─".repeat(60));

  if (!results.length) {
    warn("No results found.");
    return;
  }

  results.forEach((r, i) => {
    console.log(
      `${DIM}${String(i + 1).padStart(3)}.${RESET} ` +
        `${BOLD}${r.name || "—"}${RESET}`
    );
    if (r.rating)      console.log(`      ⭐ Rating  : ${r.rating} (${r.reviewCount || "?"} reviews)`);
    if (r.category)    console.log(`      🏷  Category: ${r.category}`);
    if (r.fullAddress || r.address)
                       console.log(`      📍 Address : ${r.fullAddress || r.address}`);
    if (r.phone)       console.log(`      📞 Phone   : ${r.phone}`);
    if (r.website)     console.log(`      🌐 Website : ${r.website}`);
    if (r.hours)       console.log(`      🕐 Hours   : ${r.hours}`);
    console.log();
  });

  console.log("─".repeat(60));
  success(`Total: ${results.length} places found.`);
  console.log("─".repeat(60) + "\n");
}

module.exports = { info, success, warn, error, dim, printSummary };
