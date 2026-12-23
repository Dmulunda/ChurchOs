// Anonymous surveys (sql/196) — "Sondages". Everyone sees the open
// surveys meant for them (their departments, or the whole church) and
// answers once; answers are stored with no name (see sql/196). The
// pastoral team runs church-wide surveys; a department's admins and
// secretaries run their own department's. Results are totals only, and
// appear once at least 3 people answered.
import { getEffectiveSupabase, getMyDepartments, getGlobalRole } from './departments.js';
import { t, getLang, formatDate, departmentLabel } from './i18n.js';

const KINDS = ['rating', 'choice', 'multi', 'yesno', 'text'];
const MIN_RESULTS = 3;

let state = { focusId: null };

// Called with ?open=surveys&focus=<id> (a tapped notification).
export function focusSurvey(id) { state.focusId = id; }

export async function renderSurveysTab() {
  const supabase = getEffectiveSupabase();
  const container = document.querySelector('#surveys-content');
  container.innerHTML = `<p class="text-slate-500">${t('common.loading')}</p>`;

  const { data: { user } } = await supabase.auth.getUser();
  if (!user) { container.innerHTML = `<p class="text-slate-500">${t('scheduling.pleaseSignIn')}</p>`; return; }

  const [{ data: surveys, error }, { data: mine }, { data: pastoral }, { data: memberships }] = await Promise.all([
    supabase.from('surveys').select('id, title, description, department_id, status, closes_at, created_at, opened_at, departments ( key, name )').order('created_at', { ascending: false }),
    supabase.from('survey_participants').select('survey_id').eq('user_id', user.id),
    supabase.rpc('is_pastoral_team'),
    // Real memberships (not the all-departments view a global role gets):
    // a department's survey is only for its actual members.
    supabase.from('department_memberships').select('department_id').eq('user_id', user.id).eq('status', 'approved'),
  ]);
  if (error) {
    container.innerHTML = `<p class="text-rose-600 bg-white rounded-xl shadow p-4">${esc(t('surveys.loadFailed', { message: error.message }))}</p>`;
    return;
  }

  const answered = new Set((mine || []).map((r) => r.survey_id));
  const isPastoral = !!pastoral || getGlobalRole() === 'super_admin';
  const leadDepts = getMyDepartments().filter((d) => ['admin', 'secretary', 'super_admin'].includes(d.role));
  const canCreate = isPastoral || leadDepts.length > 0;
  const canManage = (s) => isPastoral || (s.department_id && leadDepts.some((d) => d.id === s.department_id));
  const audienceLabel = (s) => (s.department_id ? departmentLabel(s.departments?.key) || s.departments?.name : t('surveys.wholeChurch'));
  const isOpen = (s) => s.status === 'open' && (!s.closes_at || new Date(s.closes_at) > new Date());
  const myDeptIds = new Set((memberships || []).map((m) => m.department_id));
  const forMe = (surveys || []).filter((s) => isOpen(s) && (!s.department_id || myDeptIds.has(s.department_id)));
  const managed = (surveys || []).filter(canManage);

  container.innerHTML = `
    <div class="bg-indigo-50 border border-indigo-200 rounded-xl p-4 mb-4 text-sm text-indigo-900">🔒 ${esc(t('surveys.anonymityNote'))}</div>
    <section class="bg-white rounded-xl shadow p-4 sm:p-6 mb-6">
      <h2 class="text-lg font-semibold mb-3">${esc(t('surveys.toAnswer'))}</h2>
      <div data-el="for-me" class="space-y-2"></div>
    </section>
    ${canCreate ? `
      <section class="bg-white rounded-xl shadow p-4 sm:p-6 mb-6">
        <div class="flex flex-wrap items-center justify-between gap-2 mb-3">
          <h2 class="text-lg font-semibold">${esc(t('surveys.manage'))}</h2>
          <button type="button" data-action="new" class="px-3 py-2 rounded-lg bg-indigo-600 text-white text-sm font-medium hover:bg-indigo-700">+ ${esc(t('surveys.new'))}</button>
        </div>
        <div data-el="managed" class="space-y-2"></div>
      </section>` : ''}
    <div data-el="sheet"></div>`;

  const forMeEl = container.querySelector('[data-el="for-me"]');
  forMeEl.innerHTML = forMe.length === 0 ? `<p class="text-sm text-slate-500">${esc(t('surveys.noneToAnswer'))}</p>` : '';
  forMe.forEach((s) => {
    const done = answered.has(s.id);
    const row = document.createElement('div');
    row.className = 'border border-slate-200 rounded-lg p-3 flex flex-wrap items-center justify-between gap-2';
    row.dataset.surveyId = s.id;
    row.innerHTML = `
      <div class="min-w-0">
        <div class="font-medium text-slate-800">${esc(s.title)}</div>
        <div class="text-xs text-slate-500">${esc(audienceLabel(s))}${s.closes_at ? ` · ${esc(t('surveys.until', { date: formatDate(s.closes_at) }))}` : ''}</div>
      </div>
      ${done ? `<span class="text-sm font-medium text-emerald-700">✓ ${esc(t('surveys.answered'))}</span>`
        : `<button type="button" class="px-3 py-1.5 rounded-lg bg-indigo-600 text-white text-sm font-medium hover:bg-indigo-700">${esc(t('surveys.answer'))}</button>`}`;
    row.querySelector('button')?.addEventListener('click', () => openAnswer(s));
    forMeEl.appendChild(row);
  });

  if (canCreate) {
    container.querySelector('[data-action="new"]').addEventListener('click', () => openBuilder(null));
    const managedEl = container.querySelector('[data-el="managed"]');
    managedEl.innerHTML = managed.length === 0 ? `<p class="text-sm text-slate-500">${esc(t('surveys.noneManaged'))}</p>` : '';
    managed.forEach((s) => {
      const row = document.createElement('div');
      row.className = 'border border-slate-200 rounded-lg p-3';
      const statusCls = { draft: 'bg-slate-100 text-slate-700', open: 'bg-emerald-100 text-emerald-800', closed: 'bg-amber-100 text-amber-800' }[s.status];
      row.innerHTML = `
        <div class="flex flex-wrap items-center justify-between gap-2">
          <div class="min-w-0">
            <div class="font-medium text-slate-800">${esc(s.title)} <span class="ml-1 text-[11px] font-semibold rounded px-1.5 py-0.5 ${statusCls}">${esc(t(`surveys.status.${s.status}`))}</span></div>
            <div class="text-xs text-slate-500">${esc(audienceLabel(s))} · <span data-el="count">…</span></div>
          </div>
          <div class="flex flex-wrap gap-2 text-sm">
            ${s.status === 'draft' ? `<button data-a="edit" class="px-2.5 py-1 rounded-lg border border-slate-300">${esc(t('surveys.edit'))}</button>
              <button data-a="open" class="px-2.5 py-1 rounded-lg bg-emerald-600 text-white">${esc(t('surveys.openIt'))}</button>` : ''}
            ${s.status !== 'draft' ? `<button data-a="results" class="px-2.5 py-1 rounded-lg bg-indigo-600 text-white">${esc(t('surveys.results'))}</button>` : ''}
            ${s.status === 'open' ? `<button data-a="close" class="px-2.5 py-1 rounded-lg border border-slate-300">${esc(t('surveys.closeIt'))}</button>` : ''}
            ${s.status === 'closed' ? `<button data-a="reopen" class="px-2.5 py-1 rounded-lg border border-slate-300">${esc(t('surveys.reopen'))}</button>` : ''}
            <button data-a="delete" class="px-2.5 py-1 rounded-lg text-rose-600">${esc(t('surveys.delete'))}</button>
          </div>
        </div>`;
      supabase.rpc('survey_participation', { p_survey: s.id }).then(({ data }) => {
        row.querySelector('[data-el="count"]').textContent = data ? t('surveys.participation', { n: data.responses, total: data.audience }) : '';
      });
      row.querySelector('[data-a="edit"]')?.addEventListener('click', () => openBuilder(s));
      row.querySelector('[data-a="open"]')?.addEventListener('click', async () => {
        if (!window.confirm(t('surveys.confirmOpen'))) return;
        const { data, error: e } = await supabase.rpc('open_survey', { p_survey: s.id });
        if (e) { window.alert(e.message); return; }
        window.alert(t('surveys.opened', { n: data || 0 }));
        renderSurveysTab();
      });
      row.querySelector('[data-a="results"]')?.addEventListener('click', () => openResults(s));
      row.querySelector('[data-a="close"]')?.addEventListener('click', async () => {
        await supabase.from('surveys').update({ status: 'closed' }).eq('id', s.id);
        renderSurveysTab();
      });
      row.querySelector('[data-a="reopen"]')?.addEventListener('click', async () => {
        await supabase.from('surveys').update({ status: 'open', closes_at: null }).eq('id', s.id);
        renderSurveysTab();
      });
      row.querySelector('[data-a="delete"]').addEventListener('click', async () => {
        if (!window.confirm(t('surveys.confirmDelete'))) return;
        const { error: e } = await supabase.from('surveys').delete().eq('id', s.id);
        if (e) { window.alert(e.message); return; }
        renderSurveysTab();
      });
      managedEl.appendChild(row);
    });
  }

  // Opened from a notification.
  if (state.focusId) {
    const target = (surveys || []).find((s) => s.id === state.focusId);
    state.focusId = null;
    if (target && isOpen(target) && !answered.has(target.id)) openAnswer(target);
    else if (target && canManage(target) && target.status !== 'draft') openResults(target);
  }

  // ------------------------------------------------------------ sheets
  function sheet(title, bodyHtml) {
    const root = document.createElement('div');
    root.className = 'fixed inset-0 z-50 bg-black/50 flex items-stretch sm:items-center justify-center sm:p-4';
    root.innerHTML = `
      <div class="bg-white w-full sm:max-w-2xl sm:rounded-xl shadow-xl flex flex-col max-h-full sm:max-h-[90vh]">
        <div class="flex items-center justify-between gap-2 px-4 py-3 border-b border-slate-100">
          <h2 class="text-lg font-bold text-slate-900 truncate">${esc(title)}</h2>
          <button type="button" data-close class="text-slate-400 hover:text-slate-600 text-2xl leading-none" aria-label="${esc(t('pushPrompt.close'))}">&times;</button>
        </div>
        <div class="overflow-y-auto p-4" data-body>${bodyHtml}</div>
      </div>`;
    document.body.appendChild(root);
    const close = () => root.remove();
    root.querySelector('[data-close]').addEventListener('click', close);
    root.addEventListener('click', (e) => { if (e.target === root) close(); });
    return { root, body: root.querySelector('[data-body]'), close };
  }

  async function openAnswer(s) {
    const { data: questions } = await supabase.from('survey_questions').select('*').eq('survey_id', s.id).order('position');
    const sh = sheet(s.title, `
      ${s.description ? `<p class="text-sm text-slate-600 mb-3 whitespace-pre-wrap">${esc(s.description)}</p>` : ''}
      <p class="text-xs text-indigo-800 bg-indigo-50 rounded-lg px-3 py-2 mb-4">🔒 ${esc(t('surveys.anonymityShort'))}</p>
      <form data-form class="space-y-5"></form>
      <p data-msg class="text-sm text-rose-600 mt-3"></p>
      <button type="button" data-submit class="mt-3 w-full sm:w-auto px-4 py-2.5 rounded-lg bg-indigo-600 text-white font-semibold">${esc(t('surveys.send'))}</button>`);
    const form = sh.body.querySelector('[data-form]');
    (questions || []).forEach((q, i) => {
      const block = document.createElement('fieldset');
      block.dataset.q = q.id;
      const name = `q${i}`;
      let input = '';
      if (q.kind === 'rating') {
        input = `<div class="flex gap-2">${[1, 2, 3, 4, 5].map((n) => `
          <label class="flex-1"><input type="radio" name="${name}" value="${n}" class="peer sr-only" />
            <span class="block text-center py-2 rounded-lg border border-slate-300 cursor-pointer peer-checked:bg-indigo-600 peer-checked:text-white peer-checked:border-indigo-600">${n}</span></label>`).join('')}</div>
          <div class="flex justify-between text-[11px] text-slate-400 mt-1"><span>${esc(t('surveys.ratingLow'))}</span><span>${esc(t('surveys.ratingHigh'))}</span></div>`;
      } else if (q.kind === 'yesno') {
        input = `<div class="flex gap-2">${['yes', 'no'].map((v) => `
          <label class="flex-1"><input type="radio" name="${name}" value="${v}" class="peer sr-only" />
            <span class="block text-center py-2 rounded-lg border border-slate-300 cursor-pointer peer-checked:bg-indigo-600 peer-checked:text-white">${esc(t(v === 'yes' ? 'common.yes' : 'common.no'))}</span></label>`).join('')}</div>`;
      } else if (q.kind === 'choice' || q.kind === 'multi') {
        const type = q.kind === 'choice' ? 'radio' : 'checkbox';
        input = `<div class="space-y-1.5">${(q.options || []).map((o) => `
          <label class="flex items-center gap-2 text-sm"><input type="${type}" name="${name}" value="${esc(o)}" /> ${esc(o)}</label>`).join('')}</div>`;
      } else {
        input = `<textarea name="${name}" rows="3" maxlength="2000" class="w-full border border-slate-300 rounded-lg px-3 py-2 text-base sm:text-sm" placeholder="${esc(t('surveys.textPlaceholder'))}"></textarea>
          <p class="text-[11px] text-slate-400 mt-1">${esc(t('surveys.textHint'))}</p>`;
      }
      block.innerHTML = `<legend class="font-medium text-slate-800 mb-2">${esc(q.label)}${q.required ? ' <span class="text-rose-500">*</span>' : ''}</legend>${input}`;
      form.appendChild(block);
    });
    sh.body.querySelector('[data-submit]').addEventListener('click', async (e) => {
      const answers = {};
      (questions || []).forEach((q, i) => {
        const name = `q${i}`;
        if (q.kind === 'multi') answers[q.id] = [...form.querySelectorAll(`[name="${name}"]:checked`)].map((x) => x.value);
        else if (q.kind === 'text') answers[q.id] = form.querySelector(`[name="${name}"]`).value.trim();
        else {
          const v = form.querySelector(`[name="${name}"]:checked`)?.value ?? null;
          answers[q.id] = q.kind === 'rating' && v ? Number(v) : v;
        }
      });
      const missing = (questions || []).find((q) => q.required && (answers[q.id] == null || answers[q.id] === '' || (Array.isArray(answers[q.id]) && !answers[q.id].length)));
      if (missing) { sh.body.querySelector('[data-msg]').textContent = t('surveys.pleaseAnswer', { q: missing.label }); return; }
      e.target.disabled = true;
      const { error: err } = await supabase.rpc('submit_survey', { p_survey: s.id, p_answers: answers });
      e.target.disabled = false;
      if (err) { sh.body.querySelector('[data-msg]').textContent = err.message; return; }
      sh.body.innerHTML = `<div class="text-center py-8"><div class="text-4xl mb-2">🙏</div><p class="font-semibold text-slate-800">${esc(t('surveys.thanks'))}</p><p class="text-sm text-slate-500 mt-1">${esc(t('surveys.thanksNote'))}</p></div>`;
      setTimeout(() => { sh.close(); renderSurveysTab(); }, 1800);
    });
  }

  async function openResults(s) {
    const sh = sheet(t('surveys.resultsOf', { title: s.title }), `<p class="text-sm text-slate-500">${esc(t('common.loading'))}</p>`);
    const { data, error: err } = await supabase.rpc('survey_results', { p_survey: s.id });
    if (err) { sh.body.innerHTML = `<p class="text-rose-600">${esc(err.message)}</p>`; return; }
    const head = `<p class="text-sm text-slate-600 mb-4">${esc(t('surveys.participation', { n: data.responses, total: data.audience }))}</p>`;
    if (data.hidden) {
      sh.body.innerHTML = head + `<p class="text-sm bg-amber-50 text-amber-900 rounded-lg px-3 py-2">🔒 ${esc(t('surveys.tooFew', { min: MIN_RESULTS }))}</p>`;
      return;
    }
    const bar = (label, n, total) => {
      const pct = total ? Math.round((n / total) * 100) : 0;
      return `<div class="mb-1.5"><div class="flex justify-between text-xs text-slate-600"><span>${esc(label)}</span><span>${n} · ${pct}%</span></div>
        <div class="h-2.5 rounded bg-slate-100"><div class="h-2.5 rounded bg-indigo-500" style="width:${pct}%"></div></div></div>`;
    };
    sh.body.innerHTML = head + (data.questions || []).map((q) => {
      const total = q.answered || 0;
      let inner = '';
      if (q.kind === 'rating') {
        inner = `<p class="text-sm mb-2"><span class="text-2xl font-bold text-slate-900">${q.average ?? '—'}</span> <span class="text-slate-500">/ 5</span></p>`
          + [5, 4, 3, 2, 1].map((k) => bar(`${k} ★`, q.counts?.[k] || 0, total)).join('');
      } else if (q.kind === 'yesno') {
        inner = bar(t('common.yes'), q.counts?.yes || 0, total) + bar(t('common.no'), q.counts?.no || 0, total);
      } else if (q.kind === 'choice' || q.kind === 'multi') {
        inner = (q.options || []).map((o) => bar(o, q.counts?.[o] || 0, q.kind === 'multi' ? data.responses : total)).join('');
      } else {
        inner = (q.texts || []).length === 0 ? `<p class="text-sm text-slate-400">${esc(t('surveys.noText'))}</p>`
          : `<ul class="space-y-2">${q.texts.map((x) => `<li class="text-sm bg-slate-50 rounded-lg px-3 py-2 whitespace-pre-wrap">${esc(x)}</li>`).join('')}</ul>`;
      }
      return `<div class="border-t border-slate-100 pt-3 mt-3"><p class="font-medium text-slate-800 mb-2">${esc(q.label)}</p>${inner}</div>`;
    }).join('');
  }

  async function openBuilder(existing) {
    const audienceOptions = [
      ...(isPastoral ? [{ value: '', label: t('surveys.wholeChurch') }] : []),
      ...(isPastoral ? getMyDepartments() : leadDepts).map((d) => ({ value: d.id, label: departmentLabel(d.key) || d.name })),
    ];
    let questions = [];
    if (existing) {
      const { data } = await supabase.from('survey_questions').select('*').eq('survey_id', existing.id).order('position');
      questions = (data || []).map((q) => ({ kind: q.kind, label: q.label, options: q.options || [], required: q.required }));
    }
    const sh = sheet(existing ? t('surveys.edit') : t('surveys.new'), `
      <div class="space-y-3">
        <label class="block text-sm font-medium text-slate-700">${esc(t('surveys.field.title'))}
          <input data-f="title" maxlength="200" class="mt-1 w-full border border-slate-300 rounded-lg px-3 py-2 text-base sm:text-sm" value="${esc(existing?.title || '')}" /></label>
        <label class="block text-sm font-medium text-slate-700">${esc(t('surveys.field.description'))}
          <textarea data-f="description" rows="2" maxlength="2000" class="mt-1 w-full border border-slate-300 rounded-lg px-3 py-2 text-base sm:text-sm">${esc(existing?.description || '')}</textarea></label>
        <div class="grid sm:grid-cols-2 gap-3">
          <label class="block text-sm font-medium text-slate-700">${esc(t('surveys.field.audience'))}
            <select data-f="audience" class="mt-1 w-full border border-slate-300 rounded-lg px-3 py-2 text-sm" ${existing ? 'disabled' : ''}>
              ${audienceOptions.map((o) => `<option value="${o.value}" ${(existing?.department_id || '') === o.value ? 'selected' : ''}>${esc(o.label)}</option>`).join('')}
            </select></label>
          <label class="block text-sm font-medium text-slate-700">${esc(t('surveys.field.closes'))}
            <input data-f="closes" type="date" class="mt-1 w-full border border-slate-300 rounded-lg px-3 py-2 text-sm" value="${existing?.closes_at ? existing.closes_at.slice(0, 10) : ''}" /></label>
        </div>
        <div class="flex flex-wrap items-center gap-2 pt-2">
          <span class="text-sm font-semibold text-slate-800 mr-auto">${esc(t('surveys.questions'))}</span>
          <button type="button" data-tpl="dept" class="text-xs px-2 py-1 rounded-lg border border-slate-300">${esc(t('surveys.template.dept'))}</button>
          <button type="button" data-tpl="church" class="text-xs px-2 py-1 rounded-lg border border-slate-300">${esc(t('surveys.template.church'))}</button>
        </div>
        <div data-qs class="space-y-3"></div>
        <button type="button" data-add class="text-sm font-medium text-indigo-600">+ ${esc(t('surveys.addQuestion'))}</button>
        <p data-msg class="text-sm text-rose-600"></p>
        <button type="button" data-save class="w-full sm:w-auto px-4 py-2.5 rounded-lg bg-indigo-600 text-white font-semibold">${esc(t('surveys.saveDraft'))}</button>
        <p class="text-xs text-slate-500">${esc(t('surveys.draftHint'))}</p>
      </div>`);
    const qsEl = sh.body.querySelector('[data-qs]');

    const draw = () => {
      qsEl.innerHTML = '';
      questions.forEach((q, i) => {
        const el = document.createElement('div');
        el.className = 'border border-slate-200 rounded-lg p-3 space-y-2';
        el.innerHTML = `
          <div class="flex gap-2">
            <span class="text-sm text-slate-400 pt-2">${i + 1}.</span>
            <input data-k="label" maxlength="500" class="flex-1 border border-slate-300 rounded-lg px-2 py-1.5 text-base sm:text-sm" placeholder="${esc(t('surveys.questionPlaceholder'))}" value="${esc(q.label)}" />
            <button type="button" data-k="remove" class="text-rose-500 px-1" aria-label="${esc(t('surveys.delete'))}">✕</button>
          </div>
          <div class="flex flex-wrap items-center gap-3 pl-6">
            <select data-k="kind" class="border border-slate-300 rounded-lg px-2 py-1 text-sm">
              ${KINDS.map((k) => `<option value="${k}" ${k === q.kind ? 'selected' : ''}>${esc(t(`surveys.kind.${k}`))}</option>`).join('')}
            </select>
            <label class="flex items-center gap-1 text-sm text-slate-600"><input type="checkbox" data-k="required" ${q.required ? 'checked' : ''} /> ${esc(t('surveys.required'))}</label>
          </div>
          ${q.kind === 'choice' || q.kind === 'multi' ? `<textarea data-k="options" rows="3" class="ml-6 w-[calc(100%-1.5rem)] border border-slate-300 rounded-lg px-2 py-1.5 text-sm" placeholder="${esc(t('surveys.optionsPlaceholder'))}">${esc((q.options || []).join('\n'))}</textarea>` : ''}`;
        el.querySelector('[data-k="label"]').addEventListener('input', (e) => { q.label = e.target.value; });
        el.querySelector('[data-k="kind"]').addEventListener('change', (e) => { q.kind = e.target.value; draw(); });
        el.querySelector('[data-k="required"]').addEventListener('change', (e) => { q.required = e.target.checked; });
        el.querySelector('[data-k="options"]')?.addEventListener('input', (e) => { q.options = e.target.value.split('\n').map((x) => x.trim()).filter(Boolean); });
        el.querySelector('[data-k="remove"]').addEventListener('click', () => { questions.splice(i, 1); draw(); });
        qsEl.appendChild(el);
      });
    };
    draw();

    sh.body.querySelector('[data-add]').addEventListener('click', () => { questions.push({ kind: 'rating', label: '', options: [], required: true }); draw(); });
    sh.body.querySelectorAll('[data-tpl]').forEach((b) => b.addEventListener('click', () => {
      questions = [...questions, ...template(b.dataset.tpl)];
      draw();
    }));

    sh.body.querySelector('[data-save]').addEventListener('click', async (e) => {
      const msg = sh.body.querySelector('[data-msg]');
      const title = sh.body.querySelector('[data-f="title"]').value.trim();
      const description = sh.body.querySelector('[data-f="description"]').value.trim() || null;
      const departmentId = existing ? existing.department_id : (sh.body.querySelector('[data-f="audience"]').value || null);
      const closes = sh.body.querySelector('[data-f="closes"]').value;
      const qs = questions.map((q) => ({ ...q, label: q.label.trim() })).filter((q) => q.label);
      if (!title) { msg.textContent = t('surveys.needTitle'); return; }
      if (qs.length === 0) { msg.textContent = t('surveys.needQuestion'); return; }
      const badChoice = qs.find((q) => (q.kind === 'choice' || q.kind === 'multi') && (q.options || []).length < 2);
      if (badChoice) { msg.textContent = t('surveys.needOptions', { q: badChoice.label }); return; }
      e.target.disabled = true;
      const payload = { title, description, closes_at: closes ? new Date(`${closes}T23:59:59`).toISOString() : null };
      let surveyId = existing?.id;
      if (existing) {
        const { error: err } = await supabase.from('surveys').update(payload).eq('id', existing.id);
        if (err) { msg.textContent = err.message; e.target.disabled = false; return; }
        await supabase.from('survey_questions').delete().eq('survey_id', existing.id);
      } else {
        const { data, error: err } = await supabase.from('surveys').insert({ ...payload, department_id: departmentId }).select('id').single();
        if (err) { msg.textContent = err.message; e.target.disabled = false; return; }
        surveyId = data.id;
      }
      const { error: qErr } = await supabase.from('survey_questions').insert(qs.map((q, i) => ({
        survey_id: surveyId, position: i, kind: q.kind, label: q.label,
        options: q.kind === 'choice' || q.kind === 'multi' ? q.options : [], required: !!q.required,
      })));
      e.target.disabled = false;
      if (qErr) { msg.textContent = qErr.message; return; }
      sh.close();
      renderSurveysTab();
    });
  }
}

// Ready-made questions, in the app's language.
function template(kind) {
  const fr = getLang() === 'fr';
  const r = (label) => ({ kind: 'rating', label, options: [], required: true });
  const txt = (label) => ({ kind: 'text', label, options: [], required: false });
  if (kind === 'dept') {
    return fr ? [
      r('Je me sens bien accueilli(e) et à ma place dans le département'),
      r('La communication des responsables est claire'),
      r('Je me sens utile et valorisé(e) dans mon service'),
      r('L\'organisation (programme, horaires) me convient'),
      { kind: 'yesno', label: 'Recommanderiez-vous ce département à quelqu\'un ?', options: [], required: true },
      txt('Qu\'est-ce qui marche bien ?'),
      txt('Qu\'est-ce qui devrait changer ? (sans crainte)'),
    ] : [
      r('I feel welcome and at home in the department'),
      r('The leaders communicate clearly'),
      r('I feel useful and valued in my service'),
      r('The organisation (schedule, times) works for me'),
      { kind: 'yesno', label: 'Would you recommend this department to someone?', options: [], required: true },
      txt('What is working well?'),
      txt('What should change? (speak freely)'),
    ];
  }
  return fr ? [
    r('Je me sens à ma place dans l\'église'),
    r('Les cultes me nourrissent spirituellement'),
    r('Je me sens écouté(e) par les responsables'),
    { kind: 'choice', label: 'Ce qui compte le plus pour moi en ce moment', options: ['La prière', 'L\'enseignement', 'La communion fraternelle', 'Servir', 'L\'aide pratique'], required: false },
    txt('Ce que j\'aimerais dire aux pasteurs, sans crainte'),
  ] : [
    r('I feel I belong in the church'),
    r('The services feed me spiritually'),
    r('I feel heard by the leaders'),
    { kind: 'choice', label: 'What matters most to me right now', options: ['Prayer', 'Teaching', 'Fellowship', 'Serving', 'Practical help'], required: false },
    txt('What I would like to tell the pastors, without fear'),
  ];
}

function esc(str) {
  return String(str ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}
