import type { NextConfig } from "next";
import path from "path";

const agentSrc = path.join(__dirname, "../src");
const repoRoot = path.join(__dirname, "..");

const nextConfig: NextConfig = {
  outputFileTracingRoot: repoRoot,
  serverExternalPackages: ["tesseract.js", "jimp", "pdf-parse"],
  webpack: (config, { isServer }) => {
    if (isServer) {
      config.resolve.extensionAlias = {
        ".js": [".ts", ".tsx", ".js"],
      };
      config.resolve.alias = {
        ...config.resolve.alias,
        "@agent": agentSrc,
      };
    }
    return config;
  },
};

export default nextConfig;
