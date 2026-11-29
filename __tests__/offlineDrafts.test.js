// Очередь черновиков offline-режима (#5798): порядок очереди = порядок применения
// (LWW), из очереди уходит только применённое (ok сервера), отказы остаются с пометкой.
import AsyncStorage from '@react-native-async-storage/async-storage';
import * as drafts from '../src/offline/drafts';

const ORIGIN = 'https://ideav.ru';
const DB = 'db1';

beforeEach(async () => {
  await AsyncStorage.clear();
});

describe('newQid', () => {
  test('уникален и непуст', () => {
    const seen = new Set();
    for (let i = 0; i < 100; i++) seen.add(drafts.newQid());
    expect(seen.size).toBe(100);
    expect(drafts.newQid(1600000000000)).toMatch(/^q/);
  });
});

describe('normalizeDraft — битая запись не роняет очередь', () => {
  test('валидный черновик проходит', () => {
    expect(drafts.normalizeDraft({ qid: 'q1', kind: 'new', tableId: '1075', value: 'X', at: 1, status: 'pending' }))
      .toMatchObject({ qid: 'q1', kind: 'new' });
    expect(drafts.normalizeDraft({ qid: 'q2', kind: 'edit', tableId: '1075', objId: '11', value: 'Y', at: 1, status: 'error' }))
      .toMatchObject({ objId: 11, status: 'error' });
  });

  test.each([
    [null],
    ['x'],
    [{ kind: 'del', tableId: '1', value: 'X', qid: 'q', status: 'pending' }],
    [{ qid: '', kind: 'new', tableId: '1', value: 'X', status: 'pending' }],
    [{ qid: 'q', kind: 'new', tableId: '', value: 'X', status: 'pending' }],
    [{ qid: 'q', kind: 'new', tableId: '1', value: 'X', status: 'зомби' }],
    [{ qid: 'q', kind: 'edit', tableId: '1', value: 'X', status: 'pending' }], // edit без objId
  ])('%j → null', (v) => {
    expect(drafts.normalizeDraft(v)).toBeNull();
  });
});

describe('addDraft — в конец очереди, пустое значение не черновик', () => {
  test('new и edit добавляются, значение обрезается', async () => {
    const q1 = await drafts.addDraft(ORIGIN, DB, { kind: 'new', tableId: '1075', value: '  Заказ  ' });
    expect(q1).toHaveLength(1);
    expect(q1[0]).toMatchObject({ kind: 'new', tableId: '1075', value: 'Заказ', status: 'pending' });
    const q2 = await drafts.addDraft(ORIGIN, DB, { kind: 'edit', tableId: '1075', objId: 11, value: 'Заказ 1 исправлен' });
    expect(q2).toHaveLength(2);
    expect(q2[1]).toMatchObject({ kind: 'edit', objId: 11 });
    expect(await drafts.listDrafts(ORIGIN, DB)).toHaveLength(2);
  });

  test('пустая/пробельная строка — очередь не меняется', async () => {
    await drafts.addDraft(ORIGIN, DB, { kind: 'new', tableId: '1075', value: 'Заказ' });
    const q = await drafts.addDraft(ORIGIN, DB, { kind: 'new', tableId: '1075', value: '   ' });
    expect(q).toHaveLength(1);
  });

  test('очереди разных баз не пересекаются', async () => {
    await drafts.addDraft(ORIGIN, 'db1', { kind: 'new', tableId: '1075', value: 'A' });
    await drafts.addDraft(ORIGIN, 'db2', { kind: 'new', tableId: '18', value: 'B' });
    expect(await drafts.listDrafts(ORIGIN, 'db1')).toHaveLength(1);
    expect(await drafts.listDrafts(ORIGIN, 'db2')).toHaveLength(1);
  });
});

describe('settleResults — только применённое уходит из очереди', () => {
  test('ok → удалён; отказ → помечен с текстом ошибки; чужой qid игнорируется', async () => {
    const first = await drafts.addDraft(ORIGIN, DB, { kind: 'new', tableId: '1075', value: 'A' });
    await drafts.addDraft(ORIGIN, DB, { kind: 'edit', tableId: '1075', objId: 11, value: 'B' });
    const q = await drafts.addDraft(ORIGIN, DB, { kind: 'new', tableId: '1075', value: 'C' });
    expect(q).toHaveLength(3);
    const qidA = first[0].qid, qidB = q[1].qid;

    const after = await drafts.settleResults(ORIGIN, DB, [
      { qid: qidA, ok: true },
      { qid: qidB, ok: false, error: 'нет доступа к реквизиту' },
      { qid: 'qчужой', ok: true },
    ]);
    expect(after).toHaveLength(2);
    expect(after[0]).toMatchObject({ qid: qidB, status: 'error', error: 'нет доступа к реквизиту' });
    expect(after[1].status).toBe('pending');
    expect(await drafts.listDrafts(ORIGIN, DB)).toHaveLength(2);
  });

  test('нет результатов (батч не дошёл) — очередь не тронута', async () => {
    const q = await drafts.addDraft(ORIGIN, DB, { kind: 'new', tableId: '1075', value: 'A' });
    const after = await drafts.settleResults(ORIGIN, DB, []);
    expect(after).toHaveLength(1);
    expect(after[0].status).toBe('pending');
    expect(after[0].qid).toBe(q[0].qid);
  });

  test('ok:true с warnings остаётся применённым (запись уже существовала, #5735)', async () => {
    const q = await drafts.addDraft(ORIGIN, DB, { kind: 'new', tableId: '1075', value: 'A' });
    const after = await drafts.settleResults(ORIGIN, DB, [{ qid: q[0].qid, ok: true }]);
    expect(after).toHaveLength(0);
  });
});

describe('drop/clear/forgetAll', () => {
  test('dropDraft удаляет по qid', async () => {
    const q = await drafts.addDraft(ORIGIN, DB, { kind: 'new', tableId: '1075', value: 'A' });
    const after = await drafts.dropDraft(ORIGIN, DB, q[0].qid);
    expect(after).toHaveLength(0);
  });

  test('clearDrafts опустошает базу', async () => {
    await drafts.addDraft(ORIGIN, DB, { kind: 'new', tableId: '1075', value: 'A' });
    expect(await drafts.clearDrafts(ORIGIN, DB)).toHaveLength(0);
    expect(await drafts.listDrafts(ORIGIN, DB)).toHaveLength(0);
  });

  test('forgetAllDrafts стирает все базы, чужие ключи не трогает', async () => {
    await drafts.addDraft(ORIGIN, 'db1', { kind: 'new', tableId: '1075', value: 'A' });
    await drafts.addDraft(ORIGIN, 'db2', { kind: 'new', tableId: '18', value: 'B' });
    await AsyncStorage.setItem('offline.snapshot.https://ideav.ru/db1', '{}');
    await drafts.forgetAllDrafts();
    expect(await drafts.listAllDrafts()).toHaveLength(0);
    expect(await AsyncStorage.getItem('offline.snapshot.https://ideav.ru/db1')).toBe('{}');
  });

  test('listAllDrafts собирает по всем базам', async () => {
    await drafts.addDraft(ORIGIN, 'db1', { kind: 'new', tableId: '1075', value: 'A' });
    await drafts.addDraft('https://ai.ideav.online', 'db2', { kind: 'new', tableId: '18', value: 'B' });
    expect(await drafts.listAllDrafts()).toHaveLength(2);
  });
});
