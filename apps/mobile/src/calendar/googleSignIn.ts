import { Platform } from 'react-native';

import { deviceImportWindow } from '../domain/deviceCalendar';
import { mapGoogleApiEvents, type GoogleApiEvent } from '../domain/googleEvents';
import type { ScheduleItem } from '../domain/schedule';

const CALENDAR_READONLY = 'https://www.googleapis.com/auth/calendar.readonly';
const CALENDAR_API = 'https://www.googleapis.com/calendar/v3';
/** Android Google Sign-In reports a misconfigured OAuth client (package name / SHA-1) as code 10. */
const DEVELOPER_ERROR = '10';

export type GoogleImportResult =
  | { ok: true; items: ScheduleItem[]; calendars: number; email: string }
  | { ok: false; message: string };

type SignInModule = typeof import('@react-native-google-signin/google-signin');

let configured = false;

function loadSignIn(): SignInModule | null {
  try {
    // Throws in Expo Go, which doesn't ship the native module; needs a dev build.
    return require('@react-native-google-signin/google-signin') as SignInModule;
  } catch {
    return null;
  }
}

async function getJson(url: string, accessToken: string): Promise<unknown> {
  const res = await fetch(url, { headers: { Authorization: `Bearer ${accessToken}` } });
  if (!res.ok) throw new Error(`google ${res.status}`);
  return res.json();
}

async function listCalendarIds(accessToken: string): Promise<string[]> {
  const body = (await getJson(`${CALENDAR_API}/users/me/calendarList?minAccessRole=reader`, accessToken)) as {
    items?: { id?: string }[];
  };
  return (body.items ?? []).flatMap((item) => (item.id ? [item.id] : []));
}

async function listEvents(accessToken: string, calendarId: string, start: Date, end: Date): Promise<GoogleApiEvent[]> {
  const url = new URL(`${CALENDAR_API}/calendars/${encodeURIComponent(calendarId)}/events`);
  url.searchParams.set('timeMin', start.toISOString());
  url.searchParams.set('timeMax', end.toISOString());
  url.searchParams.set('singleEvents', 'true');
  url.searchParams.set('orderBy', 'startTime');
  url.searchParams.set('maxResults', '250');
  const body = (await getJson(url.toString(), accessToken)) as { items?: GoogleApiEvent[] };
  return body.items ?? [];
}

/** Signs in with Google on the phone and reads every calendar in the account for the next 14 days. */
export async function importGoogleCalendars(now = new Date()): Promise<GoogleImportResult> {
  if (Platform.OS === 'web') return { ok: false, message: '구글 로그인 불러오기는 앱에서만 쓸 수 있어요.' };
  const mod = loadSignIn();
  if (!mod) return { ok: false, message: '이 앱 버전에서는 구글 로그인을 쓸 수 없어요.' };
  const { GoogleSignin, isSuccessResponse } = mod;

  if (!configured) {
    GoogleSignin.configure({
      scopes: [CALENDAR_READONLY],
      webClientId: process.env.EXPO_PUBLIC_GOOGLE_WEB_CLIENT_ID,
    });
    configured = true;
  }

  try {
    await GoogleSignin.hasPlayServices({ showPlayServicesUpdateDialog: true });
    const response = await GoogleSignin.signIn();
    if (!isSuccessResponse(response)) return { ok: false, message: '구글 로그인을 취소했어요.' };
    const { accessToken } = await GoogleSignin.getTokens();
    const calendarIds = await listCalendarIds(accessToken);
    const { start, end } = deviceImportWindow(now);
    const events = (await Promise.all(calendarIds.map((id) => listEvents(accessToken, id, start, end)))).flat();
    return {
      ok: true,
      items: mapGoogleApiEvents(events),
      calendars: calendarIds.length,
      email: response.data.user.email,
    };
  } catch (err) {
    if ((err as { code?: string }).code === DEVELOPER_ERROR) {
      return { ok: false, message: '구글 클라우드의 OAuth 설정(패키지 이름·SHA-1)을 확인해 주세요.' };
    }
    return { ok: false, message: '구글 캘린더를 불러오지 못했어요.' };
  }
}
