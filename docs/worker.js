// Files under /docs/ are static assets (see wrangler.jsonc) and are served before this code runs.
// This Worker answers the rest: a docs page that doesn't exist gets the docs 404 page, robots.txt is
// served here, and everything else on noor.labmise.com goes to the docs home until the host has a site of its own.
const ROBOTS = 'User-agent: *\nAllow: /\nSitemap: https://noor.labmise.com/docs/sitemap.xml\n';

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname === '/robots.txt') {
      return new Response(ROBOTS, { headers: { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'public, max-age=3600' } });
    }
    if (url.pathname.startsWith('/docs/')) {
      const page = await env.ASSETS.fetch(new URL('/docs/404.html', url));
      return new Response(page.body, { status: 404, headers: page.headers });
    }
    // "/" and "/docs" go to the docs home. A temporary redirect, so the root can become a site later.
    url.pathname = '/docs/';
    url.search = '';
    return Response.redirect(url.toString(), 302);
  },
};
