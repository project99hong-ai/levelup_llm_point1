import { Pressable, StyleSheet, Text, View } from 'react-native';
import { THEME_META, normalizeTheme, type LifeTheme } from '../domain/lifeTheme';
import { schedulesOverlappingDay, type ScheduleItem } from '../domain/schedule';
import { colors, radii, shadows } from '../theme/tokens';

type WeekStripProps = {
  items: ScheduleItem[];
  onSelect: (dayISO: string) => void;
  selectedDayISO: string;
};

const weekLabels = ['일', '월', '화', '수', '목', '금', '토'];

function dateFromDayISO(dayISO: string) {
  const [year, month, day] = dayISO.split('-').map(Number);
  return new Date(year, month - 1, day);
}

function localDayISO(d: Date): string {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

export function WeekStrip({ items, onSelect, selectedDayISO }: WeekStripProps) {
  const selected = dateFromDayISO(selectedDayISO);
  const weekStart = new Date(selected);
  weekStart.setDate(selected.getDate() - selected.getDay());

  const days = Array.from({ length: 7 }, (_, index) => {
    const date = new Date(weekStart);
    date.setDate(weekStart.getDate() + index);
    return date;
  });

  return (
    <View style={styles.container}>
      {days.map((day) => {
        const dayISO = localDayISO(day);
        const active = dayISO === selectedDayISO;
        const first = schedulesOverlappingDay(items, dayISO)[0];
        const theme: LifeTheme | undefined = first ? normalizeTheme(first.category) : undefined;
        const hasItem = !!theme;
        const dotColor = theme ? THEME_META[theme].color : undefined;

        return (
          <Pressable
            accessibilityRole="button"
            accessibilityState={{ selected: active }}
            key={dayISO}
            onPress={() => onSelect(dayISO)}
            style={styles.day}
          >
            <Text style={[styles.weekLabel, active && styles.weekLabelActive]}>{weekLabels[day.getDay()]}</Text>
            <View style={[styles.dateBubble, active && styles.dateBubbleActive]}>
              <Text style={[styles.dateText, active && styles.dateTextActive]}>{day.getDate()}</Text>
              <View
                style={[
                  styles.dot,
                  hasItem && styles.dotFilled,
                  hasItem && dotColor ? { backgroundColor: dotColor } : null,
                ]}
              />
            </View>
          </Pressable>
        );
      })}
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    paddingVertical: 4,
  },
  day: {
    alignItems: 'center',
    flex: 1,
    gap: 10,
  },
  weekLabel: {
    color: colors.textMuted,
    fontSize: 14,
    fontWeight: '400',
  },
  weekLabelActive: {
    color: colors.text,
  },
  dateBubble: {
    alignItems: 'center',
    backgroundColor: colors.card,
    borderRadius: radii.pill,
    gap: 2,
    height: 42,
    justifyContent: 'center',
    width: 42,
    ...shadows.soft,
  },
  dateBubbleActive: {
    backgroundColor: colors.chipActive,
  },
  dateText: {
    color: colors.text,
    fontSize: 15,
    fontWeight: '500',
  },
  dateTextActive: {
    color: colors.card,
  },
  dot: {
    borderRadius: radii.pill,
    height: 4,
    width: 4,
  },
  dotFilled: {
    backgroundColor: '#FF6B3D',
  },
});
