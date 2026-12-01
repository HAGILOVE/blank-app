// Minimal Markdown -> HTML for recognition results (tables, lists, headings, quotes, code, bold/italic)
// with LaTeX math kept as <span class="math-tex" data-tex> (rendered by KaTeX in the editor).
import { escapeHTML, sanitizeHTML } from './util.js';

const mathSpan = (tex, display) => `<span class="math-tex${display ? ' display' : ''}" contenteditable="false" data-tex="${escapeHTML(tex.trim())}">$${escapeHTML(tex.trim())}$</span>`;

function inline(s) {
  const slots = [];
  const keep = (html) => { slots.push(html); return `\u0000${slots.length - 1}\u0000`; };
  s = s.replace(/\$\$([^$]+)\$\$/g, (_, t) => keep(mathSpan(t, true)))
    .replace(/\\\((.+?)\\\)/g, (_, t) => keep(mathSpan(t)))
    .replace(/(^|[^\\$])\$([^$\n]+?)\$/g, (_, pre, t) => pre + keep(mathSpan(t)))
    .replace(/`([^`]+)`/g, (_, t) => keep(`<code>${escapeHTML(t)}</code>`));
  s = escapeHTML(s)
    .replace(/\*\*(.+?)\*\*/g, '<b>$1</b>').replace(/__(.+?)__/g, '<b>$1</b>')
    .replace(/(^|[^*])\*([^*\n]+)\*/g, '$1<i>$2</i>')
    .replace(/~~(.+?)~~/g, '<s>$1</s>').replace(/==(.+?)==/g, '<mark>$1</mark>')
    .replace(/\\([\\`*_|#$])/g, '$1');
  return s.replace(/\u0000(\d+)\u0000/g, (_, i) => slots[+i]);
}
const isTableSep = (l) => /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?\s*$/.test(l);
const cells = (l) => l.trim().replace(/^\||\|$/g, '').split('|').map((c) => c.trim());

export function markdownToHTML(md) {
  const lines = String(md || '').replace(/\r\n?/g, '\n').split('\n');
  const out = [];
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i];
    let m;
    if (/^\s*\$\$\s*$/.test(l)) { // display math block
      const buf = []; i++;
      while (i < lines.length && !/^\s*\$\$\s*$/.test(lines[i])) buf.push(lines[i++]);
      out.push(`<div>${mathSpan(buf.join('\n'), true)}</div>`); continue;
    }
    if ((m = l.match(/^\s*\$\$(.+)\$\$\s*$/))) { out.push(`<div>${mathSpan(m[1], true)}</div>`); continue; }
    if (/^\s*```/.test(l)) {
      const buf = []; i++;
      while (i < lines.length && !/^\s*```/.test(lines[i])) buf.push(lines[i++]);
      out.push(`<pre>${escapeHTML(buf.join('\n'))}</pre>`); continue;
    }
    if (l.includes('|') && isTableSep(lines[i + 1] || '')) {
      const head = cells(l); i += 2; const rows = [];
      while (i < lines.length && lines[i].includes('|') && lines[i].trim()) rows.push(cells(lines[i++]));
      i--;
      out.push(`<table class="note-table"><thead><tr>${head.map((c) => `<th>${inline(c)}</th>`).join('')}</tr></thead><tbody>${rows.map((r) => `<tr>${head.map((_, k) => `<td>${inline(r[k] || '')}</td>`).join('')}</tr>`).join('')}</tbody></table>`);
      continue;
    }
    if ((m = l.match(/^(#{1,3})\s+(.*)$/))) { out.push(`<h${m[1].length}>${inline(m[2])}</h${m[1].length}>`); continue; }
    if (/^\s*([-*_])\1{2,}\s*$/.test(l)) { out.push('<hr>'); continue; }
    if (/^\s*>\s?/.test(l)) {
      const buf = [];
      while (i < lines.length && /^\s*>\s?/.test(lines[i])) buf.push(inline(lines[i++].replace(/^\s*>\s?/, '')));
      i--; out.push(`<blockquote>${buf.join('<br>')}</blockquote>`); continue;
    }
    if (/^\s*[-*+]\s+\[( |x|X)\]\s/.test(l)) {
      while (i < lines.length && (m = lines[i].match(/^\s*[-*+]\s+\[( |x|X)\]\s(.*)$/))) { out.push(`<div><input type="checkbox"${m[1] !== ' ' ? ' checked' : ''}>&nbsp;${inline(m[2])}</div>`); i++; }
      i--; continue;
    }
    if (/^\s*[-*+•]\s+/.test(l)) {
      const buf = [];
      while (i < lines.length && /^\s*[-*+•]\s+/.test(lines[i])) buf.push(`<li>${inline(lines[i++].replace(/^\s*[-*+•]\s+/, ''))}</li>`);
      i--; out.push(`<ul>${buf.join('')}</ul>`); continue;
    }
    if (/^\s*\d+[.)]\s+/.test(l)) {
      const buf = [];
      while (i < lines.length && /^\s*\d+[.)]\s+/.test(lines[i])) buf.push(`<li>${inline(lines[i++].replace(/^\s*\d+[.)]\s+/, ''))}</li>`);
      i--; out.push(`<ol>${buf.join('')}</ol>`); continue;
    }
    out.push(l.trim() ? `<div>${inline(l)}</div>` : '<div><br></div>');
  }
  return sanitizeHTML(out.join(''));
}
