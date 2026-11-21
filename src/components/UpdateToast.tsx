import { C, F_MONO } from '../theme';
import { t } from '../lib/i18n';

/**
 * Полоска «есть обновление». Используется дважды с разным текстом: для веб-части
 * (новый service worker) и для мягкого обновления приложения из Google Play.
 *
 * Полоска висит НАД нижней карточкой экрана, а не поверх неё. Нижняя карточка
 * («Тапните по карте» / «Старт →» на PickScreen, кнопка кэша на CacheScreen)
 * стоит на `12px + safe-area`, вспомогательные ряды — на 96px и 140px. Пока
 * полоска сидела на 20px, она накрывала главную кнопку и перехватывала тап:
 * человек с готовым обновлением не мог начать поездку, не перезапустившись.
 *
 * `onDismiss` обязателен везде, где полоску нельзя переждать: без него у неё
 * нет ни крестика, ни другого выхода, и единственным способом убрать её с
 * экрана остаётся согласиться на перезапуск.
 */
export default function UpdateToast({
  onApply,
  onDismiss,
  labelKey = 'update.available',
  actionKey = 'update.apply',
}: {
  onApply: () => void;
  onDismiss?: () => void;
  labelKey?: string;
  actionKey?: string;
}) {
  return (
    <div
      role="status"
      style={{
        position: 'fixed',
        left: '50%',
        bottom: 'calc(200px + env(safe-area-inset-bottom))',
        transform: 'translateX(-50%)',
        zIndex: 9999,
        display: 'flex',
        alignItems: 'center',
        gap: 12,
        padding: '10px 14px',
        borderRadius: 12,
        background: 'rgba(11,13,12,0.94)',
        border: `1px solid ${C.line2}`,
        color: C.ink,
        fontFamily: F_MONO,
        fontSize: 11,
        letterSpacing: '0.08em',
        backdropFilter: 'blur(8px)',
        boxShadow: '0 4px 14px rgba(0,0,0,0.4)',
        animation: 'fadeUp 240ms ease',
      }}
    >
      <span style={{ textTransform: 'uppercase' }}>{t(labelKey)}</span>
      <button
        onClick={onApply}
        style={{
          border: 'none',
          background: C.target,
          color: C.targetInk,
          fontWeight: 700,
          fontFamily: F_MONO,
          fontSize: 11,
          letterSpacing: '0.08em',
          padding: '6px 12px',
          borderRadius: 8,
        }}
      >
        {t(actionKey)}
      </button>
      {onDismiss && (
        <button
          onClick={onDismiss}
          aria-label={t('update.dismiss')}
          style={{
            border: 'none',
            background: 'transparent',
            color: C.inkDim,
            fontFamily: F_MONO,
            fontSize: 14,
            lineHeight: 1,
            padding: '6px 2px 6px 0',
            cursor: 'pointer',
          }}
        >
          ×
        </button>
      )}
    </div>
  );
}
