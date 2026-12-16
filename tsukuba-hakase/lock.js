// 「設定」「記録」画面の合言葉。合言葉そのものは書かず、PBKDF2 で作った値だけを置いて照合する。
// 合言葉を変えるときは: node scripts/hash-password.js 新しい合言葉 → 出てきた2行で下の SALT と HASH を置き換える。
// 注意: 画面の鍵なので、記録そのものを暗号化するものではない(記録はもともと各スマホの中にしかない)。
const SALT = '9b7fcb29455185a04b80012ff55b031a';
const HASH = '08c97cfc5aa019ba5b3c901b35c267509f0aebc54bfcd0390e2527f68fcb7547';
const ITERATIONS = 300000;
// 最初から入れておくAPIキーを合言葉で暗号化したもの(scripts/encrypt-key.js で作る)。null なら入れない
const DEFAULT_KEY_BOX = { salt: '17700081b529ce798d4299cb41372d2b', iv: '0670f116ec52e896b8f26d99', data: '325996b9dfd1c71c9b23fdc8b8eb73ebea74cf185268808544258dd0a791cd7a2627ea38fc923966f4024d4c2ff05e5cac2f84a30bba07b28d4e82894e780699694b60e52c' };
// 合言葉なしで会話に使うキー(大内さんの希望で、公開ページはだれでも会話できる)。下の決まった文字列で開く。
// これは見えにくくしているだけで、ページを調べればキーは取り出せる。Google Cloud でキーの使える場所を絞っておくこと。
const OPEN_KEY_BOX = { salt: '100d31feb5cd0ff81544862f7a726c36', iv: '84fd2d560446796f19b67e07', data: 'ab7ed705dd25d6bd81f195221b69ccf46d07eebfb2bf97c1a83a9c20e76df6b327de4becf95dd9088eac33629030711e3346f27adf0effcc74b246125039e86f6fe1882174' };
const OPEN_PASS = 'tsukuba-hakase-open-v1';
const KEY = 'hakase.unlocked';

async function derive(pass) {
  const enc = new TextEncoder();
  const base = await crypto.subtle.importKey('raw', enc.encode(pass), 'PBKDF2', false, ['deriveBits']);
  const salt = Uint8Array.from(SALT.match(/../g), (h) => parseInt(h, 16));
  const bits = await crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt, iterations: ITERATIONS }, base, 256);
  return Array.from(new Uint8Array(bits), (b) => b.toString(16).padStart(2, '0')).join('');
}

const fromHex = (h) => Uint8Array.from(h.match(/../g), (x) => parseInt(x, 16));

// 合言葉で箱を開けて、APIキーを取り出す。開けられなければ null
async function openKeyBox(pass, box = DEFAULT_KEY_BOX) {
  if (!box) return null;
  try {
    const base = await crypto.subtle.importKey('raw', new TextEncoder().encode(pass), 'PBKDF2', false, ['deriveKey']);
    const key = await crypto.subtle.deriveKey({ name: 'PBKDF2', hash: 'SHA-256', salt: fromHex(box.salt), iterations: ITERATIONS },
      base, { name: 'AES-GCM', length: 256 }, false, ['decrypt']);
    const plain = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: fromHex(box.iv) }, key, fromHex(box.data));
    return new TextDecoder().decode(plain);
  } catch { return null; }
}

// 会話用のキー(合言葉なし)。入っていなければ null
export const openPublicKey = () => openKeyBox(OPEN_PASS, OPEN_KEY_BOX);

const unlocked = () => { try { return sessionStorage.getItem(KEY) === HASH; } catch { return false; } };

// 合言葉が合うまで画面の中身を隠す。合えば、アプリ(タブ)を閉じるまでは聞き直さない。
export async function requireUnlock() {
  if (unlocked()) return;
  document.body.classList.add('locked');
  const style = document.createElement('style');
  style.textContent = `
    body.locked > :not(.lockbox) { display: none !important; }
    .lockbox { position: fixed; inset: 0; display: grid; place-items: center; padding: 16px; background: #17151c; color: #f4ecdc; z-index: 10;
               font: 17px/1.7 "Hiragino Sans", "Noto Sans JP", system-ui, sans-serif; }
    .lockbox form { width: min(100%, 380px); display: grid; gap: 12px; text-align: center; }
    .lockbox img { width: 72px; height: 72px; margin: 0 auto; }
    .lockbox input { font: inherit; padding: 12px 14px; border-radius: 10px; border: 1px solid #34303c; background: #211e28; color: inherit; text-align: center; }
    .lockbox button { font: inherit; font-weight: 700; min-height: 52px; border: 0; border-radius: 12px; background: #a796e0; color: #17151c; }
    .lockbox a { color: #a39cae; font-size: 15px; }
    .lockbox .msg { min-height: 1.7em; margin: 0; color: #f2b8b5; }`;
  document.head.append(style);
  const box = document.createElement('div');
  box.className = 'lockbox';
  box.innerHTML = `<form>
      <img src="icon.svg" alt="">
      <label for="lockpass">合言葉を入れてください</label>
      <input id="lockpass" type="password" autocomplete="current-password" autocapitalize="off" spellcheck="false">
      <p class="msg" role="status"></p>
      <button type="submit">開く</button>
      <a href="./">たとまるに戻る</a>
    </form>`;
  document.body.append(box);
  const input = box.querySelector('input'), msg = box.querySelector('.msg');
  input.focus();
  await new Promise((resolve) => {
    box.querySelector('form').addEventListener('submit', async (e) => {
      e.preventDefault();
      msg.textContent = '';
      if (await derive(input.value) !== HASH) { msg.textContent = '合言葉がちがいます'; input.select(); return; }
      try { sessionStorage.setItem(KEY, HASH); } catch {}
      // まだAPIキーが入っていないスマホなら、最初から用意してあるキーを入れる
      const { getSettings, saveSettings } = await import('./settings.js?v=20261216041907');
      if (!getSettings().apiKey) {
        const apiKey = await openKeyBox(input.value);
        if (apiKey) saveSettings({ apiKey });
      }
      resolve();
    });
  });
  box.remove();
  style.remove();
  document.body.classList.remove('locked');
}
