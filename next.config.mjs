/** @type {import('next').NextConfig} */
const nextConfig = {
  async rewrites() {
    return [
      // Keep API routes as-is
      {
        source: '/api/:path*',
        destination: '/api/:path*',
      },
      // SPA-style: serve index.html for all other routes (e.g. /callback)
      {
        source: '/:path*',
        destination: '/index.html',
      },
    ];
  },
};

export default nextConfig;

