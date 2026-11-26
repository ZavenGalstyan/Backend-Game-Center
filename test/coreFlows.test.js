'use strict';

/**
 * End-to-end checks for flows without a dedicated test file: auth (register,
 * login, password change), admin permissions, game-type and game CRUD, likes
 * and error responses. Runs against an in-memory MongoDB.
 *
 * Run with:  npm test
 */

const { describe, it, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const os = require('node:os');
const path = require('node:path');
const { MongoMemoryServer } = require('mongodb-memory-server');

let mongod;
let mongoose;
let request;
let app;
let Game;
let GameType;
let GameLike;
let GameRating;
let GameComment;
let User;
let signAccessToken;
let adminToken;
let actionId;

const bearer = (token) => ({ Authorization: `Bearer ${token}` });

let seq = 0;
async function newPlayer() {
  seq += 1;
  const user = await User.create({
    username: `flow_player_${seq}`,
    email: `flow${seq}@test.local`,
    password: 'Password123',
    role: 'player',
  });
  return { user, token: signAccessToken(user) };
}

async function createGame(name = 'Flow Game') {
  const res = await request(app)
    .post('/api/games')
    .set(bearer(adminToken))
    .send({ name, description: 'A flow test game.', mainCategory: actionId });
  assert.equal(res.status, 201, JSON.stringify(res.body));
  return res.body.data;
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
  Game = require('../src/models/game.model');
  GameType = require('../src/models/gameType.model');
  GameLike = require('../src/models/gameLike.model');
  GameRating = require('../src/models/gameRating.model');
  GameComment = require('../src/models/gameComment.model');
  User = require('../src/models/user.model');
  ({ signAccessToken } = require('../src/utils/jwt'));

  await mongoose.connect(process.env.MONGO_URI);
  await Promise.all(
    [Game, GameType, GameLike, GameRating, GameComment, User].map((m) => m.init())
  );

  const admin = await User.create({
    username: 'flow_admin',
    email: 'flow-admin@test.local',
    password: 'Password123',
    role: 'admin',
  });
  adminToken = signAccessToken(admin);
  actionId = String((await GameType.create({ name: 'Action', slug: 'action' }))._id);
});

after(async () => {
  await mongoose.disconnect();
  await mongod.stop();
});

beforeEach(async () => {
  await Promise.all([
    Game.deleteMany({}),
    GameLike.deleteMany({}),
    GameRating.deleteMany({}),
    GameComment.deleteMany({}),
  ]);
});

describe('auth flows', () => {
  it('registers, rejects duplicates and never accepts a client role', async () => {
    const withRole = await request(app)
      .post('/api/auth/register')
      .send({ username: 'sneaky', email: 'sneaky@test.local', password: 'Password123', role: 'admin' });
    assert.equal(withRole.status, 400);
    assert.equal(await User.countDocuments({ username: 'sneaky' }), 0);

    const res = await request(app)
      .post('/api/auth/register')
      .send({ username: 'newcomer', email: 'New@Test.local', password: 'Password123' });
    assert.equal(res.status, 201, JSON.stringify(res.body));
    assert.equal(res.body.data.user.role, 'player');
    assert.equal(res.body.data.user.email, 'new@test.local');
    assert.equal(res.body.data.user.password, undefined);

    const dupEmail = await request(app)
      .post('/api/auth/register')
      .send({ username: 'someone', email: 'new@test.local', password: 'Password123' });
    assert.equal(dupEmail.status, 409);
    const dupName = await request(app)
      .post('/api/auth/register')
      .send({ username: 'NEWCOMER', email: 'other@test.local', password: 'Password123' });
    assert.equal(dupName.status, 409);
  });

  it('logs in, returns a working token, and gives one message for every failure', async () => {
    await request(app)
      .post('/api/auth/register')
      .send({ username: 'login_user', email: 'login@test.local', password: 'Password123' })
      .expect(201);

    const ok = await request(app)
      .post('/api/auth/login')
      .send({ email: 'LOGIN@test.local', password: 'Password123' });
    assert.equal(ok.status, 200);
    assert.equal(ok.body.data.tokenType, 'Bearer');
    const me = await request(app).get('/api/auth/me').set(bearer(ok.body.data.accessToken));
    assert.equal(me.status, 200);
    assert.equal(me.body.data.user.username, 'login_user');

    const wrong = await request(app)
      .post('/api/auth/login')
      .send({ email: 'login@test.local', password: 'WrongPassword1' });
    const unknown = await request(app)
      .post('/api/auth/login')
      .send({ email: 'nobody@test.local', password: 'Password123' });
    assert.equal(wrong.status, 401);
    assert.deepEqual(wrong.body, unknown.body);
    assert.equal(wrong.body.message, 'Invalid email or password');
  });

  it('runs bcrypt for unknown emails and wrong passwords alike (no per-request hashing)', async () => {
    const bcrypt = require('bcrypt');
    const { user } = await newPlayer();
    const storedHash = (await User.findById(user._id).select('+password')).password;

    const realCompare = bcrypt.compare;
    const realHash = bcrypt.hash;
    const compared = [];
    let hashed = 0;
    bcrypt.compare = (candidate, hash) => {
      compared.push(hash);
      return realCompare.call(bcrypt, candidate, hash);
    };
    bcrypt.hash = (...args) => {
      hashed += 1;
      return realHash.apply(bcrypt, args);
    };
    let unknown;
    let wrong;
    try {
      unknown = await request(app)
        .post('/api/auth/login')
        .send({ email: 'ghost@test.local', password: 'Password123' });
      wrong = await request(app)
        .post('/api/auth/login')
        .send({ email: user.email, password: 'WrongPassword1' });
    } finally {
      bcrypt.compare = realCompare;
      bcrypt.hash = realHash;
    }

    assert.equal(unknown.status, 401);
    assert.equal(wrong.status, 401);
    assert.deepEqual(unknown.body, wrong.body);
    assert.deepEqual(compared, [User.DUMMY_PASSWORD_HASH, storedHash]);
    assert.equal(hashed, 0);
  });

  it('answers non-string passwords with the same 401 for known and unknown emails', async () => {
    const { user } = await newPlayer();
    for (const password of [12345678, ['Password123'], { $ne: null }, true]) {
      const known = await request(app).post('/api/auth/login').send({ email: user.email, password });
      const unknown = await request(app)
        .post('/api/auth/login')
        .send({ email: 'ghost@test.local', password });
      assert.equal(known.status, 401, JSON.stringify(password));
      assert.deepEqual(known.body, unknown.body);
      assert.equal(known.body.message, 'Invalid email or password');
    }
  });

  it('uses a valid cost-12 dummy hash that no password matches', async () => {
    const bcrypt = require('bcrypt');
    assert.equal(bcrypt.getRounds(User.DUMMY_PASSWORD_HASH), 12);
    for (const guess of ['', 'Password123', 'password', User.DUMMY_PASSWORD_HASH]) {
      assert.equal(await bcrypt.compare(guess, User.DUMMY_PASSWORD_HASH), false);
    }
    assert.equal(await User.compareDummyPassword('anything'), false);
  });

  it('never authenticates an unknown email, even if the dummy comparison matched', async () => {
    const bcrypt = require('bcrypt');
    const realCompare = bcrypt.compare;
    bcrypt.compare = async () => true;
    try {
      const res = await request(app)
        .post('/api/auth/login')
        .send({ email: 'ghost@test.local', password: 'Password123' });
      assert.equal(res.status, 401);
      assert.equal(res.body.message, 'Invalid email or password');
      assert.equal(res.body.data, undefined);
    } finally {
      bcrypt.compare = realCompare;
    }
  });

  it('changes the password: old one stops working, new one works', async () => {
    const { user, token } = await newPlayer();
    const res = await request(app)
      .patch('/api/auth/change-password')
      .set(bearer(token))
      .send({ currentPassword: 'Password123', newPassword: 'NewPassword456' });
    assert.equal(res.status, 200, JSON.stringify(res.body));
    assert.ok(res.body.data.accessToken);

    const bad = await request(app)
      .patch('/api/auth/change-password')
      .set(bearer(token))
      .send({ currentPassword: 'Password123', newPassword: 'Another789' });
    assert.equal(bad.status, 401);

    await request(app)
      .post('/api/auth/login')
      .send({ email: user.email, password: 'Password123' })
      .expect(401);
    await request(app)
      .post('/api/auth/login')
      .send({ email: user.email, password: 'NewPassword456' })
      .expect(200);
  });

  it('rejects missing, malformed and orphaned tokens', async () => {
    assert.equal((await request(app).get('/api/auth/me')).status, 401);
    assert.equal(
      (await request(app).get('/api/auth/me').set(bearer('not.a.token'))).status,
      401
    );
    const { user, token } = await newPlayer();
    await User.deleteOne({ _id: user._id });
    const orphan = await request(app).get('/api/auth/me').set(bearer(token));
    assert.equal(orphan.status, 401);
    assert.equal(orphan.body.message, 'The user for this token no longer exists');
  });

  it('keeps bcrypt cost 12 as the default', () => {
    // Fresh process outside the repo so no local .env can set the value.
    const envModule = JSON.stringify(path.join(__dirname, '..', 'src', 'config', 'env'));
    const out = execFileSync(
      process.execPath,
      ['-e', `console.log(require(${envModule}).bcryptSaltRounds)`],
      {
        cwd: os.tmpdir(),
        env: { PATH: process.env.PATH, MONGO_URI: 'mongodb://unused', JWT_SECRET: 'x' },
      }
    );
    assert.equal(String(out).trim(), '12');
  });
});

describe('admin permissions', () => {
  it('blocks guests (401) and players (403) from admin endpoints', async () => {
    const { token } = await newPlayer();
    const game = await createGame();
    const cases = [
      ['post', '/api/games', { name: 'X game', description: 'desc', mainCategory: actionId }],
      ['patch', `/api/games/${game.id}`, { name: 'Renamed' }],
      ['delete', `/api/games/${game.id}`],
      ['post', '/api/game-types', { name: 'Sports', slug: 'sports' }],
      ['patch', `/api/game-types/${actionId}`, { name: 'Act' }],
      ['delete', `/api/game-types/${actionId}`],
      ['get', '/api/users'],
      ['get', '/api/game-requests'],
    ];
    for (const [method, url, body] of cases) {
      const guest = await request(app)[method](url).send(body);
      assert.equal(guest.status, 401, `${method} ${url} guest`);
      const player = await request(app)[method](url).set(bearer(token)).send(body);
      assert.equal(player.status, 403, `${method} ${url} player`);
    }
    assert.equal(await Game.countDocuments(), 1);
    assert.equal((await GameType.findById(actionId)).name, 'Action');
  });

  it('lets admins list users', async () => {
    const res = await request(app).get('/api/users').set(bearer(adminToken));
    assert.equal(res.status, 200);
    assert.ok(Array.isArray(res.body.data.users));
  });
});

describe('game type CRUD', () => {
  it('creates, rejects case-insensitive duplicates, updates and deletes', async () => {
    const created = await request(app)
      .post('/api/game-types')
      .set(bearer(adminToken))
      .send({ name: 'Sports', slug: 'Sports' });
    assert.equal(created.status, 201);
    assert.equal(created.body.data.slug, 'sports');
    const id = created.body.data.id;

    await request(app)
      .post('/api/game-types')
      .set(bearer(adminToken))
      .send({ name: 'SPORTS', slug: 'other' })
      .expect(409);

    const updated = await request(app)
      .patch(`/api/game-types/${id}`)
      .set(bearer(adminToken))
      .send({ name: 'Sport Games' });
    assert.equal(updated.status, 200);
    assert.equal((await request(app).get(`/api/game-types/${id}`)).body.data.name, 'Sport Games');

    await request(app).delete(`/api/game-types/${id}`).set(bearer(adminToken)).expect(200);
    await request(app).get(`/api/game-types/${id}`).expect(404);
    await request(app).patch(`/api/game-types/${id}`).set(bearer(adminToken)).send({ name: 'Zz' }).expect(404);
  });

  it('refuses to delete a category that games still use', async () => {
    await createGame();
    const res = await request(app).delete(`/api/game-types/${actionId}`).set(bearer(adminToken));
    assert.equal(res.status, 409);
    assert.ok(await GameType.findById(actionId));
  });
});

describe('game CRUD', () => {
  it('creates, reads, updates and deletes with cascades', async () => {
    const game = await createGame('Lifecycle');
    const { user, token } = await newPlayer();
    await request(app).post(`/api/games/${game.id}/like`).set(bearer(token)).expect(200);
    await request(app)
      .post(`/api/games/${game.id}/ratings`)
      .set(bearer(token))
      .send({ rating: 4 })
      .expect(201);
    await request(app)
      .post(`/api/games/${game.id}/comments`)
      .set(bearer(token))
      .send({ content: 'Nice' })
      .expect(201);

    const updated = await request(app)
      .patch(`/api/games/${game.id}`)
      .set(bearer(adminToken))
      .send({ name: 'Lifecycle 2' });
    assert.equal(updated.status, 200);
    assert.equal(updated.body.data.name, 'Lifecycle 2');
    assert.equal(updated.body.data.averageRating, 4);
    assert.equal(updated.body.data.mainCategory.name, 'Action');

    await request(app).delete(`/api/games/${game.id}`).set(bearer(adminToken)).expect(200);
    await request(app).get(`/api/games/${game.id}`).expect(404);
    assert.equal(await GameLike.countDocuments({ user: user._id }), 0);
    assert.equal(await GameRating.countDocuments({ game: game.id }), 0);
    assert.equal(await GameComment.countDocuments({ game: game.id }), 0);
    await request(app).delete(`/api/games/${game.id}`).set(bearer(adminToken)).expect(404);
  });

  it('validates categories on create', async () => {
    const res = await request(app)
      .post('/api/games')
      .set(bearer(adminToken))
      .send({ name: 'Bad', description: 'desc', mainCategory: '000000000000000000000000' });
    assert.equal(res.status, 400);
    assert.deepEqual(res.body.errors, [{ field: 'mainCategory', message: 'Category not found' }]);
  });
});

describe('likes', () => {
  it('likes and unlikes idempotently with consistent status and count', async () => {
    const game = await createGame();
    const a = await newPlayer();
    const b = await newPlayer();
    const status = async (token) =>
      (await request(app).get(`/api/games/${game.id}/like`).set(bearer(token))).body.data.liked;
    const count = async () =>
      (await request(app).get(`/api/games/${game.id}/likes/count`)).body.data.count;

    assert.equal(await status(a.token), false);
    await request(app).post(`/api/games/${game.id}/like`).set(bearer(a.token)).expect(200);
    await request(app).post(`/api/games/${game.id}/like`).set(bearer(a.token)).expect(200);
    await request(app).post(`/api/games/${game.id}/like`).set(bearer(b.token)).expect(200);
    assert.equal(await status(a.token), true);
    assert.equal(await count(), 2);

    await request(app).delete(`/api/games/${game.id}/like`).set(bearer(a.token)).expect(200);
    await request(app).delete(`/api/games/${game.id}/like`).set(bearer(a.token)).expect(200);
    assert.equal(await status(a.token), false);
    assert.equal(await count(), 1);

    const liked = await request(app).get('/api/users/me/liked-games').set(bearer(b.token));
    assert.deepEqual(
      liked.body.data.map((g) => g.id),
      [game.id]
    );
    assert.equal((await request(app).get(`/api/games/${game.id}/like`)).status, 401);
  });

  it('records exactly one like under concurrent requests', async () => {
    const game = await createGame();
    const { user, token } = await newPlayer();
    const results = await Promise.all(
      Array.from({ length: 5 }, () =>
        request(app).post(`/api/games/${game.id}/like`).set(bearer(token))
      )
    );
    results.forEach((r) => assert.equal(r.status, 200));
    assert.equal(await GameLike.countDocuments({ user: user._id, game: game.id }), 1);
  });
});

describe('error responses', () => {
  it('uses the standard error shape', async () => {
    const notFound = await request(app).get('/api/nope');
    assert.equal(notFound.status, 404);
    assert.deepEqual(notFound.body, { success: false, message: 'Route not found: GET /api/nope' });

    const badId = await request(app).get('/api/games/not-an-id');
    assert.equal(badId.status, 400);
    assert.equal(badId.body.success, false);
    assert.ok(Array.isArray(badId.body.errors));

    const badJson = await request(app)
      .post('/api/auth/login')
      .set('Content-Type', 'application/json')
      .send('{"email":');
    assert.equal(badJson.status, 400);
    assert.equal(badJson.body.message, 'Malformed JSON in request body');

    const badCategory = await request(app).get('/api/games?categoryId=xyz');
    assert.equal(badCategory.status, 400);
  });
});
