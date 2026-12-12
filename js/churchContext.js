// Which church a public page is for (ChurchOnPoint hosts many churches).
// Public links carry ?church=<slug>; the slug is remembered for this tab
// so the church's other public pages (live, prayer, give, ...) stay on
// the same church, and links between those pages keep the parameter.
//
// A church can also have its own web address (saas sql/183): when the
// page is opened on a host that is not ChurchOnPoint's, that host IS the
// church, and the public functions are asked by domain instead of slug.
const KEY = 'cop-public-church';
export const MAIN_SITE = 'https://www.churchonpoint.com';
const OWN_HOST = /(^|\.)(churchonpoint\.com|github\.io)$|^(localhost|127\.0\.0\.1|\[::1\])$/;

// The church's own domain when the page is opened on one, else null.
export function churchDomain() {
  const host = (location.hostname || '').toLowerCase();
  if (!host || OWN_HOST.test(host) || /^[\d.]+$/.test(host)) return null;
  return host.replace(/^www\./, '');
}
const PUBLIC_PAGE = /^(welcome|live|prayer|register|give|event|booking|guest-checkin)\.html(?:[?#]|$)/;

const DOMAIN_KEY = 'cop-domain-church';

export function churchSlug() {
  // On a church's own domain the domain decides the church; its slug is
  // remembered by publicChurchSlug() / the welcome page.
  if (churchDomain()) {
    try { return sessionStorage.getItem(DOMAIN_KEY) || null; } catch { return null; }
  }
  const fromUrl = new URLSearchParams(location.search).get('church');
  if (fromUrl) {
    try { sessionStorage.setItem(KEY, fromUrl); } catch { /* storage blocked */ }
    return fromUrl;
  }
  try { return sessionStorage.getItem(KEY) || null; } catch { return null; }
}

// Sign-in and sign-up live on ChurchOnPoint itself, not on a church's
// own domain (accounts and sign-in links are set up for churchonpoint.com).
const APP_PAGE = /^(app|index)\.html(?:[?#]|$)/;

export function withChurch(href) {
  if (churchDomain() && APP_PAGE.test(href)) return `${MAIN_SITE}/${href}`;
  const slug = churchSlug();
  if (!slug || !PUBLIC_PAGE.test(href) || /[?&]church=/.test(href)) return href;
  const [path, hash = ''] = href.split('#');
  return `${path}${path.includes('?') ? '&' : '?'}church=${encodeURIComponent(slug)}${hash ? `#${hash}` : ''}`;
}

// Adds ?church= to links to the other public pages at click time, so
// pages rendered by any script keep the church without each link being
// built by hand.
let installed = false;
export function installChurchLinks() {
  if (installed) return;
  installed = true;
  document.addEventListener('click', (e) => {
    const a = e.target.closest?.('a[href]');
    if (!a) return;
    const href = a.getAttribute('href');
    const next = withChurch(href);
    if (next !== href) a.setAttribute('href', next);
  }, true);
}

// Body for the public-portal / live-status functions: the slug when the
// page has one, else the church's own domain when opened on it; a
// signed-in member with neither gets their own church.
export function churchBody() {
  const domain = churchDomain();
  if (domain) return { domain };
  const slug = churchSlug();
  return slug ? { church: slug } : {};
}

// Remember the church's slug on its own domain (welcome page, from
// public-portal's answer), so links to the other public pages carry it.
export function rememberDomainChurch(slug) {
  if (!churchDomain() || !slug) return;
  try { sessionStorage.setItem(DOMAIN_KEY, slug); } catch { /* storage blocked */ }
}

// The church's slug for a public page (prayer, give, register, ...): the
// church's own domain when opened on one, else ?church=.
export async function publicChurchSlug(supabase) {
  const domain = churchDomain();
  if (!domain) return new URLSearchParams(location.search).get('church');
  const known = churchSlug();
  if (known) return known;
  const { data } = await supabase.rpc('get_church_slug_by_domain', { p_domain: domain });
  if (typeof data === 'string' && data) rememberDomainChurch(data);
  return typeof data === 'string' && data ? data : null;
}
