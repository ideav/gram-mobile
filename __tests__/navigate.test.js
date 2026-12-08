import { navigateStep } from '../src/screens/View/navigate';

describe('navigateStep: source меняется только по команде', () => {
  const A = 'https://ai.ideav.online/zhalninarech';
  const B = 'https://ai.ideav.online/my';

  it('новый адрес — новый source', () => {
    expect(navigateStep(null, null, A)).toEqual({ kind: 'source', source: { uri: A } });
    expect(navigateStep({ uri: B }, B, A)).toEqual({ kind: 'source', source: { uri: A } });
  });

  it('уже на этой странице — ничего', () => {
    expect(navigateStep({ uri: A }, A, A)).toEqual({ kind: 'none' });
  });

  it('source тот же, страница ушла — переход скриптом', () => {
    const s = navigateStep({ uri: A }, B, A);
    expect(s.kind).toBe('jump');
    expect(s.script).toBe(`location.href=${JSON.stringify(A)};true;`);
  });

  it('кавычки в адресе не ломают скрипт', () => {
    const u = "https://ai.ideav.online/x?q=';alert(1)//";
    const s = navigateStep({ uri: u }, B, u);
    expect(s.script).toBe(`location.href=${JSON.stringify(u)};true;`);
  });
});
