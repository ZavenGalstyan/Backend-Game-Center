'use strict';

/**
 * CORS with an explicit allow-list (CORS_ORIGIN): allowed and disallowed
 * origins, preflight responses and the 10-minute preflight cache. The
 * requests used here never reach the database, so none is started.
 *
 * Run with:  npm test
 */

const { describe, it, before } = require('node:test');
const assert = require('node:assert/strict');

const ALLOWED = 'https://allowed.test';
const SECOND = 'https://second.test';

let request;
let app;

before(() => {
  process.env.MONGO_URI = 'mongodb://127.0.0.1:1/unused';
  process.env.JWT_SECRET = 'test-secret';
  process.env.NODE_ENV = 'test';
  // Spaces around the comma are trimmed by the app.
  process.env.CORS_ORIGIN = `${ALLOWED} , ${SECOND}`;
  request = require('supertest');
  app = require('../src/app');
});

function preflight(path, origin, method = 'GET', headers = 'content-type') {
  const req = request(app)
    .options(path)
    .set('Access-Control-Request-Method', method)
    .set('Access-Control-Request-Headers', headers);
  if (origin) req.set('Origin', origin);
  return req;
}

describe('CORS preflight', () => {
  for (const origin of [ALLOWED, SECOND]) {
    it(`answers an allowed origin (${origin}) and lets browsers cache it for 600s`, async () => {
      const res = await preflight('/api/games', origin);
      assert.equal(res.status, 204);
      assert.equal(res.headers['access-control-allow-origin'], origin);
      assert.equal(res.headers['access-control-allow-methods'], 'GET,HEAD,PUT,PATCH,POST,DELETE');
      assert.equal(res.headers['access-control-allow-headers'], 'content-type');
      assert.equal(res.headers['access-control-max-age'], '600');
      assert.match(res.headers.vary, /Origin/);
      assert.match(res.headers.vary, /Access-Control-Request-Headers/);
      assert.equal(res.headers['access-control-allow-credentials'], undefined);
    });
  }

  it('allows the Authorization header for authenticated calls', async () => {
    const res = await preflight('/api/auth/me/avatar', ALLOWED, 'PATCH', 'authorization,content-type');
    assert.equal(res.status, 204);
    assert.equal(res.headers['access-control-allow-origin'], ALLOWED);
    assert.equal(res.headers['access-control-allow-headers'], 'authorization,content-type');
    assert.equal(res.headers['access-control-max-age'], '600');
  });

  for (const origin of [
    'https://evil.test',
    'https://allowed.test.evil.test',
    'http://allowed.test',
    'https://allowed.test:8443',
    'null',
  ]) {
    it(`never allows a disallowed origin (${origin})`, async () => {
      const res = await preflight('/api/games', origin);
      assert.equal(res.headers['access-control-allow-origin'], undefined);
      assert.equal(res.headers['access-control-allow-credentials'], undefined);
      assert.match(res.headers.vary, /Origin/);
    });
  }
});

describe('CORS on actual requests', () => {
  it('reflects an allowed origin without a max-age header', async () => {
    const res = await request(app).get('/api/health').set('Origin', ALLOWED);
    assert.equal(res.status, 200);
    assert.equal(res.headers['access-control-allow-origin'], ALLOWED);
    assert.match(res.headers.vary, /Origin/);
    assert.equal(res.headers['access-control-max-age'], undefined);
  });

  it('sends no allow-origin header for disallowed or missing origins', async () => {
    const evil = await request(app).get('/api/health').set('Origin', 'https://evil.test');
    assert.equal(evil.headers['access-control-allow-origin'], undefined);
    assert.match(evil.headers.vary, /Origin/);
    const none = await request(app).get('/api/health');
    assert.equal(none.headers['access-control-allow-origin'], undefined);
  });
});
