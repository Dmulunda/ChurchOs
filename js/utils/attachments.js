// Documents attached to announcements (VPD Academy course announcements
// and department announcements, sql/199). Files live in the private
// "announcement-files" bucket; only people who can read the
// announcement can open its file (storage policy checks that), through
// a link that is valid for one hour.

import { getTenantId } from '../tenant.js';

export const ANNOUNCEMENT_BUCKET = 'announcement-files';
export const MAX_ATTACHMENT_BYTES = 25 * 1024 * 1024;
const ACCEPT = '.pdf,.doc,.docx,.xls,.xlsx,.ppt,.pptx,.txt,.csv,image/*';

const ICONS = { pdf: '📕', doc: '📘', docx: '📘', xls: '📗', xlsx: '📗', csv: '📗', ppt: '📙', pptx: '📙' };
const iconFor = (name) => (/\.(png|jpe?g|gif|webp|heic)$/i.test(name) ? '🖼️' : ICONS[String(name).split('.').pop().toLowerCase()] || '📎');

export function attachmentFieldHtml(label) {
  return `
    <div data-attach-field class="text-sm">
      <label class="inline-flex items-center gap-2 cursor-pointer px-3 py-1.5 rounded-lg border border-slate-300 bg-white text-slate-700 hover:bg-slate-50">
        📎 <span data-attach-label>${label}</span>
        <input type="file" accept="${ACCEPT}" data-attach-input class="hidden" />
      </label>
      <button type="button" data-attach-clear class="hidden ml-2 text-xs text-rose-600">✕</button>
    </div>`;
}

// Returns a getter for the chosen file (or null); shows its name.
export function wireAttachmentField(root, { tooBigMessage } = {}) {
  const field = root.querySelector('[data-attach-field]');
  if (!field) return () => null;
  const input = field.querySelector('[data-attach-input]');
  const label = field.querySelector('[data-attach-label]');
  const clear = field.querySelector('[data-attach-clear]');
  const original = label.textContent;
  let file = null;
  input.addEventListener('change', () => {
    const f = input.files?.[0] || null;
    input.value = '';
    if (f && f.size > MAX_ATTACHMENT_BYTES) { window.alert(tooBigMessage || 'File too large (25 MB max)'); return; }
    file = f;
    label.textContent = f ? `${iconFor(f.name)} ${f.name}` : original;
    clear.classList.toggle('hidden', !f);
  });
  clear.addEventListener('click', () => { file = null; label.textContent = original; clear.classList.add('hidden'); });
  root.addEventListener('reset', () => { file = null; label.textContent = original; clear.classList.add('hidden'); });
  return () => file;
}

export async function uploadAttachment(supabase, file, prefix) {
  const ext = (file.name.split('.').pop() || 'bin').toLowerCase().replace(/[^a-z0-9]/g, '').slice(0, 8) || 'bin';
  // ChurchOnPoint: every church's files live under its own folder (saas 189).
  const path = `${getTenantId()}/${prefix}/${crypto.randomUUID()}.${ext}`;
  const { error } = await supabase.storage.from(ANNOUNCEMENT_BUCKET).upload(path, file, {
    contentType: file.type || 'application/octet-stream', upsert: false,
  });
  if (error) throw error;
  return { attachment_path: path, attachment_name: file.name.slice(0, 200) };
}

export function attachmentLinkHtml(name, path) {
  if (!path) return '';
  const safe = String(name || 'document').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  return `<button type="button" data-attachment-path="${path.replace(/"/g, '')}" class="mt-1.5 inline-flex items-center gap-1.5 max-w-full px-2.5 py-1 rounded-lg bg-slate-100 hover:bg-slate-200 text-xs font-medium text-indigo-700"><span>${iconFor(name || '')}</span><span class="truncate">${safe}</span></button>`;
}

// One listener per container: opens any attachment link inside it.
export function wireAttachmentLinks(container, supabase) {
  if (container.dataset.attachmentsWired) return;
  container.dataset.attachmentsWired = '1';
  container.addEventListener('click', async (e) => {
    const btn = e.target.closest('[data-attachment-path]');
    if (!btn) return;
    // Opened before the await so phones don't block it as a pop-up.
    const win = window.open('', '_blank');
    const { data, error } = await supabase.storage.from(ANNOUNCEMENT_BUCKET).createSignedUrl(btn.dataset.attachmentPath, 3600);
    if (error || !data?.signedUrl) { win?.close(); window.alert(error?.message || 'Could not open the file'); return; }
    if (win) win.location.href = data.signedUrl; else window.location.href = data.signedUrl;
  });
}

export async function removeAttachment(supabase, path) {
  if (path) await supabase.storage.from(ANNOUNCEMENT_BUCKET).remove([path]).catch(() => {});
}
