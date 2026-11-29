// Кэш offline-снапшота (#5798): ключ origin+db, последняя версия + savedAt,
// потолок обновления и потолок размера, полная чистка при выходе из сессии.
import AsyncStorage from '@react-native-async-storage/async-storage';
import * as store from '../src/offline/snapshotStore';

const snap = (over = {}) => ({
  db: 'db1',
  generated: '2026-11-29T10:00:00+03:00',
  meta: { '1075': { id: 1075, val: 'Заказы', field_attrs: { offline: true } } },
  rows: { '1075': { count: 1, rows: [{ i: 11, u: 1, o: 0, r: ['Заказ 1'] }] } },
  refs: {},
  menu: [],
  ...over,
});

beforeEach(async () => {
  await AsyncStorage.clear();
});

describe('validSnapshot — форма ответа GET /{db}/snapshot', () => {
  test('meta и rows обязательны, остальное — нет', () => {
    expect(store.validSnapshot(snap())).toBe(true);
    expect(store.validSnapshot(snap({ refs: undefined, menu: undefined }))).toBe(true);
    expect(store.validSnapshot(null)).toBe(false);
    expect(store.validSnapshot('x')).toBe(false);
    expect(store.validSnapshot(snap({ meta: undefined }))).toBe(false);
    expect(store.validSnapshot(snap({ rows: undefined }))).toBe(false);
    expect(store.validSnapshot(snap({ generated: 42 }))).toBe(false);
  });
});

describe('save/load — последняя версия + savedAt', () => {
  test('круговорот: сохранить → прочитать то же самое', async () => {
    expect(await store.saveSnapshot('https://ideav.ru', 'db1', snap())).toBe(true);
    const cached = await store.loadSnapshot('https://ideav.ru', 'db1');
    expect(cached.snapshot.generated).toBe('2026-11-29T10:00:00+03:00');
    expect(cached.snapshot.meta['1075'].val).toBe('Заказы');
    expect(cached.savedAt).toBeGreaterThan(0);
  });

  test('ключ по origin+db: другая база — другой кэш', async () => {
    await store.saveSnapshot('https://ideav.ru', 'db1', snap());
    await store.saveSnapshot('https://ideav.ru', 'db2', snap({ generated: 'g2' }));
    expect((await store.loadSnapshot('https://ideav.ru', 'db2')).snapshot.generated).toBe('g2');
    expect((await store.loadSnapshot('https://ideav.ru', 'db1')).snapshot.generated).not.toBe('g2');
    expect(await store.loadSnapshot('https://ai.ideav.online', 'db1')).toBeNull();
  });

  test('мусор и слишком большой ответ не кэшируются', async () => {
    expect(await store.saveSnapshot('https://ideav.ru', 'db1', { meta: {} })).toBe(false);
    const big = snap({ menu: ['x'.repeat(store.MAX_SNAPSHOT_CHARS)] });
    expect(await store.saveSnapshot('https://ideav.ru', 'db1', big)).toBe(false);
    expect(await store.loadSnapshot('https://ideav.ru', 'db1')).toBeNull();
  });

  test('битая запись в хранилище — null, не падение', async () => {
    await AsyncStorage.setItem('offline.snapshot.https://ideav.ru/db1', '{oops');
    expect(await store.loadSnapshot('https://ideav.ru', 'db1')).toBeNull();
  });
});

describe('shouldRefresh — не чаще раза в REFRESH_MIN_MS', () => {
  test('кэша нет — обновить', async () => {
    expect(await store.shouldRefresh('https://ideav.ru', 'db1')).toBe(true);
  });

  test('свежий снапшот — не обновлять', async () => {
    await store.saveSnapshot('https://ideav.ru', 'db1', snap());
    const { savedAt } = await store.loadSnapshot('https://ideav.ru', 'db1');
    expect(await store.shouldRefresh('https://ideav.ru', 'db1', savedAt + 1000)).toBe(false);
  });

  test('старше потолка — обновить', async () => {
    await store.saveSnapshot('https://ideav.ru', 'db1', snap());
    const { savedAt } = await store.loadSnapshot('https://ideav.ru', 'db1');
    expect(await store.shouldRefresh('https://ideav.ru', 'db1', savedAt + store.REFRESH_MIN_MS)).toBe(true);
  });
});

describe('forgetAllSnapshots — выход из сессии стирает все базы', () => {
  test('стирает только offline-снапшоты', async () => {
    await store.saveSnapshot('https://ideav.ru', 'db1', snap());
    await store.saveSnapshot('https://ai.ideav.online', 'db2', snap());
    await AsyncStorage.setItem('push.lastPair', '{"origin":"x"}');
    await store.forgetAllSnapshots();
    expect(await store.loadSnapshot('https://ideav.ru', 'db1')).toBeNull();
    expect(await store.loadSnapshot('https://ai.ideav.online', 'db2')).toBeNull();
    expect(await AsyncStorage.getItem('push.lastPair')).toBe('{"origin":"x"}');
  });
});
