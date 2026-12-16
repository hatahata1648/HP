// スマホだけで動かすときの設定(APIキー・声など)。このスマホの中にだけ保存する。
import { DEFAULT_API_KEY } from './config.js?v=20261216113622';

const KEY = 'hakase.settings';

// たとまるの声(かわいい声)
export const CUTE_VOICES = [
  ['Achernar', 'やわらかい声(おすすめ)'],
  ['Leda', 'かわいい若い声'],
  ['Puck', '元気な声'],
  ['Zephyr', '明るい声'],
];

// 博士の声
export const VOICES = [
  ['Achird', 'やさしい男性の声(おすすめ)'],
  ['Algieba', 'なめらかな声'],
  ['Umbriel', 'おおらかな声'],
  ['Charon', '落ち着いた説明調の声'],
];

// 会話画面の見た目: たとまる(3Dのキャラクター動画)か、博士の顔(眉・ひげ・眼鏡)
export const LOOKS = [
  ['tatomaru', 'たとまる(3Dのキャラクター)'],
  ['hakase', '博士の顔(眉・ひげ・眼鏡)'],
];

export const DEFAULTS = { apiKey: DEFAULT_API_KEY || '', voice: 'Achird', tatomaruVoice: 'Achernar', look: 'tatomaru', liveModel: 'gemini-3.8-live', summaryModel: 'gemini-3.5-flash-lite', timeZone: 'Asia/Tokyo' };

export function getSettings() {
  try { return { ...DEFAULTS, ...JSON.parse(localStorage.getItem(KEY) || '{}') }; } catch { return { ...DEFAULTS }; }
}

export function saveSettings(patch) {
  const next = { ...getSettings(), ...patch };
  localStorage.setItem(KEY, JSON.stringify(next));
  return next;
}

// 今の見た目で使う声(博士は voice、たとまるは tatomaruVoice)
export function voiceFor(s = getSettings()) { return s.look === 'hakase' ? s.voice : s.tatomaruVoice; }
