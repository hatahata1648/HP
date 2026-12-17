// つくば博士の記憶の中身(Node とブラウザの両方で動く)。
//   PCのサーバー:          index.js の createMemory がこれを使い、HTTP の入口をつける
//   スマホだけで動かすとき: public/local-backend.js がこれを直接呼ぶ
//
//   const memory = await createMemoryCore({ store, summarize });
//   await memory.route('GET', '/api/memory/people', searchParams, body) → { status, body } か null
import { MemoryStore } from './store.js?v=20261217203328';
import { MEMORY_INSTRUCTION, ASYNC_MEMORY_INSTRUCTION, personMemoryText } from './context.js?v=20261217203328';
import { FUNCTION_DECLARATIONS, functionDeclarations, handleTool, toFunctionResponse } from './tools.js?v=20261217203328';
import { finalizeSession, geminiSummarizer } from './summarizer.js?v=20261217203328';
import { matchFace, enrollFace } from './faces.js?v=20261217203328';

export { FUNCTION_DECLARATIONS, toFunctionResponse, MemoryStore };

// store: MemoryStore(init 済み)。summarize がなければ ai と summaryModel で Gemini に要約させる
// defaultKnowledge: 初期知識を返す関数(知識ページの書き出しと同じ形の JSON を読む)。端末にまだ知識が保存されていないときだけ使う。
export async function createMemoryCore({ store, ai, summaryModel = 'gemini-3.5-flash-lite', summarize, defaultKnowledge }) {
  if (defaultKnowledge) {
    let cache = null;
    store.defaultKnowledge = () => (cache ??= Promise.resolve(defaultKnowledge()).then(knowledgeFromDump).catch((err) => { cache = null; throw err; }));
  }
  const summarizeFn = summarize || geminiSummarizer(ai, summaryModel);

  // 記録ページ用
  // GET    /api/memory/people            覚えている人の一覧
  // GET    /api/memory/people/<id>       その人の詳細と会話の一覧
  // POST   /api/memory/people/<id>       {name?, removeFact?, removeThread?, forgetFaces?} 訂正・一部を忘れる
  // DELETE /api/memory/people/<id>[?withSessions=1]  その人を忘れる
  // GET    /api/memory/sessions          会話の一覧(新しい順、要約つき)
  // GET    /api/memory/sessions/<id>     会話の記録と要約
  // GET    /api/memory/export            全部の記録(書き出し用)
  // POST   /api/memory/import            書き出した記録を読み込む
  // GET    /api/memory/knowledge         博士の前提知識の一覧
  // POST   /api/memory/knowledge         {items:[{id?,title,text}]} 前提知識をまるごと保存
  async function records(method, pathname, params, body) {
    const [, , , kind, id] = pathname.split('/'); // '', 'api', 'memory', kind, id
    const ok = (b) => ({ status: 200, body: b });
    const notFound = { status: 404, body: { error: 'not found' } };
    if (kind === 'people' && !id && method === 'GET') {
      const people = await store.listPeople();
      return ok(people.map(({ id, name, facts, openThreads, sessionIds, lastSeenAt, faces = [] }) =>
        ({ id, name, facts: facts.map((f) => f.text), openThreads, sessions: sessionIds.length, lastSeenAt, faces: faces.length })));
    }
    if (kind === 'people' && id) {
      if (method === 'GET') {
        const p = await store.getPerson(id);
        if (!p) return notFound;
        const sessions = (await store.listSessions(1000)).filter((s) => s.personId === id);
        const { faces = [], ...rest } = p;
        return ok({ ...rest, faces: faces.length, sessions });
      }
      if (method === 'POST') {
        const p = await store.editPerson(id, body || {});
        return p ? ok({ ok: true, name: p.name }) : notFound;
      }
      if (method === 'DELETE') {
        return (await store.deletePerson(id, { withSessions: params?.get('withSessions') === '1' })) ? ok({ ok: true }) : notFound;
      }
    }
    if (kind === 'sessions' && method === 'GET') {
      if (!id) return ok(await store.listSessions(Number(params?.get('limit')) || 100));
      const s = await store.getSession(id);
      return s ? ok(s) : notFound;
    }
    if (kind === 'knowledge' && !id) {
      if (method === 'GET') return ok(await store.getKnowledge());
      if (method === 'POST') {
        const r = cleanKnowledge(body?.items);
        if (r.error) return { status: 400, body: { error: r.error } };
        return ok({ ok: true, items: await store.saveKnowledge(r.items) });
      }
    }
    if (kind === 'export' && method === 'GET') return ok(await store.exportAll());
    if (kind === 'import' && method === 'POST') return ok({ ok: true, files: await store.importAll(body) });
    return { status: 405, body: { error: 'method not allowed' } };
  }

  const memory = {
    store,

    // 会話の始まり。personId は顔認識などで相手が先に分かっているときだけ渡す。
    startSession: (personId = null) => store.startSession(personId),

    // liveConfig に足す tools と systemInstruction。相手が分かっていれば記憶を最初から入れる。
    // faceStatus: 'match'(顔で本人と分かった)/ 'maybe'(たぶん本人。最初に確かめる)
    // asyncTools: 考えてから話すモデル用(道具をすべて待たない形にし、そのための話し方を足す)
    async liveConfigPatch(persona, personId = null, { faceStatus = 'match', asyncTools = false } = {}) {
      let text = persona + MEMORY_INSTRUCTION + (asyncTools ? ASYNC_MEMORY_INSTRUCTION : '') + knowledgeText(await store.getKnowledge());
      const person = personId ? await store.getPerson(personId) : null;
      if (person && faceStatus === 'maybe') {
        text += `\n# 今の相手\n顔が${person.name}さんに似ていますが、確かではありません。最初に「${person.name}さんですよね?」と確かめ、そうなら identify_person を呼んでください。違えば名前を尋ねてください。\n`;
      } else if (person) {
        text += `\n# 今の相手(顔で分かりました。名前は聞かず、名前で呼びかけてください)\n${await personMemoryText(store, person)}\n`;
      }
      return { systemInstruction: text, tools: [{ functionDeclarations: functionDeclarations({ asyncOnly: asyncTools }) }] };
    },

    // 顔の照合。{ status: 'match' | 'maybe' | 'unknown', personId?, name?, distance }
    matchFace: (descriptor) => matchFace(store, descriptor),

    // 会話の途中で顔から相手が分かったとき。identify_person と同じ形の結果と、モデルに送る短い文を返す。
    async faceIdentified(sessionId, personId) {
      const person = await store.getPerson(personId);
      if (!person) throw new Error(`person not found: ${personId}`);
      await store.attachPerson(sessionId, personId);
      const memory = await personMemoryText(store, person, { excludeSessionId: sessionId });
      return { status: 'known', personId, memory,
        text: `(目の前の人は顔から${person.name}さんだと分かりました。名前は聞き直さず、自然に話を続けてください。覚えていること:\n${memory})` };
    },

    // 今の会話の相手に顔を登録する(identify_person で名前が分かったあとに呼ぶ)
    async enrollFace(sessionId, descriptor) {
      const { personId } = await store.getMeta(sessionId);
      if (!personId) return { status: 'error', message: 'まだ相手が分かっていません' };
      return { status: 'ok', personId, faces: await enrollFace(store, personId, descriptor) };
    },

    // 名前が分かっていれば、その人(顔で始めた会話の相手)の名前を返す
    async personName(personId) { return personId ? (await store.getPerson(personId))?.name || null : null; },

    handleTool: (sessionId, name, args) => handleTool(store, sessionId, name, args),

    endSession: (sessionId, convo) => finalizeSession(store, sessionId, convo, summarizeFn),

    isRecordsPath: (pathname) => /^\/api\/memory\/(people|sessions|export|import|knowledge)(\/|$)/.test(pathname),

    // /api/memory/ の入口を、通信の方法に関係なく処理する。該当しなければ null
    // POST /api/memory/tool  {sessionId, call:{id,name,args}} → {functionResponse}(そのまま sendToolResponse に渡せる)
    // POST /api/memory/end   {sessionId, conversation} → 要約
    // POST /api/memory/face/match  {descriptor}           → 顔の照合結果
    // POST /api/memory/face        {sessionId, personId}  → 会話途中で顔から分かったとき。text を sendClientContent で送る
    // POST /api/memory/face/enroll {sessionId, descriptor} → 今の相手に顔を登録
    async route(method, pathname, params, body) {
      if (!pathname.startsWith('/api/memory/')) return null;
      if (memory.isRecordsPath(pathname)) return records(method, pathname, params, body);
      if (method !== 'POST') return null;
      const ok = (b) => ({ status: 200, body: b });
      body ||= {};
      if (pathname === '/api/memory/tool') {
        const { call = {} } = body;
        const result = await memory.handleTool(body.sessionId, call.name, call.args);
        return ok({ functionResponse: toFunctionResponse(call, result, { asyncOnly: Boolean(body.asyncTools) }) });
      }
      if (pathname === '/api/memory/face/match') return ok(await memory.matchFace(body.descriptor));
      if (pathname === '/api/memory/face') return ok(await memory.faceIdentified(body.sessionId, body.personId));
      if (pathname === '/api/memory/face/enroll') return ok(await memory.enrollFace(body.sessionId, body.descriptor));
      if (pathname === '/api/memory/end') return ok({ summary: await memory.endSession(body.sessionId, body.conversation || {}) });
      return null;
    },
  };
  return memory;
}

// 前提知識は全部で2万字まで(会話の指示に毎回入るので、長すぎると反応が遅くなる)
export const KNOWLEDGE_LIMIT = 20000;

export function cleanKnowledge(items) {
  if (!Array.isArray(items)) return { error: 'items がありません' };
  const out = [];
  for (const it of items) {
    const title = String(it?.title ?? '').trim().slice(0, 100);
    const text = String(it?.text ?? '').trim();
    if (!title && !text) continue;
    const id = /^k_[0-9a-z]+$/.test(it?.id) ? it.id : `k_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
    out.push({ id, title, text, updatedAt: it?.updatedAt || new Date().toISOString() });
  }
  const total = out.reduce((n, k) => n + k.title.length + k.text.length, 0);
  if (total > KNOWLEDGE_LIMIT) return { error: `全部で${KNOWLEDGE_LIMIT}字までです(いま${total}字)` };
  return { items: out };
}

export function knowledgeText(items) {
  if (!items?.length) return '';
  const body = items.map((k) => (k.title ? `## ${k.title}\n${k.text}` : k.text)).join('\n\n');
  return `\n# 博士の前提知識(進路・進学・教育など)\n` +
    `以下は先生方が登録した、博士が知っておくべきことです。話題に関係するときだけ、自分の知識として自然に使ってください。` +
    `読み上げたり「登録されている」と言ったりはしません。ここに無いことや自信のないことは、決めつけずに先生や学校に確かめるよう勧めてください。\n\n${body}\n`;
}

// 知識の書き出しファイル({ files: { 'knowledge/items.json': [...] } })または配列から、知識の一覧を作る
export function knowledgeFromDump(dump) {
  const items = Array.isArray(dump) ? dump : dump?.files?.['knowledge/items.json'];
  if (!Array.isArray(items)) return [];
  return items.map((k, i) => ({ id: /^k_[0-9a-z]+$/.test(k?.id) ? k.id : `k_d${String(i + 1).padStart(2, '0')}`,
    title: String(k?.title ?? '').trim(), text: String(k?.text ?? '').trim(), updatedAt: k?.updatedAt || dump?.exportedAt || null }))
    .filter((k) => k.title || k.text);
}
