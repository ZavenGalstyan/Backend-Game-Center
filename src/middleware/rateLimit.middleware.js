'use strict';

const ApiError = require('../utils/ApiError');

/**
 * Fixed-window counters keyed by string (in-memory, per process).
 *
 * Expired windows are swept every `windowMs`, and the number of keys is
 * capped at `maxKeys`: when full, expired windows are dropped first, then the
 * oldest window, so memory stays bounded even under a flood of new keys.
 */
class FixedWindowStore {
  constructor({ windowMs, maxKeys = 10000 }) {
    this.windowMs = windowMs;
    this.maxKeys = maxKeys;
    this.hits = new Map(); // key -> { count, resetAt }, in insertion order

    this.sweeper = setInterval(() => this.sweep(), windowMs);
    this.sweeper.unref();
  }

  sweep(now = Date.now()) {
    for (const [key, entry] of this.hits) {
      if (entry.resetAt <= now) this.hits.delete(key);
    }
  }

  /** Current window for `key` (count 0 if none); never creates one. */
  peek(key, now = Date.now()) {
    const entry = this.hits.get(key);
    if (!entry || entry.resetAt <= now) return { count: 0, resetAt: now + this.windowMs };
    return entry;
  }

  /** Count one request for `key` and return its window. */
  hit(key, now = Date.now()) {
    let entry = this.hits.get(key);
    if (!entry || entry.resetAt <= now) {
      if (entry) this.hits.delete(key);
      if (this.hits.size >= this.maxKeys) {
        this.sweep(now);
        if (this.hits.size >= this.maxKeys) this.hits.delete(this.hits.keys().next().value);
      }
      entry = { count: 0, resetAt: now + this.windowMs };
      this.hits.set(key, entry);
    }
    entry.count += 1;
    return entry;
  }

  /** Give back one request counted in `entry` (from hit), if it is still the current window. */
  refund(key, entry) {
    if (this.hits.get(key) === entry && entry.count > 0) entry.count -= 1;
  }

  reset(key) {
    this.hits.delete(key);
  }

  get size() {
    return this.hits.size;
  }
}

function retryAfterSeconds(resetAt, now = Date.now()) {
  return Math.max(1, Math.ceil((resetAt - now) / 1000));
}

/** 429 with a Retry-After header, in the shape every limiter uses. */
function rateLimited(res, message, resetAt) {
  const seconds = retryAfterSeconds(resetAt);
  res.set('Retry-After', String(seconds));
  return new ApiError(429, `${message}. Try again in ${seconds} seconds.`, {
    code: 'RATE_LIMITED',
  });
}

/**
 * Minimal fixed-window rate limiter (in-memory, per process).
 *
 * Good enough to stop a single client from spamming write endpoints on a
 * single-instance deployment. Counters are not shared between processes, so a
 * horizontally scaled deployment would need a shared store (e.g. Redis).
 *
 * @param {object}   options
 * @param {number}   options.windowMs     Window length in milliseconds
 * @param {number}   options.max          Requests allowed per key per window
 * @param {Function} [options.keyGenerator] (req) => key; defaults to the
 *   authenticated user id, falling back to the client IP
 * @param {string}   [options.message]
 * @param {number}   [options.maxKeys]    Cap on tracked keys (memory bound)
 */
function createRateLimiter({
  windowMs,
  max,
  keyGenerator = (req) => (req.user ? `user:${req.user.id}` : `ip:${req.ip}`),
  message = 'Too many requests, please slow down',
  maxKeys,
}) {
  const store = new FixedWindowStore({ windowMs, maxKeys });

  return function rateLimit(req, res, next) {
    const entry = store.hit(keyGenerator(req));
    if (entry.count > max) {
      return next(rateLimited(res, message, entry.resetAt));
    }
    return next();
  };
}

module.exports = { createRateLimiter, FixedWindowStore, rateLimited };
