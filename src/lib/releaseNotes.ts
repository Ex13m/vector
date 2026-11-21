// Короткие юзер-френдли хайлайты последнего релиза для модалки «Что нового».
// Обновлять при бампе версии (заголовок версии берётся из __APP_VERSION__).
// Технический разбор — в CHANGELOG.md; здесь — простым языком, на 3 языках.

import type { UiLang } from './i18n';

export const RELEASE_NOTES: Record<UiLang, string[]> = {
  ru: [
    '🔔 Во время поездки в шторке видно уведомление Vector — тап возвращает в приложение',
    '⬆️ Полоска «Обновление готово» больше не закрывает «Старт» и убирается крестиком',
    '🧭 В строке состояния — значок компаса вместо белого квадрата',
    '💳 Ошибки оплаты Google Play — на языке приложения',
  ],
  en: [
    '🔔 During a ride Vector shows a notification in the shade — a tap brings you back',
    '⬆️ The “Update ready” strip no longer covers Start and closes with ×',
    '🧭 The status bar shows a compass instead of a white square',
    '💳 Google Play payment errors now speak the app’s language',
  ],
  de: [
    '🔔 Während der Fahrt zeigt Vector eine Benachrichtigung — Tippen bringt dich zurück',
    '⬆️ Der Streifen „Update bereit“ verdeckt Start nicht mehr und schließt sich mit ×',
    '🧭 Die Statusleiste zeigt einen Kompass statt eines weißen Quadrats',
    '💳 Zahlungsfehler von Google Play erscheinen in der Sprache der App',
  ],
};
