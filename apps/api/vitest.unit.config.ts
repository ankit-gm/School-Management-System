import swc from 'unplugin-swc';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    globals: true,
    root: './',
    environment: 'node',
    include: [
      'src/modules/auth/**/*.spec.ts',
      'src/modules/roles/roles.service.spec.ts',
      'src/modules/roles/casl-ability.factory.spec.ts',
      'src/common/guards/**/*.spec.ts',
      'src/modules/fees/**/*.spec.ts',
      'src/modules/content/**/*.spec.ts',
      'src/modules/privacy/privacy.service.spec.ts',
    ],
    testTimeout: 15000,
  },
  plugins: [
    swc.vite({
      module: { type: 'es6' },
    }),
  ],
});
