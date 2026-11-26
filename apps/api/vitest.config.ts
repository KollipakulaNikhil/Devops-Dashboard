import { defineConfig } from "vitest/config";

// Dummy values so modules that import src/config.ts load in unit tests.
// Nothing in the unit tests talks to a database or external service.
export default defineConfig({
  test: {
    env: {
      NODE_ENV: "test",
      DATABASE_URL: "postgresql://test:test@localhost:5999/test",
      JWT_SECRET: "test-secret-not-used",
      ENCRYPTION_KEY: "0".repeat(64),
      SCHEDULER_ENABLED: "false",
    },
  },
});
