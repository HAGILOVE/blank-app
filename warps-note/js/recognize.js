// Recognition engines
//  - Handwriting -> text : ML Kit Digital Ink (on-device, Android) or Claude (vision, needs API key)
//  - Handwriting -> math : Claude (LaTeX)  — ML Kit has no math model
//  - Screenshot/photo -> text : ML Kit Text Recognition v2 Korean+Latin (on-device, Android) with local
//    clean-up rules, or Claude (reads the image, drops UI chrome, rebuilds paragraphs/lists)
import { isNative, native } from './platform.js';

export const CLAUDE_MODELS = [['claude-opus-5-5', 'Claude Opus 5.5 (정확도 최고, 기본)'], ['claude-sonnet-5-5', 'Claude Sonnet 5.5 (빠르고 저렴)'], ['claude-haiku-5-5', 'Claude Haiku 5.5 (가장 저렴)']];

let clientP = null, clientKey = null;
async function claudeClient(apiKey) {
  if (!apiKey) throw new Error('설정 > 인식(AI)에서 Anthropic API 키를 입력하세요.');
  if (!clientP || clientKey !== apiKey) {
    clientKey = apiKey;
    // The key is the user's own and stays on this device; browser use must be explicitly allowed by the SDK.
    clientP = import('../vendor/anthropic.js').then(({ Anthropic }) => new Anthropic({ apiKey, dangerouslyAllowBrowser: true, maxRetries: 2, timeout: 120_000 }));
  }
  return clientP;
}

async function claudeJSON({ apiKey, model, imageB64, mediaType = 'image/png', prompt, schema }) {
  const client = await claudeClient(apiKey);
  const params = {
    model, max_tokens: 16000,
    output_config: { effort: 'low', format: { type: 'json_schema', schema } }, // transcription is simple: low effort = faster
    messages: [{ role: 'user', content: [{ type: 'image', source: { type: 'base64', media_type: mediaType, data: imageB64 } }, { type: 'text', text: prompt }] }],
  };
  // Server-side refusal fallback (not offered for Haiku)
  if (model !== 'claude-haiku-5-5') { params.betas = ['server-side-fallback-2026-07-01']; params.fallbacks = 'default'; }
  const res = await client.beta.messages.create(params);
  if (res.stop_reason === 'refusal') throw new Error('AI가 이 이미지 처리를 거절했습니다.');
  if (res.stop_reason === 'max_tokens') throw new Error('결과가 너무 길어 잘렸습니다.');
  const text = res.content.filter((b) => b.type === 'text').map((b) => b.text).join('');
  return JSON.parse(text);
}

// Short title summarising a note (text only, no image)
export async function summarizeTitle({ text, settings }) {
  const client = await claudeClient(settings.claudeKey);
  const params = {
    model: settings.claudeModel, max_tokens: 1024,
    output_config: { effort: 'low', format: { type: 'json_schema', schema: { type: 'object', properties: { title: { type: 'string' } }, required: ['title'], additionalProperties: false } } },
    messages: [{ role: 'user', content: `다음 노트 내용을 대표하는 짧은 제목을 노트와 같은 언어로 만드세요. 25자 이내, 따옴표·마침표 없이.\n\n<note>\n${text.slice(0, 6000)}\n</note>` }],
  };
  if (settings.claudeModel !== 'claude-haiku-5-5') { params.betas = ['server-side-fallback-2026-07-01']; params.fallbacks = 'default'; }
  const res = await client.beta.messages.create(params);
  if (res.stop_reason === 'refusal') return null;
  const t = JSON.parse(res.content.filter((b) => b.type === 'text').map((b) => b.text).join('')).title;
  return String(t || '').replace(/^["'“”]+|["'“”.]+$/g, '').trim().slice(0, 40) || null;
}

// ---------- image helpers ----------
export async function canvasFromDataURL(src, maxSide = 1568, bg = null) {
  const img = await new Promise((res, rej) => { const i = new Image(); i.onload = () => res(i); i.onerror = rej; i.src = src; });
  const s = Math.min(1, maxSide / Math.max(img.naturalWidth, img.naturalHeight));
  const c = document.createElement('canvas'); c.width = Math.round(img.naturalWidth * s); c.height = Math.round(img.naturalHeight * s);
  const g = c.getContext('2d'); if (bg) { g.fillStyle = bg; g.fillRect(0, 0, c.width, c.height); } g.drawImage(img, 0, 0, c.width, c.height);
  return c;
}
const b64Of = (canvas, type = 'image/png', q = 0.9) => canvas.toDataURL(type, q).split(',')[1];

// ---------- handwriting ----------
const INK_TEXT_PROMPT = '이 이미지는 사용자가 손으로 쓴 글씨입니다. 쓰인 내용을 그대로 옮겨 적으세요. 한국어와 영어, 숫자, 기호가 섞여 있을 수 있습니다. 줄바꿈은 손글씨의 줄 구분을 따르세요. 내용을 고치거나 요약하지 마세요. 읽을 수 없는 글자는 [?]로 표시하세요.';
const INK_MATH_PROMPT = '이 이미지는 손으로 쓴 수학 수식입니다. KaTeX로 렌더링할 수 있는 LaTeX로 정확히 옮기세요. $ 같은 구분자는 붙이지 마세요. 여러 줄이면 \\begin{aligned} ... \\end{aligned}를 사용하세요. plain 필드에는 같은 수식을 사람이 읽을 수 있는 일반 텍스트(예: x^2 + 2x + 1 = 0)로 적으세요.';

export async function recognizeHandwriting({ mode, strokes, pngDataURL, settings }) {
  const useMLKit = mode === 'text' && isNative && settings.inkEngine !== 'claude';
  if (useMLKit) {
    try {
      const { WarpsNative } = await native();
      const lang = settings.inkLang || 'ko';
      await WarpsNative.ensureInkModel({ lang });
      const r = await WarpsNative.recognizeInk({ lang, strokes });
      const cands = (r.candidates || []).map((c) => c.text).filter(Boolean);
      if (cands.length) return { engine: 'ML Kit (기기 내)', text: cands[0], alternatives: cands.slice(1, 5) };
    } catch (e) { if (!settings.claudeKey) throw new Error(`기기 내 인식 실패: ${e.message || e}`); }
  }
  const canvas = await canvasFromDataURL(pngDataURL, 1568, '#ffffff');
  if (mode === 'math') {
    const j = await claudeJSON({ apiKey: settings.claudeKey, model: settings.claudeModel, imageB64: b64Of(canvas), prompt: INK_MATH_PROMPT,
      schema: { type: 'object', properties: { latex: { type: 'string' }, plain: { type: 'string' } }, required: ['latex', 'plain'], additionalProperties: false } });
    return { engine: 'Claude', latex: j.latex.trim().replace(/^\$+|\$+$/g, ''), text: j.plain };
  }
  const j = await claudeJSON({ apiKey: settings.claudeKey, model: settings.claudeModel, imageB64: b64Of(canvas), prompt: INK_TEXT_PROMPT,
    schema: { type: 'object', properties: { text: { type: 'string' } }, required: ['text'], additionalProperties: false } });
  return { engine: 'Claude', text: j.text };
}

// ---------- screenshot / photo OCR ----------
const OCR_PROMPT = `이 이미지는 화면 캡처, 사진, 문서 또는 그림입니다. 이미지 속 실제 내용을 노트로 옮기세요. markdown 필드에 Markdown으로 적으세요.
- 상태 표시줄(시간, 배터리, 신호), 내비게이션 버튼, 앱 메뉴/탭 이름, 광고, 좋아요·공유 같은 UI 요소는 제외하세요.
- 화면 폭 때문에 끊긴 줄은 문장 단위로 이어 붙여 문단으로 만드세요.
- 표는 반드시 Markdown 표(| 열 | 열 |, 둘째 줄 |---|---|)로 행과 열을 그대로 유지하세요.
- 수식은 LaTeX로 적고, 문장 안 수식은 $...$, 따로 있는 수식은 줄을 바꿔 $$ ... $$로 감싸세요.
- 제목은 #, 목록은 "- " 또는 "1. ", 체크 항목은 "- [ ] " / "- [x] "로 적으세요. 채팅 화면이면 "이름: 메시지" 형식으로 적으세요.
- 원문의 내용을 바꾸거나 요약·번역하지 마세요. 글자가 없으면 그림을 한 문장으로 설명하세요.
- title에는 내용을 대표하는 짧은 제목(30자 이내)을 넣으세요.`;

export async function ocrImage({ dataURL, settings, engine }) {
  const which = engine || (isNative && settings.ocrEngine !== 'claude' ? 'mlkit' : 'claude');
  if (which === 'mlkit') {
    if (!isNative) throw new Error('기기 내 OCR은 Android 앱에서만 사용할 수 있습니다.');
    const { WarpsNative } = await native();
    const canvas = await canvasFromDataURL(dataURL, 2400);
    const r = await WarpsNative.ocrImage({ base64: b64Of(canvas, 'image/jpeg', 0.92) });
    const text = cleanOcr(r);
    return { engine: 'ML Kit (기기 내)', title: text.split('\n').find((l) => l.trim())?.slice(0, 30) || '캡처 텍스트', text, markdown: text.replace(/([\\`*_|#$])/g, '\\$1') };
  }
  const canvas = await canvasFromDataURL(dataURL, 1568);
  const j = await claudeJSON({ apiKey: settings.claudeKey, model: settings.claudeModel, imageB64: b64Of(canvas, 'image/jpeg', 0.9), mediaType: 'image/jpeg', prompt: OCR_PROMPT,
    schema: { type: 'object', properties: { title: { type: 'string' }, markdown: { type: 'string' } }, required: ['title', 'markdown'], additionalProperties: false } });
  return { engine: 'Claude', title: j.title, text: j.markdown, markdown: j.markdown };
}

// Local clean-up for ML Kit OCR output (no network):
// drops status-bar / nav-bar lines, re-joins lines broken by screen width, keeps lists.
export function cleanOcr(r) {
  const H = r.height || 1, W = r.width || 1;
  const lines = [];
  for (const b of r.blocks || []) for (const l of b.lines || []) lines.push({ text: l.text.trim(), box: l.box || [0, 0, 0, 0], block: b });
  const chrome = /^(\d{1,2}[:.]\d{2}(\s?(AM|PM|오전|오후))?|\d{1,3}\s?%|LTE|5G|4G|Wi-?Fi|[◀▶◁▷○□◯▢⬅➡]+|오전\s?\d{1,2}:\d{2}|오후\s?\d{1,2}:\d{2})$/i;
  const kept = lines.filter((l) => {
    const [, top, , bottom] = l.box;
    const inStatusBar = bottom < H * 0.045, inNavBar = top > H * 0.955;
    return l.text && !((inStatusBar || inNavBar) && (chrome.test(l.text) || l.text.length <= 6));
  });
  kept.sort((a, b) => a.box[1] - b.box[1] || a.box[0] - b.box[0]);
  const out = []; let prev = null;
  const listStart = /^([-•·▪●○*]|\d{1,3}[.)]|[①-⑳]|[가-하][.)])\s?/;
  for (const l of kept) {
    if (!prev) { out.push(l.text); prev = l; continue; }
    const h = Math.max(8, prev.box[3] - prev.box[1]);
    const gap = l.box[1] - prev.box[3];
    const prevEndsSentence = /[.!?。…:)"'”’]$|[다요죠까음함임됨]\.?$/.test(prev.text);
    const sameColumn = Math.abs(l.box[0] - prev.box[0]) < W * 0.06;
    const prevFull = (prev.box[2] - prev.box[0]) > W * 0.6;
    if (gap < h * 0.8 && sameColumn && prevFull && !prevEndsSentence && !listStart.test(l.text)) {
      // re-join a line wrapped by the screen width ("run-" + "ning" -> "running")
      const last = out[out.length - 1];
      out[out.length - 1] = /[A-Za-z]-$/.test(last) && /^[a-z]/.test(l.text) ? last.slice(0, -1) + l.text : `${last} ${l.text}`;
    } else {
      if (gap > h * 1.2) out.push('');
      out.push(l.text);
    }
    prev = { ...l, text: out[out.length - 1] };
  }
  return out.join('\n').replace(/\n{3,}/g, '\n\n').trim();
}

// KaTeX rendering (lazy, offline bundle)
let katexP = null;
export async function renderMath(el, tex, displayMode = false) {
  katexP ||= import('../vendor/katex.js').then((m) => {
    if (!document.querySelector('link[data-katex]')) { const l = document.createElement('link'); l.rel = 'stylesheet'; l.href = 'vendor/katex.min.css'; l.dataset.katex = '1'; document.head.append(l); }
    return m.katex;
  });
  const katex = await katexP;
  katex.render(tex, el, { throwOnError: false, displayMode, output: 'html', strict: 'ignore', trust: false });
}
