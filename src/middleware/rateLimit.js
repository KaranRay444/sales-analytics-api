// Fixed-window in-memory rate limiter (per IP). Enough for a single
// instance / serverless demo; swap for a shared store if scaled out.
function rateLimit({ windowMs = 15 * 60 * 1000, max = 300, message } = {}) {
  const hits = new Map();
  return (req, res, next) => {
    const now = Date.now();
    const key = req.ip || req.socket?.remoteAddress || 'unknown';
    let entry = hits.get(key);
    if (!entry || now >= entry.resetAt) {
      entry = { count: 0, resetAt: now + windowMs };
      hits.set(key, entry);
      if (hits.size > 10000) { // opportunistic cleanup
        for (const [k, v] of hits) if (now >= v.resetAt) hits.delete(k);
      }
    }
    entry.count += 1;
    res.set('X-RateLimit-Limit', String(max));
    res.set('X-RateLimit-Remaining', String(Math.max(0, max - entry.count)));
    if (entry.count > max) {
      res.set('Retry-After', String(Math.ceil((entry.resetAt - now) / 1000)));
      return res.status(429).json({
        error: message || 'Too many requests. Please wait a few minutes and try again.',
      });
    }
    return next();
  };
}
module.exports = rateLimit;
