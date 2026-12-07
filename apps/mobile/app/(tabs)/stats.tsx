import { useMemo, useState } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';

import { ScreenBackdrop } from '@/src/components/ScreenBackdrop';
import { SoftCard } from '@/src/components/SoftCard';
import {
  HeatmapCard,
  OutcomeCard,
  OverrunCard,
  PlannedVsDoneCard,
  StreakCard,
  TrendCard,
} from '@/src/components/StatsDashboardCards';
import { ThemeBalanceCard } from '@/src/components/ThemeBalanceCard';
import {
  completionStreak,
  outcomeBreakdown,
  overrunReport,
  plannedVsDone,
  weekdayBandHeatmap,
  weeklyTrend,
} from '@/src/domain/dashboardStats';
import {
  buildInsights,
  completionForDays,
  periodDays,
  previousPeriodDays,
  themeMinutesForPeriod,
  type StatsPeriod,
} from '@/src/domain/planStats';
import { useSchedule } from '@/src/state/ScheduleContext';
import { colors, radii } from '@/src/theme/tokens';

function localDayISO(d = new Date()): string {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

function percentText(rate: number) {
  const safe = Number.isFinite(rate) ? Math.max(0, Math.min(1, rate)) : 0;
  return `${Math.round(safe * 100)}%`;
}

const PERIODS: { key: StatsPeriod; label: string }[] = [
  { key: 'day', label: '오늘' },
  { key: 'week', label: '이번 주' },
  { key: 'month', label: '이번 달' },
];

export default function StatsScreen() {
  const { items } = useSchedule();
  const [period, setPeriod] = useState<StatsPeriod>('week');
  const todayISO = localDayISO();
  const periodLabel = PERIODS.find((p) => p.key === period)?.label ?? '';
  const themes = useMemo(() => themeMinutesForPeriod(items, period, todayISO), [items, period, todayISO]);
  const completion = useMemo(
    () => completionForDays(items, periodDays(period, todayISO)),
    [items, period, todayISO],
  );
  const prevCompletion = useMemo(
    () => completionForDays(items, previousPeriodDays(period, todayISO)),
    [items, period, todayISO],
  );
  const insights = useMemo(
    () => buildInsights({ period, themes, completion, prevCompletion }),
    [period, themes, completion, prevCompletion],
  );
  const dashboard = useMemo(() => {
    const nowISO = new Date().toISOString();
    const days = periodDays(period, todayISO);
    return {
      outcomes: outcomeBreakdown(items, days, nowISO),
      overrun: overrunReport(items, days),
      planned: plannedVsDone(items, days),
      streak: completionStreak(items, todayISO, nowISO),
      trend: weeklyTrend(items, todayISO, nowISO),
      heatmap: weekdayBandHeatmap(items, todayISO, nowISO),
    };
  }, [items, period, todayISO]);

  return (
    <ScreenBackdrop>
      <ScrollView contentContainerStyle={styles.content} showsVerticalScrollIndicator={false}>
        <View style={styles.header}>
          <Text style={styles.eyebrow}>통계</Text>
          <Text style={styles.title}>내 일정 리포트</Text>
        </View>

        <View style={styles.segment}>
          {PERIODS.map((p) => {
            const active = p.key === period;
            return (
              <Pressable
                key={p.key}
                accessibilityRole="button"
                accessibilityState={{ selected: active }}
                onPress={() => setPeriod(p.key)}
                style={[styles.segmentItem, active && styles.segmentActive]}
              >
                <Text style={[styles.segmentText, active && styles.segmentTextActive]}>{p.label}</Text>
              </Pressable>
            );
          })}
        </View>

        <ThemeBalanceCard title={`${periodLabel} 테마 시간`} map={themes} />

        <SoftCard style={styles.card}>
          <Text style={styles.cardTitle}>이행률</Text>
          {completion.eligible === 0 ? (
            <Text style={styles.empty}>이 기간에 지킬 일정이 없었어요</Text>
          ) : (
            <>
              <Text style={styles.rate}>{`완료율 ${percentText(completion.completionRate)}`}</Text>
              <Text style={styles.meta}>
                {`완료 ${completion.completed} / ${completion.eligible}개 · 정시 완료 ${percentText(completion.onTimeRate)}`}
              </Text>
            </>
          )}
        </SoftCard>

        <OutcomeCard title={`${periodLabel} 일정 결과`} data={dashboard.outcomes} />
        <PlannedVsDoneCard title={`${periodLabel} 계획 대비 완료 시간`} data={dashboard.planned} />
        <OverrunCard title={`${periodLabel} 늦은 마감`} data={dashboard.overrun} />
        <StreakCard data={dashboard.streak} />
        <TrendCard weeks={dashboard.trend} />
        <HeatmapCard grid={dashboard.heatmap} />

        <SoftCard style={styles.card}>
          <Text style={styles.cardTitle}>개선사항</Text>
          <View style={styles.list}>
            {insights.map((text) => (
              <Text key={text} style={styles.insight}>{`· ${text}`}</Text>
            ))}
          </View>
        </SoftCard>
      </ScrollView>
    </ScreenBackdrop>
  );
}

const styles = StyleSheet.create({
  content: {
    gap: 18,
    paddingBottom: 130,
    paddingHorizontal: 20,
    paddingTop: 8,
  },
  header: {
    gap: 6,
  },
  eyebrow: {
    color: colors.accentBlue,
    fontSize: 13,
    fontWeight: '800',
  },
  title: {
    color: colors.text,
    fontSize: 30,
    fontWeight: '800',
    letterSpacing: -0.5,
  },
  segment: {
    backgroundColor: colors.card,
    borderRadius: radii.pill,
    flexDirection: 'row',
    gap: 4,
    padding: 4,
  },
  segmentItem: {
    alignItems: 'center',
    borderRadius: radii.pill,
    flex: 1,
    paddingVertical: 10,
  },
  segmentActive: {
    backgroundColor: colors.accentBlue,
  },
  segmentText: {
    color: colors.textMuted,
    fontSize: 14,
    fontWeight: '700',
  },
  segmentTextActive: {
    color: colors.card,
  },
  card: {
    gap: 12,
  },
  cardTitle: {
    color: colors.text,
    fontSize: 18,
    fontWeight: '800',
  },
  rate: {
    color: colors.text,
    fontSize: 28,
    fontWeight: '800',
    letterSpacing: -0.4,
  },
  meta: {
    color: colors.textMuted,
    fontSize: 14,
    fontWeight: '700',
  },
  list: {
    gap: 8,
  },
  insight: {
    color: colors.text,
    fontSize: 15,
    fontWeight: '600',
    lineHeight: 22,
  },
  empty: {
    color: colors.textMuted,
    fontSize: 14,
    lineHeight: 20,
  },
});
