'use strict';

/**
 * Predefined user avatars.
 *
 * The backend stores and returns only the avatar `id`; the images themselves
 * live in the frontend, keyed by these ids. Treat the ids as a public contract:
 * never rename or remove one, only append new entries (and keep the frontend
 * assets in sync).
 */

const AVATAR_CATEGORIES = Object.freeze([
  { id: 'soldiers-warriors', name: 'Soldiers & Warriors' },
  { id: 'skulls-dark', name: 'Skulls & Dark' },
  { id: 'cars-racing', name: 'Cars & Racing' },
  { id: 'robots-scifi', name: 'Robots & Sci-Fi' },
  { id: 'animals-fantasy', name: 'Animals & Fantasy' },
  { id: 'anime-mystery', name: 'Anime & Mystery' },
]);

const avatar = (id, name, category) => Object.freeze({ id, name, category });

const AVATARS = Object.freeze([
  // Soldiers & Warriors
  avatar('shadow-soldier', 'Shadow Soldier', 'soldiers-warriors'),
  avatar('tactical-sniper', 'Tactical Sniper', 'soldiers-warriors'),
  avatar('spec-ops-operator', 'Spec Ops Operator', 'soldiers-warriors'),
  avatar('gas-mask-trooper', 'Gas Mask Trooper', 'soldiers-warriors'),
  avatar('spartan-hoplite', 'Spartan Hoplite', 'soldiers-warriors'),
  avatar('viking-berserker', 'Viking Berserker', 'soldiers-warriors'),
  avatar('samurai-ronin', 'Samurai Ronin', 'soldiers-warriors'),
  avatar('shadow-ninja', 'Shadow Ninja', 'soldiers-warriors'),
  avatar('masked-gladiator', 'Masked Gladiator', 'soldiers-warriors'),
  avatar('crusader-knight', 'Crusader Knight', 'soldiers-warriors'),

  // Skulls & Dark
  avatar('flaming-skull', 'Flaming Skull', 'skulls-dark'),
  avatar('grim-reaper', 'Grim Reaper', 'skulls-dark'),
  avatar('cyber-skull', 'Cyber Skull', 'skulls-dark'),
  avatar('pirate-skull', 'Pirate Skull', 'skulls-dark'),
  avatar('horned-demon', 'Horned Demon', 'skulls-dark'),
  avatar('plague-doctor', 'Plague Doctor', 'skulls-dark'),
  avatar('hooded-wraith', 'Hooded Wraith', 'skulls-dark'),
  avatar('sugar-skull', 'Sugar Skull', 'skulls-dark'),
  avatar('necromancer', 'Necromancer', 'skulls-dark'),
  avatar('skeleton-king', 'Skeleton King', 'skulls-dark'),

  // Cars & Racing
  avatar('neon-supercar', 'Neon Supercar', 'cars-racing'),
  avatar('drift-king', 'Drift King', 'cars-racing'),
  avatar('american-muscle', 'American Muscle', 'cars-racing'),
  avatar('formula-racer', 'Formula Racer', 'cars-racing'),
  avatar('rally-legend', 'Rally Legend', 'cars-racing'),
  avatar('monster-truck', 'Monster Truck', 'cars-racing'),
  avatar('retrowave-coupe', 'Retrowave Coupe', 'cars-racing'),
  avatar('superbike-rider', 'Superbike Rider', 'cars-racing'),
  avatar('dune-buggy', 'Dune Buggy', 'cars-racing'),
  avatar('racing-helmet', 'Racing Helmet', 'cars-racing'),

  // Robots & Sci-Fi
  avatar('battle-mech', 'Battle Mech', 'robots-scifi'),
  avatar('chrome-cyborg', 'Chrome Cyborg', 'robots-scifi'),
  avatar('android-sentinel', 'Android Sentinel', 'robots-scifi'),
  avatar('space-marine', 'Space Marine', 'robots-scifi'),
  avatar('alien-invader', 'Alien Invader', 'robots-scifi'),
  avatar('combat-drone', 'Combat Drone', 'robots-scifi'),
  avatar('retro-robot', 'Retro Robot', 'robots-scifi'),
  avatar('starship-pilot', 'Starship Pilot', 'robots-scifi'),
  avatar('ai-core', 'AI Core', 'robots-scifi'),
  avatar('void-astronaut', 'Void Astronaut', 'robots-scifi'),

  // Animals & Fantasy
  avatar('fire-dragon', 'Fire Dragon', 'animals-fantasy'),
  avatar('alpha-wolf', 'Alpha Wolf', 'animals-fantasy'),
  avatar('rising-phoenix', 'Rising Phoenix', 'animals-fantasy'),
  avatar('savage-tiger', 'Savage Tiger', 'animals-fantasy'),
  avatar('deep-kraken', 'Deep Kraken', 'animals-fantasy'),

  // Anime & Mystery
  avatar('masked-hacker', 'Masked Hacker', 'anime-mystery'),
  avatar('kitsune-mask', 'Kitsune Mask', 'anime-mystery'),
  avatar('neon-runner', 'Neon Runner', 'anime-mystery'),
  avatar('masked-phantom', 'Masked Phantom', 'anime-mystery'),
  avatar('noir-detective', 'Noir Detective', 'anime-mystery'),
]);

const AVATAR_IDS = Object.freeze(AVATARS.map((a) => a.id));
const AVATAR_ID_SET = new Set(AVATAR_IDS);

// Given to new accounts and used for existing users who never picked one.
const DEFAULT_AVATAR_ID = 'shadow-soldier';
// Shown for content whose author account no longer exists.
const DELETED_USER_AVATAR_ID = DEFAULT_AVATAR_ID;

const isValidAvatarId = (value) => typeof value === 'string' && AVATAR_ID_SET.has(value);

/** A stored avatar id if it is (still) in the catalog, otherwise the default. */
const resolveAvatarId = (value) => (isValidAvatarId(value) ? value : DEFAULT_AVATAR_ID);

module.exports = {
  AVATAR_CATEGORIES,
  AVATARS,
  AVATAR_IDS,
  DEFAULT_AVATAR_ID,
  DELETED_USER_AVATAR_ID,
  isValidAvatarId,
  resolveAvatarId,
};
