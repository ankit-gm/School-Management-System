import swc from 'unplugin-swc';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    globals: true,
    root: './',
    environment: 'node',
    include: ['src/**/*.spec.ts', 'test/**/*.spec.ts', 'test/**/*.e2e-spec.ts'],
    testTimeout: 20000,
    hookTimeout: 20000,
  },
  plugins: [
    swc.vite({
      module: { type: 'es6' },
    }),
  ],
});
