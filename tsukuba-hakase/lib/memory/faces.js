// 顔の特徴(ブラウザの face-api が出す128個の数)を人物ごとに保存し、照合する。
// 顔の写真そのものは保存しない。
import { nowIso } from './store.js?v=20261130030027';

export const DESCRIPTOR_LENGTH = 128;
const MAX_FACES_PER_PERSON = 10;
// face-api の距離の目安: 同じ人はおよそ 0.4 以下、0.6 を超えると別人のことが多い
export const FACE_MATCH = Number(globalThis.process?.env?.FACE_MATCH || 0.45); // これ以下なら本人とみなす
export const FACE_MAYBE = Number(globalThis.process?.env?.FACE_MAYBE || 0.55); // これ以下なら「たぶん本人」として確かめる

export function validDescriptor(d) {
  return Array.isArray(d) && d.length === DESCRIPTOR_LENGTH && d.every((x) => typeof x === 'number' && Number.isFinite(x));
}

export function distance(a, b) {
  let s = 0;
  for (let i = 0; i < a.length; i++) s += (a[i] - b[i]) ** 2;
  return Math.sqrt(s);
}

// 一番近い人を探す。{ status: 'match' | 'maybe' | 'unknown', personId?, name?, distance? }
export async function matchFace(store, descriptor) {
  if (!validDescriptor(descriptor)) throw new Error('bad descriptor');
  let best = null;
  for (const p of await store.listPeople()) {
    for (const f of p.faces || []) {
      const d = distance(descriptor, f.v);
      if (!best || d < best.distance) best = { personId: p.id, name: p.name, distance: d };
    }
  }
  if (!best || best.distance > FACE_MAYBE) return { status: 'unknown', distance: best?.distance ?? null };
  return { status: best.distance <= FACE_MATCH ? 'match' : 'maybe', ...best };
}

// 人物に顔を足す。多すぎたら古いものから消す(髪型や眼鏡の変化に追いつくため)。
export async function enrollFace(store, personId, descriptor) {
  if (!validDescriptor(descriptor)) throw new Error('bad descriptor');
  const p = await store.getPerson(personId);
  if (!p) throw new Error(`person not found: ${personId}`);
  p.faces = [...(p.faces || []), { v: descriptor.map((x) => Math.round(x * 1e5) / 1e5), at: nowIso() }]
    .slice(-MAX_FACES_PER_PERSON);
  await store.savePerson(p);
  return p.faces.length;
}

export async function forgetFaces(store, personId) {
  const p = await store.getPerson(personId);
  if (!p) return false;
  p.faces = [];
  await store.savePerson(p);
  return true;
}
