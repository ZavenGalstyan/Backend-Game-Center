'use strict';

const User = require('../models/user.model');
const ApiError = require('../utils/ApiError');
const { signAccessToken } = require('../utils/jwt');
const { DEFAULT_ROLE } = require('../config/roles');

/**
 * Register a new user. Role is forced to DEFAULT_ROLE regardless of input.
 * @returns {Promise<User>} the created user document
 */
async function registerUser({ username, email, password }) {
  const normalisedEmail = String(email).toLowerCase().trim();
  const normalisedUsername = String(username).trim();

  const existing = await User.findOne({
    $or: [{ email: normalisedEmail }, { username: normalisedUsername }],
  })
    .collation({ locale: 'en', strength: 2 }) // case-insensitive match
    .lean();

  if (existing) {
    if (existing.email === normalisedEmail) {
      throw ApiError.conflict('An account with that email already exists');
    }
    throw ApiError.conflict('That username is already taken');
  }

  try {
    const user = await User.create({
      username: normalisedUsername,
      email: normalisedEmail,
      password,
      role: DEFAULT_ROLE, // never taken from client input
    });
    return user;
  } catch (err) {
    // Race condition safety net: unique index rejects the duplicate.
    if (err.code === 11000) {
      const field = Object.keys(err.keyValue || {})[0] || 'account';
      throw ApiError.conflict(`An account with that ${field} already exists`);
    }
    throw err;
  }
}

/**
 * Authenticate with email + password.
 * @returns {Promise<{ user: User, accessToken: string }>}
 */
async function loginUser({ email, password }) {
  const normalisedEmail = String(email).toLowerCase().trim();

  // bcrypt only accepts strings; a non-string password (e.g. a JSON number)
  // can never be correct, and rejecting it before the lookup answers the same
  // way for every email.
  if (typeof password !== 'string') {
    throw ApiError.unauthorized('Invalid email or password');
  }

  const user = await User.findOne({ email: normalisedEmail }).select('+password');

  // Same error whether the email is unknown or the password is wrong, and
  // bcrypt runs on both paths so response time does not reveal which.
  const valid = user
    ? await user.comparePassword(password)
    : await User.compareDummyPassword(password);
  if (!user || !valid) {
    throw ApiError.unauthorized('Invalid email or password');
  }

  const accessToken = signAccessToken(user);
  return { user, accessToken };
}

/**
 * Change the password for an already-authenticated user.
 */
async function changePassword(userId, { currentPassword, newPassword }) {
  const user = await User.findById(userId).select('+password');
  if (!user) {
    throw ApiError.notFound('User not found');
  }

  const matches = await user.comparePassword(currentPassword);
  if (!matches) {
    throw ApiError.unauthorized('Current password is incorrect');
  }

  user.password = newPassword; // hashed by the pre-save hook
  await user.save();

  return user;
}

/**
 * Set the avatar of an already-authenticated user. Only `avatarId` is
 * written; `avatarId` must already be validated against the catalog.
 * @throws {ApiError} 404 if the user no longer exists
 */
async function updateAvatar(userId, avatarId) {
  const user = await User.findByIdAndUpdate(
    userId,
    { $set: { avatarId } },
    { new: true, runValidators: true }
  );
  if (!user) {
    throw ApiError.notFound('User not found');
  }
  return user;
}

module.exports = { registerUser, loginUser, changePassword, updateAvatar };
