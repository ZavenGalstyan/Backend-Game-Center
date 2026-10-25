'use strict';

/**
 * Avatar system: catalog, default/legacy behaviour, PATCH /api/auth/me/avatar
 * and avatarId in user / comment responses - end to end through Express
 * against an in-memory MongoDB (never the configured database).
 *
 * Note: avatar changes are rate limited to 20 requests per user per minute,
 * so tests use fresh users and stay under that, except the limiter test.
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
let GameComment;
let User;
let signAccessToken;
let avatars;
let adminToken;
let categoryId;

const PASSWORD = 'Password123';
const bearer = (token) => ({ Authorization: `Bearer ${token}` });

let userSeq = 0;
/** Create a fresh player; returns { user, token }. */
async function newPlayer() {
  userSeq += 1;
  const user = await User.create({
    username: `avatar_user_${userSeq}`,
    email: `avatar${userSeq}@test.local`,
    password: PASSWORD,
    role: 'player',
  });
  return { user, token: signAccessToken(user) };
}

/** Insert a user the way pre-avatar code did: no avatarId field at all. */
async function legacyPlayer(extra = {}) {
  userSeq += 1;
  const { insertedId } = await User.collection.insertOne({
    username: `legacy_user_${userSeq}`,
    email: `legacy${userSeq}@test.local`,
    password: 'not-a-real-hash',
    role: 'player',
    createdAt: new Date(),
    updatedAt: new Date(),
    ...extra,
  });
  const user = await User.findById(insertedId);
  return { user, token: signAccessToken(user) };
}

const setAvatar = (token, body) => {
  const req = request(app).patch('/api/auth/me/avatar');
  if (token) req.set(bearer(token));
  return req.send(body);
};

const getMe = (token) => request(app).get('/api/auth/me').set(bearer(token));

const storedAvatar = async (id) =>
  (await User.collection.findOne({ _id: new mongoose.Types.ObjectId(String(id)) })).avatarId;

async function newGame() {
  const res = await request(app)
    .post('/api/games')
    .set(bearer(adminToken))
    .send({ name: 'Avatar Game', description: 'A game to comment on.', mainCategory: categoryId });
  assert.equal(res.status, 201, JSON.stringify(res.body));
  return res.body.data;
}

const postComment = (gameId, token, content = 'Nice game') =>
  request(app).post(`/api/games/${gameId}/comments`).set(bearer(token)).send({ content });

const listComments = (gameId) => request(app).get(`/api/games/${gameId}/comments`);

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
  GameComment = require('../src/models/gameComment.model');
  User = require('../src/models/user.model');
  avatars = require('../src/config/avatars');
  const GameType = require('../src/models/gameType.model');
  ({ signAccessToken } = require('../src/utils/jwt'));

  await mongoose.connect(process.env.MONGO_URI);
  await Promise.all([Game.init(), GameComment.init(), User.init()]);

  const admin = await User.create({
    username: 'admin_avatar',
    email: 'admin-avatar@test.local',
    password: PASSWORD,
    role: 'admin',
  });
  adminToken = signAccessToken(admin);
  categoryId = (await GameType.create({ name: 'Action', slug: 'action' }))._id.toString();
});

after(async () => {
  await mongoose.disconnect();
  await mongod.stop();
});

beforeEach(async () => {
  await Promise.all([Game.deleteMany({}), GameComment.deleteMany({})]);
});

describe('avatar catalog', () => {
  it('has exactly 50 entries with unique ids and names', () => {
    const { AVATARS, AVATAR_IDS } = avatars;
    assert.equal(AVATARS.length, 50);
    assert.equal(new Set(AVATAR_IDS).size, 50);
    assert.equal(new Set(AVATARS.map((a) => a.name)).size, 50);
  });

  it('uses kebab-case ids, known categories and the required category sizes', () => {
    const { AVATARS, AVATAR_CATEGORIES } = avatars;
    const categoryIds = AVATAR_CATEGORIES.map((c) => c.id);
    for (const a of AVATARS) {
      assert.deepEqual(Object.keys(a).sort(), ['category', 'id', 'name']);
      assert.match(a.id, /^[a-z0-9]+(-[a-z0-9]+)*$/);
      assert.ok(a.name.trim().length > 0);
      assert.ok(categoryIds.includes(a.category), a.category);
    }
    const counts = Object.fromEntries(
      categoryIds.map((c) => [c, AVATARS.filter((a) => a.category === c).length])
    );
    assert.deepEqual(counts, {
      'soldiers-warriors': 10,
      'skulls-dark': 10,
      'cars-racing': 10,
      'robots-scifi': 10,
      'animals-fantasy': 5,
      'anime-mystery': 5,
    });
  });

  it('has a default and deleted-user fallback that are in the catalog', () => {
    assert.ok(avatars.isValidAvatarId(avatars.DEFAULT_AVATAR_ID));
    assert.ok(avatars.isValidAvatarId(avatars.DELETED_USER_AVATAR_ID));
  });

  it('is frozen so it cannot be mutated at runtime', () => {
    assert.throws(() => avatars.AVATARS.push({ id: 'x' }));
    assert.ok(Object.isFrozen(avatars.AVATARS[0]));
  });

  it('GET /api/avatars is public and returns all 50 entries without image urls', async () => {
    const res = await request(app).get('/api/avatars');
    assert.equal(res.status, 200, JSON.stringify(res.body));
    assert.equal(res.body.success, true);
    const { data } = res.body;
    assert.equal(data.total, 50);
    assert.equal(data.avatars.length, 50);
    assert.deepEqual(data.avatars, JSON.parse(JSON.stringify(avatars.AVATARS)));
    assert.equal(data.defaultAvatarId, avatars.DEFAULT_AVATAR_ID);
    assert.equal(data.categories.length, 6);
    const raw = JSON.stringify(res.body);
    assert.ok(!/url|https?:|\.png|\.webp|base64/i.test(raw));
    assert.match(res.headers['cache-control'], /public/);
  });
});

describe('default avatar', () => {
  it('gives newly registered users the default avatar in register, login and /me', async () => {
    const reg = await request(app)
      .post('/api/auth/register')
      .send({ username: 'fresh_player', email: 'fresh@test.local', password: PASSWORD });
    assert.equal(reg.status, 201, JSON.stringify(reg.body));
    assert.equal(reg.body.data.user.avatarId, avatars.DEFAULT_AVATAR_ID);
    assert.equal(await storedAvatar(reg.body.data.user.id), avatars.DEFAULT_AVATAR_ID);

    const login = await request(app)
      .post('/api/auth/login')
      .send({ email: 'fresh@test.local', password: PASSWORD });
    assert.equal(login.status, 200);
    assert.equal(login.body.data.user.avatarId, avatars.DEFAULT_AVATAR_ID);

    const me = await getMe(login.body.data.accessToken);
    assert.equal(me.body.data.user.avatarId, avatars.DEFAULT_AVATAR_ID);
  });

  it('ignores an avatarId sent during registration (default is always used)', async () => {
    const reg = await request(app).post('/api/auth/register').send({
      username: 'sneaky_reg',
      email: 'sneaky-reg@test.local',
      password: PASSWORD,
      avatarId: 'fire-dragon',
    });
    assert.equal(reg.status, 201, JSON.stringify(reg.body));
    assert.equal(reg.body.data.user.avatarId, avatars.DEFAULT_AVATAR_ID);
  });

  it('returns the default for existing users stored without avatarId', async () => {
    const { user, token } = await legacyPlayer();
    assert.equal(await storedAvatar(user._id), undefined);

    const me = await getMe(token);
    assert.equal(me.status, 200, JSON.stringify(me.body));
    assert.equal(me.body.data.user.avatarId, avatars.DEFAULT_AVATAR_ID);
    // Reading does not write to the database.
    assert.equal(await storedAvatar(user._id), undefined);
  });

  it('falls back to the default for a stored id that is not in the catalog', async () => {
    const { token } = await legacyPlayer({ avatarId: 'https://evil.example/x.png' });
    const me = await getMe(token);
    assert.equal(me.body.data.user.avatarId, avatars.DEFAULT_AVATAR_ID);
  });
});

describe('PATCH /api/auth/me/avatar', () => {
  it('updates the avatar, returns it and persists it', async () => {
    const { user, token } = await newPlayer();
    const res = await setAvatar(token, { avatarId: 'fire-dragon' });

    assert.equal(res.status, 200, JSON.stringify(res.body));
    assert.equal(res.body.data.avatarId, 'fire-dragon');
    assert.equal(res.body.data.user.avatarId, 'fire-dragon');
    assert.equal(res.body.data.user.id, user.id);
    assert.ok(!JSON.stringify(res.body).includes('password'));

    assert.equal(await storedAvatar(user._id), 'fire-dragon');
    const me = await getMe(token);
    assert.equal(me.body.data.user.avatarId, 'fire-dragon');
  });

  it('can change the avatar again and back to the default', async () => {
    const { token } = await newPlayer();
    assert.equal((await setAvatar(token, { avatarId: 'drift-king' })).status, 200);
    assert.equal((await setAvatar(token, { avatarId: 'noir-detective' })).status, 200);
    assert.equal((await getMe(token)).body.data.user.avatarId, 'noir-detective');
    const back = await setAvatar(token, { avatarId: avatars.DEFAULT_AVATAR_ID });
    assert.equal(back.body.data.avatarId, avatars.DEFAULT_AVATAR_ID);
  });

  it('accepts every catalog id', async () => {
    // One user per 20 ids to stay under the rate limit.
    const ids = avatars.AVATAR_IDS;
    for (let i = 0; i < ids.length; i += 20) {
      const { user, token } = await newPlayer();
      for (const avatarId of ids.slice(i, i + 20)) {
        const res = await setAvatar(token, { avatarId });
        assert.equal(res.status, 200, `${avatarId}: ${JSON.stringify(res.body)}`);
      }
      assert.equal(await storedAvatar(user._id), ids.slice(i, i + 20).pop());
    }
  });

  it('works for a legacy user stored without avatarId', async () => {
    const { user, token } = await legacyPlayer();
    const res = await setAvatar(token, { avatarId: 'alpha-wolf' });
    assert.equal(res.status, 200, JSON.stringify(res.body));
    assert.equal(await storedAvatar(user._id), 'alpha-wolf');
  });

  it('rejects unknown or malformed avatar ids with 400 and leaves the avatar unchanged', async () => {
    const { user, token } = await newPlayer();
    await setAvatar(token, { avatarId: 'rally-legend' });

    const bad = [
      {},
      { avatarId: null },
      { avatarId: '' },
      { avatarId: 'not-a-real-avatar' },
      { avatarId: 'Fire-Dragon' },
      { avatarId: ' fire-dragon ' },
      { avatarId: 'https://example.com/avatar.png' },
      { avatarId: 'data:image/png;base64,iVBORw0KGgo=' },
      { avatarId: 7 },
      { avatarId: ['fire-dragon'] },
      { avatarId: { $ne: null } },
      { avatarId: true },
    ];
    for (const body of bad) {
      const res = await setAvatar(token, body);
      assert.equal(res.status, 400, `${JSON.stringify(body)} -> ${res.status}`);
      assert.equal(res.body.success, false);
      assert.equal(res.body.errors[0].field, 'avatarId');
    }
    assert.equal(await storedAvatar(user._id), 'rally-legend');
  });

  it('rejects unauthenticated and invalid-token requests with 401', async () => {
    assert.equal((await setAvatar(null, { avatarId: 'fire-dragon' })).status, 401);
    assert.equal((await setAvatar('garbage.token.value', { avatarId: 'fire-dragon' })).status, 401);
  });

  it('rejects a token whose user was deleted with 401', async () => {
    const { user, token } = await newPlayer();
    await User.deleteOne({ _id: user._id });
    assert.equal((await setAvatar(token, { avatarId: 'fire-dragon' })).status, 401);
  });

  it('only changes the caller - a user id in the body is ignored', async () => {
    const a = await newPlayer();
    const b = await newPlayer();
    const res = await setAvatar(a.token, {
      avatarId: 'grim-reaper',
      userId: b.user.id,
      id: b.user.id,
      _id: b.user.id,
    });
    assert.equal(res.status, 200, JSON.stringify(res.body));
    assert.equal(res.body.data.user.id, a.user.id);
    assert.equal(await storedAvatar(a.user._id), 'grim-reaper');
    assert.equal(await storedAvatar(b.user._id), avatars.DEFAULT_AVATAR_ID);
  });

  it('does not modify other profile fields', async () => {
    const { user, token } = await newPlayer();
    const before = await User.collection.findOne({ _id: user._id });

    const res = await setAvatar(token, {
      avatarId: 'battle-mech',
      username: 'hijacked',
      email: 'hijacked@test.local',
      role: 'admin',
      password: 'NewPassword999',
    });
    assert.equal(res.status, 200, JSON.stringify(res.body));

    const afterDoc = await User.collection.findOne({ _id: user._id });
    assert.equal(afterDoc.avatarId, 'battle-mech');
    for (const field of ['username', 'email', 'role', 'password', 'createdAt']) {
      assert.deepEqual(afterDoc[field], before[field], field);
    }
    // The original password still works.
    const login = await request(app)
      .post('/api/auth/login')
      .send({ email: user.email, password: PASSWORD });
    assert.equal(login.status, 200);
    assert.equal(login.body.data.user.avatarId, 'battle-mech');
    assert.equal(login.body.data.user.role, 'player');
  });

  it('rate limits rapid changes per user with 429 RATE_LIMITED', async () => {
    const { token } = await newPlayer();
    for (let i = 0; i < 20; i += 1) {
      assert.equal((await setAvatar(token, { avatarId: 'cyber-skull' })).status, 200);
    }
    const res = await setAvatar(token, { avatarId: 'cyber-skull' });
    assert.equal(res.status, 429);
    assert.equal(res.body.code, 'RATE_LIMITED');
    assert.ok(res.headers['retry-after']);

    // Another user is unaffected.
    const other = await newPlayer();
    assert.equal((await setAvatar(other.token, { avatarId: 'cyber-skull' })).status, 200);
  });
});

describe('avatarId in user responses (backward compatible)', () => {
  const LEGACY_USER_KEYS = ['createdAt', 'email', 'id', 'role', 'updatedAt', 'username'];

  it('/me keeps every existing field and adds only avatarId', async () => {
    const { token } = await newPlayer();
    const me = await getMe(token);
    assert.deepEqual(Object.keys(me.body.data.user).sort(), [...LEGACY_USER_KEYS, 'avatarId'].sort());
  });

  it('change-password response includes the current avatar', async () => {
    const { token } = await newPlayer();
    await setAvatar(token, { avatarId: 'savage-tiger' });
    const res = await request(app)
      .patch('/api/auth/change-password')
      .set(bearer(token))
      .send({ currentPassword: PASSWORD, newPassword: 'Another12345' });
    assert.equal(res.status, 200, JSON.stringify(res.body));
    assert.equal(res.body.data.user.avatarId, 'savage-tiger');
  });

  it('admin user list includes avatarId and never the password', async () => {
    const { user, token } = await newPlayer();
    await setAvatar(token, { avatarId: 'kitsune-mask' });
    const res = await request(app).get('/api/users').query({ limit: 100 }).set(bearer(adminToken));
    assert.equal(res.status, 200);
    const listed = res.body.data.users.find((u) => u.id === user.id);
    assert.equal(listed.avatarId, 'kitsune-mask');
    assert.ok(res.body.data.users.every((u) => avatars.isValidAvatarId(u.avatarId)));
    assert.ok(!JSON.stringify(res.body).includes('password'));
  });
});

describe('comment author avatar', () => {
  it('includes the author avatarId in created and listed comments', async () => {
    const g = await newGame();
    const { user, token } = await newPlayer();
    await setAvatar(token, { avatarId: 'masked-hacker' });

    const created = await postComment(g.id, token);
    assert.equal(created.status, 201, JSON.stringify(created.body));
    assert.deepEqual(created.body.data.comment.author, {
      id: user.id,
      username: user.username,
      avatarId: 'masked-hacker',
      isDeleted: false,
    });

    const list = await listComments(g.id);
    assert.equal(list.body.data[0].author.avatarId, 'masked-hacker');
  });

  it('reflects avatar changes on previously created comments', async () => {
    const g = await newGame();
    const { token } = await newPlayer();
    await postComment(g.id, token, 'first');
    await postComment(g.id, token, 'second');
    assert.ok(
      (await listComments(g.id)).body.data.every(
        (c) => c.author.avatarId === avatars.DEFAULT_AVATAR_ID
      )
    );

    await setAvatar(token, { avatarId: 'rising-phoenix' });
    const list = await listComments(g.id);
    assert.equal(list.body.data.length, 2);
    assert.ok(list.body.data.every((c) => c.author.avatarId === 'rising-phoenix'));
  });

  it('does not store avatarId inside comment documents', async () => {
    const g = await newGame();
    const { token } = await newPlayer();
    await setAvatar(token, { avatarId: 'deep-kraken' });
    await postComment(g.id, token);
    const raw = await GameComment.collection.findOne({});
    assert.equal(raw.avatarId, undefined);
    assert.ok(!JSON.stringify(raw).includes('deep-kraken'));
  });

  it('uses the default avatar for legacy authors without avatarId', async () => {
    const g = await newGame();
    const { token } = await legacyPlayer();
    const created = await postComment(g.id, token);
    assert.equal(created.status, 201, JSON.stringify(created.body));
    assert.equal(created.body.data.comment.author.avatarId, avatars.DEFAULT_AVATAR_ID);
  });

  it('uses the safe fallback avatar for deleted authors', async () => {
    const g = await newGame();
    const { user, token } = await newPlayer();
    await setAvatar(token, { avatarId: 'horned-demon' });
    await postComment(g.id, token);
    await User.deleteOne({ _id: user._id });

    const list = await listComments(g.id);
    assert.deepEqual(list.body.data[0].author, {
      id: null,
      username: 'Deleted user',
      avatarId: avatars.DELETED_USER_AVATAR_ID,
      isDeleted: true,
    });
    assert.ok(!JSON.stringify(list.body).includes('horned-demon'));
  });

  it('shows the edited comment with the current avatar', async () => {
    const g = await newGame();
    const { token } = await newPlayer();
    const created = await postComment(g.id, token, 'before');
    await setAvatar(token, { avatarId: 'void-astronaut' });
    const res = await request(app)
      .patch(`/api/games/${g.id}/comments/${created.body.data.comment.id}`)
      .set(bearer(token))
      .send({ content: 'after' });
    assert.equal(res.status, 200, JSON.stringify(res.body));
    assert.equal(res.body.data.comment.author.avatarId, 'void-astronaut');
  });
});

describe('swagger', () => {
  it('documents the avatar endpoints and avatarId on users and comment authors', async () => {
    const res = await request(app).get('/api-docs.json');
    const spec = res.body;
    assert.ok(spec.paths['/api/avatars'].get);
    assert.ok(spec.paths['/api/auth/me/avatar'].patch);
    assert.ok(spec.components.schemas.User.properties.avatarId);
    assert.ok(spec.components.schemas.CommentAuthor.properties.avatarId);
    assert.equal(spec.components.schemas.UpdateAvatarRequest.properties.avatarId.enum.length, 50);
  });
});
