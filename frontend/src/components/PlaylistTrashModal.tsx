import React, { useEffect, useState } from 'react';
import { Trash2, RotateCcw, X, Music2, Loader2, Clock, AlertTriangle } from 'lucide-react';
import { TrashedPlaylist } from '../types';
import { apiRequest } from '../api/client';
import { toast, confirmDialog } from '../store/toastStore';
import { useI18nStore, formatTrackCount } from '../store/i18nStore';

interface PlaylistTrashModalProps {
  isOpen: boolean;
  onClose: () => void;
  onRestored: () => void;
  onCountChange?: (count: number) => void;
}

export const PlaylistTrashModal: React.FC<PlaylistTrashModalProps> = ({
  isOpen,
  onClose,
  onRestored,
  onCountChange,
}) => {
  const { lang, t, td } = useI18nStore();
  const [items, setItems] = useState<TrashedPlaylist[]>([]);
  const [loading, setLoading] = useState(false);
  const [busyId, setBusyId] = useState<number | null>(null);
  const [emptying, setEmptying] = useState(false);

  const loadTrash = async () => {
    setLoading(true);
    try {
      const data = await apiRequest<{ playlists: TrashedPlaylist[]; retentionDays?: number }>('/playlists/trash', {
        silentOffline: true,
      });
      const list = data.playlists || [];
      setItems(list);
      onCountChange?.(list.length);
    } catch (err: any) {
      toast.error(err?.message || t('Failed to load Trash', 'Не удалось загрузить корзину'));
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (!isOpen) return;
    loadTrash();
  }, [isOpen]);

  useEffect(() => {
    if (!isOpen) return;
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', handleKey);
    return () => window.removeEventListener('keydown', handleKey);
  }, [isOpen, onClose]);

  if (!isOpen) return null;

  const formatRemaining = (pl: TrashedPlaylist) => {
    if (pl.hours_left <= 1) {
      return t('< 1h left', 'Осталось < 1 ч');
    }
    if (pl.hours_left < 24) {
      return t(`${pl.hours_left}h left`, `Осталось ${pl.hours_left} ч`);
    }
    const d = pl.days_left;
    if (lang === 'en') {
      return d === 1 ? '1 day left' : `${d} days left`;
    }
    if (d % 10 === 1 && d % 100 !== 11) return `Остался ${d} день`;
    if ([2, 3, 4].includes(d % 10) && ![12, 13, 14].includes(d % 100)) return `Осталось ${d} дня`;
    return `Осталось ${d} дней`;
  };

  const handleRestore = async (pl: TrashedPlaylist) => {
    if (busyId !== null || emptying) return;
    setBusyId(pl.id);
    try {
      const res = await apiRequest<{ success: boolean; playlist?: { name: string } }>(`/playlists/${pl.id}/restore`, {
        method: 'POST',
      });
      const next = items.filter((item) => item.id !== pl.id);
      setItems(next);
      onCountChange?.(next.length);
      const restoredName = td(res.playlist?.name || pl.name);
      toast.success(
        t(`Playlist "${restoredName}" restored`, `Плейлист «${restoredName}» восстановлен`)
      );
      onRestored();
    } catch (err: any) {
      toast.error(err?.message || t('Failed to restore playlist', 'Не удалось восстановить плейлист'));
    } finally {
      setBusyId(null);
    }
  };

  const handlePermanentDelete = async (pl: TrashedPlaylist) => {
    if (busyId !== null || emptying) return;
    const displayName = td(pl.name);
    const ok = await confirmDialog({
      title: t('Delete permanently?', 'Удалить навсегда?'),
      message: t(
        `Playlist "${displayName}" will be permanently removed and cannot be recovered.`,
        `Плейлист «${displayName}» будет удалён навсегда без возможности восстановления.`
      ),
      confirmText: t('Delete forever', 'Удалить навсегда'),
      cancelText: t('Cancel', 'Отмена'),
      isDestructive: true,
    });
    if (!ok) return;

    setBusyId(pl.id);
    try {
      await apiRequest(`/playlists/${pl.id}/permanent`, { method: 'DELETE' });
      const next = items.filter((item) => item.id !== pl.id);
      setItems(next);
      onCountChange?.(next.length);
      toast.info(t(`Playlist "${displayName}" permanently deleted`, `Плейлист «${displayName}» удалён навсегда`));
    } catch (err: any) {
      toast.error(err?.message || t('Failed to delete playlist', 'Ошибка удаления плейлиста'));
    } finally {
      setBusyId(null);
    }
  };

  const handleEmptyTrash = async () => {
    if (emptying || items.length === 0) return;
    const ok = await confirmDialog({
      title: t('Empty Trash?', 'Очистить корзину?'),
      message: t(
        `All ${items.length} playlist(s) in Trash will be permanently deleted. This cannot be undone.`,
        `Все плейлисты в корзине (${items.length} шт.) будут удалены навсегда. Это действие нельзя отменить.`
      ),
      confirmText: t('Empty Trash', 'Очистить корзину'),
      cancelText: t('Cancel', 'Отмена'),
      isDestructive: true,
    });
    if (!ok) return;

    setEmptying(true);
    try {
      await apiRequest('/playlists/trash', { method: 'DELETE' });
      setItems([]);
      onCountChange?.(0);
      toast.info(t('Trash emptied', 'Корзина очищена'));
    } catch (err: any) {
      toast.error(err?.message || t('Failed to empty Trash', 'Не удалось очистить корзину'));
    } finally {
      setEmptying(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 bg-cat-crust/80 backdrop-blur-sm flex items-center justify-center p-4 animate-in fade-in duration-150"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        className="bg-cat-mantle border border-cat-surface0/90 rounded-3xl w-full max-w-lg max-h-[82vh] flex flex-col shadow-2xl overflow-hidden animate-in zoom-in-95 duration-200"
        role="dialog"
        aria-modal="true"
      >
        {/* Header */}
        <div className="flex items-start justify-between gap-3 px-6 pt-5 pb-4 border-b border-cat-surface0/60">
          <div className="flex items-center gap-3 min-w-0">
            <div className="p-2.5 rounded-2xl bg-cat-red/15 text-cat-red shrink-0">
              <Trash2 className="w-5 h-5" />
            </div>
            <div className="min-w-0">
              <h3 className="font-bold text-base sm:text-lg text-cat-text truncate">
                {t('Playlist Trash', 'Корзина плейлистов')}
              </h3>
              <p className="text-xs text-cat-subtext0 mt-0.5">
                {t(
                  'Deleted playlists stay here for 7 days before permanent removal',
                  'Удалённые плейлисты хранятся 7 дней, затем удаляются навсегда'
                )}
              </p>
            </div>
          </div>
          <button
            onClick={onClose}
            className="p-1.5 rounded-xl text-cat-overlay0 hover:text-cat-text hover:bg-cat-surface0 transition cursor-pointer shrink-0"
            aria-label={t('Close', 'Закрыть')}
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto px-5 py-4 space-y-2.5 custom-scrollbar">
          {loading ? (
            <div className="py-12 flex flex-col items-center justify-center gap-2 text-cat-subtext0 text-sm">
              <Loader2 className="w-6 h-6 animate-spin text-cat-mauve" />
              <span>{t('Loading Trash...', 'Загрузка корзины...')}</span>
            </div>
          ) : items.length === 0 ? (
            <div className="py-12 text-center">
              <Trash2 className="w-10 h-10 text-cat-overlay0/50 mx-auto mb-3" />
              <p className="text-sm font-semibold text-cat-text">
                {t('Trash is empty', 'Корзина пуста')}
              </p>
              <p className="text-xs text-cat-subtext0 mt-1">
                {t(
                  'Deleted playlists will appear here for 7 days so you can restore them',
                  'Удалённые плейлисты будут храниться здесь 7 дней, чтобы вы могли их вернуть'
                )}
              </p>
            </div>
          ) : (
            items.map((pl) => {
              const isBusy = busyId === pl.id;
              return (
                <div
                  key={pl.id}
                  className="flex items-center gap-3 p-3 rounded-2xl bg-cat-surface0/50 border border-cat-surface1/30 hover:bg-cat-surface0/80 transition-colors"
                >
                  <div className="w-12 h-12 rounded-xl bg-cat-surface0 overflow-hidden shrink-0 flex items-center justify-center">
                    {pl.cover_url ? (
                      <img src={pl.cover_url} alt="" className="w-full h-full object-cover opacity-85" />
                    ) : (
                      <Music2 className="w-5 h-5 text-cat-mauve/60" />
                    )}
                  </div>

                  <div className="min-w-0 flex-1">
                    <div className="font-semibold text-sm text-cat-text truncate">
                      {td(pl.name)}
                    </div>
                    <div className="flex items-center flex-wrap gap-x-2 gap-y-0.5 text-[11px] text-cat-subtext0 mt-0.5">
                      <span>{formatTrackCount(pl.track_count || 0, lang)}</span>
                      <span className="opacity-50">•</span>
                      <span className="inline-flex items-center gap-1 text-cat-peach font-medium">
                        <Clock className="w-3 h-3" />
                        {formatRemaining(pl)}
                      </span>
                    </div>
                  </div>

                  <div className="flex items-center gap-1.5 shrink-0">
                    <button
                      onClick={() => handleRestore(pl)}
                      disabled={isBusy || emptying}
                      title={t('Restore playlist', 'Восстановить плейлист')}
                      className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl bg-cat-mauve/20 hover:bg-cat-mauve/30 text-cat-mauve text-xs font-bold transition active:scale-95 disabled:opacity-40 cursor-pointer"
                    >
                      {isBusy ? (
                        <Loader2 className="w-3.5 h-3.5 animate-spin" />
                      ) : (
                        <RotateCcw className="w-3.5 h-3.5" />
                      )}
                      <span className="hidden sm:inline">{t('Restore', 'Вернуть')}</span>
                    </button>
                    <button
                      onClick={() => handlePermanentDelete(pl)}
                      disabled={isBusy || emptying}
                      title={t('Delete forever', 'Удалить навсегда')}
                      className="p-2 rounded-xl bg-cat-surface0 hover:bg-cat-red/20 text-cat-subtext0 hover:text-cat-red transition active:scale-95 disabled:opacity-40 cursor-pointer"
                    >
                      <Trash2 className="w-4 h-4" />
                    </button>
                  </div>
                </div>
              );
            })
          )}
        </div>

        {/* Footer */}
        <div className="flex items-center justify-between gap-3 px-6 py-4 border-t border-cat-surface0/60 bg-cat-mantle">
          {items.length > 0 ? (
            <button
              onClick={handleEmptyTrash}
              disabled={emptying || busyId !== null}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-cat-red/15 hover:bg-cat-red/25 text-cat-red text-xs font-bold transition active:scale-95 disabled:opacity-40 cursor-pointer"
            >
              {emptying ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
              ) : (
                <AlertTriangle className="w-3.5 h-3.5" />
              )}
              <span>{t('Empty Trash', 'Очистить корзину')}</span>
            </button>
          ) : (
            <span />
          )}

          <button
            onClick={onClose}
            className="px-4 py-2 rounded-xl bg-cat-surface0 hover:bg-cat-surface1 text-cat-text text-xs font-semibold transition cursor-pointer"
          >
            {t('Close', 'Закрыть')}
          </button>
        </div>
      </div>
    </div>
  );
};
