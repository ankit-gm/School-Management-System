/** @type {import('@stryker-mutator/api/core').PartialStrykerOptions} */
export default {
  packageManager: 'pnpm',
  plugins: ['@stryker-mutator/vitest-runner', './stryker-ignore-log-messages.mjs'],
  ignorers: ['log-and-messages'],
  testRunner: 'vitest',
  coverageAnalysis: 'perTest',
  vitest: {
    configFile: 'vitest.unit.config.ts',
  },
  mutate: [
    'src/common/guards/*.ts',
    'src/modules/auth/auth.service.ts',
    'src/modules/roles/roles.service.ts',
    'src/modules/roles/casl-ability.factory.ts',
    'src/modules/fees/fees.service.ts',
    'src/modules/fees/razorpay.service.ts',
    'src/modules/content/content-policy.ts',
    'src/modules/content/content-pii-scanner.service.ts',
    'src/modules/content/content-sanitizer.ts',
    'src/modules/privacy/privacy-consent-policy.ts',
    '!src/**/*.spec.ts',
  ],
  ignoreStatic: true,
  concurrency: 4,
  reporters: ['clear-text', 'progress', 'json'],
  jsonReporter: {
    fileName: 'reports/mutation/mutation.json',
  },
  thresholds: {
    high: 85,
    low: 70,
    break: 82,
  },
};
