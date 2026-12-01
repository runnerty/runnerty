'use strict';

// Runs before anything else and must keep working on old Node versions:
// no modern syntax and no dependencies that require a recent Node.
const semver = require('semver');
const pkg = require('../package.json');

const engineRequired = pkg.engines.node;
const localNodeVersion = process.versions.node;

if (!semver.satisfies(localNodeVersion, engineRequired)) {
  // eslint-disable-next-line no-console
  console.error(
    '\n  Incompatible Node version\n\n' +
      '  Runnerty ' +
      pkg.version +
      ' requires a Node version ' +
      engineRequired +
      ' (current ' +
      localNodeVersion +
      ')\n'
  );
  process.exit(1);
}
