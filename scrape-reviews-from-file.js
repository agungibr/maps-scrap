#!/usr/bin/env node
/**
 * @file scrape-reviews-from-file.js
 * @description Ultra-lite Google Maps review scraper: reads an existing places JSON file
 *              (auto-picking the largest one in `output/` if omitted) and scrapes ALL reviews
 *              using system Chrome/Edge via native CDP network interception (no Puppeteer).
 *
 * Usage:
 *   node scrape-reviews-from-file.js [<places.json>] [options]
 *   node scrape-reviews-from-file.js --login
 *   node scrape-reviews-from-file.js --check-cookie   (or --check-auth)
 *
 * Options:
 *   --max-reviews <N>      Max reviews per place (default: unlimited)
 *   --limit-places <N>     Only process first N places (for testing)
 *   --delay <ms>           Delay between scrolls in ms (default: 850)
 *   --fresh                Ignore existing checkpoint and start fresh
 *   --allow-limited        Save 5-review previews even if Google enforces Limited View
 *   --no-login             Do not auto-open browser if not signed in
 *   --login                Open one-time Google sign-in window and exit
 *   --headful              Ignored (headless native CDP is used after login)
 */

const fs = require("fs");
const path = require("path");
const { scrapeReviews } = require("./src/reviewScraper");
const { interactiveGoogleLogin } = require("./src/browserLogin");
const { exportReviews } = require("./src/exporter");
const { sanitiseFilename } = require("./src/utils");
const logger = require("./src/logger");

const TEST_PLACE = {
  name: "Vibesroom Foto Studio Purwokerto",
  href: "https://www.google.com/maps/place/Vibesroom+Foto+Studio+Purwokerto/data=!4m7!3m6!1s0x2e655e61f643aec9:0x9f8d5e19db9668d0!8m2!3d-7.4097845!4d109.2394649!16s%2Fg%2F11fkd555kr!19sChIJya5D9mFeZS4R0GiW2xlejZ8?hl=id",
};

function getArgValue(args, flag) {
  const idx = args.indexOf(flag);
  if (idx !== -1 && idx + 1 < args.length) return args[idx + 1];
  const eq = args.find((a) => a.startsWith(`${flag}=`));
  if (eq) return eq.slice(flag.length + 1);
  return null;
}

function getPositionalJson(args) {
  const valueFlags = new Set([
    "--cookie-file",
    "--sort",
    "--max-reviews",
    "--limit-places",
    "--delay",
  ]);
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (valueFlags.has(a)) {
      i++;
      continue;
    }
    if (!a.startsWith("--")) return a;
  }
  return null;
}

/**
 * Find the largest top-level `.json` places file in `<cwd>/output/`.
 *
 * @param {string} cwd
 * @returns {{ filePath: string, totalPlaces: number } | null}
 */
function findDefaultPlacesFile(cwd = process.cwd()) {
  const outputDir = path.join(cwd, "output");
  if (!fs.existsSync(outputDir)) return null;

  const entries = fs.readdirSync(outputDir, { withFileTypes: true });
  let best = null;

  for (const entry of entries) {
    if (!entry.isFile() || !entry.name.toLowerCase().endsWith(".json")) continue;
    const fullPath = path.join(outputDir, entry.name);
    try {
      const data = JSON.parse(fs.readFileSync(fullPath, "utf8"));
      if (!Array.isArray(data) || data.length === 0) continue;
      const mtimeMs = fs.statSync(fullPath).mtimeMs;
      if (
        !best ||
        data.length > best.totalPlaces ||
        (data.length === best.totalPlaces && mtimeMs > best.mtimeMs)
      ) {
        best = { filePath: fullPath, totalPlaces: data.length, mtimeMs };
      }
    } catch {
      // Skip invalid JSON
    }
  }

  return best ? { filePath: best.filePath, totalPlaces: best.totalPlaces } : null;
}

async function runCheckAuth(profileDir) {
  const t0 = Date.now();
  logger.info(`Checking Google Maps access using profile: ${profileDir}`);
  const reviews = await scrapeReviews([TEST_PLACE], {
    logger,
    profileDir,
    maxReviews: 10,
    allowLimited: true,
    noLogin: true,
    resume: false,
  });

  const elapsed = ((Date.now() - t0) / 1000).toFixed(2);
  console.log();
  if (reviews.length >= 10) {
    logger.success(
      `FULL ACCESS! Retrieved ${reviews.length} reviews (> 5-review cap).`
    );
    logger.dim(`Elapsed: ${elapsed}s`);
    process.exit(0);
  } else {
    logger.warn(
      `LIMITED VIEW DETECTED (retrieved ${reviews.length} reviews).`
    );
    logger.dim(`Elapsed: ${elapsed}s`);
    logger.info("Run `node scrape-reviews-from-file.js` to sign in and unlock all reviews.");
    process.exit(2);
  }
}

(async () => {
  const args = process.argv.slice(2);
  const profileDir = path.join(process.cwd(), ".auth-profile");

  if (args.includes("--check-cookie") || args.includes("--check-auth")) {
    await runCheckAuth(profileDir);
    return;
  }

  if (args.includes("--login")) {
    try {
      await interactiveGoogleLogin({
        cwd: process.cwd(),
        profileDir,
        logger,
      });
      logger.success("Ready! Now run: node scrape-reviews-from-file.js");
      process.exit(0);
    } catch (err) {
      logger.error(err.message);
      process.exit(1);
    }
  }

  if (args.includes("--headful")) {
    logger.dim("Note: --headful ignored (uses ultra-lite headless native CDP).");
  }

  let filePath = null;
  const jsonFile = getPositionalJson(args);
  if (jsonFile) {
    filePath = path.resolve(jsonFile);
    if (!fs.existsSync(filePath)) {
      logger.error(`File not found: ${filePath}`);
      process.exit(1);
    }
  } else {
    const detected = findDefaultPlacesFile(process.cwd());
    if (!detected) {
      logger.error(
        "No places JSON file found in output/. Run `node index.js` first or pass <places.json>."
      );
      process.exit(1);
    }
    filePath = detected.filePath;
    logger.info(
      `Auto-selected places file: ${path.basename(filePath)} (${detected.totalPlaces} places)`
    );
  }

  const maxReviewsRaw = getArgValue(args, "--max-reviews");
  const maxReviews = maxReviewsRaw
    ? Math.max(1, parseInt(maxReviewsRaw, 10))
    : Infinity;
  const limitPlacesRaw = getArgValue(args, "--limit-places");
  const limitPlaces = limitPlacesRaw
    ? Math.max(1, parseInt(limitPlacesRaw, 10))
    : null;
  const delayRaw = getArgValue(args, "--delay");
  const delayMs = delayRaw ? Math.max(200, parseInt(delayRaw, 10)) : 850;
  const fresh = args.includes("--fresh");
  const allowLimited = args.includes("--allow-limited");
  const noLogin = args.includes("--no-login");

  if (!fs.existsSync(profileDir) && !allowLimited && !noLogin) {
    logger.warn(
      "Google Maps requires a one-time sign-in to unlock all reviews (currently capped at 5)."
    );
    await interactiveGoogleLogin({
      cwd: process.cwd(),
      profileDir,
      logger,
    });
  }

  let places = JSON.parse(fs.readFileSync(filePath, "utf8"));
  if (limitPlaces) {
    places = places.slice(0, limitPlaces);
  }

  // Derive keyword/location from filename for output & checkpoint names
  const basename = path.basename(filePath, ".json");
  const parts = basename.split("_");
  const tsPart = parts.find((p) => p.includes("T")) || parts[parts.length - 1];
  const tsIdx = parts.indexOf(tsPart);
  const slug = (tsIdx > 0 ? parts.slice(0, tsIdx) : parts).join("_");
  const keyword = slug.split("_").slice(0, 2).join(" ") || "places";
  const location = slug.split("_").slice(2).join(" ") || "banyumas";

  const checkpointPath = path.resolve(
    __dirname,
    "output",
    "reviews",
    `.checkpoint_${sanitiseFilename(slug)}.json`
  );

  logger.info(`Loaded ${places.length} places from: ${path.basename(filePath)}`);
  logger.dim(
    `Mode: Native CDP network-intercept (no Puppeteer) | Scroll delay: ${delayMs}ms | Resume: ${!fresh}`
  );
  console.log();

  const t0 = Date.now();
  let reviews = [];
  try {
    reviews = await scrapeReviews(places, {
      logger,
      profileDir,
      maxReviews,
      delayMs,
      checkpointPath,
      resume: !fresh,
      allowLimited,
      noLogin,
    });
  } catch (err) {
    logger.error(`Review scraping failed: ${err.message}`);
    process.exit(1);
  }

  const elapsed = ((Date.now() - t0) / 1000).toFixed(1);
  const rssMb = (process.memoryUsage().rss / 1024 / 1024).toFixed(1);

  console.log();
  if (reviews.length === 0) {
    logger.warn("No reviews were collected.");
    logger.dim(`Elapsed: ${elapsed}s | Memory (RSS): ${rssMb} MB`);
    process.exit(0);
  }

  const { jsonPath, csvPath } = exportReviews(reviews, keyword, location);
  logger.success(`Reviews JSON -> ${jsonPath}`);
  logger.success(`Reviews CSV  -> ${csvPath}`);
  logger.success(`Total reviews collected: ${reviews.length}`);
  logger.dim(`Elapsed: ${elapsed}s | Memory (RSS): ${rssMb} MB`);
})();
