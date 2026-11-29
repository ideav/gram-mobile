// Экран блокировки (#12): ввод PIN 4 знака, биометрия, «забыли код».
// WebView остаётся смонтированным под оверлеем — сессия живёт.
import React, { useEffect, useState } from 'react';
import { BackHandler, StyleSheet, Text, TouchableOpacity, View } from 'react-native';

const KEYS = ['1', '2', '3', '4', '5', '6', '7', '8', '9'];

export const PinScreen = ({
  biometryLabel,
  onUnlock,
  onBiometry,
  onForgot,
  verify,
}) => {
  const [digits, setDigits] = useState('');
  const [error, setError] = useState('');
  const [attemptsLeft, setAttemptsLeft] = useState(null);

  const push = async (d) => {
    if (digits.length >= 4) return;
    const next = digits + d;
    setDigits(next);
    setError('');
    if (next.length === 4) {
      // verify-обёртка ViewScreen учитывает попытки: cleared = лимит 5,
      // дальше полный сброс сессии (см. gate.registerFailure)
      const res = await verify(next);
      setDigits('');
      if (res.ok) {
        onUnlock();
        return;
      }
      if (res.cleared) {
        onForgot();
        return;
      }
      setError('Неверный код');
      setAttemptsLeft(res.attemptsLeft);
    }
  };

  // «Назад» на экране блокировки ничего не делает, наружу не выпускает.
  useEffect(() => {
    const sub = BackHandler.addEventListener('hardwareBackPress', () => true);
    return () => sub.remove();
  }, []);

  const biometry = async () => {
    if (await onBiometry()) onUnlock();
  };

  return (
    <View style={s.fill}>
      <Text style={s.title}>Введите код</Text>
      <View style={s.dots}>
        {[0, 1, 2, 3].map((i) => (
          <View key={i} style={[s.dot, digits.length > i && s.dotOn]} />
        ))}
      </View>
      <Text style={s.hint}>
        {error || (attemptsLeft != null ? `Осталось попыток: ${attemptsLeft}` : ' ')}
      </Text>
      <View style={s.pad}>
        {KEYS.map((k) => (
          <TouchableOpacity key={k} style={s.key} onPress={() => push(k)}>
            <Text style={s.keyText}>{k}</Text>
          </TouchableOpacity>
        ))}
        <TouchableOpacity style={s.key} onPress={biometry} disabled={!biometryLabel}>
          <Text style={[s.keyText, !biometryLabel && s.keyMuted]}>{biometryLabel ? '🔑' : ''}</Text>
        </TouchableOpacity>
        <TouchableOpacity style={s.key} onPress={() => push('0')}>
          <Text style={s.keyText}>0</Text>
        </TouchableOpacity>
        <TouchableOpacity style={s.key} onPress={() => setDigits(digits.slice(0, -1))}>
          <Text style={s.keyText}>⌫</Text>
        </TouchableOpacity>
      </View>
      <TouchableOpacity onPress={onForgot}>
        <Text style={s.forgot}>Забыли код?</Text>
      </TouchableOpacity>
    </View>
  );
};

const s = StyleSheet.create({
  // Поверх всего экрана, а не соседом WebView в колонке: иначе страница видна и
  // нажимается над замком.
  fill: {
    ...StyleSheet.absoluteFillObject,
    zIndex: 10,
    elevation: 10,
    backgroundColor: '#fff',
    alignItems: 'center',
    justifyContent: 'center',
  },
  title: { fontSize: 18, marginBottom: 18 },
  dots: { flexDirection: 'row', gap: 14 },
  dot: { width: 14, height: 14, borderRadius: 7, borderWidth: 1, borderColor: '#999' },
  dotOn: { backgroundColor: '#333', borderColor: '#333' },
  hint: { height: 18, marginTop: 12, color: '#a33' },
  pad: { flexDirection: 'row', flexWrap: 'wrap', width: 240, justifyContent: 'center' },
  key: { width: 80, height: 64, alignItems: 'center', justifyContent: 'center' },
  keyText: { fontSize: 26, color: '#222' },
  keyMuted: { color: '#ccc' },
  forgot: { marginTop: 24, color: '#555', textDecorationLine: 'underline' },
});

export default PinScreen;
