import type { NextConfig } from 'next';

const apiTarget = process.env['ADMIN_API_PROXY_TARGET'] ?? 'http://127.0.0.1:8001';

const nextConfig: NextConfig = {
    async rewrites() {
        return {
            beforeFiles: [
                { source: '/health', destination: apiTarget + '/health' },
                { source: '/ready', destination: apiTarget + '/ready' },
                { source: '/api/:path*', destination: apiTarget + '/api/:path*' },
            ],
            afterFiles: [],
            fallback: [],
        };
    },
};

export default nextConfig;
