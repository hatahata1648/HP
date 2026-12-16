// たとまる(3Dのキャラクター動画)を、博士の場面に合わせて切り替える。
// どの場面でどの動画を流すかは tatomaru/clips.json に書く。場面は次の8つ:
//   sleepy 眠って待っている / waking 起きかけ・接続中 / ready 会話中で静か / listening 相手の声を聞いている
//   thinking 考え中(記憶を思い出している) / speaking 博士が話している / happy うれしい(再会・名前が分かった)
//   trouble 困った(つながらない・聞こえない)
// 値はファイル名(くり返し流す)か { "file", "once", "overTalk" }。
//   once: 1回だけ最後まで流し、終わったら今の場面に戻る。途中で場面が変わっても、眠る・困った・博士が話し出す以外では止めない。
//   overTalk: 博士が話し出しても止めない(うれしい顔を見せきる)。
// 動画のない場面は、最初の立ち姿(rest.webp)で止めてCSSでゆっくり呼吸させる。
// どの動画も最初と最後のコマを立ち姿(眠る動画は眠った姿)にそろえておくと、切り替えが自然につながる(作り方は docs/tatomaru/README.md)。
const SCENES = ['sleepy', 'waking', 'ready', 'listening', 'thinking', 'speaking', 'happy', 'trouble'];
const DEFAULT_CLIPS = { sleepy: 'wave.mp4', waking: 'wave.mp4', happy: 'wave.mp4', speaking: 'talk.mp4' };
const SPEAK_HOLD_MS = 700;   // 文の切れ目で話す動画がちらつかないよう、声が止んでもこれだけ続ける
const LISTEN_HOLD_MS = 1500; // 相手の言葉の切れ目で、うなずきが頭から始め直しにならないように

const norm = (v) => (typeof v === 'string' ? (v.trim() ? { file: v.trim() } : null)
  : v && typeof v.file === 'string' && v.file.trim() ? { file: v.file.trim(), once: !!v.once, overTalk: !!v.overTalk } : null);

export function createTatomaru(root) {
  let clips = {};
  const videos = new Map(); // ファイル名 → <video>
  let current = null, scene = '', lastSpeak = 0, lastListen = 0;
  let oneShot = null;       // 1回だけ流している動画 { scene, clip }

  function setClips(obj) {
    clips = Object.fromEntries(SCENES.map((s) => [s, norm(obj[s])]));
    for (const c of Object.values(clips)) if (c) videoFor(c.file);
  }

  function videoFor(file) {
    if (!videos.has(file)) {
      const v = document.createElement('video');
      Object.assign(v, { src: `tatomaru/${file}`, muted: true, playsInline: true, preload: 'auto' });
      v.className = 'tt-clip';
      v.setAttribute('playsinline', '');
      v.dataset.file = file;
      v.onerror = () => console.warn(`たとまるの動画が読めません: ${file}`);
      // 1回だけの動画が終わったら立ち姿へ。場面が変われば、次の update でその場面の動画になる
      v.onended = () => { if (oneShot && videos.get(oneShot.clip.file) === v) { oneShot = null; play(null); } };
      root.append(v);
      videos.set(file, v);
    }
    return videos.get(file);
  }

  setClips(DEFAULT_CLIPS);
  fetch('tatomaru/clips.json', { cache: 'no-store' }).then((r) => (r.ok ? r.json() : null)).then((json) => {
    if (!json) return;
    setClips(json);
    scene = ''; // 読み直した表で今の場面を出し直す
  }).catch(() => {});

  function play(clip) {
    const v = clip ? videoFor(clip.file) : null;
    root.dataset.clip = v ? v.dataset.file : 'rest';
    if (v) v.loop = !clip.once;
    if (v === current) return; // 同じ動画を使う場面どうしは流しつづける
    const prev = current;
    current = v;
    if (v) {
      if (v.paused || v.ended) v.currentTime = 0;
      v.classList.add('on');
      v.play().catch(() => {}); // 自動再生が止められても立ち姿が見えている
    }
    // 消えた方の動画は、薄くなりきってから止めて頭に戻す(次は最初のコマから始まる)
    if (prev) {
      prev.classList.remove('on');
      setTimeout(() => { if (current !== prev) { prev.pause(); prev.currentTime = 0; } }, 450);
    }
  }

  function show(next) {
    // 1回だけの動画は、決まった場面でだけ止める
    if (oneShot) {
      const stop = next === 'sleepy' || next === 'trouble' || (next === 'speaking' && !oneShot.clip.overTalk)
        || (next !== oneShot.scene && clips[next]?.once); // 別の1回だけの動画(起きる→うれしい など)は割り込める
      if (!stop) return;
      oneShot = null;
    }
    if (next === scene) return;
    scene = next;
    const clip = clips[next];
    if (clip?.once) {
      oneShot = { scene: next, clip };
      const v = videoFor(clip.file);
      if (v === current) v.currentTime = 0;
    }
    play(clip);
  }

  return {
    // mood: 博士の表情(app.js の currentMood)。speaking: 博士の声が出ているか
    update(mood, speaking, now) {
      if (root.dataset.mood !== mood) root.dataset.mood = mood;
      if (speaking) lastSpeak = now;
      if (mood === 'listening') lastListen = now;
      const talking = speaking || now - lastSpeak < SPEAK_HOLD_MS;
      const listening = mood === 'listening' || (mood === 'neutral' && now - lastListen < LISTEN_HOLD_MS);
      const overTalk = SCENES.includes(mood) && clips[mood]?.overTalk; // うれしい顔は、話しながらでも見せる
      show(overTalk ? mood : talking ? 'speaking' : listening ? 'listening' : mood === 'neutral' ? 'ready' : SCENES.includes(mood) ? mood : 'ready');
    },
  };
}
