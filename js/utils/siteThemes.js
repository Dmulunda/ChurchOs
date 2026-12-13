// A church's website look: the template (page layout, saas sql/186,
// tenants.site_layout; drawn in welcome.js), the colours (saas sql/185,
// tenants.site_theme) and the text size (tenants.site_text_size).
// Colours: the website (welcome.js) is drawn in the Classic
// colours; another design swaps those colours, the heading font and the
// corner style in the drawn page. Content and sections never change.
// Shared by welcome.js and the design picker (churchSiteSectionsModal.js).

export const THEME_KEYS = ['classic', 'garden', 'heritage', 'modern', 'joyful'];

// Templates: each its own layout and section order. Ideas mixed from
// well-regarded church websites (first-time-visitor pages, full-screen
// cinematic welcomes, minimalist sites, two-column information sites,
// bold colour-block designs); no church's own design or text is copied.
export const LAYOUT_KEYS = ['welcome', 'cinematic', 'minimal', 'bulletin', 'bold'];
export const SITE_LAYOUTS = {
  welcome: { name: { en: 'Welcome', fr: 'Accueil' }, blurb: { en: 'Friendly: live countdown, help cards, first-visit info up front', fr: 'Chaleureux : compte à rebours, cartes d\'aide, première visite en avant' } },
  cinematic: { name: { en: 'Cinematic', fr: 'Cinéma' }, blurb: { en: 'Full-screen photo with a big centred welcome and three buttons', fr: 'Photo plein écran, grand accueil centré et trois boutons' } },
  minimal: { name: { en: 'Minimal', fr: 'Épuré' }, blurb: { en: 'Lots of white space, large titles, clean lines', fr: 'Beaucoup d\'espace, grands titres, lignes nettes' } },
  bulletin: { name: { en: 'Bulletin', fr: 'Bulletin' }, blurb: { en: 'Two columns: key info always in view, news on the right', fr: 'Deux colonnes : infos clés toujours visibles, nouvelles à droite' } },
  bold: { name: { en: 'Bold', fr: 'Audacieux' }, blurb: { en: 'Big colour blocks, huge titles, sermon first', fr: 'Grands blocs de couleur, très grands titres, prédication d\'abord' } },
};
export const TEXT_SIZES = { standard: 1, large: 1.1, xlarge: 1.2 };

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
  none: 'rounded-none',
};

// Restyles HTML drawn in the Classic design.
// The Minimal template uses square corners whatever the colours.
export function applyTheme(html, key, { layout } = {}) {
  const th = themeOf(key);
  const radius = layout === 'minimal' ? 'none' : th.radius;
  if (th === SITE_THEMES.classic && radius === 'round') return html;
  let out = th === SITE_THEMES.classic ? html : html.replace(/#(?:0B1F3A|13294A|1B2B47|E0B654|F6F4EF|E6E1D6|EEF2F8|E9E4D8|C9D2E3|9FB0CC|DCE3EE|2a2410)\b/gi, (m) => th[ROLES[m.toLowerCase()]] || m);
  // Photo shading drawn as rgba() of the Classic navy follows the colours too.
  if (th !== SITE_THEMES.classic) {
    const [r, g, b] = [1, 3, 5].map((i) => parseInt(th.primary.slice(i, i + 2), 16));
    out = out.replace(/rgba\(11,\s*31,\s*58,/g, `rgba(${r},${g},${b},`);
  }
  out = out.split('Fraunces,Georgia,serif').join(th.fontStack);
  if (RADIUS[radius]) out = out.replace(/\brounded-(?:xl|2xl|3xl|\[(?:14|18|20)px\])(?=[\s"'])/g, RADIUS[radius]);
  return out;
}

// Page background, text size, two-column rules and the heading font
// (loaded once).
export function applyThemeChrome(key, { layout = 'welcome', textSize = 'standard' } = {}) {
  const th = themeOf(key);
  let style = document.getElementById('site-theme-style');
  if (!style) {
    style = document.createElement('style');
    style.id = 'site-theme-style';
    document.head.appendChild(style);
  }
  const page = layout === 'minimal' ? '#ffffff' : th.bg;
  const zoom = TEXT_SIZES[textSize] || 1;
  style.textContent = `body{background:${th.primary}!important}#welcome-root{background:${page}!important}`
    + `@media (min-width:1024px){body{background:${page}!important}}`
    + (zoom !== 1 ? `#welcome-root,#welcome-bar{zoom:${zoom}}` : '')
    + '#welcome-root .in-col .wrap{padding-left:0!important;padding-right:0!important}'
    + '#welcome-root .in-col .band{border-radius:24px;overflow:hidden}'
    + '#welcome-root .in-col .band>.wrap{padding-left:1.5rem!important;padding-right:1.5rem!important}';
  if (th.font && !document.querySelector(`link[data-theme-font="${key}"]`)) {
    const link = document.createElement('link');
    link.rel = 'stylesheet';
    link.dataset.themeFont = key;
    link.href = `https://fonts.googleapis.com/css2?family=${th.font}&display=swap`;
    document.head.appendChild(link);
  }
}
