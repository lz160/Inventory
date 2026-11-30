import type { Request, Response } from 'express';
import { AppError } from '../http/envelope';

export function createCredentialGuard() {
  const windowMs = 10 * 60_000;
  const attempts = new Map<string, { count: number; expiresAt: number }>();
  let pruneAt = 0;
  let active = 0;

  function limited(res: Response, retryMs: number): never {
    res.set('Retry-After', String(Math.max(1, Math.ceil(retryMs / 1000))));
    throw new AppError(429, 42900, '密码验证请求过于频繁，请稍后重试');
  }

  return async function verify<T>(req: Request, res: Response, username: string, check: () => T | Promise<T>) {
    const now = Date.now();
    if (now >= pruneAt) {
      for (const [key, entry] of attempts) if (entry.expiresAt <= now) attempts.delete(key);
      pruneAt = now + 60_000;
    }
    const ip = req.ip ?? req.socket.remoteAddress ?? 'unknown';
    const keys = [`ip:${ip}`, `user:${username}`];
    const counters = keys.map((key) => {
      const entry = attempts.get(key);
      return entry && entry.expiresAt > now ? entry : { count: 0, expiresAt: now + windowMs };
    });
    if (counters[0].count >= 60) limited(res, counters[0].expiresAt - now);
    if (counters[1].count >= 8) limited(res, counters[1].expiresAt - now);
    if (active >= 4 || (attempts.size >= 10_000 && keys.some((key) => !attempts.has(key)))) limited(res, 1000);

    counters.forEach((entry, index) => {
      entry.count++;
      attempts.set(keys[index], entry);
    });
    active++;
    try {
      const result = await check();
      if (result) counters[1].count--;
      return result;
    } finally {
      active--;
    }
  };
}
