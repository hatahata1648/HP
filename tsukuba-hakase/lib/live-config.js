// Live API への接続設定と、会話を始めるときの返事を作る。
// PCのサーバー(server.js)と、スマホだけで動かすとき(public/local-backend.js)の両方で使う。
import { personaFor, JAPANESE_ONLY, voiceForLook, TIME_ZONE, nowContext, openingCue } from './persona.js?v=20261217203328';

// Gemini Live 1(v1.10、大内さんの希望)。3.8 Live と同じつなぎ方・同じ定価で、返事が速く中身もよい。
// 考える深さは既定(minimal)のまま: low 以上にすると待つ形(BLOCKING)の道具が使えず、返事が数秒遅れる。
// ほかのモデルは設定の「話し方」/ 環境変数 LIVE_MODEL で選べる
export const DEFAULT_LIVE_MODEL = 'gemini-live-1';
export const isThinkingModel = (model) => /extended-thinking/.test(String(model || ''));
// gemini-3.8-live-extended-thinking の考える深さ。low でも返事まで6〜9秒かかるので、いちばん浅い low にする
export const THINKING_LEVEL = 'low';

// personId は顔認識などで相手が先に分かっている場合だけ渡す(名乗った名前は identify_person が見分ける)。
// resumeHandle は接続の寿命(約10分)や回線の切断で切れた会話をつなぎ直すときの再開用ハンドル。
// faceStatus: 'match'(顔で本人と分かった)/ 'maybe'(たぶん本人。博士が最初に確かめる)
// look: 'tatomaru'(たとまる)/ 'hakase'(つくば博士)。人柄と、voice を渡さないときの声が変わる
export async function liveConfig(memory, { personId = null, resumeHandle = null, faceStatus = 'match', look, voice, timeZone = TIME_ZONE, model = DEFAULT_LIVE_MODEL } = {}) {
  voice ||= voiceForLook(look);
  const thinking = isThinkingModel(model);
  return {
    responseModalities: ['AUDIO'],
    ...(thinking ? { thinkingConfig: { thinkingLevel: THINKING_LEVEL } } : {}),
    ...(await memory.liveConfigPatch(personaFor(look) + JAPANESE_ONLY + nowContext(new Date(), timeZone), personId, { faceStatus, asyncTools: thinking })), // systemInstruction(人格+今の日時+記憶の指示)と tools
    speechConfig: { voiceConfig: { prebuiltVoiceConfig: { voiceName: voice } }, languageCode: 'ja-JP' }, // 日本語以外で話さない
    // 話し終わりの見きわめ。食い気味にならないよう、1.2秒黙るまで「話し終わった」とみなさない(大内さんの希望で 0.6秒 → 1.2秒、感度も低めに)
    realtimeInputConfig: { automaticActivityDetection: { endOfSpeechSensitivity: 'END_SENSITIVITY_LOW', silenceDurationMs: 1200, prefixPaddingMs: 300 } },
    inputAudioTranscription: {},
    outputAudioTranscription: {},
    // 圧縮なしだと音声の会話は15分が上限。古い部分を圧縮して、会話の長さを無制限にする
    contextWindowCompression: { slidingWindow: {} },
    // 接続が切れても同じ会話を続けられるよう、再開用ハンドルを受け取る
    sessionResumption: resumeHandle ? { handle: resumeHandle } : {},
  };
}

// 会話を始める・つなぎ直すときの返事。token はブラウザが Live API につなぐときの鍵
// (サーバーなら使い捨てトークン、スマホだけで動かすときは本人のAPIキー)。
//   新しい会話: sessionId なし。顔で相手が分かっていれば personId と faceStatus を渡す。
//   つなぎ直し: 前の sessionId と resumeHandle を渡す(記憶の会話IDはそのまま)。
// makeToken(config) は接続の鍵を返す関数。
export async function createSession(memory, { personId = null, faceStatus = 'match', sessionId = null, resumeHandle = null, look } = {},
  { model = DEFAULT_LIVE_MODEL, voice, timeZone, makeToken }) {
  const resuming = Boolean(sessionId);
  const config = await liveConfig(memory, { personId: personId || null, resumeHandle: resumeHandle || null, faceStatus, look, voice, timeZone, model });
  const token = await makeToken(config);
  // 鍵が取れてから会話IDを作る(失敗した試みが空の記録として残らないように)。
  // 'maybe' のときは本人確認が済むまで会話に人物を結びつけない(博士が確かめて identify_person を呼ぶ)
  if (!resuming) sessionId = await memory.startSession(faceStatus === 'match' ? personId || null : null);
  const name = await memory.personName(personId);
  return { token, model, asyncTools: isThinkingModel(model), config, sessionId, personName: faceStatus === 'match' ? name : null,
    openingCue: resuming ? null : openingCue({ faceStatus: personId ? faceStatus : null, name }) };
}
