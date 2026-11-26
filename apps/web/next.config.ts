import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  output: "standalone",
  cacheComponents: true,
  partialPrefetching: true,
  experimental: {
    // Platform pages render only after the client-side session check, so
    // automatic instant-navigation validation sees every page as "dropped".
    // Validate only segments that explicitly export `instant`.
    instantInsights: { validationLevel: "manual-warning" },
  },
  // The browser only ever talks to this origin: /api/* is proxied to the API
  // server, so there is no CORS and the session cookie is first-party.
  async rewrites() {
    const api = process.env.API_INTERNAL_URL ?? "http://localhost:4000";
    return [{ source: "/api/:path*", destination: `${api}/api/:path*` }];
  },
  images: { remotePatterns: [{ hostname: "avatars.githubusercontent.com" }, { hostname: "api.dicebear.com" }] },
  turbopack: {
    rules: {
      "*.css": {
        loaders: ["@tailwindcss/turbopack"],
        as: "*.css",
      },
    },
  },
};

export default nextConfig;
