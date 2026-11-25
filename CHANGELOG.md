# Changelog

All notable changes to this project will be documented in this file.

The format follows [Keep a Changelog](https://keepachangelog.com/en/1.0.0/) and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

---

## [1.0.0] – 2024-05-10

### Added
- Initial release of `maps-scrap`
- `src/scraper.js` — Puppeteer-based Google Maps scraper with:
  - Auto-scroll until all results are loaded
  - Card extraction (`name`, `rating`, `reviewCount`, `category`, `address`)
  - Detail-panel enrichment (`phone`, `website`, `fullAddress`, `hours`, `placeUrl`)
- `src/exporter.js` — exports results to timestamped JSON and CSV files
- `src/utils.js` — URL builder, filename sanitizer, timestamp helper, deduplication
- `src/logger.js` — coloured console logger and formatted summary table
- `index.js` — CLI entry-point with positional arguments and `--headful` / `--no-enrich` flags
- `README.md` — full documentation with architecture diagram, usage, data fields, and troubleshooting
- MIT License
- `.gitignore`, `.prettierrc` configuration files
