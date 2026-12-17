'use strict';

// Password rules shared by the API and the recovery CLI.

const crypto = require('crypto');

const BCRYPT_COST = 10;
const PASSWORD_MIN_LENGTH = 12;
// bcrypt silently ignores everything after byte 72, so longer passwords are rejected instead.
const PASSWORD_MAX_BYTES = 72;

// Values that are published in this repository or its docs. They are never accepted as a password.
const KNOWN_DEFAULT_PASSWORDS = new Set([
  'admin123',
  'admin',
  'password',
  'changeme',
  'change-me',
  'ctrltab',
  'your-secure-password',
  'please-change-this-secret',
  'dev-secret-change-in-production',
]);

function isKnownDefaultPassword(password) {
  return typeof password === 'string' && KNOWN_DEFAULT_PASSWORDS.has(password.trim().toLowerCase());
}

// Returns null when the password is acceptable, otherwise { code, error }.
function checkPasswordPolicy(password, username) {
  if (typeof password !== 'string' || password === '') {
    return { code: 'password_required', error: 'Password is required' };
  }
  if ([...password].length < PASSWORD_MIN_LENGTH) {
    return { code: 'password_too_short', error: `Password must be at least ${PASSWORD_MIN_LENGTH} characters` };
  }
  if (Buffer.byteLength(password, 'utf8') > PASSWORD_MAX_BYTES) {
    return { code: 'password_too_long', error: `Password must be at most ${PASSWORD_MAX_BYTES} bytes` };
  }
  if (typeof username === 'string' && password.toLowerCase() === username.toLowerCase()) {
    return { code: 'password_same_as_username', error: 'Password must not be the same as the username' };
  }
  if (isKnownDefaultPassword(password)) {
    return { code: 'password_too_common', error: 'This password is published as a default and cannot be used' };
  }
  return null;
}

// 24 URL-safe characters, the same shape as `openssl rand -base64 18 | tr '+/' '-_'`.
function generatePassword() {
  return crypto.randomBytes(18).toString('base64url');
}

module.exports = {
  KNOWN_DEFAULT_PASSWORDS: [...KNOWN_DEFAULT_PASSWORDS],
  BCRYPT_COST,
  PASSWORD_MIN_LENGTH,
  checkPasswordPolicy,
  generatePassword,
  isKnownDefaultPassword,
};
