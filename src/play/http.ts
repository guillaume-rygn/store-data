// HTTP for play.google.com with one shared backoff for every concurrent worker:
// a throttling answer (429/503/5xx/403, or a redirect to the /sorry/ captcha page)
// doubles the delay for all workers, successes slowly bring it back to the base delay.
// N failures in a row = blocked or broken: the pool stops instead of burning the time budget.

export const UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export class Throttled extends Error {}

export async function request(url: string, init?: RequestInit): Promise<{ status: number; text: string }> {
  const res = await fetch(url, {
    redirect: "follow",
    signal: AbortSignal.timeout(60_000),
    ...init,
    headers: { "User-Agent": UA, "Accept-Language": "en-US,en;q=0.9", ...init?.headers },
  });
  if (res.status === 403 || res.status === 429 || res.status >= 500 || res.url.includes("/sorry/")) {
    await res.body?.cancel();
    throw new Throttled(`HTTP ${res.status} ${url}`);
  }
  return { status: res.status, text: await res.text() };
}

// Shared delay between requests of all workers of one pool.
export class Backoff {
  delay: number;
  base: number;
  streak = 0;
  constructor(base: number) {
    this.base = base;
    this.delay = base;
  }
  ok() {
    this.streak = 0;
    this.delay = Math.max(this.base, this.delay * 0.9);
  }
  throttled() {
    this.delay = Math.min(this.delay * 2, 120_000);
  }
  wait() {
    return sleep(this.delay * (0.5 + Math.random())); // jitter: workers don't move in lockstep
  }
}

// Run `work` once per item with a few retries on throttling. Returns false when the item failed.
export async function attempt(backoff: Backoff, label: string, work: () => Promise<void>, tries = 5): Promise<boolean> {
  for (let i = 1; ; i++) {
    try {
      await work();
      backoff.ok();
      return true;
    } catch (err) {
      if (err instanceof Throttled) backoff.throttled();
      if (err instanceof Throttled && i < tries) {
        await backoff.wait();
        continue;
      }
      backoff.streak++;
      console.error(`FAIL ${label}: ${err}`);
      return false;
    }
  }
}

export async function runPool<T>(items: T[], opts: {
  concurrency: number; delayMs: number; deadline?: number; label: string; maxStreak?: number;
  work: (item: T) => Promise<void>;
}) {
  const backoff = new Backoff(opts.delayMs);
  const maxStreak = opts.maxStreak ?? 10;
  let next = 0, done = 0, errors = 0;
  const started = Date.now();
  let lastLog = started;
  const worker = async () => {
    while (next < items.length && Date.now() < (opts.deadline ?? Infinity) && backoff.streak < maxStreak) {
      const item = items[next++];
      if (!(await attempt(backoff, `${opts.label} ${JSON.stringify(item)}`, () => opts.work(item)))) errors++;
      done++;
      if (Date.now() - lastLog > 30_000) {
        lastLog = Date.now();
        const perMin = done / ((Date.now() - started) / 60_000);
        console.log(`${opts.label}: ${done}/${items.length}, ${Math.round(perMin)}/min, delay ${Math.round(backoff.delay)}ms, ${errors} errors`);
      }
      await backoff.wait();
    }
  };
  await Promise.all(Array.from({ length: opts.concurrency }, worker));
  const secs = (Date.now() - started) / 1000;
  const stopped = backoff.streak >= maxStreak;
  console.log(`${opts.label}: ${done}/${items.length} done in ${Math.round(secs)}s (${(done / secs).toFixed(2)}/s), `
    + `${errors} errors${stopped ? ` (stopped: ${maxStreak} failures in a row)` : ""}`);
  return { done, errors, stopped };
}
