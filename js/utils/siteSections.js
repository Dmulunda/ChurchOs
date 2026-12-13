// The church website template (saas sql/184): the ready-made sections
// every church's website has, their fields, and the sample text each one
// starts with. Shared by the editor (components/churchSiteSectionsModal.js)
// and the public website (welcome.js).
//
// Sample text the church must replace is written in [square brackets].
// A section with any of it left can't be shown (the database refuses it
// too: church_site_sections_guard). Markdown links "[text](url)" are not
// sample text.

export const SECTION_KEYS = ['hero', 'times', 'visit', 'about', 'leaders', 'ministries', 'give'];

// Fields of each section. kind: text (one line), long (several lines),
// rich (formatted text, js/utils/richText.js), photo, items (a list of
// small cards with their own fields), max = most items.
export const SECTION_FIELDS = {
  hero: [{ name: 'heading', kind: 'text' }, { name: 'text', kind: 'long' }, { name: 'photo_url', kind: 'photo' }],
  times: [{ name: 'heading', kind: 'text' }, { name: 'items', kind: 'items', max: 6, fields: ['label', 'value'] }],
  visit: [{ name: 'heading', kind: 'text' }, { name: 'text', kind: 'long' }, { name: 'items', kind: 'items', max: 6, fields: ['title', 'text'] }],
  about: [{ name: 'heading', kind: 'text' }, { name: 'text', kind: 'rich' }, { name: 'photo_url', kind: 'photo' }],
  leaders: [{ name: 'heading', kind: 'text' }, { name: 'items', kind: 'items', max: 12, fields: ['name', 'role', 'photo_url'] }],
  ministries: [{ name: 'heading', kind: 'text' }, { name: 'text', kind: 'long' }, { name: 'items', kind: 'items', max: 12, fields: ['name', 'text'] }],
  give: [{ name: 'heading', kind: 'text' }, { name: 'text', kind: 'long' }],
};

const SAMPLES = {
  en: {
    hero: { heading: 'A place to belong', text: '[A sentence or two that welcomes visitors, e.g. Come as you are.]', photo_url: '' },
    times: { heading: 'Service times', items: [
      { label: 'Sunday worship', value: '[Time, e.g. 10:30 AM]' },
      { label: 'Midweek prayer', value: '[Day and time]' },
    ] },
    visit: { heading: 'Your first visit', text: 'New here? Here is what a Sunday looks like, so you can come with confidence.', items: [
      { title: 'What to expect', text: '[How long the service lasts and what happens]' },
      { title: 'Your kids', text: '[What you offer children during the service]' },
      { title: 'Parking and entrance', text: '[Where to park and which door to use]' },
      { title: 'Languages', text: '[Languages of the service]' },
    ] },
    about: { heading: 'Who we are', text: '[Your church story in two or three sentences]\n\n## What we believe\n- [First belief]\n- [Second belief]\n- [Third belief]', photo_url: '' },
    leaders: { heading: 'Our pastors', items: [
      { name: '[Pastor\'s name]', role: 'Senior pastor', photo_url: '' },
    ] },
    ministries: { heading: 'Find your place', text: 'There is a place for everyone to grow and serve.', items: [
      { name: 'Kids', text: '[When and what for children]' },
      { name: 'Youth', text: '[When and what for teens]' },
      { name: 'Choir and worship', text: '[How to join]' },
    ] },
    give: { heading: 'Give with joy', text: '[What gifts support at your church, e.g. Your generosity supports our ministries and our city.]' },
  },
  fr: {
    hero: { heading: 'Une famille où vous avez votre place', text: '[Une ou deux phrases d\'accueil, p. ex. Venez tel que vous êtes.]', photo_url: '' },
    times: { heading: 'Heures des cultes', items: [
      { label: 'Culte du dimanche', value: '[Heure, p. ex. 10 h 30]' },
      { label: 'Prière en semaine', value: '[Jour et heure]' },
    ] },
    visit: { heading: 'Votre première visite', text: 'Nouveau ? Voici comment se passe un dimanche, pour venir en toute confiance.', items: [
      { title: 'À quoi vous attendre', text: '[Durée du culte et déroulement]' },
      { title: 'Vos enfants', text: '[Ce que vous offrez aux enfants pendant le culte]' },
      { title: 'Stationnement et entrée', text: '[Où se garer et par quelle porte entrer]' },
      { title: 'Langues', text: '[Langues du culte]' },
    ] },
    about: { heading: 'Qui sommes-nous', text: '[L\'histoire de votre église en deux ou trois phrases]\n\n## Ce que nous croyons\n- [Première conviction]\n- [Deuxième conviction]\n- [Troisième conviction]', photo_url: '' },
    leaders: { heading: 'Nos pasteurs', items: [
      { name: '[Nom du pasteur]', role: 'Pasteur principal', photo_url: '' },
    ] },
    ministries: { heading: 'Trouvez votre place', text: 'Il y a une place pour chacun pour grandir et servir.', items: [
      { name: 'Enfants', text: '[Quand et quoi pour les enfants]' },
      { name: 'Jeunesse', text: '[Quand et quoi pour les jeunes]' },
      { name: 'Chorale et louange', text: '[Comment se joindre]' },
    ] },
    give: { heading: 'Donner avec joie', text: '[Ce que les dons soutiennent dans votre église, p. ex. Votre générosité soutient nos ministères et notre ville.]' },
  },
};

export function sampleContent(key, lang) {
  return JSON.parse(JSON.stringify((SAMPLES[lang] || SAMPLES.en)[key] || {}));
}

// Same rule as the database guard (saas sql/184).
const SAMPLE_TEXT = /\[[^\][\n"]{2,120}\](?!\()/;
export function hasSampleText(content) {
  const walk = (v) => (typeof v === 'string' ? SAMPLE_TEXT.test(v)
    : Array.isArray(v) ? v.some(walk)
      : v && typeof v === 'object' ? Object.values(v).some(walk) : false);
  return walk(content);
}

// Trims strings, drops empty list items, keeps only known fields.
export function cleanContent(key, content) {
  const out = {};
  for (const f of SECTION_FIELDS[key] || []) {
    const v = content?.[f.name];
    if (f.kind === 'items') {
      out.items = (Array.isArray(v) ? v : []).slice(0, f.max).map((it) => {
        const o = {};
        for (const sub of f.fields) o[sub] = String(it?.[sub] ?? '').trim().slice(0, sub === 'text' ? 600 : 300);
        return o;
      }).filter((o) => f.fields.some((sub) => sub !== 'photo_url' && o[sub]));
    } else {
      out[f.name] = String(v ?? '').trim().slice(0, f.kind === 'rich' ? 12000 : f.kind === 'long' ? 1200 : 300);
    }
  }
  return out;
}

export const isHttpsUrl = (u) => typeof u === 'string' && /^https:\/\/\S+$/.test(u);
