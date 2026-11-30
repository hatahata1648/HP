// つくば博士 顔の見張り役(ブラウザ側)。
// カメラの映像から、人がいるか、誰かを調べる。顔の写真はどこにも送らず、128個の数(特徴)だけをサーバー(スマホだけ版ではスマホの中の記憶)で照合する。
//
//   import { startFaceWatch } from './face.js?v=20261130045143';
//   const watch = await startFaceWatch(videoEl, { onFace: ({ present, personId, name, status, descriptor }) => { ... } });
//   watch.latestDescriptor()  // いま見えている顔の特徴(登録用)
//   watch.stop()
//
// face-api(MIT, @vladmandic/face-api 1.7.15)と重みは public/vendor/ と public/models/ に置いてある。
import * as faceapi from './vendor/face-api.esm.js?v=20261130045143';
import { apiFetch } from './api.js?v=20261130045143';

const MODEL_URL = new URL('./models/', import.meta.url).href;
let loading = null;

export function loadFaceModels() {
  loading ??= (async () => {
    await faceapi.tf.ready();
    await Promise.all([
      faceapi.nets.tinyFaceDetector.loadFromUri(MODEL_URL),
      faceapi.nets.faceLandmark68Net.loadFromUri(MODEL_URL),
      faceapi.nets.faceRecognitionNet.loadFromUri(MODEL_URL),
    ]);
  })();
  return loading;
}

const detectorOptions = new faceapi.TinyFaceDetectorOptions({ inputSize: 320, scoreThreshold: 0.5 });

// 画像・映像の一番大きな顔の特徴を返す。顔がなければ null。
export async function describeFace(input, { minFaceSize = 80 } = {}) {
  await loadFaceModels();
  const results = await faceapi.detectAllFaces(input, detectorOptions).withFaceLandmarks().withFaceDescriptors();
  const big = results
    .filter((r) => r.detection.box.width >= minFaceSize)
    .sort((a, b) => b.detection.box.area - a.detection.box.area)[0];
  return big ? { descriptor: Array.from(big.descriptor), box: big.detection.box, score: big.detection.score } : null;
}

const average = (ds) => ds[0].map((_, i) => ds.reduce((s, d) => s + d[i], 0) / ds.length);

async function matchOnServer(descriptor) {
  const res = await apiFetch('/api/memory/face/match', { method: 'POST', body: JSON.stringify({ descriptor }) });
  if (!res.ok) throw new Error(`face match failed: ${res.status}`);
  return res.json();
}

// カメラの映像を見張り、人が来た・去った・誰か分かったときに onFace を呼ぶ。
//   present: 顔が見えているか
//   status: 'match'(本人)/ 'maybe'(たぶん本人。確かめる)/ 'unknown'(知らない人)
//   personId, name: match か maybe のとき
//   descriptor: 照合に使った特徴(数フレームの平均)
// videoEl は app.js がカメラをつないだ <video>。intervalMs ごとに1回調べる。
// onBox: 毎回の見張りで、一番大きな顔の位置 { cx, cy, size }(映像に対する 0〜1)か、見えなければ null を渡す(視線用)。
export async function startFaceWatch(videoEl, { onFace, onBox, intervalMs = 700, framesToAverage = 3, goneAfterMs = 4000 } = {}) {
  await loadFaceModels();
  let stopped = false, timer = null;
  let present = false, lastSeen = 0, recent = [], identified = null, latest = null;

  const emit = (info) => { try { onFace?.(info); } catch (e) { console.error(e); } };

  async function tick() {
    if (stopped) return;
    try {
      if (videoEl.readyState >= 2) {
        const face = await describeFace(videoEl);
        const now = performance.now();
        const vw = videoEl.videoWidth || 1, vh = videoEl.videoHeight || 1;
        try { onBox?.(face ? { cx: (face.box.x + face.box.width / 2) / vw, cy: (face.box.y + face.box.height / 2) / vh, size: face.box.width / vw } : null); } catch {}
        if (face) {
          lastSeen = now;
          latest = face.descriptor;
          recent = [...recent, face.descriptor].slice(-framesToAverage);
          if (!present) { present = true; identified = null; emit({ present: true, status: 'pending' }); }
          // 数フレームそろったら照合。確かに分かるまで(match)続ける
          if (recent.length >= framesToAverage && identified?.status !== 'match') {
            const descriptor = average(recent);
            const r = await matchOnServer(descriptor);
            if (r.status !== identified?.status || r.personId !== identified?.personId) {
              identified = r;
              emit({ present: true, status: r.status, personId: r.personId || null, name: r.name || null, distance: r.distance, descriptor });
            }
          }
        } else if (present && now - lastSeen > goneAfterMs) {
          present = false; recent = []; identified = null;
          emit({ present: false, status: 'gone', personId: null, descriptor: null });
        }
      }
    } catch (e) {
      console.error(e);
    }
    if (!stopped) timer = setTimeout(tick, intervalMs);
  }
  tick();

  return {
    stop() { stopped = true; clearTimeout(timer); },
    latestDescriptor: () => (recent.length ? average(recent) : latest),
    get present() { return present; },
  };
}
