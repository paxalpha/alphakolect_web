import type { NextConfig } from 'next';
import { readEnv } from './src/env';

const env = readEnv(process.env);

const config: NextConfig = {
  reactStrictMode: true,
  poweredByHeader: false,
  images: { unoptimized: true },
  // One origin for the browser: the session cookies stay host-only and no cross-origin request is ever made.
  async rewrites() {
    return [{ source: '/v1/:path*', destination: `${env.apiOrigin}/v1/:path*` }];
  },
};

export default config;
