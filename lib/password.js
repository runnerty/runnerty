'use strict';

const crypto = require('crypto');
const { promisify } = require('util');

const scrypt = promisify(crypto.scrypt);

// Format: scrypt:<salt base64>:<hash base64> (scrypt defaults: N=16384, r=8, p=1)
const PREFIX = 'scrypt:';
const SALT_BYTES = 16;
const KEY_BYTES = 64;
const MIN_KEY_BYTES = 16;

/**
 * Constant-time comparison of two strings (avoids leaking the content through timing).
 */
function safeEqual(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string') return false;
  const hashA = crypto.createHash('sha256').update(a).digest();
  const hashB = crypto.createHash('sha256').update(b).digest();
  return crypto.timingSafeEqual(hashA, hashB);
}

function isPasswordHash(stored) {
  return typeof stored === 'string' && stored.startsWith(PREFIX);
}

/**
 * Hashes a password for the config file (general.api.users[].password).
 */
async function hashPassword(password) {
  if (typeof password !== 'string' || !password.length) throw new Error('The password cannot be empty');
  const salt = crypto.randomBytes(SALT_BYTES);
  const key = await scrypt(password, salt, KEY_BYTES);
  return `${PREFIX}${salt.toString('base64')}:${key.toString('base64')}`;
}

/**
 * Checks a password against the stored value: a scrypt hash or (backward compatibility) a plain text password.
 */
async function verifyPassword(password, stored) {
  if (typeof password !== 'string' || typeof stored !== 'string') return false;
  if (!isPasswordHash(stored)) return safeEqual(password, stored);

  const [saltB64, keyB64] = stored.slice(PREFIX.length).split(':');
  if (!saltB64 || !keyB64) return false;
  const expected = Buffer.from(keyB64, 'base64');
  if (expected.length < MIN_KEY_BYTES) return false;
  const actual = await scrypt(password, Buffer.from(saltB64, 'base64'), expected.length);
  return crypto.timingSafeEqual(expected, actual);
}

module.exports = { hashPassword, verifyPassword, isPasswordHash, safeEqual };
