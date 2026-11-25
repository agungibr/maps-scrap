# 🗺️ maps-scrap

> **Automated Google Maps scraper** — extracts all photo studio listings in Banyumas using Puppeteer.

[![Node.js](https://img.shields.io/badge/Node.js-%3E%3D18-brightgreen)](https://nodejs.org)
[![Puppeteer](https://img.shields.io/badge/Puppeteer-22.x-blue)](https://pptr.dev)
[![License: MIT](https://img.shields.io/badge/License-MIT-yellow)](LICENSE)

---

## 📋 Table of Contents

- [Features](#-features)
- [Architecture](#-architecture)
- [Prerequisites](#-prerequisites)
- [Installation](#-installation)
- [Usage](#-usage)
- [Output](#-output)
- [Data Fields](#-data-fields)
- [Configuration](#-configuration)
- [Project Structure](#-project-structure)
- [How It Works](#-how-it-works)
- [Troubleshooting](#-troubleshooting)
- [Contributing](#-contributing)
- [License](#-license)

---

## ✨ Features

| Feature | Detail |
|---|---|
| **Full list extraction** | Auto-scrolls the Maps panel until all results are loaded |
| **Deep enrichment** | Clicks each card to capture phone, website, full address & hours |
| **Dual export** | Saves results as both **JSON** and **CSV** |
| **Deduplication** | Removes duplicate listings by name automatically |
| **Configurable** | Keyword, location, headless mode, and enrichment all via CLI flags |
| **Stealth headers** | Sets real browser UA and language headers to avoid bot detection |

---

## 🏗️ Architecture

```
maps-scrap/
├── index.js            ← CLI entry-point (arg parsing, orchestration)
├── src/
│   ├── scraper.js      ← Core Puppeteer logic (scroll, extract, enrich)
│   ├── reviewScraper.js← Scrapes ALL reviews per place
│   ├── exporter.js     ← JSON + CSV writer (places + reviews)
│   ├── utils.js        ← URL builder, filename helpers, dedup
│   └── logger.js       ← Coloured console output & summary table
└── output/             ← Generated data files (git-ignored)
    └── reviews/        ← Review output files
```

```mermaid
flowchart TD
    A([CLI: index.js]) --> B[Build Search URL]
    B --> C[Launch Puppeteer Browser]
    C --> D[Navigate to Google Maps]
    D --> E[Auto-scroll results panel]
    E --> F[Extract all listing cards]
    F --> G{--no-enrich?}
    G -- No --> H[Click each card → extract details]
    G -- Yes --> I[Skip detail clicks]
    H --> J[Deduplicate results]
    I --> J
    J --> K[Print summary table]
    K --> L[Export Places JSON]
    K --> M[Export Places CSV]
    J --> N{--no-reviews?}
    N -- No --> O[Open each place URL]
    O --> P[Click Reviews tab]
    P --> Q["Sort by Newest"]
    Q --> R[Auto-scroll reviews panel]
    R --> S[Expand truncated texts]
    S --> T[Extract all review cards]
    T --> U[Export Reviews JSON]
    T --> V[Export Reviews CSV]
    N -- Yes --> W([Done])
```

---

## ⚙️ Prerequisites

- **Node.js** ≥ 18 (bundled Chromium is downloaded automatically by Puppeteer)
- **Git** (for cloning)
- An active internet connection

---

## 📦 Installation

```bash
# Clone the repository
git clone https://github.com/agungibr/maps-scrap.git
cd maps-scrap

# Install dependencies (this also downloads Chromium ~170 MB)
npm install
```

> **Note:** Puppeteer downloads a pinned Chromium build on first install. This may take a few minutes depending on your connection speed.

---

## 🚀 Usage

### Quick start (default: "foto studio" in Banyumas)

```bash
npm run scrape
```

### All npm scripts

| Command | Description |
|---|---|
| `npm run scrape` | Headless scrape with full enrichment + reviews (default) |
| `npm run scrape:headful` | Opens a visible browser window (useful for debugging) |
| `npm run scrape:fast` | Skips per-card detail clicks — faster but less data |
| `npm run scrape:no-reviews` | Scrape places only, skip review collection |

### Direct node invocation

```bash
# Default
node index.js

# Custom keyword and location
node index.js "foto studio" "Purwokerto"

# Show browser window
node index.js "foto studio" "Banyumas" --headful

# Skip enrichment (faster, basic fields only)
node index.js "foto studio" "Banyumas" --no-enrich

# Skip review scraping (places only)
node index.js "foto studio" "Banyumas" --no-reviews

# Combine flags
node index.js "studio foto" "Cilacap" --headful --no-enrich
```

### CLI flags

| Flag | Default | Description |
|---|---|---|
| `keyword` (positional 1) | `foto studio` | Search term |
| `location` (positional 2) | `Banyumas` | Location to search within |
| `--headful` | headless | Show Chromium window |
| `--no-enrich` | enrich=true | Skip detail-panel clicks |
| `--no-reviews` | reviews=true | Skip review scraping |

---

## 📂 Output

Results are saved to the `output/` directory (auto-created):

```
output/
├── foto_studio_banyumas_2024-05-10T14-30-00.json   ← places
├── foto_studio_banyumas_2024-05-10T14-30-00.csv    ← places
└── reviews/
    ├── reviews_foto_studio_banyumas_2024-05-10T14-30-00.json  ← all reviews
    └── reviews_foto_studio_banyumas_2024-05-10T14-30-00.csv   ← all reviews
```

The filename encodes the **keyword**, **location**, and **timestamp** so each run is uniquely identified and old data is never overwritten.

---

## 📊 Data Fields

### Places (`output/*.json / *.csv`)

| Field | Source | Description |
|---|---|---|
| `name` | List card | Business name |
| `rating` | List card | Star rating (e.g. `4.5`) |
| `reviewCount` | List card | Number of reviews |
| `category` | List card | Business category |
| `address` | List card | Short address snippet |
| `phone` | Detail panel | Full phone number |
| `website` | Detail panel | Website URL |
| `fullAddress` | Detail panel | Complete address string |
| `hours` | Detail panel | Opening hours / status |
| `placeUrl` | Detail panel | Full Google Maps place URL |
| `href` | List card | Card hyperlink |

### Reviews (`output/reviews/*.json / *.csv`)

| Field | Source | Description |
|---|---|---|
| `placeName` | Denormalised | The place this review belongs to |
| `placeUrl` | Denormalised | Google Maps URL of the place |
| `reviewId` | Review card | Unique review identifier |
| `reviewerName` | Review card | Reviewer's display name |
| `reviewerProfileUrl` | Review card | Link to reviewer's Google profile |
| `reviewerReviewCount` | Review card | How many reviews the reviewer has written |
| `rating` | Review card | Star rating given (1–5) |
| `relativeDate` | Review card | Relative date (e.g. "2 weeks ago") |
| `reviewText` | Review card | Full review text |
| `photoCount` | Review card | Number of photos attached to the review |
| `visitedPeriod` | Review card | Visited period if shown |
| `ownerReply` | Review card | Owner's reply text |
| `ownerReplyDate` | Review card | Date of owner's reply |

---

## ⚙️ Configuration

No config file is needed; all options are CLI flags. For scripting, set environment variables or wrap the `scrape()` function directly:

```js
const { scrape }        = require("./src/scraper");
const { exportResults } = require("./src/exporter");

const data = await scrape({
  keyword:  "foto studio",
  location: "Banyumas",
  headless: true,
  enrich:   true,
});

exportResults(data, "foto studio", "Banyumas");
```

---

## 📁 Project Structure

```
maps-scrap/
├── .gitignore
├── .prettierrc
├── .prettierignore
├── LICENSE
├── README.md
├── index.js            ← Entry-point
├── package.json
├── src/
│   ├── scraper.js      ← Puppeteer scroll + extract + enrich (places)
│   ├── reviewScraper.js← Puppeteer review tab scroll + extract (reviews)
│   ├── exporter.js     ← JSON / CSV writer for places AND reviews
│   ├── utils.js        ← URL builder, filename helpers, dedup
│   └── logger.js       ← Coloured logger + summary table
└── output/             ← (git-ignored) scraped data
    └── reviews/        ← (git-ignored) scraped reviews
```

---

## 🔍 How It Works

### 1. URL Construction
`buildSearchUrl("foto studio", "Banyumas")` produces:
```
https://www.google.com/maps/search/foto+studio+Banyumas
```

### 2. Auto-scroll
Google Maps uses **virtual/lazy rendering** — only results near the viewport are rendered in the DOM. The scraper repeatedly scrolls the left panel to the bottom, waits 1.5 s for new items to load, and stops when no new `[role="article"]` elements appear.

### 3. Card Extraction
Each `[role="article"]` element is parsed in the browser context using `page.evaluate()`. CSS selectors target the semantic class names Google Maps uses for name, rating, category, address, etc.

### 4. Detail Enrichment
For each card, the scraper clicks it, waits for the detail side-panel to open, reads phone / website / full address / hours from `aria-label` attributes on buttons, then clicks the **Back** button before moving to the next card.

### 5. Export
`exporter.js` writes both a JSON file (pretty-printed) and a CSV file with headers derived from the object keys. Filenames are timestamped so runs never overwrite each other.

---

## 🛠️ Troubleshooting

| Symptom | Likely cause | Fix |
|---|---|---|
| Zero results | Google changed DOM selectors | Run with `--headful` and inspect the page manually |
| Chromium not found | Corrupted install | Delete `node_modules` and re-run `npm install` |
| Timeout errors | Slow network | Increase `timeout` values in `scraper.js` |
| CAPTCHA / bot detection | Too many rapid requests | Add `--no-enrich` to reduce click count; add delays |
| Wrong results | Location ambiguous | Use a more specific location string, e.g. `"Banyumas, Jawa Tengah"` |

---

## 🤝 Contributing

1. Fork the repo
2. Create a feature branch: `git checkout -b feat/my-feature`
3. Commit with [Conventional Commits](https://www.conventionalcommits.org/): `git commit -m "feat: add proxy support"`
4. Push and open a Pull Request

---

## 📄 License

MIT © [agungibr](https://github.com/agungibr)
