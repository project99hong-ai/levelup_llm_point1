import { EntityTypes, getCalendars, listEvents, requestCalendarPermissions } from 'expo-calendar';
import { Platform } from 'react-native';

import { deviceImportWindow, mapDeviceEvents } from '../domain/deviceCalendar';
import type { ScheduleItem } from '../domain/schedule';

export type DeviceImportResult =
  | { ok: true; items: ScheduleItem[]; calendars: number }
  | { ok: false; message: string };

/** Reads every calendar synced on the phone (Google, Samsung, Outlook, …) for the next 14 days. */
export async function readDeviceCalendars(now = new Date()): Promise<DeviceImportResult> {
  if (Platform.OS === 'web') return { ok: false, message: '폰 캘린더는 앱에서만 불러올 수 있어요.' };
  try {
    const permission = await requestCalendarPermissions();
    if (!permission.granted) return { ok: false, message: '캘린더 권한을 허용해 주세요.' };
    const calendars = await getCalendars(EntityTypes.EVENT);
    if (calendars.length === 0) return { ok: true, items: [], calendars: 0 };
    const { start, end } = deviceImportWindow(now);
    const events = await listEvents(calendars, start, end);
    const items = mapDeviceEvents(
      events.map((event) => ({
        id: event.id,
        title: event.title ?? '',
        startDate: event.startDate,
        endDate: event.endDate,
      })),
    );
    return { ok: true, items, calendars: calendars.length };
  } catch {
    return { ok: false, message: '폰 캘린더를 불러오지 못했어요.' };
  }
}
