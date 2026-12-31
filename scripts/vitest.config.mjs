import { join } from "node:path";
import { tmpdir } from "node:os";

export default {
  cacheDir: join(tmpdir(), "vite-release"),
  test: {
    cache: false,
    include: ["scripts/tests/**/*.test.ts"],
    environment: "node",
    pool: "threads",
    testTimeout: 60_000
  }
};
