// たとまるの画面の中身(あいさつ・日付・時計・吹き出し・数字のカード)。
// 吹き出しには、たとまるが話していることを出す。話していないときは、今の様子に合ったひとことを出す。
// 「今日のおしゃべり」はこの端末で今日始めた会話の数(localStorage)。「なかよしの人」は覚えている人の数(記録から)。
const STATS_KEY = 'tatomaru.today';
const IDLE_WORDS = {
  off: 'こんにちは!たとまるだよ。ボタンを押して、お話ししようよ!',
  idle: 'すやすや… 話しかけてくれたら起きるよ',
  connecting: 'あっ、だれか来たかな?',
  closing: 'またお話ししようね!',
  ready: 'なんでも話しかけてね!',
  listening: 'うんうん、聞いてるよ',
  thinking: 'えーっと…',
  trouble: 'あれれ、うまくいかないみたい…',
};
const BUBBLE_CHARS = 64; // 吹き出しに出す長さ(長いときは最後の部分だけ)

const today = () => new Date().toLocaleDateString('sv-SE'); // 2026-12-16

export function createTatomaruUI({ apiFetch }) {
  const $ = (id) => document.getElementById(id);
  const bubble = $('ttBubble');
  let said = '', saidAt = 0, shown = '';

  function tickClock() {
    const now = new Date();
    const h = now.getHours();
    $('ttGreet').textContent = h < 5 ? 'こんばんは' : h < 10 ? 'おはよう' : h < 17 ? 'こんにちは' : 'こんばんは';
    $('ttDate').textContent = now.toLocaleDateString('ja-JP', { year: 'numeric', month: 'long', day: 'numeric', weekday: 'short' });
    $('ttClock').textContent = now.toLocaleTimeString('ja-JP', { hour: '2-digit', minute: '2-digit' });
  }
  tickClock();
  setInterval(tickClock, 15000);

  function readStats() {
    try { const s = JSON.parse(localStorage.getItem(STATS_KEY) || '{}'); return s.date === today() ? s : { date: today(), talks: 0 }; } catch { return { date: today(), talks: 0 }; }
  }
  function showStats() { $('ttTalks').textContent = `${readStats().talks}回`; }
  async function showPeople() {
    try {
      const r = await apiFetch('/api/memory/people');
      if (!r.ok) return;
      const people = await r.json();
      if (Array.isArray(people)) $('ttPeople').textContent = `${people.filter((p) => p.name).length}人`;
    } catch {}
  }
  showStats();
  showPeople();

  function setBubble(text) {
    if (text === shown) return;
    shown = text;
    bubble.textContent = text;
    bubble.classList.remove('pop'); void bubble.offsetWidth; bubble.classList.add('pop');
  }

  return {
    // 会話を始めた
    talkStarted() {
      const s = readStats();
      s.talks += 1;
      try { localStorage.setItem(STATS_KEY, JSON.stringify(s)); } catch {}
      showStats();
      said = '';
    },
    // 会話が終わった(覚えている人が増えたかもしれない)
    talkEnded() { showPeople(); said = ''; },
    // たとまるが話している文(1回の返事の、ここまでの全部)
    say(text) {
      const t = text.replace(/\s+/g, ' ').trim();
      said = t.length > BUBBLE_CHARS ? `…${t.slice(-BUBBLE_CHARS)}` : t;
      saidAt = Date.now();
    },
    // 毎フレーム。state: off/idle/connecting/talking/closing、mode: 札の状態、mood: 表情
    update(state, mode, mood) {
      let text;
      if (state === 'talking' && said && (mode === 'speaking' || Date.now() - saidAt < 6000)) text = said; // 話し終えても少しのあいだ残す
      else if (mood === 'trouble') text = IDLE_WORDS.trouble;
      else if (state !== 'talking') text = IDLE_WORDS[state] || IDLE_WORDS.ready;
      else text = IDLE_WORDS[mode] || IDLE_WORDS.ready;
      setBubble(text);
    },
  };
}
