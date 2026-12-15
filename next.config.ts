import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // The gateway sends a different Host header; allow all hosts in preview environments.
  allowedDevOrigins: ["*"],
  serverExternalPackages: ["@prisma/client", "bcryptjs", "@stellar/stellar-sdk"],
  experimental: {
    // Keep the build within sandbox memory limits while heavy 3D code is dynamic-imported.
    webpackMemoryOptimizations: true,
  },
  async headers() {
    return [
      {
        source: "/(.*)",
        headers: [
          { key: "X-Content-Type-Options", value: "nosniff" },
          { key: "X-Frame-Options", value: "DENY" },
          { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
          { key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=()" },
        ],
      },
    ];
  },
};

export default nextConfig;
