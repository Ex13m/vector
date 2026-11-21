// Разрешение на уведомления (Android 13+).
//
// Нативная часть — NotificationPermissionPlugin.java.
//
// Уведомление поездки рисует foreground-сервис геолокации, и это единственный
// видимый признак того, что запись идёт, когда экран выключен. Без
// POST_NOTIFICATIONS система его прячет: человек не видит ни что поездка
// записывается, ни как остановить её из шторки.
//
// Спрашиваем НЕ на старте приложения, а на входе в поездку: на холодном старте
// просьба непонятна и её отклоняют, а второй раз Android спросить уже не даст.
//
// Отказ ехать не мешает — никаких повторных просьб и экранов-уговоров.

import { registerPlugin, Capacitor } from '@capacitor/core';
import { dlog } from './diag';

interface NotificationPermissionApi {
  request(): Promise<{ granted: boolean }>;
}

const NotificationPermission =
  registerPlugin<NotificationPermissionApi>('NotificationPermission');

/** Один запрос на весь процесс: два диалога подряд — верный способ получить отказ. */
let asked: Promise<boolean> | null = null;

/**
 * Спросить разрешение на уведомления, если его ещё нет.
 *
 * Безопасно звать многократно. В вебе и на Android 12 и ниже — no-op.
 * Ошибки наружу не выходят: не смогли спросить — поедем без уведомления.
 */
export function ensureNotificationPermission(): Promise<boolean> {
  if (!Capacitor.isNativePlatform()) return Promise.resolve(true);
  if (asked) return asked;
  asked = NotificationPermission.request()
    .then((r) => {
      dlog('NOTIF', `permission granted=${r.granted}`);
      return r.granted;
    })
    .catch((e: unknown) => {
      dlog('NOTIF', `request failed: ${String(e)}`);
      return false;
    });
  return asked;
}
