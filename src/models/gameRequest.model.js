'use strict';

const mongoose = require('mongoose');

const { Schema } = mongoose;

const NAME_MIN_LENGTH = 2;
const NAME_MAX_LENGTH = 100;
const DESCRIPTION_MIN_LENGTH = 20;
const DESCRIPTION_MAX_LENGTH = 2000;

const GAME_REQUEST_STATUSES = Object.freeze([
  'pending',
  'reviewing',
  'contacted',
  'completed',
  'rejected',
]);
const DEFAULT_GAME_REQUEST_STATUS = 'pending';

/**
 * A custom game request submitted by an authenticated user. Contact details
 * are stored as typed in the form (they may differ from the account's own
 * email); `userId` always comes from the JWT.
 */
const gameRequestSchema = new Schema(
  {
    userId: {
      type: Schema.Types.ObjectId,
      ref: 'User',
      required: [true, 'userId is required'],
    },
    firstName: {
      type: String,
      required: [true, 'firstName is required'],
      trim: true,
      minlength: [NAME_MIN_LENGTH, `firstName must be at least ${NAME_MIN_LENGTH} characters`],
      maxlength: [NAME_MAX_LENGTH, `firstName must be at most ${NAME_MAX_LENGTH} characters`],
    },
    lastName: {
      type: String,
      required: [true, 'lastName is required'],
      trim: true,
      minlength: [NAME_MIN_LENGTH, `lastName must be at least ${NAME_MIN_LENGTH} characters`],
      maxlength: [NAME_MAX_LENGTH, `lastName must be at most ${NAME_MAX_LENGTH} characters`],
    },
    email: {
      type: String,
      required: [true, 'email is required'],
      trim: true,
      lowercase: true,
    },
    description: {
      type: String,
      required: [true, 'description is required'],
      trim: true,
      minlength: [
        DESCRIPTION_MIN_LENGTH,
        `description must be at least ${DESCRIPTION_MIN_LENGTH} characters`,
      ],
      maxlength: [
        DESCRIPTION_MAX_LENGTH,
        `description must be at most ${DESCRIPTION_MAX_LENGTH} characters`,
      ],
    },
    status: {
      type: String,
      enum: {
        values: GAME_REQUEST_STATUSES,
        message: 'Invalid status: {VALUE}',
      },
      default: DEFAULT_GAME_REQUEST_STATUS,
    },
  },
  {
    timestamps: true,
    toJSON: {
      transform(_doc, ret) {
        ret.id = ret._id;
        delete ret._id;
        delete ret.__v;
        return ret;
      },
    },
  }
);

// Admin listing: newest first, optionally filtered by status; _id breaks ties.
gameRequestSchema.index({ createdAt: -1, _id: -1 });
gameRequestSchema.index({ status: 1, createdAt: -1, _id: -1 });

const GameRequest = mongoose.model('GameRequest', gameRequestSchema);

module.exports = GameRequest;
module.exports.NAME_MIN_LENGTH = NAME_MIN_LENGTH;
module.exports.NAME_MAX_LENGTH = NAME_MAX_LENGTH;
module.exports.DESCRIPTION_MIN_LENGTH = DESCRIPTION_MIN_LENGTH;
module.exports.DESCRIPTION_MAX_LENGTH = DESCRIPTION_MAX_LENGTH;
module.exports.GAME_REQUEST_STATUSES = GAME_REQUEST_STATUSES;
module.exports.DEFAULT_GAME_REQUEST_STATUS = DEFAULT_GAME_REQUEST_STATUS;
