// つくば博士 ブラウザ側(ぬいぐるみに入れたスマホで、画面を見ずに使う想定)
//
// 流れ:  [最初に1回タップ] → 博士があいさつ → 会話
//        → しばらく誰も話さない・「またね」と言われると、会話を記録・要約して「待機」
//        → 待機中に声(またはカメラの顔)を感じると、また会話を始める
// 接続は約10分ごとにサーバーから切られる(GoAwayで予告)ので、新しいトークンを取り直して同じ会話のままつなぎ直す。
// 表情・視線・まばたきの決まりは docs/reference-sheet.html にある。
//
// URLで調整できること:  ?debug=1 文字起こしを表示(画面の2秒長押しでも切り替え) / ?idle=60 何秒黙ったら待機に戻るか
//                       ?wake=0.04 待機中に起きる声の大きさ / ?camera=0 カメラを使わない / ?mirror=1 視線の左右を逆にする
//                       ?sound=0 起きる・眠るときの効果音を鳴らさない
import { GoogleGenAI } from './vendor/genai.js?v=20261217203328';
import { apiFetch, standalone } from './api.js?v=20261217203328';
import { getSettings } from './settings.js?v=20261217203328';
import { createTatomaru } from './tatomaru.js?v=20261217203328';
import { createTatomaruUI } from './tt-ui.js?v=20261217203328';

const params = new URLSearchParams(location.search);
let DEBUG = params.has('debug');
const IDLE_AFTER_MS = Number(params.get('idle') || 180) * 1000; // 3分だれも話さなければ眠る
const FAREWELL_AFTER_MS = 7000;    // 「またね」のあと、博士が見送ってからこれだけ静かなら終える
const WAKE_RMS = Number(params.get('wake') || 0.04);
const WAKE_CHUNKS = 3;             // 100ms × 3 = 0.3秒続いたら声とみなす
const PRE_ROLL_CHUNKS = 15;        // 起きる直前1.5秒の声も博士に聞かせる
const USE_CAMERA = params.get('camera') !== '0';
const MIRROR = params.get('mirror') === '1';
const SOUND = params.get('sound') !== '0';
// ?demo=listening などで、その表情と表示のまま止める(見た目の確認用。会話はしない)
const DEMO = params.get('demo');
const MAX_RECONNECTS = 3;
const FAREWELL = /(さようなら|さよなら|またね|また今度|バイバイ|ばいばい|おやすみ|じゃあね|失礼します|行ってきます)|(おわる|おわり|終わる|終わり|終了|おしまい|終わりにしよう|おわりにしよう)[。!！、\s]*$/;


const $ = (id) => document.getElementById(id);
const modeEl = $('mode'), modeTextEl = modeEl.querySelector('.mode-text');
const MODE_TEXT = { waking: 'おきています…', ready: 'はなしかけてね', listening: 'きいているよ', thinking: 'かんがえ中', speaking: 'はなしているよ' };
const statusEl = $('status'), logEl = $('log'), tapEl = $('tap'), faceEl = $('hakase');
if (DEBUG) document.body.classList.add('debug');
// 見た目: 設定の「会話画面の見た目」(?look=hakase / ?look=tatomaru で一時的に切り替えられる)
const LOOK = params.get('look') || getSettings().look || 'tatomaru';
document.body.dataset.look = LOOK;
if (LOOK === 'tatomaru') document.querySelector('meta[name="theme-color"]')?.setAttribute('content', '#d4e2f2');
const tatomaru = LOOK === 'tatomaru' ? createTatomaru($('tatomaru')) : null;
const ttUI = LOOK === 'tatomaru' ? createTatomaruUI() : null;
const NAME = LOOK === 'hakase' ? 'つくば博士' : 'たとまる';
const SHORT_NAME = LOOK === 'hakase' ? '博士' : 'たとまる';
const SLEEP_HINT = `話しかけると${SHORT_NAME}が起きます`;
document.title = NAME;
document.querySelector('.tap-title').textContent = NAME;
if (standalone) document.body.classList.add('standalone');

// 'off' → 'idle' ⇄ 'connecting' → 'talking' → 'closing' → 'idle'
let state = 'off';
let session = null, gen = 0;           // gen: 古い接続からの通知を無視するための番号
let sessionId = null, resumeHandle = null, reconnects = 0;
let convo = null, current = null;
let lastActivity = 0, farewellAt = 0;
let micCtx = null, outCtx = null, outGain = null, analyser = null, camVideo = null, micStream = null;
const playing = new Set();
let nextPlayTime = 0;
let preRoll = [], loudChunks = 0, lastLoudAt = 0, micLevel = 0;
let awaitingReply = false; // 相手が話したあと、博士の声がまだ来ていない(考え中)
let wakeLock = null;
// 顔: face = 最新の見え方 { present, status, personId }。faceArmed: 一度いなくなるまで顔では起きない
let faceWatch = null, face = { present: false }, faceArmed = true, faceWakeTimer = null, faceBox = null;
let sessionPerson = null; // この会話の相手 { personId, faceStatus } (顔で始めたとき)
let personKnown = false;  // この会話で相手がもう分かっているか
let thinking = 0;         // 返事を待っている記憶ツールの数(考え中の顔)
let asyncTools = false;   // 考えてから話すモデル: 道具はすべて待たない形、scheduling なし
let flash = null;         // 一時的な表情 { mood, until }
let trouble = null;       // 困りごと { text, until }(until がなければ直るまで)
let startFailures = 0, retryAfter = 0;

// ---------- 表示 ----------
function setState(next, text) {
  state = next;
  document.body.dataset.state = next;
  if (text !== undefined) setStatus(text);
}

function setStatus(text, alert = false) {
  statusEl.textContent = text || '';
  if (alert && text) document.body.dataset.alert = '1'; else delete document.body.dataset.alert;
}

function setTrouble(text, ms = 0) {
  trouble = { text, until: ms ? Date.now() + ms : 0 };
  setStatus(text, true);
}

function clearTrouble() {
  if (!trouble) return;
  trouble = null;
  setStatus('');
}

function log(text) {
  console.log(text);
  if (!DEBUG) return;
  const p = document.createElement('p');
  p.className = 'note';
  p.textContent = `${new Date().toLocaleTimeString()} ${text}`;
  logEl.append(p);
  while (logEl.childElementCount > 200) logEl.firstElementChild.remove();
  p.scrollIntoView({ block: 'end' });
}

function addText(speaker, text) {
  if (!text || !convo) return;
  if (!current || current.speaker !== speaker) {
    finishTurn();
    current = { speaker, text: '', at: new Date().toISOString(), el: null };
    if (DEBUG) {
      current.el = document.createElement('div');
      current.el.className = `turn ${speaker}`;
      logEl.append(current.el);
    }
  }
  current.text += text;
  if (speaker === 'hakase') ttUI?.say(current.text);
  if (current.el) {
    current.el.textContent = `${speaker === 'hakase' ? SHORT_NAME : '相手'}: ${current.text}`;
    current.el.scrollIntoView({ block: 'end' });
  }
}

function finishTurn() {
  if (current && convo && current.text.trim()) {
    const turn = { speaker: current.speaker, text: current.text.trim(), at: current.at };
    convo.turns.push(turn);
    if (turn.speaker === 'user' && FAREWELL.test(turn.text)) { farewellAt = Date.now(); log('お別れのあいさつを聞きました'); }
    if (turn.speaker === 'user' && !FAREWELL.test(turn.text)) farewellAt = 0;
  }
  current = null;
}

// ---------- 表情 ----------
// 優先順: 一時的な表情(うれしい)> 困った > 考え中 > 状態ごとの顔
function flashMood(mood, ms = 2600) { flash = { mood, until: Date.now() + ms }; }

function currentMood() {
  const now = Date.now();
  if (DEMO) return DEMO === 'speaking' ? 'neutral' : DEMO;
  if (flash && flash.until > now) return flash.mood;
  if (trouble && (!trouble.until || trouble.until > now)) return 'trouble';
  if (trouble?.until && trouble.until <= now) clearTrouble();
  if (state === 'off' || state === 'idle' || state === 'closing') return 'sleepy';
  if (state === 'connecting') return 'waking';
  if (thinking > 0 && !playing.size) return 'thinking';
  if (!playing.size && now - lastLoudAt < 500) return 'listening';
  if (awaitingReply && !playing.size) return 'thinking';
  return 'neutral';
}

// 視線: 顔が見えていればその人を見る。見えなければ、ときどきゆっくり目を動かす
let gaze = { x: 0, y: 0 }, wander = { x: 0, y: 0, next: 0 };
function updateGaze(now) {
  let tx, ty;
  if (faceBox) {
    tx = (MIRROR ? 1 : -1) * (faceBox.cx * 2 - 1) * 1.2;
    ty = (faceBox.cy * 2 - 1) * 0.9;
  } else {
    if (now > wander.next) {
      const r = Math.random();
      wander = r < 0.55 ? { x: 0, y: 0 } : { x: (Math.random() * 2 - 1) * 0.7, y: (Math.random() * 2 - 1) * 0.4 };
      wander.next = now + 1800 + Math.random() * 3200;
    }
    tx = wander.x; ty = wander.y;
  }
  gaze.x += (Math.max(-1, Math.min(1, tx)) - gaze.x) * 0.15;
  gaze.y += (Math.max(-1, Math.min(1, ty)) - gaze.y) * 0.15;
  faceEl.style.setProperty('--gx', gaze.x.toFixed(3));
  faceEl.style.setProperty('--gy', gaze.y.toFixed(3));
}

// まばたき: 2.5〜6秒ごと。ときどき2回続ける
function scheduleBlink() {
  setTimeout(() => {
    faceEl.classList.add('blink');
    setTimeout(() => {
      faceEl.classList.remove('blink');
      if (Math.random() < 0.2) setTimeout(() => { faceEl.classList.add('blink'); setTimeout(() => faceEl.classList.remove('blink'), 110); }, 160);
    }, 110);
    scheduleBlink();
  }, 2500 + Math.random() * 3500);
}

// 毎フレーム: 口を博士の声の大きさに合わせ、表情と視線を更新する
let mouthLevel = 0;
function animate() {
  const now = Date.now();
  let level = 0;
  if (analyser && playing.size) {
    const buf = new Uint8Array(analyser.fftSize);
    analyser.getByteTimeDomainData(buf);
    let sq = 0;
    for (const v of buf) sq += ((v - 128) / 128) ** 2;
    level = Math.min(1, Math.sqrt(sq / buf.length) * 6);
  }
  if (DEMO === 'speaking') level = Math.max(0, Math.sin(now / 90) * 0.5 + Math.sin(now / 37) * 0.3 + 0.2);
  mouthLevel += (level - mouthLevel) * (level > mouthLevel ? 0.6 : 0.3);
  faceEl.style.setProperty('--m', mouthLevel.toFixed(3));
  const mood = currentMood();
  if (faceEl.dataset.mood !== mood) faceEl.dataset.mood = mood;
  tatomaru?.update(mood, DEMO === 'speaking' || playing.size > 0, now);
  // 今なにをしているかを、顔の下に短い言葉と動く印でも出す
  const mode = DEMO ? ({ neutral: 'ready', waking: 'waking', listening: 'listening', thinking: 'thinking', speaking: 'speaking' }[DEMO] || '')
    : state === 'connecting' ? 'waking' : state !== 'talking' || mood === 'trouble' ? ''
    : playing.size ? 'speaking' : mood === 'listening' || mood === 'thinking' ? mood : 'ready';
  if (modeEl.dataset.mode !== mode) { modeEl.dataset.mode = mode; if (MODE_TEXT[mode]) modeTextEl.textContent = MODE_TEXT[mode]; }
  ttUI?.update(DEMO ? 'talking' : state, mode, mood);
  // 声の大きさ(博士が話しているときは博士の声、聞いているときは相手の声)で、輪と札の印を動かす
  if (DEMO === 'listening') micLevel = Math.max(micLevel, Math.abs(Math.sin(now / 160)) * 0.8);
  micLevel *= 0.9;
  const lv = mode === 'speaking' ? mouthLevel : mode === 'listening' ? micLevel : 0;
  document.body.style.setProperty('--lv', lv.toFixed(3));
  updateGaze(now);
  requestAnimationFrame(animate);
}

// ---------- 音声 ----------
const b64ToBytes = (b64) => Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
function bytesToB64(buf) {
  const bytes = new Uint8Array(buf);
  let bin = '';
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(bin);
}

function playPcm24k(b64) {
  const bytes = b64ToBytes(b64);
  const pcm = new Int16Array(bytes.buffer, bytes.byteOffset, bytes.byteLength >> 1);
  const buf = outCtx.createBuffer(1, pcm.length, 24000);
  const ch = buf.getChannelData(0);
  for (let i = 0; i < pcm.length; i++) ch[i] = pcm[i] / 0x8000;
  const src = outCtx.createBufferSource();
  src.buffer = buf;
  src.connect(outGain);
  nextPlayTime = Math.max(nextPlayTime, outCtx.currentTime + 0.03);
  src.start(nextPlayTime);
  nextPlayTime += buf.duration;
  playing.add(src);
  src.onended = () => {
    playing.delete(src);
    lastActivity = Date.now();
    if (!playing.size) document.body.classList.remove('speaking');
  };
  document.body.classList.add('speaking');
  lastActivity = Date.now();
}

// 起きる・眠るときの効果音(public/sounds/)。口は動かさないよう、博士の声とは別の経路で鳴らす
const sfx = {};
async function loadSounds() {
  if (!SOUND) return;
  for (const name of ['wake', 'sleep']) {
    try { sfx[name] = await outCtx.decodeAudioData(await (await fetch(`sounds/${name}.wav`)).arrayBuffer()); } catch {}
  }
}
function playSfx(name, volume = 0.35) {
  if (!sfx[name] || !outCtx) return;
  const src = outCtx.createBufferSource(), g = outCtx.createGain();
  src.buffer = sfx[name]; g.gain.value = volume;
  src.connect(g).connect(outCtx.destination);
  src.start();
}

function stopPlayback() {
  for (const src of playing) { try { src.stop(); } catch {} }
  playing.clear();
  nextPlayTime = 0;
  document.body.classList.remove('speaking');
}

function sendAudio(pcm) {
  try {
    session?.sendRealtimeInput({ audio: { data: bytesToB64(pcm), mimeType: 'audio/pcm;rate=16000' } });
  } catch (err) {
    log(`音声を送れませんでした: ${err.message || err}`);
  }
}

function onMicChunk({ pcm, rms }) {
  const loud = rms > WAKE_RMS;
  loudChunks = loud ? loudChunks + 1 : 0;
  if (loud) lastLoudAt = Date.now();
  micLevel = Math.max(micLevel, Math.min(1, rms * 7));
  if (state === 'talking') {
    if (loud && !playing.size) awaitingReply = true;
    sendAudio(pcm); // 会話が続いているかは、物音ではなく文字起こし(実際の発話)で判断する
    return;
  }
  // 待機中・接続中は直前の声をためておく
  preRoll.push(pcm);
  if (preRoll.length > PRE_ROLL_CHUNKS) preRoll.shift();
  if (state === 'idle' && loudChunks >= WAKE_CHUNKS) startConversation('voice');
}

// 最初のタップで、音・マイク・カメラ・画面の点灯を準備する(スマホはタップなしでは音を出せない)
let unlocked = false;
async function unlock() {
  if (unlocked) return resumeAudio(); // 2回目以降のタップは「音を戻す」だけ
  tapEl.hidden = true;
  setState('idle', '準備しています…');
  try {
    document.documentElement.requestFullscreen?.().catch(() => {});
    outCtx = new AudioContext({ sampleRate: 24000 });
    outGain = outCtx.createGain();
    analyser = outCtx.createAnalyser();
    analyser.fftSize = 512;
    outGain.connect(analyser).connect(outCtx.destination);
    loadSounds();

    if (!navigator.mediaDevices?.getUserMedia) throw new Error('このブラウザではマイクを使えません。https のアドレスで開いてください。');
    let stream = await navigator.mediaDevices.getUserMedia({
      audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true },
      video: USE_CAMERA ? { facingMode: 'user', width: 640, height: 480 } : false,
    }).catch((err) => {
      if (!USE_CAMERA) throw err;
      log(`カメラが使えないので声だけで動きます: ${err.message}`);
      return navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true } });
    });
    // カメラはインカメラ(画面側)を使う。外側のカメラが選ばれていたら、インカメラに取り直す
    const cam = stream.getVideoTracks()[0];
    if (cam && cam.getSettings?.().facingMode === 'environment') {
      try {
        const front = await navigator.mediaDevices.getUserMedia({ video: { facingMode: { exact: 'user' }, width: 640, height: 480 } });
        cam.stop();
        stream = new MediaStream([...stream.getAudioTracks(), ...front.getVideoTracks()]);
      } catch (err) { log(`インカメラに切り替えられませんでした: ${err.message}`); }
    }
    micStream = stream;
    micCtx = new AudioContext();
    await micCtx.audioWorklet.addModule('mic-worklet.js?v=20261217203328');
    const node = new AudioWorkletNode(micCtx, 'mic-processor');
    node.port.onmessage = (e) => onMicChunk(e.data);
    micCtx.createMediaStreamSource(new MediaStream(stream.getAudioTracks())).connect(node);
    for (const t of stream.getAudioTracks()) t.addEventListener('ended', () => needTap('マイクが止まりました。タップしてもう一度'));
    for (const ctx of [micCtx, outCtx]) ctx.addEventListener('statechange', () => { if (ctx.state !== 'running') resumeAudio(); });

    unlocked = true;
    if (stream.getVideoTracks().length) startCamera(stream);
    await keepScreenOn();
    setInterval(tick, 1000);
    // 「会話をはじめる」で博士が起きてあいさつする。会話が終わると眠り、話しかけると(または顔を見せると)また起きる
    startConversation('tap');
  } catch (err) {
    console.error(err);
    const denied = err.name === 'NotAllowedError';
    setState('off');
    tapEl.hidden = false;
    $('tapSub').textContent = denied
      ? 'マイクが許可されていません。ブラウザの設定でマイクを許可してください'
      : `始められませんでした: ${err.message || err}`;
  }
}

// 音が止まった(電話・ほかのアプリなど)ら戻す。戻せなければタップしてもらう
async function resumeAudio() {
  try {
    await Promise.all([micCtx?.resume(), outCtx?.resume()]);
    if ((micCtx && micCtx.state !== 'running') || (outCtx && outCtx.state !== 'running')) throw new Error('suspended');
    if (unlocked && micStream?.getAudioTracks().every((t) => t.readyState === 'ended')) return location.reload();
    tapEl.hidden = true;
    if (trouble?.text?.startsWith('タップ')) clearTrouble();
  } catch {
    needTap('音が止まりました。タップして続ける');
  }
}

function needTap(text) {
  if (!unlocked) return;
  $('tapSub').textContent = '';
  tapEl.querySelector('.tap-main').textContent = text;
  tapEl.hidden = false;
  setTrouble('タップしてください');
}

// ---------- カメラと顔(face.js) ----------
async function startCamera(stream) {
  camVideo = $('camera');
  camVideo.srcObject = new MediaStream(stream.getVideoTracks());
  await camVideo.play().catch(() => {});
  try {
    const { startFaceWatch } = await import('./face.js?v=20261217203328');
    faceWatch = await startFaceWatch(camVideo, { onFace, onBox: (b) => { faceBox = b; } });
    log('顔の見張りを始めました');
  } catch (err) {
    log(`顔認識を使えません(声だけで動きます): ${err.message || err}`);
  }
}

// face.js から: status = pending(来た)/ match / maybe / unknown / gone(去った)
function onFace(info) {
  face = info;
  log(`顔: ${info.status}${info.name ? ` ${info.name}` : ''}${info.distance != null ? ` (${info.distance.toFixed(2)})` : ''}`);
  if (!info.present) {
    faceArmed = true;
    clearTimeout(faceWakeTimer);
    return;
  }
  if (state === 'idle' && faceArmed) {
    clearTimeout(faceWakeTimer);
    // 誰か分かるまで少し待つ。分からなければ知らない人として話しかける
    if (info.status === 'pending') faceWakeTimer = setTimeout(() => startConversation('face'), 3000);
    else startConversation('face');
  } else if (state === 'talking' && info.status === 'match' && info.personId && !personKnown) {
    tellFaceIdentified(info.personId);
  }
}

// 会話の途中で顔から相手が分かったら、博士にそっと伝える
async function tellFaceIdentified(personId) {
  const id = sessionId;
  personKnown = true;
  try {
    const j = await postJson('/api/memory/face', { sessionId: id, personId });
    if (sessionId === id && j.text) {
      flashMood('happy');
      // 博士が話している最中なら割り込まず、次の返事の材料にする
      session?.sendClientContent({ turns: [{ role: 'user', parts: [{ text: j.text }] }], turnComplete: !playing.size });
    }
  } catch (err) {
    personKnown = false;
    log(`顔からの人物通知に失敗: ${err.message || err}`);
  }
}

// 名前で相手が決まったら、今見えている顔をその人として覚える
async function enrollCurrentFace(id) {
  const descriptor = face.present ? faceWatch?.latestDescriptor() : null;
  if (!descriptor) return;
  try {
    const j = await postJson('/api/memory/face/enroll', { sessionId: id, descriptor });
    log(`顔を覚えました(${j.faces ?? ''})`);
  } catch (err) {
    log(`顔の登録に失敗: ${err.message}`);
  }
}

async function keepScreenOn() {
  try {
    wakeLock = await navigator.wakeLock?.request('screen');
    wakeLock?.addEventListener('release', () => { if (document.visibilityState === 'visible') setTimeout(keepScreenOn, 1000); });
  } catch {}
}

document.addEventListener('visibilitychange', async () => {
  if (document.visibilityState !== 'visible' || state === 'off') return;
  await keepScreenOn();
  resumeAudio();
});

addEventListener('offline', () => setTrouble('Wi-Fiにつながっていません'));
addEventListener('online', () => { clearTrouble(); retryAfter = 0; });

// 会話の画面には設定のボタンを置かない。画面を3秒長押しすると設定の画面へ(合言葉が要る)。
// 調整用の表示は ?debug=1 で出す。
let pressTimer = null;
addEventListener('pointerdown', () => { pressTimer = setTimeout(() => { location.href = 'settings.html'; }, 3000); });
addEventListener('pointerup', () => clearTimeout(pressTimer));
addEventListener('pointercancel', () => clearTimeout(pressTimer));

// ---------- サーバーとのやりとり ----------
async function postJson(path, body) {
  const res = await apiFetch(path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  const j = await res.json().catch(() => ({}));
  if (!res.ok) { const e = new Error(j.error || res.statusText); e.kind = j.kind; throw e; }
  return j;
}

// 始められなかった理由を、人に分かる言葉にする
async function explainFailure(err) {
  if (!navigator.onLine) return 'Wi-Fiにつながっていません';
  if (err.kind === 'nokey') return 'APIキーが入っていません。設定画面で入れてください';
  if (err.kind === 'auth') return standalone ? 'APIキーを確かめてください(設定画面)' : 'APIキーを確かめてください(PCの .env)';
  if (err.kind === 'quota') return 'Geminiの利用上限に達しました。しばらく待ってください';
  if (standalone) return 'Googleにつながりませんでした。少ししてからまた話しかけてください';
  const pcAlive = await fetch('/api/health', { cache: 'no-store' }).then((r) => r.ok).catch(() => false);
  return pcAlive ? 'Googleにつながりませんでした。少ししてからまた話しかけてください' : 'PCのサーバーにつながりません。PCで npm start を確かめてください';
}

// ---------- 会話 ----------
async function connect(s) {
  const my = ++gen;
  asyncTools = Boolean(s.asyncTools);
  const ai = new GoogleGenAI({ apiKey: s.token, httpOptions: { apiVersion: 'v1alpha' } });
  session = await ai.live.connect({
    model: s.model,
    config: s.config,
    callbacks: {
      onmessage: (msg) => { if (my === gen) onMessage(msg); },
      onerror: (e) => { if (my === gen) log(`エラー: ${e.message || e}`); },
      onclose: (e) => {
        if (my !== gen) return;
        log(`接続が閉じました${e.reason ? `: ${e.reason}` : ''}`);
        session = null;
        if (state === 'talking') reconnect();
      },
    },
  });
}

async function startConversation(reason) {
  if (state !== 'idle') return;
  if (reason !== 'tap' && Date.now() < retryAfter) return; // 続けて失敗したら少し休む
  setState('connecting', '');
  log(`会話を始めます(${reason})`);
  playSfx('wake');
  try {
    const known = reason === 'face' && (face.status === 'match' || face.status === 'maybe') && face.personId;
    sessionPerson = known ? { personId: face.personId, faceStatus: face.status } : null;
    personKnown = sessionPerson?.faceStatus === 'match';
    const s = await postJson('/api/session', { ...sessionPerson, look: LOOK });
    sessionId = s.sessionId;
    resumeHandle = null;
    reconnects = 0;
    farewellAt = 0;
    thinking = 0;
    convo = { startedAt: new Date().toISOString(), model: s.model, turns: [] };
    ttUI?.talkStarted();
    await connect(s);
    if (reason === 'voice') {
      // 話しかけられて起きたときは、その声をそのまま聞かせる
      for (const pcm of preRoll) sendAudio(pcm);
    } else {
      session.sendClientContent({ turns: [{ role: 'user', parts: [{ text: s.openingCue }] }], turnComplete: true });
    }
    awaitingReply = true;
    preRoll = [];
    lastActivity = Date.now();
    startFailures = 0;
    clearTrouble();
    setState('talking');
    if (s.personName) flashMood('happy', 3000); // 顔で知っている人と分かって起きた
  } catch (err) {
    console.error(err);
    log(`始められませんでした: ${err.message || err}`);
    try { session?.close(); } catch {}
    session = null;
    convo = null;
    sessionId = null;
    startFailures++;
    retryAfter = Date.now() + Math.min(60000, 3000 * 2 ** (startFailures - 1)); // 3秒, 6秒, 12秒 … 最大1分
    setState('idle');
    setTrouble(await explainFailure(err), Math.max(8000, retryAfter - Date.now()));
  }
}

// 接続が切れたら、同じ会話(同じ記憶の会話ID・再開用ハンドル)でつなぎ直す
async function reconnect() {
  if (state !== 'talking') return;
  if (!resumeHandle || reconnects >= MAX_RECONNECTS) return endConversation('つなぎ直せませんでした');
  reconnects++;
  setState('connecting');
  try {
    gen++;
    try { session?.close(); } catch {}
    stopPlayback();
    finishTurn();
    await connect(await postJson('/api/session', { ...sessionPerson, sessionId, resumeHandle, look: LOOK }));
    setState('talking');
    log('つなぎ直しました');
  } catch (err) {
    log(`つなぎ直しに失敗: ${err.message || err}`);
    setState('talking');
    setTimeout(reconnect, 2000 * reconnects);
  }
}

function onMessage(msg) {
  const sc = msg.serverContent;
  if (sc) {
    if (sc.interrupted) stopPlayback();      // 相手が話しはじめたら博士は黙る
    if (sc.interrupted) awaitingReply = true;
    if (sc.inputTranscription?.text) { addText('user', sc.inputTranscription.text); lastActivity = Date.now(); awaitingReply = true; }
    if (sc.outputTranscription?.text) addText('hakase', sc.outputTranscription.text);
    for (const part of sc.modelTurn?.parts || []) {
      if (part.inlineData?.data) { awaitingReply = false; playPcm24k(part.inlineData.data); }
    }
    // 考えてから話すモデルは、つなぎの一言のあとも考え続ける(interactionStatus が IN_PROGRESS)。その間は「考え中」
    const busy = (sc.interactionStatus || msg.interactionStatus) === 'IN_PROGRESS';
    if (sc.turnComplete) { finishTurn(); awaitingReply = busy; }
  }
  if (msg.toolCall) handleToolCall(msg.toolCall);
  if (msg.toolCallCancellation) thinking = 0;
  const ru = msg.sessionResumptionUpdate;
  if (ru?.resumable && ru.newHandle) { resumeHandle = ru.newHandle; reconnects = 0; } // 正常に続いていれば失敗回数を戻す
  if (msg.goAway) { log('接続の残り時間が少ないので、つなぎ直します'); reconnect(); }
}

// 記憶ツール(identify_person, remember_fact)はサーバーで実行し、結果をモデルに返す
function handleToolCall(toolCall) {
  const id = sessionId;
  for (const call of toolCall.functionCalls || []) {
    const blocking = call.name === 'identify_person'; // 思い出している間は「考え中」の顔
    if (blocking) thinking++;
    postJson('/api/memory/tool', { sessionId: id, call, asyncTools })
      .then((j) => {
        if (sessionId === id) session?.sendToolResponse({ functionResponses: [j.functionResponse] });
        const st = j.functionResponse?.response?.status;
        if (call.name === 'identify_person' && (st === 'known' || st === 'new')) {
          personKnown = true;
          flashMood('happy', st === 'known' ? 3000 : 2000);
          enrollCurrentFace(id);
        }
        if (call.name === 'remember_fact') log(`覚えました: ${call.args?.fact}`);
      })
      .catch((err) => {
        console.error(err);
        if (sessionId === id) session?.sendToolResponse({ functionResponses: [{ id: call.id, name: call.name, response: { status: 'error', message: String(err.message || err) } }] });
      })
      .finally(() => { if (blocking) thinking = Math.max(0, thinking - 1); });
  }
}

// 1秒ごと: お別れ・しばらく静かなら、会話を記録・要約して待機に戻る
function tick() {
  if (state !== 'talking' || playing.size) return;
  const quiet = Date.now() - lastActivity;
  if (farewellAt && quiet > FAREWELL_AFTER_MS) endConversation('お別れのあいさつのあと');
  else if (quiet > IDLE_AFTER_MS) endConversation('しばらく静かだったので');
}

function conversationPayload() {
  finishTurn();
  if (!convo || !sessionId || !convo.turns.length) return null;
  return { sessionId, conversation: { ...convo, endedAt: new Date().toISOString() } };
}

async function endConversation(reason) {
  if (state !== 'talking' && state !== 'connecting') return;
  setState('closing');
  log(`会話を終わります(${reason})`);
  playSfx('sleep', 0.25);
  gen++;
  try { session?.close(); } catch {}
  session = null;
  stopPlayback();
  const payload = conversationPayload();
  convo = null;
  sessionId = null;
  sessionPerson = null;
  personKnown = false;
  thinking = 0;
  farewellAt = 0;
  if (payload) {
    try {
      const j = await postJson('/api/memory/end', payload);
      log(`要約: ${j.summary?.summary || '(記録のみ)'}`);
    } catch (err) {
      log(`記録できませんでした: ${err.message}`);
      // PCに届かなかった(通信の失敗)記録は、つながったときに送り直す。スマホだけ版では要約の失敗も記録に残るので送り直さない
      if (err instanceof TypeError) { pending.push(payload); savePending(); }
    }
  }
  preRoll = [];
  loudChunks = 0;
  faceArmed = !face.present; // 目の前の人がいったん離れるまでは、顔では話しかけない
  ttUI?.talkEnded();
  setState('idle', SLEEP_HINT);
}

// 送れなかった会話の記録は、スマホに置いておき、あとで送り直す
const PENDING_KEY = 'hakase.pendingRecords';
let pending = [];
try { pending = JSON.parse(localStorage.getItem(PENDING_KEY) || '[]'); } catch {}
function savePending() { try { localStorage.setItem(PENDING_KEY, JSON.stringify(pending.slice(-20))); } catch {} }
async function flushPending() {
  while (pending.length) {
    try { await postJson('/api/memory/end', pending[0]); } catch (err) { if (err instanceof TypeError) return; }
    pending.shift();
    savePending();
    log('送れていなかった会話の記録を送りました');
  }
}
setInterval(flushPending, 30000);
addEventListener('online', flushPending);

// タブが閉じられても、会話の記録は送っておく
addEventListener('pagehide', () => {
  const payload = state === 'talking' ? conversationPayload() : null;
  if (!payload) return;
  // スマホだけ版は閉じる間際に要約まで終えられないので、とっておいて次に開いたときに記録する
  if (standalone) { pending.push(payload); savePending(); return; }
  navigator.sendBeacon('/api/memory/end', new Blob([JSON.stringify(payload)], { type: 'application/json' }));
});

// スマホだけ版で、まだAPIキーが入っていなければ、公開ページに入れてあるキーを使う(合言葉なし)。
// キーが入っていない版(Androidアプリなど)では、設定画面へ案内する
let keyReady = !standalone || Boolean(getSettings().apiKey);
const keyLoading = keyReady ? Promise.resolve() : import('./lock.js?v=20261217203328').then(({ openPublicKey }) => openPublicKey()).then(async (apiKey) => {
  if (!apiKey) return;
  const { saveSettings } = await import('./settings.js?v=20261217203328');
  saveSettings({ apiKey });
  keyReady = true;
}).catch(() => {});
tapEl.addEventListener('click', async () => {
  if (!keyReady) await keyLoading;
  if (!keyReady) { location.href = 'settings.html'; return; }
  unlock();
});
setState('off');
faceEl.dataset.mood = 'sleepy';
if (DEMO) { tapEl.hidden = true; statusEl.textContent = ''; }
if (DEMO === 'speaking') ttUI?.say('こんにちは!たとまるはね、つくばのキャラクターだよ。きみのお名前を教えてくれるかな?');
animate();
scheduleBlink();
flushPending();
