// Бесплатные поездки и разблокировка полной версии.
//
// Правила (зафиксированы владельцем):
//   • 5 бесплатных завершённых поездок;
//   • на попытке начать сверх лимита показывается экран покупки;
//   • кнопка «Позже» даёт +2 поездки и работает ОДИН раз за всё время —
//     иначе покупку можно откладывать бесконечно;
//   • покупка снимает лимит навсегда;
//   • функционал до покупки полный, ограничено только число поездок.
//
// Этот модуль — чистая арифметика над localStorage. Он намеренно ничего не знает
// ни про биллинг, ни про стейт-машину поездки: считает завершённые поездки, помнит
// одну доехавшую, но ещё не закрытую, и отвечает на вопрос «можно ли начать следующую». Так его можно покрыть тестами
// целиком и подменить биллинг, не трогая правила.

const KEY_DONE = 'vector.quota.ridesDone';
const KEY_LATER = 'vector.quota.laterUsed';
const KEY_UNLOCKED = 'vector.quota.unlocked';
const KEY_COUNTED = 'vector.quota.countedIds';
const KEY_ARRIVED = 'vector.quota.arrivedId';

/** Сколько id завершённых поездок помним, чтобы не считать одну дважды. */
const COUNTED_MAX = 60;

/** Сколько поездок доступно бесплатно. */
export const FREE_RIDES = 5;

/** Сколько добавляет единственное нажатие «Позже». */
export const LATER_BONUS = 2;

function readInt(key: string): number {
  try {
    const v = parseInt(localStorage.getItem(key) ?? '', 10);
    return Number.isFinite(v) && v >= 0 ? v : 0;
  } catch {
    return 0;
  }
}

function readStr(key: string): string {
  try {
    return localStorage.getItem(key) ?? '';
  } catch {
    return '';
  }
}

function readFlag(key: string): boolean {
  try {
    return localStorage.getItem(key) === '1';
  } catch {
    return false;
  }
}

function write(key: string, value: string): void {
  try {
    localStorage.setItem(key, value);
  } catch {
    // Приватный режим или переполненное хранилище: молча продолжаем. Хуже
    // потерять счётчик, чем уронить старт поездки.
  }
}

export type QuotaState = {
  /** Полная версия куплена — лимитов нет. */
  unlocked: boolean;
  /** Сколько поездок уже завершено. */
  ridesDone: number;
  /** Текущий лимит с учётом использованного «Позже». */
  limit: number;
  /** Сколько бесплатных поездок осталось (0, если лимит исчерпан). */
  ridesLeft: number;
  /** Можно ли начать следующую поездку без покупки. */
  canRide: boolean;
  /** Доступна ли ещё кнопка «Позже». */
  laterAvailable: boolean;
};

/** Текущее состояние квоты. Дёшево, можно звать на каждый рендер. */
export function quotaState(): QuotaState {
  const unlocked = readFlag(KEY_UNLOCKED);
  const ridesDone = readInt(KEY_DONE);
  const laterUsed = readFlag(KEY_LATER);
  const limit = FREE_RIDES + (laterUsed ? LATER_BONUS : 0);
  const ridesLeft = Math.max(0, limit - ridesDone);
  return {
    unlocked,
    ridesDone,
    limit,
    ridesLeft: unlocked ? Infinity : ridesLeft,
    canRide: unlocked || ridesDone < limit,
    laterAvailable: !unlocked && !laterUsed,
  };
}

function readIds(): string[] {
  try {
    const v = JSON.parse(localStorage.getItem(KEY_COUNTED) ?? '[]');
    return Array.isArray(v) ? v.filter((x) => typeof x === 'string') : [];
  } catch {
    return [];
  }
}

/**
 * Отметить завершённую поездку — вызывать только на «Завершить», а не на
 * «Новая цель» и «Вернуться к старту»: те продолжают ту же поездку. Поездку,
 * которая доехала, но которую не завершили и не продолжили, досчитывает
 * settleArrivedRide.
 *
 * `rideId` — id записи в журнале. По нему считаем один раз: поездку можно
 * завершить, потом возобновить из журнала и завершить снова, и это по-прежнему
 * одна поездка. Без id считаем как обычно.
 *
 * После покупки не считаем вовсе: счётчик замирает, чтобы при возврате средств
 * пользователь не оказался сразу за лимитом.
 */
export function countFinishedRide(rideId?: string | null): void {
  if (readFlag(KEY_UNLOCKED)) return;
  if (rideId) {
    const ids = readIds();
    if (ids.includes(rideId)) return;
    ids.push(rideId);
    write(KEY_COUNTED, JSON.stringify(ids.slice(-COUNTED_MAX)));
  }
  write(KEY_DONE, String(readInt(KEY_DONE) + 1));
}

/**
 * Поездка доехала до цели и легла в журнал, но её ещё не завершили и не
 * продолжили кнопкой.
 *
 * Сама отметка ничего не списывает. Снимают её:
 *   • «Завершить» — списывает countFinishedRide, отметку снимает clearArrivedRide;
 *   • «Новая цель» / «Вернуться к старту» — та же поездка продолжается, отметку
 *     снимает clearArrivedRide, списания нет;
 *   • запуск приложения, которому нечего восстанавливать, — settleArrivedRide
 *     списывает поездку. Так считается тот, кто по прибытии просто закрыл
 *     приложение: раньше этого хватало, чтобы экран покупки не появлялся никогда.
 *
 * Пока ничего из этого не случилось, отметка висит. Доехал и, не трогая
 * телефон, поехал дальше — экран прибытия закрылся сам, сессия снова пишется,
 * а отметка остаётся: это та же поездка под тем же id, и если её так и бросят,
 * запуск спишет её один раз.
 *
 * Списывать сразу в момент прибытия нельзя: продолжение живёт только в памяти,
 * и на последней бесплатной поездке «Новая цель» → «Назад» → «Старт» упиралась
 * бы в экран покупки посреди дороги.
 */
export function markArrivedRide(rideId: string): void {
  write(KEY_ARRIVED, rideId);
}

/** Поездка продолжается либо уже посчитана — досчитывать при запуске нечего. */
export function clearArrivedRide(): void {
  write(KEY_ARRIVED, '');
}

/**
 * Запуск приложения без незаконченной поездки: списать ту, что доехала до цели,
 * но не была ни завершена, ни продолжена (см. markArrivedRide). Вернёт true,
 * если счётчик действительно вырос.
 *
 * Идёт через countFinishedRide, поэтому по id — один раз, а после покупки не
 * считает вовсе. Отметка снимается в любом случае.
 */
export function settleArrivedRide(): boolean {
  const rideId = readStr(KEY_ARRIVED);
  if (!rideId) return false;
  write(KEY_ARRIVED, '');
  const before = readInt(KEY_DONE);
  countFinishedRide(rideId);
  return readInt(KEY_DONE) > before;
}

/** Нажатие «Позже»: +2 поездки, доступно один раз. Вернёт false, если уже использовано. */
export function useLater(): boolean {
  if (readFlag(KEY_UNLOCKED) || readFlag(KEY_LATER)) return false;
  write(KEY_LATER, '1');
  return true;
}

/**
 * Полная версия куплена (или восстановлена при переустановке).
 * Идемпотентно: биллинг может сообщить о владении покупкой при каждом запуске.
 */
export function setUnlocked(on: boolean): void {
  write(KEY_UNLOCKED, on ? '1' : '0');
}

/** Только для разработки и тестов: сброс счётчиков в исходное состояние. */
export function resetQuota(): void {
  write(KEY_DONE, '0');
  write(KEY_LATER, '0');
  write(KEY_UNLOCKED, '0');
  write(KEY_COUNTED, '[]');
  write(KEY_ARRIVED, '');
}
