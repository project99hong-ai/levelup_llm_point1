import { router } from 'expo-router';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { useEffect, useMemo, useRef, useState, type ComponentRef, type SetStateAction } from 'react';
import {
  Alert,
  KeyboardAvoidingView,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';

import { proposalToDraftSlots, requestAssistantChat } from '@/src/api/assistantClient';
import { apiFetch } from '@/src/api/client';
import { clearToken } from '@/src/api/deviceAuth';
import { AppIcon, SparkleIcon } from '@/src/components/AppIcon';
import { ScreenBackdrop } from '@/src/components/ScreenBackdrop';
import { SoftCard } from '@/src/components/SoftCard';
import { parseAssistantIntent } from '@/src/domain/assistantIntent';
import { buildAssistantTimeline, isTodayBriefing } from '@/src/domain/assistantTimeline';
import {
  createChat,
  parseStoredChats,
  planProgress,
  shouldOfferCalendarSave,
  updateChat,
  type AssistantChat,
  type AssistantChats,
  type ChatMessage,
  type DraftSession,
} from '@/src/domain/assistantChats';
import { buildAssistantReply } from '@/src/domain/assistantReply';
import { LIFE_THEMES, themeLabel, type LifeTheme } from '@/src/domain/lifeTheme';
import type { ScheduleItem } from '@/src/domain/schedule';
import { findConflicts, summarizeConflicts } from '@/src/domain/scheduleConflict';
import {
  applyInterviewAnswer,
  buildConfirmDraft,
  calendarDetailsFromConversation,
  calendarDetailsToDraft,
  missingInterviewQuestions,
  parseScheduleUtterance,
  shouldStartDraftSession,
  slotsToCreateInput,
  type ScheduleDraftSlots,
} from '@/src/domain/scheduleDraft';
import { usePrivacy } from '@/src/state/PrivacyContext';
import { useProgress } from '@/src/state/ProgressContext';
import { useReview } from '@/src/state/ReviewContext';
import { useSchedule } from '@/src/state/ScheduleContext';
import { colors, radii, shadows } from '@/src/theme/tokens';
import { useVoiceInput } from '@/src/voice/useVoiceInput';

const CHAT_STORAGE_KEY = 'levelup.assistant.chats.v1';

function localDayISO(d = new Date()): string {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

function newId() {
  return `m_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
}

function homeLabelOf(
  places: { label: string; name: string }[],
): string {
  const home = places.find((place) => place.label === 'home' && place.name.trim());
  return home?.name.trim() || '집';
}

function blankToNull(value: string): string | null {
  const trimmed = value.trim();
  return trimmed ? trimmed : null;
}

function formatDraftTime(slots: ScheduleDraftSlots): string {
  const start = slots.startHM ?? '09:00';
  const end = slots.endHM ?? '';
  const endDate = slots.endDayISO && slots.endDayISO !== slots.dayISO ? `${slots.endDayISO} ` : '';
  return end ? `${slots.dayISO} ${start}–${endDate}${end}` : `${slots.dayISO} ${start}`;
}

function nowStamp(d = new Date()): string {
  const h = d.getHours();
  const period = h < 12 ? '오전' : '오후';
  const h12 = h % 12 === 0 ? 12 : h % 12;
  const day = localDayISO(d) === localDayISO() ? '오늘' : `${d.getMonth() + 1}월 ${d.getDate()}일`;
  return `${day}, ${period} ${h12}:${String(d.getMinutes()).padStart(2, '0')}`;
}

function confirmIntro(): string {
  return '초안이에요. 테마를 바꾸거나 수정한 뒤, 확정하면 오늘 일정에 넣어요.';
}

async function assistantFetch(path: string, init?: RequestInit): Promise<Response> {
  const response = await apiFetch(path, init);
  if (response.status !== 401) return response;
  await clearToken();
  return apiFetch(path, init);
}

export default function AssistantScreen() {
  const { items, add, addMany, toggle, ready: schedulesReady } = useSchedule();
  const { state: reviewState } = useReview();
  const { sensitiveEnabled, places } = usePrivacy();
  const { applyCheckin, ready: progressReady } = useProgress();
  const [busy, setBusy] = useState(false);
  const [chatState, setChatState] = useState<AssistantChats>({ activeId: null, chats: [] });
  const [ready, setReady] = useState(false);
  const [storageError, setStorageError] = useState(false);
  const [currentTime, setCurrentTime] = useState(() => Date.now());
  const [showChats, setShowChats] = useState(false);
  const [calendarDetailsMessageId, setCalendarDetailsMessageId] = useState<string | null>(null);
  const saveChain = useRef<Promise<void>>(Promise.resolve());
  const activeChat = chatState.chats.find((chat) => chat.id === chatState.activeId);
  const draft = activeChat?.draft ?? '';
  const session: DraftSession = activeChat?.session ?? { phase: 'idle' };
  const messages = activeChat?.messages ?? [];
  const scrollRef = useRef<ComponentRef<typeof ScrollView>>(null);
  const sendingRef = useRef(false);
  const savingRef = useRef(false);
  const togglingRef = useRef(new Set<string>());
  const [togglingIds, setTogglingIds] = useState<string[]>([]);
  const [toggleError, setToggleError] = useState('');
  const voice = useVoiceInput();

  useEffect(() => {
    const timer = setInterval(() => setCurrentTime(Date.now()), 60_000);
    return () => clearInterval(timer);
  }, []);

  useEffect(() => {
    let mounted = true;
    AsyncStorage.getItem(CHAT_STORAGE_KEY).then((raw) => {
      if (!mounted) return;
      const stored = parseStoredChats(raw);
      if (stored.chats.length === 0) {
        const chat = createChat(newId(), new Date().toISOString());
        setChatState({ activeId: chat.id, chats: [chat] });
      } else {
        setChatState(stored);
      }
      setReady(true);
    }).catch(() => {
      if (mounted) setStorageError(true);
    });
    return () => { mounted = false; };
  }, []);

  useEffect(() => {
    if (!ready) return;
    const snapshot = JSON.stringify(chatState);
    saveChain.current = saveChain.current
      .catch(() => undefined)
      .then(() => AsyncStorage.setItem(CHAT_STORAGE_KEY, snapshot))
      .then(() => setStorageError(false))
      .catch(() => setStorageError(true));
  }, [chatState, ready]);

  function updateActiveChat(update: (chat: AssistantChat) => AssistantChat) {
    setChatState((prev) => prev.activeId
      ? { ...prev, chats: updateChat(prev.chats, prev.activeId, update) }
      : prev);
  }

  function setDraft(value: string) {
    updateActiveChat((chat) => ({ ...chat, draft: value }));
  }

  function setMessages(value: SetStateAction<ChatMessage[]>) {
    updateActiveChat((chat) => ({
      ...chat,
      messages: typeof value === 'function' ? value(chat.messages) : value,
    }));
  }

  function setSession(value: SetStateAction<DraftSession>) {
    updateActiveChat((chat) => ({
      ...chat,
      session: typeof value === 'function' ? value(chat.session) : value,
    }));
  }

  function startNewChat() {
    if (busy || sendingRef.current || savingRef.current || !ready) return;
    if (voice.listening) voice.stop();
    setCalendarDetailsMessageId(null);
    const chat = createChat(newId(), new Date().toISOString());
    setChatState((prev) => ({
      activeId: chat.id,
      chats: [...prev.chats.filter((item) => item.messages.length > 0 || item.draft.trim()), chat],
    }));
    setShowChats(false);
  }

  function openChat(id: string) {
    if (busy || sendingRef.current || savingRef.current) return;
    if (voice.listening) voice.stop();
    setCalendarDetailsMessageId(null);
    setChatState((prev) => ({ ...prev, activeId: id }));
    setShowChats(false);
  }

  function toggleVoice() {
    if (voice.listening) {
      voice.stop();
      return;
    }
    if (!voice.supported) {
      const message = '이 기기에서는 아직 음성 입력을 지원하지 않아요. 키보드의 마이크 버튼을 사용해 주세요.';
      if (Platform.OS === 'web') window.alert(message);
      else Alert.alert('음성 입력', message);
      return;
    }
    const base = draft.trim();
    voice.start((text) => setDraft(base ? `${base} ${text}` : text));
  }
  const dayISO = localDayISO();
  const homeLabel = homeLabelOf(places);

  const ctx = useMemo(
    () => ({ dayISO, items, reviews: reviewState.reviews }),
    [dayISO, items, reviewState.reviews],
  );

  function pushBot(text: string, extra?: Pick<ChatMessage, 'navigate' | 'confirmed' | 'timelineDay'>) {
    setMessages((prev) => [
      ...prev,
      { id: newId(), role: 'bot', text, sensitive: sensitiveEnabled, ...extra },
    ]);
  }

  function enterDraftFromUtterance(text: string) {
    const slots = parseScheduleUtterance(text, dayISO);
    const missing = missingInterviewQuestions(slots, { sensitiveEnabled });
    if (missing[0]) {
      setSession({ phase: 'interview', slots, current: missing[0] });
      pushBot(missing[0].prompt);
      return;
    }
    const confirm = buildConfirmDraft(slots, { sensitiveEnabled, homeLabel });
    setSession({
      phase: 'confirm',
      slots: confirm.slots,
      travelHint: confirm.travelHint,
      editing: false,
    });
    pushBot(confirmIntro());
  }

  function answerInterview(text: string, current: Extract<DraftSession, { phase: 'interview' }>) {
    const nextSlots = applyInterviewAnswer(current.slots, current.current.id, text);
    const missing = missingInterviewQuestions(nextSlots, { sensitiveEnabled });
    if (missing[0]) {
      setSession({ phase: 'interview', slots: nextSlots, current: missing[0] });
      pushBot(missing[0].prompt);
      return;
    }
    const confirm = buildConfirmDraft(nextSlots, { sensitiveEnabled, homeLabel });
    setSession({
      phase: 'confirm',
      slots: confirm.slots,
      travelHint: confirm.travelHint,
      editing: false,
    });
    pushBot(confirmIntro());
  }

  function replyWithQuery(text: string) {
    if (isTodayBriefing(text)) {
      pushBot('오늘 일정을 시간순으로 정리했어요. 😊', { timelineDay: localDayISO() });
      return;
    }
    const intent = parseAssistantIntent(text);
    const reply = buildAssistantReply(intent, ctx);
    pushBot(reply.text, { navigate: reply.navigate });
  }

  async function send(quickReply?: string) {
    const text = (quickReply ?? draft).trim();
    if (!text || !ready || busy || sendingRef.current || savingRef.current) return;
    sendingRef.current = true;
    setBusy(true);
    setDraft('');
    setMessages((prev) => [
      ...prev,
      { id: newId(), role: 'user', text, sensitive: sensitiveEnabled },
    ]);
    try {
      if (session.phase === 'interview') {
        answerInterview(text, session);
        return;
      }

      const now = new Date();
      const showTimeline = isTodayBriefing(text);
      const remote = await requestAssistantChat(
        {
          message: text,
          messages: messages
            .filter((message) => sensitiveEnabled || !message.sensitive)
            .slice(-12)
            .map((message) => ({
              role: message.role === 'bot' ? 'assistant' : 'user',
              content: message.confirmed
                ? `${message.text}\n사용자가 확정 버튼을 눌러 저장한 일정: ${message.confirmed.map((item) => `${item.title} (${item.startsAt} ~ ${item.endsAt})`).join(', ')}`
                : message.text,
            })),
          context: {
            dayISO: localDayISO(now),
            nowISO: now.toISOString(),
            timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
            schedules: sensitiveEnabled
              ? items
              : items.map(({ place, people, notes, ...item }) => item),
            reviews: reviewState.reviews,
            sensitiveEnabled,
            savedPlaces: sensitiveEnabled ? places : [],
            showTimeline,
          },
        },
        assistantFetch,
      );
      if (remote.ok) {
        pushBot(remote.text, {
          navigate: remote.navigate,
          ...(showTimeline ? { timelineDay: localDayISO(now) } : {}),
        });
        if (remote.proposals && remote.proposals.length > 1) {
          setSession({ phase: 'plan', slotsList: remote.proposals.map(proposalToDraftSlots), editingIndex: null });
        } else if (remote.proposal) {
          const slots = proposalToDraftSlots(remote.proposal);
          const confirm = buildConfirmDraft(slots, { sensitiveEnabled, homeLabel });
          setSession({ phase: 'confirm', ...confirm, editing: false });
        }
        return;
      }

      if (shouldStartDraftSession(text, dayISO)) {
        enterDraftFromUtterance(text);
        return;
      }
      replyWithQuery(text);
    } finally {
      sendingRef.current = false;
      setBusy(false);
      requestAnimationFrame(() => scrollRef.current?.scrollToEnd({ animated: true }));
    }
  }

  async function toggleTimelineItem(id: string) {
    if (togglingRef.current.has(id)) return;
    togglingRef.current.add(id);
    setTogglingIds(Array.from(togglingRef.current));
    setToggleError('');
    try {
      const updated = await toggle(id);
      if (!updated) {
        setToggleError('일정을 찾을 수 없어요. 캘린더에서 확인해 주세요.');
      } else if (progressReady) {
        await applyCheckin(id, localDayISO(new Date(updated.startsAt)), updated.status === 'completed');
      }
    } catch {
      setToggleError('완료 상태를 저장하지 못했어요. 다시 시도해 주세요.');
    } finally {
      togglingRef.current.delete(id);
      setTogglingIds(Array.from(togglingRef.current));
    }
  }

  function patchConfirm(patch: Partial<ScheduleDraftSlots>) {
    setSession((prev) => {
      if (prev.phase !== 'confirm') return prev;
      const slots = { ...prev.slots, ...patch };
      const confirm = buildConfirmDraft(slots, { sensitiveEnabled, homeLabel });
      return { ...prev, slots: confirm.slots, travelHint: confirm.travelHint };
    });
  }

  function createCalendarDetailsDraft(slots: ScheduleDraftSlots) {
    const confirm = buildConfirmDraft(slots, { sensitiveEnabled, homeLabel });
    setMessages((prev) => [
      ...prev,
      { id: newId(), role: 'user', text: `${slots.title} · ${slots.dayISO} ${slots.startHM} ~ ${slots.endDayISO ?? slots.dayISO} ${slots.endHM}`, sensitive: sensitiveEnabled },
      { id: newId(), role: 'bot', text: '입력한 일정의 초안이에요. 내용을 확인한 뒤 확정해 주세요.', sensitive: sensitiveEnabled },
    ]);
    setCalendarDetailsMessageId(null);
    setSession({ phase: 'confirm', ...confirm, editing: false });
  }

  async function confirmDraft() {
    if (session.phase !== 'confirm' || busy || savingRef.current) return;
    savingRef.current = true;
    setBusy(true);
    try {
      const slots = session.slots;
      const input = slotsToCreateInput(slots);
      await add({
        ...input,
        place: slots.place ?? input.place,
        notes: slots.notes ?? input.notes,
      });
      setSession({ phase: 'idle' });
      pushBot(`확정 완료 · ${input.title} 일정을 추가했어요.`, {
        confirmed: [{ title: input.title, startsAt: input.startsAt, endsAt: input.endsAt }],
      });
    } catch {
      pushBot('일정을 저장하지 못했어요. 다시 확인해 주세요.');
    } finally {
      savingRef.current = false;
      setBusy(false);
      requestAnimationFrame(() => scrollRef.current?.scrollToEnd({ animated: true }));
    }
  }

  async function confirmPlan() {
    if (session.phase !== 'plan' || busy || savingRef.current) return;
    if (!session.slotsList.every(validDraft)) {
      pushBot('날짜와 시간을 확인해 주세요. 예: 2026-12-07, 15:30');
      return;
    }
    savingRef.current = true;
    setBusy(true);
    try {
      const inputs = session.slotsList.map(slotsToCreateInput);
      const created = await addMany(inputs);
      setSession({ phase: 'idle' });
      pushBot(`확정 완료 · ${inputs.length}개 일정을 추가했어요.`, {
        confirmed: created.map(({ id, title, startsAt, endsAt }) => ({ id, title, startsAt, endsAt })),
      });
    } catch {
      pushBot('일정을 저장하지 못했어요. 다시 확인해 주세요.');
    } finally {
      savingRef.current = false;
      setBusy(false);
    }
  }

  return (
    <ScreenBackdrop variant="assistant">
      <KeyboardAvoidingView
        behavior={Platform.OS === 'ios' ? 'padding' : undefined}
        style={styles.flex}
        keyboardVerticalOffset={12}
      >
        <View style={styles.content}>
          <View style={styles.header}>
            <View style={styles.botBadge}>
              <SparkleIcon color={colors.accentBlue} size={20} />
            </View>
            <Text style={styles.title}>AI 비서</Text>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={showChats ? '대화로 돌아가기' : '대화 목록'}
              disabled={busy || !ready}
              onPress={() => setShowChats((value) => !value)}
              style={styles.headerAction}
            >
              <Text style={styles.headerActionText}>{showChats ? '닫기' : '대화 목록'}</Text>
            </Pressable>
          </View>

          {storageError ? (
            <Text accessibilityRole="alert" style={styles.storageError}>
              {ready ? '대화를 저장하지 못했어요. 기기 저장 공간을 확인해 주세요.' : '대화 기록을 불러오지 못했어요. 앱을 다시 열어 주세요.'}
            </Text>
          ) : null}
          {showChats ? (
            <ScrollView contentContainerStyle={styles.chatList}>
              <Pressable accessibilityRole="button" onPress={startNewChat} style={styles.newChatButton}>
                <Text style={styles.newChatText}>＋ 새 대화</Text>
              </Pressable>
              {[...chatState.chats].reverse().map((chat) => (
                <Pressable
                  key={chat.id}
                  accessibilityRole="button"
                  accessibilityState={{ selected: chat.id === chatState.activeId }}
                  onPress={() => openChat(chat.id)}
                  style={styles.chatListItem}
                >
                  <Text numberOfLines={1} style={styles.chatListTitle}>
                    {chat.messages.find((message) => message.role === 'user')?.text || '새 대화'}
                  </Text>
                  <Text style={styles.chatListDate}>{new Date(chat.createdAt).toLocaleDateString()}</Text>
                </Pressable>
              ))}
            </ScrollView>
          ) : (
          <>
          <ScrollView
            ref={scrollRef}
            contentContainerStyle={styles.thread}
            showsVerticalScrollIndicator={false}
            onContentSizeChange={() => scrollRef.current?.scrollToEnd({ animated: true })}
          >
            <Text style={styles.stamp}>{activeChat ? nowStamp(new Date(activeChat.createdAt)) : ''}</Text>
            <View style={styles.botBubble}>
              <Text style={styles.bubbleText}>
                안녕하세요! 무엇을 할까요? 일정에서 가장 좋은 시간을 찾아 드릴게요.
              </Text>
            </View>
            {messages.map((m) =>
              m.role === 'bot' ? (
                <View key={m.id} style={styles.botBubble}>
                  <Text style={styles.bubbleText}>{m.text}</Text>
                  {m.id === messages[messages.length - 1]?.id && !draft.trim() && !busy &&
                    shouldOfferCalendarSave(messages, session.phase) ? (
                    calendarDetailsMessageId === m.id ? (
                    <CalendarDetailsCard
                      messages={messages}
                      today={localDayISO()}
                      onCancel={() => setCalendarDetailsMessageId(null)}
                      onCreate={createCalendarDetailsDraft}
                    />
                    ) : (
                    <Pressable
                      accessibilityRole="button"
                      onPress={() => setCalendarDetailsMessageId(m.id)}
                      style={({ pressed }) => [styles.confirmBtn, styles.saveOffer, pressed && styles.pressed]}
                    >
                      <Text style={styles.confirmText}>캘린더에 저장하기</Text>
                    </Pressable>
                    )
                  ) : null}
                  {m.timelineDay && schedulesReady ? (
                    <AssistantTimelineCard
                      dayISO={m.timelineDay}
                      items={items}
                      now={new Date(currentTime)}
                      onToggle={(id) => void toggleTimelineItem(id)}
                      togglingIds={togglingIds}
                    />
                  ) : null}
                  {m.timelineDay && toggleError ? (
                    <Text accessibilityRole="alert" style={styles.storageError}>{toggleError}</Text>
                  ) : null}
                  {m.confirmed ? (
                    <View style={styles.savedBadge}>
                      <Text style={styles.savedBadgeText}>✓ 일정 확정됨</Text>
                      <Pressable accessibilityRole="button" onPress={() => router.push('/calendar')}>
                        <Text style={styles.savedLink}>캘린더에서 보기</Text>
                      </Pressable>
                      {planProgress(m.confirmed, items, currentTime) ? (
                        <>
                          <Text style={styles.bubbleText}>
                            {planProgress(m.confirmed, items, currentTime)?.completed} / {m.confirmed.length}회 완료했어요.
                            {planProgress(m.confirmed, items, currentTime)?.missing ? ' 일부 일정은 찾을 수 없어요.' : ''} 함께 돌아볼까요?
                          </Text>
                          <Pressable accessibilityRole="button" onPress={() => {
                            const results = m.confirmed!.map((entry) => {
                              const item = items.find((candidate) => candidate.id === entry.id);
                              return `${entry.title} ${entry.startsAt}: ${item?.status ?? '일정을 찾을 수 없음'}`;
                            }).join(', ');
                            setDraft(`이번 계획의 진행 상황을 살펴보고 다음 계획을 조정해줘. ${results}`);
                          }}>
                            <Text style={styles.savedLink}>진행 상황 점검하기</Text>
                          </Pressable>
                        </>
                      ) : null}
                    </View>
                  ) : null}
                  {m.navigate ? (
                    <Pressable
                      accessibilityRole="button"
                      onPress={() => router.push(m.navigate!)}
                      style={({ pressed }) => [styles.confirmBtn, pressed && styles.pressed]}
                    >
                      <Text style={styles.confirmText}>
                        {m.navigate === '/plan/week' ? '주간 계획 열기' : '월·연 계획 열기'}
                      </Text>
                    </Pressable>
                  ) : null}
                </View>
              ) : (
                <View key={m.id} style={styles.userBubble}>
                  <Text style={styles.userBubbleText}>{m.text}</Text>
                </View>
              ),
            )}
            {session.phase === 'confirm' ? (
              <ConfirmDraftCard
                confirmDisabled={busy || !validDraft(session.slots)}
                editing={session.editing}
                onChangeTheme={(theme) => patchConfirm({ theme })}
                onConfirm={() => void confirmDraft()}
                onPatch={patchConfirm}
                onToggleEdit={() =>
                  setSession((prev) =>
                    prev.phase === 'confirm' ? { ...prev, editing: !prev.editing } : prev,
                  )
                }
                conflictNote={draftConflictNote(items, session.slots)}
                slots={session.slots}
                travelHint={sensitiveEnabled ? session.travelHint : null}
              />
            ) : null}
            {session.phase === 'plan' ? (
              <SoftCard style={[styles.botBubble, styles.confirmCard]}>
                <Text style={styles.cardEyebrow}>{session.slotsList.length}개 일정 초안</Text>
                {session.slotsList.map((slots, index) => (
                  <View key={index} style={styles.planItem}>
                    <Text style={styles.bubbleText}>{slots.dayISO} · {slots.startHM}–{slots.endHM}  {slots.title}</Text>
                    {draftPlanConflictNote(items, session.slotsList, index) ? (
                      <Text style={styles.conflictNote}>{draftPlanConflictNote(items, session.slotsList, index)}</Text>
                    ) : null}
                    {session.editingIndex === index ? (
                      <View style={styles.editBlock}>
                        {(['title', 'dayISO', 'startHM', 'endHM'] as const).map((field) => (
                          <Field key={field} label={{ title: '제목', dayISO: '날짜 (YYYY-MM-DD)', startHM: '시작', endHM: '종료' }[field]}
                            value={slots[field] ?? ''}
                            onChangeText={(value) => setSession((prev) => prev.phase !== 'plan' ? prev : {
                              ...prev,
                              slotsList: prev.slotsList.map((entry, i) => i === index ? { ...entry, [field]: value } : entry),
                            })}
                          />
                        ))}
                      </View>
                    ) : null}
                    <Pressable accessibilityRole="button" onPress={() => setSession((prev) => prev.phase !== 'plan' ? prev : {
                      ...prev, editingIndex: prev.editingIndex === index ? null : index,
                    })}>
                      <Text style={styles.savedLink}>{session.editingIndex === index ? '완료' : '수정'}</Text>
                    </Pressable>
                  </View>
                ))}
                <Pressable accessibilityRole="button" disabled={busy} onPress={() => void confirmPlan()} style={styles.confirmBtn}>
                  <Text style={styles.confirmText}>{session.slotsList.length}개 일정 확정</Text>
                </Pressable>
              </SoftCard>
            ) : null}
            {busy ? (
              <View style={styles.analyzingRow}>
                <View style={[styles.analyzingDot, { backgroundColor: colors.peach }]} />
                <View style={[styles.analyzingDot, { backgroundColor: colors.accentBlue }]} />
                <Text style={styles.analyzing}>분석 중...</Text>
              </View>
            ) : null}
          </ScrollView>

          <View style={styles.composer}>
            <TextInput
              onChangeText={setDraft}
              onSubmitEditing={() => void send()}
              placeholder={voice.listening ? '듣고 있어요...' : '메시지 입력... (예: 11시 운동)'}
              placeholderTextColor={colors.textMuted}
              returnKeyType="send"
              style={styles.input}
              value={draft}
            />
            <Pressable
              accessibilityLabel={voice.listening ? '음성 입력 중지' : '음성으로 입력'}
              accessibilityRole="button"
              accessibilityState={{ selected: voice.listening }}
              onPress={toggleVoice}
              style={({ pressed }) => [
                styles.sendButton,
                voice.listening && styles.micButtonOn,
                pressed && styles.pressed,
              ]}
            >
              <AppIcon color={voice.listening ? colors.card : colors.text} name="mic" size={18} />
            </Pressable>
            <Pressable
              accessibilityLabel="보내기"
              accessibilityRole="button"
              onPress={() => {
                if (voice.listening) voice.stop();
                void send();
              }}
              style={({ pressed }) => [styles.sendButton, pressed && styles.pressed]}
            >
              <View style={styles.sendIcon}>
                <AppIcon color={colors.text} name="send" size={18} />
              </View>
            </Pressable>
          </View>
          </>
          )}
        </View>
      </KeyboardAvoidingView>
    </ScreenBackdrop>
  );
}

function AssistantTimelineCard({
  dayISO, items, now, onToggle, togglingIds,
}: {
  dayISO: string;
  items: ScheduleItem[];
  now: Date;
  onToggle: (id: string) => void;
  togglingIds: string[];
}) {
  const timeline = buildAssistantTimeline(items, dayISO, now);
  const schedules = timeline.rows.filter((row) => row.type === 'schedule');
  const label = dayISO === localDayISO(now) ? '오늘 일정' : `${dayISO} 일정`;
  return (
    <View style={styles.timeline}>
      <Text style={styles.timelineHeading}>{label} · {schedules.length}개</Text>
      {schedules.length === 0 ? <Text style={styles.timelineEmpty}>등록된 일정이 없어요.</Text> : null}
      {timeline.rows.map((row) => {
        if (row.type === 'free') {
          return (
            <View key={`free-${row.startsAt}`} style={styles.timelineRow}>
              <View style={styles.timelineCheckSpace} />
              <Text style={styles.timelineTime}>{row.startHM}</Text>
              <Text style={styles.timelineFree}>☕ {row.minutes}분 여유</Text>
            </View>
          );
        }
        const item = items.find((entry) => entry.id === row.id);
        if (!item) return null;
        const complete = item.status === 'completed';
        const date = new Date(row.startsAt);
        const time = `${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`;
        return (
          <View key={item.id} style={styles.timelineRow}>
            <Pressable
              accessibilityRole="checkbox"
              accessibilityLabel={`${item.title} 완료`}
              accessibilityState={{ checked: complete, disabled: togglingIds.includes(item.id) }}
              disabled={togglingIds.includes(item.id)}
              onPress={() => onToggle(item.id)}
              style={styles.timelineCheckSpace}
            >
              <View style={[styles.timelineCheck, complete && styles.timelineCheckDone]}>
                {complete ? <Text style={styles.timelineCheckMark}>✓</Text> : null}
              </View>
            </Pressable>
            <Text style={styles.timelineTime}>{time}</Text>
            <Text style={[styles.timelineTitle, complete && styles.timelineTitleDone]}>
              {item.title}{row.startsAt !== new Date(item.startsAt).toISOString() ? ' (전날부터)' : ''}
            </Text>
          </View>
        );
      })}
      {timeline.needsReview.length > 0 ? (
        <View style={styles.timelineReview}>
          <Text style={styles.timelineReviewTitle}>확인이 필요한 일정</Text>
          <Text style={styles.timelineReviewText}>{timeline.needsReview.map((item) => item.title).join(', ')}</Text>
        </View>
      ) : null}
      <Pressable accessibilityRole="button" onPress={() => router.push('/calendar')} style={styles.timelineLink}>
        <Text style={styles.savedLink}>캘린더에서 보기</Text>
      </Pressable>
    </View>
  );
}

function draftConflictNote(items: ScheduleItem[], slots: ScheduleDraftSlots): string | null {
  if (!slots.startHM || !validDraft(slots)) return null;
  const conflicts = findConflicts(items, slotsToCreateInput(slots));
  return conflicts.length > 0 ? `주의: ${summarizeConflicts(conflicts)}` : null;
}

function CalendarDetailsCard({ messages, today, onCancel, onCreate }: {
  messages: ChatMessage[];
  today: string;
  onCancel: () => void;
  onCreate: (slots: ScheduleDraftSlots) => void;
}) {
  const [initial] = useState(() => calendarDetailsFromConversation(messages, today));
  const [title, setTitle] = useState(initial.title);
  const [dayISO, setDayISO] = useState(initial.dayISO);
  const [endDayISO, setEndDayISO] = useState(initial.endDayISO);
  const [startHM, setStartHM] = useState(initial.startHM);
  const [endHM, setEndHM] = useState(initial.endHM);
  const [error, setError] = useState('');

  function create() {
    const result = calendarDetailsToDraft({ title, dayISO, endDayISO, startHM, endHM });
    if (!result.slots) { setError(result.error ?? '입력한 내용을 확인해 주세요.'); return; }
    onCreate(result.slots);
  }

  return (
    <View style={styles.calendarDetails}>
      <Text style={styles.cardEyebrow}>일정 정보 입력</Text>
      <Text style={styles.hint}>대화에서 나온 내용을 채웠어요. 날짜와 시간을 확인하고 바꿀 수 있어요.</Text>
      {initial.assumptions.filter((assumption) => {
        if (assumption.startsWith('연도')) return dayISO === initial.dayISO;
        if (assumption.startsWith('시작 시각')) return startHM === initial.startHM;
        if (assumption.startsWith('종료 시각')) return endHM === initial.endHM;
        return endDayISO === initial.endDayISO;
      }).map((assumption) => <Text key={assumption} style={styles.hint}>{assumption}</Text>)}
      <Field label="일정 이름" placeholder="예: CES 연수 출발" value={title} onChangeText={setTitle} />
      <Field label="시작 날짜" placeholder="예: 2027-01-05" value={dayISO} onChangeText={setDayISO} />
      <Field label="시작 시간" placeholder="예: 14:00" value={startHM} onChangeText={setStartHM} />
      <Field label="종료 날짜" placeholder="예: 2027-01-14" value={endDayISO} onChangeText={setEndDayISO} />
      <Field label="종료 시간" placeholder="예: 15:00" value={endHM} onChangeText={setEndHM} />
      {error ? <Text accessibilityRole="alert" style={styles.storageError}>{error}</Text> : null}
      <View style={styles.actionRow}>
        <Pressable accessibilityRole="button" onPress={onCancel} style={styles.editBtn}>
          <Text style={styles.editBtnText}>취소</Text>
        </Pressable>
        <Pressable accessibilityRole="button" onPress={create} style={styles.confirmBtnGrow}>
          <Text style={styles.confirmText}>초안 만들기</Text>
        </Pressable>
      </View>
    </View>
  );
}

function draftPlanConflictNote(items: ScheduleItem[], slotsList: ScheduleDraftSlots[], index: number): string | null {
  const target = slotsList[index];
  if (!validDraft(target)) return null;
  const otherDrafts: ScheduleItem[] = slotsList.flatMap((slots, draftIndex) => {
    if (draftIndex === index || !validDraft(slots)) return [];
    const input = slotsToCreateInput(slots);
    return [{
      ...input,
      id: `draft-${draftIndex}`,
      category: slots.theme,
      status: 'pending' as const,
      completedAt: null,
    }];
  });
  return draftConflictNote([...items, ...otherDrafts], target);
}

function validDraft(slots: ScheduleDraftSlots): boolean {
  if (!slots.title.trim() || !/^\d{4}-\d{2}-\d{2}$/.test(slots.dayISO)) return false;
  const clock = /^(?:[01]\d|2[0-3]):[0-5]\d$/;
  if (!slots.startHM || !slots.endHM || !clock.test(slots.startHM) || !clock.test(slots.endHM)) return false;
  const [year, month, day] = slots.dayISO.split('-').map(Number);
  const date = new Date(year, month - 1, day);
  if (date.getFullYear() !== year || date.getMonth() !== month - 1 || date.getDate() !== day) return false;
  if (slots.endDayISO) return Boolean(calendarDetailsToDraft({ title: slots.title, dayISO: slots.dayISO, endDayISO: slots.endDayISO, startHM: slots.startHM, endHM: slots.endHM }).slots);
  return true;
}

function ConfirmDraftCard({
  slots,
  travelHint,
  conflictNote,
  editing,
  confirmDisabled,
  onToggleEdit,
  onChangeTheme,
  onPatch,
  onConfirm,
}: {
  slots: ScheduleDraftSlots;
  travelHint: string | null;
  conflictNote: string | null;
  editing: boolean;
  confirmDisabled: boolean;
  onToggleEdit: () => void;
  onChangeTheme: (theme: LifeTheme) => void;
  onPatch: (patch: Partial<ScheduleDraftSlots>) => void;
  onConfirm: () => void;
}) {
  const showNotes = editing || Boolean(slots.notes);

  return (
    <SoftCard style={[styles.botBubble, styles.confirmCard]}>
      <Text style={styles.cardEyebrow}>초안</Text>
      {editing ? (
        <View style={styles.editBlock}>
          <Field label="제목" onChangeText={(title) => onPatch({ title })} value={slots.title} />
          <Field label="시작 날짜" onChangeText={(dayISO) => onPatch({ dayISO })} value={slots.dayISO} />
          <Field
            label="시작"
            onChangeText={(startHM) => onPatch({ startHM: blankToNull(startHM) })}
            value={slots.startHM ?? ''}
          />
          <Field
            label="종료 날짜"
            onChangeText={(endDayISO) => onPatch({ endDayISO })}
            value={slots.endDayISO ?? slots.dayISO}
          />
          <Field
            label="종료"
            onChangeText={(endHM) => onPatch({ endHM: blankToNull(endHM) })}
            value={slots.endHM ?? ''}
          />
          <Field
            label="장소"
            onChangeText={(place) => onPatch({ place: blankToNull(place) })}
            value={slots.place ?? ''}
          />
          {showNotes ? (
            <Field
              label="기타"
              onChangeText={(notes) => onPatch({ notes: blankToNull(notes) })}
              value={slots.notes ?? ''}
            />
          ) : null}
        </View>
      ) : (
        <View style={styles.summaryBlock}>
          <Text style={styles.bubbleText}>제목  {slots.title}</Text>
          <Text style={styles.bubbleText}>시간  {formatDraftTime(slots)}</Text>
          <Text style={styles.bubbleText}>장소  {slots.place || '없음'}</Text>
          {showNotes ? <Text style={styles.bubbleText}>기타  {slots.notes}</Text> : null}
        </View>
      )}

      <Text style={styles.chipLabel}>테마</Text>
      <View style={styles.themeRow}>
        {LIFE_THEMES.map((theme) => {
          const active = slots.theme === theme;
          return (
            <Pressable
              key={theme}
              accessibilityRole="button"
              accessibilityState={{ selected: active }}
              onPress={() => onChangeTheme(theme)}
              style={[styles.themeChip, active && styles.themeChipActive]}
            >
              <Text style={[styles.themeChipText, active && styles.themeChipTextActive]}>
                {themeLabel(theme)}
              </Text>
            </Pressable>
          );
        })}
      </View>

      {travelHint ? <Text style={styles.hint}>{travelHint}</Text> : null}
      {conflictNote ? <Text style={styles.conflictNote}>{conflictNote}</Text> : null}

      <View style={styles.actionRow}>
        <Pressable
          accessibilityRole="button"
          onPress={onToggleEdit}
          style={({ pressed }) => [styles.editBtn, pressed && styles.pressed]}
        >
          <Text style={styles.editBtnText}>{editing ? '미리보기' : '수정'}</Text>
        </Pressable>
        <Pressable
          accessibilityRole="button"
          accessibilityState={{ disabled: confirmDisabled }}
          disabled={confirmDisabled}
          onPress={onConfirm}
          style={({ pressed }) => [
            styles.confirmBtnGrow,
            (pressed || confirmDisabled) && styles.pressed,
          ]}
        >
          <Text style={styles.confirmText}>확정</Text>
        </Pressable>
      </View>
    </SoftCard>
  );
}

function Field({
  label,
  value,
  onChangeText,
  placeholder,
}: {
  label: string;
  value: string;
  onChangeText: (value: string) => void;
  placeholder?: string;
}) {
  return (
    <View style={styles.field}>
      <Text style={styles.fieldLabel}>{label}</Text>
      <TextInput
        accessibilityLabel={label}
        onChangeText={onChangeText}
        placeholder={placeholder}
        placeholderTextColor={colors.textMuted}
        style={styles.fieldInput}
        value={value}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  content: {
    flex: 1,
    gap: 18,
    paddingBottom: 120,
    paddingHorizontal: 20,
    paddingTop: 8,
  },
  header: {
    alignItems: 'center',
    flexDirection: 'row',
    justifyContent: 'space-between',
  },
  botBadge: {
    alignItems: 'center',
    backgroundColor: colors.card,
    borderRadius: radii.pill,
    height: 42,
    justifyContent: 'center',
    width: 42,
    ...shadows.soft,
  },
  headerAction: {
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderRadius: radii.pill,
    backgroundColor: colors.card,
  },
  headerActionText: {
    color: colors.accentBlue,
    fontSize: 13,
    fontWeight: '700',
  },
  chatList: {
    gap: 10,
    paddingBottom: 16,
  },
  newChatButton: {
    backgroundColor: colors.accentBlue,
    borderRadius: 18,
    paddingHorizontal: 16,
    paddingVertical: 14,
  },
  newChatText: {
    color: colors.card,
    fontSize: 15,
    fontWeight: '700',
  },
  chatListItem: {
    backgroundColor: colors.card,
    borderRadius: 18,
    gap: 6,
    paddingHorizontal: 16,
    paddingVertical: 14,
  },
  chatListTitle: {
    color: colors.text,
    fontSize: 15,
    fontWeight: '600',
  },
  chatListDate: {
    color: colors.textMuted,
    fontSize: 12,
  },
  storageError: {
    color: colors.danger,
    fontSize: 13,
  },
  savedBadge: { gap: 8, backgroundColor: colors.background, borderRadius: 14, padding: 12 },
  savedBadgeText: { color: colors.accentBlue, fontSize: 14, fontWeight: '700' },
  savedLink: { color: colors.accentBlue, fontSize: 13, fontWeight: '700' },
  planItem: { gap: 7, paddingVertical: 8 },
  title: {
    color: colors.text,
    fontSize: 17,
    fontWeight: '500',
  },
  stamp: {
    alignSelf: 'center',
    color: colors.textMuted,
    fontSize: 12,
    fontWeight: '400',
  },
  thread: {
    flexGrow: 1,
    gap: 12,
    paddingBottom: 8,
  },
  botBubble: {
    alignSelf: 'flex-start',
    backgroundColor: colors.card,
    borderRadius: 20,
    gap: 10,
    maxWidth: '86%',
    paddingHorizontal: 16,
    paddingVertical: 14,
  },
  confirmCard: {
    width: '86%',
  },
  bubbleText: {
    color: colors.text,
    fontSize: 15,
    fontWeight: '400',
    lineHeight: 23,
  },
  timeline: {
    gap: 6,
    minWidth: '100%',
    paddingTop: 4,
  },
  timelineHeading: {
    color: colors.text,
    fontSize: 15,
    fontWeight: '700',
    marginBottom: 5,
  },
  timelineEmpty: {
    color: colors.textMuted,
    fontSize: 14,
  },
  timelineRow: {
    alignItems: 'flex-start',
    flexDirection: 'row',
    minHeight: 32,
  },
  timelineCheckSpace: {
    alignItems: 'center',
    justifyContent: 'center',
    width: 34,
    minHeight: 28,
  },
  timelineCheck: {
    alignItems: 'center',
    borderColor: colors.textMuted,
    borderRadius: 6,
    borderWidth: 1.5,
    height: 21,
    justifyContent: 'center',
    width: 21,
  },
  timelineCheckDone: {
    backgroundColor: colors.accentBlue,
    borderColor: colors.accentBlue,
  },
  timelineCheckMark: {
    color: colors.card,
    fontSize: 14,
    fontWeight: '700',
  },
  timelineTime: {
    color: colors.textMuted,
    fontSize: 13,
    fontWeight: '600',
    lineHeight: 28,
    width: 50,
  },
  timelineTitle: {
    color: colors.text,
    flex: 1,
    fontSize: 14,
    lineHeight: 22,
    paddingTop: 3,
  },
  timelineTitleDone: {
    color: colors.textMuted,
    textDecorationLine: 'line-through',
  },
  timelineFree: {
    color: colors.textMuted,
    flex: 1,
    fontSize: 13,
    lineHeight: 28,
  },
  timelineReview: {
    backgroundColor: colors.background,
    borderRadius: 14,
    gap: 5,
    marginTop: 6,
    padding: 12,
  },
  timelineReviewTitle: {
    color: colors.text,
    fontSize: 13,
    fontWeight: '700',
  },
  timelineReviewText: {
    color: colors.textMuted,
    fontSize: 13,
    lineHeight: 19,
  },
  timelineLink: {
    alignSelf: 'flex-start',
    paddingVertical: 8,
  },
  cardEyebrow: {
    color: colors.accentBlue,
    fontSize: 12,
    fontWeight: '800',
  },
  summaryBlock: { gap: 4 },
  editBlock: { gap: 10 },
  field: { gap: 6 },
  fieldLabel: {
    color: colors.textMuted,
    fontSize: 12,
    fontWeight: '700',
  },
  fieldInput: {
    backgroundColor: colors.background,
    borderRadius: 14,
    color: colors.text,
    fontSize: 15,
    fontWeight: '600',
    paddingHorizontal: 12,
    paddingVertical: 10,
  },
  chipLabel: {
    color: colors.textMuted,
    fontSize: 12,
    fontWeight: '700',
    marginTop: 2,
  },
  themeRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 8,
  },
  themeChip: {
    backgroundColor: colors.background,
    borderRadius: radii.pill,
    paddingHorizontal: 12,
    paddingVertical: 8,
  },
  themeChipActive: {
    backgroundColor: colors.chipActive,
  },
  themeChipText: {
    color: colors.textMuted,
    fontSize: 13,
    fontWeight: '700',
  },
  themeChipTextActive: {
    color: colors.card,
  },
  hint: {
    color: colors.textMuted,
    fontSize: 13,
    lineHeight: 20,
  },
  conflictNote: {
    color: colors.danger,
    fontSize: 13,
    fontWeight: '700',
    lineHeight: 20,
  },
  actionRow: {
    flexDirection: 'row',
    gap: 8,
    marginTop: 4,
  },
  editBtn: {
    alignItems: 'center',
    backgroundColor: colors.background,
    borderRadius: radii.pill,
    flex: 1,
    paddingVertical: 10,
  },
  editBtnText: {
    color: colors.text,
    fontSize: 14,
    fontWeight: '700',
  },
  confirmBtn: {
    alignItems: 'center',
    backgroundColor: colors.accentBlue,
    borderRadius: radii.pill,
    paddingVertical: 10,
  },
  saveOffer: { marginTop: 12, paddingHorizontal: 16 },
  calendarDetails: { gap: 10, marginTop: 6 },
  confirmBtnGrow: {
    alignItems: 'center',
    backgroundColor: colors.accentBlue,
    borderRadius: radii.pill,
    flex: 1,
    paddingVertical: 10,
  },
  confirmText: {
    color: colors.card,
    fontSize: 14,
    fontWeight: '700',
  },
  userBubble: {
    alignSelf: 'flex-end',
    backgroundColor: colors.chipActive,
    borderRadius: 20,
    maxWidth: '80%',
    paddingHorizontal: 16,
    paddingVertical: 14,
  },
  userBubbleText: {
    color: colors.card,
    fontSize: 15,
    fontWeight: '500',
    lineHeight: 23,
  },
  analyzingRow: {
    alignItems: 'center',
    flexDirection: 'row',
    gap: 6,
    marginLeft: 4,
  },
  analyzingDot: {
    borderRadius: 3,
    height: 6,
    width: 6,
  },
  analyzing: {
    color: colors.textMuted,
    fontSize: 14,
    fontWeight: '400',
    marginLeft: 4,
  },
  composer: {
    alignItems: 'center',
    backgroundColor: colors.card,
    borderRadius: radii.pill,
    flexDirection: 'row',
    gap: 8,
    paddingLeft: 8,
    paddingRight: 6,
    paddingVertical: 6,
    ...shadows.soft,
  },
  input: {
    color: colors.text,
    flex: 1,
    fontSize: 15,
    paddingHorizontal: 12,
    paddingVertical: 10,
  },
  micButtonOn: {
    backgroundColor: colors.accentBlue,
  },
  sendIcon: {
    transform: [{ rotate: '90deg' }],
  },
  sendButton: {
    alignItems: 'center',
    backgroundColor: '#F2F3F8',
    borderRadius: radii.pill,
    height: 42,
    justifyContent: 'center',
    width: 42,
  },
  pressed: { opacity: 0.85 },
});
