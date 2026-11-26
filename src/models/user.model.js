'use strict';

const mongoose = require('mongoose');
const bcrypt = require('bcrypt');
const env = require('../config/env');
const { ROLE_VALUES, DEFAULT_ROLE } = require('../config/roles');
const { AVATAR_IDS, DEFAULT_AVATAR_ID, resolveAvatarId } = require('../config/avatars');

const { Schema } = mongoose;

const userSchema = new Schema(
  {
    username: {
      type: String,
      required: [true, 'Username is required'],
      trim: true,
      minlength: [3, 'Username must be at least 3 characters long'],
      maxlength: [30, 'Username must be at most 30 characters long'],
      unique: true,
    },
    email: {
      type: String,
      required: [true, 'Email is required'],
      trim: true,
      lowercase: true,
      unique: true,
    },
    password: {
      type: String,
      required: [true, 'Password is required'],
      minlength: [8, 'Password must be at least 8 characters long'],
      // Never returned by default queries / toJSON.
      select: false,
    },
    role: {
      type: String,
      enum: {
        values: ROLE_VALUES,
        message: 'Invalid role: {VALUE}',
      },
      default: DEFAULT_ROLE,
    },
    // Id from the predefined catalog only (config/avatars); images live in the
    // frontend. Documents created before this field existed get the default
    // when loaded.
    avatarId: {
      type: String,
      enum: {
        values: AVATAR_IDS,
        message: 'Invalid avatarId: {VALUE}',
      },
      default: DEFAULT_AVATAR_ID,
    },
  },
  {
    timestamps: true, // adds createdAt / updatedAt
    toJSON: {
      virtuals: true,
      transform(_doc, ret) {
        ret.id = ret._id;
        delete ret._id;
        delete ret.__v;
        delete ret.password;
        return ret;
      },
    },
    toObject: { virtuals: true },
  }
);

// Unique indexes come from `unique: true` on the `email` and `username` paths
// above. App-layer checks (auth.service) give friendly messages; the indexes
// are the hard race-condition guard.

/**
 * Hash the password whenever it is set/changed.
 */
userSchema.pre('save', async function hashPassword(next) {
  if (!this.isModified('password')) return next();

  try {
    this.password = await bcrypt.hash(this.password, env.bcryptSaltRounds);
    return next();
  } catch (err) {
    return next(err);
  }
});

/**
 * Compare a plaintext candidate against the stored hash.
 * Requires that the document was loaded with `.select('+password')`.
 */
userSchema.methods.comparePassword = function comparePassword(candidate) {
  return bcrypt.compare(candidate, this.password);
};

/**
 * Cost-12 bcrypt hash of a random secret that was discarded after hashing, so
 * no password matches it. Precomputed: hashing per request would cost more
 * than a comparison and would not match the stored-hash work.
 */
const DUMMY_PASSWORD_HASH = '$2b$12$h87oDeGXRj060mBkkNd6feJVB40nop4M5oU/WMLAZTTwzMJc92Nqe';

/**
 * Run the same bcrypt comparison work as comparePassword when there is no
 * user to compare against, so a login for an unknown email takes roughly as
 * long as one with a wrong password. The result must never authenticate.
 */
userSchema.statics.compareDummyPassword = async function compareDummyPassword(candidate) {
  await bcrypt.compare(candidate, DUMMY_PASSWORD_HASH);
  return false;
};

userSchema.statics.DUMMY_PASSWORD_HASH = DUMMY_PASSWORD_HASH;

/**
 * Public-safe representation of the user.
 */
userSchema.methods.toPublicJSON = function toPublicJSON() {
  return {
    id: this._id.toString(),
    username: this.username,
    avatarId: resolveAvatarId(this.avatarId),
    email: this.email,
    role: this.role,
    createdAt: this.createdAt,
    updatedAt: this.updatedAt,
  };
};

module.exports = mongoose.model('User', userSchema);
