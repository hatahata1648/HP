// スマホだけで動かすときの設定(APIキー・声など)。このスマホの中にだけ保存する。
import { DEFAULT_API_KEY } from './config.js?v=20261217203328';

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

// 話し方(使うモデル)。v1.10 から Gemini Live 1 が既定(速くて返事の中身もよい)。
// 前の版で保存した 'think' / 'fast' は使わず、Live 1 にそろえる(値の名前を変えたのはそのため)
export const BRAINS = [
  ['live1', 'Live 1(はやくて、かしこい・おすすめ)'],
  ['think38', '3.8 考えてから話す(返事まで数秒)'],
  ['fast38', '3.8 すぐ話す(前のモデル)'],
];
const BRAIN_MODELS = { live1: 'gemini-live-1', think38: 'gemini-3.8-live-extended-thinking', fast38: 'gemini-3.8-live' };

export const DEFAULTS = { apiKey: DEFAULT_API_KEY || '', voice: 'Achird', tatomaruVoice: 'Achernar', look: 'tatomaru', brain: 'live1', summaryModel: 'gemini-3.5-flash-lite', timeZone: 'Asia/Tokyo' };

// liveModel は保存せず brain から決める(前の版で保存された liveModel は使わない)
export function getSettings() {
  let saved = {};
  try { saved = JSON.parse(localStorage.getItem(KEY) || '{}'); } catch {}
  const s = { ...DEFAULTS, ...saved };
  s.liveModel = BRAIN_MODELS[s.brain] || BRAIN_MODELS.live1;
  return s;
}

export function saveSettings(patch) {
  const next = { ...getSettings(), ...patch };
  const { liveModel, ...toSave } = next;
  localStorage.setItem(KEY, JSON.stringify(toSave));
  next.liveModel = BRAIN_MODELS[next.brain] || BRAIN_MODELS.live1;
  return next;
}

// 今の見た目で使う声(博士は voice、たとまるは tatomaruVoice)
export function voiceFor(s = getSettings()) { return s.look === 'hakase' ? s.voice : s.tatomaruVoice; }
