import { defineConfig } from 'vitest/config';

// Unit tests for the framework-free modules (src/lib/travel/). The docker
// check suite in scripts/test/ remains the integration gate.
export default defineConfig({
  test: {
    include: ['tests/unit/**/*.test.ts'],
  },
});
