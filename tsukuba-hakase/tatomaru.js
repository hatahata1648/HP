// たとまる(3Dのキャラクター動画)を、博士の場面に合わせて切り替える。
// どの場面でどの動画を流すかは tatomaru/clips.json に書く。場面は次の8つ:
//   sleepy 眠って待っている / waking 起きかけ・接続中 / ready 会話中で静か / listening 相手の声を聞いている
//   thinking 考え中(記憶を思い出している) / speaking 博士が話している / happy うれしい(再会・名前が分かった)
//   trouble 困った(つながらない・聞こえない)
// 動画のない場面は、最初の立ち姿(rest.webp)で止めてCSSでゆっくり呼吸させる。
// 動画は「行って戻る」形にしておくと、くり返しても継ぎ目が出ない(作り方は docs/tatomaru/README.md)。
// どの動画も最初のコマを立ち姿にそろえておけば、立ち姿から動画へは頭から再生すれば自然につながる。
const SCENES = ['sleepy', 'waking', 'ready', 'listening', 'thinking', 'speaking', 'happy', 'trouble'];
const DEFAULT_CLIPS = { sleepy: 'wave.mp4', waking: 'wave.mp4', happy: 'wave.mp4', speaking: 'talk.mp4' };
const SPEAK_HOLD_MS = 700; // 文の切れ目で話す動画がちらつかないよう、声が止んでもこれだけ続ける

export function createTatomaru(root) {
  let clips = DEFAULT_CLIPS;
  const videos = new Map(); // ファイル名 → <video>
  let current = null, scene = '', lastSpeak = 0;

  function videoFor(file) {
    if (!file) return null;
    if (!videos.has(file)) {
      const v = document.createElement('video');
      Object.assign(v, { src: `tatomaru/${file}`, poster: 'tatomaru/rest.webp', muted: true, loop: true, playsInline: true, preload: 'auto' });
      v.className = 'tt-clip';
      v.setAttribute('playsinline', '');
      v.dataset.file = file;
      v.onerror = () => console.warn(`たとまるの動画が読めません: ${file}`);
      root.append(v);
      videos.set(file, v);
    }
    return videos.get(file);
  }

  function preload() { for (const s of SCENES) videoFor(clips[s]); }
  preload();
  fetch('tatomaru/clips.json', { cache: 'no-store' }).then((r) => (r.ok ? r.json() : null)).then((json) => {
    if (!json) return;
    clips = Object.fromEntries(SCENES.map((s) => [s, typeof json[s] === 'string' ? json[s].trim() : DEFAULT_CLIPS[s] || '']));
    preload();
    const s = scene; scene = ''; if (s) show(s); // 読み直した表に合わせて今の場面を出し直す
  }).catch(() => {});

  function show(next) {
    if (next === scene) return;
    scene = next;
    const v = videoFor(clips[next]);
    root.dataset.clip = v ? v.dataset.file : 'rest';
    if (v === current) return; // 同じ動画を使う場面どうし(眠る→起きる など)は流しつづける
    const prev = current;
    current = v;
    if (v) {
      if (v.paused) v.currentTime = 0;
      v.classList.add('on');
      v.play().catch(() => {}); // 自動再生が止められても立ち姿が見えている
    }
    // 消えた方の動画は、薄くなりきってから止めて頭に戻す(次は立ち姿から始まる)
    if (prev) {
      prev.classList.remove('on');
      setTimeout(() => { if (current !== prev) { prev.pause(); prev.currentTime = 0; } }, 450);
    }
  }

  return {
    // mood: 博士の表情(app.js の currentMood)。speaking: 博士の声が出ているか
    update(mood, speaking, now) {
      if (root.dataset.mood !== mood) root.dataset.mood = mood;
      if (speaking) lastSpeak = now;
      const talking = speaking || now - lastSpeak < SPEAK_HOLD_MS;
      show(talking ? 'speaking' : mood === 'neutral' ? 'ready' : SCENES.includes(mood) ? mood : 'ready');
    },
  };
}
