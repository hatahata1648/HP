// npm run build:app が作ったファイル。スマホだけで動く版。
export const STANDALONE = true;
// 公開する画面には入れない。Androidアプリでは app/inject-key.js が APK の中だけで書き換える。
export const DEFAULT_API_KEY = '';
