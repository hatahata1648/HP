// たとまる(3Dのキャラクター動画)を、場面に合わせて切り替える。
// どの場面でどの動画を流すかは tatomaru/clips.json に書く。場面は次の8つ:
//   sleepy 眠って待っている / waking 起きかけ・接続中 / ready 会話中で静か / listening 相手の声を聞いている
//   thinking 考え中 / speaking たとまるが話している / happy うれしい(再会・名前が分かった) / trouble 困った
// 空の場面は立ち姿で止まる(全体はCSSでいつもゆっくり呼吸している)。
//
// つなぎ目を出さないための決まり:
//   - どの動画も最初と最後のコマが同じ立ち姿。動画どうしは「立ち姿のところ」でだけ入れかえる。
//   - 場面が変わったら、今の動画を立ち姿まで戻してから次へ移る。途中で切って重ねることはしない。
//   - 「行って戻る」形の動画(clips.json の mirror)は、前半にいれば同じ絵の後半のコマへ飛んで、
//     少し速めに再生して戻る。だから戻るまでの時間は長くても動画の半分を速めた分だけ。
const SCENES = ['sleepy', 'waking', 'ready', 'listening', 'thinking', 'speaking', 'happy', 'trouble'];
const DEFAULT = { sleepy: 'wave.mp4', waking: 'wave.mp4', happy: 'wave.mp4', speaking: 'talk.mp4', mirror: ['wave.mp4', 'talk.mp4'] };
const FPS = 24;
const RETURN_RATE = 1.8;     // 立ち姿へ戻るときの速さ
const SPEAK_HOLD_MS = 700;   // 文の切れ目で話す動画を止めない

export function createTatomaru(root) {
  let clips = {}, mirror = new Set();
  const body = root.querySelector('.tt-body') || root; // 呼吸する入れ物
  const videos = new Map(); // ファイル名 → <video>
  let active = null;        // いま見えている動画(止まっていれば立ち姿のコマ)
  let returning = false;    // 立ち姿へ戻っている途中
  let want;                 // 今の場面で流したい動画(null = 立ち姿)
  let lastSpeak = 0;

  function setClips(obj) {
    clips = Object.fromEntries(SCENES.map((s) => [s, typeof obj[s] === 'string' && obj[s].trim() ? obj[s].trim() : null]));
    mirror = new Set(Array.isArray(obj.mirror) ? obj.mirror : []);
    for (const f of Object.values(clips)) if (f) videoFor(f);
  }

  function videoFor(file) {
    if (!videos.has(file)) {
      const v = document.createElement('video');
      Object.assign(v, { src: `tatomaru/${file}`, muted: true, playsInline: true, preload: 'auto' });
      v.className = 'tt-clip';
      v.setAttribute('playsinline', '');
      v.dataset.file = file;
      v.onerror = () => console.warn(`たとまるの動画が読めません: ${file}`);
      v.onended = () => onEnded(v);
      body.append(v);
      videos.set(file, v);
    }
    return videos.get(file);
  }

  // 動画が最後(=立ち姿)まで来た
  function onEnded(v) {
    if (v !== active) return;
    returning = false;
    v.playbackRate = 1;
    if (want === v.dataset.file) { v.currentTime = 0; v.play().catch(() => {}); return; } // 同じ動画をもう一周
    start(want);
  }

  // 立ち姿から次の動画を始める(または立ち姿のまま止まる)
  function start(file) {
    root.dataset.clip = file || 'rest';
    if (!file) return; // 今の動画は最後のコマ(立ち姿)で止まっている
    const v = videoFor(file);
    if (v !== active) {
      v.currentTime = 0;
      v.classList.add('on');
      if (active) { const prev = active; setTimeout(() => { if (prev !== active) prev.classList.remove('on'); }, 160); }
      active = v;
    }
    v.playbackRate = 1;
    v.loop = false; // くり返しは onEnded で行う(場面が変われば、そこで次へ移れる)
    v.play().catch(() => {}); // 自動再生が止められても立ち姿が見えている
  }

  // 今の動画を立ち姿へ戻しはじめる
  function returnToRest() {
    const v = active;
    if (!v || v.paused || v.ended) { start(want); return; }
    returning = true;
    const n = Math.round(v.duration * FPS) - 1;      // 最後のコマの番号
    const i = Math.round(v.currentTime * FPS);
    if (mirror.has(v.dataset.file) && i < n / 2) v.currentTime = (n - i) / FPS; // 前半なら、同じ絵の後半へ
    v.playbackRate = RETURN_RATE;
  }

  function setWant(file) {
    if (file === want) return;
    want = file;
    if (active && file === active.dataset.file && returning) { returning = false; active.playbackRate = 1; return; } // 戻る途中で同じ動画に戻った
    if (!active || active.paused || active.ended) start(file);
    else if (!returning) returnToRest();
  }

  setClips(DEFAULT);
  fetch('tatomaru/clips.json', { cache: 'no-store' }).then((r) => (r.ok ? r.json() : null)).then((json) => { if (json) setClips(json); }).catch(() => {});

  return {
    // mood: 表情(app.js の currentMood)。speaking: たとまるの声が出ているか
    update(mood, speaking, now) {
      if (root.dataset.mood !== mood) root.dataset.mood = mood;
      if (speaking) lastSpeak = now;
      const scene = speaking || now - lastSpeak < SPEAK_HOLD_MS ? 'speaking' : SCENES.includes(mood) ? mood : 'ready';
      setWant(clips[scene] || null);
    },
  };
}
