'use strict';

const express = require('express');

const gameRequestController = require('../controllers/gameRequest.controller');
const validate = require('../middleware/validate.middleware');
const { createRateLimiter } = require('../middleware/rateLimit.middleware');
const { requireAuth, requireRole } = require('../middleware/auth.middleware');
const {
  createGameRequestRules,
  listGameRequestsRules,
  updateGameRequestStatusRules,
} = require('../validators/gameRequest.validator');
const { ROLES } = require('../config/roles');

const router = express.Router();

// Per-user spam guard for submissions (keyed on the JWT user, so it runs after
// requireAuth). Rejected requests count too.
const gameRequestCreateLimiter = createRateLimiter({
  windowMs: 15 * 60 * 1000,
  max: 5,
  message: 'You are submitting game requests too quickly',
});

/**
 * @openapi
 * tags:
 *   - name: GameRequests
 *     description: Custom game requests - any user submits, admin reviews
 */

/**
 * @openapi
 * /api/game-requests:
 *   post:
 *     tags: [GameRequests]
 *     summary: Submit a custom game request
 *     description: >
 *       Any authenticated user can submit. Fields are trimmed; `email` is
 *       lower-cased. The submitting user (`userId`) is always taken from the
 *       JWT - never from the body. New requests start as `pending`.
 *       Limited to 5 submissions per user per 15 minutes (429 `RATE_LIMITED`).
 *     security:
 *       - bearerAuth: []
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema: { $ref: '#/components/schemas/CreateGameRequestRequest' }
 *     responses:
 *       201:
 *         description: Request stored
 *         content:
 *           application/json:
 *             schema: { $ref: '#/components/schemas/GameRequestResponse' }
 *       400:
 *         description: Validation failed (see `errors[]` for each field)
 *         content:
 *           application/json:
 *             schema: { $ref: '#/components/schemas/ErrorResponse' }
 *       401:
 *         description: Missing, invalid or expired token
 *         content:
 *           application/json:
 *             schema: { $ref: '#/components/schemas/ErrorResponse' }
 *       429:
 *         description: Too many submissions (`code` = RATE_LIMITED, `Retry-After` header set)
 *         content:
 *           application/json:
 *             schema: { $ref: '#/components/schemas/ErrorResponse' }
 *   get:
 *     tags: [GameRequests]
 *     summary: List game requests (admin)
 *     description: >
 *       Newest first, page-based pagination. Requires the admin account -
 *       authorization is checked server-side from the account stored in the
 *       database (role `admin`), not from anything the client sends.
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: query
 *         name: page
 *         schema: { type: integer, minimum: 1, default: 1 }
 *       - in: query
 *         name: limit
 *         schema: { type: integer, minimum: 1, maximum: 100, default: 10 }
 *       - in: query
 *         name: search
 *         schema: { type: string, maxLength: 100 }
 *         description: Case-insensitive substring match on firstName, lastName, email or description
 *       - in: query
 *         name: status
 *         schema:
 *           type: string
 *           enum: [pending, reviewing, contacted, completed, rejected]
 *     responses:
 *       200:
 *         description: Paginated list of requests
 *         content:
 *           application/json:
 *             schema: { $ref: '#/components/schemas/PaginatedGameRequestsResponse' }
 *       400:
 *         description: Invalid query parameters
 *         content:
 *           application/json:
 *             schema: { $ref: '#/components/schemas/ErrorResponse' }
 *       401:
 *         description: Missing, invalid or expired token
 *         content:
 *           application/json:
 *             schema: { $ref: '#/components/schemas/ErrorResponse' }
 *       403:
 *         description: Authenticated but not the admin account
 *         content:
 *           application/json:
 *             schema: { $ref: '#/components/schemas/ErrorResponse' }
 */
router.post(
  '/',
  requireAuth,
  gameRequestCreateLimiter,
  createGameRequestRules,
  validate,
  gameRequestController.createGameRequest
);

router.get(
  '/',
  requireAuth,
  requireRole(ROLES.ADMIN),
  listGameRequestsRules,
  validate,
  gameRequestController.listGameRequests
);

/**
 * @openapi
 * /api/game-requests/{id}/status:
 *   patch:
 *     tags: [GameRequests]
 *     summary: Change a game request's status (admin)
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema: { type: string }
 *         description: MongoDB ObjectId of the request
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema: { $ref: '#/components/schemas/UpdateGameRequestStatusRequest' }
 *     responses:
 *       200:
 *         description: Updated request
 *         content:
 *           application/json:
 *             schema: { $ref: '#/components/schemas/GameRequestResponse' }
 *       400:
 *         description: Invalid id or status
 *         content:
 *           application/json:
 *             schema: { $ref: '#/components/schemas/ErrorResponse' }
 *       401:
 *         description: Missing, invalid or expired token
 *         content:
 *           application/json:
 *             schema: { $ref: '#/components/schemas/ErrorResponse' }
 *       403:
 *         description: Authenticated but not the admin account
 *         content:
 *           application/json:
 *             schema: { $ref: '#/components/schemas/ErrorResponse' }
 *       404:
 *         description: Request not found
 *         content:
 *           application/json:
 *             schema: { $ref: '#/components/schemas/ErrorResponse' }
 */
router.patch(
  '/:id/status',
  requireAuth,
  requireRole(ROLES.ADMIN),
  updateGameRequestStatusRules,
  validate,
  gameRequestController.updateGameRequestStatus
);

module.exports = router;
