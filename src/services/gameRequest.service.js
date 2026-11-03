'use strict';

const GameRequest = require('../models/gameRequest.model');
const ApiError = require('../utils/ApiError');

const DEFAULT_LIMIT = 10;
const MAX_LIMIT = 100;

/** Escape user input so it is matched literally inside a RegExp. */
function escapeRegex(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Store a new request for the authenticated user.
 *
 * @param {string} userId  from the JWT, never from the body
 * @param {object} fields  already validated and trimmed
 */
async function createGameRequest(userId, { firstName, lastName, email, description }) {
  const request = await GameRequest.create({
    userId,
    firstName,
    lastName,
    email,
    description,
  });
  return request.toJSON();
}

/**
 * List requests newest first with page-based pagination.
 * `search` matches (case-insensitive substring) first name, last name, email
 * or description.
 *
 * @returns {Promise<{ requests: object[], pagination: object }>}
 */
async function listGameRequests({ page = 1, limit = DEFAULT_LIMIT, search, status } = {}) {
  const safePage = Math.max(1, parseInt(page, 10) || 1);
  const safeLimit = Math.min(MAX_LIMIT, Math.max(1, parseInt(limit, 10) || DEFAULT_LIMIT));
  const skip = (safePage - 1) * safeLimit;

  const filter = {};
  if (status) {
    filter.status = status;
  }
  if (search) {
    const pattern = new RegExp(escapeRegex(search), 'i');
    filter.$or = [
      { firstName: pattern },
      { lastName: pattern },
      { email: pattern },
      { description: pattern },
    ];
  }

  const [requests, total] = await Promise.all([
    GameRequest.find(filter).sort({ createdAt: -1, _id: -1 }).skip(skip).limit(safeLimit),
    GameRequest.countDocuments(filter),
  ]);

  const totalPages = total === 0 ? 0 : Math.ceil(total / safeLimit);

  return {
    requests: requests.map((r) => r.toJSON()),
    pagination: {
      page: safePage,
      limit: safeLimit,
      total,
      totalPages,
      hasNextPage: safePage < totalPages,
      hasPrevPage: safePage > 1 && total > 0,
    },
  };
}

/**
 * @throws {ApiError} 404 if no request exists with that id
 */
async function updateGameRequestStatus(id, status) {
  const request = await GameRequest.findByIdAndUpdate(
    id,
    { status },
    { new: true, runValidators: true }
  );
  if (!request) {
    throw ApiError.notFound('Game request not found');
  }
  return request.toJSON();
}

module.exports = { createGameRequest, listGameRequests, updateGameRequestStatus };
