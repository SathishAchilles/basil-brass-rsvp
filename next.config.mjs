/** @type {import('next').NextConfig} */
const nextConfig = {
  serverExternalPackages: ["exceljs", "@electric-sql/pglite"],
  // Tests run their own dev server next to any running one, so they build into a separate folder.
  // The dev badge sits bottom-right, clear of the sidebar.
  ...(process.env.NEXT_DIST_DIR ? { distDir: process.env.NEXT_DIST_DIR, devIndicators: false } : { devIndicators: { position: "bottom-right" } }),
};
export default nextConfig;
