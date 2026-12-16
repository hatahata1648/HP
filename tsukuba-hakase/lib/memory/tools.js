// 会話中に Live API のモデルが呼ぶ記憶ツール
import { personMemoryText } from './context.js?v=20261216123108';

export const FUNCTION_DECLARATIONS = [
  {
    name: 'identify_person',
    description: '相手の名前が分かったときに呼ぶ。過去に会った人なら、覚えていることが返る。',
    behavior: 'BLOCKING', // 覚えていることが返るまで待ってから話す(知らないふりの返事を防ぐ)
    parameters: {
      type: 'OBJECT',
      properties: {
        name: { type: 'STRING', description: '相手の名前(相手が名乗ったとおり)' },
        hint: { type: 'STRING', description: '同名の人を区別する手がかり(所属、前に話したことなど)。任意' },
      },
      required: ['name'],
    },
  },
  {
    name: 'remember_fact',
    description: '相手について次回も覚えておきたい事実を1つ記録する。例: 「猫を2匹飼っている」',
    behavior: 'NON_BLOCKING', // 会話を止めずに裏で保存する
    parameters: {
      type: 'OBJECT',
      properties: { fact: { type: 'STRING' } },
      required: ['fact'],
    },
  },
];

// 考えてから話すモデル(gemini-3.8-live-extended-thinking)は待つ形(BLOCKING)の道具を受け付けないので、
// asyncOnly のときは identify_person も待たない形にする(待つ間はモデルが短い一言でつなぐ)。
export function functionDeclarations({ asyncOnly = false } = {}) {
  return asyncOnly ? FUNCTION_DECLARATIONS.map((d) => ({ ...d, behavior: 'NON_BLOCKING' })) : FUNCTION_DECLARATIONS;
}

export async function handleTool(store, sessionId, name, args = {}) {
  if (name === 'identify_person') return identifyPerson(store, sessionId, args.name, args.hint);
  if (name === 'remember_fact') return rememberFact(store, sessionId, args.fact);
  return { status: 'error', message: `unknown function ${name}` };
}

async function identifyPerson(store, sessionId, name, hint) {
  name = String(name || '').trim();
  if (!name) return { status: 'error', message: '名前が空です。もう一度尋ねてください。' };
  let matches = await store.findPeopleByName(name);
  if (hint && matches.length > 1) {
    const narrowed = matches.filter((p) => p.facts.some((f) => f.text.includes(hint) || hint.includes(f.text)));
    if (narrowed.length) matches = narrowed;
  }
  if (matches.length > 1) {
    return {
      status: 'ambiguous',
      message: '同じ名前の人が複数います。どの人か自然に確かめ、hint を付けてもう一度呼んでください。',
      candidates: matches.map((p) => ({ facts: p.facts.slice(0, 3).map((f) => f.text) })),
    };
  }
  if (matches.length === 1) {
    const person = matches[0];
    await store.attachPerson(sessionId, person.id);
    const memory = await personMemoryText(store, person, { excludeSessionId: sessionId });
    return { status: 'known', personId: person.id, memory,
      message: '前に会ったことのある人です。久しぶりの再会として、続きの話題に自然に触れてください。' };
  }
  const person = await store.createPerson(name);
  await store.attachPerson(sessionId, person.id);
  return { status: 'new', personId: person.id, message: '初めて会う人です。自己紹介して、相手のことを聞いてください。' };
}

async function rememberFact(store, sessionId, fact) {
  const { personId } = await store.getMeta(sessionId);
  if (!personId) return { status: 'error', message: 'まだ相手が分かりません。先に名前を聞いて identify_person を呼んでください。' };
  if (!String(fact || '').trim()) return { status: 'error', message: 'fact が空です。' };
  return { status: (await store.addFact(personId, fact, sessionId)) ? 'ok' : 'already_known' };
}

// sendToolResponse に渡す1件分。remember_fact の返事で博士が話し出さないよう SILENT にする。
// 考えてから話すモデル(asyncOnly)は scheduling を受け付けない(付けると接続が切れる)ので付けない。
export function toFunctionResponse(call, result, { asyncOnly = false } = {}) {
  const r = { id: call.id, name: call.name, response: result };
  if (call.name === 'remember_fact' && !asyncOnly) r.scheduling = 'SILENT';
  return r;
}
