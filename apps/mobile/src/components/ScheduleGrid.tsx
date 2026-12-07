import { useEffect, useMemo, useState } from 'react';
import { Modal, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';

import { gridHourRange, layoutDay, type GridBlock, type GridOverflow } from '../domain/dayGrid';
import { THEME_META, normalizeTheme } from '../domain/lifeTheme';
import type { ScheduleItem } from '../domain/schedule';
import { colors, shadows } from '../theme/tokens';

const GUTTER = 44;
const weekLabels = ['일', '월', '화', '수', '목', '금', '토'];

function hm(iso: string): string {
  const d = new Date(iso);
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

function scheduleTimeLabel(item: ScheduleItem): string {
  const start = new Date(item.startsAt);
  const end = new Date(item.endsAt);
  if (localDayISO(start) === localDayISO(end)) return `${hm(item.startsAt)}–${hm(item.endsAt)}`;
  return `${start.getMonth() + 1}/${start.getDate()} ${hm(item.startsAt)}–${end.getMonth() + 1}/${end.getDate()} ${hm(item.endsAt)}`;
}

function localDayISO(d: Date): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

function dayItemsFor(items: ScheduleItem[], dayISO: string): ScheduleItem[] {
  const [y, m, d] = dayISO.split('-').map(Number);
  const start = new Date(y, m - 1, d).getTime();
  const end = new Date(y, m - 1, d + 1).getTime();
  return items.filter((it) => new Date(it.startsAt).getTime() < end && new Date(it.endsAt).getTime() > start);
}

function useNowMinutes(): number {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const timer = setInterval(() => setNow(new Date()), 60_000);
    return () => clearInterval(timer);
  }, []);
  return now.getHours() * 60 + now.getMinutes();
}

function slotStyle(startMin: number, endMin: number, col: number, cols: number, startHour: number, hourHeight: number) {
  const top = ((startMin - startHour * 60) / 60) * hourHeight;
  const height = Math.max(22, ((endMin - startMin) / 60) * hourHeight);
  return {
    top,
    height,
    left: `${(col / cols) * 100}%` as `${number}%`,
    width: `${100 / cols}%` as `${number}%`,
  };
}

function HourAxis({ startHour, endHour, hourHeight }: { startHour: number; endHour: number; hourHeight: number }) {
  return (
    <>
      {Array.from({ length: endHour - startHour + 1 }, (_, i) => (
        <View key={i} pointerEvents="none" style={[styles.hourLine, { top: i * hourHeight }]}>
          <Text style={styles.hourLabel}>{`${String(startHour + i).padStart(2, '0')}:00`}</Text>
        </View>
      ))}
    </>
  );
}

function NowLine({ startHour, endHour, hourHeight }: { startHour: number; endHour: number; hourHeight: number }) {
  const nowMin = useNowMinutes();
  if (nowMin < startHour * 60 || nowMin > endHour * 60) return null;
  return (
    <View pointerEvents="none" style={[styles.nowLine, { top: ((nowMin - startHour * 60) / 60) * hourHeight }]}>
      <View style={styles.nowDot} />
    </View>
  );
}

function Block({
  block,
  startHour,
  hourHeight,
  compact,
  onPress,
  onToggle,
}: {
  block: GridBlock;
  startHour: number;
  hourHeight: number;
  compact: boolean;
  onPress?: (id: string) => void;
  onToggle?: (id: string) => void;
}) {
  const { item } = block;
  const completed = item.status === 'completed';
  const pos = slotStyle(block.startMin, block.endMin, block.col, block.cols, startHour, hourHeight);
  const roomy = pos.height >= 40;
  const narrow = block.cols >= 3;
  const showCheck = !compact && !narrow && Boolean(onToggle);
  return (
    <View style={[styles.slot, pos]}>
      <Pressable
        accessibilityLabel={`${item.title} 수정`}
        accessibilityRole="button"
        onPress={() => onPress?.(item.id)}
        style={({ pressed }) => [
          compact
            ? [styles.block, styles.blockCompact]
            : [styles.blockCard, narrow && styles.blockCardNarrow, !roomy && styles.blockCardShort],
          (completed || item.status === 'skipped') && styles.blockDone,
          pressed && styles.pressed,
        ]}
      >
        <Text
          numberOfLines={!compact && roomy && block.cols === 1 ? 2 : 1}
          style={[
            compact ? styles.blockTitleCompact : narrow ? styles.blockTitleNarrow : styles.blockTitle,
            showCheck && styles.titleRoom,
            completed && styles.titleDone,
          ]}
        >
          {item.title}
        </Text>
        {!compact && roomy ? (
          <Text numberOfLines={1} style={[styles.blockTime, narrow && styles.blockTimeNarrow]}>
            {narrow ? hm(item.startsAt) : scheduleTimeLabel(item)}
          </Text>
        ) : null}
      </Pressable>
      {showCheck && onToggle ? (
        <Pressable
          accessibilityLabel={`${item.title} 완료 토글`}
          accessibilityRole="checkbox"
          accessibilityState={{ checked: completed }}
          hitSlop={8}
          onPress={() => onToggle(item.id)}
          style={[styles.check, { top: roomy ? 10 : Math.max(2, (pos.height - 20) / 2) }, completed && styles.checkOn]}
        >
          {completed ? <Text style={styles.checkMark}>✓</Text> : null}
        </Pressable>
      ) : null}
    </View>
  );
}

function OverflowChip({
  overflow,
  startHour,
  hourHeight,
  compact = false,
  onPress,
}: {
  overflow: GridOverflow;
  startHour: number;
  hourHeight: number;
  compact?: boolean;
  onPress: () => void;
}) {
  const pos = slotStyle(overflow.startMin, overflow.endMin, overflow.col, overflow.cols, startHour, hourHeight);
  return (
    <View style={[styles.slot, pos]}>
      <Pressable
        accessibilityLabel={`겹친 일정 ${overflow.hidden.length}개 더 보기`}
        accessibilityRole="button"
        onPress={onPress}
        style={({ pressed }) => [styles.overflow, pressed && styles.pressed]}
      >
        <Text style={[styles.overflowText, compact && styles.overflowTextCompact]}>{`+${overflow.hidden.length}`}</Text>
        {!compact && pos.height >= 40 ? <Text style={styles.overflowCaption}>더보기</Text> : null}
      </Pressable>
    </View>
  );
}

type DayGridProps = {
  dayISO: string;
  items: ScheduleItem[];
  onPressItem?: (id: string) => void;
  onToggle?: (id: string) => void;
  showNowLine?: boolean;
};

function OverlapSheet({
  items,
  onClose,
  onPressItem,
  onToggle,
}: {
  items: ScheduleItem[] | null;
  onClose: () => void;
  onPressItem?: (id: string) => void;
  onToggle?: (id: string) => void;
}) {
  return (
    <Modal animationType="slide" onRequestClose={onClose} transparent visible={items !== null}>
      <Pressable accessibilityLabel="닫기" onPress={onClose} style={styles.sheetBackdrop} />
      <View style={styles.sheet}>
        <View style={styles.sheetHandle} />
        <Text style={styles.sheetTitle}>{`겹친 일정 ${items?.length ?? 0}개`}</Text>
        <ScrollView contentContainerStyle={styles.sheetList}>
          {(items ?? []).map((item) => {
            const color = THEME_META[normalizeTheme(item.category)].color;
            const completed = item.status === 'completed';
            return (
              <Pressable
                accessibilityLabel={`${item.title} 수정`}
                accessibilityRole="button"
                key={item.id}
                onPress={() => {
                  onClose();
                  onPressItem?.(item.id);
                }}
                style={({ pressed }) => [styles.sheetRow, pressed && styles.pressed]}
              >
                <View style={[styles.sheetBar, { backgroundColor: color }]} />
                <View style={styles.sheetCopy}>
                  <Text numberOfLines={1} style={[styles.sheetRowTitle, completed && styles.titleDone]}>
                    {item.title}
                  </Text>
                  <Text style={styles.blockTime}>{scheduleTimeLabel(item)}</Text>
                </View>
                {onToggle ? (
                  <Pressable
                    accessibilityLabel={`${item.title} 완료 토글`}
                    accessibilityRole="checkbox"
                    accessibilityState={{ checked: completed }}
                    hitSlop={8}
                    onPress={() => onToggle(item.id)}
                    style={[styles.sheetCheck, completed && styles.checkOn]}
                  >
                    {completed ? <Text style={styles.checkMark}>✓</Text> : null}
                  </Pressable>
                ) : null}
              </Pressable>
            );
          })}
        </ScrollView>
      </View>
    </Modal>
  );
}

export function DayGrid({ dayISO, items, onPressItem, onToggle, showNowLine = false }: DayGridProps) {
  const [sheetIds, setSheetIds] = useState<string[] | null>(null);
  const hourHeight = 60;
  const dayItems = useMemo(() => dayItemsFor(items, dayISO), [items, dayISO]);
  const { blocks, overflows } = useMemo(() => layoutDay(dayItems, dayISO, 3), [dayItems, dayISO]);
  const { startHour, endHour } = gridHourRange(blocks);
  const sheetItems = useMemo(
    () => (sheetIds ? dayItems.filter((it) => sheetIds.includes(it.id)) : null),
    [dayItems, sheetIds],
  );

  const openOverlap = (o: GridOverflow) => {
    const ids = new Set(o.hidden.map((it) => it.id));
    for (const b of blocks) {
      if (b.startMin < o.endMin && b.endMin > o.startMin) ids.add(b.item.id);
    }
    setSheetIds(
      dayItems
        .filter((it) => ids.has(it.id))
        .sort((a, b) => new Date(a.startsAt).getTime() - new Date(b.startsAt).getTime())
        .map((it) => it.id),
    );
  };

  return (
    <View style={styles.dayCard}>
      {blocks.length === 0 ? <Text style={styles.empty}>선택한 날짜에 일정이 없어요. AI 탭에서 만들어 보세요.</Text> : null}
      <View style={[styles.canvas, { height: (endHour - startHour) * hourHeight }]}>
        <HourAxis endHour={endHour} hourHeight={hourHeight} startHour={startHour} />
        <View style={styles.lane}>
          {blocks.map((b) => (
            <Block
              block={b}
              compact={false}
              hourHeight={hourHeight}
              key={b.item.id}
              onPress={onPressItem}
              onToggle={onToggle}
              startHour={startHour}
            />
          ))}
          {overflows.map((o) => (
            <OverflowChip
              hourHeight={hourHeight}
              key={`${o.startMin}-${o.col}`}
              onPress={() => openOverlap(o)}
              overflow={o}
              startHour={startHour}
            />
          ))}
        </View>
        {showNowLine ? <NowLine endHour={endHour} hourHeight={hourHeight} startHour={startHour} /> : null}
      </View>
      <OverlapSheet
        items={sheetItems}
        onClose={() => setSheetIds(null)}
        onPressItem={onPressItem}
        onToggle={onToggle}
      />
    </View>
  );
}

type WeekGridProps = {
  dayISO: string;
  items: ScheduleItem[];
  onPressItem?: (id: string) => void;
  onSelectDay: (dayISO: string) => void;
  onShiftWeek: (deltaDays: number) => void;
};

export function WeekGrid({ dayISO, items, onPressItem, onSelectDay, onShiftWeek }: WeekGridProps) {
  const hourHeight = 44;
  const today = localDayISO(new Date());
  const days = useMemo(() => {
    const [y, m, d] = dayISO.split('-').map(Number);
    const sel = new Date(y, m - 1, d);
    return Array.from({ length: 7 }, (_, i) => new Date(y, m - 1, d - sel.getDay() + i));
  }, [dayISO]);
  const layouts = useMemo(
    () =>
      days.map((date) => {
        const iso = localDayISO(date);
        return { iso, date, ...layoutDay(dayItemsFor(items, iso), iso, 2) };
      }),
    [days, items],
  );
  const { startHour, endHour } = gridHourRange(layouts.flatMap((l) => [...l.blocks, ...l.overflows]));
  const first = days[0];
  const last = days[6];

  return (
    <View style={styles.dayCard}>
      <View style={styles.weekNav}>
        <Pressable accessibilityLabel="이전 주" accessibilityRole="button" hitSlop={10} onPress={() => onShiftWeek(-7)}>
          <Text style={styles.weekNavArrow}>‹</Text>
        </Pressable>
        <Text style={styles.weekNavLabel}>
          {`${first.getMonth() + 1}/${first.getDate()} – ${last.getMonth() + 1}/${last.getDate()}`}
        </Text>
        <Pressable accessibilityLabel="다음 주" accessibilityRole="button" hitSlop={10} onPress={() => onShiftWeek(7)}>
          <Text style={styles.weekNavArrow}>›</Text>
        </Pressable>
      </View>
      <View style={styles.weekHeader}>
        {layouts.map(({ iso, date }) => {
          const isToday = iso === today;
          return (
            <Pressable
              accessibilityLabel={`${date.getMonth() + 1}월 ${date.getDate()}일 일 보기`}
              accessibilityRole="button"
              key={iso}
              onPress={() => onSelectDay(iso)}
              style={styles.weekHead}
            >
              <Text style={styles.weekHeadLabel}>{weekLabels[date.getDay()]}</Text>
              <View style={[styles.weekHeadBubble, isToday && styles.weekHeadBubbleToday]}>
                <Text style={[styles.weekHeadDate, isToday && styles.weekHeadDateToday]}>{date.getDate()}</Text>
              </View>
            </Pressable>
          );
        })}
      </View>
      <View style={[styles.canvas, { height: (endHour - startHour) * hourHeight }]}>
        <HourAxis endHour={endHour} hourHeight={hourHeight} startHour={startHour} />
        <View style={[styles.lane, styles.weekLane]}>
          {layouts.map(({ iso, blocks, overflows }) => (
            <View key={iso} style={styles.weekDay}>
              {blocks.map((b) => (
                <Block block={b} compact hourHeight={hourHeight} key={b.item.id} onPress={onPressItem} startHour={startHour} />
              ))}
              {overflows.map((o) => (
                <OverflowChip
                  compact
                  hourHeight={hourHeight}
                  key={`${o.startMin}-${o.col}`}
                  onPress={() => onSelectDay(iso)}
                  overflow={o}
                  startHour={startHour}
                />
              ))}
              {iso === today ? <NowLine endHour={endHour} hourHeight={hourHeight} startHour={startHour} /> : null}
            </View>
          ))}
        </View>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  dayCard: { gap: 10, paddingTop: 4 },
  canvas: { marginTop: 4, position: 'relative' },
  hourLine: {
    borderTopColor: 'rgba(28, 28, 30, 0.06)',
    borderTopWidth: 1,
    left: GUTTER - 4,
    position: 'absolute',
    right: 0,
  },
  hourLabel: {
    color: colors.textMuted,
    fontSize: 11,
    fontWeight: '400',
    left: -(GUTTER - 4),
    position: 'absolute',
    top: -7,
    width: GUTTER - 8,
  },
  lane: { bottom: 0, left: GUTTER, position: 'absolute', right: 0, top: 0 },
  weekLane: { flexDirection: 'row' },
  weekDay: { borderLeftColor: '#F2F2F6', borderLeftWidth: 1, flex: 1, position: 'relative' },
  slot: { paddingHorizontal: 1.5, paddingVertical: 1, position: 'absolute' },
  block: {
    borderRadius: 8,
    flex: 1,
    overflow: 'hidden',
    paddingHorizontal: 6,
    paddingVertical: 4,
  },
  blockCompact: {
    backgroundColor: colors.card,
    borderRadius: 6,
    paddingHorizontal: 3,
    paddingVertical: 3,
    ...shadows.soft,
    shadowOffset: { width: 0, height: 3 },
    shadowRadius: 6,
    elevation: 2,
  },
  blockCard: {
    backgroundColor: colors.card,
    borderRadius: 16,
    flex: 1,
    paddingHorizontal: 14,
    paddingVertical: 8,
    shadowColor: '#9AA3C7',
    shadowOffset: { width: 0, height: 6 },
    shadowOpacity: 0.16,
    shadowRadius: 14,
    elevation: 3,
  },
  blockCardNarrow: { borderRadius: 12, paddingHorizontal: 8 },
  blockCardShort: { borderRadius: 12, justifyContent: 'center', paddingVertical: 0 },
  blockDone: { opacity: 0.5 },
  blockTitle: { color: colors.text, fontSize: 15, fontWeight: '500' },
  blockTitleNarrow: { color: colors.text, fontSize: 13, fontWeight: '500' },
  blockTitleCompact: { color: colors.text, fontSize: 10, fontWeight: '600', letterSpacing: -0.3 },
  titleRoom: { paddingRight: 28 },
  titleDone: { textDecorationLine: 'line-through' },
  blockTime: { color: colors.textMuted, fontSize: 12, fontWeight: '400', marginTop: 2 },
  blockTimeNarrow: { fontSize: 11 },
  check: {
    alignItems: 'center',
    backgroundColor: colors.card,
    borderColor: '#B8C4FF',
    borderRadius: 10,
    borderWidth: 1.5,
    height: 20,
    justifyContent: 'center',
    position: 'absolute',
    right: 12,
    width: 20,
  },
  checkOn: { backgroundColor: colors.accentBlue, borderColor: colors.accentBlue },
  checkMark: { color: colors.card, fontSize: 11, fontWeight: '800', lineHeight: 12 },
  overflow: {
    alignItems: 'center',
    backgroundColor: colors.card,
    borderRadius: 12,
    flex: 1,
    justifyContent: 'center',
    ...shadows.soft,
    shadowOffset: { width: 0, height: 4 },
    shadowRadius: 10,
    elevation: 2,
  },
  overflowText: { color: colors.accentBlue, fontSize: 15, fontWeight: '600' },
  overflowTextCompact: { fontSize: 11 },
  overflowCaption: { color: colors.textMuted, fontSize: 11, fontWeight: '400', marginTop: 2 },
  nowLine: { backgroundColor: colors.nowLine, height: 2, left: 0, position: 'absolute', right: 0 },
  nowDot: { backgroundColor: colors.nowLine, borderRadius: 4, height: 8, left: -4, position: 'absolute', top: -3, width: 8 },
  sheetBackdrop: { backgroundColor: 'rgba(28, 28, 30, 0.35)', flex: 1 },
  sheet: {
    backgroundColor: '#F7F7FA',
    borderTopLeftRadius: 28,
    borderTopRightRadius: 28,
    gap: 14,
    maxHeight: '70%',
    paddingBottom: 36,
    paddingHorizontal: 20,
    paddingTop: 10,
  },
  sheetHandle: { alignSelf: 'center', backgroundColor: colors.remaining, borderRadius: 3, height: 5, width: 40 },
  sheetTitle: { color: colors.text, fontSize: 18, fontWeight: '600' },
  sheetList: { gap: 10 },
  sheetRow: {
    alignItems: 'center',
    backgroundColor: colors.card,
    borderRadius: 18,
    flexDirection: 'row',
    gap: 12,
    padding: 14,
    ...shadows.soft,
  },
  sheetBar: { alignSelf: 'stretch', borderRadius: 2, width: 4 },
  sheetCopy: { flex: 1, gap: 2 },
  sheetRowTitle: { color: colors.text, fontSize: 15, fontWeight: '500' },
  sheetCheck: {
    alignItems: 'center',
    borderColor: '#B8C4FF',
    borderRadius: 11,
    borderWidth: 1.5,
    height: 22,
    justifyContent: 'center',
    width: 22,
  },
  empty: { color: colors.textMuted, fontSize: 13, textAlign: 'center' },
  weekNav: { alignItems: 'center', flexDirection: 'row', justifyContent: 'space-between', paddingHorizontal: 6 },
  weekNavArrow: { color: colors.text, fontSize: 24, fontWeight: '600', paddingHorizontal: 8 },
  weekNavLabel: { color: colors.text, fontSize: 15, fontWeight: '500' },
  weekHeader: { flexDirection: 'row', marginLeft: GUTTER },
  weekHead: { alignItems: 'center', flex: 1, gap: 6 },
  weekHeadLabel: { color: colors.textMuted, fontSize: 12, fontWeight: '400' },
  weekHeadBubble: {
    alignItems: 'center',
    backgroundColor: colors.card,
    borderRadius: 15,
    height: 30,
    justifyContent: 'center',
    width: 30,
    ...shadows.soft,
  },
  weekHeadBubbleToday: { backgroundColor: colors.chipActive },
  weekHeadDate: { color: colors.text, fontSize: 13, fontWeight: '500' },
  weekHeadDateToday: { color: colors.card },
  pressed: { opacity: 0.75 },
});
