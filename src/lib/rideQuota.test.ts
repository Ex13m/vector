import { describe, test, expect, beforeEach } from 'vitest';
import {
  quotaState, countFinishedRide, useLater, setUnlocked, resetQuota,
  markArrivedRide, clearArrivedRide, settleArrivedRide,
  FREE_RIDES, LATER_BONUS,
} from './rideQuota';

// localStorage в node-окружении нет — минимальная подмена. Модуль обёрнут в
// try/catch, но тестируем именно рабочий путь, а не деградацию.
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
  resetQuota();
});

const ride = (n: number) => { for (let i = 0; i < n; i++) countFinishedRide(); };

describe('свежая установка', () => {
  test('пять бесплатных поездок и «Позже» доступно', () => {
    const s = quotaState();
    expect(s.canRide).toBe(true);
    expect(s.ridesLeft).toBe(FREE_RIDES);
    expect(s.laterAvailable).toBe(true);
    expect(s.unlocked).toBe(false);
  });
});

describe('расход бесплатных поездок', () => {
  test('после пятой поездки лимит исчерпан', () => {
    ride(FREE_RIDES);
    const s = quotaState();
    expect(s.ridesDone).toBe(FREE_RIDES);
    expect(s.ridesLeft).toBe(0);
    expect(s.canRide).toBe(false);
  });

  test('на четвёртой ещё можно ехать', () => {
    ride(FREE_RIDES - 1);
    expect(quotaState().canRide).toBe(true);
    expect(quotaState().ridesLeft).toBe(1);
  });
});

describe('кнопка «Позже»', () => {
  test('даёт +2 поездки и снова пускает в поездку', () => {
    ride(FREE_RIDES);
    expect(quotaState().canRide).toBe(false);
    expect(useLater()).toBe(true);
    const s = quotaState();
    expect(s.canRide).toBe(true);
    expect(s.ridesLeft).toBe(LATER_BONUS);
    expect(s.laterAvailable).toBe(false);
  });

  test('работает ровно один раз — иначе покупку можно откладывать вечно', () => {
    ride(FREE_RIDES);
    useLater();
    ride(LATER_BONUS);
    expect(quotaState().canRide).toBe(false);
    expect(useLater()).toBe(false);
    expect(quotaState().canRide).toBe(false);
  });
});

describe('покупка', () => {
  test('снимает лимит независимо от числа поездок', () => {
    ride(FREE_RIDES + LATER_BONUS + 3);
    expect(quotaState().canRide).toBe(false);
    setUnlocked(true);
    const s = quotaState();
    expect(s.unlocked).toBe(true);
    expect(s.canRide).toBe(true);
    expect(s.ridesLeft).toBe(Infinity);
  });

  test('после покупки счётчик замирает — при возврате средств не окажемся сразу за лимитом', () => {
    ride(2);
    setUnlocked(true);
    ride(10);
    expect(quotaState().ridesDone).toBe(2);
    setUnlocked(false);
    expect(quotaState().canRide).toBe(true);
  });

  test('повторное подтверждение владения ничего не ломает (биллинг сообщает при каждом запуске)', () => {
    setUnlocked(true);
    setUnlocked(true);
    expect(quotaState().unlocked).toBe(true);
    expect(quotaState().canRide).toBe(true);
  });

  test('«Позже» после покупки недоступно', () => {
    setUnlocked(true);
    expect(useLater()).toBe(false);
  });
});

describe('защита от двойного счёта по id поездки', () => {
  test('одна и та же поездка, завершённая дважды, считается один раз', () => {
    countFinishedRide('trip-1');
    countFinishedRide('trip-1');
    countFinishedRide('trip-1');
    expect(quotaState().ridesDone).toBe(1);
  });

  test('разные поездки считаются отдельно', () => {
    countFinishedRide('trip-1');
    countFinishedRide('trip-2');
    expect(quotaState().ridesDone).toBe(2);
  });

  test('поездка без id считается как обычно', () => {
    countFinishedRide();
    countFinishedRide();
    expect(quotaState().ridesDone).toBe(2);
  });

  test('битый список id не ломает счёт', () => {
    localStorage.setItem('vector.quota.countedIds', 'не json');
    countFinishedRide('trip-9');
    expect(quotaState().ridesDone).toBe(1);
  });
});

describe('отметка прибытия и досчёт при запуске', () => {
  test('закрыли приложение по прибытии — следующий запуск списывает поездку', () => {
    markArrivedRide('trip-1');
    expect(quotaState().ridesDone).toBe(0); // само прибытие ничего не списывает
    expect(settleArrivedRide()).toBe(true);
    expect(quotaState().ridesDone).toBe(1);
  });

  test('повторный запуск ту же поездку второй раз не списывает', () => {
    markArrivedRide('trip-1');
    settleArrivedRide();
    expect(settleArrivedRide()).toBe(false);
    expect(quotaState().ridesDone).toBe(1);
  });

  test('«Завершить» после прибытия — одна поездка, запуску досчитывать нечего', () => {
    markArrivedRide('trip-1');
    countFinishedRide('trip-1');
    clearArrivedRide();
    expect(settleArrivedRide()).toBe(false);
    expect(quotaState().ridesDone).toBe(1);
  });

  test('завершили при купленной версии, покупку вернули — задним числом не списывается', () => {
    markArrivedRide('trip-1');
    setUnlocked(true);
    countFinishedRide('trip-1'); // «Завершить»: после покупки счётчик заморожен
    clearArrivedRide();
    setUnlocked(false); // возврат средств
    expect(settleArrivedRide()).toBe(false);
    expect(quotaState().ridesDone).toBe(0);
  });

  test('«Новая цель» после прибытия снимает отметку — продолжение не списывается', () => {
    markArrivedRide('trip-1');
    clearArrivedRide();
    expect(settleArrivedRide()).toBe(false);
    expect(quotaState().ridesDone).toBe(0);
  });

  test('последняя бесплатная: прибытие ворот не закрывает, досчёт при запуске — закрывает', () => {
    ride(FREE_RIDES - 1);
    markArrivedRide('trip-last');
    expect(quotaState().canRide).toBe(true); // сама отметка лимит не трогает
    settleArrivedRide();
    expect(quotaState().canRide).toBe(false); // досчитали — следующая поездка уже за лимитом
  });

  test('уже посчитанную поездку запуск не списывает второй раз', () => {
    countFinishedRide('trip-1');
    markArrivedRide('trip-1'); // возобновили из журнала и снова доехали
    expect(settleArrivedRide()).toBe(false);
    expect(quotaState().ridesDone).toBe(1);
  });

  test('после покупки запуск ничего не списывает, а отметка снимается', () => {
    markArrivedRide('trip-1');
    setUnlocked(true);
    expect(settleArrivedRide()).toBe(false);
    setUnlocked(false);
    expect(settleArrivedRide()).toBe(false);
    expect(quotaState().ridesDone).toBe(0);
  });

  test('без отметки запуск ничего не делает', () => {
    expect(settleArrivedRide()).toBe(false);
    expect(quotaState().ridesDone).toBe(0);
  });

  test('сброс счётчиков снимает и отметку', () => {
    markArrivedRide('trip-1');
    resetQuota();
    expect(settleArrivedRide()).toBe(false);
  });
});

describe('устойчивость к мусору в хранилище', () => {
  test('битое значение счётчика читается как ноль, а не ломает старт поездки', () => {
    localStorage.setItem('vector.quota.ridesDone', 'сломано');
    expect(quotaState().ridesDone).toBe(0);
    expect(quotaState().canRide).toBe(true);
  });

  test('отрицательное значение не даёт бесконечных поездок', () => {
    localStorage.setItem('vector.quota.ridesDone', '-100');
    expect(quotaState().ridesDone).toBe(0);
    expect(quotaState().ridesLeft).toBe(FREE_RIDES);
  });
});
