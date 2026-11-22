// UI-переводы интерфейса. Голос локализован отдельно (lib/voice.ts), здесь —
// видимый текст экранов. Паттерн как у voice.ts, но по ключам.
//
// Фолбэк: нет ключа → возвращаем сам ключ (заметно в разработке, не падает).
// Тип Record<UiLang,string> заставляет tsc требовать ВСЕ три языка для каждой
// строки — пропустить перевод нельзя (ловится на компиляции).

import type { VoiceLang } from './voice';

export type UiLang = VoiceLang; // 'ru' | 'en' | 'de'

type Tr = Record<UiLang, string>;

const T: Record<string, Tr> = {
  // ── Общее ─────────────────────────────────────────────
  'common.off':   { ru: 'выкл',   en: 'off',   de: 'aus' },
  'common.min':   { ru: 'мин',    en: 'min',   de: 'Min' },

  // ── Настройки ─────────────────────────────────────────
  'settings.title':      { ru: 'Настройки',                en: 'Settings',                  de: 'Einstellungen' },
  'settings.language':   { ru: 'Язык',                     en: 'Language',                  de: 'Sprache' },
  'settings.voiceEvery': { ru: 'Озвучка каждые',           en: 'Voice every',               de: 'Ansage alle' },
  'settings.voiceTurn':  { ru: 'Голос на повороте ≥',      en: 'Voice on turn ≥',           de: 'Ansage bei Kurve ≥' },
  'settings.units':      { ru: 'Единицы',                  en: 'Units',                     de: 'Einheiten' },
  'settings.haptics':    { ru: 'Вибрация',                 en: 'Haptics',                   de: 'Vibration' },
  'settings.voice':      { ru: 'Голос',                    en: 'Voice',                     de: 'Stimme' },
  'settings.diag':       { ru: 'Диагностика (GPS / голос)', en: 'Diagnostics (GPS / voice)', de: 'Diagnose (GPS / Stimme)' },
  'settings.auto':       { ru: 'Авто',                     en: 'Auto',                      de: 'Auto' },
  'settings.exportLog':  { ru: 'Экспорт лога',             en: 'Export log',                de: 'Log exportieren' },
  'settings.clear':      { ru: 'Очистить',                 en: 'Clear',                     de: 'Löschen' },

  // ── Поездка: HUD / подсказки ──────────────────────────
  'ride.toTarget':     { ru: 'ДО ЦЕЛИ',   en: 'TO TARGET',  de: 'ZUM ZIEL' },
  'ride.atClock':      { ru: 'НА ЧАСАХ',  en: "AT O'CLOCK", de: 'UHR' },
  'ride.eta':          { ru: 'ETA',       en: 'ETA',        de: 'ETA' },
  'ride.waitGps':      { ru: '⏳ ожидание GPS',                en: '⏳ waiting for GPS',           de: '⏳ warte auf GPS' },
  'ride.stoppedMove':  { ru: '⏸ остановка · двигайтесь к цели', en: '⏸ stopped · move to target',  de: '⏸ Pause · zum Ziel fahren' },
  'ride.moveAuto':     { ru: '🧭 двигайтесь к цели · авто-старт', en: '🧭 move to target · auto-start', de: '🧭 zum Ziel · Auto-Start' },

  // ── Поездка: наведение (TargetingHud) ────────────────
  'ride.distLabel':  { ru: 'до цели',   en: 'to target',    de: 'zum Ziel' },
  'ride.aimLabel':   { ru: 'наведение', en: 'aiming',       de: 'Peilung' },
  'ride.waitGps2':   { ru: 'жду GPS…',  en: 'waiting GPS…', de: 'warte GPS…' },
  'ride.straight':   { ru: '↑ прямо!',  en: '↑ straight!',  de: '↑ geradeaus!' },
  'ride.right':      { ru: '→ вправо',  en: '→ right',      de: '→ rechts' },
  'ride.left':       { ru: '← влево',   en: '← left',       de: '← links' },

  // ── Поездка: тулбар ───────────────────────────────────
  'ride.play':  { ru: 'СТАРТ', en: 'PLAY',  de: 'START' },
  'ride.pause': { ru: 'ПАУЗА', en: 'PAUSE', de: 'PAUSE' },
  'ride.voice': { ru: 'ГОЛОС', en: 'VOICE', de: 'STIMME' },
  'ride.mute':  { ru: 'ТИХО',  en: 'MUTE',  de: 'STUMM' },
  'ride.stop':  { ru: 'СТОП',  en: 'STOP',  de: 'STOPP' },

  // ── Окно прибытия / остановки (RideModal) ─────────────
  'modal.arrived':   { ru: 'Прибыли!',           en: 'Arrived!',     de: 'Angekommen!' },
  'modal.stopped':   { ru: 'Остановка',          en: 'Stopped',      de: 'Pause' },
  'modal.time':      { ru: 'Время',              en: 'Time',         de: 'Zeit' },
  'modal.distance':  { ru: 'Дистанция',          en: 'Distance',     de: 'Distanz' },
  'modal.avg':       { ru: 'Средняя',            en: 'Avg',          de: 'Ø Tempo' },
  'modal.max':       { ru: 'Макс.',              en: 'Max',          de: 'Max.' },
  'modal.tripName':  { ru: 'Имя поездки',        en: 'Trip name',    de: 'Fahrtname' },
  'modal.finish':    { ru: 'Завершить',          en: 'Finish',       de: 'Beenden' },
  'modal.newTarget': { ru: 'Новая цель',         en: 'New target',   de: 'Neues Ziel' },
  'modal.goHome':    { ru: '↩ Вернуться к старту', en: '↩ Return to start', de: '↩ Zurück zum Start' },
  'modal.continue':  { ru: 'Продолжить поездку', en: 'Continue ride', de: 'Fahrt fortsetzen' },

  // ── Выбор цели (PickScreen) ───────────────────────────
  'pick.search':    { ru: 'Введите цель',     en: 'Enter target',  de: 'Ziel eingeben' },
  'pick.targetSet': { ru: 'Цель выбрана',     en: 'Target set',    de: 'Ziel gewählt' },
  'pick.tapMap':    { ru: 'Тапните по карте', en: 'TAP THE MAP',   de: 'Auf Karte tippen' },
  'pick.saved':     { ru: 'Сохранённое',      en: 'Saved',         de: 'Gespeichert' },
  'pick.targets':   { ru: 'Цели',             en: 'Targets',       de: 'Ziele' },
  'pick.trips':     { ru: 'Поездки',          en: 'Trips',         de: 'Fahrten' },
  'pick.continue':  { ru: 'Продолжить',       en: 'Continue',      de: 'Fortsetzen' },
  'pick.log':       { ru: 'Лог',              en: 'Log',           de: 'Log' },
  'pick.gpxTitle':  { ru: 'GPX-трек',         en: 'GPX track',     de: 'GPX-Track' },
  'pick.start':     { ru: 'Старт →',          en: 'Start →',       de: 'Start →' },
  'pick.mapPoint':  { ru: 'Точка на карте',   en: 'Map point',     de: 'Punkt auf der Karte' },

  // ── Кэш (CacheScreen) ─────────────────────────────────
  'cache.tilesCached': { ru: 'Тайлы в кэше',            en: 'Tiles cached',   de: 'Kacheln im Cache' },
  'cache.area':        { ru: 'Область кэширования',     en: 'Caching area',   de: 'Cache-Bereich' },
  'cache.tooBig':      { ru: 'Область слишком большая', en: 'Area too large', de: 'Bereich zu groß' },
  'cache.tooBigBtn':   { ru: 'Слишком большая область', en: 'Area too large', de: 'Bereich zu groß' },
  'cache.tiles':       { ru: 'тайлов',                 en: 'tiles',          de: 'Kacheln' },
  'cache.skip':        { ru: 'Пропустить',             en: 'Skip',           de: 'Überspringen' },
  'cache.save':        { ru: 'Сохранить область',      en: 'Save area',      de: 'Bereich speichern' },
  'cache.done':        { ru: '✓ Готово',               en: '✓ Done',         de: '✓ Fertig' },

  // ── Слои карты ────────────────────────────────────────
  'layer.std':  { ru: 'Карта',   en: 'Map',       de: 'Karte' },
  'layer.sat':  { ru: 'Спутник', en: 'Satellite', de: 'Satellit' },
  'layer.topo': { ru: 'Топо',    en: 'Topo',      de: 'Topo' },
  'layer.tour': { ru: 'Турист',  en: 'Touring',   de: 'Touren' },

  // ── Разное (пропуски i18n-свипа) ──────────────────────
  'trip.name':      { ru: 'Поездка от',  en: 'Ride',   de: 'Fahrt' },
  'cache.go':       { ru: 'Поехали →',   en: "Let's go →", de: "Los geht's →" },
  'pick.point':     { ru: 'Точка',       en: 'Point',  de: 'Punkt' },
  'pick.pointName': { ru: 'Название точки:', en: 'Point name:', de: 'Name des Punkts:' },
  'pick.noLog':     { ru: 'Лог для этой поездки недоступен (записана до обновления).', en: 'No log for this trip (recorded before the update).', de: 'Kein Log für diese Fahrt (vor dem Update aufgezeichnet).' },
  'target.start':   { ru: 'Старт',       en: 'Start',  de: 'Start' },
  'media.toTarget': { ru: 'к цели',      en: 'to target', de: 'zum Ziel' },
  'install.ios':    { ru: 'Поделиться → На экран Домой', en: 'Share → Add to Home Screen', de: 'Teilen → Zum Home-Bildschirm' },
  'install.open':   { ru: 'Откроется как приложение', en: 'Opens as an app', de: 'Öffnet sich als App' },
  'install.title':  { ru: 'Установить Vector', en: 'Install Vector', de: 'Vector installieren' },
  'install.btn':    { ru: 'Установить',        en: 'Install',        de: 'Installieren' },
  'install.later':  { ru: 'Позже',             en: 'Later',          de: 'Später' },

  // ── Модалка «Что нового» ──────────────────────────────
  'whatsNew.title': { ru: '✨ Что нового', en: "✨ What's new", de: '✨ Neu' },
  'whatsNew.gotIt': { ru: 'Понятно',      en: 'Got it',       de: 'Verstanden' },

  // ── Баннеры разрешений (RideScreen) ───────────────────
  'perm.compass.title': { ru: 'Разрешить компас', en: 'Enable compass', de: 'Kompass erlauben' },
  'perm.compass.body':  { ru: 'Без него «по часам» считается только при движении.', en: 'Without it, the clock bearing updates only while moving.', de: 'Ohne ihn wird die Uhr-Richtung nur in Bewegung berechnet.' },
  'perm.battery.title': { ru: '⚡ Работа в фоне', en: '⚡ Background mode', de: '⚡ Hintergrundbetrieb' },
  'perm.precise.title': { ru: '📍 Нужна точная геолокация', en: '📍 Precise location needed', de: '📍 Genauer Standort nötig' },
  'perm.precise.body':  { ru: 'С приблизительной геолокацией навигатор не видит, куда вы едете. Включите «Точное местоположение» в настройках приложения — GPS подхватится сам.', en: 'With approximate location the navigator can’t tell where you are heading. Turn on “Use precise location” in the app settings — GPS will pick up by itself.', de: 'Mit ungefährem Standort weiß der Navigator nicht, wohin Sie fahren. Aktivieren Sie „Genauen Standort verwenden“ in den App-Einstellungen — GPS startet dann von selbst.' },
  'perm.location.title': { ru: '📍 Нужен доступ к геолокации', en: '📍 Location access needed', de: '📍 Standortzugriff nötig' },
  'perm.location.body':  { ru: 'Без геолокации навигатор не видит, куда вы едете. Разрешите доступ к местоположению — точному — в настройках приложения. GPS подхватится сам.', en: 'Without location the navigator can’t tell where you are heading. Allow location access — precise — in the app settings. GPS will pick up by itself.', de: 'Ohne Standort weiß der Navigator nicht, wohin Sie fahren. Erlauben Sie den Standortzugriff — genau — in den App-Einstellungen. GPS startet dann von selbst.' },
  'perm.openSettings':  { ru: 'Открыть настройки', en: 'Open settings', de: 'Einstellungen öffnen' },
  'perm.battery.body':  { ru: 'Чтобы голос и трек не прерывались при выключенном экране — разрешите работу без ограничений батареи.', en: 'To keep voice and tracking alive with the screen off, allow running without battery restrictions.', de: 'Damit Stimme und Track bei ausgeschaltetem Display weiterlaufen, Betrieb ohne Akku-Einschränkung erlauben.' },
  'perm.allow':         { ru: 'Разрешить', en: 'Allow', de: 'Erlauben' },
  'perm.hide':          { ru: 'скрыть',    en: 'hide',  de: 'ausblenden' },

  // ── Покупка полной версии ─────────────────────────────
  'paywall.ridesUsed': {
    ru: 'ПОЕЗДОК ПРОЙДЕНО: {n}',
    en: 'RIDES COMPLETED: {n}',
    de: 'FAHRTEN ABSOLVIERT: {n}',
  },
  'paywall.title': {
    ru: 'Разблокируйте полную версию',
    en: 'Unlock the full version',
    de: 'Vollversion freischalten',
  },
  'paywall.body': {
    ru: 'Бесплатные поездки закончились. Полная версия снимает ограничение навсегда — тот же Vector, без рекламы, без подписки и без аккаунтов.',
    en: 'Your free rides are used up. The full version lifts the limit for good — the same Vector, with no ads, no subscription and no accounts.',
    de: 'Deine kostenlosen Fahrten sind aufgebraucht. Die Vollversion hebt das Limit dauerhaft auf — derselbe Vector, ohne Werbung, ohne Abo, ohne Konten.',
  },
  'paywall.buy':   { ru: 'Купить полную версию', en: 'Buy the full version', de: 'Vollversion kaufen' },
  'paywall.later': { ru: 'Позже — ещё {n} поездки', en: 'Later — {n} more rides', de: 'Später — {n} weitere Fahrten' },
  'paywall.working': { ru: 'Google Play…', en: 'Google Play…', de: 'Google Play…' },
  'paywall.restore': { ru: 'Уже покупали? Восстановить', en: 'Already bought? Restore', de: 'Schon gekauft? Wiederherstellen' },
  'paywall.noPurchase': {
    ru: 'Покупка на этом аккаунте Google не найдена.',
    en: 'No purchase found on this Google account.',
    de: 'Auf diesem Google-Konto wurde kein Kauf gefunden.',
  },
  'paywall.oneTime': {
    ru: 'Разовая покупка. Восстанавливается при переустановке.',
    en: 'One-time purchase. Restored when you reinstall.',
    de: 'Einmalkauf. Wird bei Neuinstallation wiederhergestellt.',
  },
  'paywall.webOnly': {
    ru: 'Покупка доступна только в приложении из Google Play.',
    en: 'Purchases are only available in the app from Google Play.',
    de: 'Käufe sind nur in der App aus Google Play möglich.',
  },

  // ── Статус версии в настройках ────────────────────────
  'full.title':  { ru: 'Полная версия', en: 'Full version', de: 'Vollversion' },
  'full.active': { ru: 'Активна — поездки без ограничений', en: 'Active — unlimited rides', de: 'Aktiv — unbegrenzte Fahrten' },
  'full.free':   { ru: 'Бесплатная версия', en: 'Free version', de: 'Kostenlose Version' },
  'full.left':   { ru: 'Осталось поездок: {n} из {m}', en: 'Rides left: {n} of {m}', de: 'Verbleibende Fahrten: {n} von {m}' },
  'full.unlimitedHere': {
    ru: 'В браузере поездки не ограничены',
    en: 'Rides are unlimited in the browser',
    de: 'Im Browser sind Fahrten unbegrenzt',
  },

  // ── Обновление PWA ────────────────────────────────────
  'update.available': { ru: 'Доступно обновление', en: 'Update available', de: 'Update verfügbar' },
  'update.ready':   { ru: 'Обновление готово', en: 'Update ready', de: 'Update bereit' },
  'update.restart': { ru: 'Перезапустить',     en: 'Restart',      de: 'Neu starten' },
  'update.apply':     { ru: 'ОБНОВИТЬ',            en: 'UPDATE',           de: 'AKTUALISIEREN' },
  'update.dismiss':   { ru: 'Скрыть',               en: 'Dismiss',          de: 'Ausblenden' },

  // ── Ошибки покупки ───────────────────────────────────
  // Нативный плагин отдаёт код, а не фразу: его собственный текст уходит
  // в лог и остаётся техническим. На экран человеку идёт вот это.
  'billing.err.unavailable': {
    ru: 'Google Play недоступен. Проверьте, что Play Маркет установлен и обновлён.',
    en: 'Google Play is unavailable. Check that the Play Store is installed and up to date.',
    de: 'Google Play ist nicht verfügbar. Prüfen Sie, ob der Play Store installiert und aktuell ist.',
  },
  'billing.err.product': {
    ru: 'Товар сейчас недоступен в вашей стране. Попробуйте позже.',
    en: 'The product is not available in your country right now. Please try later.',
    de: 'Das Produkt ist in Ihrem Land derzeit nicht verfügbar. Bitte später versuchen.',
  },
  'billing.err.query': {
    ru: 'Не удалось проверить покупки. Проверьте соединение.',
    en: 'Could not check purchases. Check your connection.',
    de: 'Käufe konnten nicht geprüft werden. Prüfen Sie Ihre Verbindung.',
  },
  'billing.err.generic': {
    ru: 'Не получилось. Попробуйте ещё раз.',
    en: 'That did not work. Please try again.',
    de: 'Das hat nicht geklappt. Bitte erneut versuchen.',
  },

  // ── Журнал ────────────────────────────────────────────
  'pick.downloadLog': { ru: 'скачать лог поездки', en: 'download ride log', de: 'Fahrt-Log herunterladen' },

  // ── Сохранённое: пустые состояния и кнопка ────────────
  'pick.emptyTargets': { ru: 'Поставьте цель и нажмите ★', en: 'Pick a target, then tap ★', de: 'Ziel wählen und ★ tippen' },
  'pick.saveCurrent':  { ru: '+ Сохранить текущую цель',   en: '+ Save current target',    de: '+ Aktuelles Ziel speichern' },
  'pick.emptyTrips':   { ru: 'Поездок ещё нет',            en: 'No rides yet',             de: 'Noch keine Fahrten' },

  // ── Экран кэша ────────────────────────────────────────
  'cache.pinchHint': { ru: 'расширить / сжать охват', en: 'widen / shrink the area', de: 'Bereich größer / kleiner' },
  'cache.cancel':    { ru: 'Отмена',                  en: 'Cancel',                  de: 'Abbrechen' },
};

// Текущий язык UI. Ставится из App (setUiLang) в теле рендера — ДО рендера
// детей (App — корень), поэтому t() без параметра всегда отдаёт актуальный
// язык, и под-компоненты (re-render вместе с родителем) подхватывают смену.
let _lang: UiLang = 'ru';

/** Установить текущий язык интерфейса. Вызывать из App на каждом рендере. */
export function setUiLang(lang: UiLang): void { _lang = lang; }

/** Текущий язык — нужен там, где локаль даты берётся вне React (rideSession). */
export function uiLang(): UiLang { return _lang; }

/** Перевод UI-строки по ключу. Нет ключа → сам ключ (без краша). */
export function t(key: string): string {
  const e = T[key];
  if (!e) return key;
  return e[_lang];
}
