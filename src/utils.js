/**
 * @file utils.js
 * @description Utility helpers shared across the scraper.
 */

/**
 * Build a Google Maps search URL for a keyword + location query.
 *
 * @param {string} keyword  - What to search for, e.g. "foto studio"
 * @param {string} location - Where to search,  e.g. "Banyumas"
 * @returns {string}         - Full Google Maps URL
 */
function buildSearchUrl(keyword, location) {
  const q = encodeURIComponent(`${keyword} ${location}`);
  return `https://www.google.com/maps/search/${q}`;
}

/**
 * Sanitise a filename string by replacing characters that are
 * illegal on Windows / macOS / Linux file-systems.
 *
 * @param {string} name - Raw name
 * @returns {string}     - Safe filename fragment
 */
function sanitiseFilename(name) {
  return name.replace(/[<>:"/\\|?*\s]+/g, "_").toLowerCase();
}

/**
 * Return a human-readable ISO-8601 timestamp suitable for filenames.
 * Example output: "2024-05-10T14-30-00"
 *
 * @returns {string}
 */
function timestamp() {
  return new Date()
    .toISOString()
    .replace(/\.\d{3}Z$/, "")
    .replace(/:/g, "-");
}

/**
 * Deduplicate an array of place objects by their `name` field.
 *
 * @param {Array<Object>} places
 * @returns {Array<Object>}
 */
function deduplicate(places) {
  const seen = new Set();
  return places.filter((p) => {
    if (!p.name || seen.has(p.name)) return false;
    seen.add(p.name);
    return true;
  });
}

module.exports = { buildSearchUrl, sanitiseFilename, timestamp, deduplicate };
