import { StyleSheet, Text, View } from 'react-native';

import {
  TIME_BANDS,
  WEEKDAY_LABELS,
  type HeatCell,
  type OutcomeBreakdown,
  type OverrunReport,
  type PlannedVsDone,
  type Streak,
  type WeekTrend,
} from '../domain/dashboardStats';
import { LIFE_THEMES, themeLabel, THEME_META } from '../domain/lifeTheme';
import { formatMinutes } from '../domain/themeTime';
import { colors } from '../theme/tokens';
import { SoftCard } from './SoftCard';

const OUTCOME_ROWS = [
  { key: 'onTime', label: '정시 완료', color: colors.completed },
  { key: 'late', label: '늦게 완료', color: colors.peach },
  { key: 'missed', label: '놓침', color: colors.danger },
  { key: 'skipped', label: '건너뜀', color: colors.tabInactive },
  { key: 'upcoming', label: '남은 일정', color: colors.remaining },
] as const;

function pct(rate: number) {
  return `${Math.round(rate * 100)}%`;
}

export function OutcomeCard({ title, data }: { title: string; data: OutcomeBreakdown }) {
  const total = OUTCOME_ROWS.reduce((sum, r) => sum + data[r.key], 0);
  return (
    <SoftCard style={styles.card}>
      <Text style={styles.cardTitle}>{title}</Text>
      {total === 0 ? (
        <Text style={styles.empty}>이 기간에 일정이 없었어요</Text>
      ) : (
        <>
          <View style={styles.stack}>
            {OUTCOME_ROWS.filter((r) => data[r.key] > 0).map((r) => (
              <View key={r.key} style={{ backgroundColor: r.color, flex: data[r.key] }} />
            ))}
          </View>
          <View style={styles.legend}>
            {OUTCOME_ROWS.map((r) => (
              <View key={r.key} style={styles.legendItem}>
                <View style={[styles.dot, { backgroundColor: r.color }]} />
                <Text style={styles.meta}>{`${r.label} ${data[r.key]}`}</Text>
              </View>
            ))}
          </View>
        </>
      )}
    </SoftCard>
  );
}

export function OverrunCard({ title, data }: { title: string; data: OverrunReport }) {
  return (
    <SoftCard style={styles.card}>
      <Text style={styles.cardTitle}>{title}</Text>
      {data.count === 0 ? (
        <Text style={styles.empty}>끝나는 시간을 넘긴 일정이 없어요</Text>
      ) : (
        <>
          <Text style={styles.big}>{`${data.count}번 · 평균 ${formatMinutes(data.avgMinutes)} 초과`}</Text>
          {data.topTheme ? (
            <Text style={styles.meta}>{`${themeLabel(data.topTheme)} 일정에서 가장 자주 넘겼어요`}</Text>
          ) : null}
        </>
      )}
    </SoftCard>
  );
}

function heatColor(cell: HeatCell) {
  if (cell.due === 0) return colors.background;
  const rate = cell.completed / cell.due;
  if (rate >= 0.8) return colors.completed;
  if (rate >= 0.5) return colors.lavender;
  return colors.peach;
}

export function HeatmapCard({ grid }: { grid: HeatCell[][] }) {
  return (
    <SoftCard style={styles.card}>
      <Text style={styles.cardTitle}>요일·시간대별 이행 (최근 4주)</Text>
      <View style={styles.heatRow}>
        <View style={styles.heatBandSpacer} />
        {WEEKDAY_LABELS.map((d) => (
          <Text key={d} style={styles.heatHead}>{d}</Text>
        ))}
      </View>
      {TIME_BANDS.map((band, b) => (
        <View key={band.label} style={styles.heatRow}>
          <Text style={styles.heatBand}>{band.label}</Text>
          {grid.map((row, w) => (
            <View key={WEEKDAY_LABELS[w]} style={[styles.heatCell, { backgroundColor: heatColor(row[b]) }]} />
          ))}
        </View>
      ))}
      <View style={styles.legend}>
        {[
          { label: '80% 이상', color: colors.completed },
          { label: '50~79%', color: colors.lavender },
          { label: '50% 미만', color: colors.peach },
          { label: '일정 없음', color: colors.background },
        ].map((l) => (
          <View key={l.label} style={styles.legendItem}>
            <View style={[styles.dot, { backgroundColor: l.color }]} />
            <Text style={styles.meta}>{l.label}</Text>
          </View>
        ))}
      </View>
    </SoftCard>
  );
}

export function StreakCard({ data }: { data: Streak }) {
  return (
    <SoftCard style={styles.card}>
      <Text style={styles.cardTitle}>연속 달성</Text>
      <View style={styles.streakRow}>
        <View style={styles.streakCol}>
          <Text style={styles.big}>{`${data.current}일`}</Text>
          <Text style={styles.meta}>현재</Text>
        </View>
        <View style={styles.streakCol}>
          <Text style={styles.big}>{`${data.best}일`}</Text>
          <Text style={styles.meta}>최고 기록</Text>
        </View>
      </View>
      <Text style={styles.empty}>하루 일정의 80% 이상을 완료하면 1일로 세요. 일정이 없는 날은 건너뛰어요.</Text>
    </SoftCard>
  );
}

export function PlannedVsDoneCard({ title, data }: { title: string; data: PlannedVsDone }) {
  const rows = LIFE_THEMES.filter((t) => data[t].planned > 0);
  return (
    <SoftCard style={styles.card}>
      <Text style={styles.cardTitle}>{title}</Text>
      {rows.length === 0 ? (
        <Text style={styles.empty}>이 기간에 계획한 시간이 없어요</Text>
      ) : (
        rows.map((t) => {
          const { planned, done } = data[t];
          return (
            <View key={t} style={styles.pvdRow}>
              <Text style={styles.pvdLabel}>{themeLabel(t)}</Text>
              <View style={styles.track}>
                <View
                  style={[styles.fill, { width: `${Math.round((done / planned) * 100)}%`, backgroundColor: THEME_META[t].color }]}
                />
              </View>
              <Text style={styles.pvdValue}>{`${formatMinutes(done)} / ${formatMinutes(planned)}`}</Text>
            </View>
          );
        })
      )}
    </SoftCard>
  );
}

export function TrendCard({ weeks }: { weeks: WeekTrend[] }) {
  return (
    <SoftCard style={styles.card}>
      <Text style={styles.cardTitle}>주간 이행률 추이</Text>
      <View style={styles.trendRow}>
        {weeks.map((w, i) => {
          const [, m, d] = w.weekStartISO.split('-').map(Number);
          return (
            <View key={w.weekStartISO} style={styles.trendCol}>
              <Text style={styles.meta}>{w.due === 0 ? '-' : pct(w.rate)}</Text>
              <View style={styles.trendTrack}>
                <View
                  style={[
                    styles.trendFill,
                    {
                      height: `${Math.round(w.rate * 100)}%`,
                      backgroundColor: i === weeks.length - 1 ? colors.accentBlue : colors.lavender,
                    },
                  ]}
                />
              </View>
              <Text style={styles.meta}>{i === weeks.length - 1 ? '이번 주' : `${m}/${d}~`}</Text>
            </View>
          );
        })}
      </View>
    </SoftCard>
  );
}

const styles = StyleSheet.create({
  card: { gap: 12 },
  cardTitle: { color: colors.text, fontSize: 18, fontWeight: '800' },
  big: { color: colors.text, fontSize: 24, fontWeight: '800', letterSpacing: -0.4 },
  meta: { color: colors.textMuted, fontSize: 13, fontWeight: '700' },
  empty: { color: colors.textMuted, fontSize: 14, lineHeight: 20 },
  stack: { borderRadius: 999, flexDirection: 'row', height: 14, overflow: 'hidden' },
  legend: { flexDirection: 'row', flexWrap: 'wrap', gap: 10 },
  legendItem: { alignItems: 'center', flexDirection: 'row', gap: 5 },
  dot: { borderRadius: 999, height: 10, width: 10 },
  heatRow: { alignItems: 'center', flexDirection: 'row', gap: 4 },
  heatBand: { color: colors.textMuted, fontSize: 12, fontWeight: '700', width: 32 },
  heatBandSpacer: { width: 32 },
  heatHead: { color: colors.textMuted, flex: 1, fontSize: 12, fontWeight: '700', textAlign: 'center' },
  heatCell: { aspectRatio: 1, borderRadius: 6, flex: 1 },
  streakRow: { flexDirection: 'row' },
  streakCol: { flex: 1, gap: 2 },
  pvdRow: { alignItems: 'center', flexDirection: 'row', gap: 8 },
  pvdLabel: { color: colors.text, fontSize: 13, fontWeight: '600', width: 52 },
  pvdValue: { color: colors.textMuted, fontSize: 12, textAlign: 'right', width: 110 },
  track: { backgroundColor: colors.background, borderRadius: 999, flex: 1, height: 10, overflow: 'hidden' },
  fill: { borderRadius: 999, height: '100%' },
  trendRow: { flexDirection: 'row', gap: 10 },
  trendCol: { alignItems: 'center', flex: 1, gap: 6 },
  trendTrack: {
    backgroundColor: colors.background,
    borderRadius: 8,
    height: 90,
    justifyContent: 'flex-end',
    overflow: 'hidden',
    width: '70%',
  },
  trendFill: { borderRadius: 8, width: '100%' },
});
