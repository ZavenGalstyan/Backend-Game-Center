'use strict';

const asyncHandler = require('../utils/asyncHandler');
const { sendSuccess } = require('../utils/apiResponse');
const gameRequestService = require('../services/gameRequest.service');

/**
 * POST /api/game-requests  (protected)
 * The submitting user always comes from the JWT - never from the body.
 */
const createGameRequest = asyncHandler(async (req, res) => {
  const { firstName, lastName, email, description } = req.body;
  const request = await gameRequestService.createGameRequest(req.user.id, {
    firstName,
    lastName,
    email,
    description,
  });

  return sendSuccess(res, {
    statusCode: 201,
    message: 'Game request submitted successfully',
    data: request,
  });
});

/**
 * GET /api/game-requests  (protected: admin)
 */
const listGameRequests = asyncHandler(async (req, res) => {
  const { page, limit, search, status } = req.query;
  const result = await gameRequestService.listGameRequests({ page, limit, search, status });

  return sendSuccess(res, {
    statusCode: 200,
    message: 'Game requests retrieved successfully',
    data: result,
  });
});

/**
 * PATCH /api/game-requests/:id/status  (protected: admin)
 */
const updateGameRequestStatus = asyncHandler(async (req, res) => {
  const request = await gameRequestService.updateGameRequestStatus(
    req.params.id,
    req.body.status
  );

  return sendSuccess(res, {
    statusCode: 200,
    message: 'Game request status updated successfully',
    data: request,
  });
});

module.exports = { createGameRequest, listGameRequests, updateGameRequestStatus };
