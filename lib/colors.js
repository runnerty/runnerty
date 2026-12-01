'use strict';

const { styleText } = require('util');

/**
 * Minimal replacement of the `colors` package API used by the CLI, built on Node's util.styleText.
 * Like `colors`, every function joins its arguments with a space.
 */
function style(format) {
  return (...args) => styleText(format, args.map(String).join(' '));
}

module.exports = {
  bold: style('bold'),
  green: style('green'),
  yellow: style('yellow'),
  red: style('red'),
  bgGreen: style('bgGreen')
};
