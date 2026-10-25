'use strict';

const { sendSuccess } = require('../utils/apiResponse');
const { AVATARS, AVATAR_CATEGORIES, DEFAULT_AVATAR_ID } = require('../config/avatars');

/**
 * GET /api/avatars  (public)
 * The catalog is static, so clients may cache it.
 */
const listAvatars = (_req, res) => {
  res.set('Cache-Control', 'public, max-age=3600');
  return sendSuccess(res, {
    statusCode: 200,
    message: 'Avatars retrieved successfully',
    data: {
      avatars: AVATARS,
      categories: AVATAR_CATEGORIES,
      defaultAvatarId: DEFAULT_AVATAR_ID,
      total: AVATARS.length,
    },
  });
};

module.exports = { listAvatars };
