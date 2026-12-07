import { router } from 'expo-router';
import { useMemo, useRef, useState } from 'react';
import { Linking, Platform, Pressable, ScrollView, StyleSheet, Switch, Text, TextInput, View } from 'react-native';

import { apiFetch } from '@/src/api/client';
import { beginGoogleConnect, runGoogleExport, runGoogleImport } from '@/src/api/googleCalendar';
import { runTestPush } from '@/src/api/remoteNotify';
import { syncPullAll } from '@/src/api/sync';
import { readDeviceCalendars } from '@/src/calendar/deviceCalendar';
import { importGoogleCalendars } from '@/src/calendar/googleSignIn';
import { ScreenBackdrop } from '@/src/components/ScreenBackdrop';
import { SoftCard } from '@/src/components/SoftCard';
import { UnlockList } from '@/src/components/UnlockList';
import { XpBar } from '@/src/components/XpBar';
import { badgeLabel } from '@/src/domain/badges';
import { canOpenMonthPlan, canOpenWeeklyPlan } from '@/src/domain/planSession';
import { BOND_WEEKLY_CHECK, POINTS_WEEKLY_CHECK, XP_WEEKLY_CHECK } from '@/src/domain/xp';
import { isSunday, parseDayParts, weekStartMondayISO } from '@/src/domain/weeklyCheck';
import { useFriends } from '@/src/state/FriendContext';
import { usePrivacy } from '@/src/state/PrivacyContext';
import { useProgress } from '@/src/state/ProgressContext';
import { useReview } from '@/src/state/ReviewContext';
import { useSchedule } from '@/src/state/ScheduleContext';
import type { SavedPlace, SavedPlaceLabel } from '@/src/storage/privacyStore';
import { colors, radii } from '@/src/theme/tokens';

const PLACE_LABELS: { value: SavedPlaceLabel; text: string }[] = [
  { value: 'home', text: '집' },
  { value: 'work', text: '회사' },
  { value: 'church', text: '교회' },
  { value: 'gym', text: '헬스장' },
  { value: 'custom', text: '직접' },
];

function labelText(label: SavedPlaceLabel) {
  return PLACE_LABELS.find((item) => item.value === label)?.text ?? label;
}

function localDayISO(d = new Date()): string {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

function koreanDay(dayISO: string) {
  const { date } = parseDayParts(dayISO);
  return `${date.getMonth() + 1}월 ${date.getDate()}일`;
}

function percentText(rate: number) {
  const safe = Number.isFinite(rate) ? Math.max(0, Math.min(1, rate)) : 0;
  return `${Math.round(safe * 100)}%`;
}

function failureMessage(reason?: string) {
  if (reason === 'already') return '이번 주 점검은 이미 남겼어요.';
  if (reason === 'not-sunday') return '주간 점검은 일요일에만 남길 수 있어요.';
  if (reason === 'not-ready') return '아직 준비가 안 됐어요. 잠시 후 다시 시도해 주세요.';
  return '저장하지 못했어요. 다시 시도해 주세요.';
}

export default function ProfileScreen() {
  const { profile, level, ready: progressReady, setDisplayName, xpProgress } = useProgress();
  const { myCode, publishMyProfile } = useFriends();
  const { replaceImported } = useSchedule();
  const { ready, state, submitWeeklyCheck } = useReview();
  const { ready: privacyReady, sensitiveEnabled, places, setSensitiveEnabled, upsertPlace, removePlace } =
    usePrivacy();
  const [name, setName] = useState(profile.displayName);
  const [saved, setSaved] = useState('');
  const [weeklyMemo, setWeeklyMemo] = useState('');
  const [weeklyError, setWeeklyError] = useState('');
  const [savingWeekly, setSavingWeekly] = useState(false);
  const [googleStatus, setGoogleStatus] = useState('');
  const [googleIsError, setGoogleIsError] = useState(false);
  const [googleBusy, setGoogleBusy] = useState<'connect' | 'import' | 'export' | null>(null);
  const [deviceBusy, setDeviceBusy] = useState(false);
  const [deviceStatus, setDeviceStatus] = useState('');
  const [deviceIsError, setDeviceIsError] = useState(false);
  const [pushBusy, setPushBusy] = useState(false);
  const [pushStatus, setPushStatus] = useState('');
  const [pushIsError, setPushIsError] = useState(false);
  const [editingId, setEditingId] = useState<string | undefined>();
  const [placeLabel, setPlaceLabel] = useState<SavedPlaceLabel>('home');
  const [placeName, setPlaceName] = useState('');
  const [placeAddress, setPlaceAddress] = useState('');
  const [placeSaved, setPlaceSaved] = useState('');
  const savingRef = useRef(false);
  const googleBusyRef = useRef<'connect' | 'import' | 'export' | null>(null);
  const todayISO = localDayISO();
  const sunday = isSunday(todayISO);
  const weekStart = weekStartMondayISO(todayISO);
  const weeklyPlanUnlocked = canOpenWeeklyPlan(level);
  const monthPlanUnlocked = canOpenMonthPlan(level);
  const weekly = state.weeklyChecks.find((check) => check.weekStartISO === weekStart);
  const latestReview = useMemo(
    () => [...state.reviews].sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1))[0],
    [state.reviews],
  );
  const recentDiaries = useMemo(
    () => [...state.diaries].sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1)).slice(0, 5),
    [state.diaries],
  );

  async function onSave() {
    await setDisplayName(name);
    await publishMyProfile();
    setSaved('저장했어요.');
  }

  function resetPlaceForm() {
    setEditingId(undefined);
    setPlaceLabel('home');
    setPlaceName('');
    setPlaceAddress('');
  }

  function startEdit(place: SavedPlace) {
    setEditingId(place.id);
    setPlaceLabel(place.label);
    setPlaceName(place.name);
    setPlaceAddress(place.address);
    setPlaceSaved('');
  }

  async function onSavePlace() {
    await upsertPlace({
      id: editingId,
      label: placeLabel,
      name: placeName.trim(),
      address: placeAddress.trim(),
    });
    setPlaceSaved('장소를 저장했어요.');
    resetPlaceForm();
  }

  async function onDeletePlace(id: string) {
    await removePlace(id);
    if (editingId === id) resetPlaceForm();
    setPlaceSaved('장소를 삭제했어요.');
  }

  async function handleWeeklySubmit() {
    if (savingRef.current || weekly) return;
    savingRef.current = true;
    setSavingWeekly(true);
    setWeeklyError('');
    try {
      const result = await submitWeeklyCheck(weeklyMemo);
      if (!result.ok) setWeeklyError(failureMessage(result.reason));
    } catch {
      setWeeklyError('저장하지 못했어요. 다시 시도해 주세요.');
    } finally {
      savingRef.current = false;
      setSavingWeekly(false);
    }
  }

  function showGoogleStatus(message: string, error: boolean) {
    setGoogleIsError(error);
    setGoogleStatus(message);
  }

  async function handleGoogleConnect() {
    if (googleBusyRef.current) return;
    googleBusyRef.current = 'connect';
    setGoogleBusy('connect');
    setGoogleStatus('');
    try {
      const result = await beginGoogleConnect(
        () => apiFetch('/v1/calendar/google/start'),
        (url) => Linking.openURL(url),
      );
      showGoogleStatus(result.ok ? '연동 창을 열었어요. 돌아온 뒤 가져오기를 눌러 주세요.' : result.message, !result.ok);
    } finally {
      googleBusyRef.current = null;
      setGoogleBusy(null);
    }
  }

  async function handleGoogleImport() {
    if (googleBusyRef.current) return;
    googleBusyRef.current = 'import';
    setGoogleBusy('import');
    setGoogleStatus('');
    try {
      const result = await runGoogleImport(
        () => apiFetch('/v1/calendar/google/import', { method: 'POST' }),
        () => syncPullAll(),
      );
      const message = result.ok
        ? result.imported === 0
          ? '가져올 일정이 없었어요.'
          : `${result.imported}개를 가져왔어요.`
        : result.message;
      showGoogleStatus(message, !result.ok);
    } finally {
      googleBusyRef.current = null;
      setGoogleBusy(null);
    }
  }

  async function handleDeviceImport() {
    if (deviceBusy) return;
    setDeviceBusy(true);
    setDeviceStatus('');
    try {
      const result = await readDeviceCalendars();
      if (result.ok) await replaceImported('device', result.items);
      setDeviceIsError(!result.ok);
      setDeviceStatus(
        result.ok
          ? result.items.length === 0
            ? '앞으로 2주 동안 불러올 일정이 없어요.'
            : `캘린더 ${result.calendars}개에서 일정 ${result.items.length}개를 불러왔어요.`
          : result.message,
      );
    } finally {
      setDeviceBusy(false);
    }
  }

  async function handleGoogleSignInImport() {
    if (googleBusyRef.current) return;
    googleBusyRef.current = 'import';
    setGoogleBusy('import');
    setGoogleStatus('');
    try {
      const result = await importGoogleCalendars();
      if (result.ok) await replaceImported('google', result.items);
      showGoogleStatus(
        result.ok
          ? `${result.email} · 캘린더 ${result.calendars}개에서 일정 ${result.items.length}개를 불러왔어요.`
          : result.message,
        !result.ok,
      );
    } finally {
      googleBusyRef.current = null;
      setGoogleBusy(null);
    }
  }

  async function handleTestPush() {
    if (pushBusy) return;
    setPushBusy(true);
    setPushStatus('');
    try {
      const result = await runTestPush(() =>
        apiFetch('/v1/push/notify', {
          method: 'POST',
          body: JSON.stringify({
            title: 'LevelUp 테스트',
            body: '원격 푸시가 정상적으로 도착했어요.',
          }),
        }),
      );
      setPushIsError(!result.ok);
      setPushStatus(
        result.ok
          ? result.sent === 0
            ? '보낼 토큰이 없었어요.'
            : `테스트 푸시 ${result.sent}건 전송`
          : result.message,
      );
    } finally {
      setPushBusy(false);
    }
  }

  async function handleGoogleExport() {
    if (googleBusyRef.current) return;
    googleBusyRef.current = 'export';
    setGoogleBusy('export');
    setGoogleStatus('');
    try {
      const result = await runGoogleExport(
        () => apiFetch('/v1/calendar/google/export', { method: 'POST' }),
        () => syncPullAll(),
      );
      const message = result.ok
        ? result.exported === 0
          ? '내보낼 앞으로의 일정이 없어요.'
          : `${result.exported}개를 Google에 내보냈어요.`
        : result.message;
      showGoogleStatus(message, !result.ok);
    } finally {
      googleBusyRef.current = null;
      setGoogleBusy(null);
    }
  }

  return (
    <ScreenBackdrop>
      <ScrollView
        contentContainerStyle={styles.content}
        keyboardShouldPersistTaps="handled"
        showsVerticalScrollIndicator={false}
      >
        <Text style={styles.eyebrow}>프로필</Text>
        <Text style={styles.title}>기본 정보</Text>

        <SoftCard style={styles.card}>
          <Text style={styles.label}>표시 이름</Text>
          <TextInput
            maxLength={20}
            onChangeText={setName}
            placeholder="친구"
            placeholderTextColor={colors.textMuted}
            style={styles.nameInput}
            value={name}
          />
          <Text style={styles.meta}>{`Lv ${level} · 초대 코드 ${myCode}`}</Text>
          <Pressable
            onPress={() => void onSave()}
            style={({ pressed }) => [styles.btn, pressed && styles.pressed]}
          >
            <Text style={styles.btnText}>저장</Text>
          </Pressable>
          {saved ? <Text style={styles.saved}>{saved}</Text> : null}
        </SoftCard>

        <SoftCard style={styles.card}>
          <Text style={styles.sectionTitle}>민감정보</Text>
          <View style={styles.toggleRow}>
            <View style={styles.toggleCopy}>
              <Text style={styles.label}>개인화용 민감정보</Text>
              <Text style={styles.meta}>주소·이동거리 기반 추천</Text>
            </View>
            <Switch
              disabled={!privacyReady}
              onValueChange={(enabled) => void setSensitiveEnabled(enabled)}
              thumbColor={colors.card}
              trackColor={{ false: colors.remaining, true: colors.accentBlue }}
              value={sensitiveEnabled}
            />
          </View>
          {!sensitiveEnabled ? (
            <Text style={styles.hint}>
              OFF면 장소 개인화 질문과 이동 힌트를 쓰지 않아요. 저장된 주소는 보관됩니다.
            </Text>
          ) : null}
        </SoftCard>

        {sensitiveEnabled ? (
          <SoftCard style={styles.card}>
            <Text style={styles.sectionTitle}>자주 가는 장소</Text>
            {places.length === 0 ? (
              <Text style={styles.meta}>아직 저장된 장소가 없어요.</Text>
            ) : (
              places.map((place) => (
                <View key={place.id} style={styles.placeRow}>
                  <Pressable
                    onPress={() => startEdit(place)}
                    style={({ pressed }) => [styles.placeBody, pressed && styles.pressed]}
                  >
                    <Text style={styles.placeTitle}>
                      {place.name || labelText(place.label)}
                      <Text style={styles.placeBadge}>{`  ${labelText(place.label)}`}</Text>
                    </Text>
                    <Text style={styles.meta}>{place.address || '주소 없음'}</Text>
                  </Pressable>
                  <Pressable
                    onPress={() => void onDeletePlace(place.id)}
                    style={({ pressed }) => [styles.deleteBtn, pressed && styles.pressed]}
                  >
                    <Text style={styles.deleteText}>삭제</Text>
                  </Pressable>
                </View>
              ))
            )}

            <Text style={styles.label}>{editingId ? '장소 수정' : '장소 추가'}</Text>
            <View style={styles.chips}>
              {PLACE_LABELS.map((item) => {
                const active = placeLabel === item.value;
                return (
                  <Pressable
                    key={item.value}
                    onPress={() => setPlaceLabel(item.value)}
                    style={[styles.chip, active && styles.chipActive]}
                  >
                    <Text style={[styles.chipText, active && styles.chipTextActive]}>{item.text}</Text>
                  </Pressable>
                );
              })}
            </View>
            <TextInput
              onChangeText={setPlaceName}
              placeholder="이름"
              placeholderTextColor={colors.textMuted}
              style={styles.nameInput}
              value={placeName}
            />
            <TextInput
              onChangeText={setPlaceAddress}
              placeholder="주소"
              placeholderTextColor={colors.textMuted}
              style={styles.nameInput}
              value={placeAddress}
            />
            <Pressable
              onPress={() => void onSavePlace()}
              style={({ pressed }) => [styles.btn, pressed && styles.pressed]}
            >
              <Text style={styles.btnText}>{editingId ? '수정 저장' : '저장'}</Text>
            </Pressable>
            {editingId ? (
              <Pressable
                onPress={resetPlaceForm}
                style={({ pressed }) => [styles.ghostBtn, pressed && styles.pressed]}
              >
                <Text style={styles.ghostText}>새 장소로 돌아가기</Text>
              </Pressable>
            ) : null}
            {placeSaved ? <Text style={styles.saved}>{placeSaved}</Text> : null}
          </SoftCard>
        ) : null}

        <SoftCard style={styles.card}>
          <Text style={styles.cardTitle}>성장</Text>
          <Text style={styles.level}>{`Lv ${level}`}</Text>
          <XpBar
            intoLevel={xpProgress.intoLevel}
            level={level}
            need={xpProgress.need}
            progress={xpProgress.progress}
          />
          <View style={styles.metaRow}>
            <Text style={styles.growthMeta}>{`포인트 ${profile.points}`}</Text>
            <Text style={styles.growthMeta}>{`유착도 ${profile.bond}`}</Text>
          </View>
        </SoftCard>

        <SoftCard style={styles.card}>
          <Text style={styles.cardTitle}>스트릭</Text>
          <View style={styles.streakRow}>
            <View style={styles.streakCell}>
              <Text style={styles.streakValue}>{profile.streak.current}</Text>
              <Text style={styles.streakLabel}>현재</Text>
            </View>
            <View style={styles.streakCell}>
              <Text style={styles.streakValue}>{profile.streak.longest}</Text>
              <Text style={styles.streakLabel}>최장</Text>
            </View>
          </View>
        </SoftCard>

        <SoftCard style={styles.card}>
          <Text style={styles.cardTitle}>회고</Text>
          {!ready ? (
            <Text style={styles.empty}>기록을 불러오는 중이에요.</Text>
          ) : latestReview ? (
            <View style={styles.list}>
              <Text style={styles.itemMeta}>{koreanDay(latestReview.dayISO)}</Text>
              <Text numberOfLines={3} style={styles.snippet}>
                {latestReview.memo.trim() || '메모 없이 남긴 회고예요.'}
              </Text>
            </View>
          ) : (
            <Text style={styles.empty}>아직 회고가 없어요</Text>
          )}
          <Pressable
            accessibilityRole="button"
            onPress={() => router.push('/review')}
            style={({ pressed }) => [styles.btn, pressed && styles.pressed]}
          >
            <Text style={styles.btnText}>오늘 회고</Text>
          </Pressable>
        </SoftCard>

        {sunday ? (
          <SoftCard style={styles.card}>
            <Text style={styles.cardTitle}>주간 점검</Text>
            {!ready || !progressReady ? (
              <Text style={styles.empty}>기록을 불러오는 중이에요.</Text>
            ) : weekly ? (
              <View style={styles.list}>
                <Text style={styles.snippet}>이번 주 점검을 마쳤어요.</Text>
                <Text style={styles.itemMeta}>
                  {`회고 ${weekly.daysWithReviews}일 · 평균 이행률 ${percentText(weekly.avgCompletionRate)}`}
                </Text>
                <Text style={styles.snippet}>{weekly.memo.trim() || '메모 없이 남긴 점검이에요.'}</Text>
                {weeklyPlanUnlocked ? (
                  <Pressable
                    accessibilityRole="button"
                    onPress={() => router.push('/plan/week')}
                    style={({ pressed }) => [styles.btn, pressed && styles.pressed]}
                  >
                    <Text style={styles.btnText}>다음 주 계획하기</Text>
                  </Pressable>
                ) : null}
              </View>
            ) : (
              <>
                <Text style={styles.empty}>한 주를 짧게 정리해 보세요.</Text>
                <TextInput
                  multiline
                  onChangeText={setWeeklyMemo}
                  placeholder="이번 주는 어땠나요?"
                  placeholderTextColor={colors.textMuted}
                  style={styles.input}
                  textAlignVertical="top"
                  value={weeklyMemo}
                />
                {weeklyError ? <Text style={styles.error}>{weeklyError}</Text> : null}
                <Text style={styles.itemMeta}>
                  {`남기면 XP ${XP_WEEKLY_CHECK} · 포인트 ${POINTS_WEEKLY_CHECK} · 유착도 ${BOND_WEEKLY_CHECK}`}
                </Text>
                <Pressable
                  accessibilityRole="button"
                  disabled={savingWeekly}
                  onPress={handleWeeklySubmit}
                  style={({ pressed }) => [styles.btn, (pressed || savingWeekly) && styles.pressed]}
                >
                  <Text style={styles.btnText}>{savingWeekly ? '남기는 중…' : '점검 남기기'}</Text>
                </Pressable>
              </>
            )}
          </SoftCard>
        ) : null}

        <SoftCard style={styles.card}>
          <Text style={styles.cardTitle}>성장 일기</Text>
          {!ready ? (
            <Text style={styles.empty}>기록을 불러오는 중이에요.</Text>
          ) : recentDiaries.length === 0 ? (
            <Text style={styles.empty}>아직 성장 일기가 없어요</Text>
          ) : (
            <View style={styles.list}>
              {recentDiaries.map((entry) => (
                <View key={`${entry.dayISO}-${entry.createdAt}`} style={styles.diaryRow}>
                  <Text style={styles.itemMeta}>
                    {`${koreanDay(entry.dayISO)} · ${entry.visibility === 'public' ? '공개' : '비공개'}`}
                  </Text>
                  <Text numberOfLines={2} style={styles.snippet}>
                    {entry.body.trim() || '내용 없이 남긴 일기예요.'}
                  </Text>
                </View>
              ))}
            </View>
          )}
        </SoftCard>

        <SoftCard style={styles.card}>
          <Text style={styles.cardTitle}>도감 · 뱃지</Text>
          {profile.stickers.length === 0 ? (
            <Text style={styles.empty}>아직 뱃지가 없어요. 스트릭을 이어가 보세요.</Text>
          ) : (
            <View style={styles.list}>
              {profile.stickers.map((id) => (
                <Text key={id} style={styles.sticker}>
                  {badgeLabel(id)}
                </Text>
              ))}
            </View>
          )}
          <Pressable
            accessibilityRole="button"
            onPress={() => router.push('/codex')}
            style={({ pressed }) => [styles.btn, pressed && styles.pressed]}
          >
            <Text style={styles.btnText}>도감 열기</Text>
          </Pressable>
        </SoftCard>

        <UnlockList level={level} />

        <SoftCard style={styles.card}>
          <Text style={styles.cardTitle}>친구</Text>
          <Text style={styles.empty}>초대 코드 · 공개 스킨/스티커 열람</Text>
          <Pressable
            accessibilityRole="button"
            onPress={() => router.push('/friends')}
            style={({ pressed }) => [styles.btn, pressed && styles.pressed]}
          >
            <Text style={styles.btnText}>친구 보기</Text>
          </Pressable>
        </SoftCard>

        <SoftCard style={styles.card}>
          <Text style={styles.cardTitle}>계획 세션</Text>
          <Text style={styles.empty}>
            {weeklyPlanUnlocked
              ? '다음 주 일정을 세션으로 한꺼번에 짜요.'
              : '주간 계획 세션은 Lv3에서 열려요.'}
          </Text>
          <Pressable
            accessibilityRole="button"
            disabled={!weeklyPlanUnlocked}
            onPress={() => weeklyPlanUnlocked && router.push('/plan/week')}
            style={({ pressed }) => [styles.btn, (!weeklyPlanUnlocked || pressed) && styles.pressed]}
          >
            <Text style={styles.btnText}>
              {weeklyPlanUnlocked ? '주간 계획 열기' : 'Lv3 해금 필요'}
            </Text>
          </Pressable>
          <Pressable
            accessibilityRole="button"
            disabled={!monthPlanUnlocked}
            onPress={() => monthPlanUnlocked && router.push('/plan/month')}
            style={({ pressed }) => [styles.btn, (!monthPlanUnlocked || pressed) && styles.pressed]}
          >
            <Text style={styles.btnText}>
              {monthPlanUnlocked ? '월·연 계획 열기' : '월·연 계획은 Lv5 해금'}
            </Text>
          </Pressable>
        </SoftCard>

        <SoftCard style={styles.card}>
          <Text style={styles.cardTitle}>폰 캘린더</Text>
          <Text style={styles.empty}>
            폰에 연결된 모든 캘린더(구글·삼성·아웃룩 등)의 앞으로 2주 일정을 불러와요.
          </Text>
          {deviceStatus ? <Text style={deviceIsError ? styles.error : styles.empty}>{deviceStatus}</Text> : null}
          <Pressable
            accessibilityRole="button"
            disabled={deviceBusy}
            onPress={() => void handleDeviceImport()}
            style={({ pressed }) => [styles.btn, (pressed || deviceBusy) && styles.pressed]}
          >
            <Text style={styles.btnText}>{deviceBusy ? '불러오는 중…' : '폰 캘린더 불러오기'}</Text>
          </Pressable>
        </SoftCard>

        <SoftCard style={styles.card}>
          <Text style={styles.cardTitle}>Google 캘린더</Text>
          {Platform.OS !== 'web' ? (
            <>
              <Text style={styles.empty}>구글 계정으로 로그인해서 모든 캘린더의 앞으로 2주 일정을 불러와요.</Text>
              {googleStatus ? <Text style={googleIsError ? styles.error : styles.empty}>{googleStatus}</Text> : null}
              <Pressable
                accessibilityRole="button"
                disabled={googleBusy !== null}
                onPress={() => void handleGoogleSignInImport()}
                style={({ pressed }) => [styles.btn, (pressed || googleBusy !== null) && styles.pressed]}
              >
                <Text style={styles.btnText}>
                  {googleBusy === 'import' ? '불러오는 중…' : 'Google 로그인으로 불러오기'}
                </Text>
              </Pressable>
            </>
          ) : (
            <>
              <Text style={styles.empty}>내보내기를 쓰려면 연동을 다시 한 번 해주세요 (쓰기 권한).</Text>
              {googleStatus ? <Text style={googleIsError ? styles.error : styles.empty}>{googleStatus}</Text> : null}
              <Pressable
                accessibilityRole="button"
                disabled={googleBusy !== null}
                onPress={handleGoogleConnect}
                style={({ pressed }) => [styles.btn, (pressed || googleBusy !== null) && styles.pressed]}
              >
                <Text style={styles.btnText}>{googleBusy === 'connect' ? '여는 중…' : 'Google 캘린더 연동'}</Text>
              </Pressable>
              <Pressable
                accessibilityRole="button"
                disabled={googleBusy !== null}
                onPress={handleGoogleImport}
                style={({ pressed }) => [styles.btn, (pressed || googleBusy !== null) && styles.pressed]}
              >
                <Text style={styles.btnText}>{googleBusy === 'import' ? '가져오는 중…' : '가져오기'}</Text>
              </Pressable>
              <Pressable
                accessibilityRole="button"
                disabled={googleBusy !== null}
                onPress={handleGoogleExport}
                style={({ pressed }) => [styles.btn, (pressed || googleBusy !== null) && styles.pressed]}
              >
                <Text style={styles.btnText}>{googleBusy === 'export' ? '내보내는 중…' : '내보내기'}</Text>
              </Pressable>
            </>
          )}
        </SoftCard>

        <SoftCard style={styles.card}>
          <Text style={styles.cardTitle}>원격 푸시</Text>
          <Text style={styles.empty}>기기 토큰이 등록된 뒤 테스트 알림을 보낼 수 있어요.</Text>
          {pushStatus ? <Text style={pushIsError ? styles.error : styles.empty}>{pushStatus}</Text> : null}
          <Pressable
            accessibilityRole="button"
            disabled={pushBusy}
            onPress={() => void handleTestPush()}
            style={({ pressed }) => [styles.btn, (pressed || pushBusy) && styles.pressed]}
          >
            <Text style={styles.btnText}>{pushBusy ? '보내는 중…' : '테스트 푸시 보내기'}</Text>
          </Pressable>
        </SoftCard>
      </ScrollView>
    </ScreenBackdrop>
  );
}

const styles = StyleSheet.create({
  content: { gap: 14, padding: 20, paddingBottom: 60 },
  eyebrow: { color: colors.textMuted, fontSize: 13, fontWeight: '600' },
  title: { color: colors.text, fontSize: 28, fontWeight: '700' },
  sectionTitle: { color: colors.text, fontSize: 16, fontWeight: '700' },
  card: { gap: 10 },
  cardTitle: { color: colors.text, fontSize: 18, fontWeight: '800' },
  label: { color: colors.text, fontSize: 13, fontWeight: '600' },
  nameInput: {
    backgroundColor: colors.background,
    borderRadius: radii.card,
    color: colors.text,
    fontSize: 16,
    paddingHorizontal: 14,
    paddingVertical: 12,
  },
  meta: { color: colors.textMuted, fontSize: 13 },
  hint: { color: colors.textMuted, fontSize: 13, lineHeight: 18 },
  toggleRow: { alignItems: 'center', flexDirection: 'row', gap: 12 },
  toggleCopy: { flex: 1, gap: 4 },
  level: { color: colors.text, fontSize: 22, fontWeight: '800', letterSpacing: -0.3 },
  metaRow: { flexDirection: 'row', gap: 16 },
  growthMeta: { color: colors.textMuted, fontSize: 14, fontWeight: '700' },
  streakRow: { flexDirection: 'row', gap: 12 },
  streakCell: { flex: 1, gap: 4 },
  streakValue: { color: colors.text, fontSize: 28, fontWeight: '800', letterSpacing: -0.4 },
  streakLabel: { color: colors.textMuted, fontSize: 14, fontWeight: '700' },
  list: { gap: 8 },
  sticker: { color: colors.text, fontSize: 15, fontWeight: '700' },
  empty: { color: colors.textMuted, fontSize: 14, lineHeight: 20 },
  itemMeta: { color: colors.textMuted, fontSize: 13, fontWeight: '700' },
  snippet: { color: colors.text, fontSize: 15, fontWeight: '700', lineHeight: 22 },
  diaryRow: { gap: 4 },
  input: {
    backgroundColor: colors.background,
    borderRadius: 16,
    color: colors.text,
    fontSize: 16,
    fontWeight: '600',
    lineHeight: 24,
    minHeight: 96,
    paddingHorizontal: 14,
    paddingVertical: 14,
  },
  error: { color: colors.danger, fontSize: 13, fontWeight: '700' },
  btn: {
    alignItems: 'center',
    backgroundColor: colors.accentBlue,
    borderRadius: radii.pill,
    paddingVertical: 12,
  },
  btnText: { color: colors.card, fontSize: 15, fontWeight: '700' },
  ghostBtn: { alignItems: 'center', paddingVertical: 4 },
  ghostText: { color: colors.textMuted, fontSize: 13, fontWeight: '600' },
  saved: { color: colors.accentBlue, fontSize: 13, fontWeight: '600' },
  pressed: { opacity: 0.85 },
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  chip: {
    backgroundColor: colors.background,
    borderRadius: radii.pill,
    paddingHorizontal: 14,
    paddingVertical: 8,
  },
  chipActive: { backgroundColor: colors.chipActive },
  chipText: { color: colors.textMuted, fontSize: 13, fontWeight: '700' },
  chipTextActive: { color: colors.card },
  placeRow: { alignItems: 'center', flexDirection: 'row', gap: 8 },
  placeBody: { flex: 1, gap: 2 },
  placeTitle: { color: colors.text, fontSize: 15, fontWeight: '700' },
  placeBadge: { color: colors.textMuted, fontSize: 12, fontWeight: '600' },
  deleteBtn: {
    backgroundColor: colors.background,
    borderRadius: radii.pill,
    paddingHorizontal: 12,
    paddingVertical: 8,
  },
  deleteText: { color: colors.danger, fontSize: 13, fontWeight: '700' },
});
