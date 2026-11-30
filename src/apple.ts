// Public Apple endpoints only, no auth:
//  - legacy iTunes RSS: top 100 per chart (limit=200 is accepted but capped), filterable by genre (the v2 marketingtools
//    feed has no grossing chart and no genre filter)
//  - iTunes Lookup: metadata for up to ~200 ids per call

export type Chart = "free" | "paid" | "grossing";

const FEED: Record<Chart, string> = {
  free: "topfreeapplications",
  paid: "toppaidapplications",
  grossing: "topgrossingapplications",
};

// iOS App Store genre ids. 0 = all categories.
export const GENRES: Record<number, string> = {
  0: "All",
  6000: "Business", 6001: "Weather", 6002: "Utilities", 6003: "Travel",
  6004: "Sports", 6005: "Social Networking", 6006: "Reference", 6007: "Productivity",
  6008: "Photo & Video", 6009: "News", 6010: "Navigation", 6011: "Music",
  6012: "Lifestyle", 6013: "Health & Fitness", 6014: "Games", 6015: "Finance",
  6016: "Entertainment", 6017: "Education", 6018: "Books", 6020: "Medical",
  6023: "Food & Drink", 6024: "Shopping", 6026: "Developer Tools", 6027: "Graphics & Design",
};

export type ChartEntry = {
  rank: number;
  appId: number;
  bundleId: string | null;
  name: string;
  developer: string;
  genreId: number | null;
  genreName: string | null;
  releaseDate: string | null;
  url: string;
  icon: string | null;
};

export type LookupResult = {
  trackId: number;
  trackName?: string;
  artistName?: string;
  bundleId?: string;
  trackViewUrl?: string;
  artworkUrl100?: string;
  artworkUrl512?: string;
  userRatingCount?: number;
  averageUserRating?: number;
  price?: number;
  version?: string;
  currentVersionReleaseDate?: string;
  fileSizeBytes?: string;
  primaryGenreId?: number;
  primaryGenreName?: string;
  releaseDate?: string;
};

// A plain desktop browser User-Agent: the collector should not announce itself.
export const UA = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Safari/605.1.15";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function getJson(url: string, attempts = 4): Promise<any> {
  for (let i = 1; ; i++) {
    try {
      const res = await fetch(url, { headers: { "User-Agent": UA } });
      if (res.status === 403 || res.status === 429 || res.status >= 500) {
        throw new Error(`HTTP ${res.status}`);
      }
      if (!res.ok) throw new Error(`HTTP ${res.status} (not retried)`);
      // Lookup sometimes prefixes the JSON with blank lines.
      return JSON.parse((await res.text()).trim());
    } catch (err) {
      if (i >= attempts || String(err).includes("not retried")) throw new Error(`${url}: ${err}`);
      await sleep(2000 * 2 ** i);
    }
  }
}

export async function fetchChart(country: string, chart: Chart, genre: number): Promise<ChartEntry[]> {
  const g = genre ? `/genre=${genre}` : "";
  const data = await getJson(`https://itunes.apple.com/${country}/rss/${FEED[chart]}/limit=200${g}/json`);
  let entries = data?.feed?.entry ?? [];
  if (!Array.isArray(entries)) entries = [entries]; // single-entry feeds
  return entries.map((e: any, i: number): ChartEntry => ({
    rank: i + 1,
    appId: Number(e.id.attributes["im:id"]),
    bundleId: e.id.attributes["im:bundleId"] ?? null,
    name: e["im:name"].label,
    developer: e["im:artist"]?.label ?? "",
    genreId: e.category?.attributes?.["im:id"] ? Number(e.category.attributes["im:id"]) : null,
    genreName: e.category?.attributes?.label ?? null,
    releaseDate: e["im:releaseDate"]?.label ?? null,
    url: e.id.label.replace(/\?uo=\d+$/, ""),
    icon: e["im:image"]?.at(-1)?.label ?? null,
  }));
}

export async function lookup(country: string, ids: number[]): Promise<LookupResult[]> {
  const data = await getJson(`https://itunes.apple.com/lookup?id=${ids.join(",")}&country=${country}&entity=software`);
  return data.results ?? [];
}

export { sleep };
