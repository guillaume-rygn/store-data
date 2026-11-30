// Parse an apps.apple.com product page. The page embeds its data as JSON in
// <script id="serialized-server-data">; section titles are localized, so fields are
// found by structure ($kind, identifiers, shapes), never by title text.

export type PageData = {
  subtitle: string | null;
  iap: [string, number][];          // as listed, storefront currency
  ratingsHist: number[] | null;     // [5★, 4★, 3★, 2★, 1★]
  similar: number[];
  moreByDev: number[];
  privacy: Record<string, string[]>; // DATA_USED_TO_TRACK_YOU | DATA_LINKED_TO_YOU | DATA_NOT_LINKED_TO_YOU | …
  featured: string[];
  editorsChoice: boolean;
  ageRating: string | null;
  reviews: { id: number; rating: number; title: string | null; content: string | null; author: string | null; date: string | null }[];
};

// "$19.99", "19,99 €", "1 299,00 ₽", "¥1,500" -> number
export function parsePrice(s: string): number | null {
  const m = s.replace(/[\s  ]/g, "").match(/\d[\d.,']*/);
  if (!m) return null;
  let t = m[0].replace(/'/g, "");
  const lastSep = Math.max(t.lastIndexOf(","), t.lastIndexOf("."));
  if (lastSep >= 0 && t.length - lastSep - 1 !== 3) {
    // last separator is the decimal one
    t = t.slice(0, lastSep).replace(/[.,]/g, "") + "." + t.slice(lastSep + 1);
  } else {
    t = t.replace(/[.,]/g, ""); // thousands separators only (e.g. ¥1,500)
  }
  const v = Number(t);
  return Number.isFinite(v) ? v : null;
}

const ids = (items: any[] | undefined) =>
  (items ?? []).map((l) => Number(l?.adamId)).filter((n) => Number.isFinite(n) && n > 0);

export function parsePage(html: string): PageData | null {
  const m = html.match(/<script[^>]*id="serialized-server-data"[^>]*>([\s\S]*?)<\/script>/);
  if (!m) return null;
  const root = JSON.parse(m[1]);
  const d = root?.data?.[0]?.data;
  const sm = d?.shelfMapping;
  if (!sm) return null;

  let iap: [string, number][] = [];
  let ageRating: string | null = null;
  for (const a of sm.information?.items ?? []) {
    const pairs = (a.items ?? []).filter((i: any) => i?.$kind === "textPair");
    const priced = pairs.map((p: any) => [String(p.leadingText ?? ""), parsePrice(String(p.trailingText ?? ""))] as const)
      .filter(([, v]: readonly [string, number | null]) => v !== null);
    if (priced.length && priced.length === pairs.length) iap = priced as [string, number][];
    if (typeof a.summary === "string" && /^\d{1,2}\+$/.test(a.summary.trim())) ageRating = a.summary.trim();
  }

  const privacy: Record<string, string[]> = {};
  const walk = (o: any) => {
    if (Array.isArray(o)) return o.forEach(walk);
    if (!o || typeof o !== "object") return;
    if (o.$kind === "PrivacyType" && o.identifier) {
      const cats = (o.categories ?? []).map((c: any) => c.identifier ?? c.title).filter(Boolean);
      privacy[o.identifier] = [...new Set([...(privacy[o.identifier] ?? []), ...cats])];
    }
    for (const v of Object.values(o)) walk(v);
  };
  walk(sm);

  const ratings = sm.productRatings?.items?.[0];
  return {
    subtitle: d.lockup?.subtitle ?? null,
    iap,
    ratingsHist: Array.isArray(ratings?.ratingCounts) ? ratings.ratingCounts : null,
    similar: ids(sm.similarItems?.items),
    moreByDev: ids(sm.moreByDeveloper?.items),
    privacy,
    featured: (sm.featuredIn?.items ?? []).map((c: any) => c.heading ?? c.title).filter(Boolean),
    editorsChoice: Boolean(d.lockup?.isEditorsChoice),
    ageRating,
    // A handful of "most helpful" reviews, same ids as the reviews RSS feed.
    reviews: (sm.allProductReviews?.items ?? []).map((i: any) => i?.review).filter((r: any) => r?.id && r?.rating)
      .map((r: any) => ({ id: Number(r.id), rating: Number(r.rating), title: r.title ?? null, content: r.contents ?? null,
        author: r.reviewerName ?? null, date: r.date ?? null })),
  };
}
