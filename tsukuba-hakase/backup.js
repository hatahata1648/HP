// 記録の書き出し(スマホだけ版)。
//   Androidアプリ: アプリの中に一度保存して、共有メニュー(Googleドライブ、メールなど)で渡す
//   ブラウザ・ホーム画面アプリ: 共有メニューが使えれば共有、だめならファイルとしてダウンロード
export async function saveBackup(dump, prefix = 'tsukuba-hakase') {
  const name = `${prefix}-${new Date().toISOString().slice(0, 10)}.json`;
  const text = JSON.stringify(dump, null, 2);
  const cap = globalThis.Capacitor?.Plugins;
  if (cap?.Filesystem && cap?.Share) {
    const { uri } = await cap.Filesystem.writeFile({ path: name, data: text, directory: 'CACHE', encoding: 'utf8' });
    await cap.Share.share({ title: 'つくば博士の記録', files: [uri] });
    return;
  }
  const file = new File([text], name, { type: 'application/json' });
  if (navigator.canShare?.({ files: [file] })) {
    try { await navigator.share({ files: [file], title: 'つくば博士の記録' }); return; } catch (err) { if (err.name === 'AbortError') return; }
  }
  const a = document.createElement('a');
  a.href = URL.createObjectURL(file);
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 10000);
}
