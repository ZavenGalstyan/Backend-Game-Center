'use strict';

const Game = require('../models/game.model');
const gameRatingService = require('./gameRating.service');
const gameTypeCache = require('./gameTypeCache.service');

const idString = (id) => String(id);

/**
 * Lean game documents -> public game objects with their categories resolved
 * from the category cache (same result as populating mainCategory and
 * secondaryCategories, without the extra query).
 */
async function toPublicGames(docs) {
  const categories = await gameTypeCache.getCategoriesByIds(
    docs.flatMap((d) => [d.mainCategory, ...(d.secondaryCategories || [])])
  );
  const lookup = (id) => (id ? categories.get(idString(id)) || null : id);
  return docs.map((d) =>
    Game.toPublicGame({
      ...d,
      mainCategory: lookup(d.mainCategory),
      secondaryCategories: (d.secondaryCategories || []).map(lookup),
    })
  );
}

/** Public games with categories and rating stats, resolved concurrently. */
async function toPublicGamesWithRatings(docs, ratingStatsPromise) {
  const [games, stats] = await Promise.all([
    toPublicGames(docs),
    ratingStatsPromise || gameRatingService.aggregateRatings(docs.map((d) => d._id)),
  ]);
  return gameRatingService.applyRatingStats(games, stats);
}

module.exports = { toPublicGames, toPublicGamesWithRatings };
