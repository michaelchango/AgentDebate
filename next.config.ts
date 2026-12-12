import type { NextConfig } from 'next';

const nextConfig: NextConfig = {
  serverExternalPackages: ['cheerio'],
  // Linting runs via `pnpm lint` (ESLint CLI); the build only type-checks.
  eslint: {
    ignoreDuringBuilds: true,
  },
};

export default nextConfig;
