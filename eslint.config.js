import js from '@eslint/js';
import globals from 'globals';

export default [
  {
    ignores: ['**/node_modules/**', 'desktop/release*/**', 'desktop/src/shared/**', 'coverage/**']
  },
  js.configs.recommended,
  {
    languageOptions: { ecmaVersion: 'latest', sourceType: 'module', globals: { ...globals.node } },
    linterOptions: { reportUnusedDisableDirectives: 'error' },
    rules: {
      'no-unused-vars': ['error', { argsIgnorePattern: '^_', caughtErrors: 'none' }],
      'no-control-regex': 'off',
      eqeqeq: ['error', 'always'],
      'no-var': 'error',
      'prefer-const': 'error',
      'no-console': ['warn', { allow: ['warn', 'error', 'log'] }],
      'no-throw-literal': 'error',
      'no-implicit-coercion': ['error', { allow: ['!!'] }],
      'no-unused-expressions': ['error', { allowTernary: true, allowShortCircuit: true }]
    }
  },
  {
    files: ['public/**/*.js', 'desktop/src/renderer/**/*.js'],
    languageOptions: { globals: { ...globals.browser } }
  },
  {
    files: ['desktop/src/preload.cjs'],
    languageOptions: { sourceType: 'commonjs', globals: { ...globals.node } }
  }
];
