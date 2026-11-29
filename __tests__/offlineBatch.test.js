// Очередь черновиков → операции _m_batch (#5798). Контракт — docs/kb/crud.md:
// пакет ≤1000 операций, главное значение в t<tableId>, правка главного значения
// через save (set его не принимает, #5681), ответ — исход каждой операции по n.
import * as batch from '../src/offline/batch';

const draft = (over = {}) => ({
  qid: 'q1',
  kind: 'new',
  tableId: '1075',
  value: 'Заказ',
  at: 1,
  status: 'pending',
  ...over,
});

describe('opOf — черновик → операция пакета', () => {
  test('new: up=1, значение в t<tableId>', () => {
    expect(batch.opOf(draft())).toEqual({ op: 'new', id: 1075, up: 1, fields: { t1075: 'Заказ' } });
  });

  test('edit: save с тем же fields (set главное значение не принимает)', () => {
    expect(batch.opOf(draft({ kind: 'edit', objId: 11, value: 'Новое имя' })))
      .toEqual({ op: 'save', id: 11, fields: { t1075: 'Новое имя' } });
  });

  test.each([
    ['пустое значение', draft({ value: '' })],
    ['не-число tableId', draft({ tableId: 'заказы' })],
    ['edit без objId', draft({ kind: 'edit' })],
    ['не черновик', null],
    ['чужой kind', draft({ kind: 'del' })],
  ])('%s — операции нет', (_name, d) => {
    expect(batch.opOf(d)).toBeNull();
  });
});

describe('buildBatches — порядок очереди, потолок 1000, ошибки мимо', () => {
  test('qids параллельны операциям, порядок сохранён (LWW)', () => {
    const b = batch.buildBatches([
      draft({ qid: 'qa', value: 'A' }),
      draft({ qid: 'qb', kind: 'edit', objId: 11, value: 'B' }),
    ]);
    expect(b).toHaveLength(1);
    expect(b[0].qids).toEqual(['qa', 'qb']);
    expect(b[0].ops).toEqual([
      { op: 'new', id: 1075, up: 1, fields: { t1075: 'A' } },
      { op: 'save', id: 11, fields: { t1075: 'B' } },
    ]);
  });

  test('черновики с пометкой error в повтор не идут (сервер уже отказал явно)', () => {
    const b = batch.buildBatches([
      draft({ qid: 'qerr', status: 'error', error: 'нет доступа' }),
      draft({ qid: 'qok' }),
    ]);
    expect(b[0].qids).toEqual(['qok']);
  });

  test('битые черновики пропускаются, не ломая параллельность qids/ops', () => {
    const b = batch.buildBatches([draft({ qid: 'qbad', tableId: 'xx' }), draft({ qid: 'qgood' })]);
    expect(b[0].qids).toEqual(['qgood']);
    expect(b[0].ops).toHaveLength(1);
  });

  test('пакеты ≤ BATCH_OPS_LIMIT, очередь режется по порядку', () => {
    const many = Array.from({ length: batch.BATCH_OPS_LIMIT + 25 }, (_, i) =>
      draft({ qid: 'q' + i, value: 'V' + i }),
    );
    const b = batch.buildBatches(many);
    expect(b).toHaveLength(2);
    expect(b[0].ops).toHaveLength(batch.BATCH_OPS_LIMIT);
    expect(b[1].ops).toHaveLength(25);
    expect(b[0].qids[0]).toBe('q0');
    expect(b[1].qids[0]).toBe('q' + batch.BATCH_OPS_LIMIT);
  });

  test('свой предел меньше серверного — режется по нему', () => {
    const many = Array.from({ length: 5 }, (_, i) => draft({ qid: 'q' + i }));
    expect(batch.buildBatches(many, 2)).toHaveLength(3);
  });

  test('пустая очередь — ни одного пакета', () => {
    expect(batch.buildBatches([])).toEqual([]);
  });
});

describe('parseBatchResults — n → qid по ответу сервера', () => {
  const b = {
    qids: ['qa', 'qb', 'qc'],
    ops: [
      { op: 'new', id: 1075, up: 1, fields: { t1075: 'A' } },
      { op: 'save', id: 11, fields: { t1075: 'B' } },
      { op: 'new', id: 1075, up: 1, fields: { t1075: 'C' } },
    ],
  };

  test('ok / отказ / ok с warnings (занятое главное значение, #5735)', () => {
    const r = batch.parseBatchResults(b, {
      results: [
        { n: 0, op: 'new', id: 500001, ok: true },
        { n: 1, op: 'save', id: 11, ok: false, error: 'нет доступа к реквизиту' },
        { n: 2, op: 'new', id: 777, ok: true, warnings: 'Запись уже существует' },
      ],
    });
    expect(r).toEqual([
      { qid: 'qa', ok: true, id: 500001, warnings: undefined },
      { qid: 'qb', ok: false, error: 'нет доступа к реквизиту' },
      { qid: 'qc', ok: true, id: 777, warnings: 'Запись уже существует' },
    ]);
  });

  test('ответа нет целиком (сеть, 401) — все операции не отправлены', () => {
    const r = batch.parseBatchResults(b, null);
    expect(r).toHaveLength(3);
    expect(r.every((x) => x.ok === false)).toBe(true);
  });

  test('без результата своей операции — отказ', () => {
    const r = batch.parseBatchResults(b, { results: [{ n: 0, op: 'new', id: 1, ok: true }] });
    expect(r[0].ok).toBe(true);
    expect(r[1].ok).toBe(false);
    expect(r[2].ok).toBe(false);
  });

  test('отказ без текста — нейтральное сообщение', () => {
    const r = batch.parseBatchResults(b, { results: [{ n: 1, op: 'save', id: 11, ok: false }] });
    expect(r[1].error).toBe('отказано');
  });

  test('результат ищется по n, а не по позиции в массиве', () => {
    const r = batch.parseBatchResults(b, { results: [{ n: 2, op: 'new', id: 9, ok: true }] });
    expect(r[2]).toMatchObject({ qid: 'qc', ok: true, id: 9 });
    expect(r[0].ok).toBe(false);
  });
});
