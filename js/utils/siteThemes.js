// The five designs of a church's website (saas sql/185,
// tenants.site_theme). The website (welcome.js) is drawn in the Classic
// colours; another design swaps those colours, the heading font and the
// corner style in the drawn page. Content and sections never change.
// Shared by welcome.js and the design picker (churchSiteSectionsModal.js).

export const THEME_KEYS = ['classic', 'garden', 'heritage', 'modern', 'joyful'];

export const SITE_THEMES = {
  classic: {
    name: { en: 'Classic', fr: 'Classique' },
    blurb: { en: 'Navy and gold, elegant serif titles', fr: 'Marine et or, titres élégants' },
    primary: '#0B1F3A', primary2: '#13294A', accent: '#E0B654', bg: '#F6F4EF', line: '#E6E1D6',
    tint: '#EEF2F8', soft: '#E9E4D8', onPrimary: '#C9D2E3',
    font: null, fontStack: 'Fraunces,Georgia,serif', radius: 'round',
  },
  garden: {
    name: { en: 'Garden', fr: 'Jardin' },
    blurb: { en: 'Deep green and sunny yellow', fr: 'Vert profond et jaune soleil' },
    primary: '#1F4D3A', primary2: '#2A5F49', accent: '#F2C14E', bg: '#F4F7F2', line: '#DDE6DA',
    tint: '#E6EFE8', soft: '#DCE7DD', onPrimary: '#CFE0D5',
    font: 'DM+Serif+Display', fontStack: "'DM Serif Display',Georgia,serif", radius: 'round',
  },
  heritage: {
    name: { en: 'Heritage', fr: 'Patrimoine' },
    blurb: { en: 'Burgundy and warm sand, traditional', fr: 'Bordeaux et sable, traditionnel' },
    primary: '#5B1A2B', primary2: '#6E2536', accent: '#E8B48A', bg: '#FBF6F1', line: '#EADFD5',
    tint: '#F6ECE8', soft: '#EFE2D8', onPrimary: '#EBD3D6',
    font: 'Playfair+Display:wght@600;700', fontStack: "'Playfair Display',Georgia,serif", radius: 'soft',
  },
  modern: {
    name: { en: 'Modern', fr: 'Moderne' },
    blurb: { en: 'Slate and sky blue, clean lines', fr: 'Ardoise et bleu ciel, lignes nettes' },
    primary: '#1E293B', primary2: '#2B384D', accent: '#38BDF8', bg: '#F8FAFC', line: '#E2E8F0',
    tint: '#EEF2F7', soft: '#E2E8F0', onPrimary: '#CBD5E1',
    font: 'Plus+Jakarta+Sans:wght@700;800', fontStack: "'Plus Jakarta Sans',Inter,sans-serif", radius: 'square',
  },
  joyful: {
    name: { en: 'Joyful', fr: 'Joyeux' },
    blurb: { en: 'Royal purple and bright orange', fr: 'Violet royal et orange vif' },
    primary: '#3B1C6E', primary2: '#4A2A82', accent: '#FFB000', bg: '#F8F5FC', line: '#E6DEF2',
    tint: '#EFE9F8', soft: '#E6DCF3', onPrimary: '#D7CBEA',
    font: 'Poppins:wght@600;700', fontStack: 'Poppins,Inter,sans-serif', radius: 'round',
  },
};

export const themeOf = (key) => SITE_THEMES[key] || SITE_THEMES.classic;

// Classic colour -> the design's colour of the same role.
const ROLES = {
  '#0b1f3a': 'primary', '#13294a': 'primary2', '#1b2b47': 'primary2', '#e0b654': 'accent',
  '#f6f4ef': 'bg', '#e6e1d6': 'line', '#eef2f8': 'tint', '#e9e4d8': 'soft',
  '#c9d2e3': 'onPrimary', '#9fb0cc': 'onPrimary', '#dce3ee': 'onPrimary', '#2a2410': 'primary',
};
const RADIUS = {
  soft: 'rounded-lg',
  square: 'rounded-md',
};

// Restyles HTML drawn in the Classic design.
export function applyTheme(html, key) {
  if (!SITE_THEMES[key] || key === 'classic') return html;
  const th = SITE_THEMES[key];
  let out = html.replace(/#(?:0B1F3A|13294A|1B2B47|E0B654|F6F4EF|E6E1D6|EEF2F8|E9E4D8|C9D2E3|9FB0CC|DCE3EE|2a2410)\b/gi, (m) => th[ROLES[m.toLowerCase()]] || m);
  out = out.split('Fraunces,Georgia,serif').join(th.fontStack);
  if (RADIUS[th.radius]) out = out.replace(/\brounded-(?:xl|2xl|3xl|\[(?:14|18|20)px\])(?=[\s"'])/g, RADIUS[th.radius]);
  return out;
}

// Page background and the design's heading font (loaded once).
export function applyThemeChrome(key) {
  const th = themeOf(key);
  let style = document.getElementById('site-theme-style');
  if (!style) {
    style = document.createElement('style');
    style.id = 'site-theme-style';
    document.head.appendChild(style);
  }
  style.textContent = `body{background:${th.primary}!important}#welcome-root{background:${th.bg}!important}@media (min-width:1024px){body{background:${th.bg}!important}}`;
  if (th.font && !document.querySelector(`link[data-theme-font="${key}"]`)) {
    const link = document.createElement('link');
    link.rel = 'stylesheet';
    link.dataset.themeFont = key;
    link.href = `https://fonts.googleapis.com/css2?family=${th.font}&display=swap`;
    document.head.appendChild(link);
  }
}
