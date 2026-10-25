'use strict';

const express = require('express');

const avatarController = require('../controllers/avatar.controller');

const router = express.Router();

/**
 * @openapi
 * tags:
 *   - name: Avatars
 *     description: Predefined user avatars (ids only - images are frontend assets)
 */

/**
 * @openapi
 * /api/avatars:
 *   get:
 *     tags: [Avatars]
 *     summary: List the predefined avatars
 *     description: >
 *       Public. Returns all 50 selectable avatars with their id, display name
 *       and category, plus the category list and the default avatar id. No
 *       image URLs are returned - the frontend maps each id to its own image
 *       asset. Ids are stable and never renamed. Cacheable for one hour.
 *     responses:
 *       200:
 *         description: The avatar catalog
 *         content:
 *           application/json:
 *             schema: { $ref: '#/components/schemas/AvatarCatalogResponse' }
 */
router.get('/', avatarController.listAvatars);

module.exports = router;
