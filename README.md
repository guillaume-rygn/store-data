# store-data

Daily snapshots of public app store data, published as gzipped CSV files in this
repository's releases (tag `data-YYYY-MM-DD`). Node 24, no dependencies.

## App Store (iOS)

| Job | When | What |
|---|---|---|
| `charts` | daily | Top 100 free / paid / grossing, overall + 24 categories, for 174 storefronts (12 parallel shards), plus Lookup metadata for every charting app |
| `enrich` | Mondays | Product pages (in-app purchase prices, rating histogram, similar apps, privacy labels) and latest reviews for charting apps in 25 major storefronts |
| `catalog` + `sweep` | Sundays | Every app id from the apps.apple.com sitemaps, then Lookup metadata (rating count, price, version) for the whole catalog in each major storefront |

Sources: the iTunes RSS feeds, the iTunes Lookup API, apps.apple.com sitemaps and product pages.

## Google Play

| Job | When | What |
|---|---|---|
| `play` | daily | Top free / paid / grossing (up to 200 ranks) for all 53 categories in 25 major countries and the two overall charts in the others, plus the details page of every charting app (exact install count, rating count and histogram, price, in-app purchase range, ads flag) |
| `play-catalog` | Saturdays | 1/8 of the play.google.com sitemaps (the whole catalog every 8 weeks), then details pages for the packages found |

Sources: the Play Store web app (`batchexecute` chart RPC and details pages). Both are undocumented and change
a few times a year; parsers fail loudly instead of writing empty values.

## Files

| Prefix | Columns |
|---|---|
| `charts-` | day, country, chart, genre, rank, app_id |
| `chartstats-`, `stats-` | day, country, app_id, bundle_id, name, developer, primary_genre, genre_name, release_date, rating_count, rating_avg, price, version, version_date, size_bytes |
| `catalog-` | app_id, slug, storefronts, is_new, first_seen |
| `pages-` | day, country, app_id, found, subtitle, iap, iap_min, iap_max, ratings_hist, similar, more_by_dev, privacy, tracks, featured, editors_choice, age_rating |
| `reviews-` | country, app_id, review_id, updated, rating, version, author, title, content, fetched |
| `play-charts-` | day, country, collection, category, rank, package |
| `play-chartstats-`, `play-stats-` | day, country, package, title, developer, category, installs_min, installs_exact, rating_avg, rating_count, review_count, ratings_hist, price, currency, iap_min, iap_max, contains_ads, version, updated, source |
| `play-catalog-` | package, first_seen, source, last_details, details_found |
| `play-apps-` | package, title, developer, developer_id, category, genre, released, content_rating, icon, similar, more_by_dev, first_seen, last_seen |

## Run locally

```bash
COUNTRIES=us,fr node src/collect.ts           # or COUNTRIES=all SHARD=1/12
node src/catalog.ts && SWEEP_COUNTRIES=us node src/sweep.ts
node src/export.ts charts                     # writes data/exports/*.csv.gz
COUNTRIES=us CATEGORIES=APPLICATION,GAME node src/play/collect.ts
node src/play/export.ts charts
```

The database is `data/store.sqlite` (`DB_PATH` to change it).
