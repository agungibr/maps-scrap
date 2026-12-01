/**
 * @file exporter.js
 * @description Exports scraped data to JSON and CSV formats.
 */

const fs   = require("fs");
const path = require("path");
const { timestamp, sanitiseFilename } = require("./utils");

/**
 * Ensure a directory exists, creating it recursively if needed.
 *
 * @param {string} dir - Absolute or relative directory path
 */
function ensureDir(dir) {
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
}

/**
 * Escape a single CSV cell value.
 *
 * @param {any} value
 * @returns {string}
 */
function csvCell(value) {
  if (value === null || value === undefined) return "";
  const str = String(value);
  if (
    str.includes(",") ||
    str.includes('"') ||
    str.includes("\n") ||
    str.includes("\r")
  ) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

/**
 * Convert an array of objects to a CSV string.
 *
 * @param {Array<Object>} rows - Data rows
 * @returns {string}            - CSV content
 */
function toCSV(rows) {
  if (!rows.length) return "";

  const headers = Object.keys(rows[0]);
  const headerLine = headers.map(csvCell).join(",");
  const dataLines = rows.map((row) =>
    headers.map((h) => csvCell(row[h])).join(",")
  );

  return [headerLine, ...dataLines].join("\n");
}

/**
 * Save scraped place results to both JSON and CSV inside the `output/` directory.
 *
 * @param {Array<Object>} data     - Scraped place objects
 * @param {string}        keyword  - Search keyword (used in filenames)
 * @param {string}        location - Search location (used in filenames)
 * @returns {{ jsonPath: string, csvPath: string }} - Saved file paths
 */
function exportResults(data, keyword, location) {
  const outDir = path.resolve(__dirname, "..", "output");
  ensureDir(outDir);

  const ts   = timestamp();
  const slug = sanitiseFilename(`${keyword}_${location}`);
  const base = `${slug}_${ts}`;

  const jsonPath = path.join(outDir, `${base}.json`);
  const csvPath  = path.join(outDir, `${base}.csv`);

  fs.writeFileSync(jsonPath, JSON.stringify(data, null, 2), "utf8");
  fs.writeFileSync(csvPath, toCSV(data), "utf8");

  return { jsonPath, csvPath };
}

/**
 * Save scraped reviews to both JSON and CSV inside the `output/reviews/` sub-directory.
 *
 * File naming: `reviews_<slug>_<timestamp>.json / .csv`
 *
 * @param {Array<Object>} reviews  - Flat array of review objects
 * @param {string}        keyword  - Search keyword (used in filenames)
 * @param {string}        location - Search location (used in filenames)
 * @returns {{ jsonPath: string, csvPath: string }} - Saved file paths
 */
function exportReviews(reviews, keyword, location) {
  const outDir = path.resolve(__dirname, "..", "output", "reviews");
  ensureDir(outDir);

  const ts   = timestamp();
  const slug = sanitiseFilename(`${keyword}_${location}`);
  const base = `reviews_${slug}_${ts}`;

  const jsonPath = path.join(outDir, `${base}.json`);
  const csvPath  = path.join(outDir, `${base}.csv`);

  fs.writeFileSync(jsonPath, JSON.stringify(reviews, null, 2), "utf8");
  fs.writeFileSync(csvPath, toCSV(reviews), "utf8");

  return { jsonPath, csvPath };
}

module.exports = { exportResults, exportReviews };
