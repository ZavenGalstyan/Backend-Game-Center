'use strict';

const dotenv = require('dotenv');

dotenv.config();

/**
 * Centralised, validated access to environment variables.
 * Import this instead of reading process.env directly.
 */

const required = ['MONGO_URI', 'JWT_SECRET'];
const missing = required.filter((key) => !process.env[key] || process.env[key].trim() === '');

if (missing.length > 0) {
  // Fail fast: the app cannot run safely without these.
  // eslint-disable-next-line no-console
  console.error(
    `\n[config] Missing required environment variables: ${missing.join(', ')}\n` +
      `Create a ".env" file (see ".env.example") and set them before starting.\n`
  );
  process.exit(1);
}

/** Integer env value clamped to [min, max]; `fallback` when unset or invalid. */
function intInRange(value, { min, max, fallback }) {
  const n = parseInt(value, 10);
  return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : fallback;
}

const env = {
  nodeEnv: process.env.NODE_ENV || 'development',
  port: parseInt(process.env.PORT, 10) || 5000,

  mongoUri: process.env.MONGO_URI,
  // Connections kept open so the first parallel queries after a (cold) start
  // do not each pay a new connection handshake. Small on purpose; 0 disables.
  mongoMinPoolSize: intInRange(process.env.MONGO_MIN_POOL_SIZE, { min: 0, max: 10, fallback: 3 }),

  jwtSecret: process.env.JWT_SECRET,
  jwtExpiresIn: process.env.JWT_EXPIRES_IN || '7d',

  bcryptSaltRounds: parseInt(process.env.BCRYPT_SALT_ROUNDS, 10) || 12,

  corsOrigin: process.env.CORS_ORIGIN || '*',

  // Reverse proxies in front of the app whose X-Forwarded-For entry is
  // trusted for req.ip (Express "trust proxy" hop count). Counting hops from
  // the right means a client-supplied X-Forwarded-For can never choose the IP.
  // Defaults to 1 on Render (which sets RENDER=true), 0 elsewhere.
  trustProxyHops: intInRange(process.env.TRUST_PROXY_HOPS, {
    min: 0,
    max: 5,
    fallback: process.env.RENDER === 'true' ? 1 : 0,
  }),

  // Failed login attempts allowed per window (successful logins are not counted).
  loginRateLimit: {
    windowMs:
      intInRange(process.env.LOGIN_RATE_LIMIT_WINDOW_MINUTES, { min: 1, max: 1440, fallback: 15 }) *
      60 *
      1000,
    maxPerIp: intInRange(process.env.LOGIN_RATE_LIMIT_PER_IP, { min: 1, max: 10000, fallback: 40 }),
    maxPerEmailIp: intInRange(process.env.LOGIN_RATE_LIMIT_PER_EMAIL_IP, {
      min: 1,
      max: 1000,
      fallback: 10,
    }),
    maxPerEmail: intInRange(process.env.LOGIN_RATE_LIMIT_PER_EMAIL, {
      min: 1,
      max: 10000,
      fallback: 50,
    }),
  },

  // Public base URL of this API (e.g. https://backend-game-center.onrender.com).
  // Used by Swagger to build the "servers" entry. Falls back to localhost:PORT
  // for local development when unset.
  apiBaseUrl: process.env.API_BASE_URL || '',
};

env.isProduction = env.nodeEnv === 'production';
env.isDevelopment = env.nodeEnv === 'development';
env.isTest = env.nodeEnv === 'test';

module.exports = env;
