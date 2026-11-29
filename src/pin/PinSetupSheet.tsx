// Настройка быстрого входа (#12): установка/смена кода, порог блокировки,
// выключение. Открывается долгим нажатием на штамп сборки в правом нижнем углу
// (нативная точка входа; позже веб-интерфейс сможет звать её через postMessage).
import React, { useEffect, useState } from 'react';
import { Modal, StyleSheet, Text, TouchableOpacity, View } from 'react-native';
import { THRESHOLD_CHOICES } from './gate';

export const PinSetupSheet = ({
  visible,
  pinOn,
  thresholdMin,
  biometryLabel,
  onClose,
  onSetPin,
  onDisable,
  onSetThreshold,
}) => {
  const [changing, setChanging] = useState(false);
  const [step, setStep] = useState('enter');
  const [digits, setDigits] = useState('');
  const [firstPin, setFirstPin] = useState('');
  const [error, setError] = useState('');

  useEffect(() => {
    if (visible) {
      setChanging(false);
      setStep('enter');
      setDigits('');
      setFirstPin('');
      setError('');
    }
  }, [visible]);

  const push = (d) => {
    if (digits.length >= 4) return;
    const next = digits + d;
    setDigits(next);
    setError('');
    if (next.length === 4) {
      if (step === 'enter') {
        setFirstPin(next);
        setDigits('');
        setStep('confirm');
        return;
      }
      if (next !== firstPin) {
        setStep('enter');
        setDigits('');
        setFirstPin('');
        setError('Коды не совпали, начните заново');
        return;
      }
      onSetPin(next);
      onClose();
    }
  };

  const entering = !pinOn || changing;

  return (
    <Modal visible={visible} transparent animationType="slide" onRequestClose={onClose}>
      <View style={s.backdrop}>
        <View style={s.sheet}>
          {entering ? (
            <>
              <Text style={s.title}>{step === 'enter' ? 'Придумайте код (4 цифры)' : 'Повторите код'}</Text>
              <Text style={s.digits}>{digits.padEnd(4, '·')}</Text>
              <Text style={s.error}>{error || ' '}</Text>
              <View style={s.pad}>
                {['1','2','3','4','5','6','7','8','9'].map((k) => (
                  <TouchableOpacity key={k} style={s.key} onPress={() => push(k)}>
                    <Text style={s.keyText}>{k}</Text>
                  </TouchableOpacity>
                ))}
                <TouchableOpacity style={s.key} onPress={() => setDigits('')}>
                  <Text style={s.keyText}>C</Text>
                </TouchableOpacity>
                <TouchableOpacity style={s.key} onPress={() => push('0')}>
                  <Text style={s.keyText}>0</Text>
                </TouchableOpacity>
                <TouchableOpacity style={s.key} onPress={() => setDigits(digits.slice(0, -1))}>
                  <Text style={s.keyText}>⌫</Text>
                </TouchableOpacity>
              </View>
            </>
          ) : (
            <>
              <Text style={s.title}>Быстрый вход включён</Text>
              {biometryLabel ? <Text style={s.note}>Биометрия ({biometryLabel}) — кнопка на экране входа</Text> : null}
              <Text style={s.note}>Блокировка после</Text>
              <View style={s.row}>
                {THRESHOLD_CHOICES.map((m) => (
                  <TouchableOpacity
                    key={m}
                    style={[s.chip, m === thresholdMin && s.chipOn]}
                    onPress={() => onSetThreshold(m)}
                  >
                    <Text style={[s.chipText, m === thresholdMin && s.chipTextOn]}>{m} мин</Text>
                  </TouchableOpacity>
                ))}
              </View>
              <TouchableOpacity style={s.btn} onPress={() => { setChanging(true); setStep('enter'); setDigits(''); setFirstPin(''); }}>
                <Text style={s.btnText}>Сменить код</Text>
              </TouchableOpacity>
              <TouchableOpacity style={s.btn} onPress={onDisable}>
                <Text style={s.btnText}>Выключить код</Text>
              </TouchableOpacity>
              <TouchableOpacity style={[s.btn, s.btnGhost]} onPress={onClose}>
                <Text style={s.btnText}>Закрыть</Text>
              </TouchableOpacity>
            </>
          )}
        </View>
      </View>
    </Modal>
  );
};

const s = StyleSheet.create({
  backdrop: { flex: 1, backgroundColor: 'rgba(0,0,0,0.35)', justifyContent: 'flex-end' },
  sheet: { backgroundColor: '#fff', borderTopLeftRadius: 16, borderTopRightRadius: 16, padding: 20, alignItems: 'center' },
  title: { fontSize: 17, fontWeight: '600', marginBottom: 10 },
  digits: { fontSize: 28, letterSpacing: 6, marginBottom: 6 },
  error: { height: 18, color: '#a33' },
  note: { color: '#666', marginVertical: 4 },
  pad: { flexDirection: 'row', flexWrap: 'wrap', width: 240, justifyContent: 'center', marginTop: 8 },
  key: { width: 80, height: 56, alignItems: 'center', justifyContent: 'center' },
  keyText: { fontSize: 24, color: '#222' },
  row: { flexDirection: 'row', gap: 8, marginVertical: 10 },
  chip: { borderWidth: 1, borderColor: '#999', borderRadius: 14, paddingHorizontal: 14, paddingVertical: 6 },
  chipOn: { backgroundColor: '#333', borderColor: '#333' },
  chipText: { color: '#222' },
  chipTextOn: { color: '#fff' },
  btn: { borderWidth: 1, borderColor: '#999', borderRadius: 10, paddingVertical: 10, paddingHorizontal: 20, marginTop: 10, width: 220, alignItems: 'center' },
  btnGhost: { borderColor: 'transparent' },
  btnText: { fontSize: 15, color: '#222' },
});

export default PinSetupSheet;
