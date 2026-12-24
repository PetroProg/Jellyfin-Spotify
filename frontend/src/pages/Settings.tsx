import React, { useState, useEffect, useRef } from 'react';
import {
  User,
  Lock,
  Trash2,
  HardDrive,
  Ban,
  LogOut,
  Check,
  AlertTriangle,
  Eye,
  EyeOff,
  ArrowLeft,
  Radio,
  ExternalLink,
  Copy,
  CheckCircle2,
  Loader2,
  RefreshCw,
  ChevronDown,
  ChevronUp,
  HelpCircle,
  Heart,
  Download,
  Globe,
  Moon,
  Clock,
  Sparkles,
  Upload,
  Database,
  Sliders,
  Disc,
  Wifi,
  BarChart3,
  Palette
} from 'lucide-react';
import { ScrollToTopButton } from '../components/ScrollToTopButton';
import { useAuthStore } from '../store/authStore';
import { usePlayerStore } from '../store/playerStore';
import { useOfflineStore } from '../store/offlineStore';
import { apiRequest } from '../api/client';
import { getOfflineStorageUsage, clearAllOfflineCache } from '../utils/offline';
import {
  StreamQualityPreference,
  getNetworkSummary,
} from '../utils/networkQuality';
import {
  StreamCacheLimitMb,
  getStreamCacheLimitMb,
  setStreamCacheLimitMb,
  getStreamCacheStats,
  clearStreamCache,
} from '../utils/streamCache';
import { BlacklistItem, DownloadJob, Playlist } from '../types';
import { toast, confirmDialog } from '../store/toastStore';
import { useI18nStore } from '../store/i18nStore';
import { useThemeStore, AppTheme } from '../store/themeStore';
import { getDiagLogText, clearDiagLog } from '../utils/playbackDiag';
import { usePageRefresh } from '../utils/pullRefresh';
import {
  isNativeAndroidAudio,
  isNativeBatteryUnrestricted,
  requestNativeBatteryUnrestricted,
} from '../utils/nativeAudioBridge';
import { useAndroidUpdateStore, formatApkSize } from '../store/androidUpdateStore';

interface SettingsProps {
  onBack?: () => void;
}

interface SpotifyOAuthStatus {
  hasCredentials: boolean;
  hasDbCredentials?: boolean;
  hasEnvCredentials?: boolean;
  isConnected: boolean;
  apiCooldown?: {
    active: boolean;
    until: string | null;
    reason: 'PREMIUM_REQUIRED' | 'FORBIDDEN' | null;
  };
  updatedAt: string | null;
  clientId: string;
  redirectUri: string;
}

interface DailyMixSchedule {
  enabled: boolean;
  hour: number;
  timezone: string;
  currentTime: string;
  currentDate: string;
  isGeneratedToday: boolean;
  isDownloading: boolean;
  mixCount: number;
  totalTracks: number;
  isOnline: boolean;
  isPlaying: boolean;
}

interface DailyMixPreferences {
  noveltyMode: 'familiar' | 'balanced' | 'discovery';
  familiarCount: number;
  sourcePlaylistIds: number[];
  includeLiked: boolean;
}

interface DailyMixSourcePlaylist {
  id: number;
  name: string;
  cover_url?: string;
  track_count: number;
}

interface QualityStats {
  total: number;
  studioCount: number;
  lowQualityCount: number;
  m4aCount: number;
  unverifiedCount: number;
  isRunning: boolean;
  progress: {
    isRunning: boolean;
    total: number;
    current: number;
    currentTrack: string;
    successCount: number;
    upgradedCount: number;
    skippedCount: number;
    errorCount: number;
  };
}

interface AdminListeningStatsResponse {
  report: {
    generatedAt: string;
    timezone: string;
    periodDays: number;
    resetAt?: string | null;
    summary: {
      totalUsers: number;
      activeUsersThisWeek: number;
      totalPlaysAllUsers: number;
      weeklyPlaysAllUsers: number;
      totalListenedSecAllUsers: number;
      weeklyListenedSecAllUsers: number;
    };
    users: Array<{
      userId: number;
      username: string;
      displayName: string;
      totalPlays: number;
      weeklyPlays: number;
      totalListenedSec: number;
      weeklyListenedSec: number;
      lastPlayedAt: string | null;
      topTracks: Array<{
        title: string;
        artist: string;
        plays: number;
        listenedSec: number;
      }>;
    }>;
  };
}

function formatListeningDuration(totalSec: number, isRu: boolean): string {
  const safeSec = Math.max(0, Math.floor(Number(totalSec) || 0));
  if (safeSec === 0) return isRu ? '0 мин' : '0m';
  if (safeSec < 60) return isRu ? '< 1 мин' : '< 1m';
  const totalMin = Math.round(safeSec / 60);
  const hours = Math.floor(totalMin / 60);
  const mins = totalMin % 60;
  if (hours === 0) return isRu ? `${mins} мин` : `${mins}m`;
  if (mins === 0) return isRu ? `${hours} ч` : `${hours}h`;
  return isRu ? `${hours} ч ${mins} мин` : `${hours}h ${mins}m`;
}

export const Settings: React.FC<SettingsProps> = ({ onBack }) => {
  const { user, logout, updateDisplayName } = useAuthStore();
  const { lang, setLang, t } = useI18nStore();
  const { theme, setTheme } = useThemeStore();
  const androidUpdate = useAndroidUpdateStore();
  const [displayName, setDisplayName] = useState(user?.display_name || '');

  useEffect(() => {
    useAndroidUpdateStore.getState().initListener();
    useAndroidUpdateStore.getState().checkForUpdate({ silent: true });
  }, []);
  const [nameSaved, setNameSaved] = useState(false);

  // Password Change
  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [showCurrentPass, setShowCurrentPass] = useState(false);
  const [showNewPass, setShowNewPass] = useState(false);
  const [passMsg, setPassMsg] = useState('');
  const [passError, setPassError] = useState('');

  // Offline Cache
  const [cacheSize, setCacheSize] = useState(() => t('Calculating...', 'Вычисление...'));
  const [clearingCache, setClearingCache] = useState(false);

  // Remote Streaming & Smart Stream Cache (LRU)
  const streamQualityPref = usePlayerStore((s) => s.streamQualityPref);
  const setStreamQualityPref = usePlayerStore((s) => s.setStreamQualityPref);
  const [streamCacheLimitMb, setStreamCacheLimitState] = useState<StreamCacheLimitMb>(() => getStreamCacheLimitMb());
  const [streamCacheStats, setStreamCacheStats] = useState(() => getStreamCacheStats());
  const [clearingStreamCache, setClearingStreamCache] = useState(false);

  // Blacklist
  const [blacklist, setBlacklist] = useState<BlacklistItem[]>([]);

  // Spotify OAuth State
  const [spotifyStatus, setSpotifyStatus] = useState<SpotifyOAuthStatus | null>(null);
  const [spotifyClientId, setSpotifyClientId] = useState('');
  const [spotifyClientSecret, setSpotifyClientSecret] = useState('');
  const [showSpotifySecret, setShowSpotifySecret] = useState(false);
  const [savingSpotifyKeys, setSavingSpotifyKeys] = useState(false);
  const [deletingSpotifyKeys, setDeletingSpotifyKeys] = useState(false);
  const [connectingSpotify, setConnectingSpotify] = useState(false);
  const [showSpotifyGuide, setShowSpotifyGuide] = useState(false);
  const [copiedUri, setCopiedUri] = useState(false);
  const [importingLiked, setImportingLiked] = useState(false);
  const [importingPlaylists, setImportingPlaylists] = useState(false);
  const [likedJob, setLikedJob] = useState<DownloadJob | null>(null);

  // Daily Mix Schedule State
  const [mixSchedule, setMixSchedule] = useState<DailyMixSchedule | null>(null);
  const [loadingSchedule, setLoadingSchedule] = useState(false);
  const [savingSchedule, setSavingSchedule] = useState(false);
  const [manualGenerating, setManualGenerating] = useState(false);

  // Daily Mix Taste & Source Preferences
  const [mixPrefs, setMixPrefs] = useState<DailyMixPreferences>({
    noveltyMode: 'balanced',
    familiarCount: 6,
    sourcePlaylistIds: [],
    includeLiked: true,
  });
  const [sourcePlaylists, setSourcePlaylists] = useState<DailyMixSourcePlaylist[]>([]);
  const [savingMixPrefs, setSavingMixPrefs] = useState(false);

  // Audio Quality & Library Upgrade State
  const [qualityStats, setQualityStats] = useState<QualityStats | null>(null);
  const [loadingQualityStats, setLoadingQualityStats] = useState(false);
  const [startingUpgrade, setStartingUpgrade] = useState(false);
  const [stoppingUpgrade, setStoppingUpgrade] = useState(false);

  // Admin Listening Analytics State
  const isAdminAccount = Boolean(user?.is_admin || user?.id === 1);
  const [adminListeningData, setAdminListeningData] = useState<AdminListeningStatsResponse | null>(null);
  const [loadingListeningStats, setLoadingListeningStats] = useState(false);
  const [clearingListeningStats, setClearingListeningStats] = useState(false);

  const loadAdminListeningStats = async () => {
    if (!isAdminAccount) return;
    try {
      setLoadingListeningStats(true);
      const data = await apiRequest<AdminListeningStatsResponse>('/admin/listening-stats');
      setAdminListeningData(data);
    } catch (e) {
      console.warn('Could not fetch admin listening stats:', e);
    } finally {
      setLoadingListeningStats(false);
    }
  };

  const handleClearAdminListeningStats = async () => {
    if (!isAdminAccount || clearingListeningStats) return;
    const ok = await confirmDialog({
      title: t('Clear Listening Analytics?', 'Очистить статистику прослушиваний?'),
      message: t(
        'Displayed statistics will be reset visually from now on. All listening history in the database will remain untouched.',
        'Отображаемая статистика будет очищена визуально с текущего момента. Вся история прослушиваний в базе данных останется без изменений.'
      ),
      confirmText: t('Clear visually', 'Очистить'),
      cancelText: t('Cancel', 'Отмена'),
      isDestructive: true,
    });
    if (!ok) return;

    try {
      setClearingListeningStats(true);
      const data = await apiRequest<AdminListeningStatsResponse>('/admin/listening-stats/clear', {
        method: 'POST',
      });
      setAdminListeningData(data);
      toast.success(
        t('Statistics cleared visually (database preserved)', 'Статистика визуально очищена (данные в БД сохранены)')
      );
    } catch (e: any) {
      toast.error(e?.message || t('Failed to clear statistics', 'Не удалось очистить статистику'));
    } finally {
      setClearingListeningStats(false);
    }
  };

  const loadQualityStats = async () => {
    try {
      setLoadingQualityStats(true);
      const data = await apiRequest<QualityStats>('/tracks/quality-stats');
      setQualityStats(data);
    } catch (e) {
      console.warn('Could not fetch quality stats:', e);
    } finally {
      setLoadingQualityStats(false);
    }
  };

  const handleStartUpgrade = async () => {
    const ok = await confirmDialog({
      title: t('Upgrade All Audio to Studio Quality?', 'Обновить все треки до студийного качества?'),
      message: t(
        'The server will scan your library and re-download any old or low-bitrate songs in crisp 320 kbps (48,000 Hz) studio master with normalized sound (-1.8dB). All playlists, likes, and history will be preserved.',
        'Сервер проверит медиатеку и перезагрузит все старые треки в студийном качестве 320 kbps (48 000 Гц) с выравниванием громкости (-1.8dB). Все ваши плейлисты, лайки и история останутся нетронутыми.'
      ),
      confirmText: t('Start Upgrade', 'Начать обновление'),
      cancelText: t('Cancel', 'Отмена')
    });
    if (!ok) return;

    try {
      setStartingUpgrade(true);
      const res = await apiRequest<{ started: boolean; message: string }>('/tracks/upgrade-quality', { method: 'POST' });
      toast.info(res.message || t('Audio quality upgrade started in background', 'Фоновое обновление качества аудио запущено'));
      await loadQualityStats();
    } catch (err: any) {
      toast.error(err.message || t('Failed to start upgrade', 'Не удалось запустить обновление'));
    } finally {
      setStartingUpgrade(false);
    }
  };

  const handleStopUpgrade = async () => {
    try {
      setStoppingUpgrade(true);
      await apiRequest('/tracks/upgrade-quality/stop', { method: 'POST' });
      toast.info(t('Quality upgrade will stop after current track', 'Обновление качества остановится после текущего трека'));
      await loadQualityStats();
    } catch (err: any) {
      toast.error(err.message || t('Failed to stop upgrade', 'Не удалось остановить процесс'));
    } finally {
      setStoppingUpgrade(false);
    }
  };

  // Account Deletion Modal
  const [showDeleteModal, setShowDeleteModal] = useState(false);
  const [deletePassword, setDeletePassword] = useState('');
  const [deleteError, setDeleteError] = useState('');
  const [deleting, setDeleting] = useState(false);
  const containerRef = useRef<HTMLDivElement>(null);

  // Crossfade & Library Backup/Restore
  const crossfade = usePlayerStore((s) => s.crossfade);
  const setCrossfade = usePlayerStore((s) => s.setCrossfade);
  const [exportingBackup, setExportingBackup] = useState(false);
  const [importingBackup, setImportingBackup] = useState(false);
  const fileInputRef = useRef<HTMLInputElement>(null);

  const handleCopyDiagnostics = async () => {
    const text = getDiagLogText();
    try {
      await navigator.clipboard.writeText(text);
      toast.success(t('Diagnostics copied to clipboard', 'Диагностика скопирована в буфер обмена'));
    } catch (_) {
      // Clipboard API unavailable (insecure context): fall back to a downloadable text file
      const url = URL.createObjectURL(new Blob([text], { type: 'text/plain' }));
      const a = document.createElement('a');
      a.href = url;
      a.download = `jellyfy-playback-diag-${Date.now()}.txt`;
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 5000);
    }
  };

  const handleExportBackup = async () => {
    try {
      setExportingBackup(true);
      const data = await apiRequest<any>('/user/library/backup');
      const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      const dateStr = new Date().toISOString().split('T')[0];
      a.download = `jellyfy-backup-${user?.username || 'user'}-${dateStr}.json`;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      URL.revokeObjectURL(url);
      toast.success(t('Library backup successfully exported!', 'Резервная копия медиатеки успешно экспортирована!'));
    } catch (err: any) {
      toast.error(err.message || t('Failed to export backup', 'Не удалось экспортировать резервную копию'));
    } finally {
      setExportingBackup(false);
    }
  };

  const handleFileSelected = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    e.target.value = '';

    try {
      const text = await file.text();
      const json = JSON.parse(text);

      if (!json || (!Array.isArray(json.playlists) && !Array.isArray(json.likedTracks))) {
        toast.error(t('Invalid backup file format', 'Неверный формат файла резервной копии'));
        return;
      }

      const confirmed = await confirmDialog({
        title: t('Restore Library?', 'Восстановить медиатеку?'),
        message: t(
          `File contains ${json.likedTracks?.length || 0} liked tracks and ${json.playlists?.length || 0} playlists. Do you want to restore them to your account?`,
          `В файле обнаружено ${json.likedTracks?.length || 0} любимых треков и ${json.playlists?.length || 0} плейлистов. Восстановить их в ваш аккаунт?`
        ),
        confirmText: t('Restore', 'Восстановить'),
        cancelText: t('Cancel', 'Отмена'),
      });

      if (!confirmed) return;

      setImportingBackup(true);
      const result = await apiRequest<any>('/user/library/restore', {
        method: 'POST',
        body: JSON.stringify(json),
      });

      toast.success(
        t(
          `Restored: ${result.restoredLikes || 0} likes, ${result.restoredPlaylists || 0} playlists (${result.restoredTracks || 0} tracks)`,
          `Восстановлено: ${result.restoredLikes || 0} лайков, ${result.restoredPlaylists || 0} плейлистов (${result.restoredTracks || 0} треков)`
        )
      );
      usePlayerStore.getState().loadLikes();
    } catch (err: any) {
      toast.error(err.message || t('Error importing backup', 'Ошибка при восстановлении из резервной копии'));
    } finally {
      setImportingBackup(false);
    }
  };

  const loadSpotifyStatus = async () => {
    try {
      const data = await apiRequest<SpotifyOAuthStatus>('/spotify/status');
      setSpotifyStatus(data);
      if (data.clientId && !spotifyClientId) {
        setSpotifyClientId(data.clientId);
      } else if (!data.hasCredentials) {
        setSpotifyClientId('');
      }
    } catch (e) {
      console.warn('Could not fetch Spotify status:', e);
    }
  };

  const loadMixSchedule = async () => {
    try {
      setLoadingSchedule(true);
      const data = await apiRequest<DailyMixSchedule>('/daily-mixes/schedule');
      setMixSchedule(data);
    } catch (e) {
      console.warn('Could not fetch Daily Mix schedule:', e);
    } finally {
      setLoadingSchedule(false);
    }
  };

  const loadMixPreferences = async () => {
    try {
      const data = await apiRequest<{
        preferences: DailyMixPreferences;
        playlists: DailyMixSourcePlaylist[];
      }>('/daily-mixes/preferences');
      if (data.preferences) setMixPrefs(data.preferences);
      if (Array.isArray(data.playlists)) setSourcePlaylists(data.playlists);
    } catch (e) {
      console.warn('Could not fetch Daily Mix preferences:', e);
    }
  };

  const handleUpdateMixPrefs = async (patch: Partial<DailyMixPreferences>) => {
    try {
      setSavingMixPrefs(true);
      const res = await apiRequest<{ preferences: DailyMixPreferences }>('/daily-mixes/preferences', {
        method: 'PUT',
        body: JSON.stringify(patch),
      });
      if (res.preferences) {
        setMixPrefs(res.preferences);
      }
      toast.success(
        t(
          'Daily Mix preferences saved. Click "Refresh Now" to apply immediately.',
          'Настройки миксов сохранены. Нажмите «Обновить сейчас», чтобы сразу пересобрать миксы.'
        )
      );
    } catch (e: any) {
      toast.error(e.message || t('Failed to save preferences', 'Не удалось сохранить настройки'));
    } finally {
      setSavingMixPrefs(false);
    }
  };

  const handleToggleSourcePlaylist = (playlistId: number) => {
    const current = mixPrefs.sourcePlaylistIds || [];
    const next = current.includes(playlistId)
      ? current.filter((id) => id !== playlistId)
      : [...current, playlistId];
    handleUpdateMixPrefs({ sourcePlaylistIds: next });
  };

  const handleUpdateSchedule = async (updates: Partial<{ enabled: boolean; hour: number }>) => {
    try {
      setSavingSchedule(true);
      const updated = await apiRequest<DailyMixSchedule>('/daily-mixes/schedule', {
        method: 'PUT',
        body: JSON.stringify(updates)
      });
      setMixSchedule(updated);
      toast.success(t('Schedule settings updated', 'Настройки расписания обновлены'));
    } catch (e: any) {
      toast.error(e.message || t('Failed to update schedule', 'Ошибка обновления расписания'));
    } finally {
      setSavingSchedule(false);
    }
  };

  const handleManualGenerateMixes = async () => {
    try {
      setManualGenerating(true);
      await apiRequest('/daily-mixes/refresh', { method: 'POST' });
      toast.success(
        t('Daily mixes generated! Downloads started in background.', 'Миксы дня созданы! Скачивание запущено в фоне.')
      );
      await loadMixSchedule();
    } catch (e: any) {
      toast.error(e.message || t('Failed to generate daily mixes', 'Ошибка генерации миксов'));
    } finally {
      setManualGenerating(false);
    }
  };

  usePageRefresh(async () => {
    setStreamCacheStats(getStreamCacheStats());
    const tasks: Array<Promise<any>> = [
      getOfflineStorageUsage().then(setCacheSize),
      loadBlacklist(),
      loadSpotifyStatus(),
      loadMixSchedule(),
      loadMixPreferences(),
      loadQualityStats(),
    ];
    if (isAdminAccount) {
      tasks.push(loadAdminListeningStats());
    }
    await Promise.allSettled(tasks);
  });

  useEffect(() => {
    getOfflineStorageUsage().then(setCacheSize);
    setStreamCacheStats(getStreamCacheStats());
    loadBlacklist();
    loadSpotifyStatus();
    loadMixSchedule();
    loadMixPreferences();
    loadQualityStats();
    if (isAdminAccount) {
      loadAdminListeningStats();
    }

    const params = new URLSearchParams(window.location.search);
    const spSuccess = params.get('spotify_connected');
    const spError = params.get('spotify_error');

    if (spSuccess === '1') {
      toast.success(
        t(
          'Spotify account connected! The 100-track limit is now removed.',
          'Аккаунт Spotify успешно подключен! Лимит на 100 треков снят.'
        ),
        t('Spotify Connected', 'Spotify подключен')
      );
      window.history.replaceState({}, '', window.location.pathname);
      loadSpotifyStatus();
    } else if (spError) {
      toast.error(spError, t('Spotify Authorization Error', 'Ошибка авторизации Spotify'));
      window.history.replaceState({}, '', window.location.pathname);
    }
  }, [lang]);

  useEffect(() => {
    if (!spotifyStatus?.isConnected) return;

    const pollLikedJob = async () => {
      try {
        const data = await apiRequest<{ jobs: DownloadJob[] }>('/spotify/jobs');
        const active = (data.jobs || []).find(
          (j) =>
            (j.playlist_name === 'Любимые треки' || j.playlist_id === null) &&
            (j.status === 'downloading' || j.status === 'pending')
        );
        setLikedJob(active || null);
      } catch (_) {}
    };

    pollLikedJob();
    const timer = setInterval(pollLikedJob, 2500);
    return () => clearInterval(timer);
  }, [spotifyStatus?.isConnected]);

  useEffect(() => {
    if (!qualityStats?.isRunning && !qualityStats?.progress?.isRunning) return;
    const interval = setInterval(async () => {
      try {
        const data = await apiRequest<QualityStats>('/tracks/quality-stats');
        setQualityStats(data);
      } catch (_) {}
    }, 2000);
    return () => clearInterval(interval);
  }, [qualityStats?.isRunning, qualityStats?.progress?.isRunning]);

  const loadBlacklist = async () => {
    try {
      const data = await apiRequest<{ blacklist: BlacklistItem[] }>('/blacklist');
      setBlacklist(data.blacklist || []);
    } catch (e) {
      console.warn(e);
    }
  };

  const handleSaveName = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      const res = await apiRequest<{ display_name: string }>('/user/profile', {
        method: 'PUT',
        body: JSON.stringify({ display_name: displayName })
      });
      updateDisplayName(res.display_name);
      setNameSaved(true);
      setTimeout(() => setNameSaved(false), 2500);
    } catch (e: any) {
      toast.error(e.message);
    }
  };

  const handleChangePassword = async (e: React.FormEvent) => {
    e.preventDefault();
    setPassMsg('');
    setPassError('');
    try {
      const res = await apiRequest<{ message: string }>('/user/password', {
        method: 'PUT',
        body: JSON.stringify({ currentPassword, newPassword })
      });
      setPassMsg(res.message ? t('Password updated successfully', res.message) : t('Password updated', 'Пароль обновлен'));
      setCurrentPassword('');
      setNewPassword('');
    } catch (e: any) {
      setPassError(e.message);
    }
  };

  const handleClearCache = async () => {
    const ok = await confirmDialog({
      title: t('Clear offline cache?', 'Очистить оффлайн-кеш?'),
      message: t(
        'All tracks downloaded for offline playback on this device will be removed. Server files will remain untouched.',
        'Все скачанные для работы без интернета треки будут удалены с этого устройства. На сервере файлы останутся нетронутыми.'
      ),
      confirmText: t('Clear Cache', 'Очистить кеш'),
      cancelText: t('Cancel', 'Отмена'),
      isDestructive: true
    });
    if (!ok) return;

    setClearingCache(true);
    try {
      await clearAllOfflineCache();
      useOfflineStore.getState().loadDownloaded();
      const updated = await getOfflineStorageUsage();
      setCacheSize(updated);
      toast.info(t('Offline cache cleared', 'Оффлайн-кеш успешно очищен'));
    } finally {
      setClearingCache(false);
    }
  };

  const handleStreamCacheLimitChange = async (limitMb: StreamCacheLimitMb) => {
    setStreamCacheLimitState(limitMb);
    await setStreamCacheLimitMb(limitMb);
    setStreamCacheStats(getStreamCacheStats());
    getOfflineStorageUsage().then(setCacheSize);
    toast.success(
      limitMb === 0
        ? t('Smart stream cache disabled', 'Умный кеш стриминга отключён')
        : t(`Smart stream cache limit set to ${limitMb} MB`, `Лимит кеша стриминга: ${limitMb} МБ`)
    );
  };

  const handleClearStreamCache = async () => {
    setClearingStreamCache(true);
    try {
      await clearStreamCache();
      setStreamCacheStats(getStreamCacheStats());
      getOfflineStorageUsage().then(setCacheSize);
      toast.info(t('Smart stream cache cleared', 'Кеш удалённого стриминга очищен'));
    } finally {
      setClearingStreamCache(false);
    }
  };

  const handleRemoveBlacklist = async (id: number) => {
    try {
      await apiRequest(`/blacklist/${id}`, { method: 'DELETE' });
      setBlacklist((prev) => prev.filter((item) => item.id !== id));
    } catch (e) {
      console.warn(e);
    }
  };

  const handleSaveSpotifyCredentials = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!spotifyClientId.trim() || !spotifyClientSecret.trim()) {
      toast.warning(t('Please enter both Client ID and Client Secret', 'Пожалуйста, введите Client ID и Client Secret'));
      return;
    }

    setSavingSpotifyKeys(true);
    try {
      const res = await apiRequest<{ message: string }>('/spotify/credentials', {
        method: 'POST',
        body: JSON.stringify({
          clientId: spotifyClientId.trim(),
          clientSecret: spotifyClientSecret.trim()
        })
      });
      toast.success(
        t('Spotify keys saved! Now click "Connect Spotify".', 'Ключи Spotify сохранены! Теперь нажмите «Подключить аккаунт Spotify».')
      );
      setSpotifyClientSecret('');
      await loadSpotifyStatus();
    } catch (err: any) {
      toast.error(err.message || t('Failed to save Spotify keys', 'Ошибка сохранения ключей Spotify'));
    } finally {
      setSavingSpotifyKeys(false);
    }
  };

  const handleDeleteSpotifyCredentials = async () => {
    const ok = await confirmDialog({
      title: t('Remove Spotify API keys?', 'Удалить ключи Spotify API?'),
      message: t(
        'This will remove saved Client ID / Client Secret and disconnect Spotify OAuth. Public Spotify links, search (Deezer/iTunes), and Ctrl+A → Ctrl+C list import will continue working without keys.',
        'Сохраненные Client ID / Client Secret будут удалены, а OAuth-привязка отключена. Публичные ссылки Spotify, поиск (Deezer/iTunes) и перенос списком Ctrl+A → Ctrl+C продолжат работать без ключей.'
      ),
      confirmText: t('Remove Keys', 'Удалить ключи'),
      cancelText: t('Cancel', 'Отмена'),
      isDestructive: true
    });
    if (!ok) return;

    setDeletingSpotifyKeys(true);
    try {
      const res = await apiRequest<{ message?: string }>('/spotify/credentials', { method: 'DELETE' });
      setSpotifyClientId('');
      setSpotifyClientSecret('');
      toast.info(
        res.message ||
          t(
            'Spotify keys removed. Standalone mode is active.',
            'Ключи Spotify удалены. Активирован автономный режим.'
          )
      );
      await loadSpotifyStatus();
    } catch (err: any) {
      toast.error(err.message || t('Failed to remove Spotify keys', 'Не удалось удалить ключи Spotify'));
    } finally {
      setDeletingSpotifyKeys(false);
    }
  };

  const handleConnectSpotify = async () => {
    setConnectingSpotify(true);
    try {
      const res = await apiRequest<{ url: string }>('/spotify/auth-url');
      if (res.url) {
        window.location.href = res.url;
      }
    } catch (err: any) {
      toast.error(err.message || t('Failed to get Spotify authorization URL', 'Не удалось получить ссылку авторизации Spotify'));
      setConnectingSpotify(false);
    }
  };

  const handleDisconnectSpotify = async () => {
    const ok = await confirmDialog({
      title: t('Disconnect Spotify?', 'Отключить Spotify?'),
      message: t(
        'Are you sure you want to unlink your Spotify account? Importing playlists with more than 100 tracks will become unavailable again until reconnected.',
        'Вы уверены, что хотите отвязать аккаунт Spotify? Импорт плейлистов свыше 100 треков снова станет недоступен до повторного подключения.'
      ),
      confirmText: t('Disconnect', 'Отключить'),
      cancelText: t('Cancel', 'Отмена'),
      isDestructive: true
    });
    if (!ok) return;

    try {
      await apiRequest('/spotify/disconnect', { method: 'POST' });
      toast.info(t('Spotify account disconnected', 'Аккаунт Spotify отключен'));
      await loadSpotifyStatus();
    } catch (err: any) {
      toast.error(err.message || t('Failed to disconnect Spotify', 'Ошибка отключения Spotify'));
    }
  };

  const handleImportLikedSongs = async () => {
    if (importingLiked) return;
    setImportingLiked(true);
    try {
      const res = await apiRequest<{ message: string; totalTracks: number; alreadyLikedCount: number }>(
        '/spotify/import-liked',
        { method: 'POST' }
      );
      toast.success(
        res.message || t('Started syncing Liked Songs!', 'Синхронизация любимых треков запущена!'),
        t('Liked Songs', 'Любимые треки')
      );
      const jobsData = await apiRequest<{ jobs: DownloadJob[] }>('/spotify/jobs');
      const active = (jobsData.jobs || []).find(
        (j) =>
          (j.playlist_name === 'Любимые треки' || j.playlist_id === null) &&
          (j.status === 'downloading' || j.status === 'pending')
      );
      setLikedJob(active || null);
    } catch (err: any) {
      toast.error(err.message || t('Failed to import Liked Songs', 'Ошибка импорта любимых треков'));
      loadSpotifyStatus();
    } finally {
      setImportingLiked(false);
    }
  };

  const handleImportUserPlaylists = async () => {
    if (importingPlaylists) return;
    setImportingPlaylists(true);
    try {
      const res = await apiRequest<{ message: string; totalPlaylists: number; queuedPlaylists: number }>(
        '/spotify/import-user-playlists',
        { method: 'POST' }
      );
      toast.success(
        res.message || t('Started syncing your Spotify playlists!', 'Синхронизация плейлистов запущена!'),
        t('My Playlists', 'Мои плейлисты')
      );
    } catch (err: any) {
      toast.error(err.message || t('Failed to import playlists from Spotify', 'Ошибка импорта плейлистов из Spotify'));
      loadSpotifyStatus();
    } finally {
      setImportingPlaylists(false);
    }
  };

  const handleCopyRedirectUri = () => {
    const uri = spotifyStatus?.redirectUri || `${window.location.origin}/api/spotify/callback`;
    navigator.clipboard.writeText(uri);
    setCopiedUri(true);
    toast.info(t('Redirect URI copied to clipboard', 'Redirect URI скопирован в буфер обмена'));
    setTimeout(() => setCopiedUri(false), 2000);
  };

  const handleDeleteAccount = async () => {
    if (!deletePassword) return;
    setDeleting(true);
    setDeleteError('');
    try {
      await apiRequest('/user/account', {
        method: 'DELETE',
        body: JSON.stringify({ password: deletePassword })
      });
      await clearAllOfflineCache();
      logout();
    } catch (e: any) {
      setDeleteError(e.message || t('Failed to delete account', 'Ошибка удаления аккаунта'));
      setDeleting(false);
    }
  };

  const redirectUriDisplay = spotifyStatus?.redirectUri || `${window.location.origin}/api/spotify/callback`;

  return (
    <div
      ref={containerRef}
      className="flex-1 w-full max-w-full overflow-y-auto overflow-x-hidden px-4 md:px-8 py-6 pb-28 md:pb-24 select-none max-w-3xl custom-scrollbar"
    >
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

      <h1 className="text-2xl md:text-3xl font-extrabold text-cat-text mb-6">
        {t('Settings', 'Настройки')}
      </h1>

      <div className="space-y-6">
        {/* 0. Appearance / Theme Switcher (Liquid Glass vs Catppuccin Mocha) */}
        <section className="bg-cat-mantle p-6 rounded-3xl border border-cat-surface0/60">
          <div className="flex items-center gap-3 mb-4">
            <div className="p-2.5 rounded-xl bg-cat-mauve/20 text-cat-mauve">
              <Palette className="w-5 h-5" />
            </div>
            <div>
              <h2 className="font-bold text-base text-cat-text">
                {t('Appearance & Theme', 'Оформление и тема')}
              </h2>
              <p className="text-xs text-cat-subtext0">
                {t(
                  'Switch between the new Liquid Glass design and classic Catppuccin Mocha',
                  'Переключайтесь между новым дизайном Liquid Glass и классическим Catppuccin Mocha'
                )}
              </p>
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            {(
              [
                {
                  id: 'liquid-glass' as AppTheme,
                  title: 'Liquid Glass',
                  badge: t('New', 'Новая'),
                  desc: t(
                    'Blurred glass over cover art, floating panels & glowing controls',
                    'Матовое стекло поверх обложки, парящие панели и мягкое свечение'
                  ),
                },
                {
                  id: 'catppuccin' as AppTheme,
                  title: 'Catppuccin Mocha',
                  badge: t('Classic', 'Классика'),
                  desc: t(
                    'Original dark pastel Catppuccin Mocha palette & classic layout',
                    'Оригинальная тёмная палитра Catppuccin Mocha и классический вид'
                  ),
                },
              ] as const
            ).map((opt) => {
              const selected = theme === opt.id;
              return (
                <button
                  key={opt.id}
                  type="button"
                  onClick={() => {
                    if (theme !== opt.id) {
                      setTheme(opt.id);
                      toast.success(
                        opt.id === 'liquid-glass'
                          ? t('Switched to Liquid Glass theme', 'Включена тема Liquid Glass')
                          : t('Switched to Catppuccin Mocha theme', 'Включена классическая тема Catppuccin Mocha')
                      );
                    }
                  }}
                  className={`group text-left p-3.5 rounded-2xl border-2 transition-all cursor-pointer active:scale-[0.99] ${
                    selected
                      ? 'border-cat-mauve bg-cat-surface0/60 shadow-lg'
                      : 'border-cat-surface1/40 bg-cat-surface0/25 hover:border-cat-surface2/70 hover:bg-cat-surface0/45'
                  }`}
                >
                  {/* Visual UI Miniature Preview */}
                  {opt.id === 'liquid-glass' ? (
                    <div
                      className="relative w-full aspect-[16/10] rounded-xl overflow-hidden mb-3 p-2 flex flex-col justify-between border border-white/15"
                      style={{
                        background:
                          'radial-gradient(circle at 22% 20%, rgba(160, 134, 224, 0.72), transparent 55%), radial-gradient(circle at 80% 75%, rgba(112, 108, 152, 0.65), transparent 55%), linear-gradient(135deg, #4b4760 0%, #242330 100%)',
                      }}
                    >
                      <div className="flex gap-2 flex-1 min-h-0">
                        {/* Floating Glass Sidebar */}
                        <div className="w-[24%] rounded-lg bg-[#1d1c26]/60 backdrop-blur-md border border-white/20 p-1.5 flex flex-col gap-1">
                          <div className="h-2 w-full rounded-full bg-white/30 border border-white/25" />
                          <div className="h-1.5 w-3/4 rounded-full bg-white/15" />
                          <div className="h-1.5 w-4/5 rounded-full bg-white/15" />
                          <div className="mt-auto flex items-center gap-1">
                            <div className="w-2 h-2 rounded-full bg-white/30" />
                            <div className="h-1 flex-1 rounded-full bg-white/15" />
                          </div>
                        </div>
                        {/* Main Content Cards */}
                        <div className="flex-1 flex flex-col gap-1.5">
                          <div className="h-2.5 w-2/5 rounded-full bg-white/85" />
                          <div className="grid grid-cols-2 gap-1.5">
                            <div className="h-5 rounded-md bg-white/15 border border-white/20 flex items-center px-1 gap-1">
                              <div className="w-3 h-3 rounded bg-[#dcd1ff]/80" />
                              <div className="h-1 flex-1 rounded-full bg-white/50" />
                              <div className="w-2.5 h-2.5 rounded-full bg-[#e9e2ff]" />
                            </div>
                            <div className="h-5 rounded-md bg-white/15 border border-white/20 flex items-center px-1 gap-1">
                              <div className="w-3 h-3 rounded bg-[#a8ebb8]/80" />
                              <div className="h-1 flex-1 rounded-full bg-white/50" />
                              <div className="w-2.5 h-2.5 rounded-full bg-[#e9e2ff]" />
                            </div>
                          </div>
                          <div className="grid grid-cols-3 gap-1.5 flex-1">
                            <div className="rounded-md bg-white/12 border border-white/15 p-1">
                              <div className="w-full h-full rounded bg-gradient-to-br from-[#e7beff]/70 to-[#7b66c4]/60" />
                            </div>
                            <div className="rounded-md bg-white/12 border border-white/15 p-1">
                              <div className="w-full h-full rounded bg-gradient-to-br from-[#a8ebb8]/70 to-[#4f8e7c]/60" />
                            </div>
                            <div className="rounded-md bg-white/12 border border-white/15 p-1">
                              <div className="w-full h-full rounded bg-gradient-to-br from-[#f6a5c0]/70 to-[#8f5d84]/60" />
                            </div>
                          </div>
                        </div>
                      </div>
                      {/* Floating Glass Player Dock */}
                      <div className="mt-1.5 h-4 rounded-full bg-[#1a1924]/70 border border-white/20 px-2 flex items-center justify-between">
                        <div className="flex items-center gap-1">
                          <div className="w-2.5 h-2.5 rounded-sm bg-[#e7beff]" />
                          <div className="h-1 w-6 rounded-full bg-white/50" />
                        </div>
                        <div className="w-3 h-3 rounded-full bg-[#ebe5ff] shadow" />
                        <div className="h-1 w-7 rounded-full bg-white/40" />
                      </div>
                    </div>
                  ) : (
                    <div className="relative w-full aspect-[16/10] rounded-xl overflow-hidden mb-3 flex flex-col justify-between bg-[#1e1e2e] border border-[#313244]">
                      <div className="flex flex-1 min-h-0">
                        {/* Classic Catppuccin Sidebar */}
                        <div className="w-[24%] bg-[#181825] border-r border-[#313244]/70 p-1.5 flex flex-col gap-1">
                          <div className="h-2 w-full rounded bg-[#313244]" />
                          <div className="h-1.5 w-3/4 rounded bg-[#45475a]/70" />
                          <div className="h-1.5 w-4/5 rounded bg-[#45475a]/70" />
                          <div className="mt-auto h-1.5 w-2/3 rounded bg-[#313244]" />
                        </div>
                        {/* Main Catppuccin Content */}
                        <div className="flex-1 p-2 flex flex-col gap-1.5">
                          <div className="h-2.5 w-2/5 rounded bg-[#cdd6f4]/80" />
                          <div className="grid grid-cols-2 gap-1.5">
                            <div className="h-5 rounded-lg bg-[#cba6f7]/20 border border-[#cba6f7]/35 flex items-center px-1 gap-1">
                              <div className="w-3 h-3 rounded bg-[#cba6f7]" />
                              <div className="h-1 flex-1 rounded bg-[#cdd6f4]/50" />
                            </div>
                            <div className="h-5 rounded-lg bg-[#a6e3a1]/20 border border-[#a6e3a1]/35 flex items-center px-1 gap-1">
                              <div className="w-3 h-3 rounded bg-[#a6e3a1]" />
                              <div className="h-1 flex-1 rounded bg-[#cdd6f4]/50" />
                            </div>
                          </div>
                          <div className="grid grid-cols-3 gap-1.5 flex-1">
                            <div className="rounded-md bg-[#181825] border border-[#313244] p-1">
                              <div className="w-full h-full rounded bg-[#313244]" />
                            </div>
                            <div className="rounded-md bg-[#181825] border border-[#313244] p-1">
                              <div className="w-full h-full rounded bg-[#313244]" />
                            </div>
                            <div className="rounded-md bg-[#181825] border border-[#313244] p-1">
                              <div className="w-full h-full rounded bg-[#313244]" />
                            </div>
                          </div>
                        </div>
                      </div>
                      {/* Classic Catppuccin Bottom Bar */}
                      <div className="h-4 bg-[#181825] border-t border-[#313244]/80 px-2 flex items-center justify-between">
                        <div className="flex items-center gap-1">
                          <div className="w-2.5 h-2.5 rounded-sm bg-[#cba6f7]/70" />
                          <div className="h-1 w-6 rounded bg-[#a6adc8]/50" />
                        </div>
                        <div className="w-3 h-3 rounded-full bg-[#cba6f7]" />
                        <div className="h-1 w-7 rounded bg-[#fab387]/70" />
                      </div>
                    </div>
                  )}

                  {/* Label + Active Indicator */}
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2 min-w-0">
                      <span className="font-bold text-sm text-cat-text truncate">{opt.title}</span>
                      <span
                        className={`text-[10px] font-bold px-2 py-0.5 rounded-full shrink-0 ${
                          selected
                            ? 'bg-cat-mauve text-cat-base'
                            : 'bg-cat-surface1/60 text-cat-subtext1'
                        }`}
                      >
                        {opt.badge}
                      </span>
                    </div>
                    {selected && (
                      <span className="w-5 h-5 rounded-full bg-cat-mauve text-cat-base flex items-center justify-center shrink-0">
                        <Check className="w-3.5 h-3.5 stroke-[3]" />
                      </span>
                    )}
                  </div>
                  <p className="text-[11px] text-cat-subtext0 mt-1 leading-snug">{opt.desc}</p>
                </button>
              );
            })}
          </div>
        </section>

        {/* 0.15 Native Android Audio Engine Info & In-App Updater (inside Jellyfy Android Kotlin app) */}
        {isNativeAndroidAudio() ? (
          <section className="bg-cat-mantle p-6 rounded-3xl border border-cat-green/35 space-y-4">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
              <div className="flex items-center gap-3">
                <div className="p-2.5 rounded-xl bg-cat-green/20 text-cat-green">
                  <Radio className="w-5 h-5" />
                </div>
                <div>
                  <div className="flex flex-wrap items-center gap-2">
                    <h2 className="font-bold text-base text-cat-text">
                      {t('Native Android Audio Engine', 'Нативный аудиодвижок Android')}
                    </h2>
                    <span className="text-[10px] font-bold px-2 py-0.5 rounded-full bg-cat-green/20 text-cat-green">
                      ExoPlayer • Media3
                    </span>
                    {androidUpdate.currentVersion && (
                      <span className="text-[10px] font-mono font-semibold px-2 py-0.5 rounded-full bg-cat-surface0 text-cat-subtext0">
                        v{androidUpdate.currentVersion}
                        {androidUpdate.currentVersionCode > 0 ? ` (${androidUpdate.currentVersionCode})` : ''}
                      </span>
                    )}
                  </div>
                  <p className="text-xs text-cat-subtext0 mt-0.5">
                    {t(
                      'Foreground media service keeps playback alive on pause until you close the app.',
                      'Фоновый сервис удерживает плеер активным даже на паузе, пока вы сами не закроете приложение.'
                    )}
                  </p>
                </div>
              </div>
              <div className="flex flex-wrap items-center gap-2 self-start sm:self-auto">
                {!isNativeBatteryUnrestricted() && (
                  <button
                    type="button"
                    onClick={() => requestNativeBatteryUnrestricted()}
                    className="px-4 py-2 rounded-xl text-xs font-bold bg-cat-green text-cat-base hover:opacity-90 transition-all cursor-pointer"
                  >
                    {t('Unrestricted battery', 'Снять ограничения батареи')}
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => window.JellyfyNativeAudio?.openServerSettings?.()}
                  className="px-4 py-2 rounded-xl text-xs font-bold bg-cat-surface0 hover:bg-cat-surface1 text-cat-text border border-cat-surface1/60 transition-all cursor-pointer"
                >
                  {t('Change server URL', 'Сменить адрес сервера')}
                </button>
              </div>
            </div>

            {/* In-App APK Update Row */}
            <div className="pt-3 border-t border-cat-surface0/70 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div className="min-w-0">
                <p className="text-xs font-semibold text-cat-text">
                  {androidUpdate.hasUpdate && androidUpdate.latestRelease?.versionName
                    ? t(
                        `Update available: v${androidUpdate.latestRelease.versionName}`,
                        `Доступно обновление: v${androidUpdate.latestRelease.versionName}`
                      )
                    : t('App Updates', 'Обновления приложения')}
                  {androidUpdate.hasUpdate && androidUpdate.latestRelease?.sizeBytes ? (
                    <span className="text-cat-subtext0 font-normal">
                      {' '}• {formatApkSize(androidUpdate.latestRelease.sizeBytes)}
                    </span>
                  ) : null}
                </p>
                {androidUpdate.hasUpdate && androidUpdate.latestRelease?.releaseNotes ? (
                  <p className="text-[11px] text-cat-subtext0 mt-0.5">
                    {androidUpdate.latestRelease.releaseNotes}
                  </p>
                ) : (
                  <p className="text-[11px] text-cat-subtext0 mt-0.5">
                    {t(
                      'Updates install in-place over your current app with SHA-256 verification.',
                      'Обновления скачиваются с вашего сервера с проверкой SHA-256 и ставятся поверх без потери данных.'
                    )}
                  </p>
                )}

                {(androidUpdate.status === 'downloading' || androidUpdate.status === 'verifying') && (
                  <div className="mt-2 max-w-xs">
                    <div className="flex items-center justify-between text-[11px] text-cat-subtext0 mb-1">
                      <span>
                        {androidUpdate.status === 'verifying'
                          ? t('Verifying SHA-256...', 'Проверка SHA-256...')
                          : t('Downloading APK...', 'Загрузка APK...')}
                      </span>
                      <span className="font-mono font-semibold text-cat-text">{androidUpdate.progress}%</span>
                    </div>
                    <div className="h-1.5 w-full bg-cat-surface0 rounded-full overflow-hidden">
                      <div
                        className="h-full bg-cat-green transition-all duration-150"
                        style={{ width: `${Math.max(4, Math.min(100, androidUpdate.progress))}%` }}
                      />
                    </div>
                  </div>
                )}

                {androidUpdate.status === 'permission_required' && (
                  <p className="text-[11px] text-cat-yellow mt-1">
                    {androidUpdate.statusMessage ||
                      t(
                        'Allow app installs from Jellyfy in Android settings, then return here.',
                        'Разрешите установку обновлений из Jellyfy и вернитесь назад — установка продолжится.'
                      )}
                  </p>
                )}

                {androidUpdate.status === 'error' && androidUpdate.error && (
                  <p className="text-[11px] text-cat-red mt-1">{androidUpdate.error}</p>
                )}
              </div>

              <div className="flex flex-wrap items-center gap-2 shrink-0">
                {androidUpdate.status === 'downloading' || androidUpdate.status === 'verifying' ? (
                  <button
                    type="button"
                    onClick={() => androidUpdate.cancelUpdate()}
                    className="px-4 py-2 rounded-xl text-xs font-bold bg-cat-surface0 hover:bg-cat-surface1 text-cat-text transition-all cursor-pointer"
                  >
                    {t('Cancel', 'Отмена')}
                  </button>
                ) : androidUpdate.hasUpdate ? (
                  <button
                    type="button"
                    onClick={() => androidUpdate.startUpdate()}
                    className="px-4 py-2 rounded-xl text-xs font-bold bg-cat-green text-cat-base hover:opacity-90 transition-all flex items-center gap-1.5 cursor-pointer"
                  >
                    <Download className="w-3.5 h-3.5" />
                    {t('Update now', 'Обновить сейчас')}
                  </button>
                ) : (
                  <button
                    type="button"
                    disabled={androidUpdate.checking}
                    onClick={() => androidUpdate.checkForUpdate({ silent: false })}
                    className="px-4 py-2 rounded-xl text-xs font-bold bg-cat-surface0 hover:bg-cat-surface1 text-cat-text border border-cat-surface1/60 transition-all flex items-center gap-1.5 disabled:opacity-50 cursor-pointer"
                  >
                    <RefreshCw className={`w-3.5 h-3.5 ${androidUpdate.checking ? 'animate-spin' : ''}`} />
                    {androidUpdate.checking
                      ? t('Checking...', 'Проверка...')
                      : t('Check for updates', 'Проверить обновления')}
                  </button>
                )}
              </div>
            </div>
          </section>
        ) : androidUpdate.latestRelease?.available ? (
          <section className="bg-cat-mantle p-6 rounded-3xl border border-cat-green/30">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
              <div className="flex items-center gap-3">
                <div className="p-2.5 rounded-xl bg-cat-green/20 text-cat-green">
                  <Download className="w-5 h-5" />
                </div>
                <div>
                  <div className="flex flex-wrap items-center gap-2">
                    <h2 className="font-bold text-base text-cat-text">
                      {t('Jellyfy Android App', 'Android-приложение Jellyfy')}
                    </h2>
                    <span className="text-[10px] font-mono font-bold px-2 py-0.5 rounded-full bg-cat-green/20 text-cat-green">
                      v{androidUpdate.latestRelease.versionName}
                    </span>
                    {androidUpdate.latestRelease.sizeBytes ? (
                      <span className="text-[11px] text-cat-subtext0">
                        {formatApkSize(androidUpdate.latestRelease.sizeBytes)}
                      </span>
                    ) : null}
                  </div>
                  <p className="text-xs text-cat-subtext0 mt-0.5">
                    {t(
                      'Native ExoPlayer wrapper with background pause lock and automatic in-app updates.',
                      'Нативное приложение на ExoPlayer с неубиваемой фоновой паузой и автообновлением в 1 нажатие.'
                    )}
                  </p>
                </div>
              </div>
              <button
                type="button"
                disabled={androidUpdate.status === 'downloading'}
                onClick={() => androidUpdate.downloadApkInBrowser()}
                className="px-4 py-2 rounded-xl text-xs font-bold bg-cat-green text-cat-base hover:opacity-90 transition-all flex items-center gap-1.5 self-start sm:self-auto disabled:opacity-50 cursor-pointer"
              >
                {androidUpdate.status === 'downloading' ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                ) : (
                  <Download className="w-3.5 h-3.5" />
                )}
                {t('Download APK', 'Скачать APK')}
              </button>
            </div>
          </section>
        ) : null}

        {/* 0.2 Language Selector Block */}
        <section className="bg-cat-mantle p-6 rounded-3xl border border-cat-surface0/60">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
            <div className="flex items-center gap-3">
              <div className="p-2.5 rounded-xl bg-cat-mauve/20 text-cat-mauve">
                <Globe className="w-5 h-5" />
              </div>
              <div>
                <h2 className="font-bold text-base text-cat-text">
                  {t('Interface Language', 'Язык интерфейса')}
                </h2>
                <p className="text-xs text-cat-subtext0">
                  {t('Choose your preferred language across all pages', 'Выберите язык отображения для всех страниц')}
                </p>
              </div>
            </div>

            <div className="flex items-center bg-cat-surface0 p-1 rounded-2xl border border-cat-surface1/40 self-start sm:self-auto">
              <button
                type="button"
                onClick={() => setLang('en')}
                className={`px-4 py-2 rounded-xl text-xs font-bold transition-all cursor-pointer ${
                  lang === 'en'
                    ? 'bg-cat-mauve text-cat-base shadow-md'
                    : 'text-cat-subtext0 hover:text-cat-text'
                }`}
              >
                English
              </button>
              <button
                type="button"
                onClick={() => setLang('ru')}
                className={`px-4 py-2 rounded-xl text-xs font-bold transition-all cursor-pointer ${
                  lang === 'ru'
                    ? 'bg-cat-mauve text-cat-base shadow-md'
                    : 'text-cat-subtext0 hover:text-cat-text'
                }`}
              >
                Русский
              </button>
            </div>
          </div>
        </section>

        {/* 0.5 Crossfade & Smooth Transitions */}
        <section className="bg-cat-mantle p-6 rounded-3xl border border-cat-surface0/60">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
            <div className="flex items-center gap-3">
              <div className="p-2.5 rounded-xl bg-cat-mauve/20 text-cat-mauve">
                <Sliders className="w-5 h-5" />
              </div>
              <div>
                <div className="flex items-center gap-2">
                  <h2 className="font-bold text-base text-cat-text">
                    {t('Crossfade (Smooth Transitions)', 'Кроссфейд (Плавный переход)')}
                  </h2>
                  <span className="text-xs font-mono font-bold text-cat-mauve">
                    {crossfade === 0 ? t('Off', 'Выкл') : `${crossfade} ${t('sec', 'сек')}`}
                  </span>
                </div>
                <p className="text-xs text-cat-subtext0 mt-0.5">
                  {t(
                    'Smoothly fades out song ends and fades in new tracks, eliminating gaps and clicks',
                    'Плавное затухание в конце и нарастание в начале следующего трека без пауз и щелчков'
                  )}
                </p>
              </div>
            </div>

            <div className="flex items-center bg-cat-surface0 p-1 rounded-2xl border border-cat-surface1/40 flex-wrap gap-1 self-start sm:self-auto">
              {[0, 1, 2, 3, 5, 8].map((sec) => (
                <button
                  key={sec}
                  type="button"
                  onClick={() => {
                    setCrossfade(sec);
                    if (sec === 0) {
                      toast.info(t('Crossfade disabled', 'Кроссфейд отключен'));
                    } else {
                      toast.success(t(`Crossfade set to ${sec}s`, `Кроссфейд: ${sec} сек`));
                    }
                  }}
                  className={`px-3 py-1.5 rounded-xl text-xs font-bold transition-all cursor-pointer ${
                    crossfade === sec
                      ? 'bg-cat-mauve text-cat-base shadow-md'
                      : 'text-cat-subtext0 hover:text-cat-text'
                  }`}
                >
                  {sec === 0 ? t('Off', 'Выкл') : `${sec}s`}
                </button>
              ))}
            </div>
          </div>
        </section>

        {/* 1. Profile Name */}
        <section className="bg-cat-mantle p-6 rounded-3xl border border-cat-surface0/60">
          <div className="flex items-center gap-3 mb-4">
            <div className="p-2.5 rounded-xl bg-cat-mauve/20 text-cat-mauve">
              <User className="w-5 h-5" />
            </div>
            <div>
              <h2 className="font-bold text-base text-cat-text">{t('Profile', 'Профиль')}</h2>
              <p className="text-xs text-cat-subtext0">
                {t('Login:', 'Логин:')} {user?.username}
              </p>
            </div>
          </div>

          <form onSubmit={handleSaveName} className="space-y-3">
            <div>
              <label className="text-xs text-cat-subtext0 block mb-1">
                {t('Display Name', 'Отображаемое имя')}
              </label>
              <div className="flex flex-col sm:flex-row gap-2">
                <input
                  type="text"
                  value={displayName}
                  onChange={(e) => setDisplayName(e.target.value)}
                  className="flex-1 bg-cat-surface0 border border-cat-surface1/40 rounded-2xl px-4 py-2.5 text-sm text-cat-text focus:outline-none focus:border-cat-mauve"
                  placeholder={t('Your name', 'Ваше имя')}
                />
                <button
                  type="submit"
                  className="px-5 py-2.5 rounded-2xl bg-cat-mauve text-cat-base font-bold text-xs hover:opacity-90 active:scale-95 transition-all flex items-center justify-center gap-1.5"
                >
                  {nameSaved ? (
                    <>
                      <Check className="w-4 h-4" /> {t('Saved', 'Сохранено')}
                    </>
                  ) : (
                    t('Save', 'Сохранить')
                  )}
                </button>
              </div>
            </div>
          </form>
        </section>

        {/* 2. Spotify Account Integration */}
        <section className="bg-cat-mantle p-6 rounded-3xl border border-cat-green/30 shadow-lg">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 mb-4">
            <div className="flex items-center gap-3">
              <div className="p-2.5 rounded-xl bg-cat-green/20 text-cat-green">
                <Radio className="w-5 h-5" />
              </div>
              <div>
                <div className="flex items-center gap-2 flex-wrap">
                  <h2 className="font-bold text-base text-cat-text">
                    {t('Spotify Integration', 'Интеграция со Spotify')}
                  </h2>
                  {spotifyStatus?.apiCooldown?.active ? (
                    <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[11px] font-bold bg-cat-yellow/20 text-cat-yellow border border-cat-yellow/30">
                      <AlertTriangle className="w-3 h-3" /> {t('403 • Premium required', '403 • Нужен Premium')}
                    </span>
                  ) : spotifyStatus?.isConnected ? (
                    <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[11px] font-bold bg-cat-green/20 text-cat-green border border-cat-green/30">
                      <CheckCircle2 className="w-3 h-3" /> {t('OAuth Connected', 'OAuth подключен')}
                    </span>
                  ) : (
                    <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[11px] font-semibold bg-cat-surface0 text-cat-subtext0">
                      {t('Standalone mode (No keys needed)', 'Автономный режим (без ключей)')}
                    </span>
                  )}
                </div>
                <p className="text-xs text-cat-subtext0 mt-0.5 leading-relaxed">
                  {t(
                    'Public Spotify links, search (Deezer/iTunes), and Ctrl+A → Ctrl+C list transfer in "Search & Import" work without API keys or Premium. API keys are optional and require Spotify Premium.',
                    'Публичные ссылки Spotify, поиск (Deezer/iTunes) и перенос списком Ctrl+A → Ctrl+C в «Поиск и импорт» работают без ключей и без Premium. Ключи API опциональны и требуют Spotify Premium.'
                  )}
                </p>
              </div>
            </div>

            {spotifyStatus?.isConnected ? (
              <div className="flex items-center gap-2 self-start sm:self-center">
                <button
                  onClick={handleConnectSpotify}
                  disabled={connectingSpotify}
                  className="px-3 py-1.5 rounded-xl bg-cat-surface0 hover:bg-cat-surface1 text-xs font-semibold text-cat-text flex items-center gap-1.5 transition-colors cursor-pointer"
                  title={t('Refresh token', 'Переподключить токен')}
                >
                  <RefreshCw className={`w-3.5 h-3.5 ${connectingSpotify ? 'animate-spin' : ''}`} />
                  <span>{t('Reconnect', 'Обновить')}</span>
                </button>
                <button
                  onClick={handleDisconnectSpotify}
                  className="px-3 py-1.5 rounded-xl bg-cat-red/15 hover:bg-cat-red/25 text-xs font-semibold text-cat-red transition-colors cursor-pointer"
                >
                  {t('Disconnect', 'Отключить')}
                </button>
              </div>
            ) : (
              spotifyStatus?.hasCredentials && (
                <div className="self-start sm:self-center">
                  <button
                    type="button"
                    onClick={handleConnectSpotify}
                    disabled={connectingSpotify}
                    className="px-4 py-2 rounded-2xl bg-cat-green text-cat-base font-bold text-xs hover:opacity-95 active:scale-95 transition-all shadow-md flex items-center gap-2 cursor-pointer"
                  >
                    {connectingSpotify ? (
                      <Loader2 className="w-4 h-4 animate-spin" />
                    ) : (
                      <ExternalLink className="w-4 h-4" />
                    )}
                    <span>{t('Connect Spotify Account', 'Войти в аккаунт Spotify')}</span>
                  </button>
                </div>
              )
            )}
          </div>

          {spotifyStatus?.apiCooldown?.active && (
            <div className="mb-4 p-4 rounded-2xl bg-cat-yellow/10 border border-cat-yellow/30 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div className="flex items-start gap-3">
                <AlertTriangle className="w-5 h-5 text-cat-yellow shrink-0 mt-0.5" />
                <div className="text-xs text-cat-subtext1 leading-relaxed">
                  <p className="font-bold text-cat-text mb-0.5">
                    {t(
                      'Spotify Web API blocked (403 — Spotify Premium required)',
                      'Spotify Web API заблокирован (403 — требуется Spotify Premium)'
                    )}
                  </p>
                  <p>
                    {t(
                      'The app owner account in Spotify Developer Dashboard does not have an active Spotify Premium subscription. API requests are paused for 6h so search and public links run without delay via Deezer, iTunes, and Embed. To transfer 100+ track playlists or Liked Songs without Premium, copy tracks in Spotify (Ctrl+A → Ctrl+C) and paste them in "Search & Import".',
                      'У владельца приложения в Spotify Developer Dashboard нет активной подписки Spotify Premium. Запросы к API приостановлены на 6 ч, чтобы поиск и публичные ссылки работали без задержек через Deezer, iTunes и Embed. Для переноса больших плейлистов и «Любимых треков» без Premium выделите треки в Spotify (Ctrl+A → Ctrl+C) и вставьте в разделе «Поиск и импорт».'
                    )}
                  </p>
                </div>
              </div>
              {isAdminAccount && (spotifyStatus?.hasDbCredentials ?? spotifyStatus?.hasCredentials) && (
                <button
                  type="button"
                  onClick={handleDeleteSpotifyCredentials}
                  disabled={deletingSpotifyKeys}
                  className="px-3.5 py-2 rounded-xl bg-cat-red/15 hover:bg-cat-red/25 text-cat-red font-bold text-xs transition-colors flex items-center gap-1.5 shrink-0 self-start sm:self-center cursor-pointer disabled:opacity-50"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                  <span>{t('Remove Keys', 'Удалить ключи')}</span>
                </button>
              )}
            </div>
          )}

          {spotifyStatus?.isConnected && (
            <div className="mb-5 p-4 rounded-2xl bg-gradient-to-br from-cat-mauve/15 via-cat-surface0/50 to-cat-pink/15 border border-cat-mauve/30 space-y-3">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                <div className="flex items-start gap-3">
                  <div className="w-10 h-10 rounded-xl bg-gradient-to-br from-cat-mauve to-cat-pink flex items-center justify-center text-cat-base shadow-md shrink-0 mt-0.5">
                    <Heart className="w-5 h-5 fill-current" />
                  </div>
                  <div>
                    <h3 className="text-sm font-bold text-cat-text">
                      {t('Transfer Liked Songs from Spotify', 'Перенос «Любимых треков» из Spotify')}
                    </h3>
                    <p className="text-xs text-cat-subtext0 mt-0.5 leading-relaxed">
                      {t(
                        'Downloads all liked tracks from your Spotify account and adds them to your "Liked Songs" tab. Existing tracks on the site are never deleted.',
                        'Скачивает все лайкнутые треки из вашего аккаунта Spotify и добавляет их во вкладку «Любимые треки». Треки, которые уже есть на сайте, никогда не удаляются.'
                      )}
                    </p>
                  </div>
                </div>

                <button
                  type="button"
                  onClick={handleImportLikedSongs}
                  disabled={
                    importingLiked || Boolean(likedJob && (likedJob.status === 'downloading' || likedJob.status === 'pending'))
                  }
                  className="px-4 py-2.5 rounded-2xl bg-cat-mauve text-cat-base font-bold text-xs hover:opacity-95 active:scale-95 transition-all flex items-center justify-center gap-2 shadow-md disabled:opacity-50 cursor-pointer shrink-0"
                >
                  {importingLiked || (likedJob && (likedJob.status === 'downloading' || likedJob.status === 'pending')) ? (
                    <>
                      <Loader2 className="w-4 h-4 animate-spin" />
                      <span>{t('Syncing...', 'Синхронизация...')}</span>
                    </>
                  ) : (
                    <>
                      <Download className="w-4 h-4" />
                      <span>{t('Sync Liked Songs', 'Синхронизировать любимые треки')}</span>
                    </>
                  )}
                </button>
              </div>

              {likedJob && (likedJob.status === 'downloading' || likedJob.status === 'pending') && (
                <div className="pt-2 border-t border-cat-surface1/40">
                  <div className="flex items-center justify-between text-xs mb-1.5">
                    <span className="text-cat-subtext0 truncate pr-2">
                      {likedJob.current_track
                        ? t(`Downloading: ${likedJob.current_track}`, `Качается: ${likedJob.current_track}`)
                        : t('Preparing track list...', 'Подготовка списка треков...')}
                    </span>
                    <span className="font-mono font-bold text-cat-mauve shrink-0">
                      {likedJob.downloaded_tracks || 0} / {likedJob.total_tracks || 0}
                    </span>
                  </div>
                  <div className="w-full bg-cat-surface0 h-2 rounded-full overflow-hidden">
                    <div
                      className="bg-gradient-to-r from-cat-mauve to-cat-pink h-full rounded-full transition-all duration-300"
                      style={{
                        width: `${Math.max(
                          4,
                          Math.min(100, Math.round(((likedJob.downloaded_tracks || 0) / (likedJob.total_tracks || 1)) * 100))
                        )}%`
                      }}
                    />
                  </div>
                </div>
              )}

              {/* Sync User Playlists from Spotify */}
              <div className="pt-3 border-t border-cat-surface1/40 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                <div>
                  <h4 className="text-xs font-bold text-cat-text">
                    {t('Transfer All My Playlists from Spotify', 'Перенос всех ваших плейлистов из Spotify')}
                  </h4>
                  <p className="text-[11px] text-cat-subtext0 mt-0.5">
                    {t(
                      'Automatically imports all playlists saved in your Spotify library without track limits.',
                      'Автоматически импортирует все плейлисты, сохраненные в вашей медиатеке Spotify, без лимита на количество треков.'
                    )}
                  </p>
                </div>
                <button
                  type="button"
                  onClick={handleImportUserPlaylists}
                  disabled={importingPlaylists}
                  className="px-4 py-2 rounded-2xl bg-cat-surface0 hover:bg-cat-surface1 text-cat-text font-bold text-xs border border-cat-surface1/60 active:scale-95 transition-all flex items-center justify-center gap-2 disabled:opacity-50 cursor-pointer shrink-0"
                >
                  {importingPlaylists ? (
                    <>
                      <Loader2 className="w-3.5 h-3.5 animate-spin text-cat-mauve" />
                      <span>{t('Checking playlists...', 'Проверка плейлистов...')}</span>
                    </>
                  ) : (
                    <>
                      <RefreshCw className="w-3.5 h-3.5 text-cat-mauve" />
                      <span>{t('Import My Playlists', 'Импортировать мои плейлисты')}</span>
                    </>
                  )}
                </button>
              </div>
            </div>
          )}

          {/* Setup Guide Collapsible */}
          <div className="mb-4">
            <button
              type="button"
              onClick={() => setShowSpotifyGuide(!showSpotifyGuide)}
              className="w-full flex items-center justify-between px-4 py-2.5 rounded-2xl bg-cat-surface0/60 hover:bg-cat-surface0 border border-cat-surface1/40 text-xs font-semibold text-cat-subtext1 transition-colors cursor-pointer"
            >
              <span className="flex items-center gap-2">
                <HelpCircle className="w-4 h-4 text-cat-mauve" />
                <span>
                  {t(
                    'Optional: How to connect Spotify API (Personal Tier — requires Spotify Premium)',
                    'Опционально: как подключить Spotify API (Personal Tier — нужен Spotify Premium)'
                  )}
                </span>
              </span>
              {showSpotifyGuide ? <ChevronUp className="w-4 h-4" /> : <ChevronDown className="w-4 h-4" />}
            </button>

            {showSpotifyGuide && (
              <div className="mt-2 p-4 rounded-2xl bg-cat-surface0/40 border border-cat-surface1/30 text-xs text-cat-subtext0 space-y-2.5 leading-relaxed">
                <div className="p-3 rounded-xl bg-cat-crust/60 border border-cat-surface1/40 text-[11px] text-cat-subtext1 space-y-1">
                  <p className="font-bold text-cat-text">
                    {t('Spotify Personal Tier requirements:', 'Правила Spotify Personal Tier:')}
                  </p>
                  <p>
                    •{' '}
                    {t(
                      'Without Spotify Premium, skip this setup — public links and Ctrl+A → Ctrl+C → Ctrl+V list import work without API keys.',
                      'Без подписки Spotify Premium ключи создавать не нужно — публичные ссылки и перенос списком Ctrl+A → Ctrl+C → Ctrl+V работают без них.'
                    )}
                  </p>
                  <p>
                    •{' '}
                    {t(
                      'The app owner account in Dashboard must have an active Spotify Premium subscription, and up to 5 users can be added by email under "User Management".',
                      'У владельца приложения в Dashboard должна быть активна подписка Spotify Premium, а в разделе «User Management» можно добавить по email до 5 пользователей.'
                    )}
                  </p>
                </div>
                <p>
                  1. {t('Open', 'Откройте')}{' '}
                  <a
                    href="https://developer.spotify.com/dashboard"
                    target="_blank"
                    rel="noreferrer"
                    className="text-cat-mauve font-semibold underline inline-flex items-center gap-1"
                  >
                    Spotify Developer Dashboard <ExternalLink className="w-3 h-3" />
                  </a>{' '}
                  {t('and log in to your Spotify account.', 'и войдите в свой аккаунт Spotify.')}
                </p>
                <p>
                  2. {t('Click', 'Нажмите')} <strong className="text-cat-text">«Create app»</strong>,{' '}
                  {t('enter a name without the word "Spotify" (e.g.', 'укажите имя без слова «Spotify» (например,')}{' '}
                  <code>Jellyfy</code>
                  {t(') and description.', ') и описание.')}
                </p>
                <div>
                  <p className="mb-1.5">
                    3. {t('In the', 'В поле')} <strong className="text-cat-text">«Redirect URIs»</strong>{' '}
                    {t('paste this exact address and click', 'вставьте этот адрес и нажмите')}{' '}
                    <strong className="text-cat-text">Add</strong>:
                  </p>
                  <div className="flex items-center gap-2 bg-cat-crust/70 px-3 py-2 rounded-xl border border-cat-surface1/40">
                    <code className="text-[11px] text-cat-green font-mono break-all flex-1">
                      {redirectUriDisplay}
                    </code>
                    <button
                      type="button"
                      onClick={handleCopyRedirectUri}
                      className="p-1.5 rounded-lg bg-cat-surface0 hover:bg-cat-surface1 text-cat-text shrink-0 cursor-pointer"
                      title={t('Copy Redirect URI', 'Скопировать Redirect URI')}
                    >
                      {copiedUri ? <Check className="w-3.5 h-3.5 text-cat-green" /> : <Copy className="w-3.5 h-3.5" />}
                    </button>
                  </div>
                </div>
                <p>
                  4. {t('Save the app, open its', 'Сохраните приложение, перейдите в его')}{' '}
                  <strong className="text-cat-text">Settings</strong>{' '}
                  {t(
                    'and copy the Client ID and Client Secret into the fields below.',
                    'и скопируйте Client ID и Client Secret в поля ниже.'
                  )}
                </p>
              </div>
            )}
          </div>

          <form onSubmit={handleSaveSpotifyCredentials} className="space-y-3">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="text-[11px] font-semibold text-cat-subtext0 uppercase tracking-wider block mb-1">
                  Spotify Client ID
                </label>
                <input
                  type="text"
                  value={spotifyClientId}
                  onChange={(e) => setSpotifyClientId(e.target.value)}
                  placeholder="e.g. 4b9f8c2d..."
                  className="w-full bg-cat-surface0 border border-cat-surface1/40 rounded-2xl px-4 py-2.5 text-xs font-mono text-cat-text focus:outline-none focus:border-cat-mauve"
                />
              </div>

              <div>
                <label className="text-[11px] font-semibold text-cat-subtext0 uppercase tracking-wider block mb-1">
                  Spotify Client Secret
                </label>
                <div className="relative">
                  <input
                    type={showSpotifySecret ? 'text' : 'password'}
                    value={spotifyClientSecret}
                    onChange={(e) => setSpotifyClientSecret(e.target.value)}
                    placeholder={
                      spotifyStatus?.hasCredentials
                        ? t('•••••••• (Saved)', '•••••••• (Сохранен)')
                        : t('Enter Client Secret', 'Введите Client Secret')
                    }
                    className="w-full bg-cat-surface0 border border-cat-surface1/40 rounded-2xl pl-4 pr-10 py-2.5 text-xs font-mono text-cat-text focus:outline-none focus:border-cat-mauve"
                  />
                  <button
                    type="button"
                    onClick={() => setShowSpotifySecret(!showSpotifySecret)}
                    className="absolute right-3 top-1/2 -translate-y-1/2 text-cat-subtext0 hover:text-cat-text"
                  >
                    {showSpotifySecret ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                  </button>
                </div>
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-3 pt-1">
              <button
                type="submit"
                disabled={savingSpotifyKeys || !spotifyClientId.trim() || !spotifyClientSecret.trim()}
                className="px-5 py-2.5 rounded-2xl bg-cat-surface0 hover:bg-cat-surface1 text-cat-text font-bold text-xs transition-all disabled:opacity-40 cursor-pointer flex items-center gap-2"
              >
                {savingSpotifyKeys ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : null}
                <span>{t('Save Keys', 'Сохранить ключи')}</span>
              </button>

              {spotifyStatus?.hasCredentials && !spotifyStatus?.isConnected && (
                <button
                  type="button"
                  onClick={handleConnectSpotify}
                  disabled={connectingSpotify}
                  className="px-5 py-2.5 rounded-2xl bg-cat-green text-cat-base font-bold text-xs hover:opacity-95 active:scale-95 transition-all shadow-md flex items-center gap-2 cursor-pointer"
                >
                  {connectingSpotify ? (
                    <Loader2 className="w-4 h-4 animate-spin" />
                  ) : (
                    <ExternalLink className="w-4 h-4" />
                  )}
                  <span>{t('Connect Spotify Account', 'Подключить аккаунт Spotify')}</span>
                </button>
              )}

              {isAdminAccount && (spotifyStatus?.hasDbCredentials ?? spotifyStatus?.hasCredentials) && (
                <button
                  type="button"
                  onClick={handleDeleteSpotifyCredentials}
                  disabled={deletingSpotifyKeys}
                  className="px-4 py-2.5 rounded-2xl bg-cat-red/15 hover:bg-cat-red/25 text-cat-red font-bold text-xs transition-all disabled:opacity-40 cursor-pointer flex items-center gap-2"
                >
                  {deletingSpotifyKeys ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  ) : (
                    <Trash2 className="w-3.5 h-3.5" />
                  )}
                  <span>{t('Remove Keys', 'Удалить ключи')}</span>
                </button>
              )}
            </div>
          </form>
        </section>

        {/* 2.5 Daily Mixes Nightly Auto-Update */}
        <section className="bg-cat-mantle p-6 rounded-3xl border border-cat-mauve/30 shadow-lg">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 mb-4">
            <div className="flex items-center gap-3">
              <div className="p-2.5 rounded-xl bg-cat-mauve/20 text-cat-mauve">
                <Moon className="w-5 h-5" />
              </div>
              <div>
                <div className="flex items-center gap-2 flex-wrap">
                  <h2 className="font-bold text-base text-cat-text">
                    {t('Daily Mixes (Nightly Update)', 'Миксы дня (Ночное обновление)')}
                  </h2>
                  {mixSchedule?.isDownloading ? (
                    <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[11px] font-bold bg-cat-blue/20 text-cat-blue border border-cat-blue/30">
                      <Loader2 className="w-3 h-3 animate-spin" /> {t('Downloading to server...', 'Качается на сервер...')}
                    </span>
                  ) : mixSchedule?.isGeneratedToday ? (
                    <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[11px] font-bold bg-cat-green/20 text-cat-green border border-cat-green/30">
                      <CheckCircle2 className="w-3 h-3" /> {t(`Ready for today (${mixSchedule.totalTracks} tracks)`, `Готовы на сегодня (${mixSchedule.totalTracks} треков)`)}
                    </span>
                  ) : (
                    <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[11px] font-semibold bg-cat-surface0 text-cat-subtext0">
                      <Clock className="w-3 h-3 text-cat-mauve" /> {t(`Scheduled at 0${mixSchedule?.hour || 3}:00`, `Запланировано на 0${mixSchedule?.hour || 3}:00`)}
                    </span>
                  )}
                </div>
                <p className="text-xs text-cat-subtext0 mt-0.5">
                  {t(
                    'Pre-downloads mixes to the server at 2–3 AM while you sleep, so they play instantly with 0s latency in the morning.',
                    'Предзагружает миксы на сервер в 2–3 ночи пока вы спите, чтобы утром они играли моментально без задержек.'
                  )}
                </p>
              </div>
            </div>

            <button
              type="button"
              onClick={handleManualGenerateMixes}
              disabled={manualGenerating || mixSchedule?.isDownloading}
              className="px-3.5 py-2 rounded-2xl bg-cat-surface0 hover:bg-cat-surface1 text-cat-text text-xs font-semibold flex items-center gap-2 border border-cat-surface1/60 active:scale-95 transition-all self-start sm:self-center disabled:opacity-40 cursor-pointer shrink-0"
              title={t('Generate fresh mixes now', 'Обновить миксы прямо сейчас')}
            >
              {manualGenerating || mixSchedule?.isDownloading ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin text-cat-mauve" />
              ) : (
                <Sparkles className="w-3.5 h-3.5 text-cat-mauve" />
              )}
              <span>{t('Refresh Now', 'Обновить сейчас')}</span>
            </button>
          </div>

          <div className="space-y-4 pt-2">
            {/* Toggle enabled / disabled */}
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 p-4 rounded-2xl bg-cat-surface0/40 border border-cat-surface1/30">
              <div>
                <h4 className="text-xs font-bold text-cat-text">
                  {t('Enable Nightly Auto-Update', 'Включить ночное автообновление')}
                </h4>
                <p className="text-[11px] text-cat-subtext0 mt-0.5">
                  {t(
                    'Generates new mixes daily during sleep hours without requiring you to wait.',
                    'Ежедневно создает свежие миксы в часы сна, избавляя от ожидания загрузки.'
                  )}
                </p>
              </div>

              <button
                type="button"
                onClick={() => handleUpdateSchedule({ enabled: !mixSchedule?.enabled })}
                disabled={savingSchedule}
                className={`relative inline-flex h-6 w-11 shrink-0 cursor-pointer rounded-full border-2 border-transparent transition-colors duration-200 ease-in-out focus:outline-none ${
                  mixSchedule?.enabled ? 'bg-cat-mauve' : 'bg-cat-surface1'
                }`}
              >
                <span
                  className={`pointer-events-none inline-block h-5 w-5 transform rounded-full bg-cat-base shadow ring-0 transition duration-200 ease-in-out ${
                    mixSchedule?.enabled ? 'translate-x-5' : 'translate-x-0'
                  }`}
                />
              </button>
            </div>

            {/* Preferred Nightly Hour */}
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 p-4 rounded-2xl bg-cat-surface0/40 border border-cat-surface1/30">
              <div>
                <h4 className="text-xs font-bold text-cat-text">
                  {t('Update Time Window', 'Время ночного обновления')}
                </h4>
                <p className="text-[11px] text-cat-subtext0 mt-0.5">
                  {t(
                    'Generation will start at this hour if you are offline and not listening to music.',
                    'Генерация начнется в этот час, если вы не в сети и не слушаете музыку.'
                  )}
                </p>
              </div>

              <div className="flex items-center gap-1.5 bg-cat-surface0 p-1 rounded-2xl border border-cat-surface1/40">
                {[
                  { hour: 2, label: '02:00' },
                  { hour: 3, label: '03:00' },
                  { hour: 4, label: '04:00' },
                  { hour: 5, label: '05:00' },
                ].map((item) => (
                  <button
                    key={item.hour}
                    type="button"
                    onClick={() => handleUpdateSchedule({ hour: item.hour })}
                    disabled={savingSchedule}
                    className={`px-3 py-1.5 rounded-xl text-xs font-mono font-bold transition-all cursor-pointer ${
                      (mixSchedule?.hour || 3) === item.hour
                        ? 'bg-cat-mauve text-cat-base shadow-sm'
                        : 'text-cat-subtext0 hover:text-cat-text'
                    }`}
                  >
                    {item.label}
                  </button>
                ))}
              </div>
            </div>

            {/* Smart Offline Detection & Timezone info */}
            <div className="p-3.5 rounded-2xl bg-cat-surface0/20 border border-cat-surface1/20 flex items-start gap-2.5 text-xs text-cat-subtext0 leading-relaxed">
              <Clock className="w-4 h-4 text-cat-mauve shrink-0 mt-0.5" />
              <div>
                <span>
                  {t('Your local time: ', 'Ваше местное время: ')}
                  <strong className="text-cat-text font-mono">
                    {mixSchedule?.currentTime || '--:--'}
                  </strong>{' '}
                  ({mixSchedule?.timezone || 'Europe/Kyiv'}).{' '}
                  {t(
                    'Update strictly waits until you stop listening and go offline, so your evening listening is never interrupted.',
                    'Обновление строго ждет, пока вы перестанете слушать музыку и выйдете из сети, поэтому вечернее прослушивание никогда не прерывается.'
                  )}
                </span>
              </div>
            </div>

            {/* Balance: Familiar vs New */}
            <div className="p-4 rounded-2xl bg-cat-surface0/40 border border-cat-surface1/30 space-y-3">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                <div>
                  <h4 className="text-xs font-bold text-cat-text">
                    {t('Familiar vs. Discovery Balance', 'Баланс «Знакомое / Новое»')}
                  </h4>
                  <p className="text-[11px] text-cat-subtext0 mt-0.5">
                    {t(
                      'Choose how many familiar favorites from your library appear in each 25-track mix.',
                      'Сколько ваших любимых треков добавлять в каждый микс из 25 песен (остальное — дослушанные и новые).'
                    )}
                  </p>
                </div>
                <span className="text-xs font-mono font-bold text-cat-mauve shrink-0">
                  {mixPrefs.familiarCount} / 25 {t('familiar', 'своих')}
                </span>
              </div>

              <div className="grid grid-cols-3 gap-2">
                {(
                  [
                    {
                      mode: 'familiar',
                      label: t('More Familiar', 'Больше знакомого'),
                      sub: t('9 own • ~11 new', '9 своих • ~11 новых'),
                    },
                    {
                      mode: 'balanced',
                      label: t('Balanced', 'Баланс'),
                      sub: t('6 own • ~14 new', '6 своих • ~14 новых'),
                    },
                    {
                      mode: 'discovery',
                      label: t('More Discovery', 'Открытия'),
                      sub: t('3 own • ~18 new', '3 своих • ~18 новых'),
                    },
                  ] as const
                ).map((preset) => (
                  <button
                    key={preset.mode}
                    type="button"
                    disabled={savingMixPrefs}
                    onClick={() => handleUpdateMixPrefs({ noveltyMode: preset.mode })}
                    className={`px-3 py-2 rounded-xl text-left transition-all border cursor-pointer disabled:opacity-50 ${
                      mixPrefs.noveltyMode === preset.mode
                        ? 'bg-cat-mauve/20 border-cat-mauve/60 text-cat-text'
                        : 'bg-cat-surface0/60 border-cat-surface1/40 text-cat-subtext0 hover:text-cat-text hover:bg-cat-surface0'
                    }`}
                  >
                    <div className="text-xs font-bold leading-tight">{preset.label}</div>
                    <div className="text-[10px] opacity-80 mt-0.5">{preset.sub}</div>
                  </button>
                ))}
              </div>

              <div className="pt-1 flex items-center gap-3">
                <span className="text-[11px] text-cat-subtext0 shrink-0">2</span>
                <input
                  type="range"
                  min={2}
                  max={12}
                  step={1}
                  value={mixPrefs.familiarCount}
                  disabled={savingMixPrefs}
                  onChange={(e) => {
                    const val = Number(e.target.value);
                    const mode = val >= 8 ? 'familiar' : val <= 4 ? 'discovery' : 'balanced';
                    setMixPrefs((prev) => ({ ...prev, familiarCount: val, noveltyMode: mode }));
                  }}
                  onMouseUp={(e) => {
                    const val = Number((e.target as HTMLInputElement).value);
                    const mode = val >= 8 ? 'familiar' : val <= 4 ? 'discovery' : 'balanced';
                    handleUpdateMixPrefs({ familiarCount: val, noveltyMode: mode });
                  }}
                  onTouchEnd={(e) => {
                    const val = Number((e.target as HTMLInputElement).value);
                    const mode = val >= 8 ? 'familiar' : val <= 4 ? 'discovery' : 'balanced';
                    handleUpdateMixPrefs({ familiarCount: val, noveltyMode: mode });
                  }}
                  className="w-full accent-cat-mauve cursor-pointer"
                />
                <span className="text-[11px] text-cat-subtext0 shrink-0">12</span>
              </div>
            </div>

            {/* Source Playlists Selector */}
            <div className="p-4 rounded-2xl bg-cat-surface0/40 border border-cat-surface1/30 space-y-3">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                <div>
                  <h4 className="text-xs font-bold text-cat-text">
                    {t('Source Playlists for Daily Mixes', 'Плейлисты-источники для миксов')}
                  </h4>
                  <p className="text-[11px] text-cat-subtext0 mt-0.5">
                    {t(
                      'Select specific playlists to base your mixes on, or leave "All playlists" active.',
                      'Выберите плейлисты, по которым собирать миксы дня, чтобы случайные подборки не портили вкус.'
                    )}
                  </p>
                </div>

                <label className="inline-flex items-center gap-2 text-xs text-cat-text cursor-pointer shrink-0 select-none">
                  <input
                    type="checkbox"
                    checked={mixPrefs.includeLiked}
                    disabled={savingMixPrefs}
                    onChange={(e) => handleUpdateMixPrefs({ includeLiked: e.target.checked })}
                    className="rounded accent-cat-mauve w-4 h-4 cursor-pointer"
                  />
                  <span>{t('Include Liked Songs', 'Учитывать Любимые')}</span>
                </label>
              </div>

              <div className="flex flex-wrap gap-2">
                <button
                  type="button"
                  disabled={savingMixPrefs}
                  onClick={() => handleUpdateMixPrefs({ sourcePlaylistIds: [] })}
                  className={`px-3 py-1.5 rounded-xl text-xs font-semibold transition-all border cursor-pointer ${
                    mixPrefs.sourcePlaylistIds.length === 0
                      ? 'bg-cat-mauve text-cat-base border-cat-mauve'
                      : 'bg-cat-surface0 text-cat-subtext0 border-cat-surface1/50 hover:text-cat-text'
                  }`}
                >
                  {t('All Playlists', 'Все плейлисты')}
                </button>

                {sourcePlaylists.map((pl) => {
                  const selected = mixPrefs.sourcePlaylistIds.includes(pl.id);
                  return (
                    <button
                      key={pl.id}
                      type="button"
                      disabled={savingMixPrefs}
                      onClick={() => handleToggleSourcePlaylist(pl.id)}
                      className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-medium transition-all border cursor-pointer ${
                        selected
                          ? 'bg-cat-mauve/25 text-cat-text border-cat-mauve/60'
                          : 'bg-cat-surface0/70 text-cat-subtext0 border-cat-surface1/40 hover:text-cat-text'
                      }`}
                    >
                      {selected && <Check className="w-3 h-3 text-cat-mauve" />}
                      <span className="truncate max-w-[180px]">{pl.name}</span>
                      <span className="text-[10px] opacity-70">({pl.track_count})</span>
                    </button>
                  );
                })}
              </div>
            </div>
          </div>
        </section>

        {/* Audio Quality & Library Upgrade */}
        <section className="bg-cat-mantle p-6 rounded-3xl border border-cat-mauve/30 shadow-lg">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 mb-4">
            <div className="flex items-center gap-3">
              <div className="p-2.5 rounded-xl bg-cat-mauve/20 text-cat-mauve">
                <Disc className={`w-5 h-5 ${(qualityStats?.isRunning || qualityStats?.progress?.isRunning) ? 'animate-[spin_4s_linear_infinite]' : ''}`} />
              </div>
              <div>
                <div className="flex items-center gap-2 flex-wrap">
                  <h2 className="font-bold text-base text-cat-text">
                    {t('Studio Audio Quality & Upgrade', 'Качество аудио и апгрейд библиотеки')}
                  </h2>
                  <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[11px] font-bold bg-cat-green/20 text-cat-green border border-cat-green/30">
                    <CheckCircle2 className="w-3 h-3" /> 320 kbps • 48 kHz
                  </span>
                </div>
                <p className="text-xs text-cat-subtext0 mt-0.5">
                  {t(
                    'All new songs are downloaded in studio 320 kbps MP3 (48,000 Hz, volume -1.8dB). Here you can inspect and upgrade older tracks.',
                    'Все новые песни скачиваются в студийном 320 kbps MP3 (48 000 Гц, -1.8dB). Здесь можно проверить медиатеку и обновить старые треки.'
                  )}
                </p>
              </div>
            </div>

            <div className="flex items-center gap-2 self-start sm:self-center">
              {qualityStats?.isRunning || qualityStats?.progress?.isRunning ? (
                <button
                  type="button"
                  onClick={handleStopUpgrade}
                  disabled={stoppingUpgrade}
                  className="px-4 py-2 rounded-2xl bg-cat-red/20 hover:bg-cat-red/30 text-cat-red font-bold text-xs border border-cat-red/30 active:scale-95 transition-all flex items-center gap-2 cursor-pointer"
                >
                  {stoppingUpgrade ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : null}
                  <span>{t('Stop', 'Остановить')}</span>
                </button>
              ) : (
                <button
                  type="button"
                  onClick={handleStartUpgrade}
                  disabled={startingUpgrade || ((qualityStats?.lowQualityCount ?? 0) === 0 && (qualityStats?.m4aCount ?? 0) === 0)}
                  className="px-4 py-2 rounded-2xl bg-cat-mauve hover:opacity-90 text-cat-base font-bold text-xs shadow-md active:scale-95 transition-all flex items-center gap-2 disabled:opacity-40 cursor-pointer"
                >
                  {startingUpgrade ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  ) : (
                    <RefreshCw className="w-3.5 h-3.5" />
                  )}
                  <span>{t('Upgrade Old Tracks', 'Обновить старые треки')}</span>
                </button>
              )}
            </div>
          </div>

          {/* Library Quality Stats Grid */}
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 my-4">
            <div className="p-3.5 rounded-2xl bg-cat-surface0/40 border border-cat-surface1/30">
              <span className="text-[11px] font-semibold text-cat-subtext0 uppercase tracking-wider block">
                {t('Total Tracks', 'Всего треков')}
              </span>
              <span className="text-lg font-bold text-cat-text mt-0.5 block">
                {qualityStats?.total ?? '...'}
              </span>
            </div>

            <div className="p-3.5 rounded-2xl bg-cat-surface0/40 border border-cat-surface1/30">
              <span className="text-[11px] font-semibold text-cat-subtext0 uppercase tracking-wider block">
                {t('Studio 320k', 'Студийные 320k')}
              </span>
              <span className="text-lg font-bold text-cat-green mt-0.5 block">
                {qualityStats?.studioCount ?? '...'}
              </span>
            </div>

            <div className="p-3.5 rounded-2xl bg-cat-surface0/40 border border-cat-surface1/30">
              <span className="text-[11px] font-semibold text-cat-subtext0 uppercase tracking-wider block">
                {t('Legacy .m4a', 'Старый формат .m4a')}
              </span>
              <span className={`text-lg font-bold mt-0.5 block ${(qualityStats?.m4aCount || 0) > 0 ? 'text-cat-peach' : 'text-cat-text'}`}>
                {qualityStats?.m4aCount ?? '...'}
              </span>
            </div>

            <div className="p-3.5 rounded-2xl bg-cat-surface0/40 border border-cat-surface1/30">
              <span className="text-[11px] font-semibold text-cat-subtext0 uppercase tracking-wider block">
                {t('Need Upgrade', 'Требуют апгрейда')}
              </span>
              <span className={`text-lg font-bold mt-0.5 block ${(qualityStats?.lowQualityCount || 0) > 0 ? 'text-cat-red font-extrabold' : 'text-cat-green'}`}>
                {qualityStats?.lowQualityCount ?? '...'}
              </span>
            </div>
          </div>

          {/* Active Progress Bar */}
          {(qualityStats?.isRunning || qualityStats?.progress?.isRunning) && (
            <div className="p-4 rounded-2xl bg-cat-surface0/50 border border-cat-mauve/40 space-y-3 mt-3">
              <div className="flex items-center justify-between text-xs font-semibold">
                <span className="text-cat-text flex items-center gap-2 truncate">
                  <Loader2 className="w-3.5 h-3.5 animate-spin text-cat-mauve shrink-0" />
                  <span className="truncate">
                    {qualityStats?.progress?.currentTrack || t('Preparing...', 'Подготовка...')}
                  </span>
                </span>
                <span className="text-cat-mauve font-mono shrink-0 ml-2">
                  {qualityStats?.progress?.current || 0} / {qualityStats?.progress?.total || 0}
                  {' '}({qualityStats?.progress?.total ? Math.round(((qualityStats?.progress?.current || 0) / qualityStats.progress.total) * 100) : 0}%)
                </span>
              </div>

              <div className="w-full bg-cat-surface1/60 rounded-full h-2 overflow-hidden">
                <div
                  className="bg-cat-mauve h-full transition-all duration-300 rounded-full"
                  style={{
                    width: `${qualityStats?.progress?.total ? Math.round(((qualityStats?.progress?.current || 0) / qualityStats.progress.total) * 100) : 0}%`
                  }}
                />
              </div>

              <div className="flex items-center justify-between text-[11px] text-cat-subtext0 pt-1">
                <span className="text-cat-green">
                  ✓ {t('Upgraded:', 'Обновлено:')} {qualityStats?.progress?.upgradedCount || 0}
                </span>
                <span className="text-cat-subtext0">
                  ⏭ {t('Already 320k:', 'Уже 320k:')} {qualityStats?.progress?.skippedCount || 0}
                </span>
                {(qualityStats?.progress?.errorCount || 0) > 0 && (
                  <span className="text-cat-red">
                    ⚠ {t('Errors:', 'Ошибок:')} {qualityStats?.progress?.errorCount}
                  </span>
                )}
              </div>
            </div>
          )}

          {/* Status note */}
          <div className="p-3.5 rounded-2xl bg-cat-surface0/20 border border-cat-surface1/20 flex items-start gap-2.5 text-xs text-cat-subtext0 leading-relaxed mt-3">
            <Sparkles className="w-4 h-4 text-cat-mauve shrink-0 mt-0.5" />
            <div>
              <span>
                {t(
                  'Automated healing active: whenever you touch or play a song, or during the nightly idle window (02:00–05:00 AM), old tracks are automatically upgraded to 320 kbps in the background.',
                  'Автоматическое улучшение активно: при прослушивании старых песен или ночью во время покоя (02:00–05:00) они автоматически бесшовно обновляются до 320 kbps без прерывания музыки.'
                )}
              </span>
            </div>
          </div>
        </section>

        {/* 3. Change Password */}
        <section className="bg-cat-mantle p-6 rounded-3xl border border-cat-surface0/60">
          <div className="flex items-center gap-3 mb-4">
            <div className="p-2.5 rounded-xl bg-cat-peach/20 text-cat-peach">
              <Lock className="w-5 h-5" />
            </div>
            <div>
              <h2 className="font-bold text-base text-cat-text">{t('Security', 'Безопасность')}</h2>
              <p className="text-xs text-cat-subtext0">{t('Change account password', 'Смена пароля аккаунта')}</p>
            </div>
          </div>

          <form onSubmit={handleChangePassword} className="space-y-3">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div className="relative">
                <input
                  type={showCurrentPass ? 'text' : 'password'}
                  placeholder={t('Current password', 'Текущий пароль')}
                  value={currentPassword}
                  onChange={(e) => setCurrentPassword(e.target.value)}
                  className="w-full bg-cat-surface0 border border-cat-surface1/40 rounded-2xl pl-4 pr-11 py-2.5 text-sm text-cat-text focus:outline-none focus:border-cat-mauve"
                />
                <button
                  type="button"
                  onClick={() => setShowCurrentPass(!showCurrentPass)}
                  className="absolute right-3.5 top-1/2 -translate-y-1/2 text-cat-subtext0 hover:text-cat-text transition-colors"
                  title={showCurrentPass ? t('Hide password', 'Скрыть пароль') : t('Show password', 'Показать пароль')}
                >
                  {showCurrentPass ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                </button>
              </div>
              <div className="relative">
                <input
                  type={showNewPass ? 'text' : 'password'}
                  placeholder={t('New password (min. 4 chars)', 'Новый пароль (мин. 4 симв.)')}
                  value={newPassword}
                  onChange={(e) => setNewPassword(e.target.value)}
                  className="w-full bg-cat-surface0 border border-cat-surface1/40 rounded-2xl pl-4 pr-11 py-2.5 text-sm text-cat-text focus:outline-none focus:border-cat-mauve"
                />
                <button
                  type="button"
                  onClick={() => setShowNewPass(!showNewPass)}
                  className="absolute right-3.5 top-1/2 -translate-y-1/2 text-cat-subtext0 hover:text-cat-text transition-colors"
                  title={showNewPass ? t('Hide password', 'Скрыть пароль') : t('Show password', 'Показать пароль')}
                >
                  {showNewPass ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                </button>
              </div>
            </div>
            {passMsg && <p className="text-xs text-cat-green">{passMsg}</p>}
            {passError && <p className="text-xs text-cat-red">{passError}</p>}
            <button
              type="submit"
              disabled={!currentPassword || !newPassword}
              className="px-5 py-2.5 rounded-2xl bg-cat-surface0 hover:bg-cat-surface1 text-cat-text font-bold text-xs transition-all disabled:opacity-40"
            >
              {t('Update Password', 'Обновить пароль')}
            </button>
          </form>
        </section>

        {/* 3.5 Remote Streaming & Smart Stream Cache */}
        {(() => {
          const netSummary = getNetworkSummary(streamQualityPref, lang);
          const streamUsedMb = (streamCacheStats.sizeBytes / (1024 * 1024)).toFixed(1);
          const qualityOptions: Array<{ id: StreamQualityPreference; title: string; sub: string }> = [
            { id: 'auto', title: t('Auto', 'Авто'), sub: t('160k Opus remote / 320k LAN', '160k Opus удалённо / 320k дома') },
            { id: 'high', title: 'Opus 160k', sub: t('Transparent (~2x faster)', 'Макс. качество (~2× быстрее)') },
            { id: 'medium', title: 'Opus 128k', sub: t('Balanced (~2.6x faster)', 'Баланс (~2.6× быстрее)') },
            { id: 'low', title: 'Opus 96k', sub: t('Data saver (~3.5x faster)', 'Экономия (~3.5× быстрее)') },
            { id: 'original', title: '320k MP3', sub: t('Original (ID3v2 skipped)', 'Оригинал (без обложки в потоке)') },
          ];

          return (
            <section className="bg-cat-mantle p-6 rounded-3xl border border-cat-blue/30 shadow-lg space-y-4">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                <div className="flex items-center gap-3">
                  <div className="p-2.5 rounded-xl bg-cat-blue/20 text-cat-blue">
                    <Wifi className="w-5 h-5" />
                  </div>
                  <div>
                    <h2 className="font-bold text-base text-cat-text">
                      {t('Remote Streaming & Network', 'Удалённый стриминг и сеть')}
                    </h2>
                    <p className="text-xs text-cat-subtext0 mt-0.5">
                      {t(
                        'Adaptive Opus delivery & server/client caching for tracks not stored offline',
                        'Адаптивная подача в Opus и умное кеширование для треков вне оффлайн-хранилища'
                      )}
                    </p>
                  </div>
                </div>

                <span className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full text-[11px] font-semibold bg-cat-surface0 text-cat-blue border border-cat-blue/30 self-start sm:self-center shrink-0">
                  <Radio className="w-3.5 h-3.5" />
                  <span>{netSummary.label}</span>
                </span>
              </div>

              <div>
                <p className="text-xs font-bold text-cat-text mb-2">
                  {t('Streaming Audio Quality', 'Качество удалённого стриминга')}
                </p>
                <div className="grid grid-cols-2 sm:grid-cols-5 gap-2">
                  {qualityOptions.map((opt) => {
                    const active = streamQualityPref === opt.id;
                    return (
                      <button
                        key={opt.id}
                        type="button"
                        onClick={() => setStreamQualityPref(opt.id)}
                        className={`p-2.5 rounded-2xl border text-left transition-all cursor-pointer ${
                          active
                            ? 'bg-cat-mauve/15 border-cat-mauve text-cat-text shadow-sm'
                            : 'bg-cat-surface0/50 border-cat-surface1/40 text-cat-subtext0 hover:bg-cat-surface0 hover:text-cat-text'
                        }`}
                      >
                        <div className={`text-xs font-bold ${active ? 'text-cat-mauve' : 'text-cat-text'}`}>
                          {opt.title}
                        </div>
                        <div className="text-[10px] leading-tight mt-0.5 opacity-80">{opt.sub}</div>
                      </button>
                    );
                  })}
                </div>
              </div>

              <div className="pt-3 border-t border-cat-surface1/30 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                <div>
                  <h4 className="text-xs font-bold text-cat-text">
                    {t('Smart Stream Cache (LRU)', 'Умный кеш стриминга (LRU)')}
                  </h4>
                  <p className="text-[11px] text-cat-subtext0 mt-0.5">
                    {t(
                      `Used: ${streamUsedMb} MB (${streamCacheStats.trackCount} tracks) • Separate from offline playlists`,
                      `Занято: ${streamUsedMb} МБ (${streamCacheStats.trackCount} треков) • Отдельно от оффлайн-плейлистов`
                    )}
                  </p>
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  <div className="flex items-center gap-1 bg-cat-surface0 p-1 rounded-2xl border border-cat-surface1/40">
                    {([0, 100, 200, 500] as StreamCacheLimitMb[]).map((mb) => (
                      <button
                        key={mb}
                        type="button"
                        onClick={() => handleStreamCacheLimitChange(mb)}
                        className={`px-2.5 py-1 rounded-xl text-[11px] font-mono font-bold transition-all cursor-pointer ${
                          streamCacheLimitMb === mb
                            ? 'bg-cat-blue text-cat-base shadow-sm'
                            : 'text-cat-subtext0 hover:text-cat-text'
                        }`}
                      >
                        {mb === 0 ? t('Off', 'Выкл') : `${mb}${t('M', 'М')}`}
                      </button>
                    ))}
                  </div>

                  <button
                    type="button"
                    onClick={handleClearStreamCache}
                    disabled={clearingStreamCache || streamCacheStats.trackCount === 0}
                    className="px-3.5 py-2 rounded-2xl bg-cat-surface0 hover:bg-cat-red/20 hover:text-cat-red text-cat-subtext0 font-semibold text-xs transition-colors disabled:opacity-40 cursor-pointer"
                  >
                    {clearingStreamCache ? t('Clearing...', 'Очистка...') : t('Clear Stream Cache', 'Очистить кеш стриминга')}
                  </button>
                </div>
              </div>
            </section>
          );
        })()}

        {/* 4. Offline Cache Management */}
        <section className="bg-cat-mantle p-6 rounded-3xl border border-cat-surface0/60 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div className="flex items-center gap-3">
            <div className="p-2.5 rounded-xl bg-cat-green/20 text-cat-green">
              <HardDrive className="w-5 h-5" />
            </div>
            <div>
              <h2 className="font-bold text-base text-cat-text">
                {t('Offline Storage (PWA)', 'Оффлайн-хранилище (PWA)')}
              </h2>
              <p className="text-xs text-cat-subtext0">
                {t('Used in browser cache:', 'Занято в кеше браузера:')}{' '}
                <span className="text-cat-text font-semibold">{cacheSize}</span>
              </p>
            </div>
          </div>

          <button
            onClick={handleClearCache}
            disabled={clearingCache}
            className="px-4 py-2.5 rounded-2xl bg-cat-surface0 hover:bg-cat-red/20 hover:text-cat-red text-cat-subtext0 font-semibold text-xs transition-colors"
          >
            {clearingCache ? t('Clearing...', 'Очистка...') : t('Clear Offline Cache', 'Очистить оффлайн-кеш')}
          </button>
        </section>

        {/* 4.5 Library Backup & Restore */}
        <section className="bg-cat-mantle p-6 rounded-3xl border border-cat-surface0/60 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div className="flex items-center gap-3">
            <div className="p-2.5 rounded-xl bg-cat-blue/20 text-cat-blue">
              <Database className="w-5 h-5" />
            </div>
            <div>
              <h2 className="font-bold text-base text-cat-text">
                {t('Library Backup & Restore', 'Резервное копирование медиатеки')}
              </h2>
              <p className="text-xs text-cat-subtext0 mt-0.5">
                {t(
                  'Export your likes, playlists, and blacklist to JSON, or restore them anytime',
                  'Экспортируйте ваши лайки, плейлисты и черный список в JSON или восстановите их'
                )}
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2 flex-wrap">
            <button
              type="button"
              onClick={handleExportBackup}
              disabled={exportingBackup}
              className="flex items-center gap-2 px-4 py-2.5 rounded-2xl bg-cat-surface0 hover:bg-cat-surface1 text-cat-text font-semibold text-xs transition-colors cursor-pointer disabled:opacity-50"
            >
              {exportingBackup ? (
                <Loader2 className="w-4 h-4 animate-spin text-cat-mauve" />
              ) : (
                <Download className="w-4 h-4 text-cat-mauve" />
              )}
              <span>{t('Export to JSON', 'Экспорт в JSON')}</span>
            </button>

            <button
              type="button"
              onClick={() => fileInputRef.current?.click()}
              disabled={importingBackup}
              className="flex items-center gap-2 px-4 py-2.5 rounded-2xl bg-cat-mauve hover:opacity-95 text-cat-base font-bold text-xs transition-all cursor-pointer shadow-md disabled:opacity-50"
            >
              {importingBackup ? (
                <Loader2 className="w-4 h-4 animate-spin" />
              ) : (
                <Upload className="w-4 h-4" />
              )}
              <span>{t('Restore from File', 'Восстановить из файла')}</span>
            </button>

            <input
              ref={fileInputRef}
              type="file"
              accept=".json,application/json"
              onChange={handleFileSelected}
              className="hidden"
            />
          </div>
        </section>

        {/* 4.6 Playback Diagnostics */}
        <section className="bg-cat-mantle p-6 rounded-3xl border border-cat-surface0/60 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div className="flex items-center gap-3">
            <div className="p-2.5 rounded-xl bg-cat-peach/20 text-cat-peach">
              <Radio className="w-5 h-5" />
            </div>
            <div>
              <h2 className="font-bold text-base text-cat-text">
                {t('Background Playback Diagnostics', 'Диагностика фонового воспроизведения')}
              </h2>
              <p className="text-xs text-cat-subtext0 mt-0.5">
                {t(
                  'Log of track transitions, page freezes and app kills (last 10 min) — helps find why playback stops in background',
                  'Журнал переходов между треками, заморозок страницы и закрытий приложения (последние 10 мин) — помогает понять, почему музыка останавливается в фоне'
                )}
              </p>
            </div>
          </div>
          <div className="flex items-center gap-2 flex-wrap">
            <button
              type="button"
              onClick={handleCopyDiagnostics}
              className="flex items-center gap-2 px-4 py-2.5 rounded-2xl bg-cat-surface0 hover:bg-cat-surface1 text-cat-text font-semibold text-xs transition-colors cursor-pointer"
            >
              <Copy className="w-4 h-4 text-cat-mauve" />
              <span>{t('Copy log (10m)', 'Скопировать журнал (10 мин)')}</span>
            </button>
            <button
              type="button"
              onClick={() => {
                clearDiagLog();
                toast.success(t('Diagnostics cleared', 'Журнал очищен'));
              }}
              className="flex items-center gap-2 px-4 py-2.5 rounded-2xl bg-cat-surface0 hover:bg-cat-surface1 text-cat-text font-semibold text-xs transition-colors cursor-pointer"
            >
              <Trash2 className="w-4 h-4 text-cat-red" />
              <span>{t('Clear', 'Очистить')}</span>
            </button>
          </div>
        </section>

        {/* 5. Blacklist Management */}
        <section className="bg-cat-mantle p-6 rounded-3xl border border-cat-surface0/60">
          <div className="flex items-center gap-3 mb-4">
            <div className="p-2.5 rounded-xl bg-cat-red/20 text-cat-red">
              <Ban className="w-5 h-5" />
            </div>
            <div>
              <h2 className="font-bold text-base text-cat-text">
                {t('Blacklisted Tracks', 'Черный список треков')}
              </h2>
              <p className="text-xs text-cat-subtext0">
                {t(
                  'Tracks marked "Never Play" are skipped in recommendations',
                  'Песни со статусом «Никогда не включать» пропускаются в рекомендациях'
                )}
              </p>
            </div>
          </div>

          {blacklist.length === 0 ? (
            <p className="text-xs text-cat-subtext0">{t('Blacklist is empty', 'Черный список пуст')}</p>
          ) : (
            <div className="space-y-2 max-h-60 overflow-y-auto pr-1 custom-scrollbar">
              {blacklist.map((item) => (
                <div
                  key={item.id}
                  className="flex items-center justify-between p-3 rounded-2xl bg-cat-surface0/50 text-xs"
                >
                  <div>
                    <span className="font-semibold text-cat-text">{item.title}</span>
                    <span className="text-cat-subtext0"> — {item.artist}</span>
                  </div>
                  <button
                    onClick={() => handleRemoveBlacklist(item.id)}
                    className="text-cat-subtext0 hover:text-cat-mauve font-medium px-2 py-1"
                  >
                    {t('Restore', 'Вернуть')}
                  </button>
                </div>
              ))}
            </div>
          )}
        </section>

        {/* 5.5 Admin: Listening Analytics */}
        {isAdminAccount && (
          <section className="bg-cat-mantle p-6 rounded-3xl border border-cat-mauve/30 shadow-lg space-y-4">
            <div className="flex items-center justify-between gap-3">
              <div className="flex items-center gap-3">
                <div className="p-2.5 rounded-xl bg-cat-mauve/20 text-cat-mauve">
                  <BarChart3 className="w-5 h-5" />
                </div>
                <div>
                  <h2 className="font-bold text-base text-cat-text">
                    {t('Listening Analytics', 'Статистика прослушиваний')}
                  </h2>
                  <p className="text-xs text-cat-subtext0 mt-0.5">
                    {t(
                      'All-time and last 7 days listening stats per user',
                      'Статистика прослушиваний по пользователям за всё время и за 7 дней'
                    )}
                  </p>
                </div>
              </div>

              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={handleClearAdminListeningStats}
                  disabled={clearingListeningStats || loadingListeningStats}
                  className="p-2.5 rounded-2xl bg-cat-surface0 hover:bg-cat-red/20 text-cat-subtext0 hover:text-cat-red transition-colors cursor-pointer disabled:opacity-50"
                  title={t('Clear statistics visually (keeps DB history)', 'Очистить статистику визуально (БД сохраняется)')}
                >
                  {clearingListeningStats ? (
                    <Loader2 className="w-4 h-4 animate-spin" />
                  ) : (
                    <Trash2 className="w-4 h-4" />
                  )}
                </button>
                <button
                  type="button"
                  onClick={loadAdminListeningStats}
                  disabled={loadingListeningStats || clearingListeningStats}
                  className="p-2.5 rounded-2xl bg-cat-surface0 hover:bg-cat-surface1 text-cat-text transition-colors cursor-pointer disabled:opacity-50"
                  title={t('Refresh statistics', 'Обновить статистику')}
                >
                  <RefreshCw className={`w-4 h-4 ${loadingListeningStats ? 'animate-spin' : ''}`} />
                </button>
              </div>
            </div>

            {adminListeningData && (
              <>
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
                  <div className="p-3.5 rounded-2xl bg-cat-surface0/50 border border-cat-surface1/40">
                    <div className="text-[11px] uppercase tracking-wider text-cat-subtext0 font-semibold">
                      {t('Users', 'Пользователи')}
                    </div>
                    <div className="text-lg font-extrabold text-cat-mauve mt-0.5">
                      {adminListeningData.report.summary.totalUsers}
                    </div>
                    <div className="text-[11px] text-cat-green">
                      {t(
                        `Active (7d): ${adminListeningData.report.summary.activeUsersThisWeek}`,
                        `Активных за 7 дн.: ${adminListeningData.report.summary.activeUsersThisWeek}`
                      )}
                    </div>
                  </div>
                  <div className="p-3.5 rounded-2xl bg-cat-surface0/50 border border-cat-surface1/40">
                    <div className="text-[11px] uppercase tracking-wider text-cat-subtext0 font-semibold">
                      {t('Total Songs Played', 'Всего песен')}
                    </div>
                    <div className="text-lg font-extrabold text-cat-text mt-0.5">
                      {adminListeningData.report.summary.totalPlaysAllUsers}
                    </div>
                    <div className="text-[11px] text-cat-green">
                      +{adminListeningData.report.summary.weeklyPlaysAllUsers} {t('last 7d', 'за 7 дн.')}
                    </div>
                  </div>
                  <div className="p-3.5 rounded-2xl bg-cat-surface0/50 border border-cat-surface1/40">
                    <div className="text-[11px] uppercase tracking-wider text-cat-subtext0 font-semibold">
                      {t('Listening Time', 'Время прослушивания')}
                    </div>
                    <div className="text-lg font-extrabold text-cat-blue mt-0.5">
                      {formatListeningDuration(adminListeningData.report.summary.totalListenedSecAllUsers, lang === 'ru')}
                    </div>
                    <div className="text-[11px] text-cat-subtext0">
                      +{formatListeningDuration(adminListeningData.report.summary.weeklyListenedSecAllUsers, lang === 'ru')}{' '}
                      {t('last 7d', 'за 7 дн.')}
                    </div>
                  </div>
                </div>

                <div className="space-y-2 max-h-72 overflow-y-auto pr-1 custom-scrollbar">
                  {adminListeningData.report.users.map((u) => (
                    <div
                      key={u.userId}
                      className="p-3.5 rounded-2xl bg-cat-surface0/40 border border-cat-surface1/30 space-y-2"
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div>
                          <span className="font-bold text-sm text-cat-text">@{u.username}</span>
                          {u.displayName && u.displayName !== u.username && (
                            <span className="text-xs text-cat-subtext0 ml-1.5">({u.displayName})</span>
                          )}
                        </div>
                        <div className="flex items-center gap-3 text-xs">
                          <span className="font-bold text-cat-text">
                            {u.totalPlays} {t('songs', 'песен')}{' '}
                            <span className="text-cat-green font-semibold">(+{u.weeklyPlays})</span>
                          </span>
                          <span className="text-cat-blue font-semibold">
                            {formatListeningDuration(u.totalListenedSec, lang === 'ru')}
                          </span>
                        </div>
                      </div>
                      {u.topTracks.length > 0 ? (
                        <div className="text-[11px] text-cat-subtext1 space-y-0.5 pl-2 border-l-2 border-cat-mauve/40">
                          {u.topTracks.map((trItem, i) => (
                            <div key={`${trItem.artist}_${trItem.title}_${i}`} className="truncate">
                              <span className="text-cat-mauve font-bold">{i + 1}.</span>{' '}
                              <span className="font-semibold text-cat-text">{trItem.artist}</span> — {trItem.title}{' '}
                              <span className="text-cat-green">({trItem.plays})</span>
                            </div>
                          ))}
                        </div>
                      ) : (
                        <div className="text-[11px] text-cat-overlay0">
                          {t('No plays recorded yet', 'Прослушиваний пока нет')}
                        </div>
                      )}
                    </div>
                  ))}
                </div>
              </>
            )}
          </section>
        )}

        {/* 6. Account Actions: Logout & Delete Account */}
        <section className="bg-cat-mantle p-6 rounded-3xl border border-cat-red/30 flex flex-col sm:flex-row items-stretch sm:items-center justify-between gap-3">
          <button
            onClick={logout}
            className="flex items-center justify-center gap-2 px-5 py-3 rounded-2xl bg-cat-surface0 hover:bg-cat-surface1 text-cat-text font-semibold text-xs transition-colors"
          >
            <LogOut className="w-4 h-4" />
            {t('Sign Out', 'Выйти из аккаунта')}
          </button>

          <button
            onClick={() => setShowDeleteModal(true)}
            className="flex items-center justify-center gap-2 px-5 py-3 rounded-2xl bg-cat-red/20 hover:bg-cat-red text-cat-red hover:text-cat-base font-bold text-xs transition-all"
          >
            <Trash2 className="w-4 h-4" />
            {t('Delete Account Permanently', 'Удалить аккаунт навсегда')}
          </button>
        </section>
      </div>

      {/* Floating Scroll to Top Arrow */}
      <ScrollToTopButton containerRef={containerRef} />

      {/* Delete Confirmation Modal */}
      {showDeleteModal && (
        <div className="fixed inset-0 z-50 bg-cat-crust/80 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="bg-cat-mantle border border-cat-red/40 rounded-3xl p-6 max-w-md w-full shadow-2xl">
            <div className="flex items-center gap-3 text-cat-red mb-3">
              <AlertTriangle className="w-6 h-6 flex-shrink-0" />
              <h3 className="font-bold text-lg">{t('Delete Account?', 'Удаление аккаунта')}</h3>
            </div>
            <p className="text-xs text-cat-subtext0 leading-relaxed mb-4">
              {t(
                'Are you sure? All your playlists, liked songs, and exclusive audio files on the server will be permanently deleted. Enter your password to confirm:',
                'Вы уверены? Все ваши плейлисты, лайки и эксклюзивные аудиофайлы на сервере будут безвозвратно удалены. Введите пароль для подтверждения:'
              )}
            </p>
            {deleteError && <p className="text-xs text-cat-red mb-2">{deleteError}</p>}
            <input
              type="password"
              placeholder={t('Your current password', 'Ваш текущий пароль')}
              value={deletePassword}
              onChange={(e) => setDeletePassword(e.target.value)}
              className="w-full bg-cat-surface0 border border-cat-surface1/50 rounded-2xl px-4 py-2.5 text-sm text-cat-text mb-4 focus:outline-none focus:border-cat-red"
            />
            <div className="flex gap-2">
              <button
                onClick={() => setShowDeleteModal(false)}
                className="flex-1 py-2.5 rounded-2xl bg-cat-surface0 text-cat-text text-xs font-semibold hover:bg-cat-surface1"
              >
                {t('Cancel', 'Отмена')}
              </button>
              <button
                onClick={handleDeleteAccount}
                disabled={deleting || !deletePassword}
                className="flex-1 py-2.5 rounded-2xl bg-cat-red text-cat-base text-xs font-bold hover:opacity-90 disabled:opacity-40"
              >
                {deleting ? t('Deleting...', 'Удаление...') : t('Delete', 'Удалить')}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
