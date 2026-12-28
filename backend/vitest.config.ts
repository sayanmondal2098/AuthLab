import { defineConfig } from "vitest/config";

// Tests supply explicit configuration. Never load the developer's database login.
export default defineConfig({ envDir: false });
