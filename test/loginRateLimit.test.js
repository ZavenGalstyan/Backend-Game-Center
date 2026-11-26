'use strict';

/**
 * Login brute-force limits: failed attempts per IP, per email + IP and per
 * email, successful logins not counted, expiry, email normalisation, proxy
 * handling (spoofed X-Forwarded-For) and bounded memory. Most cases use a
 * small app with low limits and a short window around the real login
 * validators and controller; one case checks the limits wired into the app.
 *
 * Run with:  npm test
 */

const { describe, it, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const os = require('node:os');
const path = require('node:path');
const { MongoMemoryServer } = require('mongodb-memory-server');

const PASSWORD = 'Password123';

let mongod;
let mongoose;
let request;
let express;
let app;
let User;
let bcrypt;
let createLoginRateLimiter;
let FixedWindowStore;

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

let seq = 0;
async function newUser(email) {
  seq += 1;
  return User.create({
    username: `rl_user_${seq}`,
    email: email || `rl${seq}@test.local`,
    password: PASSWORD,
    role: 'player',
  });
}

/** The real login validators + controller behind a limiter with test limits. */
function loginApp({ trustProxy = 1, ...limits } = {}) {
  const loginRules = require('../src/validators/auth.validator').loginRules;
  const validate = require('../src/middleware/validate.middleware');
  const authController = require('../src/controllers/auth.controller');
  const { errorHandler } = require('../src/middleware/error.middleware');

  const limiter = createLoginRateLimiter({
    windowMs: 60 * 1000,
    maxPerIp: 8,
    maxPerEmailIp: 3,
    maxPerEmail: 5,
    ...limits,
  });
  const mini = express();
  mini.set('trust proxy', trustProxy);
  mini.use(express.json());
  mini.post('/login', loginRules, validate, limiter, authController.login);
  mini.use(errorHandler);
  mini.limiter = limiter;
  return mini;
}

function login(target, email, password, ip = '203.0.113.1') {
  return request(target)
    .post('/login')
    .set('X-Forwarded-For', ip)
    .send({ email, password });
}

before(async () => {
  mongod = await MongoMemoryServer.create();
  process.env.MONGO_URI = mongod.getUri('game_center_test');
  process.env.JWT_SECRET = 'test-secret';
  process.env.NODE_ENV = 'test';
  process.env.BCRYPT_SALT_ROUNDS = '4';

  mongoose = require('mongoose');
  request = require('supertest');
  express = require('express');
  bcrypt = require('bcrypt');
  app = require('../src/app');
  User = require('../src/models/user.model');
  ({ createLoginRateLimiter } = require('../src/middleware/loginRateLimit.middleware'));
  ({ FixedWindowStore } = require('../src/middleware/rateLimit.middleware'));

  await mongoose.connect(process.env.MONGO_URI);
  await User.init();
});

after(async () => {
  await mongoose.disconnect();
  await mongod.stop();
});

describe('login rate limit: counting', () => {
  let target;
  beforeEach(() => {
    target = loginApp();
  });

  it('never counts successful logins, and the response is unchanged', async () => {
    const user = await newUser();
    for (let i = 0; i < 12; i += 1) {
      const res = await login(target, user.email, PASSWORD);
      assert.equal(res.status, 200);
      assert.equal(res.headers['retry-after'], undefined);
      assert.equal(res.body.success, true);
      assert.equal(res.body.message, 'Login successful');
      assert.equal(res.body.data.tokenType, 'Bearer');
      assert.ok(res.body.data.accessToken);
      assert.equal(res.body.data.user.email, user.email);
      assert.equal(res.body.data.user.password, undefined);
    }
  });

  it('answers 429 with Retry-After after repeated failures, without running bcrypt', async (t) => {
    const user = await newUser();
    for (let i = 0; i < 3; i += 1) {
      const res = await login(target, user.email, 'WrongPass1');
      assert.equal(res.status, 401);
      assert.equal(res.body.message, 'Invalid email or password');
    }
    const compare = t.mock.method(bcrypt, 'compare');
    const limited = await login(target, user.email, 'WrongPass1');
    assert.equal(limited.status, 429);
    assert.equal(limited.body.success, false);
    assert.equal(limited.body.code, 'RATE_LIMITED');
    assert.match(limited.body.message, /^Too many login attempts\. Try again in \d+ seconds\.$/);
    const retryAfter = Number(limited.headers['retry-after']);
    assert.ok(retryAfter >= 1 && retryAfter <= 60, `Retry-After ${retryAfter}`);
    assert.equal(compare.mock.callCount(), 0);

    // The correct password is refused too while the client is limited.
    assert.equal((await login(target, user.email, PASSWORD)).status, 429);
  });

  it('counts parallel attempts before bcrypt finishes', async () => {
    const user = await newUser();
    const results = await Promise.all(
      Array.from({ length: 10 }, () => login(target, user.email, 'WrongPass1'))
    );
    const statuses = results.map((r) => r.status).sort();
    assert.deepEqual(statuses, [401, 401, 401, 429, 429, 429, 429, 429, 429, 429]);
  });

  it('a success clears that client’s failures for the account', async () => {
    const user = await newUser();
    await login(target, user.email, 'WrongPass1');
    await login(target, user.email, 'WrongPass1');
    assert.equal((await login(target, user.email, PASSWORD)).status, 200);
    for (let i = 0; i < 3; i += 1) {
      assert.equal((await login(target, user.email, 'WrongPass1')).status, 401);
    }
    assert.equal((await login(target, user.email, 'WrongPass1')).status, 429);
  });

  it('gives back attempts that failed with a server error', async (t) => {
    const user = await newUser();
    t.mock.method(require('../src/utils/logger'), 'error', () => {});
    const findOne = t.mock.method(User, 'findOne', () => {
      throw new Error('simulated outage');
    });
    for (let i = 0; i < 5; i += 1) {
      assert.equal((await login(target, user.email, PASSWORD)).status, 500);
    }
    findOne.mock.restore();
    assert.equal((await login(target, user.email, PASSWORD)).status, 200);
  });

  it('does not count requests rejected by validation', async () => {
    const user = await newUser();
    for (let i = 0; i < 10; i += 1) {
      assert.equal((await login(target, 'not-an-email', 'x')).status, 400);
    }
    assert.equal((await login(target, user.email, PASSWORD)).status, 200);
  });
});

describe('login rate limit: does not reveal accounts', () => {
  it('limits an unknown email exactly like a known one', async () => {
    const target = loginApp({ maxPerEmailIp: 2 });
    const user = await newUser();
    const unknown = 'nobody-here@test.local';
    const bodies = {};
    for (const email of [user.email, unknown]) {
      for (let i = 0; i < 2; i += 1) {
        const res = await login(target, email, 'WrongPass1');
        assert.equal(res.status, 401);
        assert.equal(res.body.message, 'Invalid email or password');
      }
      const res = await login(target, email, 'WrongPass1');
      assert.equal(res.status, 429);
      assert.ok(res.headers['retry-after']);
      bodies[email] = { ...res.body, message: res.body.message.replace(/\d+/, 'N') };
    }
    assert.deepEqual(bodies[user.email], bodies[unknown]);
  });
});

describe('login rate limit: email normalisation', () => {
  it('shares one counter across case and Gmail dot/+tag spellings', async () => {
    const target = loginApp();
    // Registration stores the normalised form; login normalises the same way.
    await newUser('victimname@gmail.com');
    assert.equal((await login(target, 'Victim.Name+games@Gmail.com', PASSWORD)).status, 200);

    for (const spelling of ['Victim.Name@Gmail.com', 'VICTIMNAME@gmail.com', 'victim.name+x@gmail.com']) {
      assert.equal((await login(target, spelling, 'WrongPass1')).status, 401, spelling);
    }
    assert.equal((await login(target, 'victimname@GMAIL.COM', PASSWORD)).status, 429);
    assert.deepEqual(
      [...target.limiter.store.hits.keys()].filter((k) => k.startsWith('email:')),
      ['email:victimname@gmail.com']
    );
  });
});

describe('login rate limit: independent users and lockout resistance', () => {
  it('one user’s failures do not limit another user', async () => {
    const target = loginApp();
    const a = await newUser();
    const b = await newUser();
    for (let i = 0; i < 3; i += 1) await login(target, a.email, 'WrongPass1', '203.0.113.10');
    assert.equal((await login(target, a.email, 'WrongPass1', '203.0.113.10')).status, 429);
    assert.equal((await login(target, b.email, PASSWORD, '203.0.113.10')).status, 200);
    assert.equal((await login(target, b.email, PASSWORD, '203.0.113.11')).status, 200);
  });

  it('an attacker from one IP cannot lock the owner out from another IP', async () => {
    const target = loginApp();
    const victim = await newUser();
    for (let i = 0; i < 20; i += 1) await login(target, victim.email, 'Guess1234', '198.51.100.66');
    assert.equal((await login(target, victim.email, PASSWORD, '198.51.100.66')).status, 429);
    assert.equal((await login(target, victim.email, PASSWORD, '203.0.113.20')).status, 200);
  });

  it('caps a distributed attack on one account with the per-email limit', async () => {
    const target = loginApp();
    const victim = await newUser();
    const statuses = [];
    for (let i = 0; i < 7; i += 1) {
      statuses.push((await login(target, victim.email, 'Guess1234', `198.51.100.${i + 1}`)).status);
    }
    assert.deepEqual(statuses, [401, 401, 401, 401, 401, 429, 429]);
  });

  it('caps password spraying across many emails from one IP', async () => {
    const target = loginApp();
    const statuses = [];
    for (let i = 0; i < 9; i += 1) {
      const user = await newUser();
      statuses.push((await login(target, user.email, 'Spray1234', '198.51.100.200')).status);
    }
    assert.deepEqual(statuses, [401, 401, 401, 401, 401, 401, 401, 401, 429]);
  });
});

describe('login rate limit: expiry', () => {
  it('lets the client in again once the window has passed', async () => {
    const target = loginApp({ windowMs: 600 });
    const user = await newUser();
    for (let i = 0; i < 3; i += 1) await login(target, user.email, 'WrongPass1');
    const limited = await login(target, user.email, PASSWORD);
    assert.equal(limited.status, 429);
    assert.equal(limited.headers['retry-after'], '1');
    await sleep(700);
    assert.equal((await login(target, user.email, PASSWORD)).status, 200);
  });
});

describe('login rate limit: proxy handling', () => {
  it('ignores client-supplied X-Forwarded-For entries left of the trusted proxy', async () => {
    const target = loginApp({ trustProxy: 1 });
    const user = await newUser();
    // The trusted proxy appends the real client IP (203.0.113.30) last; the
    // attacker rotates whatever it puts in front of it.
    for (let i = 0; i < 3; i += 1) {
      const res = await login(target, user.email, 'WrongPass1', `10.0.0.${i}, 203.0.113.30`);
      assert.equal(res.status, 401);
    }
    const res = await login(target, user.email, 'WrongPass1', '1.2.3.4, 5.6.7.8, 203.0.113.30');
    assert.equal(res.status, 429);
    assert.ok(target.limiter.store.size <= 3);
  });

  it('ignores X-Forwarded-For entirely when no proxy is trusted', async () => {
    const target = loginApp({ trustProxy: 0 });
    const user = await newUser();
    for (let i = 0; i < 3; i += 1) await login(target, user.email, 'WrongPass1', `198.51.100.${i}`);
    assert.equal((await login(target, user.email, 'WrongPass1', '198.51.100.99')).status, 429);
  });

  it('the app trusts 1 proxy hop on Render and none elsewhere by default', () => {
    const envPath = path.join(__dirname, '..', 'src', 'config', 'env.js');
    const read = (extra) => {
      const env = { ...process.env, MONGO_URI: 'mongodb://127.0.0.1:1/x', JWT_SECRET: 's', ...extra };
      delete env.TRUST_PROXY_HOPS;
      delete env.RENDER;
      Object.assign(env, extra);
      const script = `process.stdout.write(JSON.stringify(require(${JSON.stringify(envPath)})))`;
      return JSON.parse(execFileSync(process.execPath, ['-e', script], { cwd: os.tmpdir(), env }));
    };
    assert.equal(read({}).trustProxyHops, 0);
    assert.equal(read({ RENDER: 'true' }).trustProxyHops, 1);
    assert.equal(read({ RENDER: 'true', TRUST_PROXY_HOPS: '2' }).trustProxyHops, 2);
    assert.equal(read({ TRUST_PROXY_HOPS: 'true' }).trustProxyHops, 0); // never "trust everything"
    assert.equal(read({ TRUST_PROXY_HOPS: '99' }).trustProxyHops, 5);

    const defaults = read({}).loginRateLimit;
    assert.deepEqual(defaults, {
      windowMs: 15 * 60 * 1000,
      maxPerIp: 40,
      maxPerEmailIp: 10,
      maxPerEmail: 50,
    });
    assert.equal(read({ LOGIN_RATE_LIMIT_PER_EMAIL_IP: '0' }).loginRateLimit.maxPerEmailIp, 1);
    assert.equal(read({ LOGIN_RATE_LIMIT_WINDOW_MINUTES: 'x' }).loginRateLimit.windowMs, 900000);
  });
});

describe('login rate limit: memory bound', () => {
  it('never tracks more keys than maxKeys, dropping expired then oldest first', () => {
    const store = new FixedWindowStore({ windowMs: 1000, maxKeys: 100 });
    const t0 = Date.now();
    for (let i = 0; i < 50; i += 1) store.hit(`old:${i}`, t0);
    for (let i = 0; i < 1000; i += 1) {
      store.hit(`new:${i}`, t0 + 2000);
      assert.ok(store.size <= 100);
    }
    assert.equal(store.size, 100);
    assert.equal(store.peek('old:0', t0 + 2000).count, 0);
    assert.equal(store.peek('new:999', t0 + 2000).count, 1);
    clearInterval(store.sweeper);
  });
});

describe('login rate limit: wired into the app', () => {
  it('allows 10 failures per email and client, then answers 429 (spoofed X-Forwarded-For ignored)', async () => {
    const user = await newUser();
    for (let i = 0; i < 10; i += 1) {
      const res = await request(app)
        .post('/api/auth/login')
        .set('X-Forwarded-For', `198.51.100.${i}`)
        .send({ email: user.email, password: 'WrongPass1' });
      assert.equal(res.status, 401);
    }
    const limited = await request(app)
      .post('/api/auth/login')
      .set('X-Forwarded-For', '198.51.100.250')
      .send({ email: user.email, password: PASSWORD });
    assert.equal(limited.status, 429);
    assert.equal(limited.body.code, 'RATE_LIMITED');
    assert.ok(Number(limited.headers['retry-after']) > 800);

    const other = await newUser();
    const ok = await request(app).post('/api/auth/login').send({ email: other.email, password: PASSWORD });
    assert.equal(ok.status, 200);
  });

  it('documents the 429 in the OpenAPI spec', async () => {
    const res = await request(app).get('/api-docs.json');
    const responses = res.body.paths['/api/auth/login'].post.responses;
    assert.ok(responses['429']);
    assert.match(responses['429'].description, /Retry-After/);
  });
});
