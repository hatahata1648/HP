// 相手について覚えていることを文章にする。Live API への指示文やツールの返事に使う。

export const MEMORY_INSTRUCTION = `
# 相手を覚えること
- 相手の名前が分からないときは、最初に自然に名前を尋ね、分かったら identify_person を呼ぶ。
- identify_person の返事に覚えていることがあれば、久しぶりの再会として、続きの話題に自然に触れる。記録を読み上げるような言い方はしない。
- 同じ名前の人が複数いると返ってきたら、「前に〇〇の話をした△△さん?」のように確かめ、hint を付けてもう一度呼ぶ。
- 相手が自分のこと(好み、予定、家族、仕事、悩みなど)を話したら、remember_fact で1件ずつ覚える。
- 覚えていないことを覚えているふりはしない。
- 名前を聞いたら、identify_person の結果が届くまでは初対面とも再会とも決めつけず「よろしくね」くらいの短い一言にとどめる。結果が届いてから、覚えていることに触れる。
- remember_fact を呼んだときも、相手の話にはいつもどおり返事をする。「覚えたよ」「覚えておくね」とは言わない。
`;

// 考えてから話すモデル用の追記(道具の結果を待たずに話しはじめるため)
export const ASYNC_MEMORY_INSTRUCTION = `- 考えている間のつなぎの一言は短く(1文まで)。同じことを、あとの返事でくり返さない。
`;

export async function personMemoryText(store, person, { excludeSessionId = null, maxFacts = 30 } = {}) {
  const pastSessions = person.sessionIds.filter((s) => s !== excludeSessionId).length;
  const lines = [`相手: ${person.name}さん(これまでに${pastSessions}回会話)`];
  if (person.lastSeenAt) lines.push(`前回会った日時: ${person.lastSeenAt}`);
  if (person.facts.length) {
    lines.push('覚えていること:');
    for (const f of person.facts.slice(-maxFacts)) lines.push(`- ${f.text}`);
  }
  const summaries = await store.recentSummaries(person.id, 3, excludeSessionId);
  if (summaries.length) {
    lines.push('最近の会話(古い順):');
    for (const s of summaries.reverse()) lines.push(`- ${s.sessionId.slice(2, 12)}: ${s.summary}`);
  }
  if (person.openThreads.length) {
    lines.push('続きを話したい話題(会話の初めの方で自然に触れる):');
    for (const t of person.openThreads) lines.push(`- ${t}`);
  }
  return lines.join('\n');
}
