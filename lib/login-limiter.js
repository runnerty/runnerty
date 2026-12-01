'use strict';

/**
 * In-memory limit of failed logins.
 * After `maxAttempts` failures of the same key within `blockTimeMs`, the key is blocked for `blockTimeMs`.
 * A successful login resets the key. `maxAttempts` = 0 disables the limit.
 */
class LoginLimiter {
  constructor({ maxAttempts = 5, blockTimeMs = 15 * 60 * 1000, maxEntries = 10000 } = {}) {
    this.maxAttempts = maxAttempts;
    this.blockTimeMs = blockTimeMs;
    this.maxEntries = maxEntries;
    this.entries = new Map();
  }

  static key(ip, user) {
    return `${ip}|${user}`;
  }

  /**
   * Milliseconds the key is still blocked (0 if it is not blocked).
   */
  blockedFor(key, now = Date.now()) {
    if (!this.maxAttempts) return 0;
    const entry = this.entries.get(key);
    if (!entry) return 0;
    if (entry.blockedUntil > now) return entry.blockedUntil - now;
    if (now - entry.firstFailure >= this.blockTimeMs) this.entries.delete(key);
    return 0;
  }

  fail(key, now = Date.now()) {
    if (!this.maxAttempts) return;
    let entry = this.entries.get(key);
    if (!entry || now - entry.firstFailure >= this.blockTimeMs) {
      entry = { failures: 0, firstFailure: now, blockedUntil: 0 };
    }
    entry.failures += 1;
    if (entry.failures >= this.maxAttempts) entry.blockedUntil = now + this.blockTimeMs;
    this.entries.delete(key);
    this.entries.set(key, entry);
    this.prune(now);
  }

  reset(key) {
    this.entries.delete(key);
  }

  // Bounded memory: drop expired entries and, if still too many, the oldest ones.
  prune(now) {
    if (this.entries.size <= this.maxEntries) return;
    for (const [key, entry] of this.entries) {
      if (entry.blockedUntil <= now && now - entry.firstFailure >= this.blockTimeMs) this.entries.delete(key);
    }
    for (const key of this.entries.keys()) {
      if (this.entries.size <= this.maxEntries) break;
      this.entries.delete(key);
    }
  }
}

module.exports = LoginLimiter;
