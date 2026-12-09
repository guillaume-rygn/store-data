// App Store autocomplete (search hints) of a storefront, and the 1-100 popularity proxy given by
// the shortest prefix that suggests a term. Used by keywords.ts and by app-charts (live keyword tests).
import { readFileSync } from "node:fs";
import { fetchText } from "./pool.ts";

// Storefront ids with their language (autocomplete follows the storefront language).
export const STOREFRONTS: Record<string, string> = Object.fromEntries(Object.entries({
  us: "143441-1", cn: "143465-19", jp: "143462-9", gb: "143444-2", kr: "143466-13", de: "143443-4", fr: "143442-3",
  ca: "143455-6", au: "143460-27", br: "143503-15", it: "143450-7", es: "143454-8", mx: "143468-28", nl: "143452-10",
  tw: "143470-18", in: "143467-2", ru: "143469-16", tr: "143480-25", se: "143456-17", ch: "143459-57", sa: "143479-2",
  ae: "143481-2", hk: "143463-45", id: "143476-2", pl: "143478-2",
}).map(([c, id]) => [c, `${id},29`]));

export async function hints(country: string, term: string): Promise<string[]> {
  const { status, text } = await fetchText(
    `https://search.itunes.apple.com/WebObjects/MZSearchHints.woa/wa/hints?clientApplication=Software&term=${encodeURIComponent(term)}`,
    { headers: { "X-Apple-Store-Front": STOREFRONTS[country] } });
  if (status !== 200) throw new Error(`HTTP ${status}`);
  return [...text.matchAll(/<key>term<\/key>\s*<string>([^<]*)<\/string>/g)]
    .map((m) => m[1].replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
      .replace(/&apos;/g, "'").replace(/&quot;/g, '"').replace(/&lt;/g, "<").replace(/&gt;/g, ">")
      .replace(/&amp;/g, "&").toLowerCase());
}
export const fold = (x: string | null) => (x ?? "").normalize("NFD").replace(/[\u0300-\u036f'’]/g, "").toLowerCase();
// Position among a prefix's suggestions only ranks terms sharing that prefix, and "cz" is
// typed far less than "ph". Two-letter prefixes are weighted by how often app names start
// with them, relative to the commonest pair for that letter (bigrams.json, from 1.7M names).
const BIGRAMS: Record<string, number> = JSON.parse(readFileSync(new URL("./bigrams.json", import.meta.url), "utf8"));
export const hintScore = (prefix: string, pos: number, scripts?: Map<string, number>) => {
  const base = 100 - 18 * (prefix.length - 1) - 2 * pos;
  const other = scripts?.get([...prefix][0]);
  const w = other != null ? other : prefix.length >= 2 ? BIGRAMS[fold(prefix).slice(0, 2)] ?? 1 : 1;
  return Math.max(1, Math.min(100, Math.round(base * Math.sqrt(w))));
};

