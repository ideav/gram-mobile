// Модель offline-экрана (#5798): offline-таблицы из meta, записи с оверлеем
// черновиков (правка перекрывает значение из снапшота, новые — в конец),
// адреса пунктов меню. Формы снапшота — ideav/crm PR #5818.
import { offlineTables, buildRecords, buildModel, menuTargetUrl, menuOf } from '../src/offline/model';

const snapshot = (over = {}) => ({
  db: 'db1',
  generated: '2026-11-29T10:00:00+03:00',
  meta: {
    '1075': { id: 1075, val: 'Заказы', field_attrs: { offline: true }, reqs: [] },
    '18': { id: 18, val: 'Пользователи', field_attrs: {}, reqs: [] },
    '300': { id: 300, val: 'Позиции', field_attrs: { offline: true }, reqs: [] },
  },
  rows: {
    '1075': { count: 2, rows: [{ i: 11, u: 1, o: 0, r: ['Заказ 1'] }, { i: 12, u: 1, o: 0, r: ['Заказ 2'] }] },
    '300': { count: 2, rows: [{ i: 21, u: 11, o: 0, r: ['Позиция 1'] }, { i: 22, u: 11, o: 0, r: ['Позиция 2'] }] },
  },
  refs: {},
  menu: [{ id: 5, name: 'Заказы', url: 'orders', icon: '', params: '' }],
  ...over,
});

describe('offlineTables — только field_attrs.offline === true', () => {
  test('не-offline таблицы и цели ссылок в списке таблиц не участвуют', () => {
    const tables = offlineTables(snapshot());
    // порядок — по возрастанию id (JSON-ключи-числа всегда так обходятся)
    expect(tables.map((t) => t.id)).toEqual(['300', '1075']);
    expect(tables.find((t) => t.id === '1075').name).toBe('Заказы');
  });

  test('canCreate: корневая таблица — да, подчинённая — нет', () => {
    const tables = offlineTables(snapshot());
    expect(tables.find((t) => t.id === '1075').canCreate).toBe(true);
    expect(tables.find((t) => t.id === '300').canCreate).toBe(false);
  });

  test('пустые rows и битые записи не роняют', () => {
    const snap = snapshot({ rows: { '1075': { count: 0, rows: [] }, '300': { count: 1, rows: [null, { i: 21, u: 1, r: ['X'] }] } } });
    const tables = offlineTables(snap);
    expect(tables.map((t) => t.canCreate)).toEqual([true, true]);
    expect(tables.find((t) => t.id === '300').records).toHaveLength(1);
  });
});

describe('buildRecords — оверлей черновиков', () => {
  test('без черновиков — главное значение r[0]', () => {
    const records = buildRecords('1075', snapshot().rows['1075'].rows, []);
    expect(records.map((r) => r.value)).toEqual(['Заказ 1', 'Заказ 2']);
    expect(records.every((r) => r.draft === null)).toBe(true);
  });

  test('правка перекрывает значение из снапшота, oldValue сохранён', () => {
    const drafts = [{ qid: 'qe', kind: 'edit', tableId: '1075', objId: 11, value: 'Заказ 1 (правка)', at: 2, status: 'pending' }];
    const records = buildRecords('1075', snapshot().rows['1075'].rows, drafts);
    expect(records[0]).toMatchObject({ i: 11, value: 'Заказ 1 (правка)', draft: { kind: 'edit', oldValue: 'Заказ 1', status: 'pending' } });
    expect(records[1].value).toBe('Заказ 2');
    expect(records[1].draft).toBeNull();
  });

  test('две правки одной записи — видна последняя (LWW)', () => {
    const drafts = [
      { qid: 'qe1', kind: 'edit', tableId: '1075', objId: 11, value: 'раз', at: 1, status: 'pending' },
      { qid: 'qe2', kind: 'edit', tableId: '1075', objId: 11, value: 'два', at: 2, status: 'pending' },
    ];
    const records = buildRecords('1075', snapshot().rows['1075'].rows, drafts);
    expect(records[0].value).toBe('два');
    expect(records[0].draft.qid).toBe('qe2');
  });

  test('новые записи — в конец списка с черновиком new', () => {
    const drafts = [
      { qid: 'qn', kind: 'new', tableId: '1075', value: 'Заказ offline', at: 1, status: 'pending' },
      { qid: 'qother', kind: 'new', tableId: '300', value: 'Чужой таблицы', at: 1, status: 'pending' },
    ];
    const records = buildRecords('1075', snapshot().rows['1075'].rows, drafts);
    expect(records).toHaveLength(3);
    expect(records[2]).toMatchObject({ value: 'Заказ offline', draft: { kind: 'new', status: 'pending' } });
  });

  test('правка записи вне кэша (удалена на сервере / за потолком 5000) — видна в конце', () => {
    const drafts = [{ qid: 'qx', kind: 'edit', tableId: '1075', objId: 999, value: 'Правка мимо кэша', at: 1, status: 'pending' }];
    const records = buildRecords('1075', snapshot().rows['1075'].rows, drafts);
    expect(records).toHaveLength(3);
    expect(records[2]).toMatchObject({ i: 999, value: 'Правка мимо кэша', draft: { kind: 'edit', oldValue: '' } });
  });

  test('ошибочный черновик показывает ошибку', () => {
    const drafts = [{ qid: 'qerr', kind: 'edit', tableId: '1075', objId: 11, value: 'V', at: 1, status: 'error', error: 'нет доступа' }];
    const records = buildRecords('1075', snapshot().rows['1075'].rows, drafts);
    expect(records[0].draft).toMatchObject({ status: 'error', error: 'нет доступа' });
  });
});

describe('menuTargetUrl — адрес пункта меню', () => {
  test.each([
    ['orders', 'https://ideav.ru/db1/orders'],
    ['/orders', 'https://ideav.ru/db1/orders'],
    ['https://ideav.ru/db1/orders?x=1', 'https://ideav.ru/db1/orders?x=1'],
    ['', null],
    ['   ', null],
    [null, null],
  ])('%j → %j', (url, expected) => {
    expect(menuTargetUrl('https://ideav.ru', 'db1', url)).toBe(expected);
  });
});

describe('menuOf / buildModel', () => {
  test('меню роли: без url — перехода нет', () => {
    const menu = menuOf(snapshot({ menu: [{ id: 5, name: 'Заказы', url: 'orders' }, { id: 6, name: 'Отчёт', url: '' }] }));
    expect(menu[0]).toMatchObject({ id: 5, name: 'Заказы', url: 'orders' });
    expect(menu[1]).toMatchObject({ id: 6, url: null });
  });

  test('модель собирается: db, generated, меню, таблицы', () => {
    const m = buildModel(snapshot(), []);
    expect(m.db).toBe('db1');
    expect(m.generated).toBe('2026-11-29T10:00:00+03:00');
    expect(m.menu).toHaveLength(1);
    expect(m.tables.map((t) => t.id)).toEqual(['300', '1075']);
  });

  test('меню отсутствует и мусор в menu — пустой список', () => {
    expect(buildModel(snapshot({ menu: undefined }), []).menu).toEqual([]);
    expect(buildModel(snapshot({ menu: 'x' }), []).menu).toEqual([]);
  });

  test('кэша нет — модели нет (экран не показать)', () => {
    expect(buildModel(null, [])).toBeNull();
  });
});
