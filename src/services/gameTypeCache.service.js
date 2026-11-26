'use strict';

const GameType = require('../models/gameType.model');

/**
 * In-process cache of the game categories (GameType).
 *
 * Every game response embeds its categories, and there are only a handful of
 * them, so resolving them from memory saves a database round trip per games
 * request. Writes through gameType.service invalidate the cache immediately;
 * changes made by another process (another instance, a script, Atlas UI) show
 * up after at most TTL_MS.
 *
 * - Concurrent misses share one load (no stampede).
 * - A load that started before an invalidation is returned to its callers but
 *   never stored, so a stale result cannot outlive the invalidation.
 * - Failed loads are not cached; the error propagates and the next call retries.
 * - Bounded: above MAX_ENTRIES categories nothing is stored and every call
 *   reads from the database (still correct, just uncached).
 */

const TTL_MS = 60 * 1000;
const MAX_ENTRIES = 1000;
const FIELDS = 'name slug createdAt updatedAt';

const byName = new Intl.Collator('en', { sensitivity: 'accent' }); // matches { locale: 'en', strength: 2 }

let snapshot = null; // { expiresAt, byId: Map<string, object>, list: object[], missing: Set<string> }
let pending = null; // in-flight load shared by concurrent callers
let generation = 0; // bumped by invalidate()

function buildSnapshot(docs) {
  const list = docs
    .map((d) => Object.freeze(d))
    .sort((a, b) => byName.compare(a.name, b.name) || String(a._id).localeCompare(String(b._id)));
  return {
    expiresAt: Date.now() + TTL_MS,
    byId: new Map(list.map((d) => [String(d._id), d])),
    list,
    missing: new Set(), // ids already looked up and confirmed absent
  };
}

function load() {
  const startedAt = generation;
  const promise = GameType.find()
    .select(FIELDS)
    .lean()
    .then((docs) => {
      const loaded = buildSnapshot(docs);
      if (startedAt === generation && docs.length <= MAX_ENTRIES) {
        snapshot = loaded;
      }
      return loaded;
    })
    .finally(() => {
      if (pending === promise) pending = null;
    });
  pending = promise;
  return promise;
}

/** Current categories snapshot, loading it when missing or expired. */
async function getSnapshot() {
  if (snapshot && snapshot.expiresAt > Date.now()) return snapshot;
  return pending || load();
}

/**
 * All categories as lean documents, sorted by name (case-insensitive).
 * The documents are frozen - copy before changing them.
 */
async function listCategories() {
  return (await getSnapshot()).list;
}

/**
 * Lean category documents for `ids`, keyed by id string. Ids missing from the
 * snapshot (e.g. created by another process) are fetched from the database;
 * ids that do not exist at all are simply absent from the result, like an
 * unresolved populate.
 * @returns {Promise<Map<string, object>>}
 */
async function getCategoriesByIds(ids) {
  const snap = await getSnapshot();
  const unknown = [...new Set(ids.filter(Boolean).map(String))].filter(
    (id) => !snap.byId.has(id) && !snap.missing.has(id)
  );
  if (unknown.length === 0) return snap.byId;

  const extra = await GameType.find({ _id: { $in: unknown } }).select(FIELDS).lean();
  const result = new Map(snap.byId);
  for (const doc of extra) result.set(String(doc._id), Object.freeze(doc));

  if (extra.length > 0) {
    invalidate(); // the snapshot is out of date - reload on the next request
  } else if (snap.missing.size + unknown.length <= MAX_ENTRIES) {
    unknown.forEach((id) => snap.missing.add(id));
  }
  return result;
}

/** Drop the cached snapshot. Call after any category write. */
function invalidate() {
  generation += 1;
  snapshot = null;
  pending = null;
}

module.exports = {
  listCategories,
  getCategoriesByIds,
  invalidate,
  TTL_MS,
  MAX_ENTRIES,
};
