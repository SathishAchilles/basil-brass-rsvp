/** @type {import('next').NextConfig} */
const nextConfig = {
  serverExternalPackages: ["exceljs", "@electric-sql/pglite"],
  // Tests run their own dev server next to any running one, so they build into a separate folder.
  ...(process.env.NEXT_DIST_DIR ? { distDir: process.env.NEXT_DIST_DIR, devIndicators: false } : {}),
};
export default nextConfig;
