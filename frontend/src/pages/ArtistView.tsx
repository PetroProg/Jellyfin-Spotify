import React, { useState, useEffect, useRef, useMemo } from 'react';
import {
  ArrowLeft,
  Play,
  Shuffle,
  Music2,
  Mic2,
  Disc3,
  Library,
  Sparkles,
  Users,
  Search,
  X,
  Heart,
  ListPlus,
  Download,
  Check,
  Loader2,
  MoreHorizontal,
  ArrowUpDown,
  WifiOff,
  ChevronDown,
  ListEnd,
} from 'lucide-react';
import {
  ArtistAlbum,
  ArtistAlbumTracksResponse,
  ArtistCatalogTrack,
  ArtistPageData,
  ArtistPopularPageResponse,
  Track,
} from '../types';
import { apiRequest } from '../api/client';
import { TrackRow } from '../components/TrackRow';
import { ArtistLinks } from '../components/ArtistLinks';
import { ContextMenu } from '../components/ContextMenu';
import { AddToPlaylistModal } from '../components/AddToPlaylistModal';
import { ScrollToTopButton } from '../components/ScrollToTopButton';
import { usePlayerStore } from '../store/playerStore';
import { useNavigationStore } from '../store/navigationStore';
import { useOfflineStore } from '../store/offlineStore';
import { toast } from '../store/toastStore';
import { useI18nStore, formatTrackCount } from '../store/i18nStore';
import {
  catalogTrackToPlayable,
  getOfflineArtistTracks,
  normalizeArtistCompare,
} from '../utils/artistParser';
import { addTrackToOfflinePlaylist, shouldTrackBeCachedOffline } from '../utils/offline';

interface ArtistViewProps {
  artistName: string;
  onBack?: () => void;
}

type ArtistTab = 'overview' | 'library' | 'tracks' | 'discography';
type AlbumFilter = 'all' | 'album' | 'single_ep';
type LibrarySortField = 'default' | 'title' | 'album' | 'date' | 'duration';

function formatDuration(ms: number): string {
  const totalSecs = Math.max(0, Math.floor((ms || 0) / 1000));
  const mins = Math.floor(totalSecs / 60);
  const secs = totalSecs % 60;
  return `${mins}:${secs < 10 ? '0' : ''}${secs}`;
}

function formatFanCount(n: number | null | undefined, lang: 'en' | 'ru'): string | null {
  if (!n || n <= 0) return null;
  if (n >= 1_000_000) {
    const val = (n / 1_000_000).toFixed(1).replace(/\.0$/, '');
    return lang === 'ru' ? `${val} млн фанатов` : `${val}M fans`;
  }
  if (n >= 1_000) {
    const val = (n / 1_000).toFixed(n >= 100_000 ? 0 : 1).replace(/\.0$/, '');
    return lang === 'ru' ? `${val} тыс. фанатов` : `${val}K fans`;
  }
  return lang === 'ru' ? `${n} фанатов` : `${n} fans`;
}

export const ArtistView: React.FC<ArtistViewProps> = ({ artistName, onBack }) => {
  const { lang, t } = useI18nStore();
  const openArtist = useNavigationStore((s) => s.openArtist);
  const {
    currentTrack,
    isPlaying,
    isBuffering,
    playTrack,
    shufflePlay,
    addToQueue,
    likedTrackIds,
    toggleLikeTrack,
  } = usePlayerStore();

  const [data, setData] = useState<ArtistPageData | null>(null);
  const [loading, setLoading] = useState(true);
  const [isOfflineFallback, setIsOfflineFallback] = useState(false);
  const [avatarBroken, setAvatarBroken] = useState(false);

  const [activeTab, setActiveTab] = useState<ArtistTab>('overview');
  const [albumFilter, setAlbumFilter] = useState<AlbumFilter>('all');
  const [searchQuery, setSearchQuery] = useState('');
  const [showAllPopularOverview, setShowAllPopularOverview] = useState(false);
  const [showAllAlbumsOverview, setShowAllAlbumsOverview] = useState(false);
  const [loadingMorePopular, setLoadingMorePopular] = useState(false);
  const [popularOffset, setPopularOffset] = useState(50);

  // Library sorting
  const [libSortField, setLibSortField] = useState<LibrarySortField>('default');
  const [libSortAsc, setLibSortAsc] = useState(true);

  // Expanded Album panel
  const [selectedAlbum, setSelectedAlbum] = useState<ArtistAlbum | null>(null);
  const [albumTracksData, setAlbumTracksData] = useState<ArtistAlbumTracksResponse | null>(null);
  const [loadingAlbum, setLoadingAlbum] = useState(false);
  const [albumError, setAlbumError] = useState<string | null>(null);

  // Row action states
  const [downloadingId, setDownloadingId] = useState<string | null>(null);
  const [likingId, setLikingId] = useState<string | null>(null);
  const [menuState, setMenuState] = useState<{ track: Track; pos: { x: number; y: number } } | null>(null);
  const [addToPlaylistTrack, setAddToPlaylistTrack] = useState<Track | null>(null);
  const [addToPlaylistCatalog, setAddToPlaylistCatalog] = useState<ArtistCatalogTrack | null>(null);

  const containerRef = useRef<HTMLDivElement>(null);
  const albumPanelRef = useRef<HTMLDivElement>(null);
  const requestSeqRef = useRef(0);
  const albumReqSeqRef = useRef(0);

  const loadArtist = async () => {
    const seq = ++requestSeqRef.current;
    setLoading(true);
    setIsOfflineFallback(false);
    setAvatarBroken(false);
    setSelectedAlbum(null);
    setAlbumTracksData(null);
    setAlbumError(null);
    setActiveTab('overview');
    setSearchQuery('');
    setShowAllPopularOverview(false);
    setShowAllAlbumsOverview(false);
    setPopularOffset(50);

    try {
      const res = await apiRequest<ArtistPageData>(
        `/artists/profile?name=${encodeURIComponent(artistName)}`,
        { silentOffline: true, timeoutMs: 18000 }
      );
      if (seq !== requestSeqRef.current) return;
      setData(res);
      setPopularOffset(res.popularTracks?.length || 50);
    } catch (err: any) {
      if (seq !== requestSeqRef.current) return;
      const offlineTracks = getOfflineArtistTracks(artistName);
      setIsOfflineFallback(true);
      const fallbackCover = offlineTracks.find((tr) => tr.cover_url)?.cover_url || null;
      setData({
        artist: {
          name: artistName,
          queryName: artistName,
          cover_url: fallbackCover,
          genres: [],
          category: null,
          deezer_id: null,
          spotify_id: null,
          nb_fan: null,
          localTrackCount: offlineTracks.length,
          catalogTrackCount: offlineTracks.length,
          albumCount: 0,
        },
        localTracks: offlineTracks,
        popularTracks: [],
        hasMorePopular: false,
        popularTotal: 0,
        albums: [],
        relatedArtists: [],
      });
      if (!err?.isNetworkError && offlineTracks.length === 0) {
        toast.error(err?.message || t('Failed to load artist', 'Не удалось загрузить исполнителя'));
      }
    } finally {
      if (seq === requestSeqRef.current) {
        setLoading(false);
      }
    }
  };

  useEffect(() => {
    loadArtist();
  }, [artistName]);

  // Real-time sync when external tracks finish downloading, update, or get blacklisted
  useEffect(() => {
    const markDownloaded = (spotifyId: string, realTrack: Track) => {
      if (!realTrack || !realTrack.id) return;
      const matchesCatalog = (item: ArtistCatalogTrack) =>
        (spotifyId && item.id === spotifyId) ||
        (realTrack.spotify_id && item.id === realTrack.spotify_id) ||
        item.local_track_id === realTrack.id ||
        (item.title.toLowerCase().trim() === realTrack.title.toLowerCase().trim() &&
          item.artist.toLowerCase().trim() === realTrack.artist.toLowerCase().trim());

      const normalizedReal: Track = { ...realTrack, is_downloaded: 1, isExternal: false };

      setData((prev) => {
        if (!prev) return prev;
        let popularChanged = false;
        const nextPopular = prev.popularTracks.map((item) => {
          if (matchesCatalog(item)) {
            popularChanged = true;
            return {
              ...item,
              is_downloaded: true,
              local_track_id: normalizedReal.id,
              local_track: normalizedReal,
            };
          }
          return item;
        });

        const alreadyInLocal = prev.localTracks.some(
          (lt) =>
            lt.id === normalizedReal.id ||
            (lt.title.toLowerCase().trim() === normalizedReal.title.toLowerCase().trim() &&
              lt.artist.toLowerCase().trim() === normalizedReal.artist.toLowerCase().trim())
        );

        let nextLocal = prev.localTracks;
        if (alreadyInLocal) {
          nextLocal = prev.localTracks.map((lt) => (lt.id === normalizedReal.id ? { ...lt, ...normalizedReal } : lt));
        } else if (popularChanged) {
          nextLocal = [normalizedReal, ...prev.localTracks];
        }

        if (!popularChanged && nextLocal === prev.localTracks) return prev;
        return {
          ...prev,
          localTracks: nextLocal,
          popularTracks: nextPopular,
          artist: {
            ...prev.artist,
            localTrackCount: nextLocal.length,
          },
        };
      });

      setAlbumTracksData((prev) => {
        if (!prev) return prev;
        let changed = false;
        const nextTracks = prev.tracks.map((item) => {
          if (matchesCatalog(item)) {
            changed = true;
            return {
              ...item,
              is_downloaded: true,
              local_track_id: normalizedReal.id,
              local_track: normalizedReal,
            };
          }
          return item;
        });
        return changed ? { ...prev, tracks: nextTracks } : prev;
      });
    };

    const onInstantDownloaded = (e: any) => {
      const { spotifyId, track } = e.detail || {};
      if (track) markDownloaded(spotifyId || '', track);
    };

    const onTrackUpdated = (e: any) => {
      const track: Track | undefined = e.detail;
      if (track && track.id) markDownloaded(track.spotify_id || '', track);
    };

    const onBlacklisted = (e: any) => {
      const { trackId, title, artist } = e.detail || {};
      const matchRemoved = (t: { id?: number | string; title: string; artist: string; local_track_id?: number | null }) =>
        (trackId && (t.id === trackId || t.local_track_id === trackId)) ||
        (title &&
          artist &&
          t.title.toLowerCase() === String(title).toLowerCase() &&
          t.artist.toLowerCase() === String(artist).toLowerCase());

      setData((prev) => {
        if (!prev) return prev;
        const nextLocal = prev.localTracks.filter((t) => !matchRemoved(t));
        const nextPopular = prev.popularTracks.filter((t) => !matchRemoved(t));
        return {
          ...prev,
          localTracks: nextLocal,
          popularTracks: nextPopular,
          artist: { ...prev.artist, localTrackCount: nextLocal.length },
        };
      });
      setAlbumTracksData((prev) => {
        if (!prev) return prev;
        return { ...prev, tracks: prev.tracks.filter((t) => !matchRemoved(t)) };
      });
    };

    window.addEventListener('jellyfy:instant_track_downloaded', onInstantDownloaded);
    window.addEventListener('jellyfy:track_updated', onTrackUpdated);
    window.addEventListener('jellyfy:track_blacklisted', onBlacklisted);
    return () => {
      window.removeEventListener('jellyfy:instant_track_downloaded', onInstantDownloaded);
      window.removeEventListener('jellyfy:track_updated', onTrackUpdated);
      window.removeEventListener('jellyfy:track_blacklisted', onBlacklisted);
    };
  }, []);

  const handleLoadMorePopular = async () => {
    if (!data || loadingMorePopular || !data.hasMorePopular) return;
    setLoadingMorePopular(true);
    try {
      const qs = new URLSearchParams({
        name: data.artist.name || artistName,
        offset: String(popularOffset),
        limit: '50',
      });
      if (data.artist.deezer_id) qs.set('deezerId', String(data.artist.deezer_id));

      const res = await apiRequest<ArtistPopularPageResponse>(`/artists/tracks?${qs.toString()}`);
      setData((prev) => {
        if (!prev) return prev;
        const existingIds = new Set(prev.popularTracks.map((tr) => tr.id));
        const existingTitles = new Set(prev.popularTracks.map((tr) => tr.title.toLowerCase().trim()));
        const fresh = (res.tracks || []).filter(
          (tr) => !existingIds.has(tr.id) && !existingTitles.has(tr.title.toLowerCase().trim())
        );
        return {
          ...prev,
          popularTracks: [...prev.popularTracks, ...fresh],
          hasMorePopular: res.hasMore && fresh.length > 0,
          popularTotal: Math.max(prev.popularTotal, res.total || 0),
        };
      });
      setPopularOffset(res.nextOffset || popularOffset + 50);
    } catch (err: any) {
      toast.error(err?.message || t('Failed to load more tracks', 'Не удалось загрузить ещё треки'));
    } finally {
      setLoadingMorePopular(false);
    }
  };

  const handleOpenAlbum = async (album: ArtistAlbum) => {
    if (selectedAlbum?.id === album.id && selectedAlbum?.source === album.source) {
      setSelectedAlbum(null);
      setAlbumTracksData(null);
      setAlbumError(null);
      return;
    }

    const seq = ++albumReqSeqRef.current;
    setSelectedAlbum(album);
    setAlbumTracksData(null);
    setAlbumError(null);
    setLoadingAlbum(true);

    setTimeout(() => {
      albumPanelRef.current?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    }, 60);

    try {
      const res = await apiRequest<ArtistAlbumTracksResponse>(
        `/artists/albums/${encodeURIComponent(album.source)}/${encodeURIComponent(album.id)}/tracks`,
        { timeoutMs: 18000 }
      );
      if (seq !== albumReqSeqRef.current) return;
      setAlbumTracksData(res);
    } catch (err: any) {
      if (seq !== albumReqSeqRef.current) return;
      setAlbumError(err?.message || t('Failed to load album tracks', 'Не удалось загрузить треки альбома'));
    } finally {
      if (seq === albumReqSeqRef.current) {
        setLoadingAlbum(false);
      }
    }
  };

  // Merged deduplicated list of ALL artist tracks (popular catalog + any extra local library tracks)
  const allMergedCatalogTracks: ArtistCatalogTrack[] = useMemo(() => {
    if (!data) return [];
    const list: ArtistCatalogTrack[] = [...data.popularTracks];
    const coveredLocalIds = new Set<number>();
    const coveredKeys = new Set<string>();

    for (const pt of data.popularTracks) {
      if (pt.local_track_id) coveredLocalIds.add(pt.local_track_id);
      coveredKeys.add(pt.title.toLowerCase().trim());
    }

    for (const lt of data.localTracks) {
      if (coveredLocalIds.has(lt.id) || coveredKeys.has(lt.title.toLowerCase().trim())) continue;
      list.push({
        id: lt.spotify_id || `local_${lt.id}`,
        title: lt.title,
        artist: lt.artist,
        album: lt.album || '',
        duration_ms: lt.duration_ms || 180000,
        cover_url: lt.cover_url || '',
        is_downloaded: Boolean(lt.is_downloaded ?? true),
        local_track_id: lt.id,
        local_track: lt,
      });
    }
    return list;
  }, [data]);

  // Filtered views based on searchQuery
  const cleanSearch = searchQuery.trim().toLowerCase();

  const filteredLocalTracks = useMemo(() => {
    const base = data?.localTracks || [];
    const filtered = cleanSearch
      ? base.filter(
          (tr) =>
            tr.title.toLowerCase().includes(cleanSearch) ||
            (tr.album || '').toLowerCase().includes(cleanSearch) ||
            tr.artist.toLowerCase().includes(cleanSearch)
        )
      : base;

    if (libSortField === 'default') return filtered;
    return [...filtered].sort((a, b) => {
      let comp = 0;
      if (libSortField === 'title') comp = a.title.localeCompare(b.title);
      else if (libSortField === 'album') comp = (a.album || '').localeCompare(b.album || '');
      else if (libSortField === 'duration') comp = (a.duration_ms || 0) - (b.duration_ms || 0);
      else if (libSortField === 'date') {
        comp = new Date(a.added_at || 0).getTime() - new Date(b.added_at || 0).getTime();
      }
      return libSortAsc ? comp : -comp;
    });
  }, [data?.localTracks, cleanSearch, libSortField, libSortAsc]);

  const filteredPopularTracks = useMemo(() => {
    const base = data?.popularTracks || [];
    if (!cleanSearch) return base;
    return base.filter(
      (tr) =>
        tr.title.toLowerCase().includes(cleanSearch) ||
        (tr.album || '').toLowerCase().includes(cleanSearch) ||
        tr.artist.toLowerCase().includes(cleanSearch)
    );
  }, [data?.popularTracks, cleanSearch]);

  const filteredAllTracks = useMemo(() => {
    if (!cleanSearch) return allMergedCatalogTracks;
    return allMergedCatalogTracks.filter(
      (tr) =>
        tr.title.toLowerCase().includes(cleanSearch) ||
        (tr.album || '').toLowerCase().includes(cleanSearch) ||
        tr.artist.toLowerCase().includes(cleanSearch)
    );
  }, [allMergedCatalogTracks, cleanSearch]);

  const filteredAlbums = useMemo(() => {
    const base = data?.albums || [];
    return base.filter((a) => {
      if (albumFilter === 'album' && a.record_type !== 'album' && a.record_type !== 'compilation') {
        return false;
      }
      if (albumFilter === 'single_ep' && a.record_type !== 'single' && a.record_type !== 'ep') {
        return false;
      }
      if (cleanSearch && !a.title.toLowerCase().includes(cleanSearch)) {
        return false;
      }
      return true;
    });
  }, [data?.albums, albumFilter, cleanSearch]);

  const handleSortLibrary = (field: LibrarySortField) => {
    if (libSortField === field) {
      setLibSortAsc(!libSortAsc);
    } else {
      setLibSortField(field);
      setLibSortAsc(true);
    }
  };

  // Unified playback helpers
  const playCatalogList = (items: ArtistCatalogTrack[], startIndex: number) => {
    if (!items || items.length === 0) return;
    const queue = items.map(catalogTrackToPlayable);
    const chosen = queue[startIndex] || queue[0];
    playTrack(chosen, queue, startIndex, null);
  };

  const shuffleCatalogList = (items: ArtistCatalogTrack[]) => {
    if (!items || items.length === 0) return;
    const queue = items.map(catalogTrackToPlayable);
    shufflePlay(queue, null);
  };

  const handleHeroPlay = () => {
    if (!data) return;
    if (activeTab === 'library' && filteredLocalTracks.length > 0) {
      playTrack(filteredLocalTracks[0], filteredLocalTracks, 0, null);
      return;
    }
    if (filteredAllTracks.length > 0) {
      playCatalogList(filteredAllTracks, 0);
    } else if (filteredLocalTracks.length > 0) {
      playTrack(filteredLocalTracks[0], filteredLocalTracks, 0, null);
    }
  };

  const handleHeroShuffle = () => {
    if (!data) return;
    if (activeTab === 'library' && filteredLocalTracks.length > 0) {
      shufflePlay(filteredLocalTracks, null);
      return;
    }
    if (filteredAllTracks.length > 0) {
      shuffleCatalogList(filteredAllTracks);
    } else if (filteredLocalTracks.length > 0) {
      shufflePlay(filteredLocalTracks, null);
    }
  };

  const handleDownloadCatalogTrack = async (item: ArtistCatalogTrack) => {
    if (downloadingId) return;
    setDownloadingId(item.id);
    try {
      const res = await apiRequest<{ success: boolean; track: Track }>('/tracks/download-single', {
        method: 'POST',
        body: JSON.stringify({ track: item }),
        timeoutMs: 300000,
      });
      if (res.success && res.track) {
        window.dispatchEvent(
          new CustomEvent('jellyfy:instant_track_downloaded', {
            detail: { spotifyId: item.id, track: res.track },
          })
        );
        toast.success(
          t(`"${item.title}" saved to library`, `«${item.title}» сохранена в медиатеку`)
        );
      }
    } catch (err: any) {
      toast.error(err?.message || t('Download error', 'Ошибка скачивания'));
    } finally {
      setDownloadingId(null);
    }
  };

  const handleLikeCatalogTrack = async (item: ArtistCatalogTrack) => {
    if (item.is_downloaded && item.local_track) {
      const liked = likedTrackIds.includes(item.local_track.id);
      toggleLikeTrack(item.local_track.id, item.local_track, !liked);
      return;
    }
    if (likingId) return;
    setLikingId(item.id);
    try {
      const res = await apiRequest<{ success: boolean; track: Track; liked?: boolean }>('/tracks/download-single', {
        method: 'POST',
        body: JSON.stringify({ track: item, isLikedOnly: true }),
        timeoutMs: 300000,
      });
      if (res.success && res.track) {
        const updatedLiked = Array.from(new Set([...usePlayerStore.getState().likedTrackIds, res.track.id]));
        usePlayerStore.setState({ likedTrackIds: updatedLiked });
        try {
          localStorage.setItem('jellyfy_cached_liked_ids', JSON.stringify(updatedLiked));
        } catch (_) {}
        addTrackToOfflinePlaylist(-1, res.track);
        if (shouldTrackBeCachedOffline(res.track.id, -1, updatedLiked)) {
          useOfflineStore.getState().cacheTrack(res.track);
        }
        window.dispatchEvent(
          new CustomEvent('jellyfy:instant_track_downloaded', {
            detail: { spotifyId: item.id, track: res.track },
          })
        );
        toast.success(t(`"${item.title}" added to Liked Songs`, `«${item.title}» добавлена в Любимые`));
      }
    } catch (err: any) {
      toast.error(err?.message || t('Error liking track', 'Ошибка добавления в любимые'));
    } finally {
      setLikingId(null);
    }
  };

  const handleBlacklist = async (track: Track) => {
    try {
      await apiRequest('/blacklist', {
        method: 'POST',
        body: JSON.stringify({
          title: track.title,
          artist: track.artist,
          spotify_id: track.spotify_id,
          track_id: track.id,
        }),
      });
      window.dispatchEvent(
        new CustomEvent('jellyfy:track_blacklisted', {
          detail: { trackId: track.id, title: track.title, artist: track.artist },
        })
      );
      toast.info(t(`"${track.title}" added to "Never Play This"`, `«${track.title}» добавлена в «Никогда не включать»`));
    } catch (err: any) {
      toast.error(err?.message || t('Error adding to blacklist', 'Ошибка добавления в чёрный список'));
    }
  };

  const isCatalogTrackCurrent = (item: ArtistCatalogTrack): boolean => {
    if (!currentTrack) return false;
    if (item.local_track_id && currentTrack.id === item.local_track_id) return true;
    if (item.id && currentTrack.spotify_id && currentTrack.spotify_id === item.id) return true;
    return (
      currentTrack.title.toLowerCase().trim() === item.title.toLowerCase().trim() &&
      normalizeArtistCompare(currentTrack.artist) === normalizeArtistCompare(item.artist)
    );
  };

  const renderCatalogTrackRow = (
    item: ArtistCatalogTrack,
    idx: number,
    list: ArtistCatalogTrack[],
    showTrackPosition = false
  ) => {
    const isCurrent = isCatalogTrackCurrent(item);
    const isDownloaded = item.is_downloaded && Boolean(item.local_track);
    const isLiked = isDownloaded && item.local_track ? likedTrackIds.includes(item.local_track.id) : false;
    const isDownloadingThis = downloadingId === item.id;
    const isLikingThis = likingId === item.id;

    return (
      <div
        key={`${item.id}-${idx}`}
        onClick={() => playCatalogList(list, idx)}
        className={`group flex items-center justify-between gap-2 sm:gap-3 px-2.5 sm:px-3 py-2 rounded-2xl cursor-pointer transition-all ${
          isCurrent
            ? 'bg-cat-surface0/90 text-cat-mauve ring-1 ring-cat-mauve/25'
            : 'hover:bg-cat-surface0/50 text-cat-text'
        }`}
      >
        {/* Left: Number / Play + Cover + Title & Artist/Album */}
        <div className="flex items-center gap-2.5 sm:gap-3 min-w-0 flex-1">
          <div className="w-6 text-center text-xs font-mono text-cat-subtext0 flex-shrink-0">
            {isCurrent && isBuffering && isPlaying ? (
              <Loader2 className="w-3.5 h-3.5 animate-spin text-cat-mauve mx-auto" />
            ) : isCurrent && isPlaying ? (
              <div className="flex items-center justify-center gap-0.5 h-3">
                <span className="w-0.5 h-full bg-cat-mauve animate-pulse" />
                <span className="w-0.5 h-2 bg-cat-mauve animate-pulse" />
                <span className="w-0.5 h-3 bg-cat-mauve animate-pulse" />
              </div>
            ) : (
              <span className="group-hover:hidden">
                {showTrackPosition && item.track_position ? item.track_position : idx + 1}
              </span>
            )}
            <Play className="w-3.5 h-3.5 fill-current hidden group-hover:block mx-auto text-cat-text" />
          </div>

          <div className="relative w-10 h-10 rounded-xl bg-cat-mantle overflow-hidden flex-shrink-0 flex items-center justify-center border border-cat-surface1/20">
            {item.cover_url ? (
              <img src={item.cover_url} alt="" loading="lazy" className="w-full h-full object-cover" />
            ) : (
              <Music2 className="w-4 h-4 text-cat-subtext0" />
            )}
            {isDownloaded && (
              <div
                className="absolute bottom-0.5 right-0.5 w-3.5 h-3.5 rounded-full bg-cat-green text-cat-base flex items-center justify-center shadow"
                title={t('In Library', 'В медиатеке')}
              >
                <Check className="w-2.5 h-2.5 stroke-[3]" />
              </div>
            )}
          </div>

          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-1.5 min-w-0">
              <h4
                className={`text-sm font-medium truncate ${
                  isCurrent ? 'text-cat-mauve font-semibold' : 'text-cat-text'
                }`}
              >
                {item.title}
              </h4>
              {isCurrent && currentTrack?.isPreview && (
                <span className="text-[10px] px-1.5 py-0.5 rounded-md bg-cat-mauve/20 text-cat-mauve font-semibold flex-shrink-0">
                  {t('Preview • Loading full...', 'Превью • Докачка...')}
                </span>
              )}
            </div>
            <p className="text-xs text-cat-subtext0 truncate mt-0.5">
              <ArtistLinks artist={item.artist} stopPropagation />
              {item.album && !showTrackPosition ? (
                <span className="hidden sm:inline opacity-75"> • {item.album}</span>
              ) : null}
            </p>
          </div>
        </div>

        {/* Album column on lg+ when not inside album tracklist */}
        {!showTrackPosition && (
          <div className="hidden lg:block w-1/4 text-xs text-cat-subtext0 truncate pr-2">
            {item.album || '-'}
          </div>
        )}

        {/* Right: Duration + Actions */}
        <div className="flex items-center gap-1 sm:gap-2 flex-shrink-0" onClick={(e) => e.stopPropagation()}>
          <span className="text-xs font-mono text-cat-subtext0 hidden xs:inline mr-1">
            {formatDuration(item.duration_ms)}
          </span>

          {/* Like */}
          <button
            onClick={() => handleLikeCatalogTrack(item)}
            disabled={isLikingThis}
            title={
              isLiked
                ? t('Remove from Liked', 'Удалить из любимых')
                : t('Save to Liked Songs', 'В любимые треки')
            }
            className={`p-1.5 rounded-xl transition-all active:scale-95 cursor-pointer ${
              isLiked
                ? 'text-cat-red'
                : 'text-cat-subtext0 hover:text-cat-red hover:bg-cat-surface0'
            }`}
          >
            {isLikingThis ? (
              <Loader2 className="w-4 h-4 animate-spin text-cat-red" />
            ) : (
              <Heart className={`w-4 h-4 ${isLiked ? 'fill-current' : ''}`} />
            )}
          </button>

          {/* Add to Queue */}
          <button
            onClick={() => {
              addToQueue(catalogTrackToPlayable(item));
              toast.info(t(`Added "${item.title}" to queue`, `«${item.title}» добавлена в очередь`));
            }}
            title={t('Add to Queue', 'В очередь')}
            className="hidden sm:flex p-1.5 rounded-xl text-cat-subtext0 hover:text-cat-mauve hover:bg-cat-surface0 transition-all active:scale-95 cursor-pointer"
          >
            <ListEnd className="w-4 h-4" />
          </button>

          {/* Add to Playlist */}
          <button
            onClick={() => {
              if (isDownloaded && item.local_track) {
                setAddToPlaylistTrack(item.local_track);
              } else {
                setAddToPlaylistCatalog(item);
              }
            }}
            title={t('Add to Playlist', 'Добавить в плейлист')}
            className="p-1.5 rounded-xl text-cat-subtext0 hover:text-cat-peach hover:bg-cat-surface0 transition-all active:scale-95 cursor-pointer"
          >
            <ListPlus className="w-4 h-4" />
          </button>

          {/* Download (if external) or 3-Dots Context Menu (if local) */}
          {isDownloaded && item.local_track ? (
            <button
              onClick={(e) =>
                setMenuState({
                  track: item.local_track!,
                  pos: { x: e.clientX, y: e.clientY },
                })
              }
              title={t('More options', 'Ещё')}
              className="p-1.5 rounded-xl text-cat-subtext0 hover:text-cat-text hover:bg-cat-surface0 transition-all active:scale-95 cursor-pointer"
            >
              <MoreHorizontal className="w-4 h-4" />
            </button>
          ) : (
            <button
              onClick={() => handleDownloadCatalogTrack(item)}
              disabled={isDownloadingThis}
              title={t('Save to Library', 'Сохранить в медиатеку')}
              className="p-1.5 rounded-xl text-cat-subtext0 hover:text-cat-green hover:bg-cat-surface0 transition-all active:scale-95 cursor-pointer disabled:opacity-40"
            >
              {isDownloadingThis ? (
                <Loader2 className="w-4 h-4 animate-spin text-cat-mauve" />
              ) : (
                <Download className="w-4 h-4" />
              )}
            </button>
          )}
        </div>
      </div>
    );
  };

  const renderAlbumTracklistPanel = () => {
    if (!selectedAlbum) return null;
    const year = (selectedAlbum.release_date || '').slice(0, 4);
    const typeLabel =
      selectedAlbum.record_type === 'ep'
        ? 'EP'
        : selectedAlbum.record_type === 'single'
        ? t('Single', 'Сингл')
        : selectedAlbum.record_type === 'compilation'
        ? t('Compilation', 'Сборник')
        : t('Album', 'Альбом');

    return (
      <div
        ref={albumPanelRef}
        className="mb-6 bg-cat-mantle/95 border border-cat-mauve/30 rounded-3xl p-4 sm:p-5 shadow-xl animate-in fade-in duration-200"
      >
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 pb-4 mb-3 border-b border-cat-surface0/60">
          <div className="flex items-center gap-3.5 min-w-0">
            <div className="w-16 h-16 sm:w-20 sm:h-20 rounded-2xl bg-cat-surface0 overflow-hidden flex-shrink-0 border border-cat-surface1/40 shadow-md flex items-center justify-center">
              {selectedAlbum.cover_url ? (
                <img src={selectedAlbum.cover_url} alt="" className="w-full h-full object-cover" />
              ) : (
                <Disc3 className="w-8 h-8 text-cat-mauve" />
              )}
            </div>
            <div className="min-w-0 flex-1">
              <div className="flex items-center gap-2 text-[11px] font-semibold uppercase tracking-wider text-cat-mauve">
                <span>{typeLabel}</span>
                {year && <span>• {year}</span>}
                {albumTracksData?.tracks && (
                  <span>• {formatTrackCount(albumTracksData.tracks.length, lang)}</span>
                )}
              </div>
              <h3 className="text-base sm:text-lg font-bold text-cat-text truncate mt-0.5">
                {selectedAlbum.title}
              </h3>
            </div>
          </div>

          <div className="flex items-center gap-2 flex-shrink-0">
            {albumTracksData?.tracks && albumTracksData.tracks.length > 0 && (
              <>
                <button
                  onClick={() => playCatalogList(albumTracksData.tracks, 0)}
                  className="flex items-center gap-1.5 px-4 py-2 rounded-full bg-cat-mauve text-cat-base text-xs font-bold hover:opacity-95 active:scale-95 transition-all cursor-pointer shadow-md"
                >
                  <Play className="w-3.5 h-3.5 fill-current" />
                  <span>{t('Play', 'Слушать')}</span>
                </button>
                <button
                  onClick={() => shuffleCatalogList(albumTracksData.tracks)}
                  className="flex items-center gap-1.5 px-3.5 py-2 rounded-full bg-cat-surface0 hover:bg-cat-surface1 text-cat-text text-xs font-semibold active:scale-95 transition-all cursor-pointer"
                >
                  <Shuffle className="w-3.5 h-3.5" />
                  <span className="hidden sm:inline">{t('Shuffle', 'Перемешать')}</span>
                </button>
              </>
            )}
            <button
              onClick={() => {
                setSelectedAlbum(null);
                setAlbumTracksData(null);
              }}
              title={t('Close album', 'Закрыть альбом')}
              className="p-2 rounded-full bg-cat-surface0 hover:bg-cat-surface1 text-cat-subtext0 hover:text-cat-text transition-colors cursor-pointer"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        {loadingAlbum ? (
          <div className="py-8 flex items-center justify-center gap-2 text-cat-subtext0 text-sm">
            <Loader2 className="w-5 h-5 animate-spin text-cat-mauve" />
            <span>{t('Loading album tracks...', 'Загрузка треков альбома...')}</span>
          </div>
        ) : albumError ? (
          <div className="py-6 text-center text-sm text-cat-red">{albumError}</div>
        ) : !albumTracksData || albumTracksData.tracks.length === 0 ? (
          <div className="py-6 text-center text-sm text-cat-subtext0">
            {t('No tracks found in this release', 'Треки этого релиза не найдены')}
          </div>
        ) : (
          <div className="space-y-0.5 max-h-[460px] overflow-y-auto pr-1 custom-scrollbar">
            {albumTracksData.tracks.map((tr, i) =>
              renderCatalogTrackRow(tr, i, albumTracksData.tracks, true)
            )}
          </div>
        )}
      </div>
    );
  };

  const renderAlbumGrid = (albumsToRender: ArtistAlbum[]) => {
    if (albumsToRender.length === 0) {
      return (
        <div className="py-8 text-center text-cat-subtext0 text-sm bg-cat-mantle/40 rounded-2xl border border-cat-surface0/40">
          {t('No releases found', 'Релизы не найдены')}
        </div>
      );
    }

    return (
      <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 xl:grid-cols-6 gap-3 sm:gap-4">
        {albumsToRender.map((album) => {
          const isSelected = selectedAlbum?.id === album.id && selectedAlbum?.source === album.source;
          const year = (album.release_date || '').slice(0, 4);
          const badge =
            album.record_type === 'ep'
              ? 'EP'
              : album.record_type === 'single'
              ? t('Single', 'Сингл')
              : album.record_type === 'compilation'
              ? t('Comp', 'Сборник')
              : t('Album', 'Альбом');

          return (
            <button
              key={`${album.source}-${album.id}`}
              onClick={() => handleOpenAlbum(album)}
              className={`group text-left p-2.5 sm:p-3 rounded-2xl border transition-all cursor-pointer active:scale-[0.98] ${
                isSelected
                  ? 'bg-cat-surface0 border-cat-mauve/70 ring-1 ring-cat-mauve/40 shadow-lg'
                  : 'bg-cat-mantle/80 border-cat-surface0/50 hover:bg-cat-surface0/60 hover:border-cat-surface1'
              }`}
            >
              <div className="relative aspect-square w-full rounded-xl bg-cat-surface0 overflow-hidden mb-2.5 flex items-center justify-center border border-cat-surface1/20">
                {album.cover_url ? (
                  <img
                    src={album.cover_url}
                    alt={album.title}
                    loading="lazy"
                    className="w-full h-full object-cover group-hover:scale-105 transition-transform duration-300"
                  />
                ) : (
                  <Disc3 className="w-10 h-10 text-cat-subtext0/50" />
                )}
                <div className="absolute bottom-2 right-2 w-8 h-8 rounded-full bg-cat-mauve text-cat-base flex items-center justify-center shadow-lg opacity-0 group-hover:opacity-100 translate-y-1 group-hover:translate-y-0 transition-all">
                  <Play className="w-4 h-4 fill-current ml-0.5" />
                </div>
              </div>
              <h4 className="text-xs sm:text-sm font-semibold text-cat-text truncate leading-snug">
                {album.title}
              </h4>
              <p className="text-[11px] text-cat-subtext0 truncate mt-0.5">
                {year ? `${year} • ` : ''}
                {badge}
                {album.nb_tracks ? ` • ${album.nb_tracks}` : ''}
              </p>
            </button>
          );
        })}
      </div>
    );
  };

  if (loading && !data) {
    return (
      <div className="flex-1 overflow-y-auto px-4 md:px-8 pt-4 pb-36 md:pb-12 custom-scrollbar">
        {onBack && (
          <button
            onClick={onBack}
            className="flex items-center gap-1.5 text-sm font-medium text-cat-subtext0 hover:text-cat-text mb-4 cursor-pointer"
          >
            <ArrowLeft className="w-4 h-4" />
            <span>{t('Back', 'Назад')}</span>
          </button>
        )}
        <div className="flex flex-col items-center justify-center py-24 gap-3 text-cat-subtext0">
          <Loader2 className="w-8 h-8 animate-spin text-cat-mauve" />
          <p className="text-sm font-medium">
            {t(`Loading ${artistName}...`, `Загрузка исполнителя «${artistName}»...`)}
          </p>
        </div>
      </div>
    );
  }

  const artist = data?.artist;
  const fanLabel = formatFanCount(artist?.nb_fan, lang);
  const canPlayAnything =
    (data?.localTracks.length || 0) > 0 || (data?.popularTracks.length || 0) > 0;
  const visibleOverviewPopular = showAllPopularOverview
    ? filteredPopularTracks
    : filteredPopularTracks.slice(0, 10);
  const visibleOverviewAlbums = showAllAlbumsOverview
    ? filteredAlbums
    : filteredAlbums.slice(0, 12);

  return (
    <div
      ref={containerRef}
      className="flex-1 overflow-y-auto custom-scrollbar pb-36 md:pb-12 select-none"
    >
      {/* Hero Banner */}
      <div className="relative bg-gradient-to-b from-cat-mauve/20 via-cat-mantle/70 to-cat-base px-4 md:px-8 pt-4 pb-6 border-b border-cat-surface0/40">
        {onBack && (
          <button
            onClick={onBack}
            className="inline-flex items-center gap-1.5 text-xs sm:text-sm font-medium text-cat-subtext0 hover:text-cat-text mb-4 px-2.5 py-1.5 -ml-2 rounded-xl hover:bg-cat-surface0/50 transition-colors cursor-pointer"
          >
            <ArrowLeft className="w-4 h-4" />
            <span>{t('Back', 'Назад')}</span>
          </button>
        )}

        {isOfflineFallback && (
          <div className="mb-4 px-3.5 py-2 rounded-2xl bg-cat-yellow/10 border border-cat-yellow/30 text-cat-yellow text-xs flex items-center gap-2">
            <WifiOff className="w-4 h-4 flex-shrink-0" />
            <span>
              {t(
                'Offline mode: showing cached tracks from your library',
                'Оффлайн-режим: показаны кэшированные треки из вашей медиатеки'
              )}
            </span>
          </div>
        )}

        <div className="flex flex-col sm:flex-row items-center sm:items-end gap-5 sm:gap-6">
          {/* Artist Portrait */}
          <div className="w-28 h-28 sm:w-40 sm:h-40 rounded-full bg-gradient-to-br from-cat-mauve/30 via-cat-surface0 to-cat-mantle overflow-hidden flex-shrink-0 flex items-center justify-center shadow-2xl border-2 border-cat-surface1/50">
            {artist?.cover_url && !avatarBroken ? (
              <img
                src={artist.cover_url}
                alt={artist.name}
                onError={() => setAvatarBroken(true)}
                className="w-full h-full object-cover"
              />
            ) : (
              <Mic2 className="w-12 h-12 sm:w-16 sm:h-16 text-cat-mauve/70" />
            )}
          </div>

          {/* Info & Meta */}
          <div className="flex-1 min-w-0 text-center sm:text-left">
            <span className="inline-flex items-center gap-1.5 text-[11px] font-bold uppercase tracking-widest text-cat-mauve mb-1">
              <Mic2 className="w-3.5 h-3.5" />
              {t('Artist', 'Исполнитель')}
            </span>
            <h1 className="text-2xl sm:text-4xl md:text-5xl font-black text-cat-text tracking-tight break-words">
              {artist?.name || artistName}
            </h1>

            {/* Genre Tags */}
            {artist && artist.genres.length > 0 && (
              <div className="flex flex-wrap items-center justify-center sm:justify-start gap-1.5 mt-2.5">
                {artist.genres.slice(0, 4).map((g) => (
                  <span
                    key={g}
                    className="px-2.5 py-0.5 rounded-full bg-cat-surface0/80 border border-cat-surface1/40 text-[11px] text-cat-subtext1 capitalize"
                  >
                    {g}
                  </span>
                ))}
              </div>
            )}

            {/* Counters */}
            <p className="text-xs sm:text-sm text-cat-subtext0 mt-2.5 flex flex-wrap items-center justify-center sm:justify-start gap-x-2 gap-y-1">
              {artist && artist.localTrackCount > 0 && (
                <span className="text-cat-green font-medium">
                  {t(
                    `${artist.localTrackCount} in library`,
                    `${artist.localTrackCount} в медиатеке`
                  )}
                </span>
              )}
              {artist && artist.localTrackCount > 0 && allMergedCatalogTracks.length > 0 && (
                <span className="opacity-50">•</span>
              )}
              {allMergedCatalogTracks.length > 0 && (
                <span>{formatTrackCount(Math.max(allMergedCatalogTracks.length, data?.popularTotal || 0), lang)}</span>
              )}
              {artist && artist.albumCount > 0 && (
                <>
                  <span className="opacity-50">•</span>
                  <span>
                    {t(`${artist.albumCount} releases`, `${artist.albumCount} релизов`)}
                  </span>
                </>
              )}
              {fanLabel && (
                <>
                  <span className="opacity-50">•</span>
                  <span>{fanLabel}</span>
                </>
              )}
            </p>
          </div>
        </div>

        {/* Action Bar + Filter Input */}
        <div className="mt-6 flex flex-col sm:flex-row items-stretch sm:items-center justify-between gap-3">
          <div className="flex items-center justify-center sm:justify-start gap-2.5">
            <button
              onClick={handleHeroPlay}
              disabled={!canPlayAnything}
              className="flex items-center gap-2 px-6 py-2.5 rounded-full bg-cat-mauve text-cat-base font-bold text-sm hover:opacity-95 active:scale-95 transition-all shadow-lg shadow-cat-mauve/25 disabled:opacity-40 cursor-pointer"
            >
              <Play className="w-4 h-4 fill-current" />
              <span>{t('Play', 'Слушать')}</span>
            </button>

            <button
              onClick={handleHeroShuffle}
              disabled={!canPlayAnything}
              className="flex items-center gap-2 px-4 py-2.5 rounded-full bg-cat-surface0 hover:bg-cat-surface1 text-cat-text font-semibold text-sm active:scale-95 transition-all disabled:opacity-40 cursor-pointer"
            >
              <Shuffle className="w-4 h-4" />
              <span>{t('Shuffle', 'Перемешать')}</span>
            </button>
          </div>

          {/* Search within Artist */}
          <div className="relative w-full sm:w-64">
            <Search className="w-4 h-4 text-cat-subtext0 absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder={t('Filter songs or albums...', 'Поиск по песням автора...')}
              className="w-full bg-cat-surface0/80 border border-cat-surface1/40 rounded-full pl-9 pr-8 py-2 text-xs sm:text-sm text-cat-text placeholder-cat-subtext0 focus:outline-none focus:border-cat-mauve transition-colors"
            />
            {searchQuery && (
              <button
                onClick={() => setSearchQuery('')}
                className="absolute right-2.5 top-1/2 -translate-y-1/2 p-0.5 text-cat-subtext0 hover:text-cat-text cursor-pointer"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            )}
          </div>
        </div>

        {/* Navigation Tabs */}
        <div className="mt-5 flex items-center gap-2 overflow-x-auto pb-1 no-scrollbar">
          {(
            [
              { id: 'overview', label: t('Overview', 'Обзор') },
              {
                id: 'library',
                label: t(
                  `In Library (${data?.localTracks.length || 0})`,
                  `В медиатеке (${data?.localTracks.length || 0})`
                ),
              },
              {
                id: 'tracks',
                label: t(
                  `All Songs (${allMergedCatalogTracks.length})`,
                  `Все песни (${allMergedCatalogTracks.length})`
                ),
              },
              {
                id: 'discography',
                label: t(
                  `Discography (${data?.albums.length || 0})`,
                  `Дискография (${data?.albums.length || 0})`
                ),
              },
            ] as Array<{ id: ArtistTab; label: string }>
          ).map((tab) => (
            <button
              key={tab.id}
              onClick={() => setActiveTab(tab.id)}
              className={`px-4 py-1.5 rounded-full text-xs sm:text-sm font-semibold whitespace-nowrap transition-all cursor-pointer ${
                activeTab === tab.id
                  ? 'bg-cat-mauve text-cat-base shadow-sm'
                  : 'bg-cat-surface0/70 text-cat-subtext0 hover:text-cat-text hover:bg-cat-surface0'
              }`}
            >
              {tab.label}
            </button>
          ))}
        </div>
      </div>

      {/* Main Content Area */}
      <div className="px-4 md:px-8 pt-6 space-y-8">
        {/* TAB 1: OVERVIEW */}
        {activeTab === 'overview' && (
          <>
            {/* Section 1: In Your Library */}
            {filteredLocalTracks.length > 0 && (
              <section>
                <div className="flex items-center justify-between mb-3">
                  <div className="flex items-center gap-2">
                    <Library className="w-4 h-4 text-cat-green" />
                    <h2 className="text-base sm:text-lg font-bold text-cat-text">
                      {t('In Your Library', 'В вашей медиатеке')}
                    </h2>
                    <span className="text-xs px-2 py-0.5 rounded-full bg-cat-green/15 text-cat-green font-semibold">
                      {filteredLocalTracks.length}
                    </span>
                  </div>
                  {filteredLocalTracks.length > 5 && (
                    <button
                      onClick={() => setActiveTab('library')}
                      className="text-xs font-semibold text-cat-mauve hover:underline cursor-pointer"
                    >
                      {t(`Show all (${filteredLocalTracks.length})`, `Показать все (${filteredLocalTracks.length})`)}
                    </button>
                  )}
                </div>

                <div className="space-y-0.5">
                  {filteredLocalTracks.slice(0, cleanSearch ? 20 : 5).map((track, i) => (
                    <TrackRow
                      key={`lib-${track.id}`}
                      track={track}
                      index={i}
                      onPlay={() => playTrack(track, filteredLocalTracks, i, null)}
                      onOpenMenu={(e, tr) => setMenuState({ track: tr, pos: { x: e.clientX, y: e.clientY } })}
                    />
                  ))}
                </div>
              </section>
            )}

            {/* Section 2: Popular Tracks (Catalog) */}
            {filteredPopularTracks.length > 0 && (
              <section>
                <div className="flex items-center justify-between mb-3">
                  <div className="flex items-center gap-2">
                    <Sparkles className="w-4 h-4 text-cat-mauve" />
                    <h2 className="text-base sm:text-lg font-bold text-cat-text">
                      {t('Popular Tracks', 'Популярные треки')}
                    </h2>
                  </div>
                  <button
                    onClick={() => setActiveTab('tracks')}
                    className="text-xs font-semibold text-cat-mauve hover:underline cursor-pointer"
                  >
                    {t('All songs', 'Все песни')}
                  </button>
                </div>

                <div className="space-y-0.5">
                  {visibleOverviewPopular.map((item, i) =>
                    renderCatalogTrackRow(item, i, filteredPopularTracks)
                  )}
                </div>

                {/* Show more / Load more buttons */}
                <div className="mt-3 flex flex-wrap items-center gap-2">
                  {!showAllPopularOverview && filteredPopularTracks.length > 10 && (
                    <button
                      onClick={() => setShowAllPopularOverview(true)}
                      className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-cat-surface0/70 hover:bg-cat-surface0 text-xs font-semibold text-cat-text transition-colors cursor-pointer"
                    >
                      <ChevronDown className="w-4 h-4" />
                      <span>
                        {t(
                          `Show more (${filteredPopularTracks.length - 10})`,
                          `Показать ещё (${filteredPopularTracks.length - 10})`
                        )}
                      </span>
                    </button>
                  )}
                  {showAllPopularOverview && data?.hasMorePopular && !cleanSearch && (
                    <button
                      onClick={handleLoadMorePopular}
                      disabled={loadingMorePopular}
                      className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-cat-surface0/70 hover:bg-cat-surface0 text-xs font-semibold text-cat-mauve transition-colors cursor-pointer disabled:opacity-50"
                    >
                      {loadingMorePopular ? (
                        <Loader2 className="w-3.5 h-3.5 animate-spin" />
                      ) : (
                        <ChevronDown className="w-4 h-4" />
                      )}
                      <span>{t('Load more from catalog', 'Загрузить ещё треки')}</span>
                    </button>
                  )}
                </div>
              </section>
            )}

            {/* Empty state if neither local nor catalog tracks found */}
            {filteredLocalTracks.length === 0 && filteredPopularTracks.length === 0 && (
              <div className="py-12 text-center text-cat-subtext0 text-sm bg-cat-mantle/50 rounded-2xl border border-cat-surface0/40">
                {cleanSearch
                  ? t(`No tracks matching "${searchQuery}"`, `Песни по запросу «${searchQuery}» не найдены`)
                  : t('No tracks found for this artist', 'Треки этого исполнителя не найдены')}
              </div>
            )}

            {/* Section 3: Discography */}
            {(data?.albums.length || 0) > 0 && (
              <section>
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 mb-3">
                  <div className="flex items-center gap-2">
                    <Disc3 className="w-4 h-4 text-cat-peach" />
                    <h2 className="text-base sm:text-lg font-bold text-cat-text">
                      {t('Discography', 'Дискография')}
                    </h2>
                  </div>

                  <div className="flex items-center gap-1.5">
                    {(
                      [
                        { id: 'all', label: t('All', 'Все') },
                        { id: 'album', label: t('Albums', 'Альбомы') },
                        { id: 'single_ep', label: t('Singles & EPs', 'Синглы и EP') },
                      ] as Array<{ id: AlbumFilter; label: string }>
                    ).map((f) => (
                      <button
                        key={f.id}
                        onClick={() => setAlbumFilter(f.id)}
                        className={`px-3 py-1 rounded-full text-xs font-semibold transition-colors cursor-pointer ${
                          albumFilter === f.id
                            ? 'bg-cat-peach/20 text-cat-peach border border-cat-peach/40'
                            : 'bg-cat-surface0/60 text-cat-subtext0 hover:text-cat-text'
                        }`}
                      >
                        {f.label}
                      </button>
                    ))}
                  </div>
                </div>

                {renderAlbumTracklistPanel()}
                {renderAlbumGrid(visibleOverviewAlbums)}

                {!showAllAlbumsOverview && filteredAlbums.length > 12 && (
                  <button
                    onClick={() => setShowAllAlbumsOverview(true)}
                    className="mt-4 inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-cat-surface0/70 hover:bg-cat-surface0 text-xs font-semibold text-cat-text transition-colors cursor-pointer"
                  >
                    <ChevronDown className="w-4 h-4" />
                    <span>
                      {t(
                        `Show all releases (${filteredAlbums.length})`,
                        `Показать все релизы (${filteredAlbums.length})`
                      )}
                    </span>
                  </button>
                )}
              </section>
            )}

            {/* Section 4: Similar / Related Artists */}
            {(data?.relatedArtists.length || 0) > 0 && !cleanSearch && (
              <section>
                <div className="flex items-center gap-2 mb-3">
                  <Users className="w-4 h-4 text-cat-blue" />
                  <h2 className="text-base sm:text-lg font-bold text-cat-text">
                    {t('Fans Also Like', 'Похожие исполнители')}
                  </h2>
                </div>

                <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-6 gap-3 sm:gap-4">
                  {data!.relatedArtists.map((rel, idx) => (
                    <button
                      key={`${rel.name}-${idx}`}
                      onClick={() => openArtist(rel.name)}
                      className="group flex flex-col items-center text-center p-3 rounded-2xl bg-cat-mantle/80 border border-cat-surface0/50 hover:bg-cat-surface0/60 hover:border-cat-surface1 transition-all cursor-pointer active:scale-[0.98]"
                    >
                      <div className="w-20 h-20 sm:w-24 sm:h-24 rounded-full bg-cat-surface0 overflow-hidden mb-2.5 flex items-center justify-center border border-cat-surface1/30 shadow-md">
                        {rel.cover_url ? (
                          <img
                            src={rel.cover_url}
                            alt={rel.name}
                            loading="lazy"
                            className="w-full h-full object-cover group-hover:scale-105 transition-transform duration-300"
                          />
                        ) : (
                          <Mic2 className="w-8 h-8 text-cat-mauve/60" />
                        )}
                      </div>
                      <span className="text-xs sm:text-sm font-semibold text-cat-text group-hover:text-cat-mauve transition-colors line-clamp-2">
                        {rel.name}
                      </span>
                      <span className="text-[11px] text-cat-subtext0 mt-0.5">
                        {t('Artist', 'Исполнитель')}
                      </span>
                    </button>
                  ))}
                </div>
              </section>
            )}
          </>
        )}

        {/* TAB 2: IN LIBRARY */}
        {activeTab === 'library' && (
          <section>
            {filteredLocalTracks.length > 0 && (
              <div className="border-b border-cat-surface0/60 pb-2 mb-2 flex items-center justify-between text-xs font-semibold text-cat-subtext0 px-2 sm:px-3">
                <div className="flex items-center gap-3 sm:gap-4 flex-1 md:w-2/5 md:flex-initial min-w-0">
                  <span className="w-6 text-center shrink-0">#</span>
                  <button
                    onClick={() => handleSortLibrary('title')}
                    className="flex items-center gap-1 hover:text-cat-text transition-colors truncate cursor-pointer"
                  >
                    {t('Title', 'Название')} <ArrowUpDown className="w-3 h-3 shrink-0" />
                  </button>
                </div>
                <div className="hidden md:flex items-center w-1/5 pr-3">
                  <span>{t('Artist', 'Исполнитель')}</span>
                </div>
                <div className="hidden lg:flex items-center w-1/5 pr-3">
                  <button
                    onClick={() => handleSortLibrary('album')}
                    className="flex items-center gap-1 hover:text-cat-text transition-colors cursor-pointer"
                  >
                    {t('Album', 'Альбом')} <ArrowUpDown className="w-3 h-3" />
                  </button>
                </div>
                <div className="hidden xl:flex items-center w-28 pr-3">
                  <button
                    onClick={() => handleSortLibrary('date')}
                    className="flex items-center gap-1 hover:text-cat-text transition-colors cursor-pointer"
                  >
                    {t('Date', 'Дата')} <ArrowUpDown className="w-3 h-3" />
                  </button>
                </div>
                <div className="flex items-center gap-3 sm:gap-6 shrink-0">
                  <button
                    onClick={() => handleSortLibrary('duration')}
                    className="flex items-center gap-1 hover:text-cat-text transition-colors cursor-pointer"
                  >
                    {t('Time', 'Время')} <ArrowUpDown className="w-3 h-3 shrink-0" />
                  </button>
                  <span className="w-7 shrink-0" />
                </div>
              </div>
            )}

            {filteredLocalTracks.length === 0 ? (
              <div className="py-12 text-center text-cat-subtext0 text-sm bg-cat-mantle/50 rounded-2xl border border-cat-surface0/40">
                {t('No downloaded tracks by this artist yet', 'У этого исполнителя пока нет треков в вашей медиатеке')}
              </div>
            ) : (
              <div className="space-y-0.5">
                {filteredLocalTracks.map((track, i) => (
                  <TrackRow
                    key={`tab-lib-${track.id}`}
                    track={track}
                    index={i}
                    onPlay={() => playTrack(track, filteredLocalTracks, i, null)}
                    onOpenMenu={(e, tr) => setMenuState({ track: tr, pos: { x: e.clientX, y: e.clientY } })}
                  />
                ))}
              </div>
            )}
          </section>
        )}

        {/* TAB 3: ALL SONGS */}
        {activeTab === 'tracks' && (
          <section>
            {filteredAllTracks.length === 0 ? (
              <div className="py-12 text-center text-cat-subtext0 text-sm bg-cat-mantle/50 rounded-2xl border border-cat-surface0/40">
                {t('No tracks found', 'Треки не найдены')}
              </div>
            ) : (
              <div className="space-y-0.5">
                {filteredAllTracks.map((item, i) =>
                  renderCatalogTrackRow(item, i, filteredAllTracks)
                )}
              </div>
            )}

            {data?.hasMorePopular && !cleanSearch && (
              <div className="mt-4 flex justify-center">
                <button
                  onClick={handleLoadMorePopular}
                  disabled={loadingMorePopular}
                  className="inline-flex items-center gap-2 px-5 py-2.5 rounded-full bg-cat-surface0 hover:bg-cat-surface1 text-xs sm:text-sm font-semibold text-cat-mauve transition-all cursor-pointer disabled:opacity-50"
                >
                  {loadingMorePopular ? (
                    <Loader2 className="w-4 h-4 animate-spin" />
                  ) : (
                    <ChevronDown className="w-4 h-4" />
                  )}
                  <span>{t('Load more tracks', 'Загрузить ещё треки')}</span>
                </button>
              </div>
            )}
          </section>
        )}

        {/* TAB 4: DISCOGRAPHY */}
        {activeTab === 'discography' && (
          <section>
            <div className="flex items-center gap-1.5 mb-4">
              {(
                [
                  { id: 'all', label: t('All', 'Все') },
                  { id: 'album', label: t('Albums', 'Альбомы') },
                  { id: 'single_ep', label: t('Singles & EPs', 'Синглы и EP') },
                ] as Array<{ id: AlbumFilter; label: string }>
              ).map((f) => (
                <button
                  key={f.id}
                  onClick={() => setAlbumFilter(f.id)}
                  className={`px-3.5 py-1.5 rounded-full text-xs font-semibold transition-colors cursor-pointer ${
                    albumFilter === f.id
                      ? 'bg-cat-peach/20 text-cat-peach border border-cat-peach/40'
                      : 'bg-cat-surface0/60 text-cat-subtext0 hover:text-cat-text'
                  }`}
                >
                  {f.label}
                </button>
              ))}
            </div>

            {renderAlbumTracklistPanel()}
            {renderAlbumGrid(filteredAlbums)}
          </section>
        )}
      </div>

      {/* Context Menu for Local Tracks */}
      {menuState && (
        <ContextMenu
          track={menuState.track}
          position={menuState.pos}
          onClose={() => setMenuState(null)}
          onAddToQueue={(tr) => addToQueue(tr)}
          onAddToPlaylist={(tr) => setAddToPlaylistTrack(tr)}
          onBlacklist={handleBlacklist}
        />
      )}

      {/* Add To Playlist Modal (supports both local and external catalog tracks!) */}
      {(addToPlaylistTrack || addToPlaylistCatalog) && (
        <AddToPlaylistModal
          track={addToPlaylistTrack}
          spotifyTrack={addToPlaylistCatalog}
          isOpen={Boolean(addToPlaylistTrack || addToPlaylistCatalog)}
          onClose={() => {
            setAddToPlaylistTrack(null);
            setAddToPlaylistCatalog(null);
          }}
          onSpotifyTrackDownloaded={(st, realTrack) => {
            window.dispatchEvent(
              new CustomEvent('jellyfy:instant_track_downloaded', {
                detail: { spotifyId: st.id, track: realTrack },
              })
            );
          }}
        />
      )}

      {/* Floating Scroll To Top Button */}
      <ScrollToTopButton containerRef={containerRef} resetKey={artistName} />
    </div>
  );
};
