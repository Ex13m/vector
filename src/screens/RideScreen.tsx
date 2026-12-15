// 03 Ride — главный экран. Дизайн (Screens Explainer):
// • full-bleed карта, поверх всё с blur
// • LIVE-бейдж сверху (зелёный) / «GPS LOST» (красный) при потере фикса
// • Слой слева сверху, мини-циферблат справа сверху (стрелка на цель)
// • Зелёный пунктирный трек (фактический путь) + оранжевый пунктир «вы → цель»
// • Маркер «вы» — двухрежимная ромб-стрелка: в движении — по вектору двух
//   последних точек, на стоянке — по магнитометру
// • HUD: TO TARGET · AT O'CLOCK (часы:минуты) · ETA
// • Тулбар 4 кнопки: Pause · Voice · Mute · Stop
// • Back → модалка «Продолжить или Завершить?» через pushState + popstate
// • Фоновый голос: тихий AudioContext + Media Session, чтоб экран мог быть погашен
// • Pause останавливает запись трека (а не только голос)

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import maplibregl, { Map as MlMap, Marker } from 'maplibre-gl';
import { styleFor } from '../lib/mapStyles';
import {
  bearingTo,
  distanceM,
  fmtDist,
  fmtSpeed,
  fmtTime,
  relativeToClock,
  relativeToClockHM,
  setLastKnownPos,
  type LatLng,
} from '../lib/geo';
import { startHeading, smoothedBearingFromTrail, needsIosPermission, requestIosPermission, getLastHeading } from '../lib/orientation';
import {
  type RidePhase,
  type TransitionSignal,
  createInitialState,
  tickMachine,
  forceRiding,
  forceLongStop,
} from '../lib/rideStateMachine';
import { speak, buildPhrase, stopSpeaking } from '../lib/voice';
import { dlog, getDiagTextSince } from '../lib/diag';
import { saveTrip, saveTripLog, renameTrip, type Trip, type TrailPoint } from '../lib/storage';
import { saveRideSession, clearRideSession, seedRidden, type RideSession } from '../lib/rideSession';
import { startWakeAudio, stopWakeAudio, resumeWakeAudio, setupMediaSession, isWakeAudioPlaying } from '../lib/wakeAudio';
import { watchPosition as gpsWatch, openAppSettings, GEO_ERR_NO_PRECISE } from '../lib/geolocation';
import { t } from '../lib/i18n';
import { countFinishedRide, markArrivedRide, clearArrivedRide } from '../lib/rideQuota';
import { isBatteryExempt, requestBatteryExempt } from '../lib/battery';
import { haptic, chimeOnTarget } from '../lib/feedback';
import type { Settings } from '../App';
import { C, F_DISP, F_MONO } from '../theme';
import MiniDial from '../components/MiniDial';
import BigDial from '../components/BigDial';

type Props = {
  settings: Settings;
  target: LatLng;
  targetName: string | null;
  reverse: boolean;
  resumeTrail: TrailPoint[] | null;
  /** Восстановленная сессия (после убийства вкладки ОС) */
  savedSession: RideSession | null;
  onSettings: () => void;
  onSettingsChange: (patch: Partial<Settings>) => void;
  onJournal: () => void;
  /** Continuation: «Новая цель» — передаёт трек + статистику + id/имя поездки */
  onContinuePick: (trail: TrailPoint[], riddenM: number, elapsedSec: number, speedMax: number, waypoints: LatLng[], tripId: string | null, tripName: string) => void;
  /** Continuation: «Вернуться к старту» — цель = trail[0], через Cache → PRE_RIDE */
  onContinueHome: (trail: TrailPoint[], riddenM: number, elapsedSec: number, speedMax: number, waypoints: LatLng[], tripId: string | null, tripName: string) => void;
  /** Накопленная дистанция из предыдущего сегмента (continuation) */
  contRiddenM: number;
  /** Накопленное время из предыдущего сегмента (continuation) */
  contElapsedSec: number;
  /** Макс скорость из предыдущего сегмента (continuation) */
  contSpeedMax: number;
  /** Маркеры точек смены маршрута из предыдущих сегментов */
  contWaypoints: LatLng[];
  /** id/имя поездки при продолжении — чтобы дописывать в ТУ ЖЕ запись, не плодить вторую */
  continuationTripId?: string | null;
  continuationTripName?: string | null;
};

const ARRIVED_M = 30;
const NEAR_M = 500;
const GPS_LOST_MS = 10_000;

export default function RideScreen({
  settings,
  target,
  targetName,
  reverse,
  resumeTrail,
  savedSession,
  onSettings,
  onSettingsChange,
  onJournal,
  onContinuePick,
  onContinueHome,
  contRiddenM,
  contElapsedSec,
  contSpeedMax,
  contWaypoints,
  continuationTripId = null,
  continuationTripName = null,
}: Props) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const mapRef = useRef<MlMap | null>(null);
  const meMarkerRef = useRef<Marker | null>(null);
  const targetMarkerRef = useRef<Marker | null>(null);

  const [me, setMe] = useState<LatLng | null>(null);
  // ── Trail: ref вместо state. GPS пишет сюда напрямую, не вызывая re-render
  // всего RideScreen (1600 строк). Производные (bearing, speed) вычисляются
  // в GPS-callback и пишутся в отдельные лёгкие state.
  const trailRef = useRef<TrailPoint[]>(
    savedSession?.trail ?? (resumeTrail ? resumeTrail.slice() : []),
  );
  const [trailBearing, setTrailBearing] = useState<number | null>(null);
  const [liveSpeedMps, setLiveSpeedMps] = useState(0);
  const showTrailRef = useRef(settings.showTrail);
  const [heading, setHeading] = useState(() => getLastHeading() ?? 0);
  const [mapZoom, setMapZoom] = useState(14);
  // autoFollow=true: карта следует за GPS + bearing вращается по courseHeading.
  // Отключается при ручных жестах (pan/rotate), включается кнопкой центровки.
  const [autoFollow, setAutoFollow] = useState(true);
  // lockView=true: ПОЛНАЯ блокировка — все кнопки UI и все жесты карты
  // (pan/rotate/zoom) заблокированы, работает только наведение на цель со
  // стандартным масштабом. По умолчанию включён (телефон в кармане). Разблок —
  // тапом по кнопке-замку (она остаётся доступна поверх блокировки).
  const [lockView, setLockView] = useState(true);
  const [time, setTime] = useState(savedSession?.elapsedSec ?? contElapsedSec);
  const [silenced, setSilenced] = useState(false);
  // Рефы для фоновой озвучки из GPS-колбэка (setInterval троттлится при
  // выключенном экране, а GPS-колбэк из натива — нет).
  const silencedRef = useRef(false);
  useEffect(() => { silencedRef.current = silenced; }, [silenced]);
  const intervalSecRef = useRef(settings.intervalSec);
  useEffect(() => { intervalSecRef.current = settings.intervalSec; }, [settings.intervalSec]);
  const [chromeVisible, setChromeVisible] = useState(true);
  const [arrived, setArrived] = useState(false);
  const [tripName, setTripName] = useState(savedSession?.tripName ?? continuationTripName ?? '');
  // Зеркало имени в ref — persistTrip перезаписывает ту же поездку (продолжение
  // после «мягкого» прибытия), сохраняя имя/переименование между вызовами.
  const tripNameRef = useRef('');
  tripNameRef.current = tripName;
  const [peek, setPeek] = useState(false);
  const [needPerm, setNeedPerm] = useState(false);
  // Счётчик пересоздания подписки на компас (после выдачи iOS-разрешения).
  const [headingEpoch, setHeadingEpoch] = useState(0);
  const [gpsLost, setGpsLost] = useState(true);
  // Нет точной геолокации — GPS в поездке не стартует. Вместо голого
  // «GPS LOST» объясняем почему и даём кнопку в настройки.
  // 'coarse' — есть только приблизительная, 'none' — геолокации нет вовсе.
  const [needPrecise, setNeedPrecise] = useState<false | 'coarse' | 'none'>(false);
  const [preciseBannerDismissed, setPreciseBannerDismissed] = useState(false);
  const [showQuitModal, setShowQuitModal] = useState(false);
  // batteryExempt: исключено ли приложение из Doze. null = ещё не проверяли.
  // false → показываем баннер с кнопкой (фоновый GPS может замерзать).
  const [batteryExempt, setBatteryExempt] = useState<boolean | null>(null);
  const [batteryBannerDismissed, setBatteryBannerDismissed] = useState(false);
  // Гонка после системного диалога батареи: пока он открыт — onVis-перепроверка
  // молчит; после согласия 5с игнорируем поздний устаревший «не исключено».
  const battReqRef = useRef(false);
  const battGraceRef = useRef(0);
  // Пока открыт системный диалог Doze — прячем баннер сразу (вернётся, если отменили).
  const [batteryRequesting, setBatteryRequesting] = useState(false);
  // mapKey меняется каждый раз когда карта создаётся заново (StrictMode remount).
  // Нужен чтобы useEffect([me, target]) принудительно перезапустился после remount.
  const [mapKey, setMapKey] = useState(0);
  const [layerOpen, setLayerOpen] = useState(false);
  // compassFired: true с первого события компаса.
  // Пока false — стрелка показывает абсолютный bearing к цели (видна сразу),
  // после — переключается на компасный режим «наведения».
  const [compassFired, setCompassFired] = useState(false);

  // ── Ride state machine (PRE_RIDE / RIDING / SHORT_STOP / LONG_STOP)
  const [ridePhase, setRidePhase] = useState<RidePhase>(savedSession?.ridePhase ?? 'PRE_RIDE');
  // manualPause: ручная пауза (кнопка PAUSE) → голос молчит, экран наведения.
  // Авто-LONG_STOP (3 мин стоянки) НЕ ставит manualPause → маяк продолжает
  // вести голосом. Это решает «вырубается каждые 3 минуты».
  const [manualPause, setManualPause] = useState(
    () => savedSession?.ridePhase === 'LONG_STOP' && !!savedSession.machineState?.manualStop,
  );
  const machineRef = useRef(savedSession?.machineState ?? createInitialState(null));
  const lastRidingBearingRef = useRef(0);
  const resumeVoiceTimerRef = useRef<number | null>(null);
  // Ref-обёртка для handleTransitionSignal чтобы GPS-callback не зависел от state
  const transitionHandlerRef = useRef<(sig: TransitionSignal) => void>(() => {});

  const startedAtRef = useRef<number>(savedSession?.startedAt ?? Date.now());
  const speedMaxRef = useRef(savedSession?.speedMaxMps ?? contSpeedMax);
  const lastVoiceRef = useRef(0);
  const lastGpsAtRef = useRef(0);
  const lastSessionSaveRef = useRef(0);
  // ── Incremental ridden accumulator: считаем дельту в GPS-callback вместо
  // прохода по всему trail на каждый re-render (O(n) → O(1) per fix).
  const riddenRef = useRef<number>(0);
  const lastTrailPointRef = useRef<TrailPoint | null>(null);
  // Один раз инициализируем из сохранённого трека (при восстановлении сессии).
  if (riddenRef.current === 0 && lastTrailPointRef.current === null) {
    const initial = savedSession?.trail ?? resumeTrail ?? [];
    // Сеять дистанцию ОДИН раз: перенесённый итог (contRiddenM) ИЛИ сумма
    // трека, не оба — иначе расстояние удваивается на каждом продолжении.
    const seed = seedRidden(initial, contRiddenM);
    riddenRef.current = seed.ridden;
    lastTrailPointRef.current = seed.lastPoint;
  }
  const [riddenM, setRiddenM] = useState<number>(() => riddenRef.current);
  const longPressTimer = useRef<number | null>(null);
  const lastClockRef = useRef<number | null>(null);
  // При продолжении наследуем id исходной поездки → persistTrip перезапишет
  // ту же запись (один растущий трек), а не создаст вторую.
  // id записи в журнале переживает убийство процесса: без него восстановленная
  // поездка чеканила ВТОРОЙ id — в журнале появлялся дубль того же маршрута, а
  // счётчик списывал вторую бесплатную поездку за одну физическую.
  const savedTripIdRef = useRef<string | null>(savedSession?.tripId ?? continuationTripId);
  const frozenEtaRef = useRef<number | null>(null);

  const arrivedRef = useRef(false);
  useEffect(() => {
    arrivedRef.current = arrived;
  }, [arrived]);

  // ── Round-trip guard: если старт рядом с целью (<50 м), подавляем arrival
  // пока не отъедем. Без этого GPS-джиттер мгновенно триггерит «приехали».
  const startedAtTargetRef = useRef<boolean | null>(null); // null = ещё не инициализирован

  // ── GPS prediction refs: скорость и bearing для интерполяции камеры между фиксами.
  const predSpeedRef = useRef(0);        // м/с
  const predBearingRef = useRef(0);      // градусы — курс движения
  const lastGpsTimeRef = useRef(0);      // timestamp последнего фикса (для dt)

  // ── Refs для 60Hz alignment-haptic в rawHandler (в обход React).
  // Haptic наведения должен срабатывать точно в момент визуального совмещения
  // с целью — на полной частоте компаса (~60 Hz), а не на 16 Hz React-state.
  // Иначе при умеренном вращении (>45°/с) зона ±2° проскальзывает мимо
  // дискретных 16 Hz семплов и haptic не срабатывает, хотя карта показывает
  // совмещение.
  const bearingToTargetRef = useRef(0);
  const meAvailableRef = useRef(false);
  const rawAlignedRef = useRef(false);
  const hapticsRef = useRef(settings.haptics);
  useEffect(() => { hapticsRef.current = settings.haptics; }, [settings.haptics]);

  // ── Фоновый аудио + Media Session, чтобы голос не глох с погашенным экраном (PWA).
  // На native Android фоновую работу обеспечивает @capgo/background-geolocation —
  // его встроенный foreground service держит процесс живым с выключенным экраном.
  useEffect(() => {
    startWakeAudio();
    setupMediaSession(`Vector · ${t('media.toTarget')}`);
    return () => stopWakeAudio();
  }, []);

  // ── PRE_RIDE voice hint: озвучиваем один раз при маунте.
  const preRideHintSpoken = useRef(false);
  useEffect(() => {
    if (preRideHintSpoken.current || silenced) return;
    if (ridePhase !== 'PRE_RIDE') return;
    preRideHintSpoken.current = true;
    const phrase =
      settings.lang === 'ru' ? 'Двигайтесь к цели — навигация начнётся автоматически' :
      settings.lang === 'de' ? 'Fahren Sie zum Ziel — die Navigation startet automatisch' :
      'Move towards your target — navigation will start automatically';
    // Небольшая задержка чтобы не столкнуться с инициализацией аудио.
    const t = setTimeout(() => speak(phrase, settings.lang, settings.voiceURI, { priority: true }), 800);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ridePhase]);

  // ── Screen Wake Lock: не даём экрану гаснуть пока идёт поездка.
  // API поддерживается Chrome 84+, Safari 16.4+, Edge 84+.
  // Lock автоматически отпускается при скрытии вкладки — перезапрашиваем
  // при visibilitychange. Во время паузы отпускаем чтобы экран мог погаснуть.
  // keepAwake — единственная зависимость эффекта: он НЕ пересоздаётся на
  // частых RIDING↔SHORT_STOP (иначе wake-lock дёргался бы release/request в
  // цикле). Держим экран в активных фазах; в LONG_STOP (пауза) и после
  // прибытия — отпускаем, экран может гаснуть.
  const keepAwake = !arrived && ridePhase !== 'LONG_STOP';
  useEffect(() => {
    if (!('wakeLock' in navigator) || !keepAwake) return;
    let lock: WakeLockSentinel | null = null;
    let released = false;

    const requestLock = async () => {
      if (released) return;
      try {
        lock = await navigator.wakeLock.request('screen');
        lock.addEventListener('release', () => { lock = null; });
      } catch {
        // не поддерживается / отклонено / low battery
      }
    };

    requestLock();

    const onVis = () => {
      if (document.visibilityState === 'visible') requestLock();
    };
    document.addEventListener('visibilitychange', onVis);

    return () => {
      released = true;
      document.removeEventListener('visibilitychange', onVis);
      lock?.release();
    };
  }, [keepAwake]);

  // ── Battery optimization (Doze) — умный баннер вместо авто-диалога.
  // Без исключения из Doze Android замораживает весь процесс при выключенном
  // экране — foreground GPS-сервис умирает на 5+ минут (в диагностике dt=316s:
  // голос и трек замирали, потом «догоняли» пачкой). Проверяем статус при входе
  // и при возврате на экран (visibilitychange — после системного диалога). Если
  // не исключено — рендерим баннер с кнопкой «Разрешить» (см. JSX ниже).
  useEffect(() => {
    let cancelled = false;
    const check = () => {
      void isBatteryExempt().then((ok) => {
        if (cancelled) return;
        if (battReqRef.current) return;                        // системный диалог ещё открыт
        if (!ok && Date.now() < battGraceRef.current) return;  // поздний устаревший «false»
        setBatteryExempt(ok);
      });
    };
    check();
    const onVis = () => { if (document.visibilityState === 'visible') check(); };
    document.addEventListener('visibilitychange', onVis);
    return () => {
      cancelled = true;
      document.removeEventListener('visibilitychange', onVis);
    };
  }, []);

  // Нажатие кнопки баннера: системный диалог исключения из Doze. Баннер прячем
  // СРАЗУ (batteryRequesting) — как только открывается системный диалог. Нативный
  // плагин резолвится ПОСЛЕ его закрытия реальным статусом (startActivityForResult):
  // разрешение выдано → баннер остаётся скрытым; отменили → возвращается.
  // onVis (выше) остаётся запасной перепроверкой.
  const onRequestBattery = useCallback(() => {
    haptic('medium', settings.haptics);
    battReqRef.current = true;
    setBatteryRequesting(true);
    void requestBatteryExempt().then((ok) => {
      battReqRef.current = false;
      // Grace-период: сразу после согласия Android может ещё отдавать
      // устаревший статус (гонка с onVis-перепроверкой) — 5с не верим «false»,
      // иначе баннер мигает обратно и его приходится закрывать второй раз.
      if (ok) battGraceRef.current = Date.now() + 5000;
      setBatteryExempt(ok);
      setBatteryRequesting(false);
    });
  }, [settings.haptics]);

  // ── GPS: одиночная подписка. State machine тикается на каждом фиксе.
  // Трек пишется только в RIDING / SHORT_STOP. Pause — отдельный оверрайд.
  //
  // Gap detection: если между фиксами >SLEEP_GAP_MS — экран был выключен,
  // GPS остановлен, реального простоя не было. Сбрасываем slowSince и
  // phaseEnteredAt чтобы state machine не прыгнул в SHORT_STOP/LONG_STOP.
  const SLEEP_GAP_MS = 15_000;
  useEffect(() => {
    const handle = gpsWatch(
      (pos) => {
        const prevGpsAt = lastGpsAtRef.current;
        const now = Date.now();
        lastGpsAtRef.current = now;
        setGpsLost(false);
        // Приблизительная позиция приходит с точностью в километры; точный
        // фикс — значит, точную геолокацию дали, подсказка больше не нужна.
        if (pos.coords.accuracy <= 200) setNeedPrecise(false);

        // ── Accuracy guard (PRE_RIDE / LONG_STOP): в помещении GPS прыгает,
        // accuracy 50–200м. Без фильтра state machine видит ложное «уехал» и
        // переводит в RIDING.
        const accuracy = pos.coords.accuracy ?? 999;
        const ph = machineRef.current.phase;
        const poorFix = (ph === 'LONG_STOP' || ph === 'PRE_RIDE') && accuracy > 30;
        const _dt = prevGpsAt > 0 ? ((now - prevGpsAt) / 1000).toFixed(1) : '?';
        if (poorFix) {
          dlog('GPS', `poor keepMe acc=${Math.round(accuracy)} ph=${ph} dt=${_dt}s`);
          // Грубый фикс в LONG_STOP/PRE_RIDE: НЕ кормим state machine / трек —
          // джиттер дал бы ложный «уехал» → RIDING. НО позицию обновляем ВСЕГДА.
          // Раньше грубые фиксы (после первого) полностью отбрасывались: стоя на
          // месте телефон часто даёт accuracy 30–50м → me/часы/дистанция
          // «замерзали», и в LONG_STOP это выглядело как «GPS выключился» —
          // наведение на цель не работало. Теперь часы/дистанция/наведение
          // остаются живыми (лёгкий джиттер прицела лучше мёртвого экрана).
          const p0 = { lat: pos.coords.latitude, lng: pos.coords.longitude };
          setMe(p0);
          setLastKnownPos(p0);
          // В LONG_STOP штатную каденцию НЕ озвучиваем (длинная стоянка —
          // тишина). me/часы/дистанция обновляются выше → наведение живо.
          return;
        }

        const p: TrailPoint = { lat: pos.coords.latitude, lng: pos.coords.longitude, t: now };
        setMe({ lat: p.lat, lng: p.lng });
        setLastKnownPos(p);
        const rawSpeed = pos.coords.speed ?? 0;
        if (rawSpeed > speedMaxRef.current) speedMaxRef.current = rawSpeed;
        dlog('GPS', `dt=${_dt}s acc=${Math.round(accuracy)} spd=${rawSpeed.toFixed(1)} ph=${ph}`);

        // ── Gap detection: экран был выключен → сброс таймеров state machine
        const gapMs = prevGpsAt > 0 ? now - prevGpsAt : 0;
        const isSleepGap = gapMs > SLEEP_GAP_MS;
        if (isSleepGap) {
          const m = machineRef.current;
          machineRef.current = {
            ...m,
            slowSince: null,            // не считать паузу остановкой
            phaseEnteredAt: now,         // сбросить таймер SHORT→LONG
            fastFixCount: 0,
            resumeFixCount: 0,
          };
        }

        // ── Tick state machine
        const machine = machineRef.current;
        // Установить якорь при первом фиксе
        if (!machine.anchorPoint) {
          machine.anchorPoint = { lat: p.lat, lng: p.lng };
        }
        const anchor = machine.anchorPoint;
        const distFromAnchor = anchor ? distanceM(anchor, p) : 0;
        const { nextState, signal } = tickMachine(machine, {
          pos: p, speedMps: rawSpeed, timestamp: now, distFromAnchor,
        });
        machineRef.current = nextState;
        if (nextState.phase !== machine.phase) {
          dlog('PHASE', `${machine.phase} -> ${nextState.phase}`);
          setRidePhase(nextState.phase);
          setManualPause(nextState.phase === 'LONG_STOP' && nextState.manualStop);
        }
        if (signal) transitionHandlerRef.current(signal);

        // ── Фоновая озвучка (КРИТИЧНО для работы с выключенным экраном).
        // setInterval троттлится когда экран погашен, но GPS-колбэк из
        // натива продолжает работать → дублируем голосовой триггер тут.
        // Работает в RIDING и SHORT_STOP. В LONG_STOP (длинная стоянка) и
        // PRE_RIDE молчим; возобновление из LONG_STOP объявит сигнал перехода.
        const phase = nextState.phase;
        if (phase !== 'PRE_RIDE' && phase !== 'LONG_STOP') {
          if (!silencedRef.current && !arrivedRef.current && intervalSecRef.current > 0) {
            const sinceVoice = Date.now() - lastVoiceRef.current;
            if (sinceVoice >= intervalSecRef.current * 1000) {
              dlog('VOICE', `gps-dup sinceVoice=${(sinceVoice / 1000).toFixed(0)}s`);
              lastVoiceRef.current = Date.now();
              speakRef.current();
            }
          }
        }

        // ── Запись трека: только RIDING и SHORT_STOP.
        // В LONG_STOP (любой) и PRE_RIDE — трек не пишем.
        if (phase === 'PRE_RIDE' || phase === 'LONG_STOP') return;

        // Дедупликация и accumulator ridden вне setTrail callback —
        // иначе StrictMode (двойной вызов) удвоит дельту.
        const lastPt = lastTrailPointRef.current;
        const minDist = phase === 'SHORT_STOP' ? 5 : 2;
        if (lastPt) {
          const d = distanceM(lastPt, p);
          if (d < minDist) return; // слишком близко — не добавляем
          if (d > 1 && d < 300) {
            riddenRef.current += d;
            setRiddenM(riddenRef.current);
          }
        }
        lastTrailPointRef.current = p;
        const t = trailRef.current;
        t.push(p);

        // Производные: bearing и speed — лёгкие state, re-render только HUD.
        const tb = smoothedBearingFromTrail(t, 15);
        setTrailBearing(tb);
        if (t.length >= 2) {
          const a = t[t.length - 2], b = t[t.length - 1];
          const dt = (b.t - a.t) / 1000;
          const spd = (dt >= 0.5 && dt <= 30) ? Math.min(40, distanceM(a, b) / dt) : 0;
          setLiveSpeedMps(spd);
          if (spd > speedMaxRef.current) speedMaxRef.current = spd;
          // GPS prediction refs — для интерполяции камеры/маркера между фиксами.
          predSpeedRef.current = spd;
          if (tb !== null) predBearingRef.current = tb;
          lastGpsTimeRef.current = performance.now();
        }

        // Обновляем trail на карте напрямую (без React re-render).
        if (showTrailRef.current) {
          const src = mapRef.current?.getSource('trail') as maplibregl.GeoJSONSource | undefined;
          if (src) {
            trailCoordsRef.current.push([p.lng, p.lat]);
            src.setData({
              type: 'Feature',
              geometry: { type: 'LineString', coordinates: trailCoordsRef.current },
              properties: {},
            });
          }
        }

        // ── Фоновое сохранение сессии (для резюма после краша/выхода).
        // setInterval троттлится при выключенном экране, но GPS-колбэк
        // приходит из натива и продолжает работать → сохраняем из него.
        if (now - lastSessionSaveRef.current >= 10_000) {
          lastSessionSaveRef.current = now;
          const s = sessionSnapshotRef.current;
          if (!s.arrived) {
            saveRideSession({
              target: s.target,
              targetName: s.targetName,
              reverse: s.reverse,
              trail: trailRef.current,
              elapsedSec: s.time,
              machineState: machineRef.current,
              ridePhase: s.ridePhase,
              speedMaxMps: speedMaxRef.current,
              tripId: savedTripIdRef.current,
              tripName: tripNameRef.current || null,
              startedAt: startedAtRef.current,
              savedAt: now,
            });
          }
        }
      },
      (err) => {
        setGpsLost(true);
        if (err.code === GEO_ERR_NO_PRECISE) setNeedPrecise(err.message === 'coarse' ? 'coarse' : 'none');
      },
      {
        enableHighAccuracy: true,
        // Точная геолокация есть (или появилась после настроек) — подсказка
        // больше не нужна, даже если GPS-фикса ещё нет (в помещении).
        onPreciseOk: () => setNeedPrecise(false),
        // На native платформе показываем persistent notification —
        // foreground service плагина держит процесс живым с выключенным экраном.
        backgroundTitle: 'Vector · navigation',
        backgroundMessage: 'Guiding you to the target',
      },
    );
    return () => {
      handle.clear();
      if (resumeVoiceTimerRef.current) window.clearTimeout(resumeVoiceTimerRef.current);
    };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []); // GPS watch создаётся один раз, фаза читается через machineRef

  // ── GPS-lost watchdog: если давно не было фикса — поднять флаг.
  useEffect(() => {
    const id = window.setInterval(() => {
      if (lastGpsAtRef.current === 0) return; // ещё не было ни одного фикса
      if (Date.now() - lastGpsAtRef.current > GPS_LOST_MS) setGpsLost(true);
    }, 1000);
    return () => window.clearInterval(id);
  }, []);

  // ── Auto-save сессии. Стабильный interval — не пересоздаётся при каждом
  // обновлении trail/time/etc. Чтение из refs, чтобы было видно «свежие»
  // значения без перезапуска эффекта (избегаем JSON.stringify в setInterval
  // setup/teardown цикле).
  const sessionSnapshotRef = useRef({
    target, targetName, reverse, time, ridePhase, arrived,
  });
  useEffect(() => {
    sessionSnapshotRef.current = {
      target, targetName, reverse, time, ridePhase, arrived,
    };
  }, [target, targetName, reverse, time, ridePhase, arrived]);
  const lastSavedTrailLenRef = useRef(0);
  useEffect(() => {
    const id = window.setInterval(() => {
      const s = sessionSnapshotRef.current;
      if (s.arrived) return;
      // Skip если trail не вырос — нет смысла сериализовать то же самое.
      const curLen = trailRef.current.length;
      if (curLen === lastSavedTrailLenRef.current) return;
      lastSavedTrailLenRef.current = curLen;
      saveRideSession({
        target: s.target,
        targetName: s.targetName,
        reverse: s.reverse,
        trail: trailRef.current,
        elapsedSec: s.time,
        machineState: machineRef.current,
        ridePhase: s.ridePhase,
        speedMaxMps: speedMaxRef.current,
        tripId: savedTripIdRef.current,
        tripName: tripNameRef.current || null,
        startedAt: startedAtRef.current,
        savedAt: Date.now(),
      });
    }, 10_000); // 10с вместо 3с — меньше нагрузка на длинных поездках
    return () => window.clearInterval(id);
  }, []);

  // Зеркало ridePhase в ref — compass rawHandler (полная частота, вне React)
  // читает фазу, чтобы писать bearing камеры из компаса только в компас-фазах.
  const ridePhaseRef = useRef(ridePhase);
  ridePhaseRef.current = ridePhase;

  // Подписка на компас: throttled-handler → React-state (HUD, голос);
  // rawHandler (полная частота ~60 Hz) → bearing камеры напрямую в ref,
  // в обход React — карта вращается плавно 60 fps без ступенек 16 Hz.
  //
  // Alignment-haptic тоже живёт в rawHandler: на 60 Hz проверяет rel-угол
  // к цели и вибрирует в момент визуального совмещения. Раньше haptic
  // проверялся в React-эффекте (16 Hz) — при умеренном вращении зона ±2°
  // проскальзывала мимо дискретных семплов, haptic не срабатывал.
  const beginHeading = useCallback(() => {
    return startHeading(
      (h) => {
        setCompassFired(true);
        setHeading(h);
      },
      (_smoothed, raw) => {
        const ph = ridePhaseRef.current;
        if (ph === 'PRE_RIDE' || ph === 'LONG_STOP') {
          // Режим наведения: raw heading + лёгкий EMA (alpha=0.5, сходится за
          // 2 кадра ≈33мс). Нулевой видимый лаг, нулевой «проезд» при остановке.
          // 1€-smoothed здесь НЕ используется — его лаг создавал дрейф 5-15°.
          const prev = camTargetBearingRef.current;
          const delta = ((raw - prev) % 360 + 540) % 360 - 180;
          if (Math.abs(delta) > 0.3) {
            camTargetBearingRef.current = ((prev + delta * 0.5) % 360 + 360) % 360;
          }
          // ── 60 Hz alignment haptic: проверяем rel к цели на полной частоте
          // компаса. Haptic НЕ зависит от silenced (mute = только голос).
          const bearing = camTargetBearingRef.current;
          if (meAvailableRef.current) {
            const r = ((bearingToTargetRef.current - bearing) % 360 + 360) % 360;
            const aligned = r < 2 || r > 358;       // ±2°
            const outOfZone = r > 5 && r < 355;     // ±5° гистерезис
            if (aligned && !rawAlignedRef.current) {
              rawAlignedRef.current = true;
              haptic('success', hapticsRef.current);
            } else if (outOfZone) {
              rawAlignedRef.current = false;
            }
          }
        }
      },
    );
  }, []);

  // ── iOS heading permission.
  // Один callback-объект: setCompassFired — стабильная setState-функция, можно
  // использовать в closure без включения в deps-массив.
  useEffect(() => {
    // Наличие DeviceOrientationEvent.requestPermission (iOS-стиль) само по себе
    // НЕ значит, что компас закрыт: на части WebView метод есть, а события идут
    // без всякого запроса — и баннер вылезал на каждый вход в поездку, хотя
    // наведение уже работало. Поэтому подписываемся сразу и спрашиваем, только
    // если курс за 1.5 с так и не пришёл (учитывая прогрев компаса в App.tsx).
    const stop = beginHeading();
    if (!needsIosPermission()) return stop;
    const probe = setTimeout(() => {
      if (getLastHeading() == null) setNeedPerm(true);
    }, 1500);
    return () => {
      clearTimeout(probe);
      stop?.();
    };
  }, [beginHeading, headingEpoch]);

  async function grantHeading() {
    const ok = await requestIosPermission();
    setNeedPerm(false);
    // Подписка уже живёт (её ставит эффект выше) — вместо второго startHeading,
    // который удвоил бы слушатели и хаптику, пересоздаём существующую: на iOS
    // события начинают идти только после выданного разрешения.
    if (ok) setHeadingEpoch((n) => n + 1);
  }

  // ── Карта.
  useEffect(() => {
    if (!containerRef.current || mapRef.current) return;
    const map = new maplibregl.Map({
      container: containerRef.current,
      style: styleFor(settings.layer),
      center: [target.lng, target.lat],
      zoom: 14,
      bearing: getLastHeading() ?? 0, // прогретый компас (warm-up в App.tsx)
      attributionControl: { compact: true },
    });
    mapRef.current = map;
    setMapKey((k) => k + 1); // сигнализируем маркер-эффекту о новой карте
    // Ручной жест-вращение убран: в наведении/райде карта поворачивается сама
    // (компас/курс через jumpTo), твист пальцами только сбивал. disableRotation
    // оставляет пинч-зум; авто-поворот (программный) не затронут.
    map.dragRotate.disable();
    map.touchZoomRotate.disableRotation();

    // Маркер цели — добавляем СРАЗУ (до load), чтобы гарантированно был виден.
    // Простой solid-круг, как в ArrivedOverlay — надёжнее DOM-трюков с 1×1.
    const tgEl = document.createElement('div');
    tgEl.style.cssText = [
      'width:20px', 'height:20px', 'border-radius:50%',
      `background:${C.target}`,
      `border:3px solid #fff`,
      `box-shadow:0 0 0 2px ${C.target},0 0 14px ${C.glow}`,
      'pointer-events:none',
    ].join(';');
    targetMarkerRef.current = new maplibregl.Marker({ element: tgEl, anchor: 'center' })
      .setLngLat([target.lng, target.lat])
      .addTo(map);

    map.on('load', () => {
      // Трек (зелёный пунктир). При continuation — сразу показываем предыдущий путь.
      // Guard: styledata может сработать раньше load и уже создать source.
      if (!map.getSource('trail')) {
        map.addSource('trail', {
          type: 'geojson',
          data: { type: 'Feature', geometry: { type: 'LineString', coordinates: trailCoordsRef.current }, properties: {} },
        });
        map.addLayer({
          id: 'trail-line',
          type: 'line',
          source: 'trail',
          paint: {
            'line-color': C.ok,
            'line-width': 3,
            'line-opacity': 0.85,
            'line-dasharray': [2, 3],
          },
          layout: { 'line-cap': 'round', 'line-join': 'round' },
        });
      }

      // Вектор «вы → цель» (оранжевый пунктир)
      if (!map.getSource('vector')) {
        map.addSource('vector', {
          type: 'geojson',
          data: { type: 'Feature', geometry: { type: 'LineString', coordinates: [] }, properties: {} },
        });
        map.addLayer({
          id: 'vector-line',
          type: 'line',
          source: 'vector',
          paint: {
            'line-color': C.target,
            'line-width': 2.5,
            'line-opacity': 0.7,
            'line-dasharray': [3, 3],
          },
        });
      }

      // Пульсирующее кольцо вокруг маркера цели (canvas-слой, добавляется при load).
      if (!map.getSource('target-pt')) {
        map.addSource('target-pt', {
          type: 'geojson',
          data: { type: 'Feature', geometry: { type: 'Point', coordinates: [target.lng, target.lat] }, properties: {} },
        });
        map.addLayer({
          id: 'target-halo',
          type: 'circle',
          source: 'target-pt',
          paint: {
            'circle-radius': 22,
            'circle-color': 'transparent',
            'circle-stroke-width': 2,
            'circle-stroke-color': C.target,
            'circle-stroke-opacity': 0.6,
          },
        });
      }

      // Маркеры смены маршрута (белые кружки на треке).
      if (!map.getSource('waypoints')) {
        map.addSource('waypoints', {
          type: 'geojson',
          data: {
            type: 'FeatureCollection',
            features: contWaypoints.map(w => ({
              type: 'Feature' as const,
              geometry: { type: 'Point' as const, coordinates: [w.lng, w.lat] },
              properties: {},
            })),
          },
        });
        map.addLayer({
          id: 'waypoints-border',
          type: 'circle',
          source: 'waypoints',
          paint: {
            'circle-radius': 6,
            'circle-color': '#0A0C0B',
            'circle-stroke-width': 2,
            'circle-stroke-color': '#ffffff',
            'circle-opacity': 0.9,
            'circle-stroke-opacity': 0.9,
          },
        });
        map.addLayer({
          id: 'waypoints-dot',
          type: 'circle',
          source: 'waypoints',
          paint: {
            'circle-radius': 3,
            'circle-color': '#ffffff',
            'circle-opacity': 0.95,
          },
        });
      }
    });

    // При ручном жесте (pan или rotate) — выход из autoFollow.
    // originalEvent есть ТОЛЬКО при действии пользователя (touch/mouse).
    // Программный jumpTo/easeTo триггерит те же события но БЕЗ originalEvent.
    const onUserGesture = (e: { originalEvent?: unknown }) => {
      if (!e.originalEvent) return; // программный jumpTo/easeTo — не наш жест
      // Два пальца = пинч-зум: наведение НЕ сбиваем, меняем только масштаб
      // (камера остаётся на тебе, крутится к компасу). Из аиминга выводит
      // только pan одним пальцем — намеренный увод карты вбок.
      const oe = e.originalEvent as TouchEvent;
      if (oe.touches && oe.touches.length >= 2) return;
      setAutoFollow(false);
    };
    map.on('dragstart', onUserGesture);
    map.on('rotatestart', onUserGesture);
    // Zoom level tracking
    map.on('zoom', () => setMapZoom(Math.round(map.getZoom())));

    return () => {
      map.off('dragstart', onUserGesture);
      map.off('rotatestart', onUserGesture);
      map.remove();
      mapRef.current = null;
      meMarkerRef.current = null;
      targetMarkerRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Смена слоя.
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;
    map.setStyle(styleFor(settings.layer));
    map.once('styledata', () => {
      if (!map.getSource('trail')) {
        map.addSource('trail', {
          type: 'geojson',
          data: { type: 'Feature', geometry: { type: 'LineString', coordinates: trailCoordsRef.current }, properties: {} },
        });
        map.addLayer({
          id: 'trail-line',
          type: 'line',
          source: 'trail',
          paint: { 'line-color': C.ok, 'line-width': 3, 'line-opacity': 0.85, 'line-dasharray': [2, 3] },
        });
      }
      if (!map.getSource('vector')) {
        map.addSource('vector', {
          type: 'geojson',
          data: { type: 'Feature', geometry: { type: 'LineString', coordinates: [] }, properties: {} },
        });
        map.addLayer({
          id: 'vector-line',
          type: 'line',
          source: 'vector',
          paint: { 'line-color': C.target, 'line-width': 2.5, 'line-opacity': 0.7, 'line-dasharray': [3, 3] },
        });
      }
      if (!map.getSource('target-pt')) {
        map.addSource('target-pt', {
          type: 'geojson',
          data: { type: 'Feature', geometry: { type: 'Point', coordinates: [target.lng, target.lat] }, properties: {} },
        });
        map.addLayer({
          id: 'target-halo',
          type: 'circle',
          source: 'target-pt',
          paint: {
            'circle-radius': 22,
            'circle-color': 'transparent',
            'circle-stroke-width': 2,
            'circle-stroke-color': C.target,
            'circle-stroke-opacity': 0.6,
          },
        });
      }
      if (!map.getSource('waypoints')) {
        map.addSource('waypoints', {
          type: 'geojson',
          data: {
            type: 'FeatureCollection',
            features: contWaypoints.map(w => ({
              type: 'Feature' as const,
              geometry: { type: 'Point' as const, coordinates: [w.lng, w.lat] },
              properties: {},
            })),
          },
        });
        map.addLayer({
          id: 'waypoints-border', type: 'circle', source: 'waypoints',
          paint: { 'circle-radius': 6, 'circle-color': '#0A0C0B', 'circle-stroke-width': 2, 'circle-stroke-color': '#ffffff', 'circle-opacity': 0.9, 'circle-stroke-opacity': 0.9 },
        });
        map.addLayer({
          id: 'waypoints-dot', type: 'circle', source: 'waypoints',
          paint: { 'circle-radius': 3, 'circle-color': '#ffffff', 'circle-opacity': 0.95 },
        });
      }
    });
  }, [settings.layer, target]);

  // ── Маркер «вы» — фиксированная стрелка ↑ (всегда «вверх»).
  // Карта вращается вокруг маркера по courseHeading — как Google Navigation.
  // Никакого CSS rotate — вся ротация через map.setBearing().
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !me) return;
    if (!meMarkerRef.current) {
      const el = document.createElement('div');
      el.style.cssText = 'position:relative;width:32px;height:32px;pointer-events:none';
      const glow = document.createElement('div');
      glow.style.cssText = [
        'position:absolute', 'inset:0', 'border-radius:50%',
        'background:rgba(72,222,148,0.15)',
        'box-shadow:0 0 0 5px rgba(72,222,148,0.08),0 0 14px rgba(72,222,148,0.4)',
      ].join(';');
      el.appendChild(glow);
      // Стрелка ↑ — зафиксирована вверх, не вращается
      const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
      svg.setAttribute('width', '26');
      svg.setAttribute('height', '26');
      svg.setAttribute('viewBox', '0 0 24 24');
      svg.style.cssText = 'position:absolute;left:3px;top:3px';
      const poly = document.createElementNS('http://www.w3.org/2000/svg', 'polygon');
      poly.setAttribute('points', '12,2 18,20 12,16 6,20');
      poly.setAttribute('fill', C.ok);
      poly.setAttribute('stroke', C.bg);
      poly.setAttribute('stroke-width', '1.5');
      poly.setAttribute('stroke-linejoin', 'round');
      svg.appendChild(poly);
      el.appendChild(svg);
      meMarkerRef.current = new maplibregl.Marker({ element: el, anchor: 'center' })
        .setLngLat([me.lng, me.lat])
        .addTo(map);
      // Начальный кадр
      const d = distanceM(me, target);
      if (d > 800) {
        const sw: [number, number] = [Math.min(me.lng, target.lng), Math.min(me.lat, target.lat)];
        const ne: [number, number] = [Math.max(me.lng, target.lng), Math.max(me.lat, target.lat)];
        map.fitBounds([sw, ne], { padding: 80, maxZoom: 16, duration: 800 });
      } else {
        map.flyTo({ center: [me.lng, me.lat], zoom: 15, duration: 800 });
      }
    } else if (!autoFollow) {
      // autoFollow: позицию маркера ведёт rAF-цикл камеры (плавно).
      // Вне autoFollow обновляем здесь — карта не движется, а маркер да.
      meMarkerRef.current.setLngLat([me.lng, me.lat]);
    }
  }, [me, target, mapKey, autoFollow]);

  // ── Trail coords buffer: инкрементальные push делаются в GPS-callback.
  // Этот эффект обрабатывает только переключение showTrail и styledata-rebuild.
  // Инициализация сразу из trailRef — при continuation трек виден с первого кадра.
  const trailCoordsRef = useRef<[number, number][]>(
    trailRef.current.map(p => [p.lng, p.lat]),
  );
  useEffect(() => {
    showTrailRef.current = settings.showTrail;
    const map = mapRef.current;
    if (!map) return;
    const src = map.getSource('trail') as maplibregl.GeoJSONSource | undefined;
    if (!src) return;
    if (!settings.showTrail) {
      trailCoordsRef.current = [];
    } else {
      // Rebuild при включении showTrail (или после styledata reload).
      trailCoordsRef.current = trailRef.current.map((p) => [p.lng, p.lat]);
    }
    src.setData({
      type: 'Feature',
      geometry: { type: 'LineString', coordinates: trailCoordsRef.current },
      properties: {},
    });
  }, [settings.showTrail]);

  useEffect(() => {
    const map = mapRef.current;
    if (!map || !me) return;
    const src = map.getSource('vector') as maplibregl.GeoJSONSource | undefined;
    if (src) {
      src.setData({
        type: 'Feature',
        geometry: { type: 'LineString', coordinates: [[me.lng, me.lat], [target.lng, target.lat]] },
        properties: {},
      });
    }
  }, [me, target]);

  // ── Sec timer (стопается в PRE_RIDE/LONG_STOP — пауза = LONG_STOP).
  useEffect(() => {
    if (ridePhase === 'PRE_RIDE' || ridePhase === 'LONG_STOP') return;
    const id = setInterval(() => setTime((s) => s + 1), 1000);
    return () => clearInterval(id);
  }, [ridePhase]);

  // Auto-hide chrome убран — по требованию иконки всегда видны.

  // ── Расчёты. liveSpeedMps и speedMaxRef обновляются в GPS-callback.

  // ── 4-phase heading. courseHeading = «куда направлен курс» = bearing карты
  // (course-up навигация: карта вращается, маркер «вы» зафиксирован вверх).
  //   RIDING:     сглаженный вектор по треку (15 м назад → текущая позиция)
  //   SHORT_STOP: замороженный последний вектор езды (светофор — карта стоит)
  //   PRE_RIDE / LONG_STOP: компас — карта вращается по ориентации телефона.
  //     Пользователь крутит телефон, цель встаёт на 12 → голос «Цель впереди».
  const courseHeading = useMemo(() => {
    switch (ridePhase) {
      case 'RIDING': {
        if (trailBearing !== null) lastRidingBearingRef.current = trailBearing;
        return trailBearing ?? heading;
      }
      case 'SHORT_STOP':
        return lastRidingBearingRef.current;
      case 'PRE_RIDE':
      case 'LONG_STOP':
      default:
        return heading; // компас из orientation.ts — без девайс-коррекции
    }
  }, [ridePhase, trailBearing, heading]);

  const bearing = me ? bearingTo(me, target) : 0;
  // Sync bearing/me в refs для 60Hz rawHandler (alignment haptic).
  bearingToTargetRef.current = bearing;
  meAvailableRef.current = me !== null;
  const rel = ((bearing - courseHeading) % 360 + 360) % 360;
  const clockNum = me ? relativeToClock(rel) : 12;
  const clockHM = me ? relativeToClockHM(rel) : '12:00';
  const distM = me ? distanceM(me, target) : 0;
  const dist = fmtDist(distM, settings.units);
  const near = !!(me && distM < NEAR_M);

  // ── Round-trip guard: инициализация + сброс.
  if (me && startedAtTargetRef.current === null) {
    startedAtTargetRef.current = distM < 50;
  }
  if (startedAtTargetRef.current && distM >= 50) {
    startedAtTargetRef.current = false;
  }

  // ── Auto-follow: единый rAF-цикл камеры.
  // GPS приходит ~1 Hz, courseHeading ~16 Hz. Раньше центр снапался jumpTo
  // раз в секунду → карта ехала рывками. Теперь камера каждый кадр (~60 fps)
  // экспоненциально лерпит центр и bearing к целевым значениям → плавно.
  // Один цикл владеет камерой — нет конфликта jumpTo/easeTo между эффектами.
  //
  // BEARING_K различается по фазе:
  //   PRE_RIDE / LONG_STOP (компас): 1.0 — bearing ставится НАПРЯМУЮ, без лерпа.
  //     Так было в первых map-rotation сборках (v0.5.13: jumpTo bearing=courseHeading)
  //     и так работало точно. v0.5.18 навесил лерп на bearing вместе с позицией —
  //     он нужен только позиции (GPS 1 Hz, дёргается), а bearing идёт 16 Hz уже
  //     сглаженным 1€-фильтром. Лерп лишь добавлял лаг → карта «не синхронна».
  //   RIDING / SHORT_STOP (трек): 0.18 — плавность, трек-bearing идёт 1 Hz, дёргается.
  const camTargetPosRef = useRef<{ lng: number; lat: number } | null>(
    me ? { lng: me.lng, lat: me.lat } : null,
  );
  const camTargetBearingRef = useRef(courseHeading);
  const bearingKRef = useRef(
    ridePhase === 'PRE_RIDE' || ridePhase === 'LONG_STOP' ? 1.0 : 0.18,
  );
  useEffect(() => {
    if (me) camTargetPosRef.current = { lng: me.lng, lat: me.lat };
  }, [me]);
  useEffect(() => {
    // В PRE_RIDE/LONG_STOP bearing камеры пишет compass rawHandler на полной
    // частоте (~60 Hz). Здесь — только трек-фазы: иначе 16 Hz перезапись из
    // courseHeading давала бы микро-рывок поверх плавного 60 Hz потока.
    if (ridePhase === 'PRE_RIDE' || ridePhase === 'LONG_STOP') return;
    camTargetBearingRef.current = courseHeading;
  }, [courseHeading, ridePhase]);
  useEffect(() => {
    bearingKRef.current = ridePhase === 'PRE_RIDE' || ridePhase === 'LONG_STOP' ? 1.0 : 0.18;
    // Сброс alignment-гистерезиса при смене фазы — при входе в LONG_STOP
    // (из RIDING) первое совмещение с целью гарантированно сработает.
    rawAlignedRef.current = false;
  }, [ridePhase]);

  useEffect(() => {
    const map = mapRef.current;
    if (!map || !autoFollow) return;
    let raf = 0;
    // Стартуем с текущего положения карты — плавный перехват из любого
    // состояния (вступительный flyTo, ручной пан, recenter).
    let curLng = map.getCenter().lng;
    let curLat = map.getCenter().lat;
    let curBearing = map.getBearing();
    // Сглаженная позиция маркера: лерпит к предсказанию каждый кадр. Лаг гасит
    // и снап при коррекции фикса, и overshoot прямолинейной экстраполяции на
    // поворотах/коротких отрезках (маркер «срезает угол», а не промахивается).
    const initPos = camTargetPosRef.current;
    let mkLng = initPos ? initPos.lng : curLng;
    let mkLat = initPos ? initPos.lat : curLat;
    const POS_K = 0.12;   // лерп камеры
    const MK_K = 0.22;    // лерп маркера (чуть отзывчивее камеры)
    const tick = () => {
      raf = requestAnimationFrame(tick);
      if (document.hidden || arrivedRef.current) return; // экран погашен или прибыли — не тратим CPU
      const tPos = camTargetPosRef.current;
      if (!tPos) return;

      // ── GPS prediction: между фиксами (1 Hz) экстраполируем позицию
      // по скорости и курсу. Камера и маркер двигаются 60 fps плавно.
      // Когда приходит реальный фикс — camTargetPosRef обновляется,
      // prediction-dt обнуляется, маркер плавно корректируется к реальности.
      const spd = predSpeedRef.current;
      const brg = predBearingRef.current;
      const dtSec = (performance.now() - lastGpsTimeRef.current) / 1000;
      // Предсказываем только вперёд до 1.5с, при скорости >0.5 м/с (едем).
      let predLng = tPos.lng;
      let predLat = tPos.lat;
      if (spd > 0.5 && dtSec > 0 && dtSec < 1.5) {
        const dist = spd * dtSec; // метры
        const brgRad = (brg * Math.PI) / 180;
        // ~111320 м/градус широты, ~111320*cos(lat) м/градус долготы
        predLat += (dist * Math.cos(brgRad)) / 111320;
        predLng += (dist * Math.sin(brgRad)) / (111320 * Math.cos((tPos.lat * Math.PI) / 180));
      }

      // ── Маркер: плавный лерп к предсказанию (каждый кадр, до камеры —
      // обновляется даже когда камера уже на месте, иначе при settled-камере
      // маркер замирал бы). Порог гасит idle-нагрузку когда всё сошлось.
      const mkDLng = predLng - mkLng;
      const mkDLat = predLat - mkLat;
      if (Math.abs(mkDLng) > 1e-8 || Math.abs(mkDLat) > 1e-8) {
        mkLng += mkDLng * MK_K;
        mkLat += mkDLat * MK_K;
        meMarkerRef.current?.setLngLat([mkLng, mkLat]);
      }

      const dLng = predLng - curLng;
      const dLat = predLat - curLat;
      // shortest-path delta bearing в [-180, 180]
      const dB = ((camTargetBearingRef.current - curBearing) % 360 + 540) % 360 - 180;
      if (Math.abs(dLng) < 1e-7 && Math.abs(dLat) < 1e-7 && Math.abs(dB) < 0.05) return;
      curLng += dLng * POS_K;
      curLat += dLat * POS_K;
      curBearing = (curBearing + dB * bearingKRef.current + 360) % 360;
      map.jumpTo({ center: [curLng, curLat], bearing: curBearing });
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [autoFollow, mapKey]);

  // lockView: блокируем ВСЕ жесты карты — pan, rotate И zoom (масштаб
  // стандартный, фиксированный). Cleanup гарантирует обратное включение.
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !lockView) return;
    map.dragPan.disable();
    map.dragRotate.disable();
    map.touchZoomRotate.disable();
    map.scrollZoom.disable();
    map.doubleClickZoom.disable();
    map.keyboard.disable();
    return () => {
      map.dragPan.enable();
      // Вращение НЕ возвращаем — твист-жест убран везде. touchZoomRotate
      // включаем ради пинч-зума, но ротацию сразу глушим.
      map.touchZoomRotate.enable();
      map.touchZoomRotate.disableRotation();
      map.scrollZoom.enable();
      map.doubleClickZoom.enable();
      map.keyboard.enable();
    };
  }, [lockView]);

  // ridden теперь incremental accumulator (см. riddenRef в GPS-callback).
  const ridden = riddenM;

  const avgMps = time > 0 ? ridden / time : 0;

  const etaMin = useMemo(() => {
    if (time < 30) return null;
    if (avgMps >= 0.3) {
      const v = Math.max(1, Math.round(distM / avgMps / 60));
      frozenEtaRef.current = v;
      return v;
    }
    return frozenEtaRef.current;
  }, [time, avgMps, distM]);

  const liveSpeed = fmtSpeed(liveSpeedMps, settings.units);
  const riddenFmt = fmtDist(ridden, settings.units);

  const triggerArrived = useCallback(() => {
    setArrived(true);
    clearRideSession(); // поездка завершена — сессия больше не нужна
    haptic('success', settings.haptics);
    if (!silenced) {
      // Голос-подсказка на прибытии: что делать (экономия батареи vs продолжить).
      const phrase =
        settings.lang === 'ru' ? 'Вы прибыли на место. Для экономии батареи нажмите Завершить, для продолжения выберите Новую цель.' :
        settings.lang === 'de' ? 'Sie sind angekommen. Drücken Sie Beenden, um Akku zu sparen, oder wählen Sie Neues Ziel.' :
        'You have arrived. Press Finish to save battery, or choose New target to continue.';
      speak(phrase, settings.lang, settings.voiceURI, { priority: true });
    }
  }, [silenced, settings.haptics, settings.lang, settings.voiceURI]);

  // ── Поездка достигнута: <ARRIVED_M, только в RIDING.
  // В PRE_RIDE GPS-джиттер может «приблизить» к цели — игнорируем.
  // Round-trip guard: если старт был рядом с целью — ждём пока отъедем.
  useEffect(() => {
    if (!me || arrived) return;
    if (ridePhase !== 'RIDING') return;
    if (startedAtTargetRef.current) return;
    if (distM < ARRIVED_M) triggerArrived();
  }, [me, distM, arrived, ridePhase, triggerArrived]);

  // ── «Мягкое» прибытие: доехал, но поехал дальше (забыл сменить цель).
  // Если после arrived снова едешь (RIDING) и отъехал от цели за порог —
  // снимаем флаг. Голос/камера/wake-lock/автосохранение сессии оживают (они
  // гейтятся на arrived), цель та же → озвучивается РАСТУЩАЯ дистанция, маяк
  // «за спиной». Трек продолжает расти в той же поездке (persistTrip
  // перезапишет её при следующем прибытии/стопе). Требуем RIDING, иначе
  // GPS-джиттер/ходьба у цели ложно снимали бы прибытие.
  useEffect(() => {
    if (!arrived || !me) return;
    if (ridePhase === 'RIDING' && distM > ARRIVED_M + 50) {
      setArrived(false);
    }
  }, [arrived, me, distM, ridePhase]);

  // ── Сохранение поездки (идемпотентно, guard по savedTripIdRef).
  // Вызывается синхронно из onFinish (иначе навигация размонтирует экран
  // до того как сработает эффект → трек терялся) и из auto-save эффекта.
  const persistTrip = useCallback(() => {
    if (trailRef.current.length === 0) return; // нечего сохранять
    // Один id на всю поездку: первый вызов минтит, последующие ПЕРЕЗАПИСЫВАЮТ
    // ту же запись (продолжение после «мягкого» прибытия / continuation) —
    // не плодим второй трек.
    let id = savedTripIdRef.current;
    if (!id) {
      id = String(Date.now());
      savedTripIdRef.current = id;
    }
    let name = tripNameRef.current;
    if (!name) {
      const loc = settings.lang === 'ru' ? 'ru-RU' : settings.lang === 'de' ? 'de-DE' : 'en-US';
      name = `${t('trip.name')} ${new Date().toLocaleString(loc, {
        day: '2-digit',
        month: '2-digit',
        hour: '2-digit',
        minute: '2-digit',
      })}`;
      tripNameRef.current = name;
      setTripName(name);
    }
    const trip: Trip = {
      id,
      name,
      // Время выезда берём из первой точки трека: она переезжает из сегмента в
      // сегмент, а startedAtRef у каждого продолжения свой — из-за этого в
      // выгруженном GPX стояло время последнего участка, а не реального старта.
      startedAt: trailRef.current[0]?.t ?? startedAtRef.current,
      finishedAt: Date.now(),
      distM: Math.round(ridden),
      elapsedSec: Math.round(time),
      speedAvgMps: avgMps,
      speedMaxMps: speedMaxRef.current,
      trail: trailRef.current,
      reverse,
      finished: true,
      target,
    };
    void saveTrip(trip);
    // Снимок диагностики именно этой поездки → скачивается из журнала.
    void saveTripLog(id, getDiagTextSince(startedAtRef.current, name));
  }, [ridden, avgMps, reverse, target, time]);

  // ── Auto-save поездки при arrived — РОВНО один раз.
  // persistTrip пересоздаётся на каждом тике времени, поэтому эффект с ним в
  // зависимостях перезаписывал в IndexedDB весь трек примерно раз в секунду всё
  // время, пока открыт экран прибытия (это минуты). Замок оставляет одну
  // запись и снимается, если прибытие отменилось и поездка продолжилась.
  const arrivedSavedRef = useRef(false);
  useEffect(() => {
    if (!arrived) {
      arrivedSavedRef.current = false;
      return;
    }
    if (arrivedSavedRef.current) return;
    arrivedSavedRef.current = true;
    persistTrip();
    // Прибытие стирает сессию и само кладёт трек в журнал. Кто на этом экране
    // просто закрывал приложение, получал запись мимо счётчика и экран покупки
    // не видел никогда. Списывать прямо здесь нельзя: «Новая цель» продолжает
    // ту же поездку, и на последней бесплатной ворота лимита встали бы посреди
    // дороги. Поэтому только отметка: её снимают «Завершить» (он и списывает)
    // и продолжение, а если приложение закрыли прямо тут — поездку досчитает
    // следующий запуск (restoreSessionOrSettle).
    if (savedTripIdRef.current) markArrivedRide(savedTripIdRef.current);
  }, [arrived, persistTrip]);

  /**
   * Единственное место на этом экране, где поездка заканчивается: «Новая цель»
   * и «Вернуться» продолжают ту же и сюда не идут. Мимо него поездку закрывает
   * только запуск приложения (restoreSessionOrSettle): оборванную он архивирует,
   * а доехавшую, но не завершённую и не продолженную — списывает.
   *
   * Вызывается и кнопкой «Завершить», и системной кнопкой «Назад» на экране
   * прибытия — раньше «Назад» сохраняла поездку мимо счётчика, и так можно
   * было ездить бесплатно сколько угодно, ни разу не увидев экран покупки.
   */
  const finishRide = useCallback(() => {
    // КРИТИЧНО: сохранить СИНХРОННО перед навигацией — onJournal() размонтирует
    // экран раньше, чем успел бы сработать эффект, и трек терялся.
    persistTrip();
    // Считаем только то, что реально легло в журнал. Нажал «Старт», передумал,
    // вышел — списывать бесплатную поездку не за что, показать всё равно нечего.
    // Счёт по id записи: возобновление из журнала и повторное завершение той же
    // поездки не съедают вторую поездку.
    if (savedTripIdRef.current) countFinishedRide(savedTripIdRef.current);
    clearArrivedRide(); // посчитана здесь — следующему запуску досчитывать нечего
    clearRideSession(); // поездка завершена — резюм не предлагать
    if (!arrivedRef.current) setArrived(true);
    haptic('light', settings.haptics);
    onJournal();
  }, [persistTrip, settings.haptics, onJournal]);

  // Ref, чтобы обработчик popstate не переподписывался на каждом тике времени.
  const finishRideRef = useRef(finishRide);
  finishRideRef.current = finishRide;

  // ── Rename trip on tripName change (debounce 400).
  useEffect(() => {
    const id = savedTripIdRef.current;
    if (!id || !tripName) return;
    const t = window.setTimeout(() => void renameTrip(id, tripName), 400);
    return () => window.clearTimeout(t);
  }, [tripName]);

  // ── Voice loop. Стабильный интервал, актуальные данные через ref.
  const speakRef = useRef<(priority?: boolean) => void>(() => undefined);
  useEffect(() => {
    speakRef.current = (priority = false) => {
      if (!me) return;
      speak(
        buildPhrase({ lang: settings.lang, clockHM, distM, etaMin, reverse }),
        settings.lang,
        settings.voiceURI,
        { priority },
      );
    };
  }, [me, settings.lang, settings.voiceURI, clockHM, distM, etaMin, reverse]);

  // ── handleTransitionSignal — реакция на смену фазы state machine.
  // Хранится в ref, чтобы GPS-callback не зависел от state.
  useEffect(() => {
    transitionHandlerRef.current = (sig: TransitionSignal) => {
      if (!sig) return;
      switch (sig.type) {
        case 'START_RIDING': {
          // Голос «Поехали!» + вектор на цель через 3с + вибрация
          haptic('medium', settings.haptics);
          if (!silenced) {
            const phrase =
              settings.lang === 'ru' ? 'Поехали!' :
              settings.lang === 'de' ? 'Los geht\'s!' : 'Let\'s go!';
            speak(phrase, settings.lang, settings.voiceURI, { priority: true });
            lastVoiceRef.current = Date.now();
            // Через 1.5с — первая навигационная фраза (вектор на цель).
            // Пауза нужна чтобы «Поехали!» успело прозвучать целиком.
            // priority: не даём min-gap проглотить её сразу после «Поехали!».
            if (resumeVoiceTimerRef.current) window.clearTimeout(resumeVoiceTimerRef.current);
            resumeVoiceTimerRef.current = window.setTimeout(() => {
              lastVoiceRef.current = Date.now();
              speakRef.current(true);
            }, 1500);
          }
          break;
        }
        case 'RESUME_RIDING': {
          // Задержанное голосовое — через 1.5с озвучить текущую позицию.
          // priority: обходит min-gap (иначе после остановки фраза могла бы
          // схлопнуться с предыдущей каденцией).
          if (resumeVoiceTimerRef.current) window.clearTimeout(resumeVoiceTimerRef.current);
          if (!silenced) {
            resumeVoiceTimerRef.current = window.setTimeout(() => {
              lastVoiceRef.current = Date.now();
              speakRef.current(true);
            }, 1500);
          }
          break;
        }
        case 'ENTER_SHORT_STOP':
          // Bearing уже заморожен через courseHeading useMemo
          break;
        case 'ENTER_LONG_STOP': {
          // Одноразовая фраза на входе в паузу (дальше штатная каденция молчит).
          // Авто-пауза снимается движением; ручная — движением ИЛИ кнопкой Плей.
          if (!silenced) {
            const ru = sig.manual
              ? 'Пауза. Для продолжения двигайтесь к цели или нажмите Плей'
              : 'Включена автоматическая пауза. Для продолжения двигайтесь к цели';
            const en = sig.manual
              ? 'Paused. Move towards your target or press Play to continue'
              : 'Automatic pause. Move towards your target to continue';
            const de = sig.manual
              ? 'Pause. Fahren Sie zum Ziel oder drücken Sie Play, um fortzusetzen'
              : 'Automatische Pause. Fahren Sie zum Ziel, um fortzusetzen';
            const phrase = settings.lang === 'ru' ? ru : settings.lang === 'de' ? de : en;
            speak(phrase, settings.lang, settings.voiceURI, { priority: true });
          }
          break;
        }
      }
    };
  }, [settings.haptics, settings.lang, settings.voiceURI, silenced]);

  // hasFix — стабильный флаг (false→true один раз когда пришёл первый GPS).
  // Используется вместо `me` в deps voice/countdown effects чтобы interval
  // не пересоздавался на каждом фиксе (иначе он никогда не «доживёт» до
  // intervalSec * 1000 ms).
  const [hasFix, setHasFix] = useState<boolean>(() => !!savedSession?.trail?.length);
  useEffect(() => {
    if (me && !hasFix) setHasFix(true);
  }, [me, hasFix]);

  useEffect(() => {
    if (silenced || arrived || settings.intervalSec === 0 || !hasFix) return;
    // Молчим в PRE_RIDE (ещё не поехали) и в LONG_STOP (длинная стоянка —
    // штатную каденцию не озвучиваем). Возобновление из LONG_STOP объявит
    // отдельный сигнал перехода.
    if (ridePhase === 'PRE_RIDE' || ridePhase === 'LONG_STOP') return;
    if (lastVoiceRef.current === 0) {
      dlog('VOICE', 'interval-first');
      lastVoiceRef.current = Date.now();
      speakRef.current();
    }
    const id = window.setInterval(() => {
      dlog('VOICE', 'interval');
      lastVoiceRef.current = Date.now();
      speakRef.current();
    }, settings.intervalSec * 1000);
    return () => window.clearInterval(id);
  }, [silenced, arrived, settings.intervalSec, hasFix, ridePhase, manualPause]);

  // ── Обратный таймер до следующего голоса (обновляется каждые 500 мс).
  // Скрыт в PRE_RIDE / LONG_STOP — голос там молчит.
  const [nextVoiceSec, setNextVoiceSec] = useState<number | null>(null);
  useEffect(() => {
    if (silenced || arrived || settings.intervalSec === 0 || !hasFix
        || ridePhase === 'PRE_RIDE' || ridePhase === 'LONG_STOP') {
      setNextVoiceSec(null);
      return;
    }
    const update = () => {
      if (lastVoiceRef.current === 0) {
        setNextVoiceSec(settings.intervalSec); // ещё не было первой фразы
        return;
      }
      const elapsed = (Date.now() - lastVoiceRef.current) / 1000;
      const remaining = Math.max(0, settings.intervalSec - elapsed);
      setNextVoiceSec(Math.ceil(remaining));
    };
    update();
    const id = window.setInterval(update, 500);
    return () => window.clearInterval(id);
  }, [silenced, arrived, settings.intervalSec, hasFix, ridePhase, manualPause]);

  // ── Доп-озвучка цели после поворота (Settings → «Voice on turn ≥»).
  // Сигнал — courseHeading (направление движения по треку, без джиттера).
  // Когда курс отклонился от опорного на >= порога (только в RIDING) — через
  // ~4с (повторное превышение перезапускает таймер) говорим фразу цели в обход
  // min-gap (priority). 4с, а не 2: сам поворот длится 2–3с + ~1с пока курс/
  // маркер устаканятся на реальном направлении — иначе озвучили бы недовёрнутое.
  // (После короткого стопа отдельно есть RESUME-фраза +1.5с со старым курсом.)
  // Опора сбрасывается на текущий курс при срабатывании → без спама.
  const turnAngleRef = useRef(settings.turnAngleDeg);
  turnAngleRef.current = settings.turnAngleDeg;
  const turnRefHeadingRef = useRef<number | null>(null);
  const turnTimerRef = useRef<number | null>(null);
  useEffect(() => {
    const thr = turnAngleRef.current;
    if (thr <= 0 || ridePhase !== 'RIDING') {
      turnRefHeadingRef.current = null;
      return;
    }
    if (turnRefHeadingRef.current === null) {
      turnRefHeadingRef.current = courseHeading;
      return;
    }
    // shortest-path delta курса в [-180, 180]
    const d = ((courseHeading - turnRefHeadingRef.current) % 360 + 540) % 360 - 180;
    if (Math.abs(d) >= thr) {
      turnRefHeadingRef.current = courseHeading; // опора → текущий курс (антиспам)
      if (turnTimerRef.current) window.clearTimeout(turnTimerRef.current);
      turnTimerRef.current = window.setTimeout(() => {
        if (!silencedRef.current && !arrivedRef.current && ridePhaseRef.current === 'RIDING') {
          dlog('VOICE', `turn d=${Math.round(d)}`);
          lastVoiceRef.current = Date.now();
          speakRef.current(true); // priority — в обход min-gap
        }
      }, 4000);
    }
  }, [courseHeading, ridePhase]);
  // Таймер поворота чистим ТОЛЬКО на размонтировании: эффект выше
  // перезапускается на каждом courseHeading, его cleanup сбрасывал бы таймер.
  useEffect(() => () => { if (turnTimerRef.current) window.clearTimeout(turnTimerRef.current); }, []);

  // ── Haptics: лёгкая вибрация на смену часа — только в RIDING.
  // В PRE_RIDE / LONG_STOP пользователь крутит телефон → часы меняются
  // каждую секунду → haptic спамит мотором. Отключаем.
  useEffect(() => {
    if (ridePhase === 'PRE_RIDE' || ridePhase === 'LONG_STOP') return;
    if (lastClockRef.current !== null && lastClockRef.current !== clockNum) {
      haptic('light', settings.haptics);
    }
    lastClockRef.current = clockNum;
  }, [clockNum, settings.haptics, ridePhase]);

  // ── Chime «цель на 12» — те же ±2° trigger + ±5° hysteresis что и у голоса
  // в PRE_RIDE/LONG_STOP. Без dwell — в движении быстрый звук-отзыв уместнее
  // чем ожидание 200ms. Гистерезис предотвращает спам у границы зоны.
  const wasOnTargetRef = useRef(false);
  useEffect(() => {
    if (ridePhase !== 'RIDING') {
      wasOnTargetRef.current = false;
      return;
    }
    const onTarget = rel < 2 || rel > 358;
    const offTarget = rel > 5 && rel < 355;  // ±5° hysteresis (2.5× trigger)
    if (onTarget && !wasOnTargetRef.current) {
      wasOnTargetRef.current = true;
      haptic('success', settings.haptics);
      if (!silenced) chimeOnTarget();
    } else if (offTarget) {
      wasOnTargetRef.current = false;
    }
  }, [rel, ridePhase, settings.haptics, silenced]);

  // ── Голос «Цель впереди» в PRE_RIDE / LONG_STOP — edge-detection БЕЗ dwell.
  // Сценарий «вожу телефоном туда-сюда»: каждое пересечение вектора (вход в ±2°)
  // мгновенно даёт голос. Гистерезис ±5° перезаряжает триггер
  // (надо выйти за 5° чтобы снова сработало). Как metal detector beep.
  //
  // HAPTIC живёт отдельно в rawHandler (60 Hz) — см. beginHeading.
  // Здесь только голос, на 16 Hz React-state (speech synthesis сам имеет лаг).
  // Mute (`silenced`) отключает голос, но НЕ haptic — вибрация всегда работает.
  const wasAlignedRef = useRef(false);
  const lastAheadAtRef = useRef(0); // свой короткий гэп для голоса «Цель впереди»
  useEffect(() => {
    if (ridePhase !== 'PRE_RIDE' && ridePhase !== 'LONG_STOP') {
      wasAlignedRef.current = false;
      return;
    }
    if (!me || silenced || !compassFired) return;
    const aligned = rel < 5 || rel > 355;       // ±5° — комфортная зона наведения
    const outOfZone = rel > 12 && rel < 348;    // ±12° гистерезис (2.4× зоны)

    if (aligned && !wasAlignedRef.current) {
      wasAlignedRef.current = true;
      // Haptic уже сработал из rawHandler на полной частоте ~60 Hz.
      // priority: фраза-маяк должна звучать на КАЖДОМ пересечении вектора и не
      // глотаться 2-сек паузой MIN_GAP. Свой короткий гэп 700мс гасит спам,
      // если пересечения идут чаще (металлоискатель-бип, не очередь фраз).
      const now = Date.now();
      if (now - lastAheadAtRef.current >= 700) {
        lastAheadAtRef.current = now;
        const phrase =
          settings.lang === 'ru' ? 'Цель впереди' :
          settings.lang === 'de' ? 'Ziel voraus' : 'Target ahead';
        speak(phrase, settings.lang, settings.voiceURI, { priority: true });
      }
    } else if (outOfZone) {
      wasAlignedRef.current = false;
    }
  }, [rel, ridePhase, me, silenced, compassFired, settings.lang, settings.voiceURI]);

  // ── visibilitychange: при пробуждении только поддерживаем фоновое аудио.
  // НЕ произносим фразу на пробуждение экрана — это паразитный спам: телефон
  // часто будит экран (локскрин/уведомления) без намерения пользователя, а на
  // каждое такое пробуждение раньше озвучивалась навигация. Штатная каденция
  // (GPS-колбэк) озвучит когда придёт время, экран включён он или нет.
  useEffect(() => {
    const onVis = () => {
      if (document.visibilityState !== 'visible') return;
      resumeWakeAudio();
    };
    document.addEventListener('visibilitychange', onVis);
    return () => document.removeEventListener('visibilitychange', onVis);
  }, []);

  // ── Back-кнопка: pushState + popstate. На Arrived — выходим без вопроса.
  useEffect(() => {
    try {
      history.pushState({ vector: 'ride' }, '');
    } catch {
      // ignore
    }
    const onPop = () => {
      if (arrivedRef.current) {
        finishRideRef.current();
        return;
      }
      setShowQuitModal(true);
      try {
        history.pushState({ vector: 'ride' }, '');
      } catch {
        // ignore
      }
    };
    window.addEventListener('popstate', onPop);
    return () => window.removeEventListener('popstate', onPop);
  }, []);

  const sayNow = useCallback(() => {
    resumeWakeAudio();
    speakRef.current(true); // ручной голос — всегда, в обход min-gap
  }, []);

  function manualStop() {
    setShowQuitModal(true);
  }

  // Long-press peek (full-screen BigDial).
  const onDialDown = () => {
    longPressTimer.current = window.setTimeout(() => setPeek(true), 380);
  };
  const onDialUp = () => {
    if (longPressTimer.current) {
      window.clearTimeout(longPressTimer.current);
      longPressTimer.current = null;
    }
  };
  useEffect(() => {
    if (!peek) return;
    const id = window.setTimeout(() => setPeek(false), 2400);
    return () => window.clearTimeout(id);
  }, [peek]);

  function recenter() {
    if (me && mapRef.current) {
      // jumpTo вместо easeTo: следующий compass-tick через 60ms триггерит свой
      // easeTo bearing → прервал бы анимацию центровки. Snap нагляднее и проще.
      mapRef.current.jumpTo({
        center: [me.lng, me.lat],
        bearing: courseHeading,
        zoom: 15,
      });
      setAutoFollow(true);
    }
  }

  function handleQuitContinue() {
    setShowQuitModal(false);
  }

  return (
    <div
      onClick={() => {
        setChromeVisible(true);
        // iOS: AudioContext.resume() требует user gesture — подтянем при первом тапе.
        resumeWakeAudio();
      }}
      style={{ position: 'absolute', inset: 0, background: C.bg, color: C.ink, overflow: 'hidden' }}
    >
      <div ref={containerRef} style={{ position: 'absolute', inset: 0 }} />

      {/* LIVE / GPS LOST badge. Тап = метка в diag-лог (полевой дебаг): ткнул
          когда заметил косяк — в логе появляется MARK, по нему найду окружение. */}
      <div
        onClick={(e) => {
          e.stopPropagation();
          haptic('medium', settings.haptics);
          // Полный снимок голосового тракта — чтобы по тапу в момент тишины
          // увидеть ПОЧЕМУ молчит: sil=mute, int=0 (голос выкл в настройках),
          // arr=прибыл, pause=ручная пауза, sinceV=сколько назад был голос,
          // bat=исключён ли из Doze. Большой sinceV при норм. условиях = Doze.
          const sinceV = lastVoiceRef.current ? ((Date.now() - lastVoiceRef.current) / 1000).toFixed(0) : '?';
          dlog('MARK', `ph=${ridePhase} gpsLost=${gpsLost} sil=${silenced} int=${settings.intervalSec} arr=${arrived} pause=${manualPause} sinceV=${sinceV}s bat=${batteryExempt} wake=${isWakeAudioPlaying()}`);
        }}
        style={{
          position: 'absolute',
          top: 'calc(14px + env(safe-area-inset-top))',
          left: '50%',
          transform: 'translateX(-50%)',
          background: 'rgba(17,20,19,0.92)',
          backdropFilter: 'blur(8px)',
          border: `1px solid ${gpsLost ? C.danger : C.line2}`,
          borderRadius: 999,
          padding: '5px 12px',
          display: 'flex',
          alignItems: 'center',
          gap: 6,
          fontFamily: F_MONO,
          fontSize: 10,
          letterSpacing: '0.2em',
          color: gpsLost ? C.danger : C.ink,
          zIndex: 6,
          opacity: 1,
          transition: 'opacity 400ms, border-color 200ms, color 200ms',
        }}
      >
        <span
          style={{
            width: 6,
            height: 6,
            borderRadius: '50%',
            background: ridePhase === 'LONG_STOP' ? C.target : gpsLost ? C.danger : C.ok,
            boxShadow: `0 0 8px ${ridePhase === 'LONG_STOP' ? C.target : gpsLost ? C.danger : C.ok}`,
            animation: gpsLost || ridePhase === 'LONG_STOP' ? 'none' : 'liveBlink 1.6s ease-in-out infinite',
          }}
        />
        {ridePhase === 'LONG_STOP' ? 'PAUSED' : gpsLost ? 'GPS LOST' : 'LIVE'}
      </div>

      {/* Layer button (top-left) */}
      <div
        style={{
          position: 'absolute',
          top: 'calc(14px + env(safe-area-inset-top))',
          left: 12,
          zIndex: 6,
          opacity: 1,
          transition: 'opacity 400ms',
        }}
      >
        <button
          onClick={(e) => {
            e.stopPropagation();
            setLayerOpen((v) => !v);
          }}
          aria-label="layer"
          style={{
            width: 38,
            height: 38,
            background: 'rgba(17,20,19,0.92)',
            backdropFilter: 'blur(8px)',
            border: `1px solid ${layerOpen ? C.target : C.line2}`,
            borderRadius: 10,
            color: layerOpen ? C.target : C.ink,
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
          }}
        >
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
            <polygon points="2,8 12,3 22,8 12,13" />
            <polyline points="2,16 12,21 22,16" />
          </svg>
        </button>
        {layerOpen && (
          <LayerPopover
            layer={settings.layer}
            onPick={(l) => {
              onSettingsChange({ layer: l });
              setLayerOpen(false);
            }}
          />
        )}
      </div>

      {/* Mini-dial (top-right) */}
      <div
        onMouseDown={onDialDown}
        onMouseUp={onDialUp}
        onMouseLeave={onDialUp}
        onTouchStart={onDialDown}
        onTouchEnd={onDialUp}
        style={{
          position: 'absolute',
          top: 'calc(14px + env(safe-area-inset-top))',
          right: 12,
          opacity: 1,
          transition: 'opacity 400ms',
          zIndex: 6,
        }}
      >
        <MiniDial bearingRel={rel} near={near} />
      </div>

      {/* iOS heading permission banner */}
      {needPerm && chromeVisible && (
        <div
          onClick={(e) => e.stopPropagation()}
          style={{
            position: 'absolute',
            top: 'calc(70px + env(safe-area-inset-top))',
            left: 12,
            right: 12,
            background: 'rgba(11,13,12,0.96)',
            border: `1px solid ${C.line2}`,
            color: C.ink,
            padding: 14,
            borderRadius: 12,
            backdropFilter: 'blur(10px)',
            // Выше лок-оверлея (8), как батарейный: иначе при залоченном экране
            // баннер видим, но некликабелен — не закрыть и не разрешить.
            zIndex: 10,
            pointerEvents: 'auto',
          }}
        >
          <div style={{ display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', gap: 8, marginBottom: 4 }}>
            <div style={{ fontFamily: F_DISP, fontSize: 14, fontWeight: 600 }}>{t('perm.compass.title')}</div>
            <button
              onClick={() => { haptic('light', settings.haptics); setNeedPerm(false); }}
              aria-label={t('perm.hide')}
              style={{
                background: 'none', border: 'none', color: C.inkDim,
                fontSize: 20, lineHeight: 1, padding: '0 2px', cursor: 'pointer',
              }}
            >
              ×
            </button>
          </div>
          <div style={{ fontFamily: F_MONO, fontSize: 11, color: C.inkDim, letterSpacing: '0.04em', marginBottom: 10 }}>
            {t('perm.compass.body')}
          </div>
          <button
            onClick={grantHeading}
            style={{
              width: '100%',
              height: 44,
              background: C.target,
              color: '#fff',
              border: 'none',
              borderRadius: 10,
              fontFamily: F_DISP,
              fontWeight: 700,
              fontSize: 14,
            }}
          >
            {t('perm.allow')}
          </button>
        </div>
      )}

      {/* Battery optimization banner (Android Doze). Показывается только если
          приложение НЕ исключено из оптимизации батареи — иначе фоновый
          GPS-сервис замерзает при выключенном экране (в диагностике dt=316s). */}
      {/* Нет точной геолокации — объясняем, почему GPS нет, и ведём в
          настройки приложения. Выше оверлея блокировки: кнопка важнее. */}
      {needPrecise && !preciseBannerDismissed && chromeVisible && (
        <div
          onClick={(e) => e.stopPropagation()}
          style={{
            position: 'absolute',
            top: 'calc(70px + env(safe-area-inset-top))',
            left: 12,
            right: 12,
            background: 'rgba(11,13,12,0.96)',
            border: `1px solid ${C.danger}`,
            color: C.ink,
            padding: 14,
            borderRadius: 12,
            backdropFilter: 'blur(10px)',
            boxShadow: '0 4px 18px rgba(0,0,0,0.5)',
            zIndex: 10,
            pointerEvents: 'auto',
          }}
        >
          <div style={{ display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', gap: 8, marginBottom: 4 }}>
            <div style={{ fontFamily: F_DISP, fontSize: 14, fontWeight: 600 }}>
              {t(needPrecise === 'coarse' ? 'perm.precise.title' : 'perm.location.title')}
            </div>
            <button
              onClick={() => { haptic('light', settings.haptics); setPreciseBannerDismissed(true); }}
              aria-label={t('perm.hide')}
              style={{
                background: 'none', border: 'none', color: C.inkDim,
                fontSize: 20, lineHeight: 1, padding: '0 2px', cursor: 'pointer',
              }}
            >
              ×
            </button>
          </div>
          <div style={{ fontFamily: F_MONO, fontSize: 11, color: C.inkDim, letterSpacing: '0.04em', marginBottom: 10 }}>
            {t(needPrecise === 'coarse' ? 'perm.precise.body' : 'perm.location.body')}
          </div>
          <button
            onClick={() => { haptic('light', settings.haptics); void openAppSettings(); }}
            style={{
              width: '100%',
              height: 44,
              background: C.target,
              color: '#fff',
              border: 'none',
              borderRadius: 10,
              fontFamily: F_DISP,
              fontWeight: 700,
              fontSize: 14,
            }}
          >
            {t('perm.openSettings')}
          </button>
        </div>
      )}

      {batteryExempt === false && !batteryBannerDismissed && !batteryRequesting && chromeVisible
        && !(needPrecise && !preciseBannerDismissed) && (
        <div
          onClick={(e) => e.stopPropagation()}
          style={{
            position: 'absolute',
            top: 'calc(70px + env(safe-area-inset-top))',
            left: 12,
            right: 12,
            background: 'rgba(11,13,12,0.96)',
            border: `1px solid ${C.target}`,
            color: C.ink,
            padding: 14,
            borderRadius: 12,
            backdropFilter: 'blur(10px)',
            boxShadow: `0 4px 18px rgba(0,0,0,0.5), 0 0 12px ${C.glow}`,
            // Выше оверлея блокировки (8) и замка (9) — баннер энергосбережения
            // доступен даже при заблокированном экране (кнопка «Разрешить» важна).
            zIndex: 10,
            pointerEvents: 'auto',
          }}
        >
          <div style={{ display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', gap: 8, marginBottom: 4 }}>
            <div style={{ fontFamily: F_DISP, fontSize: 14, fontWeight: 600 }}>{t('perm.battery.title')}</div>
            <button
              onClick={() => { haptic('light', settings.haptics); setBatteryBannerDismissed(true); }}
              aria-label={t('perm.hide')}
              style={{
                background: 'none', border: 'none', color: C.inkDim,
                fontSize: 20, lineHeight: 1, padding: '0 2px', cursor: 'pointer',
              }}
            >
              ×
            </button>
          </div>
          <div style={{ fontFamily: F_MONO, fontSize: 11, color: C.inkDim, letterSpacing: '0.04em', marginBottom: 10 }}>
            {t('perm.battery.body')}
          </div>
          <button
            onClick={onRequestBattery}
            style={{
              width: '100%',
              height: 44,
              background: C.target,
              color: '#fff',
              border: 'none',
              borderRadius: 10,
              fontFamily: F_DISP,
              fontWeight: 700,
              fontSize: 14,
            }}
          >
            {t('perm.allow')}
          </button>
        </div>
      )}

      {/* Zoom badge — под layer-кнопкой слева сверху */}
      <div
        style={{
          position: 'absolute',
          left: 12,
          top: 'calc(60px + env(safe-area-inset-top))',
          background: 'rgba(17,20,19,0.92)',
          backdropFilter: 'blur(8px)',
          border: `1px solid ${C.line2}`,
          borderRadius: 8,
          padding: '4px 9px',
          fontFamily: F_MONO,
          fontSize: 11,
          fontWeight: 600,
          color: C.target,
          letterSpacing: '0.08em',
          fontVariantNumeric: 'tabular-nums',
          zIndex: 6,
          pointerEvents: 'none',
          minWidth: 38,
          textAlign: 'center',
        }}
      >
        Z{mapZoom}
      </div>

      {/* Оверлей блокировки: при lockView перехватывает касания ВСЕХ кнопок и
          жестов карты. Прозрачный — наведение под ним видно. Сам замок (zIndex 9)
          выше оверлея, остаётся доступен для разблокировки. Скрыт при модалках
          финиша/выхода, чтобы они были нажимаемы. */}
      {lockView && me && !arrived && !showQuitModal && (
        <div
          onContextMenu={(e) => e.preventDefault()}
          style={{
            position: 'absolute',
            inset: 0,
            zIndex: 8,
            touchAction: 'none',
            background: 'transparent',
          }}
        />
      )}

      {/* Lock view toggle — слева от центровки */}
      {me && (
        <button
          onClick={(e) => {
            e.stopPropagation();
            haptic('light', settings.haptics);
            setLockView((prev) => {
              const next = !prev;
              // При входе в блокировку — сброс на стандартный масштаб + наведение.
              if (next) recenter();
              return next;
            });
          }}
          aria-label="lock view"
          style={{
            position: 'absolute',
            right: 72, // 14 + 48 + 10 — слева от ⊕
            bottom: 'calc(180px + env(safe-area-inset-bottom))',
            width: 48,
            height: 48,
            background: lockView ? 'rgba(72,222,148,0.16)' : 'rgba(11,13,12,0.9)',
            border: `1px solid ${lockView ? C.ok : C.line2}`,
            color: lockView ? C.ok : C.inkDim,
            borderRadius: 999,
            backdropFilter: 'blur(8px)',
            boxShadow: lockView
              ? `0 4px 14px rgba(0,0,0,0.4),0 0 10px ${C.okGlow}`
              : '0 4px 14px rgba(0,0,0,0.4)',
            // Поверх оверлея блокировки (zIndex 8) — кнопка остаётся доступной.
            zIndex: 9,
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            padding: 0,
          }}
        >
          {lockView ? (
            // Замок закрыт
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
              <rect x="4" y="11" width="16" height="10" rx="2" />
              <path d="M8 11V7a4 4 0 0 1 8 0v4" />
            </svg>
          ) : (
            // Замок открыт
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
              <rect x="4" y="11" width="16" height="10" rx="2" />
              <path d="M8 11V7a4 4 0 0 1 7.5-2" />
            </svg>
          )}
        </button>
      )}

      {/* Recenter FAB — всегда видна (когда есть GPS).
          Подсвечивается когда autoFollow выключен — показатель «нажми чтоб вернуться». */}
      {me && (
        <button
          onClick={(e) => {
            e.stopPropagation();
            recenter();
          }}
          aria-label="recenter"
          style={{
            position: 'absolute',
            right: 14,
            bottom: 'calc(180px + env(safe-area-inset-bottom))',
            width: 48,
            height: 48,
            background: !autoFollow ? 'rgba(11,13,12,0.9)' : 'rgba(11,13,12,0.85)',
            border: `1px solid ${!autoFollow ? C.target : C.line2}`,
            color: !autoFollow ? C.target : C.inkDim,
            borderRadius: 999,
            backdropFilter: 'blur(8px)',
            boxShadow: !autoFollow
              ? `0 4px 14px rgba(0,0,0,0.4),0 0 12px ${C.glow}`
              : '0 4px 14px rgba(0,0,0,0.4)',
            zIndex: 5,
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            padding: 0,
          }}
        >
          {/* Crosshair icon — центровка */}
          <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
            <circle cx="12" cy="12" r="3" />
            <circle cx="12" cy="12" r="8" />
            <line x1="12" y1="2" x2="12" y2="5" />
            <line x1="12" y1="19" x2="12" y2="22" />
            <line x1="2" y1="12" x2="5" y2="12" />
            <line x1="19" y1="12" x2="22" y2="12" />
          </svg>
        </button>
      )}

      {/* Settings (нет в спеке топ-бара — оставлю слева внизу) */}
      <button
        onClick={(e) => {
          e.stopPropagation();
          onSettings();
        }}
        aria-label="settings"
        style={{
          position: 'absolute',
          left: 12,
          bottom: 'calc(180px + env(safe-area-inset-bottom))',
          width: 40,
          height: 40,
          background: 'rgba(17,20,19,0.85)',
          backdropFilter: 'blur(8px)',
          border: `1px solid ${C.line2}`,
          borderRadius: 10,
          color: C.ink,
          fontSize: 16,
          zIndex: 5,
          opacity: 1,
          transition: 'opacity 400ms',
        }}
      >
        ⚙
      </button>

      {/* Info strip — всегда видна: скорость · пройдено · время | 🔊 таймер */}
      <div
        style={{
          position: 'absolute',
          left: 0,
          right: 0,
          bottom: `calc(76px + env(safe-area-inset-bottom))`,
          height: 28,
          background: 'rgba(11,13,12,0.92)',
          borderTop: `1px solid ${C.line}`,
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          padding: '0 14px',
          zIndex: 6,
          fontFamily: F_MONO,
          fontSize: 11,
          letterSpacing: '0.07em',
          color: C.inkDim,
          fontVariantNumeric: 'tabular-nums',
        }}
      >
        {/* Левая часть: скорость · пройдено · время  ИЛИ  статус наведения.
            LONG_STOP — тот же режим наведения что PRE_RIDE (компас крутит
            карту), поэтому подсказка «наведите на цель» показывается в обоих. */}
        <span>
          {ridePhase === 'PRE_RIDE' || ridePhase === 'LONG_STOP' ? (
            <>
              {!me
                ? t('ride.waitGps')
                : ridePhase === 'LONG_STOP'
                ? t('ride.stoppedMove')
                : t('ride.moveAuto')}
            </>
          ) : (
            <>
              {liveSpeed.v}&thinsp;{liveSpeed.u}
              <span style={{ color: C.line2, margin: '0 5px' }}>·</span>
              {riddenFmt.v}&thinsp;{riddenFmt.u}
              <span style={{ color: C.line2, margin: '0 5px' }}>·</span>
              {fmtTime(time)}
            </>
          )}
        </span>

        {/* Правая часть: таймер до голоса (только если активен) */}
        {nextVoiceSec !== null && (
          <span style={{ display: 'flex', alignItems: 'center', gap: 5 }}>
            <svg width="10" height="10" viewBox="0 0 24 24" fill="none"
              stroke={nextVoiceSec <= 5 ? C.target : C.inkDim} strokeWidth="2.5">
              <path d="M3 10v4h4l5 5V5l-5 5H3z" /><path d="M16 8a5 5 0 010 8" />
            </svg>
            <span style={{ color: nextVoiceSec <= 5 ? C.target : C.inkDim, fontWeight: 600 }}>
              {fmtCountdown(nextVoiceSec)}
            </span>
          </span>
        )}
      </div>

      {/* HUD bar — над info strip */}
      <div
        style={{
          position: 'absolute',
          left: 0,
          right: 0,
          bottom: `calc(76px + 28px + env(safe-area-inset-bottom))`,
          background: 'rgba(11,13,12,0.92)',
          backdropFilter: 'blur(10px)',
          borderTop: `1px solid ${C.line}`,
          display: 'flex',
          zIndex: 6,
        }}
      >
        {ridePhase === 'PRE_RIDE' || ridePhase === 'LONG_STOP' ? (
          <TargetingHud
            dist={dist}
            clockHM={clockHM}
            rel={rel}
            mePresent={!!me}
          />
        ) : (
          <>
            <HudCell label={t('ride.toTarget')} value={dist.v} unit={dist.u} />
            <HudCell label={t('ride.atClock')} value={clockHM} accent />
            <HudCell label={t('ride.eta')} value={etaMin == null ? '—' : String(etaMin)} unit={etaMin == null ? '' : t('common.min')} />
          </>
        )}
      </div>

      {/* Toolbar 4 buttons */}
      <Toolbar
        stopped={ridePhase === 'PRE_RIDE' || ridePhase === 'LONG_STOP'}
        silenced={silenced}
        onPause={() => {
          haptic('medium', settings.haptics);
          resumeWakeAudio();
          // PLAY/PAUSE = ручной обгон автодетекта state-машины.
          // «Не едем» → forceRiding; «едем» → forceLongStop.
          const m = machineRef.current;
          const now = Date.now();
          const stopped = m.phase === 'PRE_RIDE' || m.phase === 'LONG_STOP';
          const { nextState, signal } = stopped
            ? forceRiding(m, now)
            : forceLongStop(m, me ?? m.anchorPoint ?? { lat: 0, lng: 0 }, now);
          machineRef.current = nextState;
          setRidePhase(nextState.phase);
          setManualPause(nextState.phase === 'LONG_STOP' && nextState.manualStop);
          if (signal) transitionHandlerRef.current(signal);
        }}
        onSay={() => {
          haptic('light', settings.haptics);
          sayNow();
        }}
        onMute={() => {
          haptic('light', settings.haptics);
          setSilenced((v) => !v);
          // Глушим текущую речь при включении mute. stopSpeaking() —
          // платформо-зависимо: на APK останавливает нативный TTS (раньше
          // speechSynthesis.cancel() там был no-op → фраза договаривала).
          if (!silenced) stopSpeaking();
        }}
        onStop={() => {
          haptic('heavy', settings.haptics);
          manualStop();
        }}
      />

      {/* Long-press peek */}
      {peek && (
        <div
          onClick={() => setPeek(false)}
          style={{
            position: 'fixed',
            inset: 0,
            background: 'rgba(8,10,9,0.92)',
            backdropFilter: 'blur(6px)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            zIndex: 200,
            animation: 'fadeIn 220ms ease',
          }}
        >
          <BigDial bearingRel={rel} clockText={clockHM} near={near} />
        </div>
      )}

      {/* Unified ride modal — manual stop or arrived */}
      {(showQuitModal || arrived) && (
        <RideModal
          arrived={arrived}
          ridden={ridden}
          time={time}
          avgMps={avgMps}
          maxMps={speedMaxRef.current}
          name={tripName}
          onName={setTripName}
          units={settings.units}
          targetName={targetName}
          target={target}
          trail={trailRef.current}
          onFinish={() => {
            setShowQuitModal(false);
            finishRide();
          }}
          onNewTarget={() => {
            setShowQuitModal(false);
            haptic('medium', settings.haptics);
            persistTrip(); // гарантируем сохранение + id, чтобы продолжение дописало в ТУ ЖЕ запись
            clearArrivedRide(); // поездка продолжается — отметку прибытия снять
            const tr = trailRef.current;
            const wp = me ? [...contWaypoints, me] : contWaypoints;
            onContinuePick(tr, ridden, time, speedMaxRef.current, wp, savedTripIdRef.current, tripNameRef.current);
          }}
          onGoHome={
            trailRef.current.length > 0
              ? () => {
                  setShowQuitModal(false);
                  haptic('medium', settings.haptics);
                  persistTrip();
                  clearArrivedRide(); // поездка продолжается — отметку прибытия снять
                  const tr = trailRef.current;
                  const wp = me ? [...contWaypoints, me] : contWaypoints;
                  onContinueHome(tr, ridden, time, speedMaxRef.current, wp, savedTripIdRef.current, tripNameRef.current);
                }
              : null
          }
          onContinue={arrived ? null : () => {
            haptic('light', settings.haptics);
            handleQuitContinue();
          }}
        />
      )}

    </div>
  );
}

// ───────────────────────────────────────────────────────────────────────────

/**
 * TargetingHud — показывается в PRE_RIDE и LONG_STOP вместо обычного HUD.
 *
 * Стрелка «вы» всегда = компас (ориентация телефона).
 * Пользователь вращает телефон пока стрелка не совпадёт с вектором к цели →
 * HUD показывает «↑ прямо!» + голос «Цель впереди» (из родителя).
 */
function TargetingHud({
  dist,
  clockHM,
  rel,
  mePresent,
}: {
  dist: { v: string; u: string };
  clockHM: string;
  rel: number;
  mePresent: boolean;
}) {
  const aligned = rel < 2 || rel > 358;   // ±2° — синхронно с голосовым триггером
  const turnRight = !aligned && rel <= 180;

  return (
    <div
      style={{
        flex: 1,
        display: 'flex',
        alignItems: 'center',
        padding: '8px 16px',
        gap: 12,
        minHeight: 58,
      }}
    >
      {/* Левая секция: дистанция */}
      <div style={{ minWidth: 64 }}>
        <div
          style={{
            fontFamily: F_MONO,
            fontSize: 9,
            letterSpacing: '0.18em',
            color: C.inkDim,
            textTransform: 'uppercase',
            marginBottom: 3,
          }}
        >
          {t('ride.distLabel')}
        </div>
        <div
          style={{
            fontFamily: F_MONO,
            fontSize: 20,
            fontWeight: 700,
            color: C.ink,
            letterSpacing: '-0.02em',
            fontVariantNumeric: 'tabular-nums',
          }}
        >
          {mePresent ? dist.v : '—'}
          {mePresent && (
            <span style={{ fontSize: 11, color: C.inkDim, fontWeight: 500, marginLeft: 2 }}>
              {dist.u}
            </span>
          )}
        </div>
      </div>

      {/* Разделитель */}
      <div style={{ width: 1, alignSelf: 'stretch', background: C.line }} />

      {/* Правая секция: наведение */}
      <div style={{ flex: 1 }}>
        <div
          style={{
            fontFamily: F_MONO,
            fontSize: 9,
            letterSpacing: '0.18em',
            color: C.inkDim,
            textTransform: 'uppercase',
            marginBottom: 3,
          }}
        >
          {t('ride.aimLabel')}
        </div>

        {!mePresent ? (
          <div style={{ fontFamily: F_MONO, fontSize: 12, color: C.inkDim, letterSpacing: '0.04em' }}>
            {t('ride.waitGps2')}
          </div>
        ) : aligned ? (
          /* Стрелка совпала с вектором → голос уже сказан родителем */
          <div
            style={{
              fontFamily: F_MONO,
              fontSize: 20,
              fontWeight: 700,
              color: C.ok,
              letterSpacing: '-0.01em',
              animation: 'liveBlink 1.6s ease-in-out infinite',
            }}
          >
            {t('ride.straight')}
          </div>
        ) : (
          /* Подсказка куда повернуть */
          <div style={{ display: 'flex', alignItems: 'baseline', gap: 8 }}>
            <div
              style={{
                fontFamily: F_MONO,
                fontSize: 20,
                fontWeight: 700,
                color: C.target,
                letterSpacing: '-0.01em',
                fontVariantNumeric: 'tabular-nums',
              }}
            >
              {clockHM}
            </div>
            <div
              style={{
                fontFamily: F_MONO,
                fontSize: 11,
                color: C.inkDim,
                letterSpacing: '0.04em',
              }}
            >
              {turnRight ? t('ride.right') : t('ride.left')}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

function HudCell({ label, value, unit, accent }: { label: string; value: string; unit?: string; accent?: boolean }) {
  return (
    <div style={{ flex: 1, padding: '10px 4px', textAlign: 'center', borderLeft: `1px solid ${C.line}` }}>
      <div
        style={{
          fontFamily: F_MONO,
          fontSize: 9,
          letterSpacing: '0.2em',
          color: C.inkDim,
          textTransform: 'uppercase',
        }}
      >
        {label}
      </div>
      <div
        style={{
          fontFamily: F_MONO,
          fontSize: 22,
          fontWeight: 700,
          color: accent ? C.target : C.ink,
          letterSpacing: '-0.02em',
          marginTop: 3,
          fontVariantNumeric: 'tabular-nums',
        }}
      >
        {value}
        {unit && <span style={{ fontFamily: F_MONO, fontSize: 12, color: C.inkDim, fontWeight: 500, marginLeft: 2 }}>{unit}</span>}
      </div>
    </div>
  );
}

function fmtCountdown(sec: number): string {
  const m = Math.floor(sec / 60);
  const s = sec % 60;
  if (m > 0) return `${m}:${String(s).padStart(2, '0')}`;
  return `0:${String(s).padStart(2, '0')}`;
}

function Toolbar({
  stopped,
  silenced,
  onPause,
  onSay,
  onMute,
  onStop,
}: {
  stopped: boolean;
  silenced: boolean;
  onPause: () => void;
  onSay: () => void;
  onMute: () => void;
  onStop: () => void;
}) {
  return (
    <div
      onClick={(e) => e.stopPropagation()}
      style={{
        position: 'absolute',
        left: 0,
        right: 0,
        bottom: 0,
        height: `calc(76px + env(safe-area-inset-bottom))`,
        background: 'rgba(11,13,12,0.96)',
        borderTop: `1px solid ${C.line}`,
        display: 'flex',
        zIndex: 7,
        paddingBottom: 'env(safe-area-inset-bottom)',
      }}
    >
      <ToolButton onClick={onPause} active={stopped} label={stopped ? t('ride.play') : t('ride.pause')}>
        {stopped ? (
          <svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor">
            <polygon points="6,4 20,12 6,20" />
          </svg>
        ) : (
          <svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor">
            <rect x="6" y="4" width="4" height="16" />
            <rect x="14" y="4" width="4" height="16" />
          </svg>
        )}
      </ToolButton>
      <ToolButton onClick={onSay} label={t('ride.voice')}>
        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
          <path d="M3 10v4h4l5 5V5l-5 5H3z" />
          <path d="M16 8a5 5 0 010 8" />
        </svg>
      </ToolButton>
      <ToolButton onClick={onMute} active={silenced} label={t('ride.mute')}>
        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
          <path d="M3 10v4h4l5 5V5l-5 5H3z" />
          <line x1="22" y1="9" x2="16" y2="15" />
          <line x1="16" y1="9" x2="22" y2="15" />
        </svg>
      </ToolButton>
      <button
        onClick={onStop}
        style={{
          flex: 1,
          background: 'rgba(201,58,26,0.14)',
          border: 'none',
          borderLeft: `1px solid ${C.line}`,
          color: C.danger,
          display: 'flex',
          flexDirection: 'column',
          alignItems: 'center',
          justifyContent: 'center',
          gap: 3,
          fontFamily: F_MONO,
          fontSize: 9,
          letterSpacing: '0.2em',
          textTransform: 'uppercase',
          fontWeight: 700,
        }}
      >
        <svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor">
          <rect x="6" y="6" width="12" height="12" />
        </svg>
        {t('ride.stop')}
      </button>
    </div>
  );
}

function ToolButton({
  onClick,
  active,
  label,
  children,
}: {
  onClick: () => void;
  active?: boolean;
  label: string;
  children: React.ReactNode;
}) {
  return (
    <button
      onClick={onClick}
      style={{
        flex: 1,
        background: 'transparent',
        border: 'none',
        color: active ? C.target : C.ink,
        display: 'flex',
        flexDirection: 'column',
        alignItems: 'center',
        justifyContent: 'center',
        gap: 3,
        fontFamily: F_MONO,
        fontSize: 9,
        letterSpacing: '0.2em',
        textTransform: 'uppercase',
      }}
    >
      {children}
      {label}
    </button>
  );
}

// QuitModal removed — replaced by unified RideModal

function LayerPopover({
  layer,
  onPick,
}: {
  layer: Parameters<typeof styleFor>[0];
  onPick: (l: Parameters<typeof styleFor>[0]) => void;
}) {
  const items: Array<{ v: Parameters<typeof styleFor>[0]; l: string }> = [
    { v: 'std', l: t('layer.std') },
    { v: 'sat', l: t('layer.sat') },
    { v: 'topo', l: t('layer.topo') },
    { v: 'tour', l: t('layer.tour') },
  ];
  return (
    <div
      onClick={(e) => e.stopPropagation()}
      style={{
        position: 'absolute',
        left: 0,
        top: 46,
        width: 140,
        background: 'rgba(11,13,12,0.96)',
        backdropFilter: 'blur(10px)',
        border: `1px solid ${C.line2}`,
        borderRadius: 12,
        padding: 4,
        boxShadow: '0 4px 14px rgba(0,0,0,0.5)',
      }}
    >
      {items.map((it) => {
        const active = layer === it.v;
        return (
          <button
            key={it.v}
            onClick={() => onPick(it.v)}
            style={{
              display: 'block',
              width: '100%',
              textAlign: 'left',
              padding: '8px 10px',
              borderRadius: 8,
              border: 'none',
              background: active ? C.target : 'transparent',
              color: active ? '#fff' : C.ink,
              fontFamily: F_MONO,
              fontSize: 11,
              fontWeight: active ? 700 : 500,
              letterSpacing: '0.08em',
              textTransform: 'uppercase',
            }}
          >
            {it.l}
          </button>
        );
      })}
    </div>
  );
}

/**
 * RideModal — единая модалка для ручного стопа и прибытия.
 * arrived=true  → заголовок «Прибыли!», мини-карта, статистика, имя поездки, 3 кнопки
 * arrived=false → заголовок «Остановка», статистика, 4 кнопки (+ «Продолжить»)
 */
function RideModal({
  arrived,
  ridden,
  time,
  avgMps,
  maxMps,
  name,
  onName,
  units,
  targetName,
  target,
  trail,
  onFinish,
  onNewTarget,
  onGoHome,
  onContinue,
}: {
  arrived: boolean;
  ridden: number;
  time: number;
  avgMps: number;
  maxMps: number;
  name: string;
  onName: (s: string) => void;
  units: 'metric' | 'imperial';
  targetName: string | null;
  target: LatLng;
  trail: TrailPoint[];
  onFinish: () => void;
  onNewTarget: () => void;
  onGoHome: (() => void) | null;
  onContinue: (() => void) | null;
}) {
  const dist = fmtDist(ridden, units);
  const avg = fmtSpeed(avgMps, units);
  const max = fmtSpeed(maxMps, units);
  const miniMapRef = useRef<HTMLDivElement | null>(null);
  const mlMapRef = useRef<MlMap | null>(null);
  const frozenTrail = useRef(trail);
  const frozenTarget = useRef(target);

  // Мини-карта — только при arrived (при ручном стопе не нужна).
  useEffect(() => {
    if (!arrived) return;
    if (!miniMapRef.current || mlMapRef.current) return;
    const tr = frozenTrail.current;
    const tg = frozenTarget.current;
    const m = new maplibregl.Map({
      container: miniMapRef.current,
      style: styleFor('sat'),
      center: [tg.lng, tg.lat],
      zoom: 13,
      attributionControl: false,
      interactive: false,
    });
    mlMapRef.current = m;

    const lastTrailPt = tr.length > 0 ? tr[tr.length - 1] : null;

    // Маркер цели — DOM.
    const tgEl = document.createElement('div');
    tgEl.style.cssText = `width:22px;height:22px;border-radius:50%;background:${C.target};border:3px solid #fff;box-shadow:0 0 0 2px ${C.target},0 0 12px ${C.glow};pointer-events:none`;
    new maplibregl.Marker({ element: tgEl, anchor: 'center' }).setLngLat([tg.lng, tg.lat]).addTo(m);

    // Маркер старта.
    if (tr.length > 0) {
      const stEl = document.createElement('div');
      stEl.style.cssText = `width:14px;height:14px;border-radius:50%;background:${C.ok};border:2px solid #fff;box-shadow:0 0 8px ${C.okGlow};pointer-events:none`;
      new maplibregl.Marker({ element: stEl, anchor: 'center' }).setLngLat([tr[0].lng, tr[0].lat]).addTo(m);
    }

    m.on('load', () => {
      if (tr.length > 1) {
        m.addSource('trip', { type: 'geojson', data: { type: 'Feature', geometry: { type: 'LineString', coordinates: tr.map(p => [p.lng, p.lat]) }, properties: {} } });
        m.addLayer({ id: 'trip-line', type: 'line', source: 'trip', paint: { 'line-color': C.ok, 'line-width': 3, 'line-opacity': 0.9, 'line-dasharray': [2, 3] }, layout: { 'line-cap': 'round', 'line-join': 'round' } });
      }
      if (lastTrailPt) {
        m.addSource('vector', { type: 'geojson', data: { type: 'Feature', geometry: { type: 'LineString', coordinates: [[lastTrailPt.lng, lastTrailPt.lat], [tg.lng, tg.lat]] }, properties: {} } });
        m.addLayer({ id: 'vector-line', type: 'line', source: 'vector', paint: { 'line-color': C.target, 'line-width': 2.5, 'line-opacity': 0.85, 'line-dasharray': [3, 3] } });
      }
      m.addSource('target-pt', { type: 'geojson', data: { type: 'Feature', geometry: { type: 'Point', coordinates: [tg.lng, tg.lat] }, properties: {} } });
      m.addLayer({ id: 'target-halo', type: 'circle', source: 'target-pt', paint: { 'circle-radius': 18, 'circle-color': 'transparent', 'circle-stroke-width': 2, 'circle-stroke-color': C.target, 'circle-stroke-opacity': 0.65 } });
      m.addLayer({ id: 'target-dot', type: 'circle', source: 'target-pt', paint: { 'circle-radius': 7, 'circle-color': C.target, 'circle-stroke-width': 2, 'circle-stroke-color': C.bg, 'circle-opacity': 0.95 } });
      if (tr.length > 0) {
        const start = tr[0];
        m.addSource('start-pt', { type: 'geojson', data: { type: 'Feature', geometry: { type: 'Point', coordinates: [start.lng, start.lat] }, properties: {} } });
        m.addLayer({ id: 'start-dot', type: 'circle', source: 'start-pt', paint: { 'circle-radius': 6, 'circle-color': C.ok, 'circle-stroke-width': 2, 'circle-stroke-color': C.bg } });
      }
    });

    if (tr.length > 0) {
      const lngs = [tg.lng, ...tr.map(p => p.lng)];
      const lats = [tg.lat, ...tr.map(p => p.lat)];
      m.fitBounds([[Math.min(...lngs), Math.min(...lats)], [Math.max(...lngs), Math.max(...lats)]], { padding: 32, animate: false, maxZoom: 16 });
    }
    return () => { m.remove(); mlMapRef.current = null; };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [arrived]);

  return (
    <div
      onClick={(e) => e.stopPropagation()}
      style={{
        position: 'absolute',
        inset: 0,
        background: C.bg,
        zIndex: 50,
        display: 'flex',
        flexDirection: 'column',
        alignItems: 'center',
        padding: '32px 24px calc(24px + env(safe-area-inset-bottom))',
        animation: 'fadeIn 280ms ease',
      }}
    >
      <div style={{ flex: 1, minHeight: 8 }} />

      {/* Mini-map — только при arrived */}
      {arrived && (
        <div
          style={{
            position: 'relative',
            width: '100%',
            maxWidth: 360,
            height: 180,
            borderRadius: 14,
            overflow: 'hidden',
            border: `1px solid ${C.line2}`,
            marginBottom: 14,
          }}
        >
          <div ref={miniMapRef} style={{ position: 'absolute', inset: 0 }} />
          <div
            style={{
              position: 'absolute',
              top: 8,
              right: 8,
              width: 32,
              height: 32,
              borderRadius: '50%',
              background: C.target,
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              boxShadow: `0 0 16px ${C.glow}`,
            }}
          >
            <span style={{ fontSize: 18, color: '#fff' }}>✓</span>
          </div>
        </div>
      )}

      <div style={{ fontFamily: F_DISP, fontSize: 28, fontWeight: 600, marginBottom: 4 }}>
        {arrived ? t('modal.arrived') : t('modal.stopped')}
      </div>
      {targetName && (
        <div style={{ fontFamily: F_MONO, fontSize: 11, letterSpacing: '0.1em', color: C.inkDim, marginBottom: 16 }}>
          {targetName}
        </div>
      )}

      {/* Summary grid */}
      <div
        style={{
          display: 'grid',
          gridTemplateColumns: '1fr 1fr',
          gap: 10,
          width: '100%',
          maxWidth: 360,
          marginBottom: 14,
        }}
      >
        <Stat label={t('modal.time')} value={fmtTime(time)} />
        <Stat label={t('modal.distance')} value={`${dist.v} ${dist.u}`} />
        <Stat label={t('modal.avg')} value={`${avg.v} ${avg.u}`} />
        <Stat label={t('modal.max')} value={`${max.v} ${max.u}`} />
      </div>

      {/* Имя поездки — только при arrived */}
      {arrived && (
        <input
          value={name}
          placeholder={t('modal.tripName')}
          onChange={(e) => onName(e.target.value)}
          style={{
            width: '100%',
            maxWidth: 360,
            height: 44,
            background: C.bg2,
            color: C.ink,
            border: `1px solid ${C.line2}`,
            borderRadius: 10,
            padding: '0 12px',
            fontFamily: F_DISP,
            fontSize: 13,
            marginBottom: 14,
          }}
        />
      )}

      {/* Buttons */}
      <div style={{ display: 'flex', gap: 8, width: '100%', maxWidth: 360, marginBottom: 8 }}>
        <button
          onClick={onFinish}
          style={{
            flex: 1,
            height: 48,
            background: C.bg2,
            color: C.ink,
            border: `1px solid ${C.line2}`,
            borderRadius: 10,
            fontFamily: F_DISP,
            fontSize: 14,
            fontWeight: 600,
          }}
        >
          {t('modal.finish')}
        </button>
        <button
          onClick={onNewTarget}
          style={{
            flex: 1,
            height: 48,
            background: C.target,
            color: '#fff',
            border: 'none',
            borderRadius: 10,
            fontFamily: F_DISP,
            fontSize: 14,
            fontWeight: 700,
            boxShadow: `0 0 24px ${C.glow}`,
          }}
        >
          {t('modal.newTarget')}
        </button>
      </div>

      {onGoHome && (
        <button
          onClick={onGoHome}
          style={{
            width: '100%',
            maxWidth: 360,
            height: 44,
            background: 'transparent',
            color: C.ok,
            border: `1px dashed ${C.ok}`,
            borderRadius: 10,
            fontFamily: F_DISP,
            fontSize: 13,
            fontWeight: 600,
            marginBottom: 8,
          }}
        >
          {t('modal.goHome')}
        </button>
      )}

      {/* Продолжить — только при ручном стопе */}
      {onContinue && (
        <button
          onClick={onContinue}
          style={{
            width: '100%',
            maxWidth: 360,
            height: 44,
            background: 'transparent',
            color: C.inkDim,
            border: `1px solid ${C.line}`,
            borderRadius: 10,
            fontFamily: F_DISP,
            fontSize: 13,
            fontWeight: 500,
          }}
        >
          {t('modal.continue')}
        </button>
      )}
      <div style={{ flex: 1 }} />
    </div>
  );
}

function Stat({ label, value }: { label: string; value: string }) {
  return (
    <div
      style={{
        padding: '10px 12px',
        background: C.bg2,
        border: `1px solid ${C.line}`,
        borderRadius: 10,
      }}
    >
      <div style={{ fontFamily: F_MONO, fontSize: 9, letterSpacing: '0.16em', color: C.inkDim, textTransform: 'uppercase' }}>
        {label}
      </div>
      <div
        style={{
          fontFamily: F_MONO,
          fontSize: 18,
          fontWeight: 700,
          color: C.ink,
          marginTop: 2,
          fontVariantNumeric: 'tabular-nums',
        }}
      >
        {value}
      </div>
    </div>
  );
}
