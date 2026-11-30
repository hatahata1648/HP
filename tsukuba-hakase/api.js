// 記憶や会話の準備(/api/...)の窓口。
//   PCのサーバーから開いたとき: そのままサーバーに送る
//   スマホだけで動かすとき:     スマホの中(local-backend.js)で処理する
import { STANDALONE } from './config.js?v=20261130044355';

// PCのサーバーで「スマホだけ版」を試すときは ?standalone=1 で開く(?standalone=0 で戻す)
const flag = new URLSearchParams(location.search).get('standalone');
try { if (flag === '1') localStorage.setItem('hakase.standalone', '1'); if (flag === '0') localStorage.removeItem('hakase.standalone'); } catch {}
export const standalone = STANDALONE || (() => { try { return localStorage.getItem('hakase.standalone') === '1'; } catch { return false; } })();

let local = null;
const loadLocal = () => (local ??= import('./local-backend.js?v=20261130044355'));

// fetch と同じ形(Response)で返す
export async function apiFetch(path, opts = {}) {
  if (!standalone) return fetch(path, opts);
  const { localApi } = await loadLocal();
  const url = new URL(path, location.href);
  let body = {};
  if (opts.body) body = typeof opts.body === 'string' ? JSON.parse(opts.body) : opts.body;
  const r = await localApi(opts.method || 'GET', url.pathname, url.searchParams, body);
  return new Response(JSON.stringify(r.body), { status: r.status, headers: { 'Content-Type': 'application/json' } });
}
