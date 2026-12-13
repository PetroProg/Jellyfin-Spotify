import React, { useState, useEffect } from 'react';
import {
  Play,
  Shuffle,
  Download,
  Check,
  Music2,
  Loader2,
  Camera,
  Trash2,
  Pencil,
  BookmarkPlus,
  Search,
  ArrowLeft,
  AlertTriangle,
  X,
} from 'lucide-react';
import { Playlist, Track } from '../types';
import { useOfflineStore } from '../store/offlineStore';
import { apiRequest } from '../api/client';
import { toast, confirmDialog } from '../store/toastStore';
import { useI18nStore, formatTrackCount } from '../store/i18nStore';
import { deleteOfflinePlaylist, updateOfflinePlaylistMeta, partitionCachedTracks } from '../utils/offline';

interface PlaylistHeaderProps {
  playlist: Playlist;
  tracks: Track[];
  activeJob?: any;
  onBack?: () => void;
  onPlayAll: () => void;
  onShuffleAll: () => void;
  searchOpen?: boolean;
  hasSearchQuery?: boolean;
  onToggleSearch?: () => void;
  onCoverChange?: (newUrl: string) => void;
  onRename?: (newName: string, newDesc?: string) => void;
  onDelete?: () => void;
}

export const PlaylistHeader: React.FC<PlaylistHeaderProps> = ({
  playlist,
  tracks,
  activeJob,
  onBack,
  onPlayAll,
  onShuffleAll,
  searchOpen = false,
  hasSearchQuery = false,
  onToggleSearch,
  onCoverChange,
  onRename,
  onDelete,
}) => {
  const { lang, t, td } = useI18nStore();
  const isDownloaded = useOfflineStore((s) => s.downloadedIds.includes(playlist.id));
  const offlineProgress = useOfflineStore((s) => s.progress[playlist.id]);
  const startDownload = useOfflineStore((s) => s.startDownload);
  const removeDownload = useOfflineStore((s) => s.removeDownload);

  const downloading = !!offlineProgress?.inProgress;
  const progressText = offlineProgress ? `${offlineProgress.done}/${offlineProgress.total}` : '';
  const [uploadingCover, setUploadingCover] = useState(false);
  const [deletingPlaylist, setDeletingPlaylist] = useState(false);
  const [savingMix, setSavingMix] = useState(false);

  // Rename Playlist State
  const [showRenameModal, setShowRenameModal] = useState(false);
  const [renameName, setRenameName] = useState(playlist.name);
  const [renameDesc, setRenameDesc] = useState(playlist.description || '');
  const [savingRename, setSavingRename] = useState(false);

  // Delete Verification Modal State
  const [showDeleteModal, setShowDeleteModal] = useState(false);
  const [deleteConfirmInput, setDeleteConfirmInput] = useState('');

  const isDailyMix = Boolean(playlist.is_daily_mix);
  const isLikedPlaylist =
    playlist.name.toLowerCase() === 'любимые треки' ||
    playlist.name.toLowerCase() === 'liked songs';

  const displayPlaylistName = td(playlist.name);
  const normalizedConfirmInput = deleteConfirmInput.trim().toLowerCase();
  const isDeleteNameValid =
    normalizedConfirmInput.length > 0 &&
    (normalizedConfirmInput === playlist.name.trim().toLowerCase() ||
      normalizedConfirmInput === displayPlaylistName.trim().toLowerCase());

  useEffect(() => {
    setRenameName(playlist.name);
    setRenameDesc(playlist.description || '');
    setShowDeleteModal(false);
    setDeleteConfirmInput('');
  }, [playlist.id, playlist.name, playlist.description]);

  useEffect(() => {
    if (!showDeleteModal) return;
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !deletingPlaylist) {
        setShowDeleteModal(false);
      }
    };
    window.addEventListener('keydown', handleKey);
    return () => window.removeEventListener('keydown', handleKey);
  }, [showDeleteModal, deletingPlaylist]);

  const handleRenameSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (savingRename) return;

    const trimmedName = renameName.trim();
    if (!trimmedName) {
      toast.error(t('Playlist name cannot be empty', 'Название плейлиста не может быть пустым'));
      return;
    }

    if (trimmedName.toLowerCase() === 'любимые треки' || trimmedName.toLowerCase() === 'liked songs') {
      toast.error(t('The name "Liked Songs" is reserved for the system section', 'Имя «Любимые треки» зарезервировано для системного раздела'));
      return;
    }

    setSavingRename(true);
    try {
      playlist.name = trimmedName;
      playlist.description = renameDesc.trim();
      updateOfflinePlaylistMeta(playlist.id, { name: trimmedName, description: renameDesc.trim() });
      onRename?.(trimmedName, renameDesc.trim());
      setShowRenameModal(false);
      toast.success(t('Playlist renamed', 'Плейлист переименован'));

      await apiRequest<{ success: boolean; playlist: Playlist }>(`/playlists/${playlist.id}`, {
        method: 'PUT',
        body: JSON.stringify({
          name: trimmedName,
          description: renameDesc.trim()
        }),
        silentOffline: true,
        coalesceKey: `playlist_edit_${playlist.id}`
      });
    } catch (err: any) {
      console.warn('[PlaylistHeader] Rename queued offline or error:', err);
    } finally {
      setSavingRename(false);
    }
  };

  const handleConfirmDeletePlaylist = async (e: React.FormEvent) => {
    e.preventDefault();
    if (deletingPlaylist || !isDeleteNameValid) return;

    setDeletingPlaylist(true);
    try {
      await apiRequest(`/playlists/${playlist.id}`, {
        method: 'DELETE',
        body: JSON.stringify({ confirmName: playlist.name.trim() }),
        silentOffline: true,
        coalesceKey: `playlist_delete_${playlist.id}`,
      });

      if (isDownloaded) {
        try {
          await removeDownload(playlist.id, tracks);
        } catch (_) {}
      }
      deleteOfflinePlaylist(playlist.id);
      setShowDeleteModal(false);
      setDeleteConfirmInput('');
      toast.success(
        t(
          `Playlist "${displayPlaylistName}" moved to Trash for 7 days`,
          `Плейлист «${displayPlaylistName}» перемещён в корзину на 7 дней`
        )
      );
      onDelete?.();
    } catch (err: any) {
      toast.error(err?.message || t('Failed to delete playlist', 'Ошибка удаления плейлиста'));
    } finally {
      setDeletingPlaylist(false);
    }
  };

  const handleCoverFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;

    if (!file.type.startsWith('image/')) {
      toast.warning(t('Please select an image file (JPG, PNG, WebP)', 'Пожалуйста, выберите файл изображения (JPG, PNG, WebP)'));
      return;
    }

    setUploadingCover(true);
    const reader = new FileReader();
    reader.onload = async () => {
      try {
        const base64 = reader.result as string;
        const res = await apiRequest<{ success: boolean; cover_url: string }>(`/playlists/${playlist.id}/cover`, {
          method: 'PUT',
          body: JSON.stringify({ image_base64: base64 })
        });
        if (res.cover_url) {
          playlist.cover_url = res.cover_url;
          onCoverChange?.(res.cover_url);
          toast.success(t('Playlist cover updated!', 'Обложка плейлиста обновлена!'));
        }
      } catch (err: any) {
        toast.error(err.message || t('Error uploading cover', 'Ошибка загрузки обложки'));
      } finally {
        setUploadingCover(false);
      }
    };
    reader.readAsDataURL(file);
  };

  const handleToggleDownload = async () => {
    if (downloading) return;

    if (isDownloaded) {
      const { missingTracks } = await partitionCachedTracks(tracks);
      if (missingTracks.length > 0) {
        try {
          await startDownload(playlist.id, tracks, playlist);
          toast.success(
            t(
              `Downloading ${missingTracks.length} new track(s) of "${displayPlaylistName}"`,
              `Докачиваем новые треки (${missingTracks.length} шт.) плейлиста «${displayPlaylistName}»`
            )
          );
        } catch (e: any) {
          toast.error(e.message || t('Error saving offline', 'Ошибка сохранения оффлайн'));
        }
        return;
      }

      const ok = await confirmDialog({
        title: t('Remove offline tracks?', 'Удалить оффлайн-треки?'),
        message: t(
          `Are you sure you want to remove all downloaded tracks of "${displayPlaylistName}" from device storage?`,
          `Вы уверены, что хотите удалить все скачанные треки плейлиста «${displayPlaylistName}» из памяти устройства?`
        ),
        confirmText: t('Remove', 'Удалить'),
        cancelText: t('Cancel', 'Отмена'),
        isDestructive: true
      });
      if (!ok) return;

      try {
        await removeDownload(playlist.id, tracks);
        toast.info(
          t(
            `Downloaded tracks of "${displayPlaylistName}" removed from storage`,
            `Скачанные треки плейлиста «${displayPlaylistName}» удалены из памяти`
          )
        );
      } catch (e: any) {
        toast.error(e.message || t('Error removing offline tracks', 'Ошибка удаления из оффлайн'));
      }
    } else {
      try {
        await startDownload(playlist.id, tracks, playlist);
        toast.success(
          t(
            `Started downloading tracks of "${displayPlaylistName}"`,
            `Скачивание треков плейлиста «${displayPlaylistName}» начато`
          )
        );
      } catch (e: any) {
        toast.error(e.message || t('Error saving offline', 'Ошибка сохранения оффлайн'));
      }
    }
  };

  return (
    <div className="w-full max-w-full mb-5 select-none">
      {/* Top Bar: Back (top-left), Playlist Name (centered above cover on mobile), Track Count (top-right) */}
      <div className="grid grid-cols-[minmax(72px,auto)_minmax(0,1fr)_minmax(72px,auto)] md:flex md:items-center md:justify-between items-center gap-2 mb-2.5 md:mb-4 w-full min-w-0">
        {/* Top-Left: Back Button */}
        <div className="justify-self-start shrink-0">
          {onBack && (
            <button
              onClick={onBack}
              className="inline-flex items-center gap-1.5 px-2.5 sm:px-3 py-1.5 rounded-xl bg-cat-surface0/80 hover:bg-cat-surface1 border border-cat-surface1/50 text-xs sm:text-sm font-semibold text-cat-subtext0 hover:text-cat-text transition-all duration-200 cursor-pointer active:scale-95 group shadow-sm"
              title={t('Go back', 'Вернуться назад')}
            >
              <ArrowLeft className="w-4 h-4 text-cat-mauve transition-transform group-hover:-translate-x-1" />
              <span>{t('Back', 'Назад')}</span>
            </button>
          )}
        </div>

        {/* Top-Center (Mobile): Playlist Name directly above Cover Photo */}
        <div className="min-w-0 text-center md:hidden px-1">
          <span className="text-[10px] uppercase tracking-wider text-cat-subtext0 font-semibold block leading-none">
            {isDailyMix ? t('Daily Mix', 'Плейлист дня') : t('Playlist', 'Плейлист')}
          </span>
          <h1
            className="text-base sm:text-lg font-extrabold text-cat-text leading-tight line-clamp-2 mt-0.5"
            title={displayPlaylistName}
          >
            {displayPlaylistName}
          </h1>
        </div>

        {/* Top-Right: Track Count */}
        <div className="justify-self-end text-right shrink-0">
          {activeJob && activeJob.status === 'downloading' ? (
            <span className="inline-flex items-center gap-1 text-xs font-semibold text-cat-mauve whitespace-nowrap">
              <Loader2 className="w-3.5 h-3.5 animate-spin shrink-0" />
              {tracks.length}/{activeJob.total_tracks}
            </span>
          ) : (
            <span className="text-xs font-semibold text-cat-subtext0 whitespace-nowrap">
              {formatTrackCount(tracks.length, lang)}
            </span>
          )}
        </div>
      </div>

      {/* Optional Description on Mobile (centered above photo) */}
      {playlist.description && (
        <p
          className="md:hidden text-xs text-cat-subtext0 text-center truncate -mt-1 mb-2.5 px-4"
          title={td(playlist.description)}
        >
          {td(playlist.description)}
        </p>
      )}

      {/* Cover Art + Desktop Title & Single-Row Action Buttons */}
      <div className="w-full max-w-full flex flex-col md:flex-row items-center md:items-end gap-4 md:gap-5">
        {/* Cover Art */}
        <div className="relative group w-44 h-44 md:w-48 md:h-48 rounded-3xl bg-cat-surface0 shadow-2xl overflow-hidden flex-shrink-0 flex items-center justify-center border border-cat-surface1/30">
          {playlist.cover_url ? (
            <img src={playlist.cover_url} alt="" className="w-full h-full object-cover" />
          ) : (
            <Music2 className="w-20 h-20 text-cat-mauve/40" />
          )}

          {/* Change Cover Hover/Click Overlay */}
          <label
            htmlFor={`playlist-cover-input-${playlist.id}`}
            className={`absolute inset-0 bg-cat-crust/70 backdrop-blur-xs flex flex-col items-center justify-center gap-1.5 text-cat-text cursor-pointer transition-all duration-200 ${
              uploadingCover ? 'opacity-100' : 'opacity-0 group-hover:opacity-100'
            }`}
            title={t('Change playlist cover', 'Сменить обложку плейлиста')}
          >
            {uploadingCover ? (
              <Loader2 className="w-7 h-7 text-cat-mauve animate-spin" />
            ) : (
              <>
                <Camera className="w-7 h-7 text-cat-mauve drop-shadow" />
                <span className="text-xs font-bold drop-shadow">{t('Change cover', 'Сменить обложку')}</span>
              </>
            )}
          </label>
          <input
            id={`playlist-cover-input-${playlist.id}`}
            type="file"
            accept="image/*"
            disabled={uploadingCover}
            className="hidden"
            onChange={handleCoverFileChange}
          />
        </div>

        {/* Desktop Info + Single-Row Action Buttons */}
        <div className="w-full flex-1 min-w-0 flex flex-col gap-3">
          <div className="hidden md:block min-w-0">
            <span className="text-xs uppercase tracking-wider text-cat-subtext0 font-semibold block">
              {isDailyMix ? t('Personal Daily Mix', 'Персональный Плейлист дня') : t('Playlist', 'Плейлист')}
            </span>
            <h1
              className="text-2xl lg:text-3xl font-extrabold text-cat-text leading-tight truncate mt-0.5"
              title={displayPlaylistName}
            >
              {displayPlaylistName}
            </h1>
            {playlist.description && (
              <p
                className="text-sm text-cat-subtext0 line-clamp-2 mt-1"
                title={td(playlist.description)}
              >
                {td(playlist.description)}
              </p>
            )}
          </div>

          <div className="w-full flex items-center justify-center md:justify-start gap-1.5 sm:gap-2.5 flex-nowrap">
          {/* Play */}
          <button
            onClick={onPlayAll}
            disabled={tracks.length === 0}
            className="flex items-center justify-center gap-1.5 px-3.5 sm:px-5 h-9 sm:h-11 rounded-full bg-cat-mauve text-cat-base text-xs sm:text-sm font-bold hover:opacity-95 active:scale-95 transition-all shadow-lg shadow-cat-mauve/20 disabled:opacity-40 cursor-pointer shrink-0 whitespace-nowrap"
          >
            <Play className="w-4 h-4 sm:w-5 sm:h-5 fill-current shrink-0" />
            <span>{t('Play', 'Слушать')}</span>
          </button>

          {/* Shuffle */}
          <button
            onClick={onShuffleAll}
            disabled={tracks.length === 0}
            title={t('Shuffle', 'Перемешать')}
            className="w-9 h-9 sm:w-11 sm:h-11 rounded-full bg-cat-surface0 hover:bg-cat-surface1 text-cat-text flex items-center justify-center active:scale-95 transition-all disabled:opacity-40 cursor-pointer shrink-0"
          >
            <Shuffle className="w-4 h-4 sm:w-5 sm:h-5" />
          </button>

          {/* Search in Playlist */}
          {onToggleSearch && (
            <button
              onClick={onToggleSearch}
              title={t('Search in playlist', 'Поиск по плейлисту')}
              className={`w-9 h-9 sm:w-11 sm:h-11 rounded-full flex items-center justify-center active:scale-95 transition-all cursor-pointer shrink-0 ${
                searchOpen || hasSearchQuery
                  ? 'bg-cat-mauve/20 text-cat-mauve ring-1 ring-cat-mauve/50'
                  : 'bg-cat-surface0 hover:bg-cat-surface1 text-cat-subtext0 hover:text-cat-text'
              }`}
            >
              <Search className="w-4 h-4 sm:w-5 sm:h-5" />
            </button>
          )}

          {/* Offline Download */}
          <button
            onClick={handleToggleDownload}
            disabled={tracks.length === 0 || downloading}
            title={
              downloading
                ? `${t('Downloading', 'Скачивание')} ${progressText}`
                : isDownloaded
                ? t('Remove from offline', 'Удалить из оффлайн')
                : t('Download entire playlist offline', 'Скачать весь плейлист оффлайн')
            }
            className={`flex items-center justify-center gap-1.5 h-9 sm:h-11 rounded-full active:scale-95 transition-all disabled:opacity-40 cursor-pointer shrink-0 ${
              downloading ? 'w-9 sm:w-auto sm:px-3.5' : 'w-9 sm:w-11'
            } ${
              isDownloaded
                ? 'bg-cat-green/20 text-cat-green border border-cat-green/30'
                : 'bg-cat-surface0 hover:bg-cat-surface1 text-cat-subtext0 hover:text-cat-text'
            }`}
          >
            {downloading ? (
              <>
                <Loader2 className="w-4 h-4 sm:w-5 sm:h-5 animate-spin text-cat-mauve shrink-0" />
                <span className="hidden sm:inline text-xs font-mono">{progressText}</span>
              </>
            ) : isDownloaded ? (
              <Check className="w-4 h-4 sm:w-5 sm:h-5" />
            ) : (
              <Download className="w-4 h-4 sm:w-5 sm:h-5" />
            )}
          </button>

          {/* Save Daily Mix */}
          {isDailyMix && (
            <button
              onClick={async () => {
                if (savingMix) return;
                setSavingMix(true);
                try {
                  const res = await apiRequest<{ id: number; name: string }>(`/daily-mixes/${playlist.id}/save`, {
                    method: 'POST',
                  });
                  toast.success(
                    t(`Saved to library as "${td(res.name)}"`, `Сохранено в медиатеку как «${res.name}»`)
                  );
                  onRename?.(res.name);
                } catch (err: any) {
                  toast.error(err.message || t('Error saving mix', 'Ошибка сохранения микса'));
                } finally {
                  setSavingMix(false);
                }
              }}
              disabled={savingMix || tracks.length === 0}
              title={t('Save this Daily Mix as a permanent playlist', 'Сохранить этот Микс дня как постоянный плейлист')}
              className="flex items-center justify-center gap-1.5 w-9 sm:w-auto sm:px-4 h-9 sm:h-11 rounded-full bg-cat-surface0 hover:bg-cat-surface1 text-cat-text text-xs font-semibold active:scale-95 transition-all disabled:opacity-40 cursor-pointer shrink-0 whitespace-nowrap"
            >
              {savingMix ? (
                <Loader2 className="w-4 h-4 animate-spin text-cat-mauve" />
              ) : (
                <BookmarkPlus className="w-4 h-4 text-cat-mauve" />
              )}
              <span className="hidden sm:inline">{t('Save to Library', 'Сохранить в медиатеку')}</span>
            </button>
          )}

          {/* Rename Playlist Button */}
          {!isLikedPlaylist && !isDailyMix && (
            <button
              onClick={() => {
                setRenameName(playlist.name);
                setRenameDesc(playlist.description || '');
                setShowRenameModal(true);
              }}
              title={t('Rename playlist', 'Переименовать плейлист')}
              className="w-9 h-9 sm:w-11 sm:h-11 rounded-full bg-cat-surface0 hover:bg-cat-surface1 text-cat-subtext0 hover:text-cat-mauve flex items-center justify-center active:scale-95 transition-all cursor-pointer shrink-0"
            >
              <Pencil className="w-4 h-4 sm:w-5 sm:h-5" />
            </button>
          )}

          {/* Delete Playlist Button */}
          {onDelete && !isDailyMix && (
            <button
              onClick={() => {
                setDeleteConfirmInput('');
                setShowDeleteModal(true);
              }}
              disabled={deletingPlaylist}
              title={t('Delete playlist', 'Удалить плейлист')}
              className="w-9 h-9 sm:w-11 sm:h-11 rounded-full bg-cat-surface0 hover:bg-cat-red/20 text-cat-subtext0 hover:text-cat-red flex items-center justify-center active:scale-95 transition-all disabled:opacity-40 cursor-pointer shrink-0"
            >
              {deletingPlaylist ? (
                <Loader2 className="w-4 h-4 sm:w-5 sm:h-5 animate-spin text-cat-red" />
              ) : (
                <Trash2 className="w-4 h-4 sm:w-5 sm:h-5" />
              )}
            </button>
          )}
          </div>
        </div>
      </div>

      {/* Rename Playlist Modal */}
      {showRenameModal && (
        <div
          className="fixed inset-0 z-50 bg-cat-crust/80 backdrop-blur-sm flex items-center justify-center p-4"
          onClick={(e) => {
            if (e.target === e.currentTarget && !savingRename) setShowRenameModal(false);
          }}
        >
          <div className="bg-cat-mantle border border-cat-surface0/80 rounded-3xl p-6 max-w-sm w-full shadow-2xl animate-in zoom-in-95 duration-200">
            <h3 className="font-bold text-lg text-cat-text mb-4">{t('Rename Playlist', 'Переименовать плейлист')}</h3>
            <form onSubmit={handleRenameSubmit} className="space-y-4">
              <div>
                <label className="text-xs font-semibold text-cat-subtext0 uppercase tracking-wider block mb-1">
                  {t('Name', 'Название')}
                </label>
                <input
                  type="text"
                  required
                  autoFocus
                  placeholder={t('New playlist name', 'Новое название плейлиста')}
                  value={renameName}
                  onChange={(e) => setRenameName(e.target.value)}
                  className="w-full bg-cat-surface0 border border-cat-surface1/40 rounded-2xl px-4 py-2.5 text-sm text-cat-text focus:outline-none focus:border-cat-mauve"
                />
              </div>

              <div>
                <label className="text-xs font-semibold text-cat-subtext0 uppercase tracking-wider block mb-1">
                  {t('Description (optional)', 'Описание (необязательно)')}
                </label>
                <textarea
                  rows={2}
                  placeholder={t('Playlist description...', 'Описание плейлиста...')}
                  value={renameDesc}
                  onChange={(e) => setRenameDesc(e.target.value)}
                  className="w-full bg-cat-surface0 border border-cat-surface1/40 rounded-2xl px-4 py-2.5 text-sm text-cat-text focus:outline-none focus:border-cat-mauve resize-none"
                />
              </div>

              <div className="flex gap-3 pt-2">
                <button
                  type="button"
                  onClick={() => setShowRenameModal(false)}
                  disabled={savingRename}
                  className="flex-1 py-2.5 rounded-2xl bg-cat-surface0 hover:bg-cat-surface1 text-sm font-semibold text-cat-subtext0 hover:text-cat-text transition-colors cursor-pointer"
                >
                  {t('Cancel', 'Отмена')}
                </button>
                <button
                  type="submit"
                  disabled={savingRename || !renameName.trim()}
                  className="flex-1 py-2.5 rounded-2xl bg-cat-mauve hover:opacity-90 active:scale-95 text-sm font-bold text-cat-base transition-all flex items-center justify-center gap-2 disabled:opacity-50 cursor-pointer"
                >
                  {savingRename && <Loader2 className="w-4 h-4 animate-spin" />}
                  <span>{t('Save', 'Сохранить')}</span>
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Delete Playlist Verification Modal */}
      {showDeleteModal && (
        <div
          className="fixed inset-0 z-50 bg-cat-crust/80 backdrop-blur-md flex items-center justify-center p-4 animate-in fade-in duration-150"
          onClick={(e) => {
            if (e.target === e.currentTarget && !deletingPlaylist) setShowDeleteModal(false);
          }}
        >
          <div
            className="relative bg-cat-mantle border border-cat-surface0/90 rounded-3xl p-6 max-w-md w-full shadow-2xl overflow-hidden animate-in zoom-in-95 duration-200"
            role="dialog"
            aria-modal="true"
          >
            <div className="absolute top-0 left-0 right-0 h-1 bg-cat-red" />

            <div className="flex items-start gap-3.5">
              <div className="p-2.5 rounded-2xl bg-cat-red/15 text-cat-red shrink-0">
                <AlertTriangle className="w-5 h-5" />
              </div>
              <div className="flex-1 min-w-0">
                <h3 className="font-bold text-base sm:text-lg text-cat-text leading-snug">
                  {t('Delete playlist?', 'Удалить плейлист?')}
                </h3>
                <p className="text-xs sm:text-sm text-cat-subtext0 mt-1.5 leading-relaxed">
                  {t(
                    'The playlist will be moved to Trash and kept for 7 days in case you want to restore it.',
                    'Плейлист будет перемещён в корзину и будет храниться 7 дней на случай, если вы захотите его вернуть.'
                  )}
                </p>
              </div>
              <button
                type="button"
                onClick={() => !deletingPlaylist && setShowDeleteModal(false)}
                className="p-1 rounded-xl text-cat-overlay0 hover:text-cat-text hover:bg-cat-surface0 transition cursor-pointer shrink-0"
                aria-label={t('Close', 'Закрыть')}
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <form onSubmit={handleConfirmDeletePlaylist} className="mt-4 space-y-3">
              <div>
                <label className="text-xs text-cat-subtext0 block mb-1.5">
                  {t('Type the playlist name to confirm:', 'Введите название плейлиста для подтверждения:')}{' '}
                  <span className="inline-block px-2 py-0.5 rounded-lg bg-cat-surface0 text-cat-text font-bold select-all">
                    {displayPlaylistName}
                  </span>
                </label>
                <input
                  type="text"
                  autoFocus
                  autoComplete="off"
                  spellCheck={false}
                  placeholder={displayPlaylistName}
                  value={deleteConfirmInput}
                  onChange={(e) => setDeleteConfirmInput(e.target.value)}
                  className={`w-full bg-cat-surface0 border rounded-2xl px-4 py-2.5 text-sm text-cat-text focus:outline-none transition-colors ${
                    isDeleteNameValid
                      ? 'border-cat-green/70 focus:border-cat-green'
                      : 'border-cat-surface1/50 focus:border-cat-red'
                  }`}
                />
              </div>

              <div className="flex gap-3 pt-2">
                <button
                  type="button"
                  onClick={() => setShowDeleteModal(false)}
                  disabled={deletingPlaylist}
                  className="flex-1 py-2.5 rounded-2xl bg-cat-surface0 hover:bg-cat-surface1 text-sm font-semibold text-cat-subtext0 hover:text-cat-text transition-colors cursor-pointer"
                >
                  {t('Cancel', 'Отмена')}
                </button>
                <button
                  type="submit"
                  disabled={!isDeleteNameValid || deletingPlaylist}
                  className="flex-1 py-2.5 rounded-2xl bg-cat-red hover:bg-cat-red/90 active:scale-95 text-sm font-bold text-cat-base transition-all flex items-center justify-center gap-2 disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer shadow-lg shadow-cat-red/20"
                >
                  {deletingPlaylist ? (
                    <Loader2 className="w-4 h-4 animate-spin" />
                  ) : (
                    <Trash2 className="w-4 h-4" />
                  )}
                  <span>{t('Move to Trash', 'В корзину')}</span>
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
};
