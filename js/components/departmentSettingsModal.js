// Department settings for the department's own admins (sql/199,
// set_department_settings): the name shown in the app (EN/FR), the
// online meeting link, whether its calendar is public, and a shortcut to
// members & roles (including the Leader role).
import { t } from '../i18n.js';
import { createUserManagerModal } from './userManager.js';

export function createDepartmentSettingsModal({ supabase, department, currentUserId, onSaved }) {
  const root = document.createElement('div');
  root.className = 'fixed inset-0 z-50 bg-black/50 flex items-stretch sm:items-center justify-center sm:p-4';
  root.innerHTML = `
    <div class="bg-white w-full sm:max-w-lg sm:rounded-xl shadow-xl flex flex-col max-h-full">
      <div class="flex items-center justify-between px-4 py-3 border-b border-slate-100">
        <h2 class="text-lg font-bold">⚙️ ${esc(t('deptSettings.title'))}</h2>
        <button type="button" data-close class="text-slate-400 hover:text-slate-600 text-2xl leading-none" aria-label="${esc(t('pushPrompt.close'))}">&times;</button>
      </div>
      <form data-form class="overflow-y-auto p-4 space-y-4">
        <p class="text-sm text-slate-500">${esc(t('common.loading'))}</p>
      </form>
    </div>`;

  async function open() {
    document.body.appendChild(root);
    root.querySelector('[data-close]').addEventListener('click', close);
    root.addEventListener('click', (e) => { if (e.target === root) close(); });
    const form = root.querySelector('[data-form]');

    const [{ data: dept }, { data: label }] = await Promise.all([
      supabase.from('departments').select('id, key, name, meeting_link, is_public_calendar').eq('id', department.id).maybeSingle(),
      supabase.from('menu_labels').select('label_en, label_fr').eq('key', `department.${department.key}`).maybeSingle(),
    ]);
    if (!dept) { form.innerHTML = `<p class="text-rose-600">${esc(t('deptSettings.loadFailed'))}</p>`; return; }

    form.innerHTML = `
      <fieldset class="space-y-2">
        <legend class="text-sm font-semibold text-slate-800 mb-1">${esc(t('deptSettings.name'))}</legend>
        <label class="block text-xs text-slate-600">Français
          <input data-f="name_fr" maxlength="80" value="${esc(label?.label_fr || dept.name)}" class="mt-1 w-full border border-slate-300 rounded-lg px-3 py-2 text-base sm:text-sm" /></label>
        <label class="block text-xs text-slate-600">English
          <input data-f="name_en" maxlength="80" value="${esc(label?.label_en || dept.name)}" class="mt-1 w-full border border-slate-300 rounded-lg px-3 py-2 text-base sm:text-sm" /></label>
      </fieldset>
      <label class="block text-sm font-semibold text-slate-800">${esc(t('deptSettings.meetingLink'))}
        <input data-f="meeting_link" type="url" placeholder="https://meet.google.com/…" value="${esc(dept.meeting_link || '')}" class="mt-1 w-full border border-slate-300 rounded-lg px-3 py-2 text-base sm:text-sm font-normal" />
        <span class="block text-xs font-normal text-slate-500 mt-1">${esc(t('deptSettings.meetingLinkHint'))}</span></label>
      <label class="flex items-start gap-2 text-sm text-slate-800">
        <input data-f="public_calendar" type="checkbox" class="mt-1 w-4 h-4" ${dept.is_public_calendar ? 'checked' : ''} />
        <span><span class="font-semibold">${esc(t('deptSettings.publicCalendar'))}</span>
          <span class="block text-xs text-slate-500">${esc(t('deptSettings.publicCalendarHint'))}</span></span></label>
      <div class="border-t border-slate-100 pt-3">
        <button type="button" data-members class="w-full sm:w-auto px-3 py-2 rounded-lg border border-slate-300 text-sm font-medium text-slate-700 hover:bg-slate-50">👥 ${esc(t('deptSettings.membersRoles'))}</button>
        <p class="text-xs text-slate-500 mt-1">${esc(t('deptSettings.leaderHint'))}</p>
      </div>
      <p data-msg class="text-sm"></p>
      <div class="flex gap-2">
        <button type="submit" class="px-4 py-2 rounded-lg bg-indigo-600 text-white text-sm font-semibold hover:bg-indigo-700">${esc(t('deptSettings.save'))}</button>
        <button type="button" data-cancel class="px-4 py-2 rounded-lg bg-slate-100 text-slate-700 text-sm font-medium">${esc(t('common.cancel'))}</button>
      </div>`;
    form.querySelector('[data-cancel]').addEventListener('click', close);
    form.querySelector('[data-members]').addEventListener('click', () => {
      createUserManagerModal({
        supabase,
        scope: { type: 'department', departmentId: dept.id, departmentKey: dept.key },
        currentUserId,
        title: t('nav.members'),
      }).open();
    });
    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      const msg = form.querySelector('[data-msg]');
      const v = (k) => form.querySelector(`[data-f="${k}"]`);
      const btn = form.querySelector('[type="submit"]');
      btn.disabled = true;
      msg.className = 'text-sm text-slate-500';
      msg.textContent = t('common.saving');
      const { error } = await supabase.rpc('set_department_settings', {
        p_department_id: dept.id,
        p_name_en: v('name_en').value.trim(),
        p_name_fr: v('name_fr').value.trim(),
        p_meeting_link: v('meeting_link').value.trim(),
        p_is_public_calendar: v('public_calendar').checked,
      });
      btn.disabled = false;
      if (error) { msg.className = 'text-sm text-rose-600'; msg.textContent = error.message; return; }
      msg.className = 'text-sm text-emerald-700';
      msg.textContent = t('deptSettings.saved');
      onSaved?.();
      setTimeout(close, 700);
    });
  }

  function close() { root.remove(); }

  return { open };
}

function esc(str) {
  return String(str ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}
