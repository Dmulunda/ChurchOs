// "Seen by" read receipts (sql/174).
//
//  * markSeen(supabase, type, ids): records that the signed-in person saw
//    these items (announcement / document / program). Fire-and-forget;
//    the server ignores repeats and anything the person can't read. Not
//    recorded while a Super Admin is using "View as".
//  * attachSeenBy(supabase, type, [{ id, el }]): for the items the
//    signed-in person may report on (author, leaders; the server
//    decides), appends a small "👁 Seen 12/22" button to `el`. Clicking it
//    opens the list of who has seen it (with date and time) and who
//    hasn't yet.
import { isViewingAs } from '../departments.js';
import { t, appLocale } from '../i18n.js';

const TYPES = new Set(['announcement', 'document', 'program']);

function escapeHtml(str) {
  const div = document.createElement('div');
  div.textContent = str == null ? '' : String(str);
  return div.innerHTML;
}

export function markSeen(supabase, type, ids) {
  const list = [...new Set((ids || []).filter(Boolean))];
  if (!TYPES.has(type) || !list.length || isViewingAs()) return;
  supabase.rpc('mark_content_seen', { p_type: type, p_ids: list }).then(() => {}, () => {});
}

export async function attachSeenBy(supabase, type, items) {
  const usable = (items || []).filter((x) => x?.id && x?.el);
  if (!TYPES.has(type) || !usable.length) return;
  const { data, error } = await supabase.rpc('content_seen_counts', { p_type: type, p_ids: usable.map((x) => x.id) });
  if (error || !data?.length) return;
  const byId = new Map(data.map((r) => [r.content_id, r]));
  usable.forEach(({ id, el }) => {
    const row = byId.get(id);
    if (!row || el.querySelector('[data-seen-by]')) return;
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.dataset.seenBy = id;
    btn.className = 'inline-flex items-center gap-1 text-[11px] font-medium text-indigo-600 hover:text-indigo-800 whitespace-nowrap';
    btn.textContent = `👁 ${t('seenBy.count', { seen: row.seen, total: row.audience })}`;
    btn.title = t('seenBy.title');
    btn.addEventListener('click', (e) => { e.stopPropagation(); openSeenByModal(supabase, type, id); });
    el.appendChild(btn);
  });
}

function fmt(ts) {
  try {
    return new Intl.DateTimeFormat(appLocale(), { dateStyle: 'medium', timeStyle: 'short' }).format(new Date(ts));
  } catch { return ts; }
}

export async function openSeenByModal(supabase, type, id) {
  const root = document.createElement('div');
  root.className = 'fixed inset-0 z-[90] flex items-center justify-center bg-black/50 p-4';
  root.innerHTML = `
    <div class="bg-white rounded-xl shadow-xl w-full max-w-md max-h-[85vh] flex flex-col">
      <div class="flex items-center justify-between px-5 pt-4 pb-2">
        <h2 class="text-base font-semibold text-slate-800">👁 ${escapeHtml(t('seenBy.title'))}</h2>
        <button type="button" data-close class="text-slate-400 hover:text-slate-600 text-xl leading-none" aria-label="${escapeHtml(t('pushPrompt.close'))}">×</button>
      </div>
      <div class="flex gap-2 px-5 pb-2" data-tabs></div>
      <div class="overflow-y-auto px-5 pb-5" data-body><p class="text-sm text-slate-500">${escapeHtml(t('common.loading'))}</p></div>
    </div>`;
  document.body.appendChild(root);
  const close = () => root.remove();
  root.querySelector('[data-close]').addEventListener('click', close);
  root.addEventListener('click', (e) => { if (e.target === root) close(); });

  const body = root.querySelector('[data-body]');
  const tabs = root.querySelector('[data-tabs]');
  const { data, error } = await supabase.rpc('content_seen_report', { p_type: type, p_id: id });
  if (error) { body.innerHTML = `<p class="text-sm text-rose-600">${escapeHtml(error.message)}</p>`; return; }
  const seen = (data || []).filter((r) => r.viewed_at);
  const notYet = (data || []).filter((r) => !r.viewed_at);

  let current = 'seen';
  const render = () => {
    tabs.innerHTML = [['seen', t('seenBy.seen', { n: seen.length })], ['notYet', t('seenBy.notYet', { n: notYet.length })]]
      .map(([k, label]) => `<button type="button" data-tab="${k}" class="px-3 py-1 rounded-full text-xs font-semibold ${current === k ? 'bg-indigo-600 text-white' : 'bg-slate-100 text-slate-600'}">${escapeHtml(label)}</button>`).join('');
    tabs.querySelectorAll('[data-tab]').forEach((b) => b.addEventListener('click', () => { current = b.dataset.tab; render(); }));
    const rows = current === 'seen' ? seen : notYet;
    body.innerHTML = rows.length
      ? `<ul class="divide-y divide-slate-100">${rows.map((r) => `
          <li class="flex items-center justify-between gap-3 py-2">
            <span class="text-sm text-slate-800">${escapeHtml(r.full_name || '—')}</span>
            ${r.viewed_at ? `<span class="text-xs text-slate-500 whitespace-nowrap">${escapeHtml(fmt(r.viewed_at))}</span>` : ''}
          </li>`).join('')}</ul>`
      : `<p class="text-sm text-slate-500 py-2">${escapeHtml(current === 'seen' ? t('seenBy.noneSeen') : t('seenBy.allSeen'))}</p>`;
  };
  render();
}
