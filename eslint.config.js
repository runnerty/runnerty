'use strict';

const js = require('@eslint/js');
const globals = require('globals');
const jest = require('eslint-plugin-jest');
const prettierRecommended = require('eslint-plugin-prettier/recommended');

module.exports = [
  {
    ignores: ['**/node_modules/', 'coverage/', 'samples/']
  },
  js.configs.recommended,
  {
    files: ['**/*.js'],
    languageOptions: {
      ecmaVersion: 2022,
      sourceType: 'commonjs',
      globals: {
        ...globals.node
      }
    },
    linterOptions: {
      reportUnusedDisableDirectives: 'error'
    },
    rules: {
      'default-case': 'error',
      'no-console': 'error',
      'no-var': 'error',
      'no-caller': 'error',
      'no-throw-literal': 'error',
      'no-unneeded-ternary': 'error',
      'prefer-const': 'error',
      'no-unused-vars': ['error', { vars: 'all', args: 'none', caughtErrors: 'none', ignoreRestSiblings: false }],
      // Technical debt kept visible as warnings until it is refactored:
      'no-async-promise-executor': 'warn',
      'no-prototype-builtins': 'warn',
      'no-useless-assignment': 'warn',
      'no-useless-catch': 'warn',
      'no-useless-escape': 'warn',
      'preserve-caught-error': 'warn'
    }
  },
  {
    files: ['__tests__/**/*.js'],
    ...jest.configs['flat/recommended']
  },
  {
    // The end2end specs drive a child process through a callback helper.
    files: ['__tests__/end2end.spec.js'],
    rules: {
      'jest/no-done-callback': 'off'
    }
  },
  prettierRecommended
];
