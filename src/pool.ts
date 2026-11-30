// Concurrent workers over a list with one shared backoff: any throttling response
// (403/429/5xx) doubles the delay for every worker, successes slowly bring it back.
import { sleep, UA } from "./apple.ts";

export class Throttled extends Error {}

export async function fetchText(url: string, init?: RequestInit): Promise<{ status: number; text: string }> {
  const res = await fetch(url, { redirect: "follow", ...init,
    headers: { "User-Agent": UA, ...init?.headers } });
  if (res.status === 403 || res.status === 429 || res.status >= 500) throw new Throttled(`HTTP ${res.status} ${url}`);
  return { status: res.status, text: await res.text() };
}

export async function runPool<T>(items: T[], opts: {
  concurrency: number; delayMs: number; deadline?: number; label: string;
  work: (item: T) => Promise<void>;
}) {
  let delay = opts.delayMs, next = 0, done = 0, errors = 0, streak = 0;
  const started = Date.now();
  let lastLog = started;
  const worker = async () => {
    // 10 failures in a row = blocked or broken: stop instead of burning the time budget.
    while (next < items.length && Date.now() < (opts.deadline ?? Infinity) && streak < 10) {
      const item = items[next++];
      for (let attempt = 1; ; attempt++) {
        try {
          await opts.work(item);
          streak = 0;
          delay = Math.max(opts.delayMs, delay * 0.8);
          break;
        } catch (err) {
          if (err instanceof Throttled && attempt < 5) {
            delay = Math.min(delay * 2, 30_000);
            await sleep(delay * (0.5 + Math.random())); // jitter: workers don't retry in lockstep
            continue;
          }
          errors++;
          streak++;
          console.error(`FAIL ${opts.label} ${JSON.stringify(item)}: ${err}`);
          break;
        }
      }
      done++;
      if (Date.now() - lastLog > 30_000) {
        lastLog = Date.now();
        const perMin = done / ((Date.now() - started) / 60_000);
        console.log(`${opts.label}: ${done}/${items.length}, ${Math.round(perMin)}/min, delay ${Math.round(delay)}ms, ${errors} errors`);
      }
      await sleep(delay);
    }
  };
  await Promise.all(Array.from({ length: opts.concurrency }, worker));
  console.log(`${opts.label}: ${done}/${items.length} done, ${errors} errors${streak >= 10 ? " (stopped: 10 failures in a row)" : ""}`);
  return { done, errors };
}
