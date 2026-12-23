// Photos for inventory, supplies and other records (sql/199).
// A phone offers "Take a photo" or "Choose from library" from the same
// file input. Pictures are turned upright and shrunk to at most 1280 px
// (JPEG) before upload, so they're quick on mobile data.

import { getTenantId } from '../tenant.js';

export const INVENTORY_BUCKET = 'inventory-photos';

export async function shrinkImage(file, max = 1280, quality = 0.82) {
  if (!file || !file.type?.startsWith('image/')) return file;
  let bitmap;
  try {
    bitmap = await createImageBitmap(file, { imageOrientation: 'from-image' });
  } catch {
    return file; // a format the browser can't draw (e.g. HEIC on desktop): upload as-is
  }
  const scale = Math.min(1, max / Math.max(bitmap.width, bitmap.height));
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(bitmap.width * scale);
  canvas.height = Math.round(bitmap.height * scale);
  canvas.getContext('2d').drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  bitmap.close?.();
  const blob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/jpeg', quality));
  return blob || file;
}

// Uploads to <bucket>/<prefix>/<random>.jpg and returns the stored path.
export async function uploadPhoto(supabase, file, prefix, bucket = INVENTORY_BUCKET) {
  const blob = await shrinkImage(file);
  const ext = blob.type === 'image/jpeg' ? 'jpg' : (file.name.split('.').pop() || 'jpg').toLowerCase();
  // ChurchOnPoint: every church's files live under its own folder (saas 189).
  const path = `${getTenantId()}/${prefix}/${crypto.randomUUID()}.${ext}`;
  const { error } = await supabase.storage.from(bucket).upload(path, blob, { contentType: blob.type || file.type, upsert: false });
  if (error) throw error;
  return path;
}

export function photoUrl(supabase, path, bucket = INVENTORY_BUCKET) {
  if (!path) return null;
  return supabase.storage.from(bucket).getPublicUrl(path).data.publicUrl;
}

export async function removePhoto(supabase, path, bucket = INVENTORY_BUCKET) {
  if (path) await supabase.storage.from(bucket).remove([path]).catch(() => {});
}

// File input that offers the camera or the library, with a live preview.
export function photoFieldHtml(label, currentUrl = null) {
  return `
    <div class="text-xs text-slate-600" data-photo-field>
      <span>${label}</span>
      <div class="mt-1 flex items-center gap-3">
        <img data-photo-preview src="${currentUrl || ''}" alt="" class="${currentUrl ? '' : 'hidden '}w-16 h-16 object-cover rounded-lg border border-slate-200" />
        <label class="cursor-pointer px-3 py-1.5 rounded-lg border border-slate-300 bg-white text-sm text-slate-700 hover:bg-slate-50">
          📷 <span data-photo-label>${currentUrl ? '↻' : '+'}</span>
          <input type="file" accept="image/*" data-photo-input class="hidden" />
        </label>
      </div>
    </div>`;
}

export function wirePhotoField(root) {
  const input = root.querySelector('[data-photo-input]');
  const preview = root.querySelector('[data-photo-preview]');
  input?.addEventListener('change', () => {
    const f = input.files?.[0];
    if (!f || !preview) return;
    preview.src = URL.createObjectURL(f);
    preview.classList.remove('hidden');
  });
  return () => input?.files?.[0] || null;
}

// Full-size view when a thumbnail is tapped.
export function openPhoto(url, caption = '') {
  if (!url) return;
  const root = document.createElement('div');
  root.className = 'fixed inset-0 z-[60] bg-black/80 flex flex-col items-center justify-center p-4';
  root.innerHTML = `<img src="${url}" alt="" class="max-w-full max-h-[85vh] rounded-lg" />
    ${caption ? `<p class="mt-3 text-white text-sm"></p>` : ''}
    <button type="button" class="absolute top-3 right-4 text-white text-3xl leading-none" aria-label="Close">&times;</button>`;
  if (caption) root.querySelector('p').textContent = caption;
  root.addEventListener('click', () => root.remove());
  document.body.appendChild(root);
}

// Whether a table already has the photo column (sql/199 applied).
const probes = new Map();
export function hasColumn(supabase, table, column) {
  const key = `${table}.${column}`;
  if (!probes.has(key)) {
    probes.set(key, supabase.from(table).select(column).limit(1).then(({ error }) => !error));
  }
  return probes.get(key);
}
