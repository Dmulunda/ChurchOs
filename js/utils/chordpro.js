// Chord charts for the songbook: reading songs downloaded from CCLI
// SongSelect (ChordPro files, which SongSelect saves as .txt or
// .chordpro, and its "Lyrics" text download) or written by hand, and
// drawing them as a chord chart (chords above the lyrics) that can be
// transposed, played with a capo, or shown as lyrics only.
//
// A song's chart is kept as ChordPro text (songs.chordpro): lyrics with
// chords in square brackets where they are played ("You are [E]here"),
// {title: ...}/{key: ...} tags and {comment: Verse 1} section labels.
// Everything here is plain text in, escaped HTML out.

// ---------- reading ----------
const SECTION_WORDS = 'verse|chorus|pre-chorus|prechorus|bridge|tag|intro|outro|ending|interlude|instrumental|refrain|vamp|turnaround|misc|coda|couplet|refrain|pont|pré-refrain|fin|introduction|post-chorus';
const SECTION_LINE = new RegExp(`^(?:${SECTION_WORDS})(?:\\s*\\d+[a-z]?)?(?:\\s*[:(].*)?$`, 'i');
const CCLI_SONG = /^ccli\s*song\s*(?:#|no\.?|number)?\s*:?\s*(\d{3,9})/i;
const CCLI_LICENSE = /^ccli\s*licen[cs]e/i;
const TERMS = /^for use solely with the songselect|^all rights reserved|^www\.ccli\.com/i;
const COPYRIGHT = /^(?:©|\(c\)|copyright\b|public domain\b|domaine public\b)/i;

// One chord: root, accidental, quality, optional slash bass.
const CHORD = /^([A-G])([#b♯♭]?)((?:maj|min|dim|aug|sus|add|alt|m|M|[0-9]|\+|-|°|ø|\(|\)|b|#|♭|♯)*)(?:\/([A-G])([#b♯♭]?))?$/;
export const isChord = (s) => CHORD.test(String(s).trim()) && String(s).trim().length <= 14;

function emptySong() {
  return { title: '', subtitle: '', artist: '', authors: '', key: '', tempo: '', time: '', ccli: '', copyright: '', lines: [] };
}

// A ChordPro document -> { title, artist, authors, key, tempo, time, ccli,
// copyright, lines: [{ type: 'section', label } | { type: 'line', parts:
// [{ chord, text }] } | { type: 'comment', text } | { type: 'blank' }] }.
export function parseChordPro(text) {
  const song = emptySong();
  const src = String(text || '').replace(/\r\n?/g, '\n').replace(/^﻿/, '');
  for (const raw of src.split('\n')) {
    const line = raw.replace(/\s+$/, '');
    const tag = line.trim().match(/^\{\s*([a-zA-Z_-]+)\s*(?::\s*(.*?))?\s*\}$/);
    if (tag) {
      const name = tag[1].toLowerCase();
      const value = (tag[2] || '').trim();
      if (name === 't' || name === 'title') song.title = song.title || value;
      else if (name === 'st' || name === 'subtitle') song.subtitle = value;
      else if (name === 'artist') song.artist = value;
      else if (name === 'composer' || name === 'lyricist' || name === 'author') song.authors = [song.authors, value].filter(Boolean).join(', ');
      else if (name === 'key') song.key = value;
      else if (name === 'tempo') song.tempo = value;
      else if (name === 'time') song.time = value;
      else if (name === 'ccli' || name === 'ccli_song' || name === 'ccli-song') song.ccli = value.replace(/\D/g, '') || value;
      else if (name === 'copyright') song.copyright = value;
      else if (name === 'c' || name === 'comment' || name === 'ci' || name === 'comment_italic' || name === 'cb' || name === 'comment_box') {
        if (!readFooterLine(song, value)) song.lines.push(SECTION_LINE.test(value) ? { type: 'section', label: value } : { type: 'comment', text: value });
      } else if (/^(soc|start_of_chorus)$/.test(name)) song.lines.push({ type: 'section', label: value || 'Chorus' });
      else if (/^(sov|start_of_verse)$/.test(name)) song.lines.push({ type: 'section', label: value || 'Verse' });
      else if (/^(sob|start_of_bridge)$/.test(name)) song.lines.push({ type: 'section', label: value || 'Bridge' });
      else if (/^(eoc|end_of_chorus|eov|end_of_verse|eob|end_of_bridge)$/.test(name)) song.lines.push({ type: 'blank' });
      // other tags (fonts, columns, new_page...) are layout hints: ignored
      continue;
    }
    if (/^#/.test(line.trim())) continue; // ChordPro comment line
    if (!line.trim()) { song.lines.push({ type: 'blank' }); continue; }
    if (readFooterLine(song, line.trim())) continue;
    if (!line.includes('[') && SECTION_LINE.test(line.trim())) { song.lines.push({ type: 'section', label: line.trim().replace(/:$/, '') }); continue; }
    song.lines.push({ type: 'line', parts: splitChordLine(line) });
  }
  tidy(song);
  return song;
}

// "[G]Amazing [D/F#]grace" -> [{chord:'G',text:'Amazing '},{chord:'D/F#',text:'grace'}]
function splitChordLine(line) {
  const parts = [];
  const re = /\[([^\]]*)\]/g;
  let last = 0;
  let chord = '';
  let m;
  while ((m = re.exec(line))) {
    const text = line.slice(last, m.index);
    if (text || chord) parts.push({ chord, text });
    chord = m[1].trim();
    last = m.index + m[0].length;
  }
  const tail = line.slice(last);
  if (tail || chord) parts.push({ chord, text: tail });
  return parts.length ? parts : [{ chord: '', text: line }];
}

// SongSelect puts the CCLI number, authors, copyright and licence
// lines at the bottom. Returns true when the line was one of them.
function readFooterLine(song, value) {
  const v = value.trim();
  const ccli = v.match(CCLI_SONG);
  if (ccli) { song.ccli = song.ccli || ccli[1]; song.inFooter = true; return true; }
  if (CCLI_LICENSE.test(v) || TERMS.test(v)) { song.inFooter = true; return true; }
  if (COPYRIGHT.test(v)) { song.copyright = song.copyright || v; song.inFooter = true; return true; }
  if (song.inFooter && v && !v.includes('[')) {
    if (!song.authors) song.authors = v;
    return true;
  }
  return false;
}

function tidy(song) {
  delete song.inFooter;
  // collapse repeated blanks, trim leading/trailing blanks
  const out = [];
  for (const l of song.lines) {
    if (l.type === 'blank' && (!out.length || out[out.length - 1].type === 'blank')) continue;
    out.push(l);
  }
  while (out.length && out[out.length - 1].type === 'blank') out.pop();
  song.lines = out;
}

// SongSelect's "Lyrics" download (plain text): title, then artist,
// section names on their own line, lyrics, and the CCLI footer.
// Also handles chord charts typed "chords above the lyrics".
export function parseLyricsText(text) {
  const src = String(text || '').replace(/\r\n?/g, '\n').replace(/^﻿/, '');
  const rows = src.split('\n');
  const song = emptySong();
  let i = 0;
  while (i < rows.length && !rows[i].trim()) i++;
  // First line is the title unless it is already a section name.
  if (i < rows.length && !SECTION_LINE.test(rows[i].trim()) && !isChordRow(rows[i])) { song.title = rows[i].trim(); i++; }
  // An optional artist line straight under the title.
  if (i < rows.length && rows[i].trim() && !SECTION_LINE.test(rows[i].trim()) && !isChordRow(rows[i]) && rows[i + 1] !== undefined && !rows[i + 1].trim()) {
    song.artist = rows[i].trim(); i++;
  }
  for (; i < rows.length; i++) {
    const line = rows[i].replace(/\s+$/, '');
    if (!line.trim()) { song.lines.push({ type: 'blank' }); continue; }
    if (readFooterLine(song, line.trim())) continue;
    if (SECTION_LINE.test(line.trim())) { song.lines.push({ type: 'section', label: line.trim().replace(/:$/, '') }); continue; }
    if (isChordRow(line)) {
      const next = rows[i + 1];
      if (next !== undefined && next.trim() && !isChordRow(next) && !SECTION_LINE.test(next.trim())) {
        song.lines.push({ type: 'line', parts: mergeChordRow(line, next.replace(/\s+$/, '')) });
        i++;
      } else {
        song.lines.push({ type: 'line', parts: line.trim().split(/\s+/).map((c) => ({ chord: c, text: ' ' })) });
      }
      continue;
    }
    song.lines.push({ type: 'line', parts: [{ chord: '', text: line }] });
  }
  tidy(song);
  return song;
}

function isChordRow(line) {
  const words = String(line || '').trim().split(/\s+/).filter(Boolean);
  return words.length > 0 && words.every((w) => isChord(w) || /^[|/x\d%-]+$/.test(w)) && words.some(isChord);
}

// Chords placed above lyrics (by column) -> chord/text parts.
function mergeChordRow(chordRow, lyricRow) {
  const marks = [];
  const re = /\S+/g;
  let m;
  while ((m = re.exec(chordRow))) marks.push({ at: m.index, chord: m[0] });
  const text = lyricRow.padEnd(Math.max(lyricRow.length, (marks[marks.length - 1]?.at || 0) + 1), ' ');
  const parts = [];
  if (marks[0].at > 0) parts.push({ chord: '', text: text.slice(0, marks[0].at) });
  marks.forEach((mk, idx) => {
    const end = idx + 1 < marks.length ? marks[idx + 1].at : text.length;
    parts.push({ chord: mk.chord, text: text.slice(mk.at, end) });
  });
  return parts;
}

// Any file the songbook accepts: ChordPro if it has chord brackets or
// tags, otherwise SongSelect's lyrics text (or chords-above-lyrics text).
export function parseSongFile(text) {
  const s = String(text || '');
  const isPro = /\{\s*(?:t|title|key|c|comment|soc|start_of_chorus)\s*[:}]/i.test(s) || /\[[A-G][#b]?[^\]\s]{0,8}\]/.test(s);
  return isPro ? parseChordPro(s) : parseLyricsText(s);
}

// ---------- writing ----------
// Parsed song -> ChordPro text (what is stored in songs.chordpro).
export function toChordPro(song) {
  const out = [];
  if (song.title) out.push(`{title: ${song.title}}`);
  if (song.artist) out.push(`{artist: ${song.artist}}`);
  if (song.key) out.push(`{key: ${song.key}}`);
  if (song.tempo) out.push(`{tempo: ${song.tempo}}`);
  if (song.time) out.push(`{time: ${song.time}}`);
  if (out.length) out.push('');
  for (const l of song.lines) {
    if (l.type === 'blank') out.push('');
    else if (l.type === 'section') out.push(`{comment: ${l.label}}`);
    else if (l.type === 'comment') out.push(`{comment: ${l.text}}`);
    else out.push(l.parts.map((p) => (p.chord ? `[${p.chord}]` : '') + p.text).join('').replace(/\s+$/, ''));
  }
  return out.join('\n').trim();
}

// Plain lyrics for projection and singers: no chords, no section names,
// a blank line between stanzas (js/utils/songSlides.js splits on those).
export function toPlainLyrics(song) {
  const out = [];
  for (const l of song.lines) {
    if (l.type === 'line') {
      const t = l.parts.map((p) => p.text).join('').replace(/\s+/g, ' ').trim();
      if (t) out.push(t);
    } else if ((l.type === 'blank' || l.type === 'section') && out.length && out[out.length - 1] !== '') out.push('');
  }
  while (out.length && out[out.length - 1] === '') out.pop();
  return out.join('\n');
}

export const hasChords = (song) => song.lines.some((l) => l.type === 'line' && l.parts.some((p) => p.chord));

// ---------- transposing ----------
const SHARPS = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
const FLATS = ['C', 'Db', 'D', 'Eb', 'E', 'F', 'Gb', 'G', 'Ab', 'A', 'Bb', 'B'];
const FLAT_KEYS = new Set(['F', 'Bb', 'Eb', 'Ab', 'Db', 'Dm', 'Gm', 'Cm', 'Fm', 'Bbm', 'Ebm']);

function noteIndex(root, acc) {
  const i = SHARPS.indexOf(root);
  if (acc === '#' || acc === '♯') return (i + 1) % 12;
  if (acc === 'b' || acc === '♭') return (i + 11) % 12;
  return i;
}

export function transposeKey(key, steps) {
  const m = String(key || '').trim().match(/^([A-G])([#b♯♭]?)(m(?!aj)|min|minor)?/i);
  if (!m) return key || '';
  const minor = m[3] ? 'm' : '';
  const idx = (noteIndex(m[1].toUpperCase(), m[2]) + steps + 1200) % 12;
  return (FLAT_KEYS.has(FLATS[idx] + minor) ? FLATS : SHARPS)[idx] + minor;
}

export function transposeChord(chord, steps, preferFlats) {
  if (!steps) return chord;
  const m = String(chord).match(CHORD);
  if (!m) return chord;
  const names = preferFlats ? FLATS : SHARPS;
  const root = names[(noteIndex(m[1], m[2]) + steps + 1200) % 12];
  const bass = m[4] ? `/${names[(noteIndex(m[4], m[5]) + steps + 1200) % 12]}` : '';
  return root + m[3] + bass;
}

const flatsFor = (key) => FLAT_KEYS.has(String(key || '').replace(/(min|minor)$/i, 'm'));

// ---------- drawing ----------
function esc(s) {
  return String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

// Chord chart HTML. options: transpose (semitones), capo (fret),
// showChords, chordColor.
export function renderChordChart(song, { transpose = 0, capo = 0, showChords = true, chordColor = '#4338CA' } = {}) {
  const playSteps = transpose - capo;
  const soundKey = song.key ? transposeKey(song.key, transpose) : '';
  const shapeKey = song.key ? transposeKey(song.key, playSteps) : '';
  const flats = flatsFor(shapeKey || soundKey);
  const body = song.lines.map((l) => {
    if (l.type === 'blank') return '<div class="h-4"></div>';
    if (l.type === 'section') return `<div class="mt-2 mb-1 text-xs font-bold uppercase tracking-wide text-slate-500">${esc(l.label)}</div>`;
    if (l.type === 'comment') return `<div class="my-1 text-sm italic text-slate-500">${esc(l.text)}</div>`;
    const anyChord = showChords && l.parts.some((p) => p.chord);
    if (!anyChord) return `<div class="leading-relaxed whitespace-pre-wrap">${esc(l.parts.map((p) => p.text).join(''))}</div>`;
    return `<div class="flex flex-wrap items-end leading-tight mb-1">${l.parts.map((p) => {
      const chord = p.chord ? (isChord(p.chord) ? transposeChord(p.chord, playSteps, flats) : p.chord) : '';
      return `<span class="inline-flex flex-col"><span class="font-bold text-[0.95em] min-h-[1.3em] pr-1.5" style="color:${chordColor}">${esc(chord)}</span><span class="whitespace-pre">${esc(p.text) || '&nbsp;'}</span></span>`;
    }).join('')}</div>`;
  }).join('');
  return { html: body, soundKey, shapeKey };
}

// Footer for a chart: what CCLI asks to show with a song.
export function creditsLine(song) {
  return [song.authors || song.artist, song.copyright, song.ccli ? `CCLI Song # ${song.ccli}` : ''].filter(Boolean).join(' · ');
}
