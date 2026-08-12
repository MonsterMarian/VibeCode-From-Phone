import type { NextConfig } from "next";

/**
 * Statický export do `out/`. Ty soubory servíruje agent na PC (jako PWA)
 * a stejné soubory se balí do APK přes Capacitor — v obou případech tam
 * neběží žádný Node, appka je jen hromada statických souborů, která se
 * přes HTTP baví s agentem.
 *
 * `trailingSlash` proto, aby každá routa měla vlastní index.html.
 */
const nextConfig: NextConfig = {
  reactStrictMode: true,
  output: "export",
  trailingSlash: true,
  images: { unoptimized: true },
};

export default nextConfig;
