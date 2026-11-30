// 会話が終わったあとに要約し、人物の記憶を更新する
import { normalizeName, nowIso } from './store.js?v=20261130063722';

export const SUMMARY_SCHEMA = {
  type: 'object',
  properties: {
    summary: { type: 'string', description: '会話の要約(日本語、3文以内)' },
    topics: { type: 'array', items: { type: 'string' }, description: '話した話題' },
    newFacts: { type: 'array', items: { type: 'string' }, description: '相手について新しく分かった、次回も役立つ事実。推測は書かない' },
    openThreads: { type: 'array', items: { type: 'string' }, description: '次回の続きにしたい話題や聞きたいこと' },
    resolvedThreads: { type: 'array', items: { type: 'string' }, description: '以前の続きの話題のうち今回話し終えたもの(一覧からそのまま書き写す)' },
    mood: { type: 'string', description: '相手の様子を一言' },
  },
  required: ['summary', 'topics', 'newFacts', 'openThreads', 'resolvedThreads', 'mood'],
};

export function formatTranscript(turns, personName) {
  const label = { user: personName || '相手', hakase: 'つくば博士' };
  return turns.filter((t) => label[t.speaker]).map((t) => `${label[t.speaker]}: ${t.text}`).join('\n');
}

// Gemini のテキストモデルで要約する(Live API とは別の通常の呼び出し)
export function geminiSummarizer(ai, model) {
  return async (transcript, previousThreads) => {
    const prompt = `以下は「つくば博士」と相手の会話ログです。次回この人と会ったときに会話を続けられるよう整理してください。

以前の続きの話題:
${previousThreads.map((t) => `- ${t}`).join('\n') || '(なし)'}

会話ログ:
${transcript}`;
    const res = await ai.models.generateContent({
      model,
      contents: prompt,
      config: { responseMimeType: 'application/json', responseJsonSchema: SUMMARY_SCHEMA },
    });
    return JSON.parse(res.text);
  };
}

export function renderMarkdown(meta, personName, s, turns) {
  const list = (xs) => (xs?.length ? xs.map((x) => `- ${x}`) : ['- (なし)']).join('\n');
  const log = turns
    .filter((t) => t.speaker === 'user' || t.speaker === 'hakase')
    .map((t) => `- **${t.speaker === 'hakase' ? 'つくば博士' : personName || '相手'}**: ${t.text}`).join('\n');
  return `# 会話記録 ${meta.id}

- 相手: ${personName || '不明'}
- 開始: ${meta.startedAt}
- 終了: ${meta.endedAt}

## 要約
${s.summary}

相手の様子: ${s.mood}

## 話題
${list(s.topics)}

## 新しく覚えたこと
${list(s.newFacts)}

## 次回の続き
${list(s.openThreads)}

## 会話ログ
${log}
`;
}

// 会話終了処理: ログを保存し、要約を作り、人物の事実と続きの話題を更新する
export async function finalizeSession(store, sessionId, convo, summarize) {
  const turns = (convo.turns || []).filter((t) => t && t.text && (t.speaker === 'user' || t.speaker === 'hakase'));
  await store.saveTranscript(sessionId, turns);
  const meta = await store.updateMeta(sessionId, {
    startedAt: convo.startedAt || undefined, endedAt: convo.endedAt || nowIso(), model: convo.model,
  });
  if (!turns.some((t) => t.speaker === 'user')) return null; // 相手が何も話していなければ要約しない

  let person = meta.personId ? await store.getPerson(meta.personId) : null;
  let summary;
  try {
    summary = await summarize(formatTranscript(turns, person?.name), person?.openThreads || []);
  } catch (err) {
    // 要約に失敗しても会話ログは残す。人が読む記録も、要約なしで作っておく
    console.error('要約できませんでした:', err.message || err);
    const failed = { summary: '(要約できませんでした)', topics: [], newFacts: [], openThreads: [], resolvedThreads: [], mood: '', error: String(err.message || err) };
    await store.updateMeta(sessionId, { summaryError: failed.error });
    await store.saveSummary(sessionId, failed, renderMarkdown(meta, person?.name, failed, turns));
    return null;
  }
  await store.saveSummary(sessionId, summary, renderMarkdown(meta, person?.name, summary, turns));
  if (!person) return summary;

  for (const f of summary.newFacts || []) await store.addFact(person.id, f, sessionId);
  person = await store.getPerson(person.id);
  const resolved = new Set((summary.resolvedThreads || []).map(normalizeName));
  const merged = [];
  for (const t of [...person.openThreads.filter((t) => !resolved.has(normalizeName(t))), ...(summary.openThreads || [])]) {
    if (!merged.some((m) => normalizeName(m) === normalizeName(t))) merged.push(t);
  }
  person.openThreads = merged.slice(-8); // 多すぎると会話が不自然になるので最新8件まで
  await store.savePerson(person);
  return summary;
}
