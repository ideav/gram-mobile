// Offline-экран (#5798): меню роли, offline-таблицы и их записи из кэша
// снапшота, черновики с очередью. Нативный RN-экран, не инжект HTML. Показ
// поверх WebView (PIN-экран выше — гейт не обходится); «Повторить» возвращает
// пользователя в онлайн-поток.
import React, { useMemo, useState } from 'react';
import {
  FlatList,
  Modal,
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import type { Snapshot } from './snapshotStore';
import type { Draft } from './drafts';
import { buildModel, menuTargetUrl } from './model';
import type { OfflineRecord } from './model';

type Props = {
  origin: string;
  db: string;
  snapshot: Snapshot;
  queue: Draft[];
  flushNote: string | null;
  onRetry: () => void;
  onBack: () => void;
  onMenuPress: (url: string) => void;
  onCreate: (tableId: string, value: string) => void;
  onEdit: (tableId: string, objId: number, value: string) => void;
  onDropDraft: (qid: string) => void;
};

const draftBadge = (r: OfflineRecord): string => {
  if (!r.draft) return '';
  if (r.draft.status === 'error') return `ошибка: ${r.draft.error || 'отказано'}`;
  return r.draft.kind === 'new' ? 'черновик — не отправлено' : 'правка — не отправлено';
};

export default function OfflineScreen(props: Props) {
  const insets = useSafeAreaInsets();
  const model: OfflineModel | null = useMemo(
    () => buildModel(props.snapshot, props.queue),
    [props.snapshot, props.queue],
  );
  const [tableId, setTableId] = useState<string | null>(null);
  const [newName, setNewName] = useState('');
  const [editing, setEditing] = useState<OfflineRecord | null>(null);
  const [editText, setEditText] = useState('');

  if (!model) return null;
  const table = tableId ? model.tables.find((t) => t.id === tableId) || null : null;
  const pending = props.queue.filter((d) => d.status !== 'error').length;
  const generated = (() => {
    const d = new Date(model.generated);
    return Number.isNaN(d.getTime()) ? model.generated : d.toLocaleString('ru-RU');
  })();

  const create = () => {
    if (!table || !newName.trim()) return;
    props.onCreate(table.id, newName.trim());
    setNewName('');
  };

  const openEdit = (r: OfflineRecord) => {
    if (r.draft && r.draft.kind === 'new') return; // новый черновик не редактируется — только удалить
    setEditing(r);
    setEditText(r.value);
  };
  const saveEdit = () => {
    if (editing && editText.trim() && table) props.onEdit(table.id, editing.i, editText.trim());
    setEditing(null);
    setEditText('');
  };

  const renderRecord = ({ item }: { item: OfflineRecord }) => (
    <View style={styles.row}>
      <TouchableOpacity style={styles.rowBody} onPress={() => openEdit(item)} activeOpacity={0.6}>
        <Text style={styles.rowTitle} numberOfLines={2}>{item.value}</Text>
        {!!item.draft && (
          <Text style={item.draft.status === 'error' ? styles.badgeError : styles.badge}>
            {draftBadge(item)}
          </Text>
        )}
      </TouchableOpacity>
      {!!item.draft && (
        <TouchableOpacity style={styles.rowDrop} onPress={() => props.onDropDraft(item.draft!.qid)}>
          <Text style={styles.rowDropText}>×</Text>
        </TouchableOpacity>
      )}
    </View>
  );

  return (
    <View style={[styles.root, { paddingTop: insets.top, paddingBottom: insets.bottom }]}>
      <View style={styles.header}>
        <Text style={styles.h1}>Нет сети</Text>
        <Text style={styles.sub}>
          Offline-режим «{props.db}» · снапшот от {generated}
        </Text>
        <Text style={styles.queue}>
          Черновиков в очереди: {props.queue.length}{pending !== props.queue.length ? ` (из них с ошибкой: ${props.queue.length - pending})` : ''}
        </Text>
        {!!props.flushNote && <Text style={styles.flushNote}>{props.flushNote}</Text>}
        <View style={styles.headerButtons}>
          <TouchableOpacity style={styles.btn} onPress={props.onRetry}>
            <Text style={styles.btnText}>Повторить</Text>
          </TouchableOpacity>
          <TouchableOpacity style={[styles.btn, styles.btnGhost]} onPress={props.onBack}>
            <Text style={[styles.btnText, styles.btnGhostText]}>Назад</Text>
          </TouchableOpacity>
        </View>
      </View>

      {!table && (
        <View style={styles.body}>
          {model.menu.length > 0 && (
            <View style={styles.section}>
              <Text style={styles.h2}>Меню роли</Text>
              {model.menu.map((m) => (
                <TouchableOpacity
                  key={String(m.id)}
                  style={styles.rowLine}
                  onPress={() => {
                    const url = menuTargetUrl(props.origin, props.db, m.url);
                    if (url) props.onMenuPress(url);
                  }}
                  activeOpacity={0.6}
                >
                  <Text style={styles.rowTitle}>{m.name}</Text>
                  {!!m.url && <Text style={styles.hint}>открыть онлайн →</Text>}
                </TouchableOpacity>
              ))}
            </View>
          )}
          <View style={styles.section}>
            <Text style={styles.h2}>Offline-таблицы</Text>
            {model.tables.length === 0 && (
              <Text style={styles.hint}>Владелец базы не разметил таблицы для offline.</Text>
            )}
            {model.tables.map((t) => (
              <TouchableOpacity key={t.id} style={styles.rowLine} onPress={() => setTableId(t.id)} activeOpacity={0.6}>
                <Text style={styles.rowTitle}>{t.name}</Text>
                <Text style={styles.hint}>
                  записей: {t.records.length}
                  {!t.canCreate && ' · создание недоступно'}
                </Text>
              </TouchableOpacity>
            ))}
          </View>
        </View>
      )}

      {table && (
        <FlatList
          data={table.records}
          keyExtractor={(r) => r.key}
          renderItem={renderRecord}
          ListHeaderComponent={
            <View>
              <TouchableOpacity onPress={() => setTableId(null)}>
                <Text style={styles.backLink}>← Таблицы</Text>
              </TouchableOpacity>
              <Text style={styles.h2}>{table.name}</Text>
              {table.canCreate ? (
                <View style={styles.createRow}>
                  <TextInput
                    style={styles.input}
                    value={newName}
                    onChangeText={setNewName}
                    placeholder="Главное значение новой записи"
                    placeholderTextColor="#999"
                  />
                  <TouchableOpacity style={[styles.btn, !newName.trim() && styles.btnDisabled]} onPress={create} disabled={!newName.trim()}>
                    <Text style={styles.btnText}>Создать</Text>
                  </TouchableOpacity>
                </View>
              ) : (
                <Text style={styles.hint}>
                  Создание записей offline недоступно: таблица подчинённая, нужен родитель.
                </Text>
              )}
              {table.records.length === 0 && <Text style={styles.hint}>В снапшоте нет записей.</Text>}
            </View>
          }
        />
      )}

      <Modal visible={!!editing} transparent animationType="fade" onRequestClose={() => setEditing(null)}>
        <View style={styles.modalWrap}>
          <View style={styles.modalBox}>
            <Text style={styles.h2}>Правка главного значения</Text>
            <TextInput style={styles.input} value={editText} onChangeText={setEditText} multiline />
            <View style={styles.headerButtons}>
              <TouchableOpacity style={styles.btn} onPress={saveEdit} disabled={!editText.trim()}>
                <Text style={styles.btnText}>Сохранить</Text>
              </TouchableOpacity>
              <TouchableOpacity style={[styles.btn, styles.btnGhost]} onPress={() => setEditing(null)}>
                <Text style={[styles.btnText, styles.btnGhostText]}>Отмена</Text>
              </TouchableOpacity>
            </View>
          </View>
        </View>
      </Modal>
    </View>
  );
}

const styles = StyleSheet.create({
  root: {
    ...StyleSheet.absoluteFillObject,
    zIndex: 8,
    elevation: 8,
    backgroundColor: '#fff',
  },
  header: {
    paddingHorizontal: 16,
    paddingTop: 12,
    paddingBottom: 10,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderColor: '#ddd',
    backgroundColor: '#fff7e6',
  },
  h1: { fontSize: 18, fontWeight: '700', color: '#7a4d00' },
  sub: { fontSize: 12, color: '#666', marginTop: 2 },
  queue: { fontSize: 13, color: '#333', marginTop: 6, fontWeight: '600' },
  flushNote: { fontSize: 12, color: '#7a4d00', marginTop: 2 },
  headerButtons: { flexDirection: 'row', marginTop: 8 },
  btn: {
    backgroundColor: '#1a6aff',
    borderRadius: 6,
    paddingHorizontal: 14,
    paddingVertical: 8,
    marginRight: 8,
  },
  btnDisabled: { opacity: 0.4 },
  btnText: { color: '#fff', fontSize: 14, fontWeight: '600' },
  btnGhost: { backgroundColor: 'transparent', borderWidth: StyleSheet.hairlineWidth, borderColor: '#1a6aff' },
  btnGhostText: { color: '#1a6aff' },
  body: { flex: 1 },
  section: { paddingHorizontal: 16, paddingTop: 14 },
  h2: { fontSize: 15, fontWeight: '700', color: '#222', marginBottom: 6 },
  rowLine: {
    paddingVertical: 10,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderColor: '#eee',
  },
  hint: { fontSize: 12, color: '#888', marginTop: 2 },
  backLink: { color: '#1a6aff', paddingHorizontal: 16, paddingTop: 12, fontSize: 14 },
  createRow: { flexDirection: 'row', alignItems: 'center', paddingHorizontal: 16, paddingBottom: 8 },
  input: {
    flex: 1,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: '#ccc',
    borderRadius: 6,
    paddingHorizontal: 10,
    paddingVertical: 6,
    color: '#111',
    fontSize: 14,
  },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 16,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderColor: '#eee',
  },
  rowBody: { flex: 1, paddingVertical: 10 },
  rowTitle: { fontSize: 15, color: '#111' },
  badge: { fontSize: 11, color: '#b8860b', marginTop: 2 },
  badgeError: { fontSize: 11, color: '#c62828', marginTop: 2 },
  rowDrop: { paddingHorizontal: 12, paddingVertical: 8 },
  rowDropText: { fontSize: 20, color: '#c62828' },
  modalWrap: { flex: 1, backgroundColor: 'rgba(0,0,0,0.4)', alignItems: 'center', justifyContent: 'center', padding: 24 },
  modalBox: { backgroundColor: '#fff', borderRadius: 8, padding: 16, alignSelf: 'stretch' },
});
