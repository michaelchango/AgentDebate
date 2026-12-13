import path from 'node:path';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  resolve: {
    // Mirrors the "@/*" path alias from tsconfig.json so that route handlers
    // can be imported in tests as well.
    alias: {
      '@': path.resolve(process.cwd(), 'src'),
    },
  },
});
