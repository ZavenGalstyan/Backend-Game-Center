'use strict';

const express = require('express');

const authController = require('../controllers/auth.controller');
const validate = require('../middleware/validate.middleware');
const { requireAuth } = require('../middleware/auth.middleware');
const { createRateLimiter } = require('../middleware/rateLimit.middleware');
const { createLoginRateLimiter } = require('../middleware/loginRateLimit.middleware');
const env = require('../config/env');
const {
  registerRules,
  loginRules,
  changePasswordRules,
  updateAvatarRules,
} = require('../validators/auth.validator');

const router = express.Router();

// Per-user guard for avatar changes (keyed on the JWT user, so it runs after
// requireAuth).
const avatarUpdateLimiter = createRateLimiter({
  windowMs: 60 * 1000,
  max: 20,
  message: 'You are changing your avatar too quickly',
});

// Failed-login guard per IP, per email + IP and per email (see the middleware).
const loginLimiter = createLoginRateLimiter(env.loginRateLimit);

/**
 * @openapi
 * tags:
 *   - name: Auth
 *     description: Registration, login and account endpoints
 */

/**
 * @openapi
 * /api/auth/register:
 *   post:
 *     tags: [Auth]
 *     summary: Register a new user
 *     description: >
 *       Creates a new account. The role is always set to `player`;
 *       any `role` field in the request body is rejected.
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             $ref: '#/components/schemas/RegisterRequest'
 *     responses:
 *       201:
 *         description: Registration successful
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/AuthUserResponse'
 *       400:
 *         description: Validation failed
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/ErrorResponse'
 *       409:
 *         description: Username or email already in use
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/ErrorResponse'
 */
router.post('/register', registerRules, validate, authController.register);

/**
 * @openapi
 * /api/auth/login:
 *   post:
 *     tags: [Auth]
 *     summary: Log in with email and password
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             $ref: '#/components/schemas/LoginRequest'
 *     responses:
 *       200:
 *         description: Login successful, returns an access token
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/LoginResponse'
 *       400:
 *         description: Validation failed
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/ErrorResponse'
 *       401:
 *         description: Invalid email or password
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/ErrorResponse'
 *       429:
 *         description: >
 *           Too many failed login attempts from this client or for this email
 *           (code RATE_LIMITED, Retry-After header set). Successful logins
 *           are not counted.
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/ErrorResponse'
 */
router.post('/login', loginRules, validate, loginLimiter, authController.login);

/**
 * @openapi
 * /api/auth/me:
 *   get:
 *     tags: [Auth]
 *     summary: Get the currently authenticated user
 *     security:
 *       - bearerAuth: []
 *     responses:
 *       200:
 *         description: The current user's public profile
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/AuthUserResponse'
 *       401:
 *         description: Missing, invalid or expired token
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/ErrorResponse'
 */
router.get('/me', requireAuth, authController.getMe);

/**
 * @openapi
 * /api/auth/change-password:
 *   patch:
 *     tags: [Auth]
 *     summary: Change the authenticated user's password
 *     description: >
 *       Requires the current password. This is not an email-based
 *       "forgot password" flow.
 *     security:
 *       - bearerAuth: []
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             $ref: '#/components/schemas/ChangePasswordRequest'
 *     responses:
 *       200:
 *         description: Password changed; a fresh access token is returned
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/LoginResponse'
 *       400:
 *         description: Validation failed
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/ErrorResponse'
 *       401:
 *         description: Not authenticated or current password incorrect
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/ErrorResponse'
 */
router.patch(
  '/change-password',
  requireAuth,
  changePasswordRules,
  validate,
  authController.changePassword
);

/**
 * @openapi
 * /api/auth/me/avatar:
 *   patch:
 *     tags: [Auth, Avatars]
 *     summary: Change the authenticated user's avatar
 *     description: >
 *       Sets the current user's avatar to one of the predefined ids from
 *       `GET /api/avatars`. The user is always taken from the token - any
 *       user id in the body is ignored - and no other profile field is
 *       changed. Image URLs, uploads and unknown ids are rejected. Limited to
 *       20 requests per user per minute.
 *     security:
 *       - bearerAuth: []
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema: { $ref: '#/components/schemas/UpdateAvatarRequest' }
 *           example: { avatarId: fire-dragon }
 *     responses:
 *       200:
 *         description: Avatar updated
 *         content:
 *           application/json:
 *             schema: { $ref: '#/components/schemas/UpdateAvatarResponse' }
 *       400:
 *         description: Missing or unknown avatarId
 *         content:
 *           application/json:
 *             schema: { $ref: '#/components/schemas/ErrorResponse' }
 *             example:
 *               success: false
 *               message: Validation failed
 *               errors:
 *                 - field: avatarId
 *                   message: avatarId must be one of the ids returned by GET /api/avatars
 *       401:
 *         description: Missing, invalid or expired token
 *         content:
 *           application/json:
 *             schema: { $ref: '#/components/schemas/ErrorResponse' }
 *       429:
 *         description: Too many avatar changes (code RATE_LIMITED, Retry-After header set)
 *         content:
 *           application/json:
 *             schema: { $ref: '#/components/schemas/ErrorResponse' }
 */
router.patch(
  '/me/avatar',
  requireAuth,
  avatarUpdateLimiter,
  updateAvatarRules,
  validate,
  authController.updateAvatar
);

module.exports = router;
