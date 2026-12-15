import { describe, test, expect, beforeEach, vi } from 'vitest';
import { restoreSessionOrSettle } from './rideStartup';
import { saveRideSession, clearRideSession, type RideSession } from './rideSession';
import { markArrivedRide, quotaState } from './rideQuota';
import type { Trip } from './storage';
import type { RideMachineState } from './rideStateMachine';

// Оборванную сессию loadRideSession дописывает в журнал (IndexedDB) — в node её
// нет, ловим вызовы.
const { archived } = vi.hoisted(() => ({ archived: [] as Trip[] }));
vi.mock('./storage', () => ({
  saveTrip: async (trip: Trip) => {
    archived.push(trip);
  },
}));

beforeEach(() => {
  const store = new Map<string, string>();
  (globalThis as unknown as { localStorage: Storage }).localStorage = {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => void store.set(k, v),
    removeItem: (k: string) => void store.delete(k),
    clear: () => store.clear(),
    key: () => null,
    length: 0,
  } as Storage;
  archived.length = 0;
});

const SIX_HOURS = 6 * 60 * 60 * 1000;

function session(over: Partial<RideSession> = {}): RideSession {
  return {
    target: { lat: 50, lng: 14 },
    targetName: 'Дом',
    reverse: false,
    trail: [
      { lat: 50.0, lng: 14.0, t: 1_000 },
      { lat: 50.001, lng: 14.0, t: 2_000 },
      { lat: 50.002, lng: 14.0, t: 3_000 },
    ],
    elapsedSec: 120,
    machineState: {} as RideMachineState,
    ridePhase: 'RIDING',
    speedMaxMps: 8,
    startedAt: 1_000,
    savedAt: Date.now(),
    tripId: 'trip-1',
    ...over,
  };
}

describe('запуск приложения: восстановить поездку или закрыть счёт по прошлой', () => {
  test('чистый запуск: ни сессии, ни отметки — ничего не списывается', () => {
    expect(restoreSessionOrSettle()).toBeNull();
    expect(quotaState().ridesDone).toBe(0);
  });

  test('закрыли приложение на экране прибытия — запуск списывает поездку', () => {
    // Прибытие стирает сессию и ставит отметку.
    markArrivedRide('trip-1');
    expect(restoreSessionOrSettle()).toBeNull();
    expect(quotaState().ridesDone).toBe(1);
  });

  test('повторный запуск ту же поездку второй раз не списывает', () => {
    markArrivedRide('trip-1');
    restoreSessionOrSettle();
    restoreSessionOrSettle();
    expect(quotaState().ridesDone).toBe(1);
  });

  test('поездка восстановима — запуск возвращает её и счёт не трогает', () => {
    // Доехал и, не трогая телефон, поехал дальше: сессия снова пишется,
    // отметка висит. Приложение убито и открыто заново в пределах шести часов.
    saveRideSession(session());
    markArrivedRide('trip-1');
    expect(restoreSessionOrSettle()?.tripId).toBe('trip-1');
    expect(quotaState().ridesDone).toBe(0);
  });

  test('отметка переживает восстановление: поездку спишет запуск, когда сессии уже не будет', () => {
    saveRideSession(session());
    markArrivedRide('trip-1');
    restoreSessionOrSettle();
    clearRideSession();
    expect(restoreSessionOrSettle()).toBeNull();
    expect(quotaState().ridesDone).toBe(1);
  });

  test('доехал, поехал дальше и бросил больше чем на шесть часов — списывается один раз', () => {
    saveRideSession(session({ savedAt: Date.now() - SIX_HOURS - 1000 }));
    markArrivedRide('trip-1');
    expect(restoreSessionOrSettle()).toBeNull(); // резюмировать поздно
    expect(archived).toHaveLength(1); // трек в журнале не потерян
    expect(quotaState().ridesDone).toBe(1);
    restoreSessionOrSettle();
    expect(quotaState().ridesDone).toBe(1);
  });

  test('оборванная поездка, которая до цели не доезжала, не списывается', () => {
    saveRideSession(session({ savedAt: Date.now() - SIX_HOURS - 1000 }));
    expect(restoreSessionOrSettle()).toBeNull();
    expect(archived).toHaveLength(1);
    expect(quotaState().ridesDone).toBe(0);
  });

  test('испорченная сессия не мешает закрыть счёт', () => {
    localStorage.setItem('vector.rideSession.v1', '{broken');
    markArrivedRide('trip-1');
    expect(restoreSessionOrSettle()).toBeNull();
    expect(quotaState().ridesDone).toBe(1);
  });
});
