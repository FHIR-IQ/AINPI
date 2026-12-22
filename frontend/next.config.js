/** @type {import('next').NextConfig} */
const nextConfig = {
  env: {
    // Empty string for serverless (Next.js API routes) - no external backend needed
    NEXT_PUBLIC_API_URL: process.env.NEXT_PUBLIC_API_URL || '',
  },
  // Headers belong here rather than in vercel.json: for a framework project
  // Vercel defers to the Next.js config, and headers set in vercel.json were
  // silently not applied.
  async headers() {
    return [
      {
        // The /api/v1 tree is the published static contract. External consumers
        // read it directly, so allow cross-origin reads and let the CDN serve
        // it without revalidating against the origin every time. Content only
        // changes on deploy, which purges the cache anyway.
        source: '/api/v1/:path*',
        headers: [
          {
            key: 'Cache-Control',
            value: 'public, max-age=0, s-maxage=86400, stale-while-revalidate=604800',
          },
          { key: 'Access-Control-Allow-Origin', value: '*' },
          { key: 'Access-Control-Allow-Methods', value: 'GET, OPTIONS' },
          { key: 'Access-Control-Allow-Headers', value: 'Content-Type' },
        ],
      },
      {
        source: '/:path*',
        headers: [
          {
            key: 'Content-Security-Policy',
            value: "frame-ancestors 'self'; base-uri 'self'; object-src 'none'; form-action 'self' https:; upgrade-insecure-requests",
          },
          { key: 'X-Content-Type-Options', value: 'nosniff' },
          { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
          { key: 'X-Frame-Options', value: 'SAMEORIGIN' },
          {
            key: 'Permissions-Policy',
            value: 'camera=(), microphone=(), geolocation=(), payment=()',
          },
        ],
      },
      {
        // Provider profiles read CMS and NPPES live on every visit. They must
        // never be crawled or indexed. robots.ts and the page metadata say the
        // same; this header covers a crawler that ignores both.
        source: '/provider/:path*',
        headers: [{ key: 'X-Robots-Tag', value: 'noindex, nofollow' }],
      },
      {
        // OAuth sign-in. Listed after the rule above so its CSP replaces the
        // site-wide one: form-action governs where the form's 303 may land,
        // which for desktop clients is a loopback URL or an app scheme
        // (APP_SCHEMES in src/lib/oauth.ts; keep the two lists equal). Never
        // framed, so a key cannot be typed into a page dressed up by a framer.
        source: '/oauth/authorize',
        headers: [
          {
            key: 'Content-Security-Policy',
            value:
              "frame-ancestors 'none'; base-uri 'self'; object-src 'none'; " +
              "form-action 'self' https: http://localhost:* http://127.0.0.1:* http://[::1]:* cursor: vscode: vscode-insiders: windsurf:",
          },
          { key: 'X-Frame-Options', value: 'DENY' },
        ],
      },
    ];
  },
  async redirects() {
    return [
      // /landscape was the original deep URL for the treemap. As of 2026-06-02
      // the homepage renders the same content directly; keep external bookmarks
      // and the social-share-card URL working.
      { source: '/landscape', destination: '/#landscape', permanent: true },
      // The 14-day trial page became the developer key page on 2026-12-22.
      { source: '/trial', destination: '/access', permanent: true },
      // The old production host still answered every path and was what a web
      // search returned for "AINPI" (2026-12-19). One host, so search engines
      // and old links settle on ainpi.dev. Only this exact host: previews and
      // the per-deployment addresses that crons call are other hosts.
      {
        source: '/:path*',
        has: [{ type: 'host', value: 'ainpi.vercel.app' }],
        destination: 'https://ainpi.dev/:path*',
        permanent: true,
      },
      // The old NPI deep link on /npd moves to the provider page. Only a
      // 10-digit value matches, so a malformed one stays on /npd.
      {
        source: '/npd',
        has: [{ type: 'query', key: 'npi', value: '(?<npi>\\d{10})' }],
        destination: '/provider/:npi',
        permanent: false,
      },
    ];
  },
  webpack(config) {
    // /npd-mcp imports docs/npd-mcp/tool-goals.md as a string, so the text is
    // part of the bundle. The page re-renders in a lambda (revalidate = 600)
    // and Vercel's Root Directory is frontend/, so a runtime read of ../docs
    // could find no file there. Scoped to that folder so no other .md changes.
    config.module.rules.push({
      test: /docs[\\/]npd-mcp[\\/].*\.md$/,
      type: 'asset/source',
    });
    return config;
  },
  // Both keys below sat under `experimental` until Next 15 made them top level.
  //
  // undici is loaded from node_modules rather than bundled, so the endpoint
  // probe (src/lib/endpoint-capabilities.ts) runs the same undici Agent and
  // fetch the tests exercise. The tracer copies the package into the lambda.
  serverExternalPackages: ['undici'],
  // public/api/v1/** is served as static CDN assets by Vercel, never read from
  // inside a lambda at runtime — the loaders only touch them during `next build`
  // for static page generation. Tracer is over-inclusive and bundles them into
  // every serverless function, blowing past Vercel's 250 MB limit once the
  // per-state H37/H38/H39 CSVs and the 508K-row PECOS detail files landed.
  outputFileTracingExcludes: {
    '*': [
      'public/api/v1/findings/**',
      'public/api/v1/states/**',
      // The explorer payload is 51 state files of county and ZIP detail.
      // A new directory under public/api/v1/ is NOT covered by the two
      // entries above, and the tracer would bundle the whole thing into
      // every serverless function. Safe to exclude for the same reason as
      // the others: the loaders read these at build time for static pages,
      // and at runtime Vercel's CDN serves the JSON without touching a
      // lambda. If a route ever needs one of these at request time, this
      // needs rethinking rather than deleting.
      'public/api/v1/explorer/**',
      // Same reasoning for the exploratory payloads. The worked-example
      // file behind /exploratory/specialty-by-organization is read at
      // build time only.
      'public/api/v1/exploratory/**',
    ],
  },
}

module.exports = nextConfig
