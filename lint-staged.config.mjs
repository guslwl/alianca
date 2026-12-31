import { defineConfig } from "lint-staged/config";

export default defineConfig({
  "*.{js,jsx,mjs,cjs,ts,tsx,mts,cts}": "eslint --no-warn-ignored",
  "*": "prettier --check --ignore-unknown",
});
