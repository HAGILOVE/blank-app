// Month calendar: notes are placed by diary date (note.date), reminder date, or created date.
import { h, ymd, pad2 } from './util.js';
import { NOTE_COLORS } from './themes.js';

export function noteDays(n) {
  const days = new Set();
  if (n.date) days.add(n.date);
  if (n.reminder?.at) days.add(ymd(new Date(n.reminder.at)));
  if (!n.date && !n.reminder) days.add(ymd(new Date(n.createdAt)));
  return days;
}

export function renderCalendar({ year, month, notes, selected, weekStart = 0, onPick, onNav }) {
  const first = new Date(year, month, 1); const startOffset = (first.getDay() - weekStart + 7) % 7;
  const start = new Date(year, month, 1 - startOffset); const today = ymd(new Date());
  const map = new Map();
  for (const n of notes) for (const d of noteDays(n)) { if (!map.has(d)) map.set(d, []); map.get(d).push(n); }
  const names = ['일', '월', '화', '수', '목', '금', '토']; const order = [...Array(7)].map((_, i) => (i + weekStart) % 7);
  const grid = h('div', { class: 'cal-grid', role: 'grid' }, order.map((d) => h('div', { class: `cal-wd ${d === 0 ? 'sun' : d === 6 ? 'sat' : ''}` }, names[d])));
  for (let i = 0; i < 42; i++) {
    const d = new Date(start.getFullYear(), start.getMonth(), start.getDate() + i); const key = ymd(d);
    const list = map.get(key) || []; const out = d.getMonth() !== month;
    grid.append(h('button', {
      class: `cal-cell ${out ? 'out' : ''} ${key === today ? 'today' : ''} ${key === selected ? 'sel' : ''} ${d.getDay() === 0 ? 'sun' : d.getDay() === 6 ? 'sat' : ''}`,
      role: 'gridcell', 'aria-label': `${d.getMonth() + 1}월 ${d.getDate()}일, 노트 ${list.length}개`, onclick: () => onPick(key),
    }, h('span', { class: 'cal-num' }, d.getDate()),
    h('div', { class: 'cal-items' }, list.slice(0, 3).map((n) => h('div', { class: 'cal-chip', style: { '--nc': NOTE_COLORS[n.color ?? 2].hex } }, (n.reminder ? '⏰' : '') + (n.title || '제목 없음'))),
      list.length > 3 ? h('div', { class: 'cal-more' }, `+${list.length - 3}`) : null)));
  }
  return h('div', { class: 'calendar' },
    h('div', { class: 'cal-head' },
      h('button', { class: 'icon-btn', 'aria-label': '이전 달', onclick: () => onNav(-1) }, '‹'),
      h('h2', {}, `${year}년 ${month + 1}월`),
      h('button', { class: 'icon-btn', 'aria-label': '다음 달', onclick: () => onNav(1) }, '›'),
      h('button', { class: 'btn small', onclick: () => onNav(0) }, '오늘')),
    grid);
}
export const monthKey = (y, m) => `${y}-${pad2(m + 1)}`;
