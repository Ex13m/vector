// Разрешение на уведомления (Android 13+).
//
// Нативная часть — NotificationPermissionPlugin.java.
//
// Уведомление поездки рисует foreground-сервис геолокации, и это единственный
// видимый признак того, что запись идёт, когда экран выключен. Без
// POST_NOTIFICATIONS система его прячет: человек не видит, что поездка
// записывается, и не может вернуться в неё тапом из шторки.
//
// Спрашиваем НЕ на старте приложения, а на входе в поездку: на холодном старте
// просьба непонятна и её отклоняют, а второй раз Android спросить уже не даст.
// Зовёт это фоновый watcher в geolocation.ts. GPS ответа НЕ ждёт — поездка
// пишется, даже пока диалог висит; если разрешение выдали в этом диалоге,
// watcher один раз перезапускает сервис, чтобы тот заново поставил
// уведомление (поставленное до «Разрешить» Android выбрасывает).
//
// Отказ ехать не мешает — никаких повторных просьб и экранов-уговоров.

import { registerPlugin, Capacitor } from '@capacitor/core';
import { dlog } from './diag';

export interface NotifAnswer {
  /** Разрешение есть. */
  granted: boolean;
  /** Ответ получен в диалоге, показанном сейчас (а не был известен заранее). */
  prompted: boolean;
}

interface NotificationPermissionApi {
  request(): Promise<NotifAnswer & { undecided?: boolean }>;
}

const NotificationPermission =
  registerPlugin<NotificationPermissionApi>('NotificationPermission');

/** Один запрос на весь процесс: два диалога подряд — верный способ получить отказ. */
let asked: Promise<NotifAnswer> | null = null;
/** Ответ, когда он уже есть — чтобы спросить синхронно, без микротасков. */
let answer: NotifAnswer | null = null;

/**
 * Спросить разрешение на уведомления, если его ещё нет.
 *
 * Безопасно звать многократно. В вебе и на Android 12 и ниже — сразу «есть».
 * Ошибки наружу не выходят: не смогли спросить — поедем без уведомления.
 * Диалог, закрытый без ответа, не кешируем — спросим в следующей поездке.
 */
export function ensureNotificationPermission(): Promise<NotifAnswer> {
  if (!Capacitor.isNativePlatform()) return Promise.resolve({ granted: true, prompted: false });
  if (asked) return asked;
  const p: Promise<NotifAnswer> = NotificationPermission.request()
    .then((r) => {
      dlog('NOTIF', `permission granted=${r.granted} prompted=${r.prompted} undecided=${!!r.undecided}`);
      if (r.undecided) {
        if (asked === p) asked = null;
      } else {
        answer = { granted: r.granted, prompted: r.prompted };
      }
      return { granted: r.granted, prompted: r.prompted };
    })
    .catch((e: unknown) => {
      dlog('NOTIF', `request failed: ${String(e)}`);
      return { granted: false, prompted: false };
    });
  asked = p;
  return p;
}

/** Ответ на диалог, если он уже получен в этом процессе, иначе null. */
export function notificationAnswer(): NotifAnswer | null {
  return answer;
}
