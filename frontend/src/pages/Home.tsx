import React, { useState, useEffect, useRef } from 'react';
import { Play, Plus, Music2, Download, Heart, Sparkles, RefreshCw, Loader2, Trash2 } from 'lucide-react';
import { ScrollToTopButton } from '../components/ScrollToTopButton';
import { Playlist, Track } from '../types';
import { useAuthStore } from '../store/authStore';
import { apiRequest } from '../api/client';
import { toast } from '../store/toastStore';
import { usePlayerStore } from '../store/playerStore';
import { useI18nStore, formatTrackCount } from '../store/i18nStore';
import { useThemeStore } from '../store/themeStore';
import { getCoverThumbUrl, handleCoverThumbError } from '../utils/coverUrl';
import { usePageRefresh } from '../utils/pullRefresh';
import {
  getDailyMixesCache,
  getOfflinePlaylistData,
  saveDailyMixesCache,
  saveOfflinePlaylistData,
} from '../utils/offline';

interface HomeProps {
  playlists: Playlist[];
  trashCount?: number;
  onOpenTrash?: () => void;
  onSelectPlaylist: (id: number) => void;
  onCreatePlaylist: () => void;
  onOpenImport: () => void;
  onOpenLiked: () => void;
}

const ACCENT_STYLES: Record<string, { badgeBg: string; border: string; glow: string }> = {
  mauve: {
    badgeBg: 'from-cat-mauve to-cat-pink',
    border: 'border-cat-mauve/40',
    glow: 'from-cat-mauve/25 via-cat-mantle to-cat-mantle'
  },
  sapphire: {
    badgeBg: 'from-cat-sapphire to-cat-blue',
    border: 'border-cat-sapphire/40',
    glow: 'from-cat-sapphire/25 via-cat-mantle to-cat-mantle'
  },
  blue: {
    badgeBg: 'from-cat-blue to-cat-lavender',
    border: 'border-cat-blue/40',
    glow: 'from-cat-blue/25 via-cat-mantle to-cat-mantle'
  },
  peach: {
    badgeBg: 'from-cat-peach to-cat-yellow',
    border: 'border-cat-peach/40',
    glow: 'from-cat-peach/25 via-cat-mantle to-cat-mantle'
  },
  red: {
    badgeBg: 'from-cat-red to-cat-peach',
    border: 'border-cat-red/40',
    glow: 'from-cat-red/25 via-cat-mantle to-cat-mantle'
  },
  pink: {
    badgeBg: 'from-cat-pink to-cat-mauve',
    border: 'border-cat-pink/40',
    glow: 'from-cat-pink/25 via-cat-mantle to-cat-mantle'
  },
  teal: {
    badgeBg: 'from-cat-teal to-cat-green',
    border: 'border-cat-teal/40',
    glow: 'from-cat-teal/25 via-cat-mantle to-cat-mantle'
  }
};

export const Home: React.FC<HomeProps> = React.memo(({
  playlists,
  trashCount = 0,
  onOpenTrash,
  onSelectPlaylist,
  onCreatePlaylist,
  onOpenImport,
  onOpenLiked,
}) => {
  const user = useAuthStore((s) => s.user);
  const lang = useI18nStore((s) => s.lang);
  const t = useI18nStore((s) => s.t);
  const td = useI18nStore((s) => s.td);
  const isGlass = useThemeStore((s) => s.theme === 'liquid-glass');

  const getTimeGreeting = () => {
    const h = new Date().getHours();
    if (h >= 5 && h < 12) return t('Good morning', 'Доброе утро');
    if (h >= 12 && h < 18) return t('Good afternoon', 'Добрый день');
    if (h >= 18 && h < 23) return t('Good evening', 'Добрый вечер');
    return t('Good night', 'Доброй ночи');
  };

  const quickPlayPlaylist = async (e: React.MouseEvent, playlistId: number) => {
    e.stopPropagation();
    const cached = getOfflinePlaylistData(playlistId);
    if (cached && cached.tracks && cached.tracks.length > 0) {
      // Zero-latency start from local IndexedDB cache, then silently sync in background
      usePlayerStore.getState().playTrack(cached.tracks[0], cached.tracks, 0, playlistId);
      const q = cached.version ? `?version=${encodeURIComponent(cached.version)}` : '';
      apiRequest<{ upToDate?: boolean; version?: string; playlist?: Playlist; tracks?: Track[] }>(
        `/playlists/${playlistId}${q}`,
        { silentOffline: true }
      )
        .then((res) => {
          if (!res.upToDate && res.tracks && res.tracks.length > 0) {
            if (res.playlist) {
              saveOfflinePlaylistData(res.playlist, res.tracks, false, res.version);
            }
            usePlayerStore.getState().updateQueueIfCurrent(playlistId, res.tracks);
          }
        })
        .catch(() => {});
      return;
    }

    try {
      const res = await apiRequest<{ playlist?: Playlist; tracks?: Track[]; version?: string }>(
        `/playlists/${playlistId}`
      );
      if (res.tracks && res.tracks.length > 0) {
        if (res.playlist) {
          saveOfflinePlaylistData(res.playlist, res.tracks, false, res.version);
        }
        usePlayerStore.getState().playTrack(res.tracks[0], res.tracks, 0, playlistId);
      } else {
        onSelectPlaylist(playlistId);
      }
    } catch (_) {
      onSelectPlaylist(playlistId);
    }
  };
  const [dailyMixes, setDailyMixes] = useState<Playlist[]>(() => getDailyMixesCache());
  const [loadingMixes, setLoadingMixes] = useState(false);
  const [refreshingMixes, setRefreshingMixes] = useState(false);
  const containerRef = useRef<HTMLDivElement>(null);

  const loadDailyMixes = async (silent = false) => {
    try {
      if (!silent && dailyMixes.length === 0) setLoadingMixes(true);
      const data = await apiRequest<{ mixes: Playlist[] }>('/daily-mixes', { silentOffline: true });
      if (data.mixes) {
        setDailyMixes(data.mixes);
        saveDailyMixesCache(data.mixes);
      }
    } catch (err) {
      console.warn('[Home] Could not fetch daily mixes (offline or error):', err);
    } finally {
      setLoadingMixes(false);
    }
  };

  useEffect(() => {
    const onMixesUpdated = (e: any) => {
      if (Array.isArray(e.detail)) {
        setDailyMixes(e.detail);
        setLoadingMixes(false);
      }
    };
    const onIdbReady = () => {
      const cached = getDailyMixesCache();
      if (cached.length > 0) {
        setDailyMixes((prev) => (prev.length === 0 ? cached : prev));
      }
    };
    window.addEventListener('jellyfy:daily_mixes_updated', onMixesUpdated);
    window.addEventListener('jellyfy:idb_ready', onIdbReady);

    // Avoid redundant network request if /api/bootstrap just hydrated Daily Mixes within the last 5s
    const lastBootstrapAt = Number((window as any).__jellyfyLastBootstrapAt || 0);
    if (Date.now() - lastBootstrapAt > 5000 || dailyMixes.length === 0) {
      loadDailyMixes();
    }

    return () => {
      window.removeEventListener('jellyfy:daily_mixes_updated', onMixesUpdated);
      window.removeEventListener('jellyfy:idb_ready', onIdbReady);
    };
  }, []);

  usePageRefresh(() => loadDailyMixes(true));

  // Poll progress while any Daily Mix is actively downloading its new tracks
  const hasActiveMixDownload = dailyMixes.some(
    (m) => m.activeJob && (m.activeJob.status === 'downloading' || m.activeJob.status === 'pending')
  );

  useEffect(() => {
    if (!hasActiveMixDownload) return;
    const timer = setInterval(() => {
      loadDailyMixes(true);
    }, 3000);
    return () => clearInterval(timer);
  }, [hasActiveMixDownload]);

  const handleRefreshMixes = async () => {
    if (refreshingMixes) return;
    setRefreshingMixes(true);
    try {
      toast.info(
        t(
          'Selecting new tracks across your playlist categories...',
          'Подбираем новые треки по категориям ваших плейлистов...'
        )
      );
      const data = await apiRequest<{ mixes: Playlist[] }>('/daily-mixes/refresh', { method: 'POST' });
      if (data.mixes) {
        setDailyMixes(data.mixes);
        saveDailyMixesCache(data.mixes);
        toast.success(
          t(
            'Daily Mixes updated and queued for pre-downloading!',
            'Плейлисты дня обновлены и поставлены на предзагрузку!'
          )
        );
      }
    } catch (err: any) {
      toast.error(err.message || t('Failed to refresh Daily Mixes', 'Не удалось обновить Плейлисты дня'));
    } finally {
      setRefreshingMixes(false);
    }
  };

  return (
    <div
      ref={containerRef}
      className={`flex-1 w-full max-w-full overflow-y-auto overflow-x-hidden px-4 md:px-8 py-6 md:pb-24 select-none custom-scrollbar ${
        isGlass ? 'pb-40' : 'pb-28'
      }`}
    >
      {/* Header Greeting */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 mb-7">
        <div>
          <h1 className={`font-extrabold text-cat-text tracking-tight ${isGlass ? 'text-3xl md:text-4xl' : 'text-2xl md:text-3xl'}`}>
            {isGlass
              ? getTimeGreeting()
              : t(
                  `Hello, ${user?.display_name || user?.username || 'Music Lover'}! 👋`,
                  `Привет, ${user?.display_name || user?.username || 'Музыкант'}! 👋`
                )}
          </h1>
          <p className="text-xs text-cat-subtext0 mt-1">
            {isGlass
              ? t(
                  `Welcome back, ${user?.display_name || user?.username || 'Music Lover'}`,
                  `С возвращением, ${user?.display_name || user?.username || 'Музыкант'}`
                )
              : t('Your personal high-quality music library', 'Твоя личная библиотека музыки в высоком качестве')}
          </p>
        </div>

        {/* Quick Action Buttons */}
        <div className="flex items-center gap-2">
          <button
            onClick={onOpenImport}
            className={`flex items-center gap-1.5 px-4 py-2.5 text-xs font-bold active:scale-95 transition-all ${
              isGlass
                ? 'lg-play-btn rounded-full'
                : 'rounded-2xl bg-cat-mauve text-cat-base hover:opacity-95 shadow-md'
            }`}
          >
            <Download className="w-4 h-4" />
            {t('Import Spotify', 'Импорт Spotify')}
          </button>
          <button
            onClick={onCreatePlaylist}
            className={`flex items-center gap-1.5 px-4 py-2.5 text-xs font-bold active:scale-95 transition-all ${
              isGlass
                ? 'lg-pill rounded-full text-white'
                : 'rounded-2xl bg-cat-surface0 hover:bg-cat-surface1 text-cat-text'
            }`}
          >
            <Plus className="w-4 h-4 text-cat-mauve" />
            {t('New Playlist', 'Новый плейлист')}
          </button>
        </div>
      </div>

      {/* Featured Banners / Rustify Liquid Glass Quick-Access Pills */}
      {isGlass ? (
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3 mb-9">
          {/* Liked Songs Quick Pill */}
          <div
            onClick={onOpenLiked}
            className="group lg-card rounded-2xl p-2.5 pr-3.5 cursor-pointer transition-all active:scale-[0.99] flex items-center gap-3.5"
          >
            <div className="w-12 h-12 rounded-xl bg-gradient-to-br from-[#d9c8ff] via-[#f2a6d6] to-[#f48da8] flex items-center justify-center text-[#181622] shadow-lg flex-shrink-0">
              <Heart className="w-6 h-6 fill-current" />
            </div>
            <div className="min-w-0 flex-1">
              <h3 className="font-bold text-sm text-white truncate">{t('Liked Songs', 'Любимые треки')}</h3>
              <p className="text-xs text-white/65 truncate">{t('Your collection', 'Твоя коллекция')}</p>
            </div>
            <div className="w-9 h-9 rounded-full lg-play-btn flex items-center justify-center shrink-0 opacity-90 group-hover:opacity-100 group-hover:scale-105 transition-all">
              <Play className="w-4 h-4 fill-current ml-0.5" />
            </div>
          </div>

          {/* Import Playlist Quick Pill */}
          <div
            onClick={onOpenImport}
            className="group lg-card rounded-2xl p-2.5 pr-3.5 cursor-pointer transition-all active:scale-[0.99] flex items-center gap-3.5"
          >
            <div className="w-12 h-12 rounded-xl bg-gradient-to-br from-[#a8ebb8] to-[#8be0d4] flex items-center justify-center text-[#181622] shadow-lg flex-shrink-0">
              <Download className="w-6 h-6" />
            </div>
            <div className="min-w-0 flex-1">
              <h3 className="font-bold text-sm text-white truncate">{t('Import Playlist', 'Импорт плейлиста')}</h3>
              <p className="text-xs text-white/65 truncate">{t('Paste a Spotify link', 'Вставить ссылку Spotify')}</p>
            </div>
            <div className="w-9 h-9 rounded-full lg-pill flex items-center justify-center shrink-0 text-white/85 group-hover:scale-105 transition-all">
              <Plus className="w-4 h-4" />
            </div>
          </div>

          {/* Top 4 Quick Playlists */}
          {playlists.slice(0, 4).map((playlist) => (
            <div
              key={`quick-${playlist.id}`}
              onClick={() => onSelectPlaylist(playlist.id)}
              className="group lg-card rounded-2xl p-2.5 pr-3.5 cursor-pointer transition-all active:scale-[0.99] flex items-center gap-3.5"
            >
              <div className="w-12 h-12 rounded-xl bg-white/10 overflow-hidden flex items-center justify-center border border-white/15 shadow-md flex-shrink-0">
                {playlist.cover_url ? (
                  <img
                    src={getCoverThumbUrl(playlist.cover_url, 'sm')}
                    alt=""
                    width={48}
                    height={48}
                    loading="lazy"
                    decoding="async"
                    onError={(e) => handleCoverThumbError(e, playlist.cover_url)}
                    className="w-full h-full object-cover"
                  />
                ) : (
                  <Music2 className="w-5 h-5 text-cat-mauve" />
                )}
              </div>
              <div className="min-w-0 flex-1">
                <h3 className="font-bold text-sm text-white truncate">{td(playlist.name)}</h3>
                <p className="text-xs text-white/65 truncate">
                  {playlist.track_count ? formatTrackCount(playlist.track_count, lang) : t('Playlist', 'Плейлист')}
                </p>
              </div>
              <button
                onClick={(e) => quickPlayPlaylist(e, playlist.id)}
                title={t('Play playlist', 'Включить плейлист')}
                className="w-9 h-9 rounded-full lg-play-btn flex items-center justify-center shrink-0 opacity-90 group-hover:opacity-100 group-hover:scale-105 active:scale-95 transition-all"
              >
                <Play className="w-4 h-4 fill-current ml-0.5" />
              </button>
            </div>
          ))}
        </div>
      ) : (
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4 mb-8">
          {/* Liked Card */}
          <div
            onClick={onOpenLiked}
            className="bg-gradient-to-br from-cat-mauve/20 to-cat-pink/20 hover:from-cat-mauve/30 hover:to-cat-pink/30 border border-cat-mauve/30 rounded-3xl p-5 cursor-pointer transition-all active:scale-[0.99] flex items-center gap-4"
          >
            <div className="w-14 h-14 rounded-2xl bg-gradient-to-br from-cat-mauve to-cat-pink flex items-center justify-center text-cat-base shadow-lg flex-shrink-0">
              <Heart className="w-7 h-7 fill-current" />
            </div>
            <div>
              <h3 className="font-bold text-base text-cat-text">{t('Liked Songs', 'Любимые треки')}</h3>
              <p className="text-xs text-cat-subtext0 mt-0.5">{t('Your collection', 'Твоя коллекция')}</p>
            </div>
          </div>

          {/* Spotify Import Card */}
          <div
            onClick={onOpenImport}
            className="bg-gradient-to-br from-cat-green/20 to-cat-teal/20 hover:from-cat-green/30 hover:to-cat-teal/30 border border-cat-green/30 rounded-3xl p-5 cursor-pointer transition-all active:scale-[0.99] flex items-center gap-4"
          >
            <div className="w-14 h-14 rounded-2xl bg-gradient-to-br from-cat-green to-cat-teal flex items-center justify-center text-cat-base shadow-lg flex-shrink-0">
              <Download className="w-7 h-7" />
            </div>
            <div>
              <h3 className="font-bold text-base text-cat-text">{t('Import Playlist', 'Импорт плейлиста')}</h3>
              <p className="text-xs text-cat-subtext0 mt-0.5">{t('Paste a Spotify link', 'Вставить ссылку Spotify')}</p>
            </div>
          </div>
        </div>
      )}

      {/* Daily Mixes Section ("Made for You • Daily Mixes") */}
      {(loadingMixes || dailyMixes.length > 0) && (
        <div className="mb-10">
          <div className="flex items-center justify-between gap-3 mb-4">
            <div className="flex items-center gap-2">
              <Sparkles className="w-5 h-5 text-cat-mauve" />
              <div>
                <h2 className="text-lg font-bold text-cat-text leading-tight">
                  {t('Daily Mixes • Made for You', 'Плейлисты дня • Для тебя')}
                </h2>
                <p className="text-[11px] text-cat-subtext0">
                  {t(
                    'Tailored by your listening history, likes & playlist vibes',
                    'Подобраны по твоим прослушиваниям, лайкам и вайбу плейлистов'
                  )}
                </p>
              </div>
            </div>

            <button
              onClick={handleRefreshMixes}
              disabled={refreshingMixes || loadingMixes}
              className={`flex items-center gap-1.5 px-3.5 py-1.5 text-xs font-medium transition-all active:scale-95 disabled:opacity-50 cursor-pointer ${
                isGlass
                  ? 'lg-pill rounded-full text-white/85 hover:text-white'
                  : 'rounded-xl bg-cat-surface0 hover:bg-cat-surface1 text-cat-subtext1 hover:text-cat-text'
              }`}
              title={t('Generate fresh Daily Mixes', 'Сгенерировать свежие Плейлисты дня')}
            >
              <RefreshCw className={`w-3.5 h-3.5 ${refreshingMixes ? 'animate-spin text-cat-mauve' : ''}`} />
              <span className="hidden sm:inline">
                {refreshingMixes ? t('Generating...', 'Генерация...') : t('Refresh Mixes', 'Обновить миксы')}
              </span>
            </button>
          </div>

          {loadingMixes && dailyMixes.length === 0 ? (
            <div className="bg-cat-mantle/80 border border-cat-surface0/60 rounded-3xl p-8 flex flex-col items-center justify-center text-center gap-3">
              <Loader2 className="w-8 h-8 text-cat-mauve animate-spin" />
              <div>
                <p className="text-sm font-semibold text-cat-text">
                  {t('Building your personal Daily Mixes...', 'Собираем персональные Плейлисты дня...')}
                </p>
                <p className="text-xs text-cat-subtext0 mt-1">
                  {t(
                    'Analyzing your playlist genres and picking fresh tracks for each category',
                    'Анализируем категории ваших плейлистов и подбираем новые треки по каждому жанру'
                  )}
                </p>
              </div>
            </div>
          ) : (
            <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 gap-4">
              {dailyMixes.map((mix, index) => {
                const accent = ACCENT_STYLES[mix.accent_color || 'mauve'] || ACCENT_STYLES.mauve;
                const mixNum = mix.daily_mix_number || index + 1;
                const isDownloading =
                  mix.activeJob && (mix.activeJob.status === 'downloading' || mix.activeJob.status === 'pending');

                return (
                  <div
                    key={mix.id}
                    onClick={() => onSelectPlaylist(mix.id)}
                    className={`group p-3 rounded-2xl cursor-pointer transition-all active:scale-[0.98] flex flex-col ${
                      isGlass
                        ? 'lg-card'
                        : `bg-gradient-to-b ${accent.glow} hover:bg-cat-surface0/70 border ${accent.border}`
                    }`}
                  >
                    <div className="aspect-square rounded-xl bg-cat-surface0 overflow-hidden mb-3 relative flex items-center justify-center shadow-lg">
                      {mix.cover_url ? (
                        <img
                          src={getCoverThumbUrl(mix.cover_url, 'md')}
                          alt=""
                          loading="lazy"
                          decoding="async"
                          onError={(e) => handleCoverThumbError(e, mix.cover_url)}
                          className="w-full h-full object-cover group-hover:scale-105 transition-transform duration-300"
                        />
                      ) : (
                        <Sparkles className="w-12 h-12 text-cat-mauve/60" />
                      )}

                      {/* Spotify-style Daily Mix Top Overlay */}
                      <div className="absolute inset-x-0 top-0 p-2.5 flex items-center justify-between bg-gradient-to-b from-cat-crust/85 via-cat-crust/40 to-transparent">
                        <span className="text-[10px] font-extrabold tracking-wider uppercase px-2 py-0.5 rounded-md bg-cat-crust/90 text-cat-text border border-white/10">
                          {t(`DAILY MIX #${mixNum}`, `МИКС ДНЯ #${mixNum}`)}
                        </span>
                      </div>

                      {/* Bottom Category Ribbon */}
                      <div
                        className={`absolute inset-x-0 bottom-0 px-2.5 py-1.5 bg-gradient-to-r ${accent.badgeBg} text-cat-crust font-extrabold text-[10px] tracking-wider uppercase truncate`}
                      >
                        {td(mix.category_title || mix.category_badge || t('Personal Mix', 'Персональный микс'))}
                      </div>

                      {/* Play Button Hover */}
                      <button
                        onClick={(e) => quickPlayPlaylist(e, mix.id)}
                        className={`absolute right-2 bottom-8 w-9 h-9 rounded-full flex items-center justify-center shadow-xl opacity-0 group-hover:opacity-100 transition-all translate-y-1 group-hover:translate-y-0 duration-200 hover:scale-105 active:scale-95 z-10 ${
                          isGlass ? 'lg-play-btn' : 'bg-cat-mauve text-cat-base'
                        }`}
                        title={t('Play Daily Mix', 'Включить микс дня')}
                      >
                        <Play className="w-4 h-4 fill-current ml-0.5" />
                      </button>
                    </div>

                    <h3 className="font-bold text-sm text-cat-text truncate">
                      {mix.category_title
                        ? td(mix.category_title)
                        : td(mix.name)
                            .replace(/^(?:daily\s*mix|микс\s*дня|ежедневный\s*микс)\s*(?:#\s*\d+|\d+)?\s*[•·:\-–—]\s*/i, '')
                            .trim() || td(mix.name)}
                    </h3>
                    <p className="text-[11px] text-cat-subtext0 line-clamp-2 mt-0.5 leading-snug flex-1">
                      {mix.seed_artists && mix.seed_artists.length > 0
                        ? t(
                            `${mix.seed_artists.join(', ')} and new tracks`,
                            `${mix.seed_artists.join(', ')} и новые треки`
                          )
                        : td(mix.description) || t('Fresh tracks in your style', 'Новые треки в твоем стиле')}
                    </p>

                    <div className="mt-2 pt-1.5 border-t border-cat-surface0/60 flex items-center justify-between text-[11px]">
                      {isDownloading ? (
                        <span className="text-cat-mauve font-medium flex items-center gap-1 truncate">
                          <Loader2 className="w-3 h-3 animate-spin flex-shrink-0" />
                          {t('Preloading', 'Предзагрузка')} {mix.activeJob?.downloaded_tracks || mix.track_count || 0}/
                          {mix.activeJob?.total_tracks || 25}
                        </span>
                      ) : (
                        <span className="text-cat-subtext0">
                          {formatTrackCount(mix.track_count || 0, lang)} • {t('Ready', 'Готов')}
                        </span>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}

      {/* Playlists Grid */}
      <div className="mb-8">
        <div className="flex items-center justify-between gap-3 mb-4">
          <h2 className="text-lg font-bold text-cat-text">{t('Your Playlists', 'Твои плейлисты')}</h2>
          {onOpenTrash && (
            <button
              onClick={onOpenTrash}
              className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-semibold transition-all active:scale-95 cursor-pointer border ${
                trashCount > 0
                  ? 'bg-cat-surface0/90 hover:bg-cat-surface1 text-cat-text border-cat-peach/40'
                  : 'bg-cat-surface0/60 hover:bg-cat-surface0 text-cat-subtext0 hover:text-cat-text border-cat-surface1/40'
              }`}
              title={t('Deleted playlists (kept for 7 days)', 'Удалённые плейлисты (хранятся 7 дней)')}
            >
              <Trash2 className={`w-3.5 h-3.5 ${trashCount > 0 ? 'text-cat-peach' : ''}`} />
              <span>{t('Trash', 'Корзина')}</span>
              {trashCount > 0 && (
                <span className="px-1.5 py-0.5 rounded-full bg-cat-peach/20 text-cat-peach text-[10px] font-bold leading-none">
                  {trashCount}
                </span>
              )}
            </button>
          )}
        </div>
        {playlists.length === 0 ? (
          <div className="bg-cat-mantle p-8 rounded-3xl border border-cat-surface0/60 text-center">
            <Music2 className="w-12 h-12 text-cat-subtext0/40 mx-auto mb-3" />
            <p className="text-sm text-cat-subtext0 mb-4">
              {t('You do not have any playlists yet', 'У вас пока нет плейлистов')}
            </p>
            <button
              onClick={onOpenImport}
              className="px-5 py-2.5 rounded-full bg-cat-mauve text-cat-base font-bold text-xs"
            >
              {t('Import from Spotify', 'Импортировать из Spotify')}
            </button>
          </div>
        ) : (
          <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 gap-4">
            {playlists.map((playlist) => (
              <div
                key={playlist.id}
                onClick={() => onSelectPlaylist(playlist.id)}
                className={`group p-3 rounded-2xl cursor-pointer transition-all active:scale-[0.98] ${
                  isGlass
                    ? 'lg-card'
                    : 'bg-cat-mantle hover:bg-cat-surface0/60 border border-cat-surface0/50'
                }`}
              >
                <div className="aspect-square rounded-xl bg-cat-surface0 overflow-hidden mb-3 relative flex items-center justify-center shadow-md">
                  {playlist.cover_url ? (
                    <img
                      src={getCoverThumbUrl(playlist.cover_url, 'md')}
                      alt=""
                      loading="lazy"
                      decoding="async"
                      onError={(e) => handleCoverThumbError(e, playlist.cover_url)}
                      className="w-full h-full object-cover group-hover:scale-105 transition-transform duration-300"
                    />
                  ) : (
                    <Music2 className="w-10 h-10 text-cat-mauve/50" />
                  )}
                  <button
                    onClick={(e) => quickPlayPlaylist(e, playlist.id)}
                    className={`absolute right-2 bottom-2 w-9 h-9 rounded-full flex items-center justify-center shadow-lg opacity-0 group-hover:opacity-100 transition-all translate-y-1 group-hover:translate-y-0 duration-200 ${
                      isGlass ? 'lg-play-btn' : 'bg-cat-mauve text-cat-base'
                    }`}
                  >
                    <Play className="w-4 h-4 fill-current ml-0.5" />
                  </button>
                </div>
                <h3 className="font-semibold text-sm text-cat-text truncate">{td(playlist.name)}</h3>
                <p className="text-xs text-cat-subtext0 truncate mt-0.5">
                  {playlist.track_count ? formatTrackCount(playlist.track_count, lang) : t('Playlist', 'Плейлист')}
                </p>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* Floating Scroll to Top Arrow */}
      <ScrollToTopButton containerRef={containerRef} />
    </div>
  );
});
