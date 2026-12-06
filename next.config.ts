import type { NextConfig } from 'next';

const config: NextConfig = {
  agentRules: false,
  devIndicators: false,
  experimental: { agentUpgrade: false },
  turbopack: { root: process.cwd() },
  async rewrites() {
    return [{ source: '/api/:path*', destination: `http://127.0.0.1:${process.env.QUICKLIFT_API_PORT || '3001'}/api/:path*` }];
  },
};

export default config;
