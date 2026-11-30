// App Store storefronts that serve the top-chart RSS feeds (174, checked 2026-11-30;
// bd returns empty feeds). MAJOR markets come first: they carry most of the revenue
// and get the expensive jobs (full catalog sweep, product pages, reviews).
//
// A country spec is "all", "major", "minor" or a comma list ("us,fr"). SHARD=i/n keeps
// every n-th country starting at i (1-based), so parallel jobs get a balanced mix of
// big and small markets.

export const MAJOR = [
  "us", "cn", "jp", "gb", "kr", "de", "fr", "ca", "au", "br", "it", "es", "mx", "nl", "tw",
  "in", "ru", "tr", "se", "ch", "sa", "ae", "hk", "id", "pl",
];

export const ALL = [
  ...MAJOR,
  "ae", "ag", "ai", "al", "am", "ao", "ar", "at", "az", "ba", "bb", "be", "bf", "bg", "bh", "bj", "bm", "bn",
  "bo", "bs", "bt", "bw", "by", "bz", "cd", "cg", "ci", "cl", "cm", "co", "cr", "cv", "cy", "cz", "dk",
  "dm", "do", "dz", "ec", "ee", "eg", "fi", "fj", "fm", "ga", "gd", "ge", "gh", "gm", "gr", "gt", "gw",
  "gy", "hn", "hr", "hu", "ie", "il", "iq", "is", "jm", "jo", "ke", "kg", "kh", "kn", "kw", "ky", "kz",
  "la", "lb", "lc", "lk", "lr", "lt", "lu", "lv", "ly", "ma", "md", "me", "mg", "mk", "ml", "mm", "mn",
  "mo", "mr", "ms", "mt", "mu", "mv", "mw", "my", "mz", "na", "ne", "ng", "ni", "no", "np", "nr", "nz",
  "om", "pa", "pe", "pg", "ph", "pk", "pt", "pw", "py", "qa", "ro", "rs", "rw", "sb", "sc", "sg", "si",
  "sk", "sl", "sn", "sr", "st", "sv", "sz", "tc", "td", "th", "tj", "tm", "tn", "to", "tt", "tz", "ua",
  "ug", "uy", "uz", "vc", "ve", "vg", "vn", "vu", "xk", "ye", "za", "zm", "zw",
].filter((c, i, a) => a.indexOf(c) === i);

export function resolveCountries(spec = "us", shard = process.env.SHARD): string[] {
  const s = spec.trim().toLowerCase();
  const list = s === "all" ? ALL
    : s === "major" ? MAJOR
    : s === "minor" ? ALL.filter((c) => !MAJOR.includes(c))
    : s.split(",").map((c) => c.trim()).filter(Boolean);
  if (!shard) return list;
  const [i, n] = shard.split("/").map(Number);
  if (!(n >= 1 && i >= 1 && i <= n)) throw new Error(`bad SHARD ${shard}: expected i/n`);
  return list.filter((_, k) => k % n === i - 1);
}
