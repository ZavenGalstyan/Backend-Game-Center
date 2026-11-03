'use strict';

/**
 * Custom game requests: POST (any authenticated user), GET + PATCH status
 * (admin account only) - end to end through Express against an in-memory
 * MongoDB (never the configured database).
 *
 * Note: submissions are rate limited to 5 per user per 15 minutes, so tests
 * use fresh users, except the limiter test.
 *
 * Run with:  npm test
 */

const { describe, it, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const { MongoMemoryServer } = require('mongodb-memory-server');

let mongod;
let mongoose;
let request;
let app;
let GameRequest;
let User;
let signAccessToken;
let admin;
let adminToken;

const PASSWORD = 'Password123';
const bearer = (token) => ({ Authorization: `Bearer ${token}` });

const VALID = Object.freeze({
  firstName: 'Ada',
  lastName: 'Lovelace',
  email: 'ada@example.com',
  description: 'A co-op puzzle game where two players rotate the same maze.',
});

let userSeq = 0;
/** Create a fresh player; returns { user, token }. */
async function newPlayer(username) {
  userSeq += 1;
  const user = await User.create({
    username: username || `request_user_${userSeq}`,
    email: `request${userSeq}@test.local`,
    password: PASSWORD,
    role: 'player',
  });
  return { user, token: signAccessToken(user) };
}

const submit = (token, body) => {
  const req = request(app).post('/api/game-requests');
  if (token) req.set(bearer(token));
  return req.send(body);
};

const list = (token, query = {}) => {
  const req = request(app).get('/api/game-requests').query(query);
  if (token) req.set(bearer(token));
  return req;
};

const setStatus = (token, id, body) => {
  const req = request(app).patch(`/api/game-requests/${id}/status`);
  if (token) req.set(bearer(token));
  return req.send(body);
};

/** Insert requests directly with controlled createdAt (oldest first). */
async function seedRequests(count, makeFields) {
  const { user } = await newPlayer();
  const base = Date.UTC(2026, 0, 1);
  const docs = Array.from({ length: count }, (_, i) => ({
    userId: user._id,
    firstName: `First${i}`,
    lastName: `Last${i}`,
    email: `customer${i}@example.com`,
    description: `Request number ${i} describing a custom game idea.`,
    status: 'pending',
    createdAt: new Date(base + i * 60 * 1000),
    updatedAt: new Date(base + i * 60 * 1000),
    ...(makeFields ? makeFields(i) : {}),
  }));
  await GameRequest.collection.insertMany(docs);
}

before(async () => {
  mongod = await MongoMemoryServer.create();
  process.env.MONGO_URI = mongod.getUri('game_center_test');
  process.env.JWT_SECRET = 'test-secret';
  process.env.NODE_ENV = 'test';
  process.env.BCRYPT_SALT_ROUNDS = '4';

  mongoose = require('mongoose');
  request = require('supertest');
  app = require('../src/app');
  GameRequest = require('../src/models/gameRequest.model');
  User = require('../src/models/user.model');
  ({ signAccessToken } = require('../src/utils/jwt'));

  await mongoose.connect(process.env.MONGO_URI);
  await Promise.all([GameRequest.init(), User.init()]);

  // Mirrors the account created by `npm run seed:admin`.
  admin = await User.create({
    username: 'Admin',
    email: 'admin@test.local',
    password: PASSWORD,
    role: 'admin',
  });
  adminToken = signAccessToken(admin);
});

after(async () => {
  await mongoose.disconnect();
  await mongod.stop();
});

beforeEach(async () => {
  await GameRequest.deleteMany({});
});

describe('POST /api/game-requests', () => {
  it('stores the request for the authenticated user and returns 201', async () => {
    const { user, token } = await newPlayer();
    const res = await submit(token, VALID);

    assert.equal(res.status, 201, JSON.stringify(res.body));
    assert.equal(res.body.success, true);
    const data = res.body.data;
    assert.equal(data.userId, user.id);
    assert.equal(data.firstName, VALID.firstName);
    assert.equal(data.lastName, VALID.lastName);
    assert.equal(data.email, VALID.email);
    assert.equal(data.description, VALID.description);
    assert.equal(data.status, 'pending');
    assert.ok(data.id);
    assert.ok(data.createdAt);
    assert.ok(data.updatedAt);
    assert.equal(data._id, undefined);
    assert.equal(data.__v, undefined);

    const stored = await GameRequest.findById(data.id).lean();
    assert.ok(stored, 'request was saved in MongoDB');
    assert.equal(String(stored.userId), user.id);
    assert.equal(stored.status, 'pending');
  });

  it('trims fields and lower-cases the email', async () => {
    const { token } = await newPlayer();
    const res = await submit(token, {
      firstName: '  Ada  ',
      lastName: '\tLovelace\n',
      email: '  Ada@Example.COM ',
      description: `   ${VALID.description}   `,
    });

    assert.equal(res.status, 201, JSON.stringify(res.body));
    assert.equal(res.body.data.firstName, 'Ada');
    assert.equal(res.body.data.lastName, 'Lovelace');
    assert.equal(res.body.data.email, 'ada@example.com');
    assert.equal(res.body.data.description, VALID.description);
  });

  it('ignores userId and status sent in the body', async () => {
    const { user, token } = await newPlayer();
    const { user: other } = await newPlayer();
    const res = await submit(token, { ...VALID, userId: other.id, status: 'completed' });

    assert.equal(res.status, 201, JSON.stringify(res.body));
    assert.equal(res.body.data.userId, user.id);
    assert.equal(res.body.data.status, 'pending');
  });

  it('returns 401 without a token and stores nothing', async () => {
    const res = await submit(null, VALID);
    assert.equal(res.status, 401);
    assert.equal(res.body.success, false);
    assert.equal(await GameRequest.countDocuments(), 0);
  });

  it('returns 401 with an invalid token', async () => {
    const res = await submit('not-a-jwt', VALID);
    assert.equal(res.status, 401);
  });

  const invalidCases = [
    ['missing firstName', { firstName: undefined }, 'firstName'],
    ['short firstName', { firstName: 'A' }, 'firstName'],
    ['whitespace-only firstName', { firstName: '   ' }, 'firstName'],
    ['long lastName', { lastName: 'x'.repeat(101) }, 'lastName'],
    ['non-string lastName', { lastName: 12345 }, 'lastName'],
    ['invalid email', { email: 'not-an-email' }, 'email'],
    ['missing email', { email: undefined }, 'email'],
    ['short description', { description: 'Too short' }, 'description'],
    ['description padded to 20 with spaces', { description: '   short text     ' }, 'description'],
    ['long description', { description: 'x'.repeat(2001) }, 'description'],
  ];

  for (const [name, override, field] of invalidCases) {
    it(`returns 400 for ${name}`, async () => {
      const { token } = await newPlayer();
      const res = await submit(token, { ...VALID, ...override });

      assert.equal(res.status, 400, JSON.stringify(res.body));
      assert.equal(res.body.message, 'Validation failed');
      assert.ok(
        res.body.errors.some((e) => e.field === field),
        `expected an error for ${field}: ${JSON.stringify(res.body.errors)}`
      );
      assert.equal(await GameRequest.countDocuments(), 0);
    });
  }

  it('accepts the exact length boundaries', async () => {
    const { token } = await newPlayer();
    const res = await submit(token, {
      firstName: 'Al',
      lastName: 'x'.repeat(100),
      email: 'a@b.co',
      description: 'x'.repeat(20),
    });
    assert.equal(res.status, 201, JSON.stringify(res.body));

    const res2 = await submit(token, { ...VALID, description: 'x'.repeat(2000) });
    assert.equal(res2.status, 201, JSON.stringify(res2.body));
  });

  it('rate limits a user after 5 submissions', async () => {
    const { token } = await newPlayer();
    for (let i = 0; i < 5; i += 1) {
      const ok = await submit(token, VALID);
      assert.equal(ok.status, 201, JSON.stringify(ok.body));
    }
    const res = await submit(token, VALID);
    assert.equal(res.status, 429);
    assert.equal(res.body.code, 'RATE_LIMITED');
    assert.ok(res.headers['retry-after']);
    assert.equal(await GameRequest.countDocuments(), 5);

    // Another user is unaffected.
    const { token: other } = await newPlayer();
    assert.equal((await submit(other, VALID)).status, 201);
  });
});

describe('GET /api/game-requests (admin)', () => {
  it('returns 200 with all fields for the Admin account', async () => {
    const { user, token } = await newPlayer();
    await submit(token, VALID);

    const res = await list(adminToken);
    assert.equal(res.status, 200, JSON.stringify(res.body));
    assert.equal(res.body.data.requests.length, 1);
    const item = res.body.data.requests[0];
    for (const key of [
      'id',
      'userId',
      'firstName',
      'lastName',
      'email',
      'description',
      'status',
      'createdAt',
      'updatedAt',
    ]) {
      assert.ok(key in item, `missing ${key}`);
    }
    assert.equal(item.userId, user.id);
    assert.deepEqual(res.body.data.pagination, {
      page: 1,
      limit: 10,
      total: 1,
      totalPages: 1,
      hasNextPage: false,
      hasPrevPage: false,
    });
  });

  it('returns 401 without a token', async () => {
    assert.equal((await list(null)).status, 401);
  });

  it('returns 403 for other authenticated accounts', async () => {
    const { token } = await newPlayer();
    const res = await list(token);
    assert.equal(res.status, 403);
    assert.equal(res.body.success, false);
  });

  it('returns 403 for a non-admin account whose username looks like Admin', async () => {
    const { token: lower } = await newPlayer('admin');
    assert.equal((await list(lower)).status, 403);

    // Even an account literally named "Admin" gets no access without the
    // server-side admin role (simulated by moving the real admin aside).
    await User.updateOne({ _id: admin._id }, { username: 'Admin_original' });
    try {
      const { token: impostor } = await newPlayer('Admin');
      assert.equal((await list(impostor)).status, 403);
      assert.equal((await setStatus(impostor, new mongoose.Types.ObjectId(), { status: 'completed' })).status, 403);
    } finally {
      await User.deleteOne({ username: 'Admin', role: 'player' });
      await User.updateOne({ _id: admin._id }, { username: 'Admin' });
    }
  });

  it('returns requests newest first with page-based pagination', async () => {
    await seedRequests(25);

    const page1 = await list(adminToken, { limit: 10 });
    assert.equal(page1.status, 200);
    assert.deepEqual(
      page1.body.data.requests.map((r) => r.firstName),
      Array.from({ length: 10 }, (_, i) => `First${24 - i}`)
    );
    assert.deepEqual(page1.body.data.pagination, {
      page: 1,
      limit: 10,
      total: 25,
      totalPages: 3,
      hasNextPage: true,
      hasPrevPage: false,
    });

    const page3 = await list(adminToken, { page: 3, limit: 10 });
    assert.deepEqual(
      page3.body.data.requests.map((r) => r.firstName),
      ['First4', 'First3', 'First2', 'First1', 'First0']
    );
    assert.equal(page3.body.data.pagination.hasNextPage, false);
    assert.equal(page3.body.data.pagination.hasPrevPage, true);

    const beyond = await list(adminToken, { page: 9, limit: 10 });
    assert.equal(beyond.body.data.requests.length, 0);
    assert.equal(beyond.body.data.pagination.total, 25);
  });

  it('searches first name, last name, email and description case-insensitively', async () => {
    await seedRequests(5, (i) =>
      [
        { firstName: 'Zelda' },
        { lastName: 'McZeldaface' },
        { email: 'zelda.fan@example.com' },
        { description: 'Something inspired by ZELDA style dungeons.' },
        {},
      ][i]
    );

    const res = await list(adminToken, { search: 'zelda' });
    assert.equal(res.status, 200);
    assert.equal(res.body.data.pagination.total, 4);
    assert.ok(res.body.data.requests.every((r) => r.firstName !== 'First4'));

    const byEmail = await list(adminToken, { search: 'customer4@' });
    assert.deepEqual(byEmail.body.data.requests.map((r) => r.firstName), ['First4']);
  });

  it('treats search as literal text, not a regex', async () => {
    await seedRequests(3);
    const res = await list(adminToken, { search: '.*' });
    assert.equal(res.status, 200);
    assert.equal(res.body.data.pagination.total, 0);
  });

  it('filters by status and combines with search', async () => {
    const statuses = ['pending', 'reviewing', 'contacted', 'completed', 'rejected'];
    await seedRequests(10, (i) => ({ status: statuses[i % 5] }));

    const reviewing = await list(adminToken, { status: 'reviewing' });
    assert.equal(reviewing.status, 200);
    assert.deepEqual(
      reviewing.body.data.requests.map((r) => r.firstName),
      ['First6', 'First1']
    );
    assert.ok(reviewing.body.data.requests.every((r) => r.status === 'reviewing'));

    const combined = await list(adminToken, { status: 'reviewing', search: 'First6' });
    assert.deepEqual(combined.body.data.requests.map((r) => r.firstName), ['First6']);
  });

  const badQueries = [
    { page: 0 },
    { page: 'abc' },
    { limit: 0 },
    { limit: 101 },
    { status: 'archived' },
    { search: 'x'.repeat(101) },
  ];
  for (const q of badQueries) {
    it(`returns 400 for query ${JSON.stringify(q).slice(0, 40)}`, async () => {
      const res = await list(adminToken, q);
      assert.equal(res.status, 400, JSON.stringify(res.body));
    });
  }
});

describe('PATCH /api/game-requests/:id/status (admin)', () => {
  async function createOne() {
    const { token } = await newPlayer();
    const res = await submit(token, VALID);
    assert.equal(res.status, 201);
    return res.body.data;
  }

  it('updates every allowed status and returns the updated request', async () => {
    const created = await createOne();
    for (const status of ['reviewing', 'contacted', 'completed', 'rejected', 'pending']) {
      const res = await setStatus(adminToken, created.id, { status });
      assert.equal(res.status, 200, JSON.stringify(res.body));
      assert.equal(res.body.data.id, created.id);
      assert.equal(res.body.data.status, status);
      assert.equal(res.body.data.firstName, VALID.firstName);
      assert.equal((await GameRequest.findById(created.id).lean()).status, status);
    }
  });

  it('only changes status, even when other fields are sent', async () => {
    const created = await createOne();
    const res = await setStatus(adminToken, created.id, {
      status: 'reviewing',
      firstName: 'Hacked',
      userId: admin.id,
    });
    assert.equal(res.status, 200);
    assert.equal(res.body.data.firstName, VALID.firstName);
    assert.equal(res.body.data.userId, created.userId);
  });

  it('returns 400 for an invalid or missing status', async () => {
    const created = await createOne();
    assert.equal((await setStatus(adminToken, created.id, { status: 'archived' })).status, 400);
    assert.equal((await setStatus(adminToken, created.id, {})).status, 400);
    assert.equal((await GameRequest.findById(created.id).lean()).status, 'pending');
  });

  it('returns 400 for an invalid id and 404 for an unknown one', async () => {
    assert.equal((await setStatus(adminToken, 'nope', { status: 'reviewing' })).status, 400);
    const res = await setStatus(adminToken, new mongoose.Types.ObjectId(), { status: 'reviewing' });
    assert.equal(res.status, 404);
    assert.equal(res.body.message, 'Game request not found');
  });

  it('returns 401 without a token and 403 for non-admin accounts', async () => {
    const created = await createOne();
    const { token } = await newPlayer();
    assert.equal((await setStatus(null, created.id, { status: 'reviewing' })).status, 401);
    assert.equal((await setStatus(token, created.id, { status: 'reviewing' })).status, 403);
    assert.equal((await GameRequest.findById(created.id).lean()).status, 'pending');
  });
});

describe('existing auth', () => {
  it('GET /api/auth/me returns the username', async () => {
    const res = await request(app).get('/api/auth/me').set(bearer(adminToken));
    assert.equal(res.status, 200);
    assert.equal(res.body.data.user.username, 'Admin');
    assert.equal(res.body.data.user.role, 'admin');
  });
});
