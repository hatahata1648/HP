// 「設定」「記録」画面の合言葉。合言葉そのものは書かず、PBKDF2 で作った値だけを置いて照合する。
// 合言葉を変えるときは: node scripts/hash-password.js 新しい合言葉 → 出てきた2行で下の SALT と HASH を置き換える。
// 注意: 画面の鍵なので、記録そのものを暗号化するものではない(記録はもともと各スマホの中にしかない)。
const SALT = '9b7fcb29455185a04b80012ff55b031a';
const HASH = '08c97cfc5aa019ba5b3c901b35c267509f0aebc54bfcd0390e2527f68fcb7547';
const ITERATIONS = 300000;
const KEY = 'hakase.unlocked';

async function derive(pass) {
  const enc = new TextEncoder();
  const base = await crypto.subtle.importKey('raw', enc.encode(pass), 'PBKDF2', false, ['deriveBits']);
  const salt = Uint8Array.from(SALT.match(/../g), (h) => parseInt(h, 16));
  const bits = await crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt, iterations: ITERATIONS }, base, 256);
  return Array.from(new Uint8Array(bits), (b) => b.toString(16).padStart(2, '0')).join('');
}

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
      <a href="./">博士に戻る</a>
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
      resolve();
    });
  });
  box.remove();
  style.remove();
  document.body.classList.remove('locked');
}
