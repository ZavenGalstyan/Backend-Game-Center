'use strict';

/**
 * Regression tests for the performance work: category cache (hits,
 * invalidation, concurrency, failures, bounds), parallelised reads (same
 * responses, same 404s), the raised games page limit, HTTP caching headers
 * and lazily built Swagger docs. Runs against an in-memory MongoDB.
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
let Game;
let GameType;
let GameLike;
let GameRating;
let GameComment;
let User;
let gameTypeCache;
let signAccessToken;
let adminToken;
let playerToken;
let player;
const cat = {}; // slug -> id string

/** Mongoose operations issued, as "collection.method". */
let ops = [];
const opsOn = (collection) => ops.filter((o) => o.startsWith(`${collection}.`));

const bearer = (token) => ({ Authorization: `Bearer ${token}` });
const MISSING_ID = '000000000000000000000000';

const GAME_KEYS = [
  'averageRating',
  'createdAt',
  'description',
  'id',
  'mainCategory',
  'name',
  'ratingsCount',
  'secondaryCategories',
  'type',
  'updatedAt',
];

async function createGame(body) {
  const res = await request(app).post('/api/games').set(bearer(adminToken)).send(body);
  assert.equal(res.status, 201, JSON.stringify(res.body));
  return res.body.data;
}

const newGame = (name, extra = {}) =>
  createGame({ name, description: 'A test game.', mainCategory: cat.action, ...extra });

async function setCreatedAt(id, iso) {
  await Game.collection.updateOne(
    { _id: new mongoose.Types.ObjectId(id) },
    { $set: { createdAt: new Date(iso) } }
  );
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
  gameTypeCache = require('../src/services/gameTypeCache.service');
  ({ signAccessToken } = require('../src/utils/jwt'));

  await mongoose.connect(process.env.MONGO_URI);
  await Promise.all(
    [Game, GameType, GameLike, GameRating, GameComment, User].map((m) => m.init())
  );
  mongoose.set('debug', (collection, method) => ops.push(`${collection}.${method}`));

  const admin = await User.create({
    username: 'admin_perf',
    email: 'admin@perf.local',
    password: 'Password123',
    role: 'admin',
  });
  adminToken = signAccessToken(admin);
  player = await User.create({
    username: 'player_perf',
    email: 'player@perf.local',
    password: 'Password123',
    role: 'player',
  });
  playerToken = signAccessToken(player);
});

after(async () => {
  await mongoose.disconnect();
  await mongod.stop();
});

beforeEach(async () => {
  await Promise.all([
    Game.deleteMany({}),
    GameType.deleteMany({}),
    GameLike.deleteMany({}),
    GameRating.deleteMany({}),
    GameComment.deleteMany({}),
  ]);
  for (const [name, slug] of [
    ['Action', 'action'],
    ['Horror', 'horror'],
    ['Puzzle', 'puzzle'],
  ]) {
    const t = await GameType.create({ name, slug });
    cat[slug] = t._id.toString();
  }
  gameTypeCache.invalidate();
  ops = [];
});

/* -------------------------------------------------------------------------- */

describe('category cache', () => {
  it('serves repeated reads from memory', async () => {
    const first = await request(app).get('/api/game-types');
    assert.equal(first.status, 200);
    assert.deepEqual(
      first.body.data.map((t) => t.slug),
      ['action', 'horror', 'puzzle']
    );
    assert.equal(opsOn('gametypes').length, 1);

    ops = [];
    const second = await request(app).get('/api/game-types');
    assert.deepEqual(second.body.data, first.body.data);
    await request(app).get(`/api/game-types/${cat.horror}`).expect(200);
    await newGame('Cached');
    ops = [];
    await request(app).get('/api/games').expect(200);
    assert.equal(opsOn('gametypes').length, 0);
  });

  it('keeps the public game-type shape and case-insensitive name order', async () => {
    await GameType.create({ name: 'arcade', slug: 'arcade' });
    gameTypeCache.invalidate();
    const res = await request(app).get('/api/game-types');
    assert.deepEqual(
      res.body.data.map((t) => t.name),
      ['Action', 'arcade', 'Horror', 'Puzzle']
    );
    for (const t of res.body.data) {
      assert.deepEqual(Object.keys(t).sort(), ['createdAt', 'id', 'name', 'slug', 'updatedAt']);
    }
  });

  it('shares one database load between concurrent requests', async () => {
    await newGame('Concurrent');
    gameTypeCache.invalidate();
    ops = [];
    const responses = await Promise.all([
      ...Array.from({ length: 5 }, () => request(app).get('/api/game-types')),
      ...Array.from({ length: 5 }, () => request(app).get('/api/games')),
    ]);
    responses.forEach((r) => assert.equal(r.status, 200));
    assert.equal(opsOn('gametypes').length, 1);
  });

  it('shows created, renamed and deleted categories immediately', async () => {
    await request(app).get('/api/game-types').expect(200); // warm the cache

    const created = await request(app)
      .post('/api/game-types')
      .set(bearer(adminToken))
      .send({ name: 'Racing', slug: 'racing' });
    assert.equal(created.status, 201);
    let list = await request(app).get('/api/game-types');
    assert.ok(list.body.data.some((t) => t.slug === 'racing'));

    const game = await newGame('Renamed', { secondaryCategories: [created.body.data.id] });
    const renamed = await request(app)
      .patch(`/api/game-types/${created.body.data.id}`)
      .set(bearer(adminToken))
      .send({ name: 'Street Racing' });
    assert.equal(renamed.status, 200);
    const fetched = await request(app).get(`/api/games/${game.id}`);
    assert.equal(fetched.body.data.secondaryCategories[0].name, 'Street Racing');
    list = await request(app).get('/api/games');
    assert.equal(list.body.data[0].secondaryCategories[0].name, 'Street Racing');

    await request(app).delete(`/api/games/${game.id}`).set(bearer(adminToken)).expect(200);
    await request(app)
      .delete(`/api/game-types/${created.body.data.id}`)
      .set(bearer(adminToken))
      .expect(200);
    list = await request(app).get('/api/game-types');
    assert.ok(!list.body.data.some((t) => t.slug === 'racing'));
    await request(app).get(`/api/game-types/${created.body.data.id}`).expect(404);
  });

  it('converges to the database state under concurrent writes and reads', async () => {
    const game = await newGame('Stress', { secondaryCategories: [cat.horror] });
    const traffic = [];
    for (let i = 0; i < 15; i += 1) {
      traffic.push(
        request(app)
          .patch(`/api/game-types/${cat.horror}`)
          .set(bearer(adminToken))
          .send({ name: `Horror v${i}` }),
        request(app).get('/api/game-types'),
        request(app).get(`/api/games/${game.id}`),
        request(app).get(`/api/games?categoryId=${cat.horror}`)
      );
    }
    for (const res of await Promise.all(traffic)) assert.equal(res.status, 200);

    const stored = (await GameType.findById(cat.horror).lean()).name;
    const list = await request(app).get('/api/game-types');
    assert.equal(list.body.data.find((t) => t.id === cat.horror).name, stored);
    const single = await request(app).get(`/api/games/${game.id}`);
    assert.equal(single.body.data.secondaryCategories[0].name, stored);
  });

  it('does not invalidate on failed category writes', async () => {
    await request(app).get('/api/game-types').expect(200);
    ops = [];
    await request(app)
      .post('/api/game-types')
      .set(bearer(adminToken))
      .send({ name: 'ACTION', slug: 'other' })
      .expect(409);
    ops = [];
    await request(app).get('/api/game-types').expect(200);
    assert.equal(opsOn('gametypes').length, 0);
  });

  it('resolves categories created outside this process', async () => {
    await request(app).get('/api/game-types').expect(200); // warm, without the new one
    const outside = await GameType.create({ name: 'Outside', slug: 'outside' });
    await Game.create({ name: 'Out of band', description: 'x'.repeat(10), mainCategory: outside._id });

    const res = await request(app).get('/api/games');
    assert.deepEqual(res.body.data[0].mainCategory, {
      id: String(outside._id),
      name: 'Outside',
      slug: 'outside',
    });
    // The stale snapshot was dropped, so the list now includes it too.
    const list = await request(app).get('/api/game-types');
    assert.ok(list.body.data.some((t) => t.slug === 'outside'));
  });

  it('matches populate for categories that no longer exist, without re-querying', async () => {
    const ghostMain = new mongoose.Types.ObjectId();
    const ghostSecondary = new mongoose.Types.ObjectId();
    await Game.collection.insertOne({
      name: 'Dangling',
      description: 'Refers to deleted categories',
      mainCategory: ghostMain,
      typeId: ghostMain,
      secondaryCategories: [ghostSecondary, new mongoose.Types.ObjectId(cat.puzzle)],
      createdAt: new Date(),
      updatedAt: new Date(),
    });

    const res = await request(app).get('/api/games');
    const g = res.body.data[0];
    assert.deepEqual(g.mainCategory, { id: String(ghostMain) });
    assert.deepEqual(g.type, { id: String(ghostMain) });
    assert.deepEqual(g.secondaryCategories, [{ id: cat.puzzle, name: 'Puzzle', slug: 'puzzle' }]);

    ops = [];
    await request(app).get('/api/games').expect(200);
    assert.equal(opsOn('gametypes').length, 0);
  });

  it('does not cache a failed load', async () => {
    const realFind = GameType.find;
    GameType.find = () => ({
      select: () => ({ lean: () => Promise.reject(new Error('simulated outage')) }),
    });
    try {
      const failed = await request(app).get('/api/game-types');
      assert.equal(failed.status, 500);
      assert.equal(failed.body.success, false);
      assert.equal(failed.headers['cache-control'], undefined);
    } finally {
      GameType.find = realFind;
    }
    const ok = await request(app).get('/api/game-types');
    assert.equal(ok.status, 200);
    assert.equal(ok.body.data.length, 3);
  });

  it('never stores a load that was overtaken by an invalidation', async () => {
    const inFlight = gameTypeCache.listCategories();
    gameTypeCache.invalidate();
    await GameType.create({ name: 'Late', slug: 'late' });
    await inFlight;
    const next = await gameTypeCache.listCategories();
    assert.ok(next.some((t) => t.slug === 'late'));
  });

  it('expires after the TTL', async () => {
    await gameTypeCache.listCategories();
    const realNow = Date.now;
    Date.now = () => realNow() + gameTypeCache.TTL_MS + 1;
    try {
      ops = [];
      await gameTypeCache.listCategories();
      assert.equal(opsOn('gametypes').length, 1);
    } finally {
      Date.now = realNow;
    }
  });

  it('stays bounded: above MAX_ENTRIES nothing is stored', async () => {
    const extra = Array.from({ length: gameTypeCache.MAX_ENTRIES }, (_, i) => ({
      name: `Bulk ${i}`,
      slug: `bulk_${i}`,
    }));
    await GameType.insertMany(extra);
    gameTypeCache.invalidate();
    ops = [];
    const first = await gameTypeCache.listCategories();
    await gameTypeCache.listCategories();
    assert.equal(first.length, gameTypeCache.MAX_ENTRIES + 3);
    assert.equal(opsOn('gametypes').length, 2);
  });
});

/* -------------------------------------------------------------------------- */

describe('games list', () => {
  it('keeps the response shape, with categories and ratings', async () => {
    const g = await newGame('Shape', { secondaryCategories: [cat.horror, cat.puzzle] });
    await GameRating.create({ game: g.id, user: player._id, rating: 4 });

    const list = await request(app).get('/api/games');
    assert.equal(list.status, 200);
    assert.deepEqual(Object.keys(list.body).sort(), ['data', 'message', 'pagination', 'success']);
    const item = list.body.data[0];
    assert.deepEqual(Object.keys(item).sort(), GAME_KEYS);
    assert.deepEqual(item.mainCategory, { id: cat.action, name: 'Action', slug: 'action' });
    assert.deepEqual(item.type, item.mainCategory);
    assert.deepEqual(
      item.secondaryCategories.map((c) => c.slug),
      ['horror', 'puzzle']
    );
    assert.equal(item.averageRating, 4);
    assert.equal(item.ratingsCount, 1);

    const single = await request(app).get(`/api/games/${g.id}`);
    assert.deepEqual(single.body.data, item);
    assert.deepEqual(g, { ...item, averageRating: 0, ratingsCount: 0 }); // create response
  });

  it('adds categoryMatch with main matches first when filtered', async () => {
    const secondary = await newGame('Secondary', {
      mainCategory: cat.horror,
      secondaryCategories: [cat.action],
    });
    const main = await newGame('Main');
    await setCreatedAt(secondary.id, '2030-01-01T00:00:00Z'); // newer, still second

    const res = await request(app).get(`/api/games?categoryId=${cat.action}`);
    assert.deepEqual(
      res.body.data.map((g) => [g.name, g.categoryMatch]),
      [
        ['Main', 'main'],
        ['Secondary', 'secondary'],
      ]
    );
    assert.deepEqual(Object.keys(res.body.data[0]).sort(), [...GAME_KEYS, 'categoryMatch'].sort());
    assert.equal(res.body.data[0].id, main.id);
  });

  it('uses at most three queries and no category lookups when warm', async () => {
    await newGame('Warm');
    await request(app).get('/api/games').expect(200);
    ops = [];
    await request(app).get('/api/games?limit=50').expect(200);
    assert.deepEqual(ops.sort(), ['gameratings.aggregate', 'games.countDocuments', 'games.find']);
  });
});

describe('games pagination', () => {
  async function seedGames(n) {
    const docs = Array.from({ length: n }, (_, i) => ({
      name: `Paged ${String(i).padStart(3, '0')}`,
      description: 'Pagination test game',
      mainCategory: new mongoose.Types.ObjectId(cat.action),
      typeId: new mongoose.Types.ObjectId(cat.action),
      secondaryCategories: [],
      createdAt: new Date(Date.UTC(2025, 0, 1) + i * 60000),
      updatedAt: new Date(),
    }));
    await Game.collection.insertMany(docs);
  }

  it('keeps the default page size of 10', async () => {
    await seedGames(15);
    const res = await request(app).get('/api/games');
    assert.equal(res.body.data.length, 10);
    assert.deepEqual(res.body.pagination, {
      limit: 10,
      offset: 0,
      total: 15,
      returned: 10,
      hasMore: true,
      nextOffset: 10,
    });
  });

  it('accepts limit up to 200 and rejects anything above', async () => {
    await seedGames(150);
    const all = await request(app).get('/api/games?limit=200');
    assert.equal(all.status, 200);
    assert.equal(all.body.data.length, 150);
    assert.deepEqual(all.body.pagination, {
      limit: 200,
      offset: 0,
      total: 150,
      returned: 150,
      hasMore: false,
      nextOffset: null,
    });
    assert.equal((await request(app).get('/api/games?limit=201')).status, 400);
    assert.equal((await request(app).get('/api/games?limit=0')).status, 400);
    assert.equal((await request(app).get('/api/games?limit=abc')).status, 400);
  });

  it('pages without overlap or gaps, newest first', async () => {
    await seedGames(25);
    const full = (await request(app).get('/api/games?limit=200')).body.data.map((g) => g.id);
    const paged = [];
    let offset = 0;
    for (;;) {
      const res = await request(app).get(`/api/games?limit=7&offset=${offset}`);
      paged.push(...res.body.data.map((g) => g.id));
      if (!res.body.pagination.hasMore) break;
      offset = res.body.pagination.nextOffset;
    }
    assert.deepEqual(paged, full);
    assert.equal(full.length, 25);
    const names = (await request(app).get('/api/games?limit=3')).body.data.map((g) => g.name);
    assert.deepEqual(names, ['Paged 024', 'Paged 023', 'Paged 022']);
  });

  it('applies search and category filters to the total', async () => {
    await seedGames(12);
    await newGame('Unique Horror', { mainCategory: cat.horror });
    const search = await request(app).get('/api/games?search=paged 00&limit=200');
    assert.equal(search.body.pagination.total, 10);
    const filtered = await request(app).get(`/api/games?categoryId=${cat.horror}`);
    assert.equal(filtered.body.pagination.total, 1);
    assert.equal(filtered.body.data[0].name, 'Unique Horror');
  });
});

/* -------------------------------------------------------------------------- */

describe('missing game', () => {
  const routes = [
    ['get', `/api/games/${MISSING_ID}`, false],
    ['get', `/api/games/${MISSING_ID}/likes/count`, false],
    ['get', `/api/games/${MISSING_ID}/like`, true],
    ['post', `/api/games/${MISSING_ID}/like`, true],
    ['get', `/api/games/${MISSING_ID}/ratings/summary`, false],
    ['get', `/api/games/${MISSING_ID}/ratings/summary`, true],
    ['get', `/api/games/${MISSING_ID}/comments`, false],
    ['get', `/api/games/${MISSING_ID}/comments`, true],
    ['get', `/api/games/${MISSING_ID}/comments/me/count`, true],
  ];
  for (const [method, url, auth] of routes) {
    it(`${method.toUpperCase()} ${url.replace(MISSING_ID, ':missing')}${auth ? ' (auth)' : ''} -> 404`, async () => {
      const req = request(app)[method](url);
      if (auth) req.set(bearer(playerToken));
      const res = await req;
      assert.equal(res.status, 404);
      assert.deepEqual(res.body, { success: false, message: 'Game not found' });
    });
  }

  it('never writes for a missing game', async () => {
    const comment = await request(app)
      .post(`/api/games/${MISSING_ID}/comments`)
      .set(bearer(playerToken))
      .send({ content: 'hello' });
    assert.equal(comment.status, 404);
    const rating = await request(app)
      .post(`/api/games/${MISSING_ID}/ratings`)
      .set(bearer(playerToken))
      .send({ rating: 3 });
    assert.equal(rating.status, 404);
    assert.equal(await GameComment.countDocuments(), 0);
    assert.equal(await GameRating.countDocuments(), 0);
    assert.equal(await GameLike.countDocuments(), 0);
  });
});

describe('liked games', () => {
  it('keeps most-recently-liked order, skips dangling likes and attaches ratings', async () => {
    const a = await newGame('Liked A', { secondaryCategories: [cat.puzzle] });
    const b = await newGame('Liked B');
    await GameRating.create({ game: b.id, user: player._id, rating: 5 });
    const ghost = new mongoose.Types.ObjectId();
    await GameLike.create({ user: player._id, game: a.id, createdAt: new Date('2025-01-01') });
    await GameLike.create({ user: player._id, game: ghost, createdAt: new Date('2025-01-02') });
    await GameLike.create({ user: player._id, game: b.id, createdAt: new Date('2025-01-03') });

    const res = await request(app).get('/api/users/me/liked-games').set(bearer(playerToken));
    assert.equal(res.status, 200);
    assert.deepEqual(
      res.body.data.map((g) => g.name),
      ['Liked B', 'Liked A']
    );
    assert.deepEqual(Object.keys(res.body.data[0]).sort(), GAME_KEYS);
    assert.equal(res.body.data[0].averageRating, 5);
    assert.equal(res.body.data[1].secondaryCategories[0].slug, 'puzzle');
    assert.deepEqual(res.body.pagination, {
      limit: 10,
      offset: 0,
      total: 3,
      returned: 2,
      hasMore: false,
      nextOffset: null,
    });

    const page = await request(app)
      .get('/api/users/me/liked-games?limit=1&offset=1')
      .set(bearer(playerToken));
    assert.deepEqual(page.body.data, []); // the dangling like
    assert.equal(page.body.pagination.nextOffset, 2);
  });
});

/* -------------------------------------------------------------------------- */

describe('HTTP caching', () => {
  it('marks public category and avatar reads cacheable', async () => {
    const list = await request(app).get('/api/game-types');
    assert.equal(list.headers['cache-control'], 'public, max-age=60');
    const one = await request(app).get(`/api/game-types/${cat.action}`);
    assert.equal(one.headers['cache-control'], 'public, max-age=60');
    const avatars = await request(app).get('/api/avatars');
    assert.equal(avatars.headers['cache-control'], 'public, max-age=3600');
  });

  it('never marks errors or personalised responses public', async () => {
    const missing = await request(app).get(`/api/game-types/${MISSING_ID}`);
    assert.equal(missing.status, 404);
    assert.equal(missing.headers['cache-control'], undefined);
    const g = await newGame('Private');
    const personal = [
      request(app).get('/api/auth/me').set(bearer(playerToken)),
      request(app).get('/api/users/me/liked-games').set(bearer(playerToken)),
      request(app).get(`/api/games/${g.id}/ratings/summary`).set(bearer(playerToken)),
      request(app).get(`/api/games/${g.id}/comments`).set(bearer(playerToken)),
      request(app).get(`/api/games/${g.id}/like`).set(bearer(playerToken)),
      request(app).get('/api/games'),
    ];
    for (const res of await Promise.all(personal)) {
      assert.equal(res.status, 200);
      assert.ok(!/public/.test(res.headers['cache-control'] || ''), res.req.path);
    }
  });

  it('keeps CORS headers on cached responses', async () => {
    const res = await request(app).get('/api/game-types').set('Origin', 'https://example.test');
    assert.equal(res.headers['access-control-allow-origin'], 'https://example.test');
    assert.match(res.headers.vary || '', /Origin/);
  });

  it('lets browsers cache preflights for 600s with the default CORS_ORIGIN=*', async () => {
    const res = await request(app)
      .options('/api/games')
      .set('Origin', 'https://example.test')
      .set('Access-Control-Request-Method', 'GET')
      .set('Access-Control-Request-Headers', 'content-type,authorization');
    assert.equal(res.status, 204);
    assert.equal(res.headers['access-control-allow-origin'], 'https://example.test');
    assert.equal(res.headers['access-control-allow-headers'], 'content-type,authorization');
    assert.equal(res.headers['access-control-max-age'], '600');
    assert.equal(res.headers['access-control-allow-credentials'], undefined);
  });
});

describe('swagger (built lazily)', () => {
  it('serves the spec, the UI and its init script', async () => {
    const spec = await request(app).get('/api-docs.json');
    assert.equal(spec.status, 200);
    assert.ok(spec.body.paths['/api/games'].get);
    const limit = spec.body.paths['/api/games'].get.parameters.find((p) => p.name === 'limit');
    assert.equal(limit.schema.maximum, 200);
    assert.ok(spec.body.paths['/api/game-types'].get.description.includes('max-age=60'));
    assert.ok(spec.body.paths['/api/game-types/{id}'].get.description.includes('max-age=60'));

    const ui = await request(app).get('/api-docs/');
    assert.equal(ui.status, 200);
    assert.match(ui.text, /swagger-ui/);
    assert.match(ui.text, /Web Game Center API Docs/);

    const init = await request(app).get('/api-docs/swagger-ui-init.js');
    assert.equal(init.status, 200);
    assert.match(init.text, /\/api\/game-types/);

    const bare = await request(app).get('/api-docs');
    assert.ok([200, 301].includes(bare.status), String(bare.status));
    const asset = await request(app).get('/api-docs/swagger-ui.css');
    assert.equal(asset.status, 200);
  });
});

describe('connection pool configuration', () => {
  const { execFileSync } = require('node:child_process');
  const os = require('node:os');
  const path = require('node:path');
  const database = JSON.stringify(path.join(__dirname, '..', 'src', 'config', 'database'));

  /** connectDatabase() in a fresh process (outside the repo, so no .env). */
  function poolSizeFor(value) {
    const env = { PATH: process.env.PATH, MONGO_URI: mongod.getUri('pool_test'), JWT_SECRET: 'x' };
    if (value !== undefined) env.MONGO_MIN_POOL_SIZE = value;
    const script =
      `const db = require(${database});` +
      'db.connectDatabase().then(async (c) => {' +
      ' console.log("POOL=" + c.getClient().options.minPoolSize); await db.disconnectDatabase(); });';
    const out = String(execFileSync(process.execPath, ['-e', script], { cwd: os.tmpdir(), env }));
    return Number(/POOL=(\d+)/.exec(out)[1]);
  }

  it('passes a small, clamped minPoolSize to the driver', () => {
    assert.equal(poolSizeFor(undefined), 3);
    assert.equal(poolSizeFor('0'), 0);
    assert.equal(poolSizeFor('5'), 5);
    assert.equal(poolSizeFor('500'), 10);
    assert.equal(poolSizeFor('-1'), 0);
    assert.equal(poolSizeFor('abc'), 3);
  });
});
