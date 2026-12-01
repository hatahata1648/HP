// 記憶ストア。人物プロフィール・会話ログ・要約を保存する。
// 保存先は「置き場」(backend)で切り替える:
//   PCのサーバー:   new MemoryStore('data のフォルダ')      … JSON ファイル(fs-backend.js)
//   スマホだけで動かす: new MemoryStore(idbBackend())          … ブラウザの IndexedDB(idb-backend.js)
// どちらも同じ名前(キー)で保存する:
//
// <dataDir>/
//   people/<personId>.json               人物(名前、覚えた事実、続きの話題、会った会話)
//   sessions/<sessionId>/meta.json        会話の基本情報(誰と、いつ)
//   sessions/<sessionId>/transcript.json  発話ログ
//   sessions/<sessionId>/summary.json     会話後の要約
//   sessions/<sessionId>/summary.md       人が読む用の記録と要約
// このファイルは Node とブラウザの両方で読み込むので、node: のモジュールは使わない。

export const nowIso = () => new Date().toISOString();
const rid = (n = 5) => Array.from(crypto.getRandomValues(new Uint8Array(n)), (b) => b.toString(16).padStart(2, '0')).join('');

// 表記ゆれを吸収する(全角半角、空白、敬称)
export function normalizeName(s) {
  return String(s).normalize('NFKC').trim().toLowerCase()
    .replace(/\s+/g, '')
    .replace(/(さん|くん|君|ちゃん|様|さま|先生|氏)$/u, '');
}

export class MemoryStore {
  // backend: { get(key), put(key, value), list(prefix) → keys, del(key) }。文字列ならそのフォルダに JSON ファイルで保存する
  constructor(backend) {
    this.backend = backend;
  }

  async init() {
    if (typeof this.backend === 'string') {
      const { fsBackend } = await import('./fs-backend.js?v=20261201004527');
      this.root = this.backend;
      this.backend = await fsBackend(this.backend);
    }
    return this;
  }

  async read(key, fallback = null) { return (await this.backend.get(key)) ?? fallback; }
  write(key, value) { return this.backend.put(key, value); }

  // ---------- 人物 ----------
  getPerson(id) {
    if (!/^p_[0-9a-f]+$/.test(id || '')) return null;
    return this.read(`people/${id}.json`);
  }

  savePerson(p) { return this.write(`people/${p.id}.json`, p); }

  async listPeople() {
    const keys = (await this.backend.list('people/')).filter((k) => /^people\/p_[0-9a-f]+\.json$/.test(k)).sort();
    return (await Promise.all(keys.map((k) => this.read(k)))).filter(Boolean);
  }

  async findPeopleByName(name) {
    const key = normalizeName(name);
    return (await this.listPeople()).filter((p) => [p.name, ...p.aliases].some((n) => normalizeName(n) === key));
  }

  async createPerson(name) {
    const p = { id: `p_${rid()}`, name: name.trim(), aliases: [], facts: [], openThreads: [], faces: [],
      sessionIds: [], createdAt: nowIso(), lastSeenAt: null };
    await this.savePerson(p);
    return p;
  }

  // 事実を追加する。同じ内容が既にあれば追加せず false を返す。
  async addFact(personId, text, sessionId = null) {
    const p = await this.getPerson(personId);
    if (!p) throw new Error(`person not found: ${personId}`);
    const key = normalizeName(text);
    if (p.facts.some((f) => normalizeName(f.text) === key)) return false;
    p.facts.push({ text: text.trim(), sourceSession: sessionId, at: nowIso() });
    await this.savePerson(p);
    return true;
  }

  // ---------- 会話 ----------
  // 会話ごとのファイルの名前(キー)。id は s_ で始まる英数字だけ
  sessionKey(id, file) {
    if (!/^s_[0-9a-zA-Z-]+$/.test(id || '')) throw new Error(`bad session id: ${id}`);
    return `sessions/${id}/${file}`;
  }

  async startSession(personId = null) {
    const id = `s_${nowIso().replace(/[:.]/g, '-')}-${rid(3)}`;
    await this.write(this.sessionKey(id, 'meta.json'), { id, personId: null, startedAt: nowIso(), endedAt: null });
    if (personId) await this.attachPerson(id, personId);
    return id;
  }

  getMeta(id) { return this.read(this.sessionKey(id, 'meta.json')); }

  async updateMeta(id, patch) {
    const meta = { ...(await this.getMeta(id)), ...patch };
    await this.write(this.sessionKey(id, 'meta.json'), meta);
    return meta;
  }

  // 会話の途中で相手が分かったとき、会話と人物を結びつける
  async attachPerson(sessionId, personId) {
    const p = await this.getPerson(personId);
    if (!p) throw new Error(`person not found: ${personId}`);
    await this.updateMeta(sessionId, { personId });
    if (!p.sessionIds.includes(sessionId)) p.sessionIds.push(sessionId);
    p.lastSeenAt = nowIso();
    await this.savePerson(p);
  }

  saveTranscript(id, turns) { return this.write(this.sessionKey(id, 'transcript.json'), turns); }
  readTranscript(id) { return this.read(this.sessionKey(id, 'transcript.json'), []); }

  async saveSummary(id, summary, markdown) {
    await this.write(this.sessionKey(id, 'summary.json'), summary);
    await this.write(this.sessionKey(id, 'summary.md'), markdown); // 文字列はそのまま(人が読むファイル)
  }

  getSummary(id) { return this.read(this.sessionKey(id, 'summary.json')); }

  // ---------- 記録ページ用 ----------
  // 会話の一覧(新しい順)。要約がまだない会話も含める。
  async listSessions(limit = 100) {
    const ids = [...new Set((await this.backend.list('sessions/')).map((k) => k.split('/')[1]).filter((d) => /^s_/.test(d || '')))]
      .sort().reverse().slice(0, limit);
    const people = new Map((await this.listPeople()).map((p) => [p.id, p.name]));
    const out = [];
    for (const id of ids) {
      const meta = await this.getMeta(id).catch(() => null);
      if (!meta) continue;
      const summary = await this.getSummary(id).catch(() => null);
      const turns = await this.readTranscript(id).catch(() => []);
      out.push({ id, personId: meta.personId || null, personName: people.get(meta.personId) || null,
        startedAt: meta.startedAt, endedAt: meta.endedAt, turns: turns.length,
        summary: summary?.summary || null, mood: summary?.mood || null, topics: summary?.topics || [] });
    }
    return out;
  }

  async getSession(id) {
    const meta = await this.getMeta(id);
    if (!meta) return null;
    const person = meta.personId ? await this.getPerson(meta.personId) : null;
    return { meta, personName: person?.name || null, summary: await this.getSummary(id), transcript: await this.readTranscript(id) };
  }

  // 人物を忘れる。withSessions なら、その人との会話記録も消す。
  async deletePerson(id, { withSessions = false } = {}) {
    const p = await this.getPerson(id);
    if (!p) return false;
    for (const sid of p.sessionIds) {
      if (withSessions) await this.deleteSession(sid);
      else await this.updateMeta(sid, { personId: null }).catch(() => {});
    }
    await this.backend.del(`people/${id}.json`);
    return true;
  }

  async deleteSession(id) {
    for (const k of await this.backend.list(`sessions/${id}/`)) await this.backend.del(k);
  }

  // 博士の前提知識(進路・進学・教育など)。[{ id, title, text, updatedAt }]
  // まだ一度も保存していない端末では、同梱の初期知識(defaultKnowledge)を使う。空で保存したら空のまま。
  async getKnowledge() {
    const saved = await this.read('knowledge/items.json');
    if (saved) return saved;
    try { return (await this.defaultKnowledge?.()) || []; } catch { return []; }
  }
  async saveKnowledge(items) { await this.backend.put('knowledge/items.json', items); return items; }

  // 全部の記録を1つのものにまとめる / 戻す(スマホの記録の書き出し・読み込み用)
  async exportAll() {
    const out = {};
    for (const prefix of ['people/', 'sessions/', 'knowledge/']) for (const k of await this.backend.list(prefix)) out[k] = await this.backend.get(k);
    return { app: 'tsukuba-hakase', version: 1, exportedAt: nowIso(), files: out };
  }

  async importAll(dump) {
    if (dump?.app !== 'tsukuba-hakase' || typeof dump.files !== 'object') throw new Error('つくば博士の記録ではありません');
    let n = 0;
    for (const [k, v] of Object.entries(dump.files)) {
      if (!/^(knowledge\/items\.json|people\/p_[0-9a-f]+\.json|sessions\/s_[0-9a-zA-Z-]+\/(meta|transcript|summary)\.(json|md))$/.test(k)) continue;
      await this.backend.put(k, v);
      n++;
    }
    return n;
  }

  // 名前の訂正、覚えたこと・続きの話題の削除、顔の削除
  async editPerson(id, { name, removeFact, removeThread, forgetFaces } = {}) {
    const p = await this.getPerson(id);
    if (!p) return null;
    if (typeof name === 'string' && name.trim() && name.trim() !== p.name) {
      if (!p.aliases.includes(p.name)) p.aliases.push(p.name);
      p.name = name.trim();
    }
    if (Number.isInteger(removeFact)) p.facts.splice(removeFact, 1);
    if (Number.isInteger(removeThread)) p.openThreads.splice(removeThread, 1);
    if (forgetFaces) p.faces = [];
    await this.savePerson(p);
    return p;
  }

  // 新しい順に、要約のある会話を limit 件
  async recentSummaries(personId, limit = 3, excludeSessionId = null) {
    const p = await this.getPerson(personId);
    const out = [];
    for (const sid of [...(p?.sessionIds || [])].reverse()) {
      if (sid === excludeSessionId) continue;
      const s = await this.getSummary(sid);
      if (s && !s.error) out.push({ sessionId: sid, ...s }); // 要約に失敗した会話は使わない
      if (out.length >= limit) break;
    }
    return out;
  }
}
