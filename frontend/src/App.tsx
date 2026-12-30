import React, { useState, useEffect, useRef, useCallback, Suspense, lazy } from 'react';
import { WifiOff } from 'lucide-react';
import { useAuthStore } from './store/authStore';
import { apiRequest } from './api/client';
import { Playlist } from './types';
import { Sidebar } from './components/Sidebar';
import { BottomNav } from './components/BottomNav';
import { MiniPlayer } from './components/MiniPlayer';
import { FullPlayer } from './components/FullPlayer';
import { DesktopPlayer } from './components/DesktopPlayer';
import { QueueModal } from './components/QueueModal';
import { GlobalDownloadBar } from './components/GlobalDownloadBar';
import { Home } from './pages/Home';
import { Login } from './pages/Login';
import { Register } from './pages/Register';
import { usePlayerStore } from './store/playerStore';
import { useNavigationStore } from './store/navigationStore';
import { useOfflineStore } from './store/offlineStore';
import { ToastContainer } from './components/ToastContainer';
import { ConfirmModal } from './components/ConfirmModal';
import { DevicePickerModal } from './components/DevicePickerModal';
import { LiquidBackdrop } from './components/LiquidBackdrop';
import { PullToRefresh } from './components/PullToRefresh';
import { AndroidUpdateBanner } from './components/AndroidUpdateBanner';
import { useThemeStore } from './store/themeStore';
import { useAndroidUpdateStore } from './store/androidUpdateStore';
import { isNativeAndroidAudio } from './utils/nativeAudioBridge';
import { toast } from './store/toastStore';
import { useSyncStore } from './store/syncStore';
import {
  getAllOfflinePlaylists,
  getAllPlaylistsCache,
  getAllPlaylistsVersion,
  getDailyMixesVersion,
  getOfflinePlaylistData,
  saveAllPlaylistsCache,
  saveDailyMixesCache,
  saveOfflinePlaylistData,
} from './utils/offline';
import { getToken, setToken } from './api/client';
import { Track, User } from './types';
import { shouldAvoidBackgroundOfflineSync } from './utils/networkQuality';
import { drainOutbox } from './utils/outbox';
import { checkAndApplyPwaUpdateIfIdle } from './utils/pwaUpdate';
import { runRegisteredPageRefreshes } from './utils/pullRefresh';
import { useI18nStore, tr } from './store/i18nStore';

// Code-split heavy secondary views to speed up cold startup in PWA & Android WebView
const PlaylistView = lazy(() => import('./pages/PlaylistView').then((m) => ({ default: m.PlaylistView })));
const SearchImport = lazy(() => import('./pages/SearchImport').then((m) => ({ default: m.SearchImport })));
const LikedSongs = lazy(() => import('./pages/LikedSongs').then((m) => ({ default: m.LikedSongs })));
const ArtistView = lazy(() => import('./pages/ArtistView').then((m) => ({ default: m.ArtistView })));
const Settings = lazy(() => import('./pages/Settings').then((m) => ({ default: m.Settings })));
const PlaylistTrashModal = lazy(() =>
  import('./components/PlaylistTrashModal').then((m) => ({ default: m.PlaylistTrashModal }))
);

export const App: React.FC = () => {
  const isAuthenticated = useAuthStore((s) => s.isAuthenticated);
  const isLoading = useAuthStore((s) => s.isLoading);
  const fetchMe = useAuthStore((s) => s.fetchMe);
  const t = useI18nStore((s) => s.t);
  const isGlass = useThemeStore((s) => s.theme === 'liquid-glass');
  const [authMode, setAuthMode] = useState<'login' | 'register'>('login');
  
  const getInitialTab = (): string => {
    const search = window.location.search.toLowerCase();
    if (search.includes('spotify_') || (search.includes('code=') && search.includes('state='))) return 'settings';
    return 'home';
  };

  const [currentTab, setCurrentTab] = useState(getInitialTab);
  const [selectedPlaylistId, setSelectedPlaylistId] = useState<number | null>(null);
  const [selectedArtistName, setSelectedArtistName] = useState<string | null>(null);
  const [playlists, setPlaylists] = useState<Playlist[]>(() => {
    const cached = getAllPlaylistsCache();
    return cached.length > 0 ? cached : getAllOfflinePlaylists();
  });
  const [isOnline, setIsOnline] = useState(typeof navigator !== 'undefined' ? navigator.onLine : true);
  const isQueueOpen = usePlayerStore((s) => s.isQueueOpen);
  const setQueueOpen = usePlayerStore((s) => s.setQueueOpen);
  const handleToggleQueue = useCallback(() => {
    const cur = usePlayerStore.getState().isQueueOpen;
    usePlayerStore.getState().setQueueOpen(!cur);
  }, []);
  
  // Create Playlist Modal
  const [showCreateModal, setShowCreateModal] = useState(false);
  const [newPlaylistName, setNewPlaylistName] = useState('');
  const [newPlaylistDesc, setNewPlaylistDesc] = useState('');

  // Playlist Trash Modal
  const [showTrashModal, setShowTrashModal] = useState(false);
  const [trashCount, setTrashCount] = useState(0);

  const isFullPlayerOpen = usePlayerStore((s) => s.isFullPlayerOpen);
  const isDevicePickerOpen = useSyncStore((s) => s.isDevicePickerOpen);

  const modalsRef = useRef({ showCreateModal, showTrashModal, isQueueOpen });
  useEffect(() => {
    modalsRef.current = { showCreateModal, showTrashModal, isQueueOpen };
  }, [showCreateModal, showTrashModal, isQueueOpen]);

  const navStateRef = useRef({ currentTab, selectedPlaylistId, selectedArtistName });
  useEffect(() => {
    navStateRef.current = { currentTab, selectedPlaylistId, selectedArtistName };
  }, [currentTab, selectedPlaylistId, selectedArtistName]);

  useEffect(() => {
    useNavigationStore.getState().registerOpenArtistHandler((artistName: string) => {
      const clean = String(artistName || '').trim();
      if (!clean) return;
      const playerStore = usePlayerStore.getState();
      const wasFullOpen = playerStore.isFullPlayerOpen;
      if (wasFullOpen) {
        playerStore.setFullPlayerOpen(false);
      }
      if (playerStore.isQueueOpen) {
        playerStore.setQueueOpen(false);
      }

      const cur = navStateRef.current;
      const isSameArtist =
        cur.currentTab === 'artist' &&
        (cur.selectedArtistName || '').toLowerCase() === clean.toLowerCase();

      if (isSameArtist) {
        if (wasFullOpen && window.history.state?.isFullPlayer) {
          window.history.back();
        }
        return;
      }

      setCurrentTab('artist');
      setSelectedPlaylistId(null);
      setSelectedArtistName(clean);

      if (wasFullOpen && window.history.state?.isFullPlayer) {
        window.history.replaceState(
          { tab: 'artist', playlistId: null, artistName: clean, isFullPlayer: false },
          '',
          '/'
        );
      } else {
        window.history.pushState(
          { tab: 'artist', playlistId: null, artistName: clean, isFullPlayer: false },
          '',
          '/'
        );
      }
    });
  }, []);

  useEffect(() => {
    // Intercept OAuth callback if intercepted by Service Worker
    const searchParams = new URLSearchParams(window.location.search);
    const code = searchParams.get('code');
    const state = searchParams.get('state');

    if (code && state) {
      (async () => {
        try {
          const res = await fetch(`/api/spotify/callback?code=${encodeURIComponent(code)}&state=${encodeURIComponent(state)}`, {
            headers: { 'Accept': 'application/json' }
          });
          const data = await res.json().catch(() => ({}));
          if (res.ok && data.success) {
            toast.success(
              tr('Spotify account connected! The 100-track limit is removed.', 'Аккаунт Spotify успешно подключен! Лимит на 100 треков снят.'),
              tr('Spotify Connected', 'Spotify подключен')
            );
            setCurrentTab('settings');
            window.history.replaceState({ tab: 'settings', playlistId: null, isFullPlayer: false }, '', '/');
          } else {
            toast.error(
              data.error || tr('Spotify authorization error', 'Ошибка авторизации Spotify'),
              tr('Spotify Error', 'Ошибка Spotify')
            );
            setCurrentTab('settings');
            window.history.replaceState({ tab: 'settings', playlistId: null, isFullPlayer: false }, '', '/');
          }
        } catch (err: any) {
          toast.error(
            err.message || tr('Error processing authorization', 'Ошибка обработки авторизации'),
            tr('Spotify Error', 'Ошибка Spotify')
          );
        }
      })();
    }

    // Gracefully override native window.alert with custom Catppuccin toast
    window.alert = (msg?: any) => {
      toast.info(String(msg ?? ''));
    };

    if (!getToken()) {
      fetchMe();
    }
    useOfflineStore.getState().loadDownloaded();
    const initTab = getInitialTab();
    if (!window.history.state) {
      window.history.replaceState({ tab: initTab, playlistId: null, isFullPlayer: false }, '', '/');
    }
  }, []);

  // Sync WebSocket lifecycle with user authentication and auto-sync offline playlists
  useEffect(() => {
    useAndroidUpdateStore.getState().initListener();
    if (isAuthenticated) {
      useSyncStore.getState().initSync();
      // Auto-sync any tracks added to downloaded playlists in background (skip on cellular data-saver / 2G)
      setTimeout(() => {
        if (!shouldAvoidBackgroundOfflineSync()) {
          useOfflineStore.getState().syncAllDownloadedPlaylists();
        }
      }, 3000);
      // Silently check for native Android APK updates on startup
      if (isNativeAndroidAudio()) {
        setTimeout(() => {
          useAndroidUpdateStore.getState().checkForUpdate({ silent: true });
        }, 2000);
      }
    } else {
      useSyncStore.getState().disconnectSync();
    }
  }, [isAuthenticated]);

  // Sync mobile fullPlayer opening with history
  useEffect(() => {
    if (isFullPlayerOpen) {
      if (!window.history.state?.isFullPlayer) {
        window.history.pushState(
          { tab: currentTab, playlistId: selectedPlaylistId, artistName: selectedArtistName, isFullPlayer: true },
          '',
          '/'
        );
      }
    }
  }, [isFullPlayerOpen]);

  // Intercept Android hardware/gesture Back button and browser navigation
  useEffect(() => {
    const handlePopState = (e: PopStateEvent) => {
      const playerStore = usePlayerStore.getState();

      if (playerStore.isFullPlayerOpen) {
        playerStore.setFullPlayerOpen(false);
        if (!e.state?.isFullPlayer) {
          return;
        }
      }

      if (modalsRef.current.showCreateModal) {
        setShowCreateModal(false);
        return;
      }

      if (modalsRef.current.showTrashModal) {
        setShowTrashModal(false);
        return;
      }

      if (modalsRef.current.isQueueOpen) {
        setQueueOpen(false);
        return;
      }

      const state = e.state;
      if (state && typeof state.tab === 'string') {
        setCurrentTab(state.tab);
        setSelectedPlaylistId(state.playlistId ?? null);
        setSelectedArtistName(state.artistName ?? null);
      } else {
        setCurrentTab('home');
        setSelectedPlaylistId(null);
        setSelectedArtistName(null);
      }
    };

    window.addEventListener('popstate', handlePopState);
    return () => window.removeEventListener('popstate', handlePopState);
  }, []);

  const navigateTo = (
    tab: string,
    playlistId: number | null = null,
    push: boolean = true,
    artistName: string | null = null
  ) => {
    if (tab === currentTab && playlistId === selectedPlaylistId && artistName === selectedArtistName) return;

    setCurrentTab(tab);
    setSelectedPlaylistId(playlistId);
    setSelectedArtistName(artistName);

    if (push) {
      window.history.pushState(
        { tab, playlistId, artistName, isFullPlayer: false },
        '',
        '/'
      );
    }
  };

  const handleSelectPlaylist = (id: number) => {
    navigateTo('playlist', id, true);
  };

  const handleBack = () => {
    const playerStore = usePlayerStore.getState();

    if (playerStore.isFullPlayerOpen) {
      if (window.history.state?.isFullPlayer) {
        window.history.back();
      } else {
        playerStore.setFullPlayerOpen(false);
      }
      return;
    }

    if (showCreateModal) {
      setShowCreateModal(false);
      return;
    }

    if (showTrashModal) {
      setShowTrashModal(false);
      return;
    }

    if (isQueueOpen) {
      setQueueOpen(false);
      return;
    }

    if (
      window.history.state &&
      (window.history.state.tab !== 'home' ||
        window.history.state.playlistId !== null ||
        Boolean(window.history.state.artistName))
    ) {
      window.history.back();
    } else if (currentTab !== 'home' || selectedPlaylistId !== null || selectedArtistName !== null) {
      navigateTo('home', null, true, null);
    }
  };

  const runBootstrap = async () => {
    if (!getToken()) return;
    try {
      const playlistsVersion = getAllPlaylistsCache().length > 0 ? getAllPlaylistsVersion() : '';
      const cachedLikes = getOfflinePlaylistData(-1);
      const likesVersion =
        cachedLikes && cachedLikes.tracks.length > 0
          ? (localStorage.getItem('jellyfy_cached_liked_version') || cachedLikes.version || '')
          : '';
      const dailyMixesVersion = getDailyMixesVersion();

      const data = await apiRequest<{
        user?: User;
        trashCount?: number;
        playlists?: { upToDate?: boolean; version?: string; items?: Playlist[] };
        likes?: { upToDate?: boolean; version?: string; tracks?: Track[] };
        dailyMixes?: { upToDate?: boolean; version?: string; items?: Playlist[] };
      }>('/bootstrap', {
        method: 'POST',
        body: JSON.stringify({ playlistsVersion, likesVersion, dailyMixesVersion }),
        silentOffline: true,
        timeoutMs: 15000,
      });

      if (data.user) {
        useAuthStore.getState().hydrateUser(data.user);
      }

      if (typeof data.trashCount === 'number') {
        setTrashCount(data.trashCount);
      }

      if (data.playlists) {
        if (!data.playlists.upToDate && Array.isArray(data.playlists.items)) {
          setPlaylists(data.playlists.items);
          saveAllPlaylistsCache(data.playlists.items, data.playlists.version);
        } else if (data.playlists.version) {
          try { localStorage.setItem('jellyfy_all_playlists_version', data.playlists.version); } catch {}
        }
      }

      if (data.likes) {
        if (!data.likes.upToDate && Array.isArray(data.likes.tracks)) {
          const likedTracks = data.likes.tracks;
          const pendingNegIds = usePlayerStore.getState().likedTrackIds.filter((id) => id < 0);
          const ids = Array.from(new Set([...likedTracks.map((trItem) => trItem.id), ...pendingNegIds]));
          usePlayerStore.setState({ likedTrackIds: ids });
          try {
            localStorage.setItem('jellyfy_liked_ids', JSON.stringify(ids));
            localStorage.setItem('jellyfy_cached_liked_ids', JSON.stringify(ids));
            if (data.likes.version) {
              localStorage.setItem('jellyfy_cached_liked_version', data.likes.version);
            }
          } catch {}
          const likedPl: Playlist = {
            id: -1,
            name: 'Любимые треки',
            description: 'Ваша медиатека сохраненных композиций',
            created_at: new Date().toISOString(),
            track_count: likedTracks.length,
          };
          saveOfflinePlaylistData(likedPl, likedTracks, false, data.likes.version);
          if (useOfflineStore.getState().isDownloaded(-1) && likedTracks.length > 0) {
            useOfflineStore.getState().syncPlaylist(-1, likedTracks, likedPl);
          }
        }
      }

      if (data.dailyMixes) {
        if (!data.dailyMixes.upToDate && Array.isArray(data.dailyMixes.items)) {
          saveDailyMixesCache(data.dailyMixes.items, data.dailyMixes.version);
          window.dispatchEvent(
            new CustomEvent('jellyfy:daily_mixes_updated', { detail: data.dailyMixes.items })
          );
        }
        (window as any).__jellyfyLastBootstrapAt = Date.now();
      }
    } catch (err: any) {
      if (err?.status === 401) {
        setToken(null);
        useAuthStore.getState().logout();
        return;
      }
      // Graceful fallback to individual cached/offline paths
      fetchMe();
      const cached = getAllPlaylistsCache();
      if (cached && cached.length > 0) {
        setPlaylists(cached);
      } else {
        setPlaylists(getAllOfflinePlaylists());
      }
    }
  };

  useEffect(() => {
    const handleOnline = () => {
      setIsOnline(true);
      runBootstrap();
      if (!shouldAvoidBackgroundOfflineSync()) {
        useOfflineStore.getState().syncAllDownloadedPlaylists();
      }
      useOfflineStore.getState().resumePendingDownloads();
      useSyncStore.getState().initSync();
    };
    const handleOffline = () => {
      setIsOnline(false);
    };

    const handleVisibilityChange = () => {
      if (document.visibilityState === 'visible') {
        useOfflineStore.getState().resumePendingDownloads();
      }
    };

    const handleIdbReady = () => {
      const cached = getAllPlaylistsCache();
      if (cached.length > 0) {
        setPlaylists((prev) => (prev.length === 0 ? cached : prev));
      }
    };

    window.addEventListener('online', handleOnline);
    window.addEventListener('offline', handleOffline);
    window.addEventListener('jellyfy:idb_ready', handleIdbReady);
    document.addEventListener('visibilitychange', handleVisibilityChange);
    return () => {
      window.removeEventListener('online', handleOnline);
      window.removeEventListener('offline', handleOffline);
      window.removeEventListener('jellyfy:idb_ready', handleIdbReady);
      document.removeEventListener('visibilitychange', handleVisibilityChange);
    };
  }, []);

  const loadTrashCount = async () => {
    if (!isAuthenticated) return;
    try {
      const data = await apiRequest<{ playlists: any[] }>('/playlists/trash', { silentOffline: true });
      setTrashCount(Array.isArray(data.playlists) ? data.playlists.length : 0);
    } catch (_) {}
  };

  const loadPlaylists = async (forceFull = false) => {
    if (!isAuthenticated) return;
    try {
      const cachedList = getAllPlaylistsCache();
      const ver = !forceFull && cachedList.length > 0 ? getAllPlaylistsVersion() : '';
      const data = await apiRequest<{ upToDate?: boolean; version?: string; playlists?: Playlist[] }>(
        ver ? `/playlists?version=${encodeURIComponent(ver)}` : '/playlists',
        { silentOffline: true }
      );
      if (!data.upToDate) {
        const list = data.playlists || [];
        setPlaylists(list);
        saveAllPlaylistsCache(list, data.version);
      }
    } catch (e) {
      console.warn('[App] Failed to load playlists from network, loading offline cache:', e);
      const cached = getAllPlaylistsCache();
      if (cached && cached.length > 0) {
        setPlaylists(cached);
      } else {
        setPlaylists(getAllOfflinePlaylists());
      }
    }
    loadTrashCount();
  };

  useEffect(() => {
    if (isAuthenticated) {
      runBootstrap();
    }

    const handlePlaylistsRefresh = () => {
      loadPlaylists(true);
    };
    window.addEventListener('jellyfy:track_blacklisted', handlePlaylistsRefresh);
    window.addEventListener('jellyfy:playlists_updated', handlePlaylistsRefresh);
    return () => {
      window.removeEventListener('jellyfy:track_blacklisted', handlePlaylistsRefresh);
      window.removeEventListener('jellyfy:playlists_updated', handlePlaylistsRefresh);
    };
  }, [isAuthenticated]);

  const handleCreatePlaylist = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newPlaylistName.trim()) return;

    try {
      const res = await apiRequest<{ id?: number; playlist?: Playlist; success?: boolean }>('/playlists', {
        method: 'POST',
        body: JSON.stringify({ name: newPlaylistName, description: newPlaylistDesc }),
        silentOffline: true,
      });
      setShowCreateModal(false);
      setNewPlaylistName('');
      setNewPlaylistDesc('');
      toast.success(t('Playlist created', 'Плейлист создан'));
      await loadPlaylists();
      if (res && res.id) {
        handleSelectPlaylist(res.id);
      }
    } catch (e: any) {
      toast.error(e.message || t('Failed to create playlist', 'Ошибка создания плейлиста'));
    }
  };

  const handlePullToRefresh = async () => {
    if (typeof navigator !== 'undefined' && !navigator.onLine) {
      toast.info(
        t('Offline mode — showing cached data', 'Офлайн-режим — показаны кэшированные данные')
      );
      return;
    }

    // Check for PWA update; if playback is idle and a new version is waiting, apply it cleanly
    const updatingPwa = await checkAndApplyPwaUpdateIfIdle();
    if (updatingPwa) return;

    await Promise.allSettled([
      drainOutbox().catch(() => {}),
      runBootstrap(),
      runRegisteredPageRefreshes(),
    ]);
  };

  if (isLoading) {
    return (
      <div className={`min-h-screen relative flex items-center justify-center text-cat-subtext0 text-sm ${isGlass ? 'bg-transparent' : 'bg-cat-base'}`}>
        <LiquidBackdrop />
        <span className="relative z-10">{t('Initializing Jellyfy...', 'Инициализация Jellyfy...')}</span>
      </div>
    );
  }

  if (!isAuthenticated) {
    return authMode === 'login' ? (
      <Login onGoToRegister={() => setAuthMode('register')} />
    ) : (
      <Register onGoToLogin={() => setAuthMode('login')} />
    );
  }

  return (
    <div className={`relative flex h-screen w-screen overflow-hidden text-cat-text flex-col ${isGlass ? 'bg-transparent' : 'bg-cat-base'}`}>
      <LiquidBackdrop />
      {!isOnline && (
        <div className={`relative z-50 border-b border-cat-yellow/30 px-3 py-1.5 text-xs text-cat-yellow flex items-center justify-center gap-2 select-none ${isGlass ? 'bg-black/45 backdrop-blur-xl' : 'bg-cat-crust/95'}`}>
          <WifiOff className="w-3.5 h-3.5" />
          <span>
            {t(
              'Offline Mode • Downloaded playlists and tracks are available',
              'Офлайн-режим • Доступны скачанные плейлисты и треки'
            )}
          </span>
        </div>
      )}
      <div className="relative z-10 flex flex-1 overflow-hidden">
        {/* Left Desktop Sidebar */}
        <Sidebar
          currentTab={currentTab}
          setCurrentTab={(tab) => navigateTo(tab, null, true)}
          playlists={playlists}
          selectedPlaylistId={selectedPlaylistId}
          onSelectPlaylist={handleSelectPlaylist}
          onCreatePlaylist={() => setShowCreateModal(true)}
          trashCount={trashCount}
          onOpenTrash={() => setShowTrashModal(true)}
        />

        {/* Center Main Content Area */}
        <main className={`flex-1 flex flex-col min-w-0 relative overflow-hidden ${isGlass ? 'bg-transparent' : 'bg-cat-base'}`}>
          <PullToRefresh
            onRefresh={handlePullToRefresh}
            disabled={isFullPlayerOpen || isQueueOpen || showCreateModal || showTrashModal || isDevicePickerOpen}
          >
            <Suspense
              fallback={
                <div className="flex-1 flex items-center justify-center text-cat-subtext0 text-sm">
                  {t('Loading...', 'Загрузка...')}
                </div>
              }
            >
              {currentTab === 'home' && (
                <Home
                  playlists={playlists}
                  trashCount={trashCount}
                  onOpenTrash={() => setShowTrashModal(true)}
                  onSelectPlaylist={handleSelectPlaylist}
                  onCreatePlaylist={() => setShowCreateModal(true)}
                  onOpenImport={() => navigateTo('search', null, true)}
                  onOpenLiked={() => navigateTo('liked', null, true)}
                />
              )}

              {currentTab === 'playlist' && selectedPlaylistId && (
                <PlaylistView
                  key={selectedPlaylistId}
                  playlistId={selectedPlaylistId}
                  onBack={handleBack}
                  onRenamed={() => {
                    loadPlaylists();
                  }}
                  onDeleted={() => {
                    loadPlaylists();
                    navigateTo('home', null, true);
                  }}
                />
              )}

              {currentTab === 'search' && (
                <SearchImport
                  onOpenPlaylist={(id) => {
                    handleSelectPlaylist(id);
                    loadPlaylists();
                  }}
                  onBack={handleBack}
                />
              )}

              {currentTab === 'liked' && <LikedSongs onBack={handleBack} />}

              {currentTab === 'artist' && selectedArtistName && (
                <ArtistView
                  key={selectedArtistName}
                  artistName={selectedArtistName}
                  onBack={handleBack}
                />
              )}

              {currentTab === 'settings' && <Settings onBack={handleBack} />}
            </Suspense>
          </PullToRefresh>
        </main>
      </div>

      {/* Global Download Bar for Server & Offline Downloads */}
      <GlobalDownloadBar
        onOpenPlaylist={handleSelectPlaylist}
        onOpenLiked={() => navigateTo('liked', null, true)}
        currentPlaylistId={selectedPlaylistId}
        currentTab={currentTab}
      />

      {/* Desktop Bottom Player */}
      <DesktopPlayer onToggleQueue={handleToggleQueue} />

      {/* Mobile Floating Mini Player */}
      <MiniPlayer />

      {/* Mobile Bottom Navigation Bar */}
      <BottomNav
        currentTab={currentTab}
        setCurrentTab={(tab) => navigateTo(tab, null, true)}
        onClearSelectedPlaylist={() => setSelectedPlaylistId(null)}
      />

      {/* Mobile Full-Screen Now Playing Modal */}
      <FullPlayer />

      {/* Global Responsive Play Queue Drawer & Modal (z-[70], always displays on top of FullPlayer) */}
      <QueueModal />

      {/* Create Playlist Modal */}
      {showCreateModal && (
        <div className="fixed inset-0 z-50 bg-cat-crust/80 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="bg-cat-mantle border border-cat-surface0/80 rounded-3xl p-6 max-w-sm w-full shadow-2xl">
            <h3 className="font-bold text-lg text-cat-text mb-4">
              {t('New Playlist', 'Новый плейлист')}
            </h3>
            <form onSubmit={handleCreatePlaylist} className="space-y-4">
              <div>
                <label className="text-xs font-semibold text-cat-subtext0 uppercase tracking-wider block mb-1">
                  {t('Title', 'Название')}
                </label>
                <input
                  type="text"
                  required
                  placeholder={t('My Favorite Mix', 'Мой любимый микс')}
                  value={newPlaylistName}
                  onChange={(e) => setNewPlaylistName(e.target.value)}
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
                  value={newPlaylistDesc}
                  onChange={(e) => setNewPlaylistDesc(e.target.value)}
                  className="w-full bg-cat-surface0 border border-cat-surface1/40 rounded-2xl px-4 py-2 text-sm text-cat-text focus:outline-none focus:border-cat-mauve resize-none"
                />
              </div>

              <div className="flex gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setShowCreateModal(false)}
                  className="flex-1 py-2.5 rounded-2xl bg-cat-surface0 text-cat-text text-xs font-semibold hover:bg-cat-surface1"
                >
                  {t('Cancel', 'Отмена')}
                </button>
                <button
                  type="submit"
                  disabled={!newPlaylistName.trim()}
                  className="flex-1 py-2.5 rounded-2xl bg-cat-mauve text-cat-base text-xs font-bold hover:opacity-90 disabled:opacity-40"
                >
                  {t('Create', 'Создать')}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Toast Notifications */}
      <ToastContainer />

      {/* Native Android In-App Update Banner */}
      <AndroidUpdateBanner />

      {/* Playlist Trash Modal (7-day recovery) */}
      {showTrashModal && (
        <Suspense fallback={null}>
          <PlaylistTrashModal
            isOpen={showTrashModal}
            onClose={() => setShowTrashModal(false)}
            onRestored={() => {
              loadPlaylists();
            }}
            onCountChange={(count) => setTrashCount(count)}
          />
        </Suspense>
      )}

      {/* Modern Confirmation Modal */}
      <ConfirmModal />

      {/* Real-time Device Synchronization Picker Modal */}
      <DevicePickerModal />
    </div>
  );
};
export default App;
