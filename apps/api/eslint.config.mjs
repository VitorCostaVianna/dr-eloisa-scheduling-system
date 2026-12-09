// @ts-check
import eslint from '@eslint/js';
import eslintPluginPrettierRecommended from 'eslint-plugin-prettier/recommended';
import globals from 'globals';
import tseslint from 'typescript-eslint';

// Só o helper de fuso importa luxon (guia §7.1).
const LUXON = {
  name: 'luxon',
  message: 'Use common/time/clinic-time.ts: único importador de luxon.',
};

// Notificações só conhecem o contrato do agendamento (arquitetura §2.4). Repete o luxon:
// a última configuração da regra substitui as anteriores.
const onlyContracts = (allowed) => [
  'error',
  {
    paths: [LUXON],
    patterns: [
      {
        regex: `/scheduling/(?!${allowed})`,
        message: 'notifications/** só importa de scheduling/contracts/**.',
      },
    ],
  },
];

export default tseslint.config(
  {
    ignores: ['eslint.config.mjs'],
  },
  eslint.configs.recommended,
  ...tseslint.configs.recommendedTypeChecked,
  eslintPluginPrettierRecommended,
  {
    languageOptions: {
      globals: {
        ...globals.node,
        ...globals.jest,
      },
      sourceType: 'commonjs',
      parserOptions: {
        projectService: true,
        tsconfigRootDir: import.meta.dirname,
      },
    },
  },
  {
    rules: {
      '@typescript-eslint/no-explicit-any': 'off',
      '@typescript-eslint/no-floating-promises': 'warn',
      '@typescript-eslint/no-unsafe-argument': 'warn',
      "prettier/prettier": ["error", { endOfLine: "auto" }],
    },
  },
  {
    // Jest's `expect.any()`/`expect.stringMatching()` and supertest's untyped
    // `response.body` are typed `any` in their own ambient types — every test
    // that uses them trips the type-checked `no-unsafe-*` rules for reasons
    // that have nothing to do with real type-safety bugs in test code.
    files: ['**/*.spec.ts', 'test/**/*.ts'],
    rules: {
      '@typescript-eslint/no-unsafe-assignment': 'off',
      '@typescript-eslint/no-unsafe-member-access': 'off',
      '@typescript-eslint/no-unsafe-call': 'off',
    },
  },
  {
    files: ['**/*.ts'],
    ignores: ['src/common/time/clinic-time.ts'],
    rules: {
      'no-restricted-imports': ['error', { paths: [LUXON] }],
    },
  },
  {
    files: ['src/notifications/**/*.ts'],
    rules: { 'no-restricted-imports': onlyContracts('contracts/') },
  },
  {
    // Para importar o SchedulingModule, que exporta o AppointmentReader.
    files: ['src/notifications/notifications.module.ts'],
    rules: {
      'no-restricted-imports': onlyContracts(
        'contracts/|scheduling\\.module$',
      ),
    },
  },
);
