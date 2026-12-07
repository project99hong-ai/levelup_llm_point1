# XP 정책 · 획득 표시 · 레벨업 연출 설계

- 날짜: 2026-12-07
- 범위: `apps/mobile` (클라이언트 전용, 서버 검증 없음)
- 시안: `.superpowers/brainstorm/` 의 `reward-animations*.html`, `lv-chip-compare.html` (gitignore 대상, 참고용)

## 1. 목표

1. 계획·실행·회고 흐름의 각 단계(일정 작성, 하루 계획 확정, 할일 작성·완료, 계획 세션, 하루 요약 확인)에 XP를 준다.
2. 가짜 항목을 만들어 XP를 반복 획득하는 것을 막는다.
3. XP·포인트 획득과 레벨업을 눈에 보이게 연출한다.

원칙: **작성은 조금, 실행은 크게.** 작성 XP는 상징적인 양에 하루 상한을 걸고, 대부분의 XP는 완료와 하루 정산에서 나온다. 가짜 일정을 많이 만들면 이행률이 떨어져 스트릭 보너스를 잃으므로 손해가 된다.

## 2. XP 표

| 행동 | XP | 포인트 | 제한 | 지급 키 | 비고 |
|---|---|---|---|---|---|
| 일정 작성 | +2 | – | 작성 XP 공용 상한 하루 5회 | `create:{일정ID}` | 신규 |
| 할일(TodoList) 작성 | +2 | – | 작성 XP 공용 상한 하루 5회 | `create:{할일ID}` | 신규 |
| 오늘 계획 확정 | +10 | – | 하루 1회, 그날 일정 3개 이상 | `plan-day:{날짜}` | 신규 |
| 주간 계획 세션 저장 | +15 | – | 주 1회, 일정 1개 이상 추가 | `plan-week:{대상 주 월요일}` | 신규 |
| 월간 계획 세션 저장 | +50 | – | 월 1회, 일정 1개 이상 추가 | `plan-month:{YYYY-MM}` | 신규 |
| 일정 완료(체크인) | +10 | – | 하루 10회, 10분 규칙 | 기존 `awardedCheckins` | **기존 변경** |
| 할일 완료 | +5 | – | 하루 5회, 10분 규칙 | `todo-done:{할일ID}` | 신규 |
| 하루 요약 확인 | +5 | – | 하루 1회, 오늘·어제분만, 그날 일정 1개 이상 | `feedback:{날짜}` | 신규 |
| 스트릭(이행률 70% 이상) | +20 | – | 하루 1회 | 기존 | 변경 없음 |
| 하루 회고 | +25 | +5 | 날짜당 1회 | 기존 | 변경 없음 |
| 주간 점검 | +40 | +10 | 주 1회 | 기존 | 변경 없음 |
| 성장일기 | +15 | – | 주 1회 | 기존 | 변경 없음 |

- **작성 XP 공용 상한:** 일정 작성과 할일 작성은 하나의 하루 상한(5회, 최대 10 XP)을 공유한다.
- **하루 최대치:** 작성 10 + 계획 확정 10 + 일정 완료 100 + 할일 완료 25 + 스트릭 20 + 요약 5 + 회고 25 = 약 195 XP. 보통 사용자는 80~100 XP. 레벨 10(누적 3200 XP)까지 꾸준히 해서 약 한 달.
- "날짜"는 모두 기기 로컬 날짜(`YYYY-MM-DD`) 기준.

## 3. 어뷰징 방지 규칙

1. **한 번만 지급:** 모든 지급은 고유 키로 기록하고, 이미 기록된 키는 다시 지급하지 않는다.
2. **취소·삭제 시 회수:**
   - 일정 완료 취소, 할일 완료 취소 → 해당 XP 회수 (일정은 기존 동작 유지).
   - 일정·할일 삭제 → **작성한 당일에 삭제한 경우에만** 작성 XP 회수. 이전 날짜에 만든 항목을 지울 때는 회수하지 않는다.
   - 회수해도 하루 상한 칸은 돌려주지 않는다. 만들고 지우기를 반복해도 하루 5회를 넘지 못한다.
3. **10분 규칙:** 작성 후 10분 안에 완료한 일정·할일은 완료 XP가 0이다. 완료 상태 자체는 정상 반영된다.
   - 일정은 새 필드 `createdAt`을 기준으로 한다. `createdAt`이 없는 기존 일정과 가져온 일정(Google·기기 캘린더)은 10분 규칙을 적용하지 않는다.
   - 할일은 기존 `createdAt`을 쓴다.
4. **가져온 일정은 작성 XP 없음:** `source`가 `google` 또는 `device`인 일정에는 작성 XP를 주지 않는다.
5. **최소 조건:** 계획 확정은 그날 일정 3개 이상, 계획 세션은 일정 1개 이상 추가, 요약 확인은 그날 일정 1개 이상일 때만 지급한다.
6. **지난 날짜 제한:** 요약 확인 XP는 오늘·어제분만 지급한다. (하루 회고는 기존대로 둔다.)
7. **0 XP는 조용히:** 판정 결과가 0이면 획득 표시를 띄우지 않는다. 체크 표시와 캐릭터 대사만 바뀐다.

알려진 한계:
- 진행 데이터가 기기에 저장되므로, 데이터를 직접 조작하는 경우는 막지 못한다. 이 정책은 가벼운 반복 파밍을 막는 수준이다.
- 계획 확정 후 일정을 지워 3개 미만이 되어도 확정 XP는 회수하지 않는다(하루 1회 10 XP로 영향이 작음).

## 4. 구조

### 4.1 규칙 테이블 — `src/domain/xp.ts`
기존 상수 옆에 신규 상수를 추가한다: `XP_CREATE`, `CREATE_DAILY_CAP`, `XP_PLAN_DAY`, `PLAN_DAY_MIN_ITEMS`, `XP_PLAN_WEEK`, `XP_PLAN_MONTH`, `CHECKIN_DAILY_CAP`, `XP_TODO_DONE`, `TODO_DONE_DAILY_CAP`, `XP_FEEDBACK`, `QUICK_COMPLETE_MS`(10분).

### 4.2 판정 함수 — `src/domain/xpPolicy.ts` (신규, 순수 함수)
```ts
type AwardKind = 'create' | 'plan-day' | 'plan-week' | 'plan-month' | 'todo-done' | 'feedback';
type LedgerEntry = { key: string; kind: AwardKind; xp: number; dayISO: string; revoked: boolean };

evaluateAward(ledger, { kind, key, dayISO, ...조건 }) → { xp: number; reason?: 'already' | 'cap' | 'quick' | 'ineligible' }
evaluateRevoke(ledger, key, todayISO) → { xp: number }   // 회수할 XP (없으면 0)
isQuickComplete(createdAtISO | undefined, completedAtISO) → boolean
pruneLedger(ledger, todayISO) → LedgerEntry[]          // 62일 지난 기록 정리
```
- 하루 상한은 `dayISO`가 같은 기록 수(회수된 것 포함)로 센다.
- 일정 체크인은 기존 `awardedCheckins`(`{날짜}:{일정ID}`)를 그대로 쓰고, 하루 상한은 같은 날짜 접두사 개수로 센다. 별도 마이그레이션은 없다.

### 4.3 저장 — `src/storage/progressStore.ts`
- `ProgressProfile`에 `awardLedger: LedgerEntry[]` 추가. 없거나 형식이 틀리면 빈 배열로 읽는다.
- 저장할 때 `pruneLedger`로 오래된 기록을 정리한다.

### 4.4 일정 데이터 — `src/domain/schedule.ts`
- `ScheduleItem`에 선택 필드 `createdAt?: string` 추가. `createScheduleItem`이 현재 시각을 넣는다.
- 가져오기(`src/domain/importedSchedules.ts`의 `mergeImportedSchedules`)로 들어온 일정에는 넣지 않는다.

### 4.5 연결 — `src/state/ProgressContext.tsx`
새 함수 두 개를 노출한다.
- `awardAction(input)` — `evaluateAward` 결과가 0보다 크면 XP 적용 + 기록 추가.
- `revokeAction(key)` — `evaluateRevoke` 결과만큼 XP 차감 + 기록에 `revoked: true`.

`applyCheckin`은 10분 규칙과 하루 10회 상한을 추가로 확인한다.

호출 위치:

| 위치 | 호출 |
|---|---|
| `ScheduleContext.add` / `addMany` (가져오기 제외) | 항목마다 `awardAction(create)` |
| `ScheduleContext.remove` | `revokeAction(create:{id})` |
| `TodoContext.add` / `remove` | `awardAction(create)` / `revokeAction` |
| `TodoContext.toggle` | 완료 시 `awardAction(todo-done)`, 취소 시 `revokeAction` |
| 홈 "오늘 계획 확정" 버튼 (신규) | `awardAction(plan-day)` |
| `app/plan/week.tsx`, `app/plan/month.tsx` 저장 | `awardAction(plan-week / plan-month)` |
| `app/review.tsx` 요약 카드 표시 시 | `awardAction(feedback)` |

Context 간 의존: `ScheduleProvider`·`TodoProvider`가 `ProgressProvider`보다 바깥에 있어 직접 호출할 수 없다. 그래서 `add`·`addMany`·`remove`·`toggle`이 처리한 항목(생성된 항목, 바뀐 상태)을 돌려주게 하고, 화면(호출부)이 그 결과로 `ProgressContext` 함수를 부른다. Provider 순서는 바꾸지 않는다. 할일 호출부는 `src/components/TodoList.tsx`와 홈 `app/(tabs)/index.tsx` 두 곳이다.

### 4.6 "오늘 계획 확정" 버튼
- 홈 타임라인 상단, 오늘 일정이 3개 이상이고 아직 확정하지 않았을 때만 보인다.
- 누르면 +10 XP, 이후 "오늘 계획 확정됨" 표시로 바뀐다.

## 5. 획득 표시 · 레벨업 연출

### 5.1 맨 위 줄 상태 칩 — `src/components/StatusChips.tsx` (신규)
- 각 주요 화면 제목 줄 오른쪽에 `[레벨 칩][포인트 칩]`을 나란히 둔다.
- **레벨 칩:** "Lv 3" 글자 밑에 얇은 경험치 바(높이 3, 폭 40). 원형 링은 쓰지 않는다.
- **포인트 칩:** 코인 아이콘 + 숫자.
- 두 칩 높이를 맞춘다(30).
- 넣을 화면: 홈, 캘린더, 일정 추가, 주간·월간 계획, 하루 회고, 성장일기, 통계, 프로필.
- 홈 캐릭터 카드의 큰 경험치 바("Lv 3 · 120/200 XP")는 그대로 둔다. 칩은 간단히 보는 용도, 카드는 정확한 숫자를 보는 용도.

### 5.2 획득 표시 (각 칩 아래에서 떠오르기)
- XP: 레벨 칩 바로 아래에 파란색(`accentBlue`) "+10 XP"가 톡 나타났다가, 잠깐 머문 뒤 작아지며 칩 속으로 들어간다. 들어가는 순간 칩의 얇은 바가 차오르고 칩이 살짝 튄다.
- 포인트: XP와 함께 받으면 약 0.1초 뒤 포인트 칩 아래에 금색 "+5"가 같은 방식으로 들어가고, 숫자가 하나씩 올라간다.
- 배경 박스 없이 글자만, 흰색 번짐 그림자로 가독성 확보.
- 전체 길이 약 1.5초. 연속으로 받으면 이전 표시를 지우고 새로 시작하며, 숫자는 합산된 최종값으로 맞춘다.
- 표시하지 않는 경우: XP 0, 포인트 감소(퀘스트 개설비·스테이크·일기 추가 분량), 데모 부스트.

### 5.3 레벨업 — 전체 화면 연출 `src/components/LevelUpOverlay.tsx` (신규)
- 루트 `_layout.tsx`에 한 번만 둔다.
- 화면을 어둡게 덮고 "LEVEL UP" → 큰 "Lv 4" → "Lv 3 → Lv 4" → 캐릭터 점프 → 새로 해금된 기능 카드(`UNLOCK_TABLE`에서 이번에 넘어선 레벨의 항목, 없으면 생략) → "확인" 버튼 순서로 나타나고 색종이가 떨어진다.
- "확인"을 눌러야 닫힌다.
- 획득 표시와 동시에 일어나면 획득 표시(약 1.2초)가 끝난 뒤 재생한다. 그 순간 레벨 칩 숫자도 바뀌고 얇은 바는 0부터 다시 시작한다.
- 한 번에 여러 레벨을 오르면 최종 레벨로 한 번만 보여주고, 해금 항목은 모두 나열한다.

### 5.4 이벤트 전달
- `ProgressContext`가 XP나 포인트가 **늘어날 때만** `RewardEvent { xp, points, prevLevel, newLevel }`를 발행한다.
- `StatusChips`는 이 이벤트를 구독해 획득 표시를 재생하고, `LevelUpOverlay`는 `newLevel > prevLevel`일 때 재생한다.
- 기존 `lastReaction`(캐릭터 대사)은 그대로 둔다.

### 5.5 접근성
- 시스템 "동작 줄이기"가 켜져 있으면 이동·확대 애니메이션 없이 페이드만 한다. 레벨업 오버레이도 색종이 없이 정적으로 보여준다.
- 획득 시 `accessibilityLiveRegion`(Android) / `AccessibilityInfo.announceForAccessibility`로 "경험치 10 획득"을 읽어준다.

애니메이션은 이미 설치된 `react-native-reanimated`로 구현한다. 새 패키지는 추가하지 않는다.

## 6. 테스트

- `src/domain/xpPolicy.test.ts` (신규, `node --test`):
  - 같은 키 두 번 → 두 번째는 0 (`already`)
  - 작성 공용 상한: 일정 3 + 할일 3 → 6번째는 0 (`cap`)
  - 당일 삭제 → 회수, 회수 후 다시 만들어도 상한 칸은 그대로
  - 이전 날짜 항목 삭제 → 회수 0
  - 10분 규칙: 9분 59초 → 0 (`quick`), 10분 → 지급, `createdAt` 없음 → 지급
  - 계획 확정 일정 2개 → 0 (`ineligible`), 3개 → 10
  - 요약 확인: 이틀 전 → 0, 어제 → 5, 일정 0개 → 0
  - 체크인 하루 11번째 → 0
  - `pruneLedger`: 62일 지난 기록 제거
- `src/storage/progressStore.test.ts`: `awardLedger` 없는 기존 데이터를 읽으면 빈 배열.
- `src/domain/schedule` 테스트: `createScheduleItem`이 `createdAt`을 넣는다.
- 수동 확인: 시안과 같은 흐름(할일 완료 +10, 회고 +25·+5, 만들자마자 완료 0, 레벨업)을 실기기에서 재생.

## 7. 범위 밖

- 서버 측 XP 검증
- 하루 회고의 지난 날짜 XP 제한, 회고 메모 최소 길이 (이번에는 바꾸지 않음)
- 레벨 곡선(`CUMULATIVE`) 조정
- 효과음·진동
