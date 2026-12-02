// Fixed-window rate limiter for the public purchase endpoints.
//
// In-memory and per process: the service runs as one instance behind the
// reverse proxy, which is the scope this protects against (scripted checkout
// spam). A second replica would need a shared store instead.

export function createRateLimiter({ windowMs = 60_000, max = 6 } = {}) {
  const buckets = new Map()
  let lastSweep = Date.now()

  return function allow(key, now = Date.now()) {
    if (now - lastSweep >= windowMs) {
      for (const [bucketKey, bucket] of buckets) {
        if (bucket.resetAt <= now) buckets.delete(bucketKey)
      }
      lastSweep = now
    }

    const bucket = buckets.get(key)
    if (!bucket || bucket.resetAt <= now) {
      buckets.set(key, { count: 1, resetAt: now + windowMs })
      return true
    }
    if (bucket.count >= max) return false
    bucket.count += 1
    return true
  }
}
