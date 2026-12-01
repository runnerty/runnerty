'use strict';

const crypto = require('crypto');

// scrypt runs in the libuv thread pool (4 threads by default), shared with file system operations. At most this
// number of checks run at the same time, so a burst of logins cannot take the whole pool.
const MAX_CONCURRENT_SCRYPT = 2;
let runningScrypt = 0;
const waitingScrypt = [];

async function withScryptSlot(task) {
  if (runningScrypt >= MAX_CONCURRENT_SCRYPT) {
    await new Promise(resolve => waitingScrypt.push(resolve));
  }
  runningScrypt++;
  try {
    return await task();
  } finally {
    runningScrypt--;
    const next = waitingScrypt.shift();
    if (next) next();
  }
}

// crypto.scrypt is resolved on every call (it can be observed in tests).
function scrypt(password, salt, keylen) {
  return withScryptSlot(
    () =>
      new Promise((resolve, reject) => {
        crypto.scrypt(password, salt, keylen, (err, key) => (err ? reject(err) : resolve(key)));
      })
  );
}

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

let dummyHash;
// Hash used to spend the same time when there is no real hash to check.
function getDummyHash() {
  if (!dummyHash) dummyHash = hashPassword(crypto.randomUUID());
  return dummyHash;
}

/**
 * Checks the credentials of a login against the configured users ({ user, password }).
 * When any password is hashed, every attempt runs exactly one scrypt check, whatever the user (known or not),
 * the stored password (hash or plain text) or the received password (missing, not a string...): the response
 * time does not reveal which users exist.
 */
async function authenticate(users, user, password) {
  const candidate = typeof password === 'string' ? password : '';
  let account;
  for (const configured of users) {
    if (safeEqual(configured.user, user) && !account) account = configured;
  }

  let granted = false;
  if (account && isPasswordHash(account.password)) {
    granted = await verifyPassword(candidate, account.password);
  } else {
    if (users.some(configured => isPasswordHash(configured.password))) {
      await verifyPassword(candidate, await getDummyHash());
    }
    if (account) granted = safeEqual(candidate, account.password);
  }
  // Empty passwords are never valid.
  return granted && candidate.length > 0;
}

module.exports = { hashPassword, verifyPassword, isPasswordHash, safeEqual, authenticate, getDummyHash };
module.exports.MAX_CONCURRENT_SCRYPT = MAX_CONCURRENT_SCRYPT;
