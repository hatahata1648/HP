// スマホだけで動かすときの「サーバーの代わり」。server.js と同じ /api/... を、スマホの中で処理する。
// - 記憶と会話の記録はこのスマホの IndexedDB に保存する(memory/ のコードをそのまま使う)
// - Live API には、設定画面で入れた本人のAPIキーで直接つなぐ(キーはこのスマホの中にだけある)
import { GoogleGenAI } from './vendor/genai.js?v=20261216123108';
import { MemoryStore } from './lib/memory/store.js?v=20261216123108';
import { idbBackend } from './lib/memory/idb-backend.js?v=20261216123108';
import { createMemoryCore } from './lib/memory/core.js?v=20261216123108';
import { createSession } from './lib/live-config.js?v=20261216123108';
import { getSettings, voiceFor } from './settings.js?v=20261216123108';

let ready = null, keyChecked = null;

function init() {
  ready ??= (async () => {
    const settings = getSettings();
    const ai = new GoogleGenAI({ apiKey: settings.apiKey, httpOptions: { apiVersion: 'v1alpha' } });
    const store = await new MemoryStore(idbBackend()).init();
    navigator.storage?.persist?.().catch(() => {}); // スマホの空き容量が減っても記録を消されないように頼む
    const memory = await createMemoryCore({ store, ai, summaryModel: settings.summaryModel,
      // 同梱の初期知識(npm run build:app が knowledge/ から取り込む)。知識ページで保存するまで使う
      defaultKnowledge: async () => { const r = await fetch('knowledge-default.json', { cache: 'no-cache' }); if (!r.ok) throw new Error('no default knowledge'); return r.json(); } });
    return { settings, ai, memory };
  })();
  return ready;
}

// APIキーが使えるかを、会話を始める前に一度だけ確かめる(間違いを「困った顔」で知らせるため)
async function checkKey(ai, settings) {
  if (!settings.apiKey) { const e = new Error('APIキーが設定されていません'); e.kind = 'nokey'; throw e; }
  keyChecked ??= ai.models.list({ config: { pageSize: 1 } }).then(() => true).catch((err) => { keyChecked = null; throw err; });
  return keyChecked;
}

function errorKind(err) {
  if (err.kind) return err.kind;
  const msg = String(err.message || err);
  return /API key|API_KEY|permission|PERMISSION_DENIED|401|403/i.test(msg) ? 'auth' : /quota|RESOURCE_EXHAUSTED|429/i.test(msg) ? 'quota' : 'server';
}

export async function localApi(method, pathname, params, body) {
  try {
    const { settings, ai, memory } = await init();
    if (pathname === '/api/health') return { status: 200, body: { ok: true, model: settings.liveModel, voice: voiceFor(settings), standalone: true } };
    if (pathname === '/api/session' && method === 'POST') {
      await checkKey(ai, settings);
      return { status: 200, body: await createSession(memory, body, {
        model: settings.liveModel, voice: voiceFor({ ...settings, look: body?.look || settings.look }), timeZone: settings.timeZone,
        makeToken: async () => settings.apiKey,
      }) };
    }
    const r = await memory.route(method, pathname, params, body);
    return r || { status: 404, body: { error: 'not found' } };
  } catch (err) {
    console.error(err);
    return { status: 500, body: { error: String(err.message || err), kind: errorKind(err) } };
  }
}
