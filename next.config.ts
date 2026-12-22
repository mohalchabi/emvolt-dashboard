import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // Headless Chrome for the end-of-day PDFs. Both have to stay real Node
  // modules: the Chromium build ships its browser as files next to the code.
  serverExternalPackages: ["@sparticuz/chromium", "puppeteer-core"],
  // Its browser lives in bin/ as compressed archives that nothing imports,
  // so the build's file tracing leaves them out unless told otherwise. Without
  // them the live PDF route fails with "input directory ... bin does not exist".
  outputFileTracingIncludes: {
    "/api/reports/eod/*": ["./node_modules/@sparticuz/chromium/bin/**/*"],
  },
  experimental: {
    // InBody result uploads (src/lib/actions/inbody.ts) allow files up to 4.5MB;
    // Next's default Server Action body limit is 1MB, which rejects those uploads
    // before the action's own size check ever runs.
    serverActions: {
      bodySizeLimit: "5mb",
    },
  },
};

export default nextConfig;
