// Гибридный GPS:
//
// • Web (PWA): navigator.geolocation.watchPosition.
//   Работает только пока вкладка видна, троттлится при выключенном экране.
//
// • Native (Capacitor Android): @capgo/background-geolocation.
//   Нативный плагин со встроенным foreground service. Если передан
//   backgroundMessage — работает с выключенным экраном.
//
// API совместим с навигаторовским PositionCallback, чтобы не переписывать
// существующий код в экранах.

import { Capacitor } from '@capacitor/core';
import { ensureNotificationPermission, notificationAnswer } from './notifyPermission';

const isNative = Capacitor.isNativePlatform();

export type GeoPosition = {
  coords: {
    latitude: number;
    longitude: number;
    accuracy: number;
    altitude: number | null;
    altitudeAccuracy: number | null;
    heading: number | null;
    speed: number | null;
  };
  timestamp: number;
};

export type GeoSuccessCb = (pos: GeoPosition) => void;
export type GeoErrorCb = (err: { code: number; message: string }) => void;

export type GeoWatchOptions = {
  enableHighAccuracy?: boolean;
  /**
   * Если задано, на native платформе плагин покажет persistent notification
   * с этим текстом и будет продолжать GPS с выключенным экраном.
   * На web игнорируется.
   */
  backgroundMessage?: string;
  backgroundTitle?: string;
  /**
   * Только нативный фоновый путь: точная геолокация есть (в том числе
   * появилась после возвращения из настроек). Экран по нему убирает подсказку.
   */
  onPreciseOk?: () => void;
  /** Минимальная дистанция между обновлениями в метрах (default 0 — все обновления). */
  distanceFilter?: number;
};

/**
 * Код ошибки нативного фонового пути: нет точной геолокации, поэтому GPS в
 * поездке не стартует. Свой код, а не 1: в вебе code 1 — это браузерный
 * PERMISSION_DENIED, и подсказка про настройки приложения там не к месту.
 * message: 'coarse' — есть только приблизительная, 'none' — нет никакой.
 */
export const GEO_ERR_NO_PRECISE = 10;

export type WatchHandle = {
  /** Прекратить отслеживание. Безопасно вызывать многократно. */
  clear: () => void;
};

// ── Единый запрос разрешений (один промис на весь процесс) ─────────────
// Предотвращает двойной диалог разрешений от getQuickFix + watcher.
let _permPromise: Promise<boolean> | null = null;

function ensureLocationPermission(): Promise<boolean> {
  if (!isNative) return Promise.resolve(true);
  // Запомненный отказ перепроверяем: геолокацию могли включить в настройках,
  // а при выдаче разрешения Android процесс не перезапускает. Без этого GPS
  // на всех экранах оставался мёртвым до перезапуска приложения, а поездка
  // шла мимо нашего диалога уведомлений.
  if (_permPromise) {
    return _permPromise.then(async (ok) => ok || locationGrantedNow().catch(() => false));
  }
  // inconclusive = диалог так и не дал решения (гонка холодного старта) либо
  // плагин не готов. Такой результат НЕ кешируем — иначе одно неудачное «нет»
  // на первом запуске залипает на весь процесс, и GPS мёртв до перезапуска
  // (симптом: запрос разрешения появлялся только со второго запуска).
  let inconclusive = false;
  _permPromise = (async () => {
    try {
      const { Geolocation } = await import('@capacitor/geolocation');
      const perm = await Geolocation.checkPermissions();
      if (perm.location === 'granted' || perm.coarseLocation === 'granted') return true;
      // Запрос с одним повтором: на свежей установке системный диалог иногда
      // не успевает показаться (Activity ещё не готова) и возвращает 'prompt'
      // без решения — тогда ждём и переспрашиваем, чтобы диалог точно появился.
      for (let attempt = 0; attempt < 2; attempt++) {
        const r = await Geolocation.requestPermissions({ permissions: ['location'] });
        if (r.location === 'granted' || r.coarseLocation === 'granted') return true;
        if (r.location === 'denied') return false; // явный отказ — уважаем, не достаём
        if (attempt === 0) await new Promise((res) => setTimeout(res, 1200));
      }
      inconclusive = true;
      return false;
    } catch {
      inconclusive = true;
      return false;
    }
  })();
  _permPromise.then(() => { if (inconclusive) _permPromise = null; });
  return _permPromise;
}

async function locationGrantedNow(): Promise<boolean> {
  const { Geolocation } = await import('@capacitor/geolocation');
  const perm = await Geolocation.checkPermissions();
  return perm.location === 'granted' || perm.coarseLocation === 'granted';
}

/**
 * Одноразовый быстрый фикс позиции (сетевая позиция, ~мгновенно).
 * Для засева начальной позиции, пока фоновый плагин ещё ловит
 * первый спутниковый фикс. На web — getCurrentPosition.
 *
 * НЕ запрашивает разрешения — вызывать после ensureLocationPermission().
 */
function getQuickFix(): Promise<GeoPosition | null> {
  if (!isNative) {
    return new Promise((resolve) => {
      if (!('geolocation' in navigator)) return resolve(null);
      navigator.geolocation.getCurrentPosition(
        (pos) => resolve({
          coords: {
            latitude: pos.coords.latitude,
            longitude: pos.coords.longitude,
            accuracy: pos.coords.accuracy,
            altitude: pos.coords.altitude,
            altitudeAccuracy: pos.coords.altitudeAccuracy,
            heading: pos.coords.heading,
            speed: pos.coords.speed,
          },
          timestamp: pos.timestamp,
        }),
        () => resolve(null),
        { enableHighAccuracy: false, maximumAge: 60_000, timeout: 10_000 },
      );
    });
  }
  return (async () => {
    try {
      const { Geolocation } = await import('@capacitor/geolocation');
      const pos = await Geolocation.getCurrentPosition({
        enableHighAccuracy: false, // сетевая позиция — быстро, работает в помещении
        timeout: 12_000,
        // Принимаем кэш до 5 минут — важно для первого запуска, когда
        // FusedLocationProvider ещё не прогрелся, но уже имеет позицию
        // от другого приложения (карты, такси, etc.).
        maximumAge: 300_000,
      });
      return {
        coords: {
          latitude: pos.coords.latitude,
          longitude: pos.coords.longitude,
          accuracy: pos.coords.accuracy ?? 0,
          altitude: pos.coords.altitude ?? null,
          altitudeAccuracy: pos.coords.altitudeAccuracy ?? null,
          heading: pos.coords.heading ?? null,
          speed: pos.coords.speed ?? null,
        },
        timestamp: pos.timestamp ?? Date.now(),
      };
    } catch (e) {
      console.warn('[geo] quick fix failed:', e);
      return null;
    }
  })();
}

/**
 * Подписаться на GPS. Возвращает handle с .clear().
 *
 * Используй для RideScreen с `backgroundMessage`, чтобы трек продолжался
 * с выключенным экраном. Для других экранов backgroundMessage не нужен.
 */
export function watchPosition(
  onSuccess: GeoSuccessCb,
  onError: GeoErrorCb = () => {},
  options: GeoWatchOptions = {},
): WatchHandle {
  let cleared = false;

  // ── Быстрый засев позиции (ВСЕ экраны) ──
  // 1. Сначала дожидаемся разрешения (один раз, общий промис)
  // 2. Потом getQuickFix (уже без диалога) → грубая позиция мгновенно
  // 3. Параллельно стартует точный watcher
  const t0 = Date.now();
  void ensureLocationPermission().then((granted) => {
    if (!granted || cleared) {
      console.warn(`[geo] permission ${granted ? 'OK but cleared' : 'DENIED'}`);
      return;
    }
    // Quick fix — после того как разрешение получено
    void getQuickFix().then((pos) => {
      const dt = Date.now() - t0;
      if (pos && !cleared) {
        console.log(`[geo] quickFix OK in ${dt}ms — acc=${pos.coords.accuracy.toFixed(0)}m`);
        onSuccess(pos);
      } else {
        console.warn(`[geo] quickFix ${pos ? 'cleared' : 'FAILED'} after ${dt}ms`);
      }
    });
  });

  let inner: WatchHandle;
  if (isNative) {
    // Если задан backgroundMessage — нужен фоновый трекинг (поездка):
    // @capgo/background-geolocation со своим foreground service.
    // Иначе (стартовые экраны) — foreground-watcher через @capacitor/geolocation.
    inner = options.backgroundMessage
      ? watchNativeBackground(onSuccess, onError, options)
      : watchNativeForeground(onSuccess, onError, options);
  } else {
    inner = watchWeb(onSuccess, onError, options);
  }

  return {
    clear: () => {
      cleared = true;
      inner.clear();
    },
  };
}

// ── Native foreground путь (быстрый, для PickScreen/CacheScreen) ───────
// @capacitor/geolocation использует FusedLocationProvider — отдаёт сетевую
// позицию мгновенно (как браузер), работает в помещении.
function watchNativeForeground(
  onSuccess: GeoSuccessCb,
  onError: GeoErrorCb,
  options: GeoWatchOptions,
): WatchHandle {
  let watchId: string | null = null;
  let cleared = false;

  (async () => {
    try {
      // Ждём разрешения (общий промис — без повторного диалога)
      const granted = await ensureLocationPermission();
      if (!granted || cleared) return;

      const { Geolocation } = await import('@capacitor/geolocation');
      const id = await Geolocation.watchPosition(
        {
          enableHighAccuracy: options.enableHighAccuracy ?? true,
          timeout: 30_000,
          maximumAge: 5000,
        },
        (pos, err) => {
          if (err) {
            onError({ code: 0, message: err.message || String(err) });
            return;
          }
          if (!pos) return;
          onSuccess({
            coords: {
              latitude: pos.coords.latitude,
              longitude: pos.coords.longitude,
              accuracy: pos.coords.accuracy ?? 0,
              altitude: pos.coords.altitude ?? null,
              altitudeAccuracy: pos.coords.altitudeAccuracy ?? null,
              heading: pos.coords.heading ?? null,
              speed: pos.coords.speed ?? null,
            },
            timestamp: pos.timestamp ?? Date.now(),
          });
        },
      );
      if (cleared) {
        await Geolocation.clearWatch({ id });
      } else {
        watchId = id;
      }
    } catch (e) {
      console.warn('[geo] native foreground watch failed:', e);
      onError({ code: 0, message: String(e) });
    }
  })();

  return {
    clear: () => {
      cleared = true;
      if (watchId) {
        const id = watchId;
        watchId = null;
        void import('@capacitor/geolocation')
          .then(({ Geolocation }) => Geolocation.clearWatch({ id }))
          .catch(() => { /* ignore */ });
      }
    },
  };
}

// ── Web путь ──────────────────────────────────────────────────────────
function watchWeb(
  onSuccess: GeoSuccessCb,
  onError: GeoErrorCb,
  options: GeoWatchOptions,
): WatchHandle {
  if (!('geolocation' in navigator)) {
    return { clear: () => {} };
  }
  const id = navigator.geolocation.watchPosition(
    (pos) => onSuccess({
      coords: {
        latitude: pos.coords.latitude,
        longitude: pos.coords.longitude,
        accuracy: pos.coords.accuracy,
        altitude: pos.coords.altitude,
        altitudeAccuracy: pos.coords.altitudeAccuracy,
        heading: pos.coords.heading,
        speed: pos.coords.speed,
      },
      timestamp: pos.timestamp,
    }),
    (err) => onError({ code: err.code, message: err.message }),
    {
      enableHighAccuracy: options.enableHighAccuracy ?? true,
      maximumAge: 5000,
    },
  );
  return { clear: () => navigator.geolocation.clearWatch(id) };
}

// ── Native background путь (для RideScreen — трекинг с выключенным экраном) ─
// @capgo/background-geolocation работает как ОДИН глобальный watcher на
// процесс (start/stop). У нас одновременно показывается только один экран,
// так что это OK. Перед новым start всегда делаем stop.

let _activeOwner: symbol | null = null;

// ── Точная геолокация для поездки ────────────────────────────────────────
// Фоновый плагин работает только с ТОЧНОЙ геолокацией: его alias "location" —
// это COARSE+FINE, и с одной «приблизительной» он отклоняет start()
// (NOT_AUTHORIZED). Раньше он в этом случае просил точную сам — прямо поверх
// нашего диалога уведомлений, а два системных запроса сразу Android не
// показывает: второй гасится, и поездка оставалась без GPS. Теперь точную
// просим мы, отдельным диалогом и до уведомлений, а плагину запрещаем
// спрашивать что-либо самому — в любом случае, без запасных веток.
// off — на устройстве выключена сама геолокация: спрашивать бессмысленно,
// @capacitor/geolocation в этом случае отклоняет даже checkPermissions.
type PreciseState = 'granted' | 'denied' | 'unknown' | 'off';
let _precisePromise: Promise<PreciseState> | null = null;

/** Выдана ли точная геолокация прямо сейчас — без диалогов. */
async function preciseGrantedNow(): Promise<boolean> {
  const { Geolocation } = await import('@capacitor/geolocation');
  return (await Geolocation.checkPermissions()).location === 'granted';
}

async function locationServicesOff(): Promise<boolean> {
  try {
    const { Geolocation } = await import('@capacitor/geolocation');
    await Geolocation.checkPermissions();
    return false;
  } catch (e) {
    return isLocationOff(e);
  }
}

function isLocationOff(e: unknown): boolean {
  const err = e as { code?: unknown; message?: unknown } | null;
  return String(err?.code ?? '') === 'OS-PLUG-GLOC-0007'
    || /not enabled/i.test(String(err?.message ?? ''));
}

function ensurePreciseLocation(): Promise<PreciseState> {
  if (!isNative) return Promise.resolve('granted');
  if (_precisePromise) return _precisePromise;
  // Запоминаем только «разрешено» (отзыв разрешения Android и так убивает
  // процесс). Отказ не запоминаем: окончательный Android возвращает мгновенно
  // и без диалога, а мягкий — спросим в следующей поездке, больше двух раз
  // Android сам не даст. Зато увидим, если точную включили в настройках или
  // снова разрешили спрашивать.
  let keep = false;
  const p = (async (): Promise<PreciseState> => {
    try {
      const { Geolocation } = await import('@capacitor/geolocation');
      const before = (await Geolocation.checkPermissions()).location;
      if (before === 'granted') { keep = true; return 'granted'; }
      // Тот же alias, что у плагина (COARSE+FINE): если геолокации нет вовсе —
      // обычный диалог, если есть только приблизительная — на Android 12+
      // диалог «Изменить на точное местоположение?».
      const r = await Geolocation.requestPermissions({ permissions: ['location'] });
      if (r.location === 'granted') { keep = true; return 'granted'; }
      // Отказ меняет состояние; если оно не изменилось — диалог закрыли без
      // ответа.
      return r.location === 'denied' || r.location !== before ? 'denied' : 'unknown';
    } catch (e) {
      return isLocationOff(e) ? 'off' : 'unknown';
    }
  })();
  _precisePromise = p;
  void p.then(() => { if (!keep && _precisePromise === p) _precisePromise = null; });
  return p;
}

// ── Защита от гонки start/stop внутри плагина ────────────────────────────
// Плагин связывает start и stop через future подключения к сервису. Если
// stop() приходит, пока сервис ещё подключается (первые миллисекунды после
// start), плагин выполняет их в обратном порядке — сначала stop, потом start
// (зависимости CompletableFuture снимаются стеком). Сервис остаётся работать
// без хозяина: GPS и wake lock до смерти процесса, а следующие stop() его уже
// не видят. Поэтому stop никогда не шлём раньше, чем через STOP_GUARD_MS
// после последнего start: подключение к своему же сервису — миллисекунды,
// запас с большим отрывом. Цена — выход из поездки в первые полторы секунды
// гасит GPS чуть позже.
const STOP_GUARD_MS = 1500;
let _lastStartAt = Number.NEGATIVE_INFINITY;   // до первого start паузы нет

// Монотонные часы и потолок: по Date.now() перевод часов назад откладывал
// остановку GPS на величину сдвига.
function stopGuardDelay(): number {
  return Math.min(STOP_GUARD_MS, Math.max(0, _lastStartAt + STOP_GUARD_MS - performance.now()));
}

function watchNativeBackground(
  onSuccess: GeoSuccessCb,
  onError: GeoErrorCb,
  options: GeoWatchOptions,
): WatchHandle {
  const myToken = Symbol('gpsWatcher');
  _activeOwner = myToken;
  let cleared = false;
  const stillMine = () => !cleared && _activeOwner === myToken;
  const cleanups: Array<() => void> = [];

  // Сервис геолокации — foreground service, и с Android 12 поднимать его из
  // фона нельзя: ForegroundServiceStartNotAllowedException роняет приложение.
  // Повтор срабатывает и тогда, когда человек ушёл в системные настройки
  // включать геолокацию, — поэтому и проверяем, и стартуем только на экране.
  const visible = () => document.visibilityState === 'visible';
  const whenVisible = () => visible() ? Promise.resolve() : new Promise<void>((resolve) => {
    const onChange = () => {
      if (!visible()) return;
      document.removeEventListener('visibilitychange', onChange);
      resolve();
    };
    document.addEventListener('visibilitychange', onChange);
  });

  const startPlugin = async () => {
    const { BackgroundGeolocation } = await import('@capgo/background-geolocation');
    const wait = stopGuardDelay();
    if (wait) await new Promise((r) => setTimeout(r, wait));
    if (!stillMine()) return;
    // За паузу экран могли погасить. Ждём возвращения ДО stop(): пока ждём,
    // прежний сервис (если он есть) продолжает писать трек.
    if (!visible()) { await whenVisible(); if (!stillMine()) return; }
    // На случай если предыдущий watcher не успел остановиться
    try { await BackgroundGeolocation.stop(); } catch { /* ignore */ }

    if (!stillMine()) return;

    _lastStartAt = performance.now();
    await BackgroundGeolocation.start(
      {
        // Плагин сам ничего не спрашивает: его запрос геолокации сталкивался с
        // нашими диалогами, а запрос уведомлений он шлёт, не дожидаясь ответа,
        // и сразу поднимает сервис — уведомление терялось.
        requestPermissions: false,
        stale: false,
        distanceFilter: options.distanceFilter ?? 0,
        backgroundTitle: options.backgroundTitle,
        backgroundMessage: options.backgroundMessage,
      },
      (location, err) => {
        if (_activeOwner !== myToken) return; // мы уже не активный — игнор
        if (err) {
          onError({ code: 0, message: err.message || String(err) });
          return;
        }
        if (!location) return;
        onSuccess({
          coords: {
            latitude: location.latitude,
            longitude: location.longitude,
            accuracy: location.accuracy ?? 0,
            altitude: location.altitude ?? null,
            altitudeAccuracy: location.altitudeAccuracy ?? null,
            heading: location.bearing ?? null,
            speed: location.speed ?? null,
          },
          timestamp: location.time ?? Date.now(),
        });
      },
    );
  };

  // Пока на устройстве выключена геолокация, раз в несколько секунд тихо
  // проверяем, не включили ли её (checkPermissions диалогов не показывает).
  // Раньше такая поездка оставалась без GPS до выхода из неё, даже если
  // геолокацию включали через секунду.
  const LOCATION_OFF_RETRY_MS = 3000;
  let reportedOff = false;

  const scheduleRetry = () => {
    setTimeout(() => {
      if (!stillMine()) return;
      if (!visible()) { scheduleRetry(); return; }
      void run();
    }, LOCATION_OFF_RETRY_MS);
  };

  const run = async () => {
    try {
      // Диалоги — по очереди: два системных запроса сразу Android не
      // показывает, второй молча получает отказ. Геолокация, потом точная
      // геолокация, потом уведомления. Все — наши: плагину спрашивать не даём.
      await ensureLocationPermission();
      if (!stillMine()) return;
      const precise = await ensurePreciseLocation();
      if (!stillMine()) return;
      if (precise === 'granted') options.onPreciseOk?.();

      // Закешированное «разрешено» ничего не говорит о том, включена ли
      // геолокация сейчас, — проверяем дёшево и без диалога.
      if (precise === 'granted' && await locationServicesOff()) {
        if (!reportedOff) { reportedOff = true; onError({ code: 2, message: 'location services off' }); }
        scheduleRetry();
        return;
      }
      if (precise === 'off') {
        if (!reportedOff) { reportedOff = true; onError({ code: 2, message: 'location services off' }); }
        scheduleRetry();
        return;
      }
      if (precise !== 'granted') {
        // Без точной геолокации плагин не стартует (NOT_AUTHORIZED). Отказ
        // или «нет решения» — поездка честно сообщает, что GPS нет, а экран
        // показывает подсказку с кнопкой в настройки: про приблизительную,
        // если она есть, или про доступ к геолокации вообще.
        const coarse = await locationGrantedNow().catch(() => false);
        if (!stillMine()) return;
        onError({ code: GEO_ERR_NO_PRECISE, message: coarse ? 'coarse' : 'none' });
        // Человек может включить точную в настройках и вернуться — тогда
        // поднимаем GPS сами, без выхода из поездки. Только проверка, без
        // диалогов: второй раз подряд не просим.
        const onVisible = () => {
          if (!visible()) return;
          void preciseGrantedNow().catch(() => false).then((ok) => {
            if (!ok || !stillMine()) return;
            document.removeEventListener('visibilitychange', onVisible);
            void run();
          });
        };
        document.addEventListener('visibilitychange', onVisible);
        cleanups.push(() => document.removeEventListener('visibilitychange', onVisible));
        return;
      }

      // Уведомления спрашиваем, но GPS ответа НЕ ждёт: человек может погасить
      // экран с открытым диалогом, и поездка обязана писаться и так.
      const notif = ensureNotificationPermission();
      const answeredBefore = notificationAnswer() !== null;
      // Первый старт и так идёт с экрана поездки; после повтора — страхуемся.
      await whenVisible();
      if (!stillMine()) return;
      await startPlugin();

      // Уведомление сервис ставит один раз, в момент start(). Поставленное до
      // «Разрешить» Android выбрасывает и сам не возвращает — в первой поездке
      // шторка оставалась пустой. Поэтому если разрешение выдали именно в этом
      // диалоге, перезапускаем сервис: он заново поставит уведомление. GPS при
      // этом прерывается на долю секунды, и это ровно один раз за установку.
      if (answeredBefore) return;
      const r = await notif;
      if (!r.granted || !r.prompted || !stillMine()) return;
      await whenVisible();
      if (!stillMine()) return;
      console.log('[geo] notification permission just granted — restarting the service');
      await startPlugin();
    } catch (e) {
      console.warn('[geo] native start failed:', e);
      onError({ code: 0, message: String(e) });
    }
  };
  void run();

  return {
    clear: () => {
      cleared = true;
      for (const c of cleanups.splice(0)) c();
      if (_activeOwner === myToken) {
        _activeOwner = null;
        // stop — не раньше защитной паузы после start (см. STOP_GUARD_MS).
        // Если за это время поднялся новый watcher, он сам сделает stop+start.
        const stopNow = () => {
          if (_activeOwner !== null) return;
          // Пока ждали, мог стартовать и уже закрыться следующий watcher —
          // тогда пауза отсчитывается заново от его start.
          const again = stopGuardDelay();
          if (again) { setTimeout(stopNow, again); return; }
          void import('@capgo/background-geolocation')
            .then(({ BackgroundGeolocation }) => BackgroundGeolocation.stop())
            .catch(() => { /* ignore */ });
        };
        const wait = stopGuardDelay();
        if (wait) setTimeout(stopNow, wait);
        else stopNow();
      }
    },
  };
}

/**
 * Открыть системные настройки приложения — там человек включает «Точное
 * местоположение». В вебе — ничего.
 */
export async function openAppSettings(): Promise<void> {
  if (!isNative) return;
  try {
    const { BackgroundGeolocation } = await import('@capgo/background-geolocation');
    await BackgroundGeolocation.openSettings();
  } catch (e) {
    console.warn('[geo] openSettings failed:', e);
  }
}

/** True когда работаем в нативной обёртке (Android APK). */
export function isNativePlatform(): boolean {
  return isNative;
}
