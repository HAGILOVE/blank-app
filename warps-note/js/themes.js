// Screen themes + note colors. Each theme is a set of CSS custom properties.
export const NOTE_COLORS = [
  { name: '빨강', hex: '#f87171' }, { name: '주황', hex: '#fb923c' }, { name: '노랑', hex: '#facc15' },
  { name: '초록', hex: '#4ade80' }, { name: '파랑', hex: '#60a5fa' }, { name: '보라', hex: '#a78bfa' },
  { name: '검정', hex: '#374151' }, { name: '회색', hex: '#9ca3af' }, { name: '흰색', hex: '#e5e7eb' },
];

export const THEMES = {
  light: { name: '라이트', dark: false, v: { bg: '#f5f6fa', surface: '#ffffff', surface2: '#eef0f5', text: '#1f2430', muted: '#6b7280', border: '#e3e6ec', accent: '#4f46e5', paper: '#ffffff', 'paper-line': '#d6deec', ink: '#1f2937', shadow: '0 1px 3px rgba(15,23,42,.08), 0 4px 14px rgba(15,23,42,.05)' } },
  dark: { name: '다크', dark: true, v: { bg: '#0f1115', surface: '#181b22', surface2: '#222630', text: '#e7e9ee', muted: '#9aa3b2', border: '#2b303b', accent: '#8b7cf6', paper: '#1e222a', 'paper-line': '#333a47', ink: '#f3f4f6', shadow: '0 1px 3px rgba(0,0,0,.5)' } },
  paper: { name: '종이(세피아)', dark: false, v: { bg: '#efe6d4', surface: '#fbf6ea', surface2: '#f1e8d6', text: '#3b2f22', muted: '#7d6a55', border: '#e0d3bb', accent: '#9a5b2e', paper: '#fdf8ec', 'paper-line': '#e5d6b8', ink: '#3b2f22', shadow: '0 1px 3px rgba(80,50,20,.12)' } },
  ocean: { name: '오션', dark: false, v: { bg: '#eaf4fb', surface: '#ffffff', surface2: '#dbeefa', text: '#0c2a3e', muted: '#4f6b80', border: '#cfe3f1', accent: '#0284c7', paper: '#ffffff', 'paper-line': '#c7dff0', ink: '#0c2a3e', shadow: '0 1px 3px rgba(2,60,100,.1)' } },
  forest: { name: '포레스트', dark: false, v: { bg: '#eef4ec', surface: '#fbfdf9', surface2: '#e1ecdd', text: '#1d3020', muted: '#5c705e', border: '#d3e2cf', accent: '#2f7d4a', paper: '#fdfefb', 'paper-line': '#cfe0cb', ink: '#1d3020', shadow: '0 1px 3px rgba(20,60,30,.1)' } },
  sakura: { name: '사쿠라', dark: false, v: { bg: '#fdf1f4', surface: '#ffffff', surface2: '#fbe2ea', text: '#3d1f2a', muted: '#8a5f6e', border: '#f5d3de', accent: '#db2777', paper: '#fffafb', 'paper-line': '#f4d2dd', ink: '#3d1f2a', shadow: '0 1px 3px rgba(120,20,60,.1)' } },
  midnight: { name: '미드나잇(OLED)', dark: true, v: { bg: '#000000', surface: '#0b0b0f', surface2: '#16161d', text: '#e5e5ea', muted: '#8e8e99', border: '#1f1f27', accent: '#22d3ee', paper: '#0b0b0f', 'paper-line': '#22222c', ink: '#f5f5f7', shadow: 'none' } },
  slate: { name: '슬레이트', dark: true, v: { bg: '#1e293b', surface: '#273449', surface2: '#334155', text: '#e2e8f0', muted: '#94a3b8', border: '#3b4a61', accent: '#f59e0b', paper: '#273449', 'paper-line': '#3d4c63', ink: '#f8fafc', shadow: '0 1px 3px rgba(0,0,0,.35)' } },
  contrast: { name: '고대비', dark: false, v: { bg: '#ffffff', surface: '#ffffff', surface2: '#f0f0f0', text: '#000000', muted: '#333333', border: '#000000', accent: '#0000cc', paper: '#ffffff', 'paper-line': '#888888', ink: '#000000', shadow: 'none' } },
};

export const ACCENTS = ['#4f46e5', '#2563eb', '#0284c7', '#0d9488', '#16a34a', '#ca8a04', '#ea580c', '#dc2626', '#db2777', '#7c3aed'];
export const FONT_CHOICES = [
  ['system', '시스템 기본', "system-ui, -apple-system, 'Segoe UI', 'Apple SD Gothic Neo', 'Malgun Gothic', sans-serif"],
  ['noto', 'Noto Sans KR', "'Noto Sans KR', system-ui, sans-serif"],
  ['gowun', '고운돋움', "'Gowun Dodum', system-ui, sans-serif"],
  ['myeongjo', '나눔명조', "'Nanum Myeongjo', serif"],
  ['pen', '나눔손글씨 펜', "'Nanum Pen Script', cursive"],
];

export function applyTheme(settings) {
  let key = settings.theme || 'auto';
  if (key === 'auto') key = matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
  const t = THEMES[key] || THEMES.light; const root = document.documentElement;
  for (const [k, v] of Object.entries(t.v)) root.style.setProperty(`--${k}`, v);
  if (settings.accent && key !== 'contrast') root.style.setProperty('--accent', settings.accent);
  root.dataset.theme = t.dark ? 'dark' : 'light'; root.style.colorScheme = t.dark ? 'dark' : 'light';
  const font = FONT_CHOICES.find((f) => f[0] === settings.font) || FONT_CHOICES[0];
  root.style.setProperty('--font', font[2]);
  root.style.setProperty('--fs', `${settings.fontScale || 100}%`);
  root.dataset.density = settings.density || 'comfortable';
  document.querySelector('meta[name=theme-color]')?.setAttribute('content', t.v.surface);
  return t;
}
