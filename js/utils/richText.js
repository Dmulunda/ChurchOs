// Simple, safe formatting for church website pages (saas sql/182): the
// text a Super Admin types in the page editor (churchSitePagesModal.js)
// and what visitors see (welcome.js) are rendered by this one function,
// so the preview always matches the public page.
//
// Everything is escaped first; only these are turned into HTML:
//   # Title / ## Heading / ### Small heading
//   **bold**, *italic*, [link text](https://...), bare https:// links
//   - item  (bullet list)      1. item  (numbered list)      > quote
//   a line holding only a YouTube link  -> the video, embedded
//   a line holding only a picture link  -> the picture
//   a blank line starts a new paragraph
// Links only ever point to https://, mailto: or tel: addresses.

function esc(s) {
  return String(s ?? '')
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

const SAFE_URL = /^(https:\/\/[^\s<>"']+|mailto:[^\s<>"']+|tel:[+\d\s().-]+)$/i;

export function youtubeIdFrom(url) {
  const m = String(url || '').match(/^https:\/\/(?:www\.|m\.)?(?:youtube\.com\/(?:watch\?(?:.*&)?v=|live\/|embed\/|shorts\/)|youtu\.be\/)([\w-]{11})/);
  return m ? m[1] : null;
}

export function isImageUrl(url) {
  return /^https:\/\/\S+\.(?:png|jpe?g|webp|gif)(?:\?\S*)?$/i.test(url)
    || /^https:\/\/\S+\/storage\/v1\/object\/public\/\S+$/i.test(url);
}

// Inline formatting on one already-trimmed line.
function inline(text) {
  const links = [];
  const keep = (html) => `\u0000${links.push(html) - 1}\u0000`;
  let s = String(text);
  // [label](url)
  s = s.replace(/\[([^\]\n]{1,200})\]\(([^)\s]{1,2000})\)/g, (all, label, url) => (
    SAFE_URL.test(url)
      ? keep(`<a href="${esc(url)}" target="_blank" rel="noopener" class="underline font-semibold">${esc(label)}</a>`)
      : all));
  // bare links
  s = s.replace(/https:\/\/[^\s<>"'\u0000]+/g, (url) => {
    const clean = url.replace(/[.,;:!?)]+$/, '');
    const tail = url.slice(clean.length);
    return keep(`<a href="${esc(clean)}" target="_blank" rel="noopener" class="underline break-all">${esc(clean)}</a>`) + tail;
  });
  s = esc(s)
    .replace(/\*\*([^*\n]+)\*\*/g, '<strong>$1</strong>')
    .replace(/(^|[^*])\*([^*\n]+)\*(?!\*)/g, '$1<em>$2</em>');
  return s.replace(/\u0000(\d+)\u0000/g, (_, i) => links[Number(i)]);
}

export function renderRichText(source, { headingColor = '#0B1F3A' } = {}) {
  const lines = String(source || '').replace(/\r\n?/g, '\n').split('\n');
  const out = [];
  let para = [];
  let list = null; // { tag, items }

  const flushPara = () => {
    if (para.length) out.push(`<p class="m-0 text-[15px] leading-relaxed text-[#1B2433]">${para.map(inline).join('<br>')}</p>`);
    para = [];
  };
  const flushList = () => {
    if (list) {
      const cls = list.tag === 'ol' ? 'list-decimal' : 'list-disc';
      out.push(`<${list.tag} class="m-0 pl-6 ${cls} flex flex-col gap-1 text-[15px] leading-relaxed text-[#1B2433]">${list.items.map((i) => `<li>${inline(i)}</li>`).join('')}</${list.tag}>`);
    }
    list = null;
  };
  const flush = () => { flushPara(); flushList(); };

  for (const raw of lines) {
    const line = raw.trim();
    if (!line) { flush(); continue; }

    const heading = line.match(/^(#{1,3})\s+(.+)$/);
    if (heading) {
      flush();
      const level = heading[1].length;
      const size = level === 1 ? 'text-[26px]' : level === 2 ? 'text-[22px]' : 'text-[18px]';
      const tag = level === 3 ? 'h3' : 'h2';
      out.push(`<${tag} class="m-0 ${size} font-semibold leading-snug" style="font-family:Fraunces,Georgia,serif;color:${esc(headingColor)}">${inline(heading[2])}</${tag}>`);
      continue;
    }

    if (/^https:\/\/\S+$/.test(line)) {
      const vid = youtubeIdFrom(line);
      if (vid) {
        flush();
        out.push(`<div class="relative w-full rounded-2xl overflow-hidden bg-[#1B2B47]" style="aspect-ratio:16/9"><iframe class="absolute inset-0 w-full h-full" src="https://www.youtube-nocookie.com/embed/${esc(vid)}" title="YouTube" loading="lazy" allow="accelerometer; encrypted-media; gyroscope; picture-in-picture" allowfullscreen></iframe></div>`);
        continue;
      }
      if (isImageUrl(line)) {
        flush();
        out.push(`<img src="${esc(line)}" alt="" loading="lazy" class="w-full rounded-2xl block">`);
        continue;
      }
    }

    const bullet = line.match(/^[-*•]\s+(.+)$/);
    const numbered = line.match(/^\d{1,3}[.)]\s+(.+)$/);
    if (bullet || numbered) {
      flushPara();
      const tag = bullet ? 'ul' : 'ol';
      if (!list || list.tag !== tag) { flushList(); list = { tag, items: [] }; }
      list.items.push((bullet || numbered)[1]);
      continue;
    }

    const quote = line.match(/^>\s?(.*)$/);
    if (quote) {
      flush();
      out.push(`<blockquote class="m-0 pl-4 border-l-4 border-[#E0B654] text-[15px] italic leading-relaxed text-[#3B4555]">${inline(quote[1])}</blockquote>`);
      continue;
    }

    flushList();
    para.push(line);
  }
  flush();
  return out.join('\n');
}
