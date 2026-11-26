'use strict';

const { FixedWindowStore, rateLimited } = require('./rateLimit.middleware');

const MESSAGE = 'Too many login attempts';

/** Same normalisation the login service applies before looking the user up. */
function normaliseEmail(email) {
  return String(email).toLowerCase().trim();
}

/**
 * Brute-force guard for POST /api/auth/login (in-memory, per process).
 *
 * Three fixed-window counters share one bounded store:
 *   - per client IP:           caps password spraying from one address
 *   - per email + client IP:   the tight per-account limit for one client
 *   - per email (all clients): caps a distributed attack on one account
 *
 * Only failed attempts count: every attempt is counted up front (so parallel
 * requests cannot slip past the check before bcrypt finishes) and given back
 * when the login succeeds or the server fails (5xx). A success also clears
 * that client's per-account counter. Limits apply to the email as typed,
 * whether or not an account exists, so a 429 reveals nothing about accounts.
 *
 * Mount after the login validators so `req.body.email` is already normalised.
 *
 * @param {object} options
 * @param {number} options.windowMs
 * @param {number} options.maxPerIp
 * @param {number} options.maxPerEmailIp
 * @param {number} options.maxPerEmail
 * @param {number} [options.maxKeys]
 */
function createLoginRateLimiter({ windowMs, maxPerIp, maxPerEmailIp, maxPerEmail, maxKeys = 50000 }) {
  const store = new FixedWindowStore({ windowMs, maxKeys });

  function loginRateLimit(req, res, next) {
    const ip = req.ip || 'unknown';
    const email = normaliseEmail(req.body.email);
    const limits = [
      [`ip:${ip}`, maxPerIp],
      [`email-ip:${email}|${ip}`, maxPerEmailIp],
      [`email:${email}`, maxPerEmail],
    ];

    // Refuse before counting anything, so a client that is already limited
    // cannot keep adding to the shared per-email counter.
    const now = Date.now();
    const blocked = limits
      .map(([key, max]) => store.peek(key, now))
      .filter((entry, i) => entry.count >= limits[i][1]);
    if (blocked.length > 0) {
      const resetAt = Math.max(...blocked.map((entry) => entry.resetAt));
      return next(rateLimited(res, MESSAGE, resetAt));
    }

    const counted = limits.map(([key]) => [key, store.hit(key, now)]);
    res.once('finish', () => {
      if (res.statusCode < 400 || res.statusCode >= 500) {
        for (const [key, entry] of counted) store.refund(key, entry);
      }
      if (res.statusCode < 400) store.reset(limits[1][0]);
    });
    return next();
  }

  loginRateLimit.store = store; // exposed for tests
  return loginRateLimit;
}

module.exports = { createLoginRateLimiter };
