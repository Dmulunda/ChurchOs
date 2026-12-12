// ChurchOnPoint church domains (saas sql/183).
//
// Runs on Cloudflare in front of every church's own web address
// (www.gracechurch.ca, ...). It serves the normal ChurchOnPoint site files
// from www.churchonpoint.com (GitHub Pages) under the church's address;
// the pages themselves see the address and show that church
// (js/churchContext.js churchDomain()). ChurchOnPoint's own addresses
// pass straight through.
const ORIGIN = 'https://www.churchonpoint.com';
const OWN = /(^|\.)churchonpoint\.com$/;

export default {
  async fetch(request) {
    const url = new URL(request.url);
    if (OWN.test(url.hostname)) return fetch(request);
    if (request.method !== 'GET' && request.method !== 'HEAD') {
      return new Response('Method not allowed', { status: 405 });
    }
    const upstream = await fetch(new URL(url.pathname + url.search, ORIGIN), {
      method: request.method,
      headers: { 'Accept': request.headers.get('Accept') || '*/*', 'Accept-Language': request.headers.get('Accept-Language') || '' },
      redirect: 'manual',
      cf: { cacheTtl: 300, cacheEverything: true },
    });
    const headers = new Headers(upstream.headers);
    // GitHub Pages redirects (e.g. /folder -> /folder/) must stay on the
    // church's own address.
    const loc = headers.get('Location');
    if (loc) {
      const to = new URL(loc, ORIGIN);
      if (OWN.test(to.hostname)) headers.set('Location', `https://${url.hostname}${to.pathname}${to.search}${to.hash}`);
    }
    headers.delete('Set-Cookie');
    return new Response(upstream.body, { status: upstream.status, headers });
  },
};
