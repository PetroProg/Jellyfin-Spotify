import React, { useState, useEffect } from 'react';
import {
  Search,
  Download,
  Loader2,
  Play,
  Music2,
  ExternalLink,
  ArrowLeft,
  X,
  Trash2,
  Check,
  MoreHorizontal,
  Sparkles,
  Library,
  ListPlus,
  Link2,
  ClipboardList,
  Heart
} from 'lucide-react';
import { DownloadJob, Track, SpotifySearchResult } from '../types';
import { apiRequest } from '../api/client';
import { TrackRow } from '../components/TrackRow';
import { ArtistLinks } from '../components/ArtistLinks';
import { ContextMenu } from '../components/ContextMenu';
import { AddToPlaylistModal } from '../components/AddToPlaylistModal';
import { usePlayerStore } from '../store/playerStore';
import { useOfflineStore } from '../store/offlineStore';
import { toast } from '../store/toastStore';
import { useI18nStore } from '../store/i18nStore';
import { shouldTrackBeCachedOffline, addTrackToOfflinePlaylist } from '../utils/offline';

interface SearchImportProps {
  onOpenPlaylist: (id: number) => void;
  onBack?: () => void;
}

export const SearchImport: React.FC<SearchImportProps> = ({ onOpenPlaylist, onBack }) => {
  const { t, td } = useI18nStore();
  const [spotifyUrl, setSpotifyUrl] = useState('');
  const [isImporting, setIsImporting] = useState(false);
  const [jobs, setJobs] = useState<DownloadJob[]>([]);

  // List Import State
  const [importMode, setImportMode] = useState<'url' | 'list'>('url');
  const [listText, setListText] = useState('');
  const [listPlaylistName, setListPlaylistName] = useState('');
  const [listTargetPlaylistId, setListTargetPlaylistId] = useState<string>('new');
  const [playlists, setPlaylists] = useState<Array<{ id: number; name: string }>>([]);
  const [isImportingList, setIsImportingList] = useState(false);

  // Search state
  const [searchQuery, setSearchQuery] = useState('');
  const [localResults, setLocalResults] = useState<Track[]>([]);
  const [spotifyResults, setSpotifyResults] = useState<SpotifySearchResult[]>([]);
  const [searching, setSearching] = useState(false);
  const [downloadingTrackId, setDownloadingTrackId] = useState<string | null>(null);
  const [likingTrackId, setLikingTrackId] = useState<string | null>(null);
  const [instantPlayingId, setInstantPlayingId] = useState<string | null>(null);
  const [pendingPlaySpotifyId, setPendingPlaySpotifyId] = useState<string | null>(null);

  // Modals & Menu
  const [menuState, setMenuState] = useState<{ track: Track; pos: { x: number; y: number } } | null>(null);
  const [addToPlaylistTrack, setAddToPlaylistTrack] = useState<Track | null>(null);
  const [addToPlaylistSpotify, setAddToPlaylistSpotify] = useState<SpotifySearchResult | null>(null);

  const { playTrack, addToQueue, likedTrackIds, toggleLikeTrack, currentTrack } = usePlayerStore();

  const loadPlaylists = async () => {
    try {
      const data = await apiRequest<{ playlists: Array<{ id: number; name: string }> }>('/playlists');
      const filtered = (data.playlists || []).filter(
        (p) =>
          !p.name.toLowerCase().includes('daily mix') &&
          !p.name.toLowerCase().includes('ежедневный микс') &&
          !p.name.toLowerCase().includes('микс дня') &&
          !(p as any).is_daily_mix
      );
      setPlaylists(filtered);
    } catch (_) {}
  };

  const loadJobs = async () => {
    try {
      const data = await apiRequest<{ jobs: DownloadJob[] }>('/spotify/jobs');
      setJobs(data.jobs || []);
    } catch (e) {
      console.warn(e);
    }
  };

  const handleDeleteJob = async (jobId: string) => {
    setJobs((prev) => prev.filter((j) => j.id !== jobId));
    try {
      await apiRequest(`/spotify/jobs/${jobId}`, { method: 'DELETE' });
    } catch (e) {
      console.warn(e);
      loadJobs();
    }
  };

  const handleClearCompleted = async () => {
    setJobs((prev) => prev.filter((j) => j.status !== 'completed' && j.status !== 'failed'));
    try {
      await apiRequest('/spotify/jobs', { method: 'DELETE' });
    } catch (e) {
      console.warn(e);
      loadJobs();
    }
  };

  useEffect(() => {
    loadJobs();
    loadPlaylists();
    const interval = setInterval(loadJobs, 2500);
    return () => clearInterval(interval);
  }, []);

  // Debounced search effect (350ms)
  useEffect(() => {
    const q = searchQuery.trim();
    if (!q) {
      setLocalResults([]);
      setSpotifyResults([]);
      setSearching(false);
      return;
    }

    setSearching(true);
    const timer = setTimeout(async () => {
      try {
        const data = await apiRequest<{
          localTracks: Track[];
          spotifyTracks: SpotifySearchResult[];
        }>(`/search?q=${encodeURIComponent(q)}`);
        setLocalResults(data.localTracks || []);
        setSpotifyResults(data.spotifyTracks || []);
      } catch (err) {
        console.warn(err);
      } finally {
        setSearching(false);
      }
    }, 350);

    return () => clearTimeout(timer);
  }, [searchQuery]);

  const handleImport = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!spotifyUrl) return;

    setIsImporting(true);
    try {
      const res = await apiRequest<any>('/spotify/import', {
        method: 'POST',
        body: JSON.stringify({ url: spotifyUrl }),
        timeoutMs: 180000,
      });
      setSpotifyUrl('');
      loadJobs();
      if (res.message) {
        toast.success(res.message, t('Spotify Import', 'Импорт из Spotify'));
      }
      if (res.playlistId) {
        onOpenPlaylist(res.playlistId);
      }
    } catch (err: any) {
      toast.error(err.message || t('Failed to import playlist', 'Ошибка импорта плейлиста'));
    } finally {
      setIsImporting(false);
    }
  };

  const handleImportList = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!listText.trim()) return;

    setIsImportingList(true);
    try {
      const res = await apiRequest<any>('/spotify/import-list', {
        method: 'POST',
        body: JSON.stringify({
          text: listText,
          playlistName: listPlaylistName.trim() || undefined,
          playlistId: listTargetPlaylistId !== 'new' ? Number(listTargetPlaylistId) : undefined
        }),
        timeoutMs: 180000,
      });
      setListText('');
      setListPlaylistName('');
      loadJobs();
      loadPlaylists();
      if (res.message) {
        toast.success(res.message, t('Track Import', 'Импорт треков'));
      }
      if (res.playlistId) {
        onOpenPlaylist(res.playlistId);
      }
    } catch (err: any) {
      toast.error(err.message || t('Failed to import track list', 'Ошибка импорта списка треков'));
    } finally {
      setIsImportingList(false);
    }
  };

  useEffect(() => {
    const onInstantDownloaded = (e: any) => {
      const { spotifyId, track } = e.detail || {};
      if (spotifyId && track) {
        setSpotifyResults((prev) =>
          prev.map((item) =>
            item.id === spotifyId
              ? {
                  ...item,
                  is_downloaded: true,
                  local_track_id: track.id,
                  local_track: track,
                }
              : item
          )
        );
        setLocalResults((prev) => [
          track,
          ...prev.filter(
            (t) =>
              t.id !== track.id &&
              !(t.title.toLowerCase() === track.title.toLowerCase() && t.artist.toLowerCase() === track.artist.toLowerCase())
          ),
        ]);
        setInstantPlayingId((cur) => (cur === spotifyId ? null : cur));

        // If this track was waiting for download to start playing
        setPendingPlaySpotifyId((cur) => {
          if (cur === spotifyId) {
            playTrack(track, [track], 0);
            return null;
          }
          return cur;
        });
      }
    };
    const onTrackUpdated = (e: any) => {
      const updatedTrack: Track | undefined = e.detail;
      if (!updatedTrack || !updatedTrack.id) return;
      setLocalResults((prev) => {
        let changed = false;
        const next = prev.map((t) => {
          if (t.id === updatedTrack.id) {
            changed = true;
            return { ...t, ...updatedTrack, is_downloaded: updatedTrack.is_downloaded ?? 1 };
          }
          return t;
        });
        return changed ? next : prev;
      });
      setSpotifyResults((prev) => {
        let changed = false;
        const next = prev.map((item) => {
          const matches =
            item.local_track_id === updatedTrack.id ||
            item.local_track?.id === updatedTrack.id ||
            (!!updatedTrack.spotify_id && item.id === updatedTrack.spotify_id);
          if (matches) {
            changed = true;
            const mergedTrack: Track = {
              ...(item.local_track || {}),
              ...updatedTrack,
              is_downloaded: updatedTrack.is_downloaded ?? 1,
            };
            return {
              ...item,
              is_downloaded: Boolean(mergedTrack.is_downloaded),
              local_track_id: mergedTrack.id,
              local_track: mergedTrack,
            };
          }
          return item;
        });
        return changed ? next : prev;
      });
    };
    window.addEventListener('jellyfy:instant_track_downloaded', onInstantDownloaded);
    window.addEventListener('jellyfy:track_updated', onTrackUpdated);
    return () => {
      window.removeEventListener('jellyfy:instant_track_downloaded', onInstantDownloaded);
      window.removeEventListener('jellyfy:track_updated', onTrackUpdated);
    };
  }, [playTrack]);

  const handlePlayInstant = async (st: SpotifySearchResult) => {
    if (st.is_downloaded && st.local_track) {
      playTrack(st.local_track, [st.local_track], 0);
      return;
    }

    setInstantPlayingId(st.id);
    setPendingPlaySpotifyId(null);

    try {
      const res = await apiRequest<{
        isExisting: boolean;
        isPreview?: boolean;
        isPendingDownload?: boolean;
        streamUrl?: string;
        track: Track;
      }>('/tracks/play-instant', {
        method: 'POST',
        body: JSON.stringify({ track: st }),
        timeoutMs: 30000,
      });

      if (res.isPendingDownload) {
        setPendingPlaySpotifyId(st.id);
        setInstantPlayingId(null);
        return;
      }

      if (res.track && res.streamUrl) {
        // Queue contains only this single track as requested
        playTrack(
          { ...res.track, streamUrl: res.streamUrl, isPreview: res.isPreview },
          [{ ...res.track, streamUrl: res.streamUrl, isPreview: res.isPreview }],
          0
        );

        if (res.isExisting && !res.isPreview) {
          handleSpotifyTrackDownloaded(st, res.track);
          setInstantPlayingId(null);
        }
      }
    } catch (err: any) {
      toast.error(err.message || t('Failed to play track', 'Не удалось воспроизвести трек'));
      setInstantPlayingId(null);
      setPendingPlaySpotifyId(null);
    }
  };

  const handleDownloadSingle = async (st: SpotifySearchResult) => {
    if (downloadingTrackId) return;
    setDownloadingTrackId(st.id);

    try {
      const res = await apiRequest<{ success: boolean; track: Track }>('/tracks/download-single', {
        method: 'POST',
        body: JSON.stringify({ track: st }),
        timeoutMs: 300000,
      });

      if (res.success && res.track) {
        // Update Spotify results card state
        setSpotifyResults((prev) =>
          prev.map((item) =>
            item.id === st.id
              ? {
                  ...item,
                  is_downloaded: true,
                  local_track_id: res.track.id,
                  local_track: res.track
                }
              : item
          )
        );

        // Prepend to local results (deduplicating by id and title+artist)
        setLocalResults((prev) => [
          res.track,
          ...prev.filter(
            (t) =>
              t.id !== res.track.id &&
              !(t.title.toLowerCase() === res.track.title.toLowerCase() && t.artist.toLowerCase() === res.track.artist.toLowerCase())
          )
        ]);

        // Auto-cache to device if offline downloading is enabled for any playlist containing this track or liked tracks
        const shouldCache = shouldTrackBeCachedOffline(res.track.id, undefined, usePlayerStore.getState().likedTrackIds);
        if (shouldCache) {
          useOfflineStore.getState().cacheTrack(res.track);
        }

        // Immediately start playing downloaded track
        playTrack(res.track, [res.track], 0);
      }
    } catch (err: any) {
      toast.error(err.message || t('Failed to download track', 'Ошибка скачивания трека'));
    } finally {
      setDownloadingTrackId(null);
    }
  };

  const handleLikeSpotifyTrack = async (st: SpotifySearchResult) => {
    if (likingTrackId === st.id) return;
    setLikingTrackId(st.id);

    try {
      const res = await apiRequest<{ success: boolean; track: Track; liked?: boolean }>('/tracks/download-single', {
        method: 'POST',
        body: JSON.stringify({
          track: st,
          isLikedOnly: true,
        }),
        timeoutMs: 300000,
      });

      if (res.success && res.track) {
        setSpotifyResults((prev) =>
          prev.map((item) =>
            item.id === st.id
              ? {
                  ...item,
                  is_downloaded: true,
                  local_track_id: res.track.id,
                  local_track: res.track
                }
              : item
          )
        );

        setLocalResults((prev) => [
          res.track,
          ...prev.filter(
            (t) =>
              t.id !== res.track.id &&
              !(t.title.toLowerCase() === res.track.title.toLowerCase() && t.artist.toLowerCase() === res.track.artist.toLowerCase())
          )
        ]);

        const currentLiked = usePlayerStore.getState().likedTrackIds;
        if (!currentLiked.includes(res.track.id)) {
          const nextLiked = [...currentLiked, res.track.id];
          usePlayerStore.setState({ likedTrackIds: nextLiked });
          try {
            localStorage.setItem('jellyfy_cached_liked_ids', JSON.stringify(nextLiked));
          } catch (_) {}
        }

        const shouldCache = shouldTrackBeCachedOffline(res.track.id, -1, [...currentLiked, res.track.id]);
        if (shouldCache) {
          await useOfflineStore.getState().cacheTrack(res.track);
          addTrackToOfflinePlaylist(-1, res.track);
          toast.success(
            t(
              `"${res.track.title}" added to Liked Songs and saved offline`,
              `«${res.track.title}» добавлен в любимые треки и сохранен оффлайн`
            )
          );
        } else {
          toast.success(
            t(`"${res.track.title}" added to Liked Songs`, `«${res.track.title}» добавлен в любимые треки`)
          );
        }
      }
    } catch (err: any) {
      toast.error(err.message || t('Failed to download track', 'Ошибка скачивания трека'));
    } finally {
      setLikingTrackId(null);
    }
  };

  const handleSpotifyTrackDownloaded = (st: SpotifySearchResult, newTrack: Track) => {
    setSpotifyResults((prev) =>
      prev.map((item) =>
        item.id === st.id
          ? {
              ...item,
              is_downloaded: true,
              local_track_id: newTrack.id,
              local_track: newTrack
            }
          : item
      )
    );
    setLocalResults((prev) => [
      newTrack,
      ...prev.filter(
        (t) =>
          t.id !== newTrack.id &&
          !(t.title.toLowerCase() === newTrack.title.toLowerCase() && t.artist.toLowerCase() === newTrack.artist.toLowerCase())
      )
    ]);
  };

  const handleBlacklist = async (track: Track) => {
    try {
      await usePlayerStore.getState().blacklistTrack(track);
      setLocalResults((prev) => prev.filter((t) => t.id !== track.id));
      toast.info(
        t(
          `"${track.title}" added to "Never Play" and removed from playlists`,
          `«${track.title}» добавлена в «Никогда не включать» и удалена из плейлистов`
        )
      );
    } catch (e: any) {
      toast.error(e.message || t('Failed to add to blacklist', 'Ошибка добавления в черный список'));
    }
  };

  const formatDuration = (ms: number) => {
    const totalSecs = Math.floor(ms / 1000);
    const mins = Math.floor(totalSecs / 60);
    const secs = totalSecs % 60;
    return `${mins}:${secs < 10 ? '0' : ''}${secs}`;
  };

  const hasSearch = searchQuery.trim().length > 0;

  return (
    <div className="flex-1 w-full max-w-full overflow-y-auto overflow-x-hidden px-4 md:px-8 py-6 pb-28 md:pb-24 select-none custom-scrollbar">
      {onBack && (
        <button
          onClick={onBack}
          className="inline-flex items-center gap-2 px-3.5 py-1.5 rounded-xl bg-cat-surface0/80 hover:bg-cat-surface1 border border-cat-surface1/50 text-sm font-semibold text-cat-subtext0 hover:text-cat-text transition-all duration-200 mb-4 cursor-pointer active:scale-95 group shadow-sm w-fit"
          title={t('Go back', 'Вернуться назад')}
        >
          <ArrowLeft className="w-4 h-4 text-cat-mauve transition-transform group-hover:-translate-x-1" />
          <span>{t('Back', 'Назад')}</span>
        </button>
      )}

      {/* Page Title */}
      <h1 className="text-2xl md:text-3xl font-extrabold text-cat-text mb-6">
        {t('Search & Import Songs', 'Поиск & Импорт песен')}
      </h1>

      {/* Search Input Box */}
      <div className="relative mb-8">
        <div className="relative flex items-center">
          <Search className="w-5 h-5 absolute left-4 text-cat-subtext0" />
          <input
            type="text"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder={t(
              'Search any song or paste a Spotify link (track, album, playlist)...',
              'Поиск любых песен или вставьте ссылку Spotify (трек, альбом, плейлист)...'
            )}
            className="w-full bg-cat-mantle border border-cat-surface0/80 rounded-2xl pl-12 pr-12 py-3.5 text-sm text-cat-text placeholder-cat-subtext0/60 focus:outline-none focus:border-cat-mauve shadow-lg transition-all"
          />
          {searching && (
            <Loader2 className="w-4 h-4 animate-spin text-cat-mauve absolute right-11" />
          )}
          {searchQuery && (
            <button
              onClick={() => {
                setSearchQuery('');
                setLocalResults([]);
                setSpotifyResults([]);
              }}
              className="absolute right-3 p-1.5 rounded-lg text-cat-subtext0 hover:text-cat-text cursor-pointer active:scale-90"
              title={t('Clear search', 'Очистить поиск')}
            >
              <X className="w-4 h-4" />
            </button>
          )}
        </div>
      </div>

      {/* Search Results Display */}
      {hasSearch && (
        <div className="space-y-8 mb-10 animate-in fade-in duration-200">
          {searching && localResults.length === 0 && spotifyResults.length === 0 ? (
            <div className="py-12 text-center text-cat-subtext0 text-sm flex items-center justify-center gap-2">
              <Loader2 className="w-5 h-5 animate-spin text-cat-mauve" />
              <span>{t(`Searching "${searchQuery}"...`, `Поиск «${searchQuery}»...`)}</span>
            </div>
          ) : !searching && localResults.length === 0 && spotifyResults.length === 0 ? (
            <div className="py-10 text-center text-cat-subtext0 text-sm bg-cat-mantle/50 rounded-2xl border border-cat-surface0/40">
              {t('No results found for "', 'По запросу «')}
              <span className="text-cat-text font-semibold">{searchQuery}</span>
              {t('"', '» ничего не найдено')}
            </div>
          ) : (
            <>
              {/* Section 1: In Your Library */}
              {localResults.length > 0 && (
                <div>
                  <div className="flex items-center gap-2 mb-3">
                    <Library className="w-4 h-4 text-cat-green" />
                    <h3 className="text-sm font-bold uppercase tracking-wider text-cat-text">
                      {t(`In Your Library (${localResults.length})`, `В вашей медиатеке (${localResults.length})`)}
                    </h3>
                  </div>
                  <div className="space-y-0.5">
                    {localResults.map((track, i) => (
                      <TrackRow
                        key={track.id}
                        track={track}
                        index={i}
                        onPlay={() => playTrack(track, localResults, i)}
                        onOpenMenu={(e, t) => setMenuState({ track: t, pos: { x: e.clientX, y: e.clientY } })}
                      />
                    ))}
                  </div>
                </div>
              )}

              {/* Section 2: Spotify Results */}
              {spotifyResults.length > 0 && (
                <div>
                  <div className="flex items-center gap-2 mb-3">
                    <Sparkles className="w-4 h-4 text-cat-mauve" />
                    <h3 className="text-sm font-bold uppercase tracking-wider text-cat-text">
                      {t('Found on Spotify (Catalog)', 'Найдено в Spotify (каталог)')}
                    </h3>
                  </div>
                  <div className="space-y-2">
                    {spotifyResults.map((st) => {
                      const isDownloaded = st.is_downloaded && !!st.local_track;
                      const isPlayingThisInstant = instantPlayingId === st.id;
                      const isPendingThisInstant = pendingPlaySpotifyId === st.id;
                      const isCurrentlyPlaying =
                        (isDownloaded && currentTrack?.id === st.local_track?.id) ||
                        (currentTrack?.spotify_id === st.id);

                      return (
                        <div
                          key={st.id}
                          onClick={() => handlePlayInstant(st)}
                          className={`px-2.5 py-2 sm:p-3 rounded-2xl border transition-all flex items-center justify-between gap-2 sm:gap-3 group cursor-pointer ${
                            isCurrentlyPlaying || isPlayingThisInstant || isPendingThisInstant
                              ? 'bg-cat-surface0/90 border-cat-mauve/60 shadow-md ring-1 ring-cat-mauve/30'
                              : 'bg-cat-mantle border-cat-surface0/60 hover:border-cat-surface1 hover:bg-cat-surface0/40'
                          }`}
                        >
                          {/* Cover Art & Track Info */}
                          <div className="flex items-center gap-2.5 sm:gap-3 min-w-0 flex-1">
                            <div className="relative w-10 h-10 sm:w-12 sm:h-12 rounded-xl bg-cat-surface0 overflow-hidden flex-shrink-0 flex items-center justify-center border border-cat-surface1/30 group-hover:shadow-md transition-all">
                              {st.cover_url ? (
                                <img src={st.cover_url} alt="" className="w-full h-full object-cover" />
                              ) : (
                                <Music2 className="w-5 h-5 sm:w-6 sm:h-6 text-cat-mauve" />
                              )}

                              {/* Overlay Play / Animated icon on Cover */}
                              <div
                                className={`absolute inset-0 bg-black/40 flex items-center justify-center transition-opacity ${
                                  isCurrentlyPlaying || isPlayingThisInstant || isPendingThisInstant
                                    ? 'opacity-100'
                                    : 'opacity-0 group-hover:opacity-100'
                                }`}
                              >
                                {isPlayingThisInstant ? (
                                  <span className="flex gap-0.5 items-end h-3 w-3 sm:h-3.5 sm:w-3.5 pb-0.5">
                                    <span className="w-0.5 sm:w-1 bg-white rounded-full animate-bounce [animation-delay:-0.3s] h-full" />
                                    <span className="w-0.5 sm:w-1 bg-white rounded-full animate-bounce [animation-delay:-0.15s] h-2/3" />
                                    <span className="w-0.5 sm:w-1 bg-white rounded-full animate-bounce h-4/5" />
                                  </span>
                                ) : isPendingThisInstant ? (
                                  <Loader2 className="w-3.5 h-3.5 sm:w-4 sm:h-4 text-white animate-spin" />
                                ) : (
                                  <Play className="w-4 h-4 sm:w-5 sm:h-5 text-white fill-white ml-0.5" />
                                )}
                              </div>

                              {/* Small corner badge if already downloaded to library */}
                              {isDownloaded && (
                                <div
                                  className="absolute bottom-0.5 right-0.5 w-3.5 h-3.5 rounded-full bg-cat-green text-cat-base flex items-center justify-center shadow-xs"
                                  title={t('In Library', 'В медиатеке')}
                                >
                                  <Check className="w-2.5 h-2.5 stroke-[3]" />
                                </div>
                              )}
                            </div>

                            <div className="min-w-0 flex-1">
                              <h4
                                className={`text-xs sm:text-sm font-semibold sm:font-bold truncate leading-snug ${
                                  isCurrentlyPlaying || isPlayingThisInstant || isPendingThisInstant
                                    ? 'text-cat-mauve'
                                    : 'text-cat-text'
                                }`}
                              >
                                {st.title}
                              </h4>
                              <p className="text-[11px] sm:text-xs text-cat-subtext0 truncate mt-0.5">
                                <ArtistLinks artist={st.artist} stopPropagation />{st.album ? ` • ${st.album}` : ''}
                              </p>
                            </div>
                          </div>

                          {/* Duration & Action Buttons */}
                          <div className="flex items-center gap-1.5 sm:gap-2 flex-shrink-0">
                            <span className="text-[11px] font-mono text-cat-subtext0 hidden xs:inline">
                              {formatDuration(st.duration_ms)}
                            </span>

                            {isDownloaded ? (
                              <div className="flex items-center gap-1 sm:gap-1.5">
                                <button
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    if (st.local_track) {
                                      const isStLiked = likedTrackIds.includes(st.local_track.id);
                                      toggleLikeTrack(st.local_track.id, st.local_track, !isStLiked);
                                    }
                                  }}
                                  title={
                                    st.local_track && likedTrackIds.includes(st.local_track.id)
                                      ? t('Remove from Liked', 'Удалить из любимых')
                                      : t('Save to Liked Songs', 'В любимые треки')
                                  }
                                  className={`w-7 h-7 sm:w-8 sm:h-8 rounded-xl bg-cat-surface0 hover:bg-cat-surface1 flex items-center justify-center transition-all cursor-pointer active:scale-95 ${
                                    st.local_track && likedTrackIds.includes(st.local_track.id)
                                      ? 'text-cat-red'
                                      : 'text-cat-subtext0 hover:text-cat-red'
                                  }`}
                                >
                                  <Heart
                                    className={`w-3.5 h-3.5 sm:w-4 sm:h-4 ${
                                      st.local_track && likedTrackIds.includes(st.local_track.id) ? 'fill-current' : ''
                                    }`}
                                  />
                                </button>

                                <span className="hidden md:inline-flex text-[11px] px-2 py-0.5 rounded-full bg-cat-green/20 text-cat-green font-semibold items-center gap-1">
                                  <Check className="w-3 h-3 stroke-[2.5]" />
                                  <span>{t('In Library', 'В медиатеке')}</span>
                                </span>

                                <button
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    if (st.local_track) {
                                      playTrack(st.local_track, [st.local_track], 0);
                                    }
                                  }}
                                  title={t('Play', 'Слушать')}
                                  className="w-7 h-7 sm:w-8 sm:h-8 rounded-full bg-cat-mauve text-cat-base flex items-center justify-center hover:opacity-95 active:scale-95 transition-all shadow-md cursor-pointer"
                                >
                                  <Play className="w-3.5 h-3.5 sm:w-4 sm:h-4 fill-current ml-0.5" />
                                </button>

                                <button
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    setAddToPlaylistTrack(st.local_track || null);
                                  }}
                                  title={t('Add to playlist', 'Добавить в плейлист')}
                                  className="w-7 h-7 sm:w-8 sm:h-8 rounded-xl bg-cat-surface0 hover:bg-cat-surface1 flex items-center justify-center text-cat-subtext0 hover:text-cat-mauve transition-all cursor-pointer active:scale-95"
                                >
                                  <ListPlus className="w-3.5 h-3.5 sm:w-4 sm:h-4" />
                                </button>
                              </div>
                            ) : (
                              <div className="flex items-center gap-1 sm:gap-1.5">
                                {isPlayingThisInstant ? (
                                  <div className="flex items-center gap-1 px-2 py-1 rounded-full bg-cat-mauve/20 text-cat-mauve border border-cat-mauve/40 text-[11px] font-semibold">
                                    <span className="flex gap-0.5 items-end h-2.5 w-2.5 pb-0.5">
                                      <span className="w-0.5 bg-cat-mauve rounded-full animate-bounce [animation-delay:-0.3s] h-full" />
                                      <span className="w-0.5 bg-cat-mauve rounded-full animate-bounce [animation-delay:-0.15s] h-2/3" />
                                      <span className="w-0.5 bg-cat-mauve rounded-full animate-bounce h-4/5" />
                                    </span>
                                    <span className="hidden sm:inline whitespace-nowrap">
                                      {t('Playing...', 'Играет...')}
                                    </span>
                                  </div>
                                ) : isPendingThisInstant ? (
                                  <div className="flex items-center gap-1 px-2 py-1 rounded-full bg-cat-blue/20 text-cat-blue border border-cat-blue/40 text-[11px] font-semibold">
                                    <Loader2 className="w-3 h-3 animate-spin text-cat-blue" />
                                    <span className="hidden sm:inline whitespace-nowrap">
                                      {t('Downloading...', 'Качаем...')}
                                    </span>
                                  </div>
                                ) : (
                                  <button
                                    onClick={(e) => {
                                      e.stopPropagation();
                                      handlePlayInstant(st);
                                    }}
                                    title={t('Play instantly and save to library', 'Слушать сразу и сохранить в медиатеку')}
                                    className="w-7 h-7 sm:w-8 sm:h-8 rounded-full bg-cat-mauve text-cat-base flex items-center justify-center hover:opacity-95 active:scale-95 transition-all shadow-md cursor-pointer flex-shrink-0"
                                  >
                                    <Play className="w-3.5 h-3.5 sm:w-4 sm:h-4 fill-current ml-0.5" />
                                  </button>
                                )}

                                <button
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    handleLikeSpotifyTrack(st);
                                  }}
                                  disabled={likingTrackId === st.id || downloadingTrackId === st.id}
                                  className="w-7 h-7 sm:w-auto sm:h-auto p-0 sm:px-2.5 sm:py-1.5 rounded-xl bg-cat-surface0 hover:bg-cat-surface1 border border-cat-surface1/40 text-cat-text hover:text-cat-red flex items-center justify-center gap-1.5 text-xs font-semibold transition-all disabled:opacity-50 cursor-pointer active:scale-95 shadow-xs flex-shrink-0"
                                  title={t(
                                    'Add to Liked Songs (track will download automatically)',
                                    'Добавить в любимые треки (трек скачается автоматически)'
                                  )}
                                >
                                  {likingTrackId === st.id ? (
                                    <Loader2 className="w-3.5 h-3.5 animate-spin text-cat-red" />
                                  ) : (
                                    <Heart className="w-3.5 h-3.5 text-cat-red" />
                                  )}
                                  <span className="hidden md:inline">{t('To Liked', 'В любимые')}</span>
                                </button>

                                <button
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    setAddToPlaylistSpotify(st);
                                  }}
                                  disabled={likingTrackId === st.id || downloadingTrackId === st.id}
                                  className="w-7 h-7 sm:w-auto sm:h-auto p-0 sm:px-2.5 sm:py-1.5 rounded-xl bg-cat-surface0 hover:bg-cat-surface1 border border-cat-surface1/40 text-cat-text hover:text-cat-mauve flex items-center justify-center gap-1.5 text-xs font-semibold transition-all disabled:opacity-50 cursor-pointer active:scale-95 shadow-xs flex-shrink-0"
                                  title={t(
                                    'Add to playlist (track will download automatically)',
                                    'Добавить в плейлист (трек скачается автоматически)'
                                  )}
                                >
                                  <ListPlus className="w-3.5 h-3.5 text-cat-mauve" />
                                  <span className="hidden md:inline">{t('To Playlist', 'В плейлист')}</span>
                                </button>

                                {!isPlayingThisInstant && (
                                  <button
                                    onClick={(e) => {
                                      e.stopPropagation();
                                      handleDownloadSingle(st);
                                    }}
                                    disabled={likingTrackId === st.id || downloadingTrackId === st.id}
                                    className="hidden md:inline-flex items-center gap-1.5 px-2.5 sm:px-3 py-1.5 rounded-xl bg-cat-mauve/20 hover:bg-cat-mauve text-cat-mauve hover:text-cat-base text-xs font-bold transition-all disabled:opacity-50 cursor-pointer active:scale-95 shadow-xs"
                                    title={t('Download to server in high quality', 'Скачать на сервер в высоком качестве')}
                                  >
                                    {downloadingTrackId === st.id ? (
                                      <>
                                        <Loader2 className="w-3.5 h-3.5 animate-spin" />
                                        <span className="hidden sm:inline">{t('Downloading...', 'Качается...')}</span>
                                      </>
                                    ) : (
                                      <>
                                        <Download className="w-3.5 h-3.5" />
                                        <span>{t('Download', 'Скачать')}</span>
                                      </>
                                    )}
                                  </button>
                                )}
                              </div>
                            )}

                            {st.local_track && (
                              <button
                                onClick={(e) => {
                                  e.stopPropagation();
                                  setMenuState({
                                    track: st.local_track!,
                                    pos: { x: e.clientX, y: e.clientY }
                                  });
                                }}
                                title={t('Track actions', 'Действия с треком')}
                                className="p-1.5 rounded-xl hover:bg-cat-surface0 text-cat-subtext0 hover:text-cat-text transition-colors cursor-pointer"
                              >
                                <MoreHorizontal className="w-4 h-4" />
                              </button>
                            )}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </div>
              )}
            </>
          )}
        </div>
      )}

      {/* Spotify Import Box with Tabs */}
      <div className="bg-cat-mantle rounded-3xl p-5 md:p-6 border border-cat-surface0/60 shadow-xl mb-8">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 mb-4">
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 rounded-xl bg-cat-green/20 text-cat-green flex items-center justify-center">
              <Download className="w-5 h-5" />
            </div>
            <div>
              <h2 className="text-base font-bold text-cat-text">
                {t('Import Music from Spotify', 'Импорт музыки из Spotify')}
              </h2>
              <p className="text-xs text-cat-subtext0">
                {t(
                  'By link to a playlist, album, artist, or track — or as a list from clipboard',
                  'По ссылке на плейлист, альбом, артиста или трек — либо списком из буфера обмена'
                )}
              </p>
            </div>
          </div>

          {/* Toggle buttons between URL and List */}
          <div className="flex items-center bg-cat-surface0/80 p-1 rounded-2xl border border-cat-surface1/40 self-start sm:self-auto">
            <button
              type="button"
              onClick={() => setImportMode('url')}
              className={`flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-semibold transition-all cursor-pointer ${
                importMode === 'url'
                  ? 'bg-cat-mauve text-cat-base shadow-sm'
                  : 'text-cat-subtext0 hover:text-cat-text'
              }`}
            >
              <Link2 className="w-3.5 h-3.5" />
              <span>{t('By Link', 'По ссылке')}</span>
            </button>
            <button
              type="button"
              onClick={() => setImportMode('list')}
              className={`flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-semibold transition-all cursor-pointer ${
                importMode === 'list'
                  ? 'bg-cat-mauve text-cat-base shadow-sm'
                  : 'text-cat-subtext0 hover:text-cat-text'
              }`}
            >
              <ClipboardList className="w-3.5 h-3.5" />
              <span>{t('By List (Ctrl+V)', 'Списком (Ctrl+V)')}</span>
            </button>
          </div>
        </div>

        {importMode === 'url' ? (
          <form onSubmit={handleImport} className="flex flex-col sm:flex-row gap-3 mt-2">
            <input
              type="text"
              value={spotifyUrl}
              onChange={(e) => setSpotifyUrl(e.target.value)}
              placeholder={t(
                'https://open.spotify.com/playlist/... or /album/... or /track/...',
                'https://open.spotify.com/playlist/... или /album/... или /track/...'
              )}
              className="flex-1 bg-cat-surface0 border border-cat-surface1/40 rounded-2xl px-4 py-3 text-sm text-cat-text placeholder-cat-subtext0/60 focus:outline-none focus:border-cat-mauve transition-colors"
            />
            <button
              type="submit"
              disabled={isImporting || !spotifyUrl.trim()}
              className="flex items-center justify-center gap-2 px-6 py-3 rounded-2xl bg-cat-mauve text-cat-base font-bold hover:opacity-95 active:scale-95 transition-all shadow-md disabled:opacity-40 cursor-pointer"
            >
              {isImporting ? (
                <>
                  <Loader2 className="w-4 h-4 animate-spin" />
                  <span>{t('Importing...', 'Импорт...')}</span>
                </>
              ) : (
                <span>{t('Import', 'Импортировать')}</span>
              )}
            </button>
          </form>
        ) : (
          <form onSubmit={handleImportList} className="space-y-4 mt-2">
            <div className="p-3 rounded-2xl bg-cat-surface0/50 border border-cat-surface1/30 text-xs text-cat-subtext0 space-y-1">
              <p className="font-semibold text-cat-text flex items-center gap-1.5">
                <Sparkles className="w-3.5 h-3.5 text-cat-yellow" />
                <span>
                  {t(
                    'Pro tip for playlists of any size (>100 tracks):',
                    'Лайфхак для плейлистов любого размера (>100 треков):'
                  )}
                </span>
              </p>
              <p>
                {t(
                  'In the Spotify Desktop app, open any playlist, press Ctrl+A (Select All), then Ctrl+C (Copy), and paste here with Ctrl+V. Jellyfy will download all tracks without any limits!',
                  'В приложении Spotify на ПК откройте любой плейлист, нажмите Ctrl+A (выделить всё), затем Ctrl+C (скопировать) и вставьте сюда через Ctrl+V. Приложение загрузит все треки без каких-либо лимитов!'
                )}
              </p>
            </div>

            <textarea
              rows={5}
              value={listText}
              onChange={(e) => setListText(e.target.value)}
              placeholder={t(
                'Paste links to tracks, albums, playlists or titles (one per line):\nhttps://open.spotify.com/album/5K1cercaK468GPvesblTSy\nhttps://open.spotify.com/track/4cOdK2wGLETKBW3PvgPWqT\nThree Days Grace - Never Too Late',
                'Вставьте ссылки на треки, альбомы, плейлисты или названия (по одному на строку):\nhttps://open.spotify.com/album/5K1cercaK468GPvesblTSy\nhttps://open.spotify.com/track/4cOdK2wGLETKBW3PvgPWqT\nThree Days Grace - Never Too Late'
              )}
              className="w-full bg-cat-surface0 border border-cat-surface1/40 rounded-2xl p-4 text-xs font-mono text-cat-text placeholder-cat-subtext0/50 focus:outline-none focus:border-cat-mauve transition-colors custom-scrollbar"
            />

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="text-[11px] font-semibold text-cat-subtext0 uppercase tracking-wider block mb-1.5">
                  {t('Where to save tracks', 'Куда сохранить треки')}
                </label>
                <select
                  value={listTargetPlaylistId}
                  onChange={(e) => setListTargetPlaylistId(e.target.value)}
                  className="w-full bg-cat-surface0 border border-cat-surface1/40 rounded-2xl px-3.5 py-2.5 text-xs text-cat-text focus:outline-none focus:border-cat-mauve cursor-pointer"
                >
                  <option value="new">{t('+ Create a new playlist', '+ Создать новый плейлист')}</option>
                  {playlists.map((pl) => (
                    <option key={pl.id} value={pl.id}>
                      {td(pl.name)}
                    </option>
                  ))}
                </select>
              </div>

              {listTargetPlaylistId === 'new' && (
                <div>
                  <label className="text-[11px] font-semibold text-cat-subtext0 uppercase tracking-wider block mb-1.5">
                    {t('New Playlist Name', 'Название нового плейлиста')}
                  </label>
                  <input
                    type="text"
                    value={listPlaylistName}
                    onChange={(e) => setListPlaylistName(e.target.value)}
                    placeholder={t('e.g. My Collection', 'Например: Моя коллекция')}
                    className="w-full bg-cat-surface0 border border-cat-surface1/40 rounded-2xl px-3.5 py-2.5 text-xs text-cat-text focus:outline-none focus:border-cat-mauve"
                  />
                </div>
              )}
            </div>

            <button
              type="submit"
              disabled={isImportingList || !listText.trim()}
              className="flex items-center justify-center gap-2 px-6 py-3 rounded-2xl bg-cat-mauve text-cat-base text-xs font-bold hover:opacity-95 active:scale-95 transition-all shadow-md disabled:opacity-40 cursor-pointer"
            >
              {isImportingList ? (
                <>
                  <Loader2 className="w-4 h-4 animate-spin" />
                  <span>{t('Importing list...', 'Импорт списка...')}</span>
                </>
              ) : (
                <>
                  <Download className="w-4 h-4" />
                  <span>{t('Import Track List', 'Импортировать список треков')}</span>
                </>
              )}
            </button>
          </form>
        )}
      </div>

      {/* Active & Recent Download Jobs */}
      {jobs.length > 0 && (
        <div className="mb-8">
          <div className="flex items-center justify-between mb-3">
            <h3 className="text-sm font-bold uppercase tracking-wider text-cat-subtext0">
              {t('Server Download Queue', 'Очередь скачивания на сервер')}
            </h3>
            {jobs.some((j) => j.status === 'completed' || j.status === 'failed') && (
              <button
                onClick={handleClearCompleted}
                className="text-xs text-cat-subtext0 hover:text-cat-mauve transition-colors flex items-center gap-1.5 cursor-pointer py-1 px-2.5 rounded-lg hover:bg-cat-surface0 active:scale-95"
                title={t('Clear all completed jobs', 'Очистить все завершенные задачи')}
              >
                <Trash2 className="w-3.5 h-3.5" />
                <span>{t('Clear completed', 'Очистить завершенные')}</span>
              </button>
            )}
          </div>
          <div className="space-y-3">
            {jobs.map((job) => {
              const percent = job.total_tracks > 0 ? Math.round((job.downloaded_tracks / job.total_tracks) * 100) : 0;
              return (
                <div
                  key={job.id}
                  className="bg-cat-mantle p-4 rounded-2xl border border-cat-surface0/60 flex flex-col sm:flex-row items-start sm:items-center justify-between gap-3 group"
                >
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-2">
                      <span className="font-semibold text-sm text-cat-text truncate">{td(job.playlist_name)}</span>
                      <span className={`text-[11px] px-2 py-0.5 rounded-full font-medium ${
                        job.status === 'completed'
                          ? 'bg-cat-green/20 text-cat-green'
                          : 'bg-cat-mauve/20 text-cat-mauve'
                      }`}>
                        {job.status === 'completed'
                          ? t('Completed', 'Завершено')
                          : t('Downloading', 'Загрузка')}
                      </span>
                    </div>

                    {job.current_track && (
                      <p className="text-xs text-cat-subtext0 mt-1 truncate">
                        {t('Downloading:', 'Качается:')} <span className="text-cat-text">{job.current_track}</span>
                      </p>
                    )}

                    {/* Progress Bar */}
                    <div className="w-full bg-cat-surface0 h-1.5 rounded-full overflow-hidden mt-2.5 max-w-md">
                      <div
                        className="bg-cat-mauve h-full transition-all duration-300"
                        style={{ width: `${percent}%` }}
                      />
                    </div>
                    <span className="text-[11px] font-mono text-cat-subtext0 mt-1 block">
                      {t(
                        `${job.downloaded_tracks} of ${job.total_tracks} tracks (${percent}%)`,
                        `${job.downloaded_tracks} из ${job.total_tracks} треков (${percent}%)`
                      )}
                    </span>
                  </div>

                  <div className="flex items-center gap-2 flex-shrink-0 self-end sm:self-center">
                    {job.playlist_id && (
                      <button
                        onClick={() => onOpenPlaylist(job.playlist_id)}
                        className="flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-cat-surface0 text-xs font-semibold text-cat-mauve hover:bg-cat-surface1 transition-colors"
                      >
                        <ExternalLink className="w-3.5 h-3.5" />
                        {t('Open', 'Слушать')}
                      </button>
                    )}
                    <button
                      onClick={() => handleDeleteJob(job.id)}
                      title={t('Remove from list', 'Убрать из списка')}
                      className="p-1.5 rounded-xl bg-cat-surface0 hover:bg-cat-surface1 text-cat-subtext0 hover:text-cat-red transition-colors cursor-pointer active:scale-95"
                    >
                      <X className="w-4 h-4" />
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}

      {/* Context Menu Modal */}
      {menuState && (
        <ContextMenu
          track={menuState.track}
          position={menuState.pos}
          onClose={() => setMenuState(null)}
          onAddToQueue={(t) => addToQueue(t)}
          onAddToPlaylist={(t) => setAddToPlaylistTrack(t)}
          onBlacklist={handleBlacklist}
        />
      )}

      {/* Add To Playlist Modal */}
      {(addToPlaylistTrack || addToPlaylistSpotify) && (
        <AddToPlaylistModal
          track={addToPlaylistTrack}
          spotifyTrack={addToPlaylistSpotify}
          isOpen={!!(addToPlaylistTrack || addToPlaylistSpotify)}
          onClose={() => {
            setAddToPlaylistTrack(null);
            setAddToPlaylistSpotify(null);
          }}
          onSpotifyTrackDownloaded={handleSpotifyTrackDownloaded}
        />
      )}
    </div>
  );
};
