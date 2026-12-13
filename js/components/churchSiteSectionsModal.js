// Church website template editor (saas sql/184), opened from the church
// settings (tenantLogoModal.js -> "Public welcome page" -> Website
// sections). Every church's website has the same ready-made sections
// (js/utils/siteSections.js). Each opens filled with sample text; the
// church's Super Admin replaces it with the church's own words and photos,
// saves, then clicks Show. Sections stay hidden from visitors until then,
// and one with sample text left ("[...]") can't be shown (the database
// refuses it too). Hide takes a section off the website again; its text
// stays saved. RLS on church_site_sections does the rest.
// Above the list, the church picks the look of the whole website: one of
// five templates (layout and section order, tenants.site_layout, saas
// sql/186), one of five colour sets (tenants.site_theme, sql/185) and a
// text size (tenants.site_text_size). js/utils/siteThemes.js.
// Live preview: beside the controls, the church's real website
// (welcome.html?preview=1) in a frame, drawn with the chosen template,
// colours and text size and with EVERY section -- saved text, the text
// being typed, or the sample text -- so the admin sees the result before
// saving or showing anything. The section text goes to the frame by
// postMessage (same origin only); nothing hidden is ever served to
// visitors.
import { t, getLang } from '../i18n.js';
import { confirmDialog } from './confirmDialog.js';
import { resizeToJpeg, publicPageUrl } from './churchSitePagesModal.js';
import { THEME_KEYS, SITE_THEMES, LAYOUT_KEYS, SITE_LAYOUTS } from '../utils/siteThemes.js';
import { SECTION_KEYS, SECTION_FIELDS, sampleContent, hasSampleText, cleanContent, isHttpsUrl } from '../utils/siteSections.js';

const BUCKET = 'tenant-logos';

function esc(s) {
  const d = document.createElement('div');
  d.textContent = s == null ? '' : String(s);
  return d.innerHTML;
}
const attr = (s) => esc(s).replace(/"/g, '&quot;');
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

// Small sketch of each template's layout for the picker.
function wireframe(k) {
  const d = '#334155'; const g = '#CBD5E1'; const a = '#F59E0B';
  const bar = (w, c = g, h = 4) => `<span class="block rounded-sm" style="width:${w};height:${h}px;background:${c}"></span>`;
  if (k === 'cinematic') return `<span class="h-full flex flex-col items-center justify-center gap-1.5" style="background:${d}">${bar('70%', '#fff', 7)}${bar('45%', '#94A3B8')}<span class="flex gap-1">${bar('18px', a, 6)}${bar('18px', '#fff', 6)}${bar('18px', '#fff', 6)}</span></span>`;
  if (k === 'minimal') return `<span class="h-full flex flex-col justify-center gap-1.5 px-2">${bar('85%', d, 8)}${bar('60%', d, 8)}${bar('50%')}<span class="flex gap-2 mt-1">${bar('20px', a, 2)}${bar('20px', a, 2)}</span></span>`;
  if (k === 'bulletin') return `<span class="h-full grid gap-1 p-1.5" style="grid-template-columns:38% 1fr"><span class="flex flex-col gap-1">${bar('100%', d, 14)}${bar('100%', g, 10)}${bar('100%', g, 10)}</span><span class="flex flex-col gap-1">${bar('100%', g, 20)}${bar('100%', g, 8)}${bar('100%', g, 8)}${bar('80%', g, 8)}</span></span>`;
  if (k === 'bold') return `<span class="h-full flex flex-col"><span class="flex-1 flex flex-col justify-center gap-1 px-2" style="background:${a}">${bar('80%', d, 9)}${bar('55%', d, 9)}</span><span class="grid grid-cols-3 gap-1 p-1">${bar('100%', d, 12)}${bar('100%', a, 12)}${bar('100%', d, 12)}</span></span>`;
  return `<span class="h-full flex flex-col"><span class="grid grid-cols-2 gap-1 p-1.5" style="background:${d}"><span class="flex flex-col gap-1 justify-center">${bar('90%', '#fff', 6)}${bar('60%', '#94A3B8')}</span>${bar('100%', '#475569', 22)}</span><span class="grid grid-cols-4 gap-1 p-1.5">${bar('100%', g, 12)}${bar('100%', g, 12)}${bar('100%', g, 12)}${bar('100%', g, 12)}</span></span>`;
}

export function createChurchSiteSectionsModal({ supabase, tenantId, churchSlug }) {
  const root = document.createElement('div');
  root.className = 'fixed inset-0 z-50 hidden items-center justify-center bg-black/50 p-4';
  root.innerHTML = `
    <div class="bg-white rounded-xl shadow-xl w-full max-w-[1500px] h-[94vh] flex flex-col lg:flex-row overflow-hidden" role="dialog" aria-modal="true" aria-labelledby="site-sections-title">
      <div class="lg:w-[560px] lg:shrink-0 overflow-y-auto p-6 border-b lg:border-b-0 lg:border-r border-slate-200 max-h-[55vh] lg:max-h-none">
        <div class="flex items-center justify-between mb-1">
          <h2 id="site-sections-title" class="text-xl font-bold">${t('sections.title')}</h2>
          <button type="button" data-action="close" aria-label="${attr(t('common.close'))}" class="text-slate-400 hover:text-slate-600 text-2xl leading-none w-11 h-11">&times;</button>
        </div>
        <p class="text-sm text-slate-500 mb-4">${t('sections.intro')}</p>
        <div data-el="body"></div>
        <p data-el="status" class="text-sm mt-3" role="status"></p>
      </div>
      <div class="flex-1 min-w-0 min-h-0 flex flex-col bg-slate-100">
        <div class="flex flex-wrap items-center justify-between gap-2 px-4 py-2 border-b border-slate-200 bg-white">
          <span class="text-sm font-semibold text-slate-700">${t('sections.previewTitle')} <span class="font-normal text-slate-500">${t('sections.previewNote')}</span></span>
          <div class="flex gap-1" role="group" aria-label="${attr(t('sections.previewTitle'))}">
            <button type="button" data-device="desktop" aria-pressed="true" class="h-10 px-3 rounded-lg text-sm font-semibold">${t('sections.previewComputer')}</button>
            <button type="button" data-device="phone" aria-pressed="false" class="h-10 px-3 rounded-lg text-sm font-semibold">${t('sections.previewPhone')}</button>
          </div>
        </div>
        <div data-el="stage" class="flex-1 min-h-[320px] overflow-hidden relative flex justify-center"></div>
      </div>
    </div>
  `;
  document.body.appendChild(root);

  const bodyEl = root.querySelector('[data-el="body"]');
  const statusEl = root.querySelector('[data-el="status"]');
  let rows = {}; // key -> { content, visible }
  let editing = null; // { key, content, saved }
  let theme = 'classic';
  let layout = 'welcome';
  let textSize = 'standard';

  // ---------- live preview ----------
  const stageEl = root.querySelector('[data-el="stage"]');
  let device = 'desktop';
  let frame = null;
  let frameReady = false;
  let previewTimer = null;

  function previewPayload() {
    const sections = {};
    for (const key of SECTION_KEYS) {
      sections[key] = editing?.key === key ? cleanContent(key, editing.content)
        : rows[key] ? rows[key].content : sampleContent(key, getLang());
    }
    return { type: 'cop-site-preview', look: { theme, layout, textSize }, sections };
  }
  function pushPreview() {
    clearTimeout(previewTimer);
    previewTimer = setTimeout(() => {
      if (frame && frameReady) frame.contentWindow.postMessage(previewPayload(), location.origin);
    }, 150);
  }
  function fitFrame() {
    if (!frame) return;
    const w = stageEl.clientWidth;
    const h = stageEl.clientHeight;
    const base = device === 'desktop' ? 1280 : 390;
    const scale = device === 'desktop' ? Math.min(1, w / base) : Math.min(1, (w - 24) / base);
    frame.style.width = `${base}px`;
    frame.style.height = `${Math.max(200, (h - (device === 'phone' ? 24 : 0)) / scale)}px`;
    frame.style.left = '50%';
    frame.style.transformOrigin = 'top center';
    frame.style.transform = `translateX(-50%) scale(${scale})`;
    frame.style.marginTop = device === 'phone' ? '12px' : '0';
  }
  function mountPreview() {
    if (frame || !churchSlug) return;
    frame = document.createElement('iframe');
    frame.title = t('sections.previewTitle');
    frame.className = 'absolute top-0 border-0 bg-white origin-top shadow';
    frame.src = new URL(`welcome.html?church=${encodeURIComponent(churchSlug)}&preview=1`, location.href).href;
    stageEl.appendChild(frame);
    fitFrame();
  }
  window.addEventListener('message', (e) => {
    if (e.origin !== location.origin || !frame || e.source !== frame.contentWindow) return;
    if (e.data?.type === 'cop-site-preview-ready') { frameReady = true; pushPreview(); }
  });
  new ResizeObserver(fitFrame).observe(stageEl);
  root.querySelectorAll('[data-device]').forEach((b) => b.addEventListener('click', () => {
    device = b.dataset.device;
    root.querySelectorAll('[data-device]').forEach((x) => {
      const on = x.dataset.device === device;
      x.setAttribute('aria-pressed', String(on));
      x.className = `h-10 px-3 rounded-lg text-sm font-semibold ${on ? 'bg-indigo-600 text-white' : 'text-slate-600 hover:bg-slate-100'}`;
    });
    fitFrame();
  }));
  root.querySelector('[data-device="desktop"]').click();

  root.querySelectorAll('[data-action="close"]').forEach((b) => b.addEventListener('click', tryClose));
  root.addEventListener('click', (e) => { if (e.target === root) tryClose(); });

  function setStatus(text, tone = 'info') {
    statusEl.className = `text-sm mt-3 ${tone === 'error' ? 'text-rose-600' : tone === 'ok' ? 'text-emerald-600' : 'text-slate-500'}`;
    statusEl.textContent = text || '';
  }

  function errorText(error) {
    const m = error?.message || '';
    if (/section_has_sample_text/.test(m)) return t('sections.stillSample');
    if (/section_empty/.test(m)) return t('sections.emptySection');
    return t('sections.saveFailed', { message: m });
  }

  async function load() {
    bodyEl.innerHTML = `<p class="text-sm text-slate-500">${t('common.loading')}</p>`;
    const [{ data, error }, tenantRes] = await Promise.all([
      supabase.from('church_site_sections').select('key, content, visible'),
      supabase.from('tenants').select('site_theme, site_layout, site_text_size').eq('id', tenantId).single(),
    ]);
    theme = tenantRes?.data?.site_theme || 'classic';
    layout = tenantRes?.data?.site_layout || 'welcome';
    textSize = tenantRes?.data?.site_text_size || 'standard';
    if (error) { bodyEl.innerHTML = ''; setStatus(t('sections.loadFailed', { message: error.message }), 'error'); return; }
    rows = Object.fromEntries((data || []).map((r) => [r.key, { content: r.content, visible: r.visible }]));
    renderList();
  }

  function stateOf(key) {
    const row = rows[key];
    if (row?.visible) return { label: t('sections.stateShown'), cls: 'text-emerald-700' };
    if (row && !hasSampleText(row.content)) return { label: t('sections.stateReady'), cls: 'text-amber-700' };
    return { label: t('sections.stateSample'), cls: 'text-slate-500' };
  }

  // ---------- list ----------
  function renderList() {
    editing = null;
    const shown = SECTION_KEYS.filter((k) => rows[k]?.visible).length;
    const homeUrl = publicPageUrl(churchSlug);
    const lang = getLang() === 'fr' ? 'fr' : 'en';
    bodyEl.innerHTML = `
      <h3 class="text-sm font-semibold text-slate-700 mb-1">${t('sections.templateTitle')}</h3>
      <p class="text-xs text-slate-500 mb-2">${t('sections.templateHint')}</p>
      <div class="grid grid-cols-2 sm:grid-cols-5 gap-2 mb-5" role="radiogroup" aria-label="${attr(t('sections.templateTitle'))}">
        ${LAYOUT_KEYS.map((k) => {
    const on = k === layout;
    return `<button type="button" role="radio" aria-checked="${on}" data-layout="${k}" class="text-left rounded-xl border-2 p-1.5 ${on ? 'border-indigo-600' : 'border-slate-200 hover:border-slate-400'}">
            <span class="block h-[74px] rounded-lg overflow-hidden border border-slate-200 bg-white">${wireframe(k)}</span>
            <span class="block mt-1 px-0.5 text-[13px] font-semibold text-slate-800">${esc(SITE_LAYOUTS[k].name[lang])}${on ? ' ✓' : ''}</span>
            <span class="block px-0.5 text-[11px] leading-tight text-slate-500">${esc(SITE_LAYOUTS[k].blurb[lang])}</span>
          </button>`;
  }).join('')}
      </div>
      <h3 class="text-sm font-semibold text-slate-700 mb-1">${t('sections.designTitle')}</h3>
      <p class="text-xs text-slate-500 mb-2">${t('sections.designHint')}</p>
      <div class="grid grid-cols-2 sm:grid-cols-5 gap-2 mb-5" role="radiogroup" aria-label="${attr(t('sections.designTitle'))}">
        ${THEME_KEYS.map((k) => {
    const th = SITE_THEMES[k];
    const on = k === theme;
    const r = th.radius === 'square' ? '4px' : th.radius === 'soft' ? '8px' : '12px';
    return `<button type="button" role="radio" aria-checked="${on}" data-theme="${k}" class="text-left rounded-xl border-2 p-1.5 ${on ? 'border-indigo-600' : 'border-slate-200 hover:border-slate-400'}">
            <span class="block overflow-hidden" style="border-radius:${r};background:${th.bg};border:1px solid ${th.line}">
              <span class="flex items-center justify-between px-2 h-5" style="background:${th.primary}"><span class="w-6 h-1.5 rounded-full" style="background:${th.onPrimary}"></span><span class="w-2.5 h-2.5 rounded-full" style="background:${th.accent}"></span></span>
              <span class="block px-2 pt-2 pb-1 text-[15px] font-bold leading-none" style="color:${th.primary};font-family:${attr(th.fontStack)}">Aa</span>
              <span class="flex gap-1 px-2 pb-2"><span class="h-3 w-8" style="border-radius:${r};background:${th.accent}"></span><span class="h-3 w-6" style="border-radius:${r};background:${th.tint}"></span></span>
            </span>
            <span class="block mt-1 px-0.5 text-[13px] font-semibold text-slate-800">${esc(th.name[lang])}${on ? ' ✓' : ''}</span>
            <span class="block px-0.5 text-[11px] leading-tight text-slate-500">${esc(th.blurb[lang])}</span>
          </button>`;
  }).join('')}
      </div>
      <div class="flex flex-wrap items-center gap-2 mb-5">
        <span class="text-sm font-semibold text-slate-700 mr-1">${t('sections.textSize')}</span>
        ${['standard', 'large', 'xlarge'].map((k) => `<button type="button" data-size="${k}" aria-pressed="${k === textSize}" class="h-11 px-4 rounded-full border-2 text-sm font-semibold ${k === textSize ? 'border-indigo-600 text-indigo-700' : 'border-slate-200 text-slate-600 hover:border-slate-400'}"><span style="font-size:${k === 'standard' ? 13 : k === 'large' ? 15 : 17}px">${t(`sections.size.${k}`)}</span></button>`).join('')}
      </div>
      <div class="flex flex-wrap items-center justify-between gap-2 mb-3">
        <span class="text-sm font-semibold text-slate-700">${t('sections.shownCount', { n: shown, total: SECTION_KEYS.length })}</span>
        <a href="${attr(homeUrl)}" target="_blank" rel="noopener" class="h-11 px-3 rounded-lg text-sm font-semibold text-indigo-700 hover:bg-indigo-50 flex items-center">${t('sections.viewSite')}</a>
      </div>
      <ul class="divide-y divide-slate-100 border border-slate-200 rounded-lg">
        ${SECTION_KEYS.map((key) => {
    const st = stateOf(key);
    const row = rows[key];
    const canShow = row && !row.visible && !hasSampleText(row.content);
    return `<li class="flex items-center gap-2 px-3 py-2">
            <div class="flex-1 min-w-0">
              <p class="font-semibold text-slate-800">${t(`sections.name.${key}`)}</p>
              <p class="text-xs ${st.cls}">${st.label}</p>
            </div>
            <button type="button" data-edit="${key}" class="h-11 px-3 rounded-lg border border-slate-300 text-sm hover:bg-slate-50">${t('sections.edit')}</button>
            ${row?.visible
    ? `<button type="button" data-hide="${key}" class="h-11 min-w-[76px] px-3 rounded-lg border border-slate-300 text-sm hover:bg-slate-50">${t('sections.hide')}</button>`
    : `<button type="button" data-show="${key}" ${canShow ? '' : 'disabled'} title="${attr(canShow ? '' : t('sections.showNeedsEdit'))}" class="h-11 min-w-[76px] px-3 rounded-lg bg-emerald-600 text-white text-sm font-semibold hover:bg-emerald-700 disabled:opacity-40 disabled:cursor-not-allowed">${t('sections.show')}</button>`}
          </li>`;
  }).join('')}
      </ul>
      <p class="text-xs text-slate-500 mt-3">${t('sections.autoNote')}</p>
    `;
    bodyEl.querySelectorAll('[data-theme]').forEach((b) => b.addEventListener('click', () => saveLook('site_theme', b.dataset.theme)));
    bodyEl.querySelectorAll('[data-layout]').forEach((b) => b.addEventListener('click', () => saveLook('site_layout', b.dataset.layout)));
    bodyEl.querySelectorAll('[data-size]').forEach((b) => b.addEventListener('click', () => saveLook('site_text_size', b.dataset.size)));
    bodyEl.querySelectorAll('[data-edit]').forEach((b) => b.addEventListener('click', () => openEditor(b.dataset.edit)));
    bodyEl.querySelectorAll('[data-show]').forEach((b) => b.addEventListener('click', () => setVisible(b.dataset.show, true)));
    pushPreview();
    bodyEl.querySelectorAll('[data-hide]').forEach((b) => b.addEventListener('click', () => setVisible(b.dataset.hide, false)));
  }

  // Template, colours or text size of the whole website.
  async function saveLook(field, value) {
    const current = { site_theme: theme, site_layout: layout, site_text_size: textSize }[field];
    if (value === current) return;
    setStatus(t('common.saving'));
    const { error } = await supabase.from('tenants').update({ [field]: value }).eq('id', tenantId);
    if (error) { setStatus(t('sections.saveFailed', { message: error.message }), 'error'); return; }
    const lang = getLang() === 'fr' ? 'fr' : 'en';
    if (field === 'site_theme') { theme = value; setStatus(t('sections.designSaved', { name: SITE_THEMES[value].name[lang] }), 'ok'); }
    if (field === 'site_layout') { layout = value; setStatus(t('sections.templateSaved', { name: SITE_LAYOUTS[value].name[lang] }), 'ok'); }
    if (field === 'site_text_size') { textSize = value; setStatus(t('sections.sizeSaved', { name: t(`sections.size.${value}`) }), 'ok'); }
    renderList();
  }

  async function setVisible(key, visible) {
    setStatus(t('common.saving'));
    const { error } = await supabase.from('church_site_sections').update({ visible }).eq('key', key);
    if (error) { setStatus(errorText(error), 'error'); return false; }
    rows[key] = { ...rows[key], visible };
    setStatus(visible ? t('sections.nowShown', { name: t(`sections.name.${key}`) }) : t('sections.nowHidden', { name: t(`sections.name.${key}`) }), 'ok');
    if (editing?.key === key) renderEditor(); else renderList();
    return true;
  }

  // ---------- editor ----------
  function openEditor(key) {
    const row = rows[key];
    const content = row ? cleanContent(key, row.content) : sampleContent(key, getLang());
    editing = { key, content, saved: row ? cleanContent(key, row.content) : null };
    setStatus('');
    renderEditor();
  }

  const label = (name) => t(`sections.field.${name}`);
  const inputCls = 'w-full border border-slate-300 rounded-lg px-3 py-2 text-sm';

  function photoField(path, url) {
    return `<div class="flex items-center gap-3">
      ${isHttpsUrl(url) ? `<img src="${attr(url)}" alt="" class="w-20 h-14 rounded-lg object-cover border border-slate-200">` : `<span class="w-20 h-14 rounded-lg border border-dashed border-slate-300 flex items-center justify-center text-[11px] text-slate-400">${t('sections.noPhoto')}</span>`}
      <label class="h-11 px-3 rounded-lg border border-slate-300 text-sm hover:bg-slate-50 flex items-center cursor-pointer">${t('sections.choosePhoto')}<input type="file" accept="image/*" class="sr-only" data-photo="${attr(path)}"></label>
      ${isHttpsUrl(url) ? `<button type="button" data-remove-photo="${attr(path)}" class="h-11 px-3 rounded-lg text-sm text-rose-600 hover:bg-rose-50">${t('sections.removePhoto')}</button>` : ''}
    </div>`;
  }

  function renderEditor() {
    const { key, content, saved } = editing;
    const row = rows[key];
    const dirty = !same(content, saved);
    const sample = hasSampleText(content);
    const canShow = !dirty && row && !row.visible && !sample;
    const fields = SECTION_FIELDS[key].map((f) => {
      if (f.kind === 'items') {
        const items = content.items || [];
        return `<fieldset class="border border-slate-200 rounded-lg p-3">
          <legend class="px-1 text-sm font-medium text-slate-600">${label(`items.${key}`)}</legend>
          <div class="space-y-3">
            ${items.map((it, i) => `<div class="rounded-lg bg-slate-50 p-3 space-y-2">
              ${f.fields.map((sub) => (sub === 'photo_url'
    ? photoField(`items.${i}.photo_url`, it.photo_url)
    : `<label class="block text-xs font-medium text-slate-600">${label(sub)}
                  ${sub === 'text' ? `<textarea rows="2" data-path="items.${i}.${sub}" class="${inputCls} mt-1">${esc(it[sub])}</textarea>` : `<input type="text" data-path="items.${i}.${sub}" value="${attr(it[sub])}" class="${inputCls} mt-1">`}
                </label>`)).join('')}
              <button type="button" data-remove-item="${i}" class="h-9 px-2 text-xs text-rose-600 hover:underline">${t('sections.removeItem')}</button>
            </div>`).join('')}
          </div>
          ${items.length < f.max ? `<button type="button" data-action="add-item" class="mt-2 h-11 px-3 rounded-lg text-sm font-semibold text-indigo-700 hover:bg-indigo-50">${t('sections.addItem')}</button>` : ''}
        </fieldset>`;
      }
      if (f.kind === 'photo') return `<div><p class="text-sm font-medium text-slate-600 mb-1">${label(f.name)}</p>${photoField(f.name, content[f.name])}</div>`;
      if (f.kind === 'text') return `<label class="block text-sm font-medium text-slate-600">${label(f.name)}<input type="text" data-path="${f.name}" value="${attr(content[f.name])}" class="${inputCls} mt-1"></label>`;
      return `<label class="block text-sm font-medium text-slate-600">${label(f.name)}
        <textarea rows="${f.kind === 'rich' ? 9 : 3}" data-path="${f.name}" class="${inputCls} mt-1 ${f.kind === 'rich' ? 'font-mono' : ''}">${esc(content[f.name])}</textarea>
        ${f.kind === 'rich' ? `<span class="block text-xs text-slate-400 mt-1 font-normal">${t('sections.richHint')}</span>` : ''}
      </label>`;
    }).join('');

    bodyEl.innerHTML = `
      <button type="button" data-action="back" class="text-sm font-semibold text-indigo-700 mb-3 h-11">← ${t('sections.back')}</button>
      <div class="flex items-center justify-between gap-2 mb-3">
        <h3 class="text-lg font-bold text-slate-800">${t(`sections.name.${key}`)}</h3>
        <span class="text-xs font-semibold rounded-full px-3 py-1 ${row?.visible ? 'bg-emerald-50 text-emerald-700' : 'bg-slate-100 text-slate-600'}">${row?.visible ? t('sections.stateShown') : t('sections.stateHidden')}</span>
      </div>
      ${sample ? `<p class="rounded-lg bg-amber-50 border border-amber-200 text-amber-900 text-sm p-3 mb-3">${t('sections.sampleWarning')}</p>` : ''}
      <div class="space-y-3">${fields}</div>
      <div class="flex flex-wrap gap-2 mt-4">
        <button type="button" data-action="save" ${dirty || !row ? '' : 'disabled'} class="h-11 px-4 rounded-lg bg-slate-800 text-white text-sm font-semibold hover:bg-slate-900 disabled:opacity-40">${t('sections.save')}</button>
        ${row?.visible
    ? `<button type="button" data-action="hide" class="h-11 px-4 rounded-lg border border-slate-300 text-sm font-semibold hover:bg-slate-50">${t('sections.hideFromSite')}</button>`
    : `<button type="button" data-action="show" ${canShow ? '' : 'disabled'} class="h-11 px-4 rounded-lg bg-emerald-600 text-white text-sm font-semibold hover:bg-emerald-700 disabled:opacity-40 disabled:cursor-not-allowed">${t('sections.showOnSite')}</button>`}
        ${saved ? '' : `<span class="text-xs text-slate-500 self-center">${t('sections.saveFirst')}</span>`}
        ${row ? `<button type="button" data-action="reset" class="h-11 px-3 rounded-lg text-sm text-slate-500 hover:bg-slate-50 ml-auto">${t('sections.resetSample')}</button>` : ''}
      </div>
      ${!row?.visible && dirty && row ? `<p class="text-xs text-slate-500 mt-2">${t('sections.saveBeforeShow')}</p>` : ''}
    `;

    bodyEl.querySelector('[data-action="back"]').addEventListener('click', backToList);
    pushPreview();
    bodyEl.querySelectorAll('[data-path]').forEach((el) => el.addEventListener('input', () => {
      setPath(editing.content, el.dataset.path, el.value);
      refreshButtons();
      pushPreview();
    }));
    bodyEl.querySelectorAll('[data-photo]').forEach((el) => el.addEventListener('change', async () => {
      const url = await uploadPhoto(el.files?.[0]);
      if (url) { setPath(editing.content, el.dataset.photo, url); renderEditor(); }
    }));
    bodyEl.querySelectorAll('[data-remove-photo]').forEach((el) => el.addEventListener('click', () => {
      setPath(editing.content, el.dataset.removePhoto, ''); renderEditor();
    }));
    bodyEl.querySelectorAll('[data-remove-item]').forEach((el) => el.addEventListener('click', () => {
      editing.content.items.splice(Number(el.dataset.removeItem), 1); renderEditor();
    }));
    bodyEl.querySelector('[data-action="add-item"]')?.addEventListener('click', () => {
      const f = SECTION_FIELDS[key].find((x) => x.kind === 'items');
      editing.content.items = [...(editing.content.items || []), Object.fromEntries(f.fields.map((s) => [s, '']))];
      renderEditor();
      bodyEl.querySelectorAll(`[data-path^="items.${editing.content.items.length - 1}."]`)[0]?.focus();
    });
    bodyEl.querySelector('[data-action="save"]')?.addEventListener('click', save);
    bodyEl.querySelector('[data-action="show"]')?.addEventListener('click', () => setVisible(key, true));
    bodyEl.querySelector('[data-action="hide"]')?.addEventListener('click', () => setVisible(key, false));
    bodyEl.querySelector('[data-action="reset"]')?.addEventListener('click', async () => {
      if (!(await confirmDialog({ message: t('sections.resetConfirm'), confirmLabel: t('sections.resetSample'), danger: true }))) return;
      editing.content = sampleContent(key, getLang());
      renderEditor();
    });
  }

  // Typing must not redraw the form (it would lose the cursor); only the
  // buttons follow the changes.
  function refreshButtons() {
    const { key, content, saved } = editing;
    const row = rows[key];
    const dirty = !same(content, saved);
    const saveBtn = bodyEl.querySelector('[data-action="save"]');
    if (saveBtn) saveBtn.disabled = !(dirty || !row);
    const showBtn = bodyEl.querySelector('[data-action="show"]');
    if (showBtn) showBtn.disabled = dirty || !row || hasSampleText(content);
  }

  function setPath(obj, path, value) {
    const parts = path.split('.');
    let cur = obj;
    for (let i = 0; i < parts.length - 1; i++) cur = cur[parts[i]];
    cur[parts[parts.length - 1]] = value;
  }

  async function save() {
    const { key } = editing;
    const content = cleanContent(key, editing.content);
    const row = rows[key];
    // A shown section saved with sample text goes back to hidden first.
    const visible = Boolean(row?.visible) && !hasSampleText(content);
    setStatus(t('common.saving'));
    const { error } = await supabase.from('church_site_sections')
      .upsert({ tenant_id: tenantId, key, content, visible }, { onConflict: 'tenant_id,key' });
    if (error) { setStatus(errorText(error), 'error'); return; }
    rows[key] = { content, visible };
    editing = { key, content: cleanContent(key, content), saved: cleanContent(key, content) };
    setStatus(hasSampleText(content) ? t('sections.savedStillSample') : (visible ? t('sections.savedLive') : t('sections.savedReady')), hasSampleText(content) ? 'info' : 'ok');
    renderEditor();
  }

  async function uploadPhoto(file) {
    if (!file) return null;
    setStatus(t('site.uploading'));
    try {
      const blob = await resizeToJpeg(file);
      const id = (crypto.randomUUID && crypto.randomUUID()) || `${Date.now()}-${Math.random().toString(16).slice(2)}`;
      const path = `${tenantId}/site/${id}.jpg`;
      const { error } = await supabase.storage.from(BUCKET).upload(path, blob, { contentType: 'image/jpeg', upsert: false });
      if (error) throw error;
      const { data } = supabase.storage.from(BUCKET).getPublicUrl(path);
      setStatus('');
      return data.publicUrl;
    } catch (err) {
      setStatus(t('site.uploadFailed', { message: err.message || '' }), 'error');
      return null;
    }
  }

  async function confirmLeave() {
    if (!editing || same(editing.content, editing.saved) || (!editing.saved && !rows[editing.key] && same(editing.content, sampleContent(editing.key, getLang())))) return true;
    return confirmDialog({ message: t('site.discardChanges'), confirmLabel: t('site.discard'), danger: true });
  }

  async function backToList() {
    if (!(await confirmLeave())) return;
    setStatus('');
    renderList();
  }

  async function tryClose() {
    if (!(await confirmLeave())) return;
    close();
  }

  function open() {
    root.classList.remove('hidden');
    root.classList.add('flex');
    mountPreview();
    requestAnimationFrame(fitFrame);
    setStatus('');
    load();
  }

  function close() {
    root.classList.add('hidden');
    root.classList.remove('flex');
  }

  return { open, root };
}
