import type { QoqConfig } from '@ladamczyk/qoq-cli';

export default {
  stats: true,
  learning: true,
  format: {
    sources: ['.'],
  },
  knip: {
    entry: ['src/main.ts', 'src/adapters/repo-mcp.ts', 'src/prisma/migrate.ts', 'test/**/*.ts'],
    project: ['src/**/*.ts', 'test/**/*.ts'],
    ignoreBinaries: ['run'],
    ignoreDependencies: ['@prisma/client'],
  },
  lint: {
    engine: 'oxlint',
    configs: [
      {
        template: 'qoq-oxlint-ts',
        files: ['src/**/*.ts'],
        ignores: ['**/*.spec.ts'],
        rules: {},
      },
      {
        template: 'qoq-oxlint-ts-jest',
        files: ['src/**/*.spec.ts', 'test/**/*spec.ts'],
        rules: {
          'no-restricted-properties': [
            'error',
            ...['on', 'once'].map((property) => ({
              object: 'process',
              property,
              message:
                "A sandbox listener never sees unhandledRejection, and Jest's own handler already fails the test.",
            })),
          ],
        },
      },
    ],
  },
  justifyDisable: {
    severity: 'error',
  },
  future: {
    unstable_skill_agy_test_advisor: true,
    unstable_skill_agy_sheriff: true,
    unstable_skill_agy_review: true,
    unstable_skill_agy_explore: true,
    unstable_skill_agy_architect: true,
  },
} satisfies QoqConfig;
