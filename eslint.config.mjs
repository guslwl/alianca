import js from "@eslint/js";
import vitest from "@vitest/eslint-plugin";
import { defineConfig, globalIgnores } from "eslint/config";
import nextVitals from "eslint-config-next/core-web-vitals";
import nextTs from "eslint-config-next/typescript";
import prettier from "eslint-config-prettier/flat";

const NO_MOCKS_MESSAGE =
  "Do not mock modules, servers, or databases in tests (see AGENTS.md).";

const eslintConfig = defineConfig([
  {
    files: ["**/*.{js,mjs,cjs,jsx,ts,tsx,mts,cts}"],
    plugins: { js },
    extends: ["js/recommended"],
  },
  ...nextVitals,
  ...nextTs,
  {
    // eslint-config-next/typescript downgrades @typescript-eslint/no-unused-vars to "warn"
    // and disables core no-unused-vars; keep unused variables as errors so CI blocks them.
    rules: {
      "@typescript-eslint/no-unused-vars": "error",
    },
  },
  {
    files: ["tests/**/*.{js,mjs,cjs,jsx,ts,tsx,mts,cts}"],
    plugins: { vitest },
    rules: {
      ...vitest.configs.recommended.rules,
      "vitest/no-restricted-vi-methods": [
        "error",
        {
          mock: NO_MOCKS_MESSAGE,
          doMock: NO_MOCKS_MESSAGE,
          importMock: NO_MOCKS_MESSAGE,
          mockObject: NO_MOCKS_MESSAGE,
          mocked: NO_MOCKS_MESSAGE,
          spyOn: NO_MOCKS_MESSAGE,
          fn: NO_MOCKS_MESSAGE,
          stubGlobal: NO_MOCKS_MESSAGE,
          stubEnv: NO_MOCKS_MESSAGE,
        },
      ],
    },
  },
  prettier,
  // Override default ignores of eslint-config-next.
  globalIgnores([
    // Default ignores of eslint-config-next:
    ".next/**",
    "out/**",
    "build/**",
    "next-env.d.ts",
    "infra/migration-template.ts",
  ]),
]);

export default eslintConfig;
