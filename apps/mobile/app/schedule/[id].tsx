import { router, useLocalSearchParams } from 'expo-router';
import { useState } from 'react';
import {
  KeyboardAvoidingView,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';

import { ScreenBackdrop } from '@/src/components/ScreenBackdrop';
import { SoftCard } from '@/src/components/SoftCard';
import { LIFE_THEMES, THEME_META, normalizeTheme, type LifeTheme } from '@/src/domain/lifeTheme';
import type { ScheduleItem } from '@/src/domain/schedule';
import { findConflicts, summarizeConflicts } from '@/src/domain/scheduleConflict';
import { useSchedule } from '@/src/state/ScheduleContext';
import { colors, radii } from '@/src/theme/tokens';

const pad2 = (n: number) => String(n).padStart(2, '0');

function localDay(iso: string): string {
  const d = new Date(iso);
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
}

function localHM(iso: string): string {
  const d = new Date(iso);
  return `${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
}

function toISO(dayISO: string, hm: string, extraDays = 0): string {
  const [y, m, d] = dayISO.split('-').map(Number);
  const [h, min] = hm.split(':').map(Number);
  return new Date(y, m - 1, d + extraDays, h, min, 0, 0).toISOString();
}

const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;
const HM_RE = /^([01]\d|2[0-3]):[0-5]\d$/;

export default function ScheduleEditScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const { items, ready } = useSchedule();
  const item = items.find((i) => i.id === id);

  if (!ready) {
    return <Message text="일정을 불러오는 중이에요." />;
  }
  if (!item) {
    return <Message text="일정을 찾을 수 없어요. 이미 삭제됐을 수 있어요." />;
  }
  return <EditForm item={item} />;
}

function Message({ text }: { text: string }) {
  return (
    <ScreenBackdrop>
      <View style={styles.content}>
        <SoftCard>
          <Text style={styles.muted}>{text}</Text>
        </SoftCard>
      </View>
    </ScreenBackdrop>
  );
}

function EditForm({ item }: { item: ScheduleItem }) {
  const { items, update, remove } = useSchedule();
  const [title, setTitle] = useState(item.title);
  const [day, setDay] = useState(localDay(item.startsAt));
  const [endDay, setEndDay] = useState(localDay(item.endsAt));
  const [start, setStart] = useState(localHM(item.startsAt));
  const [end, setEnd] = useState(localHM(item.endsAt));
  const [place, setPlace] = useState(item.place ?? '');
  const [notes, setNotes] = useState(item.notes ?? '');
  const [theme, setTheme] = useState<LifeTheme>(normalizeTheme(item.category));
  const [error, setError] = useState('');
  const [forceConflict, setForceConflict] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [busy, setBusy] = useState(false);

  async function handleSave() {
    if (busy) return;
    if (!title.trim()) return setError('제목을 입력해 주세요.');
    const validDay = (value: string) => {
      if (!DAY_RE.test(value)) return false;
      const [y, m, d] = value.split('-').map(Number);
      const parsed = new Date(y, m - 1, d);
      return parsed.getFullYear() === y && parsed.getMonth() === m - 1 && parsed.getDate() === d;
    };
    if (!validDay(day) || !validDay(endDay)) return setError('날짜는 2026-12-07 형식의 실제 날짜로 입력해 주세요.');
    if (!HM_RE.test(start) || !HM_RE.test(end)) return setError('시간은 09:00 형식으로 입력해 주세요.');
    const startsAt = toISO(day, start);
    const endsAt = toISO(endDay, end);
    if (endsAt <= startsAt) return setError('종료 날짜와 시간은 시작 이후여야 해요.');

    const conflicts = findConflicts(items, { startsAt, endsAt }, { ignoreId: item.id });
    if (conflicts.length > 0 && !forceConflict) {
      setError(`${summarizeConflicts(conflicts)} 한 번 더 누르면 그대로 저장해요.`);
      setForceConflict(true);
      return;
    }
    setBusy(true);
    try {
      await update(item.id, { title, startsAt, endsAt, category: theme, place, notes });
      router.back();
    } catch {
      setBusy(false);
      setError('저장하지 못했어요. 다시 시도해 주세요.');
    }
  }

  async function handleDelete() {
    if (busy) return;
    if (!confirmDelete) {
      setConfirmDelete(true);
      return;
    }
    setBusy(true);
    try {
      await remove(item.id);
      router.back();
    } catch {
      setBusy(false);
      setError('삭제하지 못했어요. 다시 시도해 주세요.');
    }
  }

  return (
    <ScreenBackdrop>
      <KeyboardAvoidingView behavior={Platform.OS === 'ios' ? 'padding' : undefined} style={styles.flex}>
        <ScrollView contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled">
          <SoftCard style={styles.card}>
            <Field label="제목" value={title} onChangeText={setTitle} />
            <Field label="시작 날짜" value={day} onChangeText={(next) => { if (endDay === day) setEndDay(next); setDay(next); }} placeholder="2026-12-07" />
            <Field label="종료 날짜" value={endDay} onChangeText={setEndDay} placeholder="2026-12-07" />
            <View style={styles.row}>
              <View style={styles.flex}>
                <Field label="시작" value={start} onChangeText={setStart} placeholder="09:00" />
              </View>
              <View style={styles.flex}>
                <Field label="종료" value={end} onChangeText={setEnd} placeholder="10:00" />
              </View>
            </View>
            <Field label="장소" value={place} onChangeText={setPlace} placeholder="없음" />
            <Text style={styles.label}>테마</Text>
            <View style={styles.themeRow}>
              {LIFE_THEMES.map((t) => {
                const active = t === theme;
                return (
                  <Pressable
                    key={t}
                    accessibilityRole="button"
                    accessibilityState={{ selected: active }}
                    onPress={() => setTheme(t)}
                    style={[
                      styles.themeChip,
                      active && { backgroundColor: THEME_META[t].color, borderColor: THEME_META[t].color },
                    ]}
                  >
                    <Text style={[styles.themeText, active && styles.themeTextActive]}>{THEME_META[t].label}</Text>
                  </Pressable>
                );
              })}
            </View>
            <Field label="메모" value={notes} onChangeText={setNotes} placeholder="없음" multiline />
          </SoftCard>

          {error ? <Text style={styles.error}>{error}</Text> : null}

          <Pressable
            accessibilityRole="button"
            disabled={busy}
            onPress={() => void handleSave()}
            style={({ pressed }) => [styles.saveBtn, (pressed || busy) && styles.pressed]}
          >
            <Text style={styles.saveText}>저장</Text>
          </Pressable>
          <Pressable
            accessibilityRole="button"
            disabled={busy}
            onPress={() => void handleDelete()}
            style={({ pressed }) => [styles.deleteBtn, (pressed || busy) && styles.pressed]}
          >
            <Text style={styles.deleteText}>{confirmDelete ? '한 번 더 누르면 삭제해요' : '일정 삭제'}</Text>
          </Pressable>
        </ScrollView>
      </KeyboardAvoidingView>
    </ScreenBackdrop>
  );
}

function Field({
  label,
  value,
  onChangeText,
  placeholder,
  multiline,
}: {
  label: string;
  value: string;
  onChangeText: (text: string) => void;
  placeholder?: string;
  multiline?: boolean;
}) {
  return (
    <View style={styles.field}>
      <Text style={styles.label}>{label}</Text>
      <TextInput
        multiline={multiline}
        onChangeText={onChangeText}
        placeholder={placeholder}
        placeholderTextColor={colors.textMuted}
        style={[styles.input, multiline && styles.inputMultiline]}
        textAlignVertical={multiline ? 'top' : 'center'}
        value={value}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  content: { gap: 14, padding: 20, paddingBottom: 60 },
  card: { gap: 12 },
  row: { flexDirection: 'row', gap: 12 },
  field: { gap: 6 },
  label: { color: colors.text, fontSize: 13, fontWeight: '700' },
  input: {
    backgroundColor: colors.background,
    borderRadius: radii.card,
    color: colors.text,
    fontSize: 16,
    paddingHorizontal: 14,
    paddingVertical: 12,
  },
  inputMultiline: { minHeight: 80 },
  themeRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  themeChip: {
    borderColor: colors.remaining,
    borderRadius: radii.pill,
    borderWidth: 1,
    paddingHorizontal: 14,
    paddingVertical: 8,
  },
  themeText: { color: colors.text, fontSize: 14, fontWeight: '700' },
  themeTextActive: { color: colors.card },
  muted: { color: colors.textMuted, fontSize: 14 },
  error: { color: colors.danger, fontSize: 13, fontWeight: '700' },
  saveBtn: {
    alignItems: 'center',
    backgroundColor: colors.accentBlue,
    borderRadius: radii.pill,
    paddingVertical: 14,
  },
  saveText: { color: colors.card, fontSize: 16, fontWeight: '800' },
  deleteBtn: { alignItems: 'center', paddingVertical: 12 },
  deleteText: { color: colors.danger, fontSize: 15, fontWeight: '700' },
  pressed: { opacity: 0.72 },
});
