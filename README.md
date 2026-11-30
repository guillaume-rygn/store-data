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

## Files

| Prefix | Columns |
|---|---|
| `charts-` | day, country, chart, genre, rank, app_id |
| `chartstats-`, `stats-` | day, country, app_id, bundle_id, name, developer, primary_genre, genre_name, release_date, rating_count, rating_avg, price, version, version_date, size_bytes |
| `catalog-` | app_id, slug, storefronts, is_new, first_seen |
| `pages-` | day, country, app_id, found, subtitle, iap, iap_min, iap_max, ratings_hist, similar, more_by_dev, privacy, tracks, featured, editors_choice, age_rating |
| `reviews-` | country, app_id, review_id, updated, rating, version, author, title, content, fetched |

## Run locally

```bash
COUNTRIES=us,fr node src/collect.ts           # or COUNTRIES=all SHARD=1/12
node src/catalog.ts && SWEEP_COUNTRIES=us node src/sweep.ts
node src/export.ts charts                     # writes data/exports/*.csv.gz
```

The database is `data/store.sqlite` (`DB_PATH` to change it).
