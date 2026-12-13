// Entry point for welcome.html: the public front door for guests and
// visitors (no account needed). Everything shown comes from the
// public-portal edge function (church contact, program, public events,
// sermons, social links) and the live-status function (YouTube live,
// service times). Only public fields; no member information is read.
// Layout follows the approved redesign: live countdown in the hero, two
// main actions, a 2x2 help grid, "this week" cards, latest sermon,
// events, find us, and a bottom bar (Live, Give, Prayer).
// Website pages (saas sql/182): the church's own published pages (About
// us, Youth, Missions, ...) appear in a header menu and as "Discover"
// cards on the Home page; welcome.html?church=<slug>&page=<page> shows
// one of them (also reached as www.churchonpoint.com/<slug>/<page>
// through 404.html).
// Website template (saas sql/184): the sections the church has filled in
// and chosen to show (welcome text and photo, service times, plan your
// visit, about, pastors, ministries, give) join the page in their place;
// hidden ones are never sent here. Program, sermons and events stay
// automatic.
// Look (saas sql/185-186): the church's template (church.layout: welcome,
// cinematic, minimal, bulletin, bold) decides the layout and section order
// (see the layouts near render()); its colours (church.theme) and text
// size (church.text_size) restyle the page drawn below in Classic colours
// (js/utils/siteThemes.js).
// Preview (welcome.html?preview=1 inside the website editor's frame,
// components/churchSiteSectionsModal.js): the editor sends the look and
// the text of every section by postMessage (same origin only), and the
// page draws those instead of the published ones, with a "Preview" band.
// Links don't navigate there.
import { supabase } from './supabaseClient.js';
import { churchBody, installChurchLinks, rememberDomainChurch } from './churchContext.js';
import { fetchLiveStatus } from './liveStatus.js';
import { serviceState, formatServiceTime, slotFor, placeLabel } from './liveSchedule.js';
import { clipPageUrl } from './utils/videoClip.js';
import { renderRichText } from './utils/richText.js';
import { isHttpsUrl } from './utils/siteSections.js';
import { applyTheme, applyThemeChrome, LAYOUT_KEYS } from './utils/siteThemes.js';

const LANG_KEY = 'choir-hub-lang';
const NAVY = '#0B1F3A';
const GOLD = '#E0B654';
const LIVE_RED = '#C81E1E';

const TEXT = {
  en: {
    kicker: '', title: 'Welcome home.',
    intro: "First visit or long-time member, you are expected. Join our services, ask for prayer or meet a pastor.",
    signIn: 'Sign in', langSwitch: 'FR',
    nextLive: 'NEXT LIVE SERVICE', days: 'DAYS', hours: 'HOURS', min: 'MIN', sec: 'SEC',
    openLive: 'Open the live page', everyWeek: 'Every {list}',
    starting: 'The service is starting', startingSub: 'The live stream will appear in a moment.',
    liveBadge: 'LIVE NOW', liveTitle: 'The service is live', joinLive: 'Join the live service', youtubePlayer: 'YouTube player',
    newHere: "I'm new here", give: 'Give',
    helpTitle: 'How can we help you?',
    prayer: 'Request prayer', prayerSub: 'Our intercession team prays for you',
    pastor: 'Meet a pastor', pastorSub: 'Choose a time to talk',
    member: 'Become a member', memberSub: 'Fill in the membership form',
    watchLive: 'Watch live', watchLiveSub: 'Our services on YouTube',
    thisWeek: 'This week', allProgram: 'Full program', lessProgram: 'Less', noProgram: 'The program will be posted soon.', special: 'Special', flyer: 'Flyer', live: 'live',
    latestSermon: 'Latest sermon', watch: 'Watch', listen: 'Listen', notes: 'Notes', allSermons: 'All', lessSermons: 'Less', noSermons: 'Sermons will appear here soon.',
    events: 'Events', register: 'Register', free: 'Free', noEvents: 'No public events right now.',
    findUs: 'Find us', directions: 'Directions', call: 'Call', email: 'Email', follow: 'Follow us', website: 'Website',
    already: 'Already a member?', createAccount: 'Create an account',
    privacy: 'This page never shows information about our members.',
    navLive: 'Live', navGive: 'Give', navPrayer: 'Prayer',
    error: 'Could not load the latest information. Please try again later.',
    menu: 'Menu', home: 'Home', discover: 'Discover', backHome: 'Back to home',
    pageMissing: 'This page is not available.',
    previewBand: 'Preview: only you see this. Text in [brackets] is sample text.', planVisit: 'Plan your visit', joinUs: 'Join us this week', letUsKnow: 'Let us know you are coming', bookMeeting: 'Talk with a pastor', bookMeetingSub: 'Choose a time that suits you.', bookMeetingBtn: 'Book a meeting', giveOnline: 'Give online',
  },
  fr: {
    kicker: '', title: 'Bienvenue à la maison.',
    intro: 'Première visite ou fidèle de longue date, vous êtes attendu. Suivez nos cultes, demandez la prière ou rencontrez un pasteur.',
    signIn: 'Se connecter', langSwitch: 'EN',
    nextLive: 'PROCHAIN DIRECT', days: 'JOURS', hours: 'HEURES', min: 'MIN', sec: 'SEC',
    openLive: 'Ouvrir la page du direct', everyWeek: 'Chaque {list}',
    starting: 'Le culte commence', startingSub: 'Le direct va apparaître dans un instant.',
    liveBadge: 'EN DIRECT MAINTENANT', liveTitle: 'Le culte est en direct', joinLive: 'Rejoindre le direct', youtubePlayer: 'Lecteur YouTube',
    newHere: 'Je suis nouveau', give: 'Faire un don',
    helpTitle: 'Comment pouvons-nous vous aider ?',
    prayer: 'Demander la prière', prayerSub: "L'équipe d'intercession prie pour vous",
    pastor: 'Rencontrer un pasteur', pastorSub: 'Choisissez un moment pour parler',
    member: 'Devenir membre', memberSub: "Remplissez le formulaire d'adhésion",
    watchLive: 'Regarder en direct', watchLiveSub: 'Nos cultes sur YouTube',
    thisWeek: 'Cette semaine', allProgram: 'Tout le programme', lessProgram: 'Moins', noProgram: 'Le programme sera bientôt publié.', special: 'Spécial', flyer: 'Affiche', live: 'en direct',
    latestSermon: 'Dernière prédication', watch: 'Regarder', listen: 'Écouter', notes: 'Notes', allSermons: 'Toutes', lessSermons: 'Moins', noSermons: 'Les prédications apparaîtront ici bientôt.',
    events: 'Événements', register: "S'inscrire", free: 'Gratuit', noEvents: "Aucun événement public pour l'instant.",
    findUs: 'Nous trouver', directions: 'Itinéraire', call: 'Appeler', email: 'Courriel', follow: 'Suivez-nous', website: 'Site web',
    already: 'Déjà membre ?', createAccount: 'Créer un compte',
    privacy: "Cette page n'affiche jamais d'information sur nos membres.",
    navLive: 'Direct', navGive: 'Don', navPrayer: 'Prière',
    error: 'Impossible de charger les dernières informations. Réessayez plus tard.',
    menu: 'Menu', home: 'Accueil', discover: 'Découvrir', backHome: "Retour à l'accueil",
    pageMissing: "Cette page n'est pas disponible.",
    previewBand: 'Aperçu : vous seul le voyez. Le texte entre [crochets] est un exemple.', planVisit: 'Préparer ma visite', joinUs: 'Joignez-vous à nous cette semaine', letUsKnow: 'Dites-nous que vous venez', bookMeeting: 'Parler avec un pasteur', bookMeetingSub: 'Choisissez le moment qui vous convient.', bookMeetingBtn: 'Prendre rendez-vous', giveOnline: 'Donner en ligne',
  },
};

let lang = (() => {
  try { const v = localStorage.getItem(LANG_KEY); if (v === 'en' || v === 'fr') return v; } catch { /* storage blocked */ }
  return (navigator.language || '').toLowerCase().startsWith('en') ? 'en' : 'fr';
})();
const tx = (k, vars = {}) => String(TEXT[lang][k] ?? TEXT.en[k] ?? k).replace(/\{(\w+)\}/g, (_, v) => vars[v] ?? '');
const locale = () => (lang === 'fr' ? 'fr-CA' : 'en-CA');

function esc(s) {
  const d = document.createElement('div');
  d.textContent = s == null ? '' : String(s);
  return d.innerHTML;
}
const attr = (s) => esc(s).replace(/"/g, '&quot;');
function todayLocal() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}
function youtubeId(url) {
  const m = String(url || '').match(/(?:youtube\.com\/(?:watch\?(?:.*&)?v=|live\/|embed\/|shorts\/)|youtu\.be\/)([\w-]{11})/);
  return m ? m[1] : null;
}

// ---- icons (stroke SVG, inherit currentColor) ----
const ICON = {
  video: '<rect x="2" y="5" width="15" height="14" rx="2"></rect><path d="M17 10l5-3v10l-5-3"></path>',
  heart: '<path d="M20.8 4.6a5.5 5.5 0 0 0-7.8 0L12 5.7l-1-1.1a5.5 5.5 0 0 0-7.8 7.8l1 1.1L12 21l7.8-7.5 1-1.1a5.5 5.5 0 0 0 0-7.8z"></path>',
  prayer: '<path d="M12 3v4M8 7h8"></path><path d="M6 21v-7a6 6 0 0 1 12 0v7"></path><path d="M4 21h16"></path>',
  calendar: '<rect x="3" y="4" width="18" height="17" rx="2"></rect><path d="M16 2v4M8 2v4M3 10h18"></path><path d="M9 15l2 2 4-4"></path>',
  pen: '<path d="M12 20h9"></path><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4z"></path>',
  userPlus: '<path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2"></path><circle cx="9" cy="7" r="4"></circle><path d="M19 8v6M22 11h-6"></path>',
  lock: '<rect x="4" y="11" width="16" height="10" rx="2"></rect><path d="M8 11V7a4 4 0 0 1 8 0v4"></path>',
  pin: '<path d="M12 22s7-6.1 7-12a7 7 0 0 0-14 0c0 5.9 7 12 7 12z"></path><circle cx="12" cy="10" r="2.5"></circle>',
};
const icon = (name, size = 20) => `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${ICON[name]}</svg>`;
const PLAY = (size) => `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M8 5v14l11-7z"></path></svg>`;

let data = null;
let loading = true;
let liveState = null;
let showAllProgram = false;
let showAllSermons = false;
let tick = null;
let menuOpen = false;
const PAGE_SLUG = (() => {
  const p = (new URLSearchParams(location.search).get('page') || '').toLowerCase();
  return /^[a-z0-9-]{1,50}$/.test(p) ? p : null;
})();
const pageHref = (slug) => `welcome.html?page=${encodeURIComponent(slug)}`;

// ---------- pieces ----------
function header(church) {
  const logo = church?.logo_url || 'img/church-on-point-icon.png';
  const pages = data?.pages || [];
  // On a computer the pages sit in the header itself (up to 6; more keep the Menu).
  const inlineNav = pages.length > 0 && pages.length <= 6;
  const navLink = (href, label, current) => `<a href="${attr(href)}" class="h-11 px-3 rounded-full text-[14px] font-semibold flex items-center ${current ? 'text-[#E0B654]' : 'text-white hover:text-[#E0B654]'}" ${current ? 'aria-current="page"' : ''}>${esc(label)}</a>`;
  return `<header style="background:${NAVY}" class="wrap px-5 py-3.5 flex items-center justify-between gap-3">
    <a href="welcome.html" class="bg-white rounded-xl px-2.5 py-1.5 flex items-center">
      <img src="${attr(logo)}" alt="${attr(church?.name || '')}" class="h-[34px] block" onerror="this.src='img/church-on-point-icon.png'">
    </a>
    ${inlineNav ? `<nav aria-label="${attr(tx('menu'))}" class="hidden lg:flex items-center gap-1 flex-1 justify-center">
      ${navLink('welcome.html', tx('home'), !PAGE_SLUG)}
      ${pages.map((pg) => navLink(pageHref(pg.slug), pg.title, pg.slug === PAGE_SLUG)).join('')}
    </nav>` : ''}
    <div class="flex items-center gap-2">
      <a href="give.html" class="hidden lg:flex h-11 px-4 rounded-full text-[13px] font-bold items-center" style="background:${GOLD};color:${NAVY}">${esc(tx('give'))}</a>
      ${pages.length ? `<button type="button" data-action="menu" aria-expanded="${menuOpen}" aria-controls="site-menu" class="${inlineNav ? 'lg:hidden ' : ''}h-11 px-3.5 rounded-full border border-white/35 text-white text-[13px] font-semibold flex items-center gap-1.5"><svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M4 7h16M4 12h16M4 17h16"></path></svg>${esc(tx('menu'))}</button>` : ''}
      <button type="button" data-action="lang" class="h-11 min-w-[44px] px-3 rounded-full border border-white/35 text-white text-[13px] font-semibold">${esc(tx('langSwitch'))}</button>
      <a href="app.html?signin=1" class="h-11 px-3.5 rounded-full bg-white/10 text-white text-[13px] font-semibold flex items-center">${esc(tx('signIn'))}</a>
    </div>
  </header>${siteMenu()}`;
}

function siteMenu() {
  const pages = data?.pages || [];
  if (!pages.length || !menuOpen) return '';
  const item = (href, label, current) => `<a href="${attr(href)}" class="px-5 h-12 flex items-center text-[15px] font-semibold border-b border-white/10 ${current ? 'text-[#E0B654]' : 'text-white'}" ${current ? 'aria-current="page"' : ''}>${esc(label)}</a>`;
  return `<nav id="site-menu" aria-label="${attr(tx('menu'))}" style="background:${NAVY}" class="wrap border-t border-white/15">
    ${item('welcome.html', tx('home'), !PAGE_SLUG)}
    ${pages.map((p) => item(pageHref(p.slug), p.title, p.slug === PAGE_SLUG)).join('')}
  </nav>`;
}

function discoverSection() {
  const pages = data?.pages || [];
  if (!pages.length) return '';
  return `<section class="wrap px-5 pt-7 lg:pt-12 flex flex-col gap-3">
    ${sectionTitle(tx('discover'))}
    <div class="grid grid-cols-2 lg:grid-cols-4 gap-2.5 lg:gap-4">
      ${pages.map((p) => `<a href="${attr(pageHref(p.slug))}" class="relative rounded-2xl overflow-hidden flex items-end min-h-[112px] lg:min-h-[200px]" style="background:${NAVY}">
        ${p.cover_url ? `<img src="${attr(p.cover_url)}" alt="" loading="lazy" class="absolute inset-0 w-full h-full object-cover" onerror="this.remove()"><span class="absolute inset-0" style="background:linear-gradient(to top, rgba(11,31,58,.85), rgba(11,31,58,.15))"></span>` : ''}
        <span class="relative p-3.5 lg:p-5 text-white font-bold text-[15px] lg:text-[19px] leading-snug">${esc(p.title)}</span>
      </a>`).join('')}
    </div>
  </section>`;
}

function pageView() {
  const page = data?.page;
  if (!page) {
    return `<section class="wrap px-5 pt-8 pb-4 flex flex-col gap-4">
      <p class="m-0 text-[15px] text-[#5B6475]">${esc(data ? tx('pageMissing') : (loading ? '…' : tx('error')))}</p>
      <a href="welcome.html" class="self-start h-11 px-4 rounded-xl text-white text-sm font-semibold flex items-center" style="background:${NAVY}">${esc(tx('backHome'))}</a>
    </section>`;
  }
  return `<article>
    ${page.cover_url ? `<img src="${attr(page.cover_url)}" alt="" class="w-full block object-cover aspect-video lg:aspect-auto lg:h-[420px]" onerror="this.remove()">` : ''}
    <div class="wrap px-5 pt-6 lg:pt-10"><div class="flex flex-col gap-4 lg:max-w-[760px] lg:mx-auto">
      <a href="welcome.html" class="self-start text-sm font-semibold underline" style="color:${NAVY}">← ${esc(tx('backHome'))}</a>
      <h1 class="m-0 text-[32px] lg:text-[48px] leading-[1.15] font-bold" style="font-family:Fraunces,Georgia,serif;color:${NAVY}">${esc(page.title)}</h1>
      <div class="flex flex-col gap-4">${renderRichText(page.body)}</div>
    </div></div>
  </article>`;
}

function scheduleLine() {
  const sch = liveState?.schedule || [];
  if (!sch.length) return '';
  const tz = liveState.timezone || 'America/Toronto';
  // Next occurrence of each slot, in week order starting today.
  const now = new Date();
  const parts = sch.map((slot) => {
    const st = serviceState([slot], tz, now);
    const when = st.next || st.start;
    const online = slot.online_only ? (lang === 'fr' ? ' (en ligne)' : ' (online)') : '';
    return when ? { when, label: formatServiceTime(when, tz, lang) + online } : null;
  }).filter(Boolean).sort((a, b) => a.when - b.when);
  const list = parts.map((p) => p.label).join(' · ');
  return `<p class="m-0 text-xs text-center" style="color:#9FB0CC">${esc(tx('everyWeek', { list }))}</p>`;
}

function splitCountdown(ms) {
  const total = Math.max(0, Math.floor(ms / 1000));
  return { d: Math.floor(total / 86400), h: Math.floor((total % 86400) / 3600), m: Math.floor((total % 3600) / 60), s: total % 60 };
}

function countdownBoxes(next) {
  const c = splitCountdown(next - Date.now());
  const pad = (n) => String(n).padStart(2, '0');
  const cells = c.d > 0
    ? [[c.d, tx('days')], [pad(c.h), tx('hours')], [pad(c.m), tx('min')]]
    : [[pad(c.h), tx('hours')], [pad(c.m), tx('min')], [pad(c.s), tx('sec')]];
  return cells.map(([v, l]) => `<div class="rounded-xl py-2.5 text-center" style="background:${NAVY}">
      <p class="m-0 text-[28px] font-bold text-white tabular-nums">${esc(v)}</p>
      <p class="m-0 text-[11px] tracking-wider" style="color:#9FB0CC">${esc(l)}</p>
    </div>`).join('');
}

function heroLiveCard() {
  if (!liveState?.configured) return '';
  const tz = liveState.timezone || 'America/Toronto';
  const st = serviceState(liveState.schedule, tz);
  const programToday = (data?.program || []).find((p) => st.next && p.date === new Date(st.next).toLocaleDateString('en-CA', { timeZone: tz }));
  if (st.state === 'starting') {
    return `<a href="live.html" class="rounded-[20px] p-[18px] flex flex-col gap-2 border border-white/10" style="background:#13294A">
      <span class="text-xs font-bold tracking-wider" style="color:${GOLD}">${icon('video', 16)} ${esc(tx('nextLive'))}</span>
      <p class="m-0 text-[19px] font-bold text-white">${esc(tx('starting'))}</p>
      <p class="m-0 text-sm" style="color:#C9D2E3">${esc(tx('startingSub'))}</p>
      <span class="mt-1 h-12 rounded-[14px] bg-white font-bold text-[15px] flex items-center justify-center" style="color:${NAVY}">${esc(tx('openLive'))}</span>
    </a>`;
  }
  if (!st.next) return '';
  return `<div class="rounded-[20px] p-[18px] flex flex-col gap-3.5 border border-white/10" style="background:#13294A">
    <div class="flex items-center justify-between">
      <span class="flex items-center gap-2 text-xs font-bold tracking-wider" style="color:${GOLD}">${icon('video', 16)} ${esc(tx('nextLive'))}</span>
      <span class="text-xs" style="color:#9FB0CC">YouTube</span>
    </div>
    <div class="flex flex-col gap-0.5">
      <p class="m-0 text-[19px] font-bold text-white first-letter:uppercase">${esc(formatServiceTime(st.next, tz, lang))}</p>
      ${placeLabel(slotFor(liveState.schedule, st.next, tz), data?.church?.address, lang) ? `<p class="m-0 text-sm font-semibold" style="color:${GOLD}">${esc(placeLabel(slotFor(liveState.schedule, st.next, tz), data?.church?.address, lang))}</p>` : ''}
      ${programToday ? `<p class="m-0 text-sm first-letter:uppercase" style="color:#C9D2E3">${esc(cap(programToday.title))}</p>` : ''}
    </div>
    <div data-el="countdown" class="grid grid-cols-3 gap-2">${countdownBoxes(st.next)}</div>
    <a href="live.html" class="h-12 rounded-[14px] bg-white font-bold text-[15px] flex items-center justify-center" style="color:${NAVY}">${esc(tx('openLive'))}</a>
    ${scheduleLine()}
  </div>`;
}

// Program titles are often typed in capitals: show them in sentence case.
function cap(s) {
  const v = String(s || '');
  if (v !== v.toUpperCase()) return v;
  const lower = v.toLocaleLowerCase(locale());
  return lower.charAt(0).toLocaleUpperCase(locale()) + lower.slice(1);
}

function hero(church) {
  if (liveState?.live && liveState.video_id) {
    return `<section class="wrap px-5 pt-3 pb-6 flex flex-col gap-3.5 lg:grid lg:grid-cols-2 lg:gap-x-12 lg:gap-y-4 lg:content-center lg:py-14" style="background:${NAVY}">
      <span class="lg:col-start-1 self-start flex items-center gap-2 text-white rounded-full px-3 py-1.5 text-xs font-bold tracking-wider" style="background:${LIVE_RED}">
        <span class="relative inline-flex h-2 w-2"><span class="absolute inline-flex h-full w-full rounded-full bg-white opacity-75 animate-ping"></span><span class="relative inline-flex h-2 w-2 rounded-full bg-white"></span></span>
        ${esc(tx('liveBadge'))}
      </span>
      <h1 class="lg:col-start-1 m-0 text-[30px] lg:text-[48px] leading-tight text-white font-bold" style="font-family:Fraunces,Georgia,serif">${esc(tx('liveTitle'))}</h1>
      ${liveState.title ? `<p class="lg:col-start-1 m-0 text-sm lg:text-base" style="color:#C9D2E3">${esc(liveState.title)}</p>` : ''}
      <a href="live.html" class="lg:col-start-2 lg:row-start-1 lg:row-span-4 lg:self-center relative block rounded-[18px] overflow-hidden border-2" style="border-color:${LIVE_RED};background:#1B2B47;aspect-ratio:16/9">
        <img src="https://i.ytimg.com/vi/${encodeURIComponent(liveState.video_id)}/hqdefault.jpg" alt="${attr(tx('youtubePlayer'))}" class="absolute inset-0 w-full h-full object-cover" onerror="this.remove()">
        <span class="absolute inset-0 flex items-center justify-center"><span class="w-[68px] h-[68px] rounded-full text-white flex items-center justify-center" style="background:${LIVE_RED}">${PLAY(28)}</span></span>
      </a>
      <a href="live.html" class="lg:col-start-1 lg:max-w-[360px] h-[50px] rounded-[14px] text-white font-bold text-base flex items-center justify-center" style="background:${LIVE_RED}">${esc(tx('joinLive'))}</a>
    </section>`;
  }
  const custom = section('hero');
  const photo = custom && isHttpsUrl(custom.photo_url) ? custom.photo_url : '';
  return `<section class="relative overflow-hidden" style="background:${NAVY}">
    ${photo ? `<img src="${attr(photo)}" alt="" class="absolute inset-0 w-full h-full object-cover" onerror="this.remove()"><span class="absolute inset-0" style="background:linear-gradient(to top, rgba(11,31,58,.94), rgba(11,31,58,.55))"></span>` : ''}
    <div class="wrap relative px-5 pt-3 pb-7 flex flex-col gap-[18px] lg:grid lg:grid-cols-2 lg:gap-14 lg:items-center ${photo ? 'lg:py-24' : 'lg:py-16'}">
    <div class="flex flex-col gap-2.5 lg:gap-4">
      <p class="m-0 text-xs font-semibold tracking-[1.5px] uppercase" style="color:${GOLD}">${esc(church?.name || church?.address || tx('kicker'))}</p>
      <h1 class="m-0 text-[36px] lg:text-[60px] leading-[1.1] text-white font-bold" style="font-family:Fraunces,Georgia,serif">${esc(custom?.heading || tx('title'))}</h1>
      <p class="m-0 text-[15px] lg:text-[18px] leading-relaxed lg:max-w-[520px]" style="color:#DCE3EE">${esc(custom?.text || tx('intro'))}</p>
    </div>
    <div data-el="live-card">${heroLiveCard()}</div>
    </div>
  </section>`;
}

function mainActions() {
  return `<section class="wrap px-5 pt-5 lg:pt-8 grid grid-cols-2 gap-2.5 lg:gap-4">
    <a href="guest-checkin.html?d=${todayLocal()}" class="h-[52px] rounded-[14px] font-bold text-[15px] flex items-center justify-center gap-2" style="background:${GOLD};color:${NAVY}">${icon('userPlus', 18)} ${esc(tx('newHere'))}</a>
    <a href="give.html" class="h-[52px] rounded-[14px] bg-white font-bold text-[15px] flex items-center justify-center gap-2 border-[1.5px]" style="border-color:${NAVY};color:${NAVY}">${icon('heart', 18)} ${esc(tx('give'))}</a>
  </section>`;
}

function helpCard(href, ic, title, sub) {
  return `<a href="${attr(href)}" class="bg-white border border-[#E6E1D6] rounded-2xl p-4 flex flex-col gap-2.5 hover:border-[#E0B654]">
    <span class="w-10 h-10 rounded-xl flex items-center justify-center" style="background:#EEF2F8;color:${NAVY}">${icon(ic)}</span>
    <span class="font-bold text-[15px] text-[#1B2433]">${esc(title)}</span>
    <span class="text-[13px] leading-snug text-[#5B6475]">${esc(sub)}</span>
  </a>`;
}

function sectionTitle(title, right = '') {
  return `<div class="flex items-baseline justify-between gap-3"><h2 class="m-0 text-[22px] font-semibold" style="font-family:Fraunces,Georgia,serif;color:${NAVY}">${esc(title)}</h2>${right}</div>`;
}

function helpGrid() {
  return `<section class="wrap px-5 pt-7 lg:pt-12 flex flex-col gap-3">
    ${sectionTitle(tx('helpTitle'))}
    <div class="grid grid-cols-2 lg:grid-cols-4 gap-2.5 lg:gap-4">
      ${helpCard('prayer.html', 'prayer', tx('prayer'), tx('prayerSub'))}
      ${helpCard('booking.html', 'calendar', tx('pastor'), tx('pastorSub'))}
      ${helpCard('register.html', 'pen', tx('member'), tx('memberSub'))}
      ${liveState?.configured ? helpCard('live.html', 'video', tx('watchLive'), tx('watchLiveSub')) : helpCard('app.html?signin=1', 'lock', tx('signIn'), tx('already'))}
    </div>
  </section>`;
}

function programSection() {
  const list = data?.program || [];
  if (!list.length) {
    return `<section class="wrap px-5 pt-7 lg:pt-12 flex flex-col gap-3">${sectionTitle(tx('thisWeek'))}<p class="m-0 text-sm text-[#5B6475]">${esc(tx('noProgram'))}</p></section>`;
  }
  const soon = list.filter((p) => (new Date(`${p.date}T12:00:00`) - Date.now()) / 86400000 < 7);
  const shown = showAllProgram ? list : (soon.length ? soon : list.slice(0, 3));
  const toggle = list.length > shown.length || showAllProgram
    ? `<button type="button" data-action="program" class="text-sm font-semibold" style="color:${NAVY}">${esc(showAllProgram ? tx('lessProgram') : tx('allProgram'))}</button>` : '';
  const card = (p) => {
    const d = new Date(`${p.date}T12:00:00`);
    const wd = d.toLocaleDateString(locale(), { weekday: 'short' }).replace('.', '').toUpperCase();
    return `<div class="flex-none w-[230px] bg-white border border-[#E6E1D6] rounded-2xl p-3.5 flex gap-3 items-center ${p.date === todayLocal() ? 'ring-2 ring-[#E0B654]' : ''}">
      <div class="w-[52px] h-[58px] rounded-xl text-white flex flex-col items-center justify-center shrink-0" style="background:${NAVY}">
        <span class="text-[11px] font-semibold tracking-wider" style="color:${GOLD}">${esc(wd)}</span>
        <span class="text-[22px] font-bold leading-none">${d.getDate()}</span>
      </div>
      <div class="min-w-0 flex flex-col gap-0.5">
        <span class="font-bold text-sm text-[#1B2433] leading-snug">${esc(cap(p.title))}${p.is_special ? ` <span class="text-[11px] rounded-full bg-amber-100 text-amber-800 px-1.5 py-0.5 align-middle">${esc(tx('special'))}</span>` : ''}</span>
        ${p.description ? `<span class="text-[13px] text-[#5B6475] line-clamp-2">${esc(p.description)}</span>` : ''}
        ${p.flyer_url ? `<a href="${attr(p.flyer_url)}" target="_blank" rel="noopener" class="text-[13px] font-semibold underline" style="color:${NAVY}">${esc(tx('flyer'))}</a>` : ''}
      </div>
    </div>`;
  };
  return `<section class="pt-7 lg:pt-12 flex flex-col gap-3">
    <div class="wrap px-5">${sectionTitle(tx('thisWeek'), toggle)}</div>
    <div class="wrap ${showAllProgram ? 'px-5 grid grid-cols-1 lg:grid-cols-3 gap-2.5 [&>div]:w-auto' : 'flex gap-2.5 px-5 pb-1 overflow-x-auto snap-x lg:grid lg:grid-cols-4 lg:overflow-visible lg:[&>div]:w-auto'}">${shown.map(card).join('')}</div>
  </section>`;
}

// A sermon can be a part of a full livestream (start/end, sql/166): the
// link then opens YouTube's player limited to that part.
function sermonLink(s) {
  const a = Number.isInteger(s.video_start_seconds) ? s.video_start_seconds : null;
  const b = Number.isInteger(s.video_end_seconds) ? s.video_end_seconds : null;
  return a == null && b == null ? s.video_url : clipPageUrl(s.video_url, a, b);
}

function sermonSection() {
  const all = data?.sermons || [];
  if (!all.length) return '';
  const [first, ...rest] = all;
  const vid = youtubeId(first.video_url);
  const meta = [first.preacher, first.preached_on && new Date(`${first.preached_on}T12:00:00`).toLocaleDateString(locale(), { day: 'numeric', month: 'long' }), first.scripture].filter(Boolean).join(' · ');
  const buttons = (s, big) => `<div class="flex flex-wrap gap-2 ${big ? 'pt-2' : 'pt-1'}">
      ${s.video_url ? `<a href="${attr(sermonLink(s))}" target="_blank" rel="noopener" class="h-11 px-4 rounded-xl text-white text-sm font-semibold flex items-center gap-1.5" style="background:${NAVY}">${PLAY(14)} ${esc(tx('watch'))}</a>` : ''}
      ${s.audio_url ? `<a href="${attr(s.audio_url)}" target="_blank" rel="noopener" class="h-11 px-4 rounded-xl text-sm font-semibold flex items-center" style="background:#EEF2F8;color:${NAVY}">${esc(tx('listen'))}</a>` : ''}
      ${s.notes_url ? `<a href="${attr(s.notes_url)}" target="_blank" rel="noopener" class="h-11 px-4 rounded-xl text-sm font-semibold flex items-center" style="color:${NAVY}">${esc(tx('notes'))}</a>` : ''}
    </div>`;
  const toggle = rest.length ? `<button type="button" data-action="sermons" class="text-sm font-semibold" style="color:${NAVY}">${esc(showAllSermons ? tx('lessSermons') : tx('allSermons'))}</button>` : '';
  const others = showAllSermons ? rest.map((s) => `<div class="bg-white border border-[#E6E1D6] rounded-2xl p-4">
      <p class="m-0 font-bold text-[15px] text-[#1B2433]">${esc(s.title)}</p>
      <p class="m-0 text-[13px] text-[#5B6475]">${esc([s.preacher, s.preached_on && new Date(`${s.preached_on}T12:00:00`).toLocaleDateString(locale(), { day: 'numeric', month: 'long' })].filter(Boolean).join(' · '))}</p>
      ${buttons(s, false)}
    </div>`).join('') : '';
  return `<section class="wrap px-5 pt-7 lg:pt-12 flex flex-col gap-3">
    ${sectionTitle(tx('latestSermon'), toggle)}
    <div class="bg-white border border-[#E6E1D6] rounded-[18px] overflow-hidden flex flex-col lg:flex-row">
      ${vid ? `<a href="${attr(sermonLink(first))}" target="_blank" rel="noopener" class="relative block lg:w-1/2 lg:shrink-0" style="background:#1B2B47;aspect-ratio:16/9">
        <img src="https://i.ytimg.com/vi/${encodeURIComponent(vid)}/hqdefault.jpg" alt="" class="absolute inset-0 w-full h-full object-cover" onerror="this.remove()">
        <span class="absolute inset-0 flex items-center justify-center"><span class="w-16 h-16 rounded-full bg-white/90 flex items-center justify-center" style="color:${NAVY}">${PLAY(26)}</span></span>
      </a>` : ''}
      <div class="p-4 lg:p-8 flex flex-col gap-1.5 lg:justify-center">
        <p class="m-0 text-[17px] lg:text-[22px] font-bold leading-snug text-[#1B2433]">${esc(first.title)}</p>
        ${meta ? `<p class="m-0 text-[13px] text-[#5B6475]">${esc(meta)}</p>` : ''}
        ${first.summary ? `<p class="m-0 text-sm text-[#5B6475]">${esc(first.summary)}</p>` : ''}
        ${buttons(first, true)}
      </div>
    </div>
    ${others}
  </section>`;
}

function eventsSection() {
  const list = data?.events || [];
  if (!list.length) return '';
  const fmt = (iso) => new Date(iso).toLocaleString(locale(), { weekday: 'short', day: 'numeric', month: 'long', hour: 'numeric', minute: '2-digit' });
  const price = (c) => (c ? new Intl.NumberFormat(locale(), { style: 'currency', currency: 'CAD' }).format(c / 100) : tx('free'));
  return `<section class="wrap px-5 pt-7 lg:pt-12 flex flex-col gap-3">
    ${sectionTitle(tx('events'))}
    <div class="flex flex-col gap-3 lg:grid lg:grid-cols-2 lg:gap-4">
    ${list.map((e) => `<div class="bg-white border border-[#E6E1D6] rounded-2xl p-4 flex items-center justify-between gap-3">
      <div class="min-w-0 flex flex-col gap-0.5">
        <span class="font-bold text-[15px] text-[#1B2433]">${esc(e.title)}</span>
        <span class="text-[13px] text-[#5B6475] first-letter:uppercase">${esc([fmt(e.start_at), e.location, price(e.price_cents)].filter(Boolean).join(' · '))}</span>
      </div>
      <a href="event.html?event=${encodeURIComponent(e.id)}" class="shrink-0 h-11 px-4 rounded-xl text-white text-sm font-semibold flex items-center" style="background:${NAVY}">${esc(tx('register'))}</a>
    </div>`).join('')}
    </div>
  </section>`;
}

// ---------- website template sections (saas sql/184) ----------
const PREVIEW = new URLSearchParams(location.search).get('preview') === '1' && window.parent !== window;
let preview = null; // { look, sections } from the editor
function section(key) {
  const c = (preview ? preview.sections : data?.sections)?.[key];
  return c && typeof c === 'object' ? c : null;
}
const items = (c) => (Array.isArray(c?.items) ? c.items.filter((i) => i && typeof i === 'object') : []);
const display = (s, extra = '') => `<h2 class="m-0 text-[26px] lg:text-[40px] leading-tight font-bold ${extra}" style="font-family:Fraunces,Georgia,serif;color:${NAVY}">${esc(s)}</h2>`;

function timesSection() {
  const c = section('times');
  const list = items(c).filter((i) => i.label || i.value);
  if (!c || !list.length) return '';
  return `<section class="bg-white border-b border-[#E6E1D6]">
    <div class="wrap px-5 py-5 lg:py-7 flex flex-col gap-3">
      ${c.heading ? `<p class="m-0 text-xs font-bold tracking-[1.5px] uppercase text-[#5B6475]">${esc(c.heading)}</p>` : ''}
      <div class="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3 lg:gap-6">
        ${list.map((i) => `<div class="flex flex-col gap-0.5"><span class="text-[13px] font-semibold text-[#5B6475]">${esc(i.label)}</span><span class="text-[17px] lg:text-[19px] font-bold text-[#1B2433]">${esc(i.value)}</span></div>`).join('')}
      </div>
    </div>
  </section>`;
}

function visitSection(church) {
  const c = section('visit');
  if (!c) return '';
  return `<section id="visit" class="wrap px-5 pt-10 lg:pt-20 flex flex-col gap-5 lg:gap-8">
    <div class="flex flex-col gap-2 lg:max-w-[680px]">
      ${c.heading ? display(c.heading) : ''}
      ${c.text ? `<p class="m-0 text-[15px] lg:text-[18px] leading-relaxed text-[#3B4555]">${esc(c.text)}</p>` : ''}
    </div>
    ${items(c).length ? `<div class="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3 lg:gap-5">
      ${items(c).map((i) => `<div class="bg-white border border-[#E6E1D6] rounded-2xl p-5 flex flex-col gap-2">
        ${i.title ? `<p class="m-0 font-bold text-[17px] text-[#1B2433]">${esc(i.title)}</p>` : ''}
        ${i.text ? `<p class="m-0 text-[14.5px] leading-relaxed text-[#5B6475]">${esc(i.text)}</p>` : ''}
      </div>`).join('')}
    </div>` : ''}
    <div class="flex flex-wrap gap-2.5">
      <a href="guest-checkin.html?d=${todayLocal()}" class="h-[50px] px-5 rounded-[14px] text-white font-bold text-[15px] flex items-center" style="background:${NAVY}">${esc(tx('letUsKnow'))}</a>
      ${church?.address ? `<a href="https://maps.google.com/?q=${encodeURIComponent(church.address)}" target="_blank" rel="noopener" class="h-[50px] px-5 rounded-[14px] bg-white font-bold text-[15px] flex items-center border-[1.5px]" style="border-color:${NAVY};color:${NAVY}">${esc(tx('directions'))}</a>` : ''}
    </div>
  </section>`;
}

function aboutSection() {
  const c = section('about');
  if (!c) return '';
  const photo = isHttpsUrl(c.photo_url) ? c.photo_url : '';
  return `<section class="wrap px-5 pt-10 lg:pt-20">
    <div class="bg-white border border-[#E6E1D6] rounded-3xl overflow-hidden ${photo ? 'lg:grid lg:grid-cols-2' : ''}">
      ${photo ? `<img src="${attr(photo)}" alt="" class="w-full h-full object-cover aspect-[4/3] lg:aspect-auto" onerror="this.remove()">` : ''}
      <div class="p-6 lg:p-12 flex flex-col gap-4 ${photo ? '' : 'lg:max-w-[760px]'}">
        ${c.heading ? display(c.heading) : ''}
        ${c.text ? `<div class="flex flex-col gap-3.5 text-[#3B4555]">${renderRichText(c.text, { headingColor: NAVY })}</div>` : ''}
      </div>
    </div>
  </section>`;
}

function leadersSection() {
  const c = section('leaders');
  if (!c) return '';
  const people = items(c).filter((i) => i.name);
  return `<section class="wrap px-5 pt-10 lg:pt-20 flex flex-col gap-5 lg:gap-8">
    ${c.heading ? display(c.heading) : ''}
    <div class="grid grid-cols-2 lg:grid-cols-4 gap-3 lg:gap-6">
      ${people.map((p) => `<div class="flex flex-col gap-2">
        ${isHttpsUrl(p.photo_url) ? `<img src="${attr(p.photo_url)}" alt="${attr(p.name)}" loading="lazy" class="w-full aspect-square rounded-2xl object-cover bg-[#E9E4D8]" onerror="this.remove()">`
    : `<span class="w-full aspect-square rounded-2xl flex items-center justify-center text-[40px] font-bold" style="background:#E9E4D8;color:${NAVY};font-family:Fraunces,Georgia,serif" aria-hidden="true">${esc((p.name || '?').trim().charAt(0).toUpperCase())}</span>`}
        <p class="m-0 font-bold text-[16px] lg:text-[18px] text-[#1B2433]">${esc(p.name)}</p>
        ${p.role ? `<p class="m-0 text-[13.5px] text-[#5B6475]">${esc(p.role)}</p>` : ''}
      </div>`).join('')}
      <div class="rounded-2xl p-5 flex flex-col justify-center gap-3 col-span-2 lg:col-span-1" style="background:${NAVY}">
        <p class="m-0 text-white text-[19px] font-bold" style="font-family:Fraunces,Georgia,serif">${esc(tx('bookMeeting'))}</p>
        <p class="m-0 text-[14px] leading-snug" style="color:#C9D2E3">${esc(tx('bookMeetingSub'))}</p>
        <a href="booking.html" class="self-start h-11 px-4 rounded-xl font-bold text-[14px] flex items-center" style="background:${GOLD};color:${NAVY}">${esc(tx('bookMeetingBtn'))}</a>
      </div>
    </div>
  </section>`;
}

function ministriesSection() {
  const c = section('ministries');
  if (!c) return '';
  const list = items(c).filter((i) => i.name);
  return `<section class="band mt-10 lg:mt-20" style="background:${NAVY}">
    <div class="wrap px-5 py-10 lg:py-20 flex flex-col gap-5 lg:gap-8">
      <div class="flex flex-col gap-2 lg:max-w-[640px]">
        ${c.heading ? `<h2 class="m-0 text-[26px] lg:text-[40px] leading-tight font-bold text-white" style="font-family:Fraunces,Georgia,serif">${esc(c.heading)}</h2>` : ''}
        ${c.text ? `<p class="m-0 text-[15px] lg:text-[18px] leading-relaxed" style="color:#C9D2E3">${esc(c.text)}</p>` : ''}
      </div>
      <div class="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3 lg:gap-4">
        ${list.map((m) => `<div class="rounded-2xl p-5 flex flex-col gap-1.5 border border-white/10" style="background:#13294A">
          <span class="text-[18px] font-bold" style="color:${GOLD}">${esc(m.name)}</span>
          ${m.text ? `<span class="text-[14.5px] leading-snug" style="color:#C9D2E3">${esc(m.text)}</span>` : ''}
        </div>`).join('')}
      </div>
    </div>
  </section>`;
}

function giveSection() {
  const c = section('give');
  if (!c) return '';
  return `<section class="wrap px-5 pt-10 lg:pt-16">
    <div class="rounded-3xl p-6 lg:p-12 flex flex-col lg:flex-row lg:items-center lg:justify-between gap-5" style="background:${GOLD}">
      <div class="flex flex-col gap-2 lg:max-w-[620px]">
        ${c.heading ? `<h2 class="m-0 text-[26px] lg:text-[38px] leading-tight font-bold" style="font-family:Fraunces,Georgia,serif;color:${NAVY}">${esc(c.heading)}</h2>` : ''}
        ${c.text ? `<p class="m-0 text-[15px] lg:text-[17px] leading-relaxed text-[#2a2410]">${esc(c.text)}</p>` : ''}
      </div>
      <a href="give.html" class="self-start lg:self-center h-[52px] px-6 rounded-[14px] text-white font-bold text-[16px] flex items-center gap-2 shrink-0" style="background:${NAVY}">${icon('heart', 18)} ${esc(tx('giveOnline'))}</a>
    </div>
  </section>`;
}

function findUs(church) {
  const social = church?.social || {};
  const SOCIAL = [['facebook', 'Facebook'], ['youtube', 'YouTube'], ['instagram', 'Instagram'], ['tiktok', 'TikTok'], ['whatsapp', 'WhatsApp'], ['website', tx('website')]];
  const chips = SOCIAL.filter(([k]) => social[k]).map(([k, label]) => `<a href="${attr(social[k])}" target="_blank" rel="noopener" class="h-11 px-3.5 rounded-full bg-white border border-[#E6E1D6] text-sm font-semibold text-[#1B2433] flex items-center hover:border-[#E0B654]">${esc(label)}</a>`).join('');
  const contact = [church?.phone, church?.email].filter(Boolean).join(' · ');
  const tel = church?.phone ? church.phone.replace(/[^\d+]/g, '') : '';
  if (!church?.address && !contact && !chips) return '';
  return `<section class="wrap px-5 pt-7 lg:pt-12 flex flex-col gap-3">
    ${sectionTitle(tx('findUs'))}
    ${church?.address || contact ? `<div class="bg-white border border-[#E6E1D6] rounded-2xl p-4 lg:p-6 flex flex-col gap-3 lg:max-w-[640px]">
      <div class="flex flex-col gap-1">
        ${church?.address ? `<span class="font-bold text-[15px] text-[#1B2433]">${esc(church.address)}</span>` : ''}
        ${contact ? `<span class="text-sm text-[#5B6475]">${esc(contact)}</span>` : ''}
      </div>
      <div class="grid grid-cols-2 gap-2">
        ${church?.address ? `<a href="https://maps.google.com/?q=${encodeURIComponent(church.address)}" target="_blank" rel="noopener" class="h-11 rounded-xl text-white text-sm font-semibold flex items-center justify-center" style="background:${NAVY}">${esc(tx('directions'))}</a>` : ''}
        ${tel ? `<a href="tel:${attr(tel)}" class="h-11 rounded-xl text-sm font-semibold flex items-center justify-center" style="background:#EEF2F8;color:${NAVY}">${esc(tx('call'))}</a>`
          : church?.email ? `<a href="mailto:${attr(church.email)}" class="h-11 rounded-xl text-sm font-semibold flex items-center justify-center" style="background:#EEF2F8;color:${NAVY}">${esc(tx('email'))}</a>` : ''}
      </div>
    </div>` : ''}
    ${chips ? `<p class="mt-2 mb-0 text-[13px] font-semibold text-[#5B6475]">${esc(tx('follow'))}</p><div class="flex flex-wrap gap-2">${chips}</div>` : ''}
  </section>`;
}

function footer() {
  return `<footer class="wrap mt-8 lg:mt-14 px-5 pt-6 pb-28 lg:pb-10 border-t border-[#E6E1D6] flex flex-col gap-2.5 items-center text-center">
    <p class="m-0 text-sm text-[#1B2433]">${esc(tx('already'))} <a href="app.html?signin=1" class="font-bold underline" style="color:${NAVY}">${esc(tx('signIn'))}</a> · <a href="index.html?signup=1" class="font-bold underline" style="color:${NAVY}">${esc(tx('createAccount'))}</a></p>
    <p class="m-0 text-xs text-[#5B6475] flex items-center gap-1.5">${icon('lock', 14)} ${esc(tx('privacy'))}</p>
  </footer>`;
}

function bottomBar() {
  const isLive = !!liveState?.live;
  const item = (href, ic, label, color, bold) => `<a href="${attr(href)}" class="h-[52px] rounded-xl flex flex-col items-center justify-center gap-1 text-xs ${bold ? 'font-bold' : 'font-semibold'}" style="color:${color}">${icon(ic, 22)}${esc(label)}</a>`;
  return `<nav aria-label="Raccourcis" class="fixed left-0 right-0 bottom-0 z-40 bg-white border-t border-[#E6E1D6] px-3 pt-2 pb-[max(14px,env(safe-area-inset-bottom))]">
    <div class="max-w-[480px] mx-auto grid grid-cols-3 gap-1.5">
      ${liveState?.configured ? item('live.html', 'video', tx('navLive'), isLive ? LIVE_RED : NAVY, isLive) : item(`guest-checkin.html?d=${todayLocal()}`, 'userPlus', tx('newHere'), NAVY, false)}
      ${item('give.html', 'heart', tx('navGive'), NAVY, false)}
      ${item('prayer.html', 'prayer', tx('navPrayer'), NAVY, false)}
    </div>
  </nav>`;
}

// ---------- render ----------
// The church's look (template, colours, text size): from the portal once
// loaded, else what this tab saw last (so a reload doesn't flash another
// look).
const LOOK_KEY = `cop-site-look:${location.hostname}:${new URLSearchParams(location.search).get('church') || ''}`;
function look() {
  if (preview?.look) {
    const p = preview.look;
    return { theme: p.theme || 'classic', layout: LAYOUT_KEYS.includes(p.layout) ? p.layout : 'welcome', textSize: p.textSize || 'standard' };
  }
  const c = data?.church;
  if (c) {
    const l = { theme: c.theme || 'classic', layout: LAYOUT_KEYS.includes(c.layout) ? c.layout : 'welcome', textSize: c.text_size || 'standard' };
    try { sessionStorage.setItem(LOOK_KEY, JSON.stringify(l)); } catch { /* storage blocked */ }
    return l;
  }
  try { const l = JSON.parse(sessionStorage.getItem(LOOK_KEY) || 'null'); if (l && LAYOUT_KEYS.includes(l.layout)) return l; } catch { /* none */ }
  return { theme: 'classic', layout: 'welcome', textSize: 'standard' };
}
const themed = (html) => { const l = look(); return applyTheme(html, l.theme, { layout: l.layout }); };
let chromeFor = null;
function themeChrome() {
  const l = look();
  const k = `${l.theme}|${l.layout}|${l.textSize}`;
  if (k !== chromeFor) { chromeFor = k; applyThemeChrome(l.theme, l); }
}

// ---------- templates (saas sql/186) ----------
// Every template shows the same content; only the layout and the order
// change. Sections the church hasn't shown, and empty lists, draw nothing.
const visitHref = () => (section('visit') ? '#visit' : `guest-checkin.html?d=${todayLocal()}`);
const heroText = () => ({ heading: section('hero')?.heading || tx('title'), text: section('hero')?.text || tx('intro'), photo: isHttpsUrl(section('hero')?.photo_url) ? section('hero').photo_url : '' });
const btn = (href, label, kind) => {
  const k = {
    gold: `background:${GOLD};color:${NAVY}`,
    navy: `background:${NAVY};color:#ffffff`,
    ghost: 'background:rgba(255,255,255,.08);color:#ffffff;border:1.5px solid rgba(255,255,255,.45)',
    line: `background:transparent;color:${NAVY};border:1.5px solid ${NAVY}`,
  }[kind];
  return `<a href="${attr(href)}" class="h-[52px] px-6 rounded-[14px] font-bold text-[15px] inline-flex items-center justify-center" style="${k}">${esc(label)}</a>`;
};

// Cinematic: a full-screen photo with a large centred welcome and three
// buttons, then the content in wide bands.
function cinematicHero(church) {
  if (liveState?.live && liveState.video_id) return hero(church);
  const h = heroText();
  return `<section class="relative overflow-hidden min-h-[82vh] lg:min-h-[90vh] flex items-center justify-center text-center" style="background:${NAVY}">
    ${h.photo ? `<img src="${attr(h.photo)}" alt="" class="absolute inset-0 w-full h-full object-cover" onerror="this.remove()"><span class="absolute inset-0" style="background:linear-gradient(to bottom, rgba(11,31,58,.55), rgba(11,31,58,.88))"></span>`
    : '<span class="absolute inset-0" style="background:radial-gradient(ellipse at 50% 20%, #13294A 0%, #0B1F3A 70%)"></span>'}
    <div class="relative px-6 py-16 max-w-[980px] flex flex-col items-center gap-5">
      <p class="m-0 text-xs lg:text-sm font-semibold tracking-[2px] uppercase" style="color:${GOLD}">${esc(church?.name || '')}</p>
      <h1 class="m-0 text-[42px] sm:text-[60px] lg:text-[92px] leading-[1.02] text-white font-bold" style="font-family:Fraunces,Georgia,serif">${esc(h.heading)}</h1>
      <p class="m-0 text-[16px] lg:text-[21px] leading-relaxed max-w-[660px]" style="color:#DCE3EE">${esc(h.text)}</p>
      <div class="flex flex-wrap justify-center gap-3 pt-3">
        ${btn(visitHref(), tx('planVisit'), 'gold')}
        ${liveState?.configured ? btn('live.html', tx('watchLive'), 'ghost') : ''}
        ${btn('give.html', tx('give'), 'ghost')}
      </div>
      ${liveState?.configured ? `<div class="pt-2 text-sm" style="color:#C9D2E3">${scheduleLine()}</div>` : ''}
    </div>
  </section>`;
}
function liveBand() {
  const card = heroLiveCard();
  if (!card || liveState?.live) return '';
  return `<section class="band mt-10 lg:mt-20" style="background:${NAVY}">
    <div class="wrap px-5 py-10 lg:py-16 lg:grid lg:grid-cols-2 lg:gap-12 lg:items-center flex flex-col gap-5">
      <h2 class="m-0 text-[28px] lg:text-[44px] leading-tight font-bold text-white" style="font-family:Fraunces,Georgia,serif">${esc(tx('joinUs'))}</h2>
      <div data-el="live-card">${card}</div>
    </div>
  </section>`;
}

// Minimal: a light header, a large left-aligned title on white, plain
// text links, square corners (siteThemes.js) and lots of space.
function lightHeader(html) {
  return html.replace(`<header style="background:${NAVY}" class="wrap`, `<header style="background:#ffffff" class="wrap border-b border-[#E6E1D6]`)
    .replace(`style="background:${NAVY}" class="wrap border-t border-white/15"`, 'style="background:#ffffff" class="wrap border-t border-[#E6E1D6]"')
    .replace(/text-white hover:text-\[#E0B654\]/g, 'text-[#1B2433] hover:text-[#0B1F3A]')
    .replace(/flex items-center text-\[#E0B654\]/g, 'flex items-center text-[#0B1F3A] underline')
    .replace(/border-white\/10 text-\[#E0B654\]/g, 'border-[#E6E1D6] text-[#0B1F3A] underline')
    .replace(/border-white\/35 text-white/g, 'border-[#E6E1D6] text-[#1B2433]')
    .replace(/bg-white\/10 text-white/g, 'bg-[#EEF2F8] text-[#0B1F3A]')
    .replace(/border-white\/10 text-white/g, 'border-[#E6E1D6] text-[#1B2433]')
    .replace('class="bg-white rounded-xl px-2.5 py-1.5 flex items-center"', 'class="rounded-xl py-1.5 flex items-center"');
}
function minimalHero(church) {
  if (liveState?.live && liveState.video_id) return hero(church);
  const h = heroText();
  const link = (href, label) => `<a href="${attr(href)}" class="h-11 inline-flex items-center gap-2 text-[16px] font-semibold border-b-2" style="color:${NAVY};border-color:${GOLD}">${esc(label)}</a>`;
  return `<section class="wrap px-5 pt-12 pb-8 lg:pt-28 lg:pb-16 bg-white flex flex-col gap-5">
    <p class="m-0 text-sm font-semibold text-[#5B6475]">${esc(church?.name || '')}</p>
    <h1 class="m-0 text-[42px] lg:text-[84px] leading-[1.03] font-bold max-w-[920px]" style="font-family:Fraunces,Georgia,serif;color:${NAVY}">${esc(h.heading)}</h1>
    <p class="m-0 text-[17px] lg:text-[20px] leading-relaxed text-[#3B4555] max-w-[620px]">${esc(h.text)}</p>
    <div class="flex flex-wrap gap-x-8 gap-y-2 pt-2">
      ${link(visitHref(), tx('planVisit'))}
      ${liveState?.configured ? link('live.html', tx('watchLive')) : ''}
      ${link('give.html', tx('give'))}
    </div>
    ${h.photo ? `<img src="${attr(h.photo)}" alt="" class="mt-6 w-full aspect-[16/9] lg:aspect-[21/9] object-cover" onerror="this.remove()">` : ''}
    ${liveState?.configured && !liveState.live ? `<div class="mt-4 lg:max-w-[480px]" data-el="live-card">${heroLiveCard()}</div>` : ''}
  </section>`;
}

// Bulletin: two columns on a computer. Left: the key facts always in view
// (welcome, next live, times, address, quick links). Right: the news.
function bulletinAside(church) {
  const h = heroText();
  const c = section('times');
  const times = (c ? items(c) : []).filter((i) => i.label || i.value);
  const tel = church?.phone ? church.phone.replace(/[^\d+]/g, '') : '';
  const quick = [
    [`guest-checkin.html?d=${todayLocal()}`, 'userPlus', tx('newHere')], ['give.html', 'heart', tx('give')],
    ['prayer.html', 'prayer', tx('prayer')], ['booking.html', 'calendar', tx('pastor')], ['register.html', 'pen', tx('member')],
  ];
  return `<aside class="flex flex-col gap-4 lg:sticky lg:top-4">
    <div class="rounded-2xl p-5 flex flex-col gap-2" style="background:${NAVY}">
      <h1 class="m-0 text-[26px] lg:text-[30px] leading-tight font-bold text-white" style="font-family:Fraunces,Georgia,serif">${esc(h.heading)}</h1>
      <p class="m-0 text-[14.5px] leading-relaxed" style="color:#C9D2E3">${esc(h.text)}</p>
    </div>
    ${liveState?.configured ? `<div data-el="live-card">${heroLiveCard()}</div>` : ''}
    ${times.length ? `<div class="bg-white border border-[#E6E1D6] rounded-2xl p-5 flex flex-col gap-3">
      <p class="m-0 text-xs font-bold tracking-[1.5px] uppercase text-[#5B6475]">${esc(c.heading || '')}</p>
      ${times.map((i) => `<div class="flex justify-between gap-3 text-[14.5px]"><span class="text-[#5B6475]">${esc(i.label)}</span><span class="font-bold text-[#1B2433] text-right">${esc(i.value)}</span></div>`).join('')}
    </div>` : ''}
    ${church?.address ? `<div class="bg-white border border-[#E6E1D6] rounded-2xl p-5 flex flex-col gap-2">
      <span class="font-bold text-[15px] text-[#1B2433]">${esc(church.address)}</span>
      ${church.phone || church.email ? `<span class="text-sm text-[#5B6475]">${esc([church.phone, church.email].filter(Boolean).join(' · '))}</span>` : ''}
      <div class="flex gap-2 pt-1">
        <a href="https://maps.google.com/?q=${encodeURIComponent(church.address)}" target="_blank" rel="noopener" class="h-11 px-4 rounded-xl text-white text-sm font-semibold flex items-center" style="background:${NAVY}">${esc(tx('directions'))}</a>
        ${tel ? `<a href="tel:${attr(tel)}" class="h-11 px-4 rounded-xl text-sm font-semibold flex items-center" style="background:#EEF2F8;color:${NAVY}">${esc(tx('call'))}</a>` : ''}
      </div>
    </div>` : ''}
    <nav aria-label="${attr(tx('helpTitle'))}" class="bg-white border border-[#E6E1D6] rounded-2xl p-2 flex flex-col">
      ${quick.map(([href, ic, label]) => `<a href="${attr(href)}" class="h-12 px-3 rounded-xl flex items-center gap-3 text-[15px] font-semibold text-[#1B2433] hover:bg-[#EEF2F8]"><span style="color:${NAVY}">${icon(ic, 18)}</span>${esc(label)}</a>`).join('')}
    </nav>
  </aside>`;
}
function bulletinBanner() {
  const h = heroText();
  if (!h.photo) return '';
  return `<section class="wrap"><img src="${attr(h.photo)}" alt="" class="w-full aspect-[16/9] object-cover rounded-2xl" onerror="this.remove()"></section>`;
}

// Bold: big colour blocks, huge titles, large action tiles, sermon first.
function boldHero(church) {
  if (liveState?.live && liveState.video_id) return hero(church);
  const h = heroText();
  return `<section style="background:${GOLD}">
    <div class="wrap px-5 py-12 lg:py-24 flex flex-col gap-8 lg:grid lg:grid-cols-[1.35fr_1fr] lg:gap-14 lg:items-end">
      <div class="flex flex-col gap-4">
        <p class="m-0 text-sm font-bold tracking-[2px] uppercase" style="color:${NAVY}">${esc(church?.name || '')}</p>
        <h1 class="m-0 text-[48px] sm:text-[68px] lg:text-[104px] leading-[.95] font-extrabold tracking-tight" style="font-family:Fraunces,Georgia,serif;color:${NAVY}">${esc(h.heading)}</h1>
        <p class="m-0 text-[17px] lg:text-[20px] leading-relaxed max-w-[560px] text-[#2a2410]">${esc(h.text)}</p>
        <div class="flex flex-wrap gap-3 pt-1">${btn(visitHref(), tx('planVisit'), 'navy')}${btn('give.html', tx('give'), 'line')}</div>
      </div>
      ${h.photo ? `<img src="${attr(h.photo)}" alt="" class="w-full aspect-[4/5] lg:aspect-[4/5] object-cover rounded-3xl" onerror="this.remove()">`
    : (liveState?.configured ? `<div data-el="live-card">${heroLiveCard()}</div>` : '')}
    </div>
  </section>`;
}
function boldTiles() {
  const tiles = [
    [visitHref(), 'userPlus', tx('newHere'), tx('planVisit')],
    liveState?.configured ? ['live.html', 'video', tx('watchLive'), tx('watchLiveSub')] : null,
    ['prayer.html', 'prayer', tx('prayer'), tx('prayerSub')],
    ['booking.html', 'calendar', tx('pastor'), tx('pastorSub')],
    ['register.html', 'pen', tx('member'), tx('memberSub')],
    ['give.html', 'heart', tx('give'), tx('giveOnline')],
  ].filter(Boolean);
  return `<section class="wrap px-5 pt-8 lg:pt-14">
    <div class="grid grid-cols-2 lg:grid-cols-3 gap-3 lg:gap-5">
      ${tiles.map(([href, ic, title, sub], i) => {
    const gold = i % 3 === 1;
    return `<a href="${attr(href)}" class="rounded-3xl p-5 lg:p-8 min-h-[140px] lg:min-h-[190px] flex flex-col justify-between gap-4" style="background:${gold ? GOLD : NAVY}">
          <span style="color:${gold ? NAVY : GOLD}">${icon(ic, 30)}</span>
          <span class="flex flex-col gap-1"><span class="text-[19px] lg:text-[26px] font-extrabold leading-tight" style="font-family:Fraunces,Georgia,serif;color:${gold ? NAVY : '#ffffff'}">${esc(title)}</span>
          <span class="text-[13px] lg:text-[15px]" style="color:${gold ? '#2a2410' : '#C9D2E3'}">${esc(sub)}</span></span>
        </a>`;
  }).join('')}
    </div>
  </section>`;
}

function homeBody(church) {
  const layout = look().layout;
  const rest = () => discoverSection() + programSection() + eventsSection();
  if (layout === 'cinematic') {
    return header(church) + cinematicHero(church) + timesSection() + (data
      ? visitSection(church) + aboutSection() + liveBand() + sermonSection() + ministriesSection() + leadersSection() + rest() + giveSection() + findUs(church)
      : '');
  }
  if (layout === 'minimal') {
    return lightHeader(header(church)) + minimalHero(church) + timesSection() + (data
      ? visitSection(church) + aboutSection() + sermonSection() + eventsSection() + programSection() + leadersSection() + ministriesSection() + discoverSection() + giveSection() + findUs(church)
      : '');
  }
  if (layout === 'bulletin') {
    if (liveState?.live && liveState.video_id) return header(church) + hero(church) + (data ? visitSection(church) + sermonSection() + rest() + findUs(church) : '');
    return header(church) + `<div class="wrap px-5 pt-6 lg:pt-10 flex flex-col gap-6 lg:grid lg:grid-cols-[340px_minmax(0,1fr)] lg:gap-10 lg:items-start">
      ${bulletinAside(church)}
      <div class="in-col flex flex-col min-w-0">${data
    ? bulletinBanner() + visitSection(church) + sermonSection() + programSection() + eventsSection() + aboutSection() + leadersSection() + ministriesSection() + discoverSection() + giveSection()
    : ''}</div>
    </div>`;
  }
  if (layout === 'bold') {
    return header(church) + boldHero(church) + timesSection() + boldTiles() + (data
      ? sermonSection() + aboutSection() + ministriesSection() + visitSection(church) + eventsSection() + programSection() + leadersSection() + discoverSection() + giveSection() + findUs(church)
      : '');
  }
  return header(church) + hero(church) + timesSection() + mainActions() + helpGrid() + (data
    ? visitSection(church) + aboutSection() + leadersSection() + ministriesSection()
      + discoverSection() + programSection() + sermonSection() + eventsSection() + giveSection() + findUs(church)
    : '');
}

function previewBand() {
  if (!PREVIEW) return '';
  return `<div class="sticky top-0 z-50 px-4 py-2 text-center text-[13px] font-semibold" style="background:#4338CA;color:#ffffff">${esc(tx('previewBand'))}</div>`;
}

function render() {
  document.documentElement.lang = lang;
  const root = document.getElementById('welcome-root');
  const church = data?.church || { name: '' };
  if (PAGE_SLUG) {
    themeChrome();
    root.innerHTML = themed((look().layout === 'minimal' ? lightHeader(header(church)) : header(church)) + pageView() + (data ? findUs(church) : '') + footer());
    document.getElementById('welcome-bar').innerHTML = themed(bottomBar());
    if (data?.page) document.title = `${data.page.title} · ${church.name || ''}`;
    bind();
    return;
  }
  let body = previewBand() + homeBody(church);
  if (!data) body += `<p class="px-5 pt-8 text-sm text-[#5B6475]">${loading ? '…' : esc(tx('error'))}</p>`;
  body += footer();
  themeChrome();
  root.innerHTML = themed(body);
  document.getElementById('welcome-bar').innerHTML = themed(bottomBar());
  bind();
}

function bind() {
  const root = document.getElementById('welcome-root');
  root.querySelector('[data-action="lang"]')?.addEventListener('click', () => {
    lang = lang === 'fr' ? 'en' : 'fr';
    try { localStorage.setItem(LANG_KEY, lang); } catch { /* storage blocked */ }
    render();
  });
  root.querySelector('[data-action="menu"]')?.addEventListener('click', () => { menuOpen = !menuOpen; render(); });
  root.querySelector('[data-action="program"]')?.addEventListener('click', () => { showAllProgram = !showAllProgram; render(); });
  root.querySelector('[data-action="sermons"]')?.addEventListener('click', () => { showAllSermons = !showAllSermons; render(); });
}

// The countdown ticks every second without re-rendering the page; the
// hero re-renders only when the phase changes (waiting -> starting -> live).
let lastPhase = null;
function phaseKey() {
  if (!liveState?.configured) return 'none';
  if (liveState.live) return `live:${liveState.video_id}`;
  const st = serviceState(liveState.schedule, liveState.timezone || 'America/Toronto');
  return `${st.state}:${st.next ? st.next.getTime() : ''}`;
}
function startTicking() {
  clearInterval(tick);
  lastPhase = phaseKey();
  tick = setInterval(() => {
    const key = phaseKey();
    if (key !== lastPhase) {
      const enteringStart = key.startsWith('starting') && !lastPhase.startsWith('starting');
      lastPhase = key;
      render();
      if (enteringStart) checkLive();
      return;
    }
    if (!liveState?.configured || liveState.live) return;
    const st = serviceState(liveState.schedule, liveState.timezone || 'America/Toronto');
    const el = document.querySelector('[data-el="countdown"]');
    if (el && st.next) el.innerHTML = themed(countdownBoxes(st.next));
  }, 1000);
}

async function checkLive() {
  const next = await fetchLiveStatus();
  if (!next) return;
  const changed = JSON.stringify([liveState?.configured, liveState?.live, liveState?.video_id, liveState?.schedule]) !== JSON.stringify([next.configured, next.live, next.video_id, next.schedule]);
  liveState = next;
  if (changed) { render(); lastPhase = phaseKey(); }
}

async function main() {
  if (PREVIEW) {
    window.addEventListener('message', (e) => {
      if (e.origin !== location.origin || e.source !== window.parent || e.data?.type !== 'cop-site-preview') return;
      preview = { look: e.data.look || null, sections: e.data.sections && typeof e.data.sections === 'object' ? e.data.sections : {} };
      render();
    });
    // A preview is for looking: links don't leave it (anchors still scroll).
    document.addEventListener('click', (e) => {
      const a = e.target.closest?.('a[href]');
      if (a && !a.getAttribute('href').startsWith('#')) e.preventDefault();
    }, true);
    window.parent.postMessage({ type: 'cop-site-preview-ready' }, location.origin);
  }
  installChurchLinks();
  render();
  const portal = supabase.functions.invoke('public-portal', { body: { ...churchBody(), ...(PAGE_SLUG ? { page: PAGE_SLUG } : {}) } })
    .then(({ data: result, error }) => { if (!error && result) { data = result; rememberDomainChurch(result.church?.slug); if (result.church?.name) document.title = result.church.name; } })
    .catch(() => {});
  await Promise.all([portal, checkLive()]);
  loading = false;
  render();
  startTicking();
  setInterval(() => { if (document.visibilityState === 'visible') checkLive(); }, 60000);
  // Around service time, ask more often so "live now" appears quickly.
  setInterval(() => {
    if (document.visibilityState === 'visible' && liveState?.configured && !liveState.live
      && serviceState(liveState.schedule, liveState.timezone || 'America/Toronto').state === 'starting') checkLive();
  }, 20000);
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') checkLive(); });
}

main();
