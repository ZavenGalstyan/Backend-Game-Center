'use strict';

const { body, param, query } = require('express-validator');

const {
  NAME_MIN_LENGTH,
  NAME_MAX_LENGTH,
  DESCRIPTION_MIN_LENGTH,
  DESCRIPTION_MAX_LENGTH,
  GAME_REQUEST_STATUSES,
} = require('../models/gameRequest.model');

const MAX_LIMIT = 100;
const SEARCH_MAX_LENGTH = 100;
const EMAIL_MAX_LENGTH = 254;

/** Required, trimmed string field with a length range. */
function requiredText(field, min, max) {
  return body(field)
    .exists({ values: 'null' })
    .withMessage(`${field} is required`)
    .bail()
    .custom((value) => typeof value === 'string')
    .withMessage(`${field} must be a string`)
    .bail()
    .trim()
    .notEmpty()
    .withMessage(`${field} is required`)
    .bail()
    .isLength({ min, max })
    .withMessage(`${field} must be between ${min} and ${max} characters`);
}

const createGameRequestRules = [
  requiredText('firstName', NAME_MIN_LENGTH, NAME_MAX_LENGTH),
  requiredText('lastName', NAME_MIN_LENGTH, NAME_MAX_LENGTH),
  body('email')
    .exists({ values: 'null' })
    .withMessage('email is required')
    .bail()
    .custom((value) => typeof value === 'string')
    .withMessage('email must be a string')
    .bail()
    .trim()
    .notEmpty()
    .withMessage('email is required')
    .bail()
    .isLength({ max: EMAIL_MAX_LENGTH })
    .withMessage(`email must be at most ${EMAIL_MAX_LENGTH} characters`)
    .bail()
    .isEmail()
    .withMessage('A valid email address is required')
    .toLowerCase(),
  requiredText('description', DESCRIPTION_MIN_LENGTH, DESCRIPTION_MAX_LENGTH),
];

const listGameRequestsRules = [
  query('page')
    .optional()
    .isInt({ min: 1 })
    .withMessage('page must be a positive integer')
    .toInt(),
  query('limit')
    .optional()
    .isInt({ min: 1, max: MAX_LIMIT })
    .withMessage(`limit must be an integer between 1 and ${MAX_LIMIT}`)
    .toInt(),
  query('search')
    .optional()
    .isString()
    .withMessage('search must be a string')
    .bail()
    .trim()
    .isLength({ max: SEARCH_MAX_LENGTH })
    .withMessage(`search must be at most ${SEARCH_MAX_LENGTH} characters`),
  query('status')
    .optional()
    .isIn(GAME_REQUEST_STATUSES)
    .withMessage(`status must be one of: ${GAME_REQUEST_STATUSES.join(', ')}`),
];

const updateGameRequestStatusRules = [
  param('id').isMongoId().withMessage('id must be a valid MongoDB ObjectId'),
  body('status')
    .exists({ values: 'null' })
    .withMessage('status is required')
    .bail()
    .isIn(GAME_REQUEST_STATUSES)
    .withMessage(`status must be one of: ${GAME_REQUEST_STATUSES.join(', ')}`),
];

module.exports = {
  createGameRequestRules,
  listGameRequestsRules,
  updateGameRequestStatusRules,
};
