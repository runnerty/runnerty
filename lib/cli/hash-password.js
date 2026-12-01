'use strict';
/* eslint-disable no-console */

const { hashPassword } = require('../password.js');
const colors = require('../colors.js');

function readStdin() {
  return new Promise((resolve, reject) => {
    let data = '';
    process.stdin.setEncoding('utf8');
    process.stdin.on('data', chunk => (data += chunk));
    process.stdin.on('end', () => resolve(data.replace(/\r?\n$/, '')));
    process.stdin.on('error', reject);
  });
}

// Reads a line from the terminal without echoing it.
function promptHidden(question) {
  return new Promise((resolve, reject) => {
    const stdin = process.stdin;
    let input = '';
    process.stderr.write(question);
    stdin.setRawMode(true);
    stdin.setEncoding('utf8');
    stdin.resume();

    function cleanup() {
      stdin.setRawMode(false);
      stdin.pause();
      stdin.removeListener('data', onData);
      process.stderr.write('\n');
    }

    function onData(chunk) {
      for (const char of chunk) {
        if (char === '\r' || char === '\n' || char === '\u0004') {
          cleanup();
          return resolve(input);
        }
        if (char === '\u0003') {
          cleanup();
          return reject(new Error('Cancelled'));
        }
        if (char === '\u007f' || char === '\b') {
          input = input.slice(0, -1);
        } else {
          input += char;
        }
      }
    }

    stdin.on('data', onData);
  });
}

async function readPassword() {
  if (!process.stdin.isTTY) return readStdin();
  const password = await promptHidden('Password: ');
  const confirmation = await promptHidden('Repeat password: ');
  if (password !== confirmation) throw new Error('The passwords do not match');
  return password;
}

/**
 * `runnerty hash-password`: prints a scrypt hash for general.api.users[].password.
 * The hash goes to stdout and the messages to stderr, so it can be redirected.
 */
async function hashPasswordCommand() {
  try {
    const password = await readPassword();
    const hash = await hashPassword(password);
    console.log(hash);
    if (process.stdout.isTTY) {
      console.error(colors.bold(`${colors.green('✔')} Use it as the password of the user in general.api.users.`));
    }
  } catch (err) {
    console.error(colors.bold(`${colors.red('✖')} ${err.message}`));
    process.exitCode = 1;
  }
}

module.exports = hashPasswordCommand;
