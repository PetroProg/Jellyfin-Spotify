import React from 'react';
import { Play, MoreHorizontal, Music2, Heart, Loader2 } from 'lucide-react';
import { Track } from '../types';
import { usePlayerStore, hasLikedTrackId } from '../store/playerStore';
import { useI18nStore } from '../store/i18nStore';
import { useThemeStore } from '../store/themeStore';
import { ArtistLinks } from './ArtistLinks';

interface TrackRowProps {
  track: Track;
  index: number;
  playlistName?: string;
  isLikedOverride?: boolean;
  showDateInline?: boolean;
  onPlay: ((track: Track, index: number) => void) | (() => void);
  onOpenMenu: (e: React.MouseEvent, track: Track) => void;
  onOpenPlaylists?: (track: Track) => void;
}

const formatDuration = (ms: number) => {
  const totalSecs = Math.floor(ms / 1000);
  const mins = Math.floor(totalSecs / 60);
  const secs = totalSecs % 60;
  return `${mins}:${secs < 10 ? '0' : ''}${secs}`;
};

const formatDate = (dateStr: string | undefined, lang: string) => {
  if (!dateStr) return '-';
  try {
    const d = new Date(dateStr.includes('T') ? dateStr : `${dateStr.replace(' ', 'T')}Z`);
    if (isNaN(d.getTime())) return '-';
    return d.toLocaleDateString(lang === 'en' ? 'en-US' : 'ru-RU', { day: 'numeric', month: 'short', year: 'numeric' });
  } catch {
    return '-';
  }
};

export const TrackRow: React.FC<TrackRowProps> = React.memo(({
  track,
  index,
  isLikedOverride,
  showDateInline = false,
  onPlay,
  onOpenMenu,
  onOpenPlaylists,
}) => {
  const isCurrent = usePlayerStore((s) => s.currentTrack?.id === track.id);
  const isCurrentPlaying = usePlayerStore((s) => s.currentTrack?.id === track.id && s.isPlaying);
  const isLiked = usePlayerStore((s) =>
    isLikedOverride !== undefined ? isLikedOverride : hasLikedTrackId(s.likedTrackIds, track.id)
  );
  const lang = useI18nStore((s) => s.lang);
  const t = useI18nStore((s) => s.t);
  const isGlass = useThemeStore((s) => s.theme === 'liquid-glass');

  const displayAlbum = track.album || '-';
  const formattedDate = formatDate(track.added_at, lang);

  return (
    <div
      onClick={() => (onPlay as (track: Track, index: number) => void)(track, index)}
      className={`track-row-cv group flex items-center justify-between px-3 py-2.5 rounded-2xl cursor-pointer transition-colors ${
        isGlass
          ? isCurrent
            ? 'bg-white/[0.15] border border-white/[0.20] shadow-[inset_0_1px_0_rgba(255,255,255,0.22)] text-cat-mauve'
            : 'border border-transparent hover:bg-white/[0.08] text-cat-text'
          : isCurrent
            ? 'bg-cat-surface0/90 text-cat-mauve'
            : 'hover:bg-cat-surface0/50 text-cat-text'
      }`}
    >
      {/* Col 1: Index / Play Icon & Cover & Title (+ mobile artist) */}
      <div className="flex items-center gap-3 min-w-0 flex-1 md:w-2/5 md:flex-initial pr-2">
        <div className="w-6 text-center text-xs font-mono text-cat-subtext0 flex-shrink-0">
          {isCurrentPlaying ? (
            <div className="flex items-center justify-center gap-0.5 h-3">
              <span className="w-0.5 h-full bg-cat-mauve animate-pulse" />
              <span className="w-0.5 h-2 bg-cat-mauve animate-pulse" />
              <span className="w-0.5 h-3 bg-cat-mauve animate-pulse" />
            </div>
          ) : (
            <span className="group-hover:hidden">{index + 1}</span>
          )}
          <Play className="w-3.5 h-3.5 fill-current hidden group-hover:block mx-auto text-cat-text" />
        </div>

        <div className="w-10 h-10 rounded-xl bg-cat-mantle overflow-hidden flex-shrink-0 flex items-center justify-center border border-cat-surface1/20">
          {track.cover_url ? (
            <img
              src={track.cover_url}
              alt=""
              loading="lazy"
              decoding="async"
              className="w-full h-full object-cover"
            />
          ) : (
            <Music2 className="w-4 h-4 text-cat-subtext0" />
          )}
        </div>

        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-1.5 min-w-0">
            <h4 className={`text-sm font-medium truncate ${isCurrent ? 'text-cat-mauve font-semibold' : 'text-cat-text'}`}>
              {track.title}
            </h4>
            {(track.is_downloaded === 0 || track.is_downloaded === false) && (
              <span
                title={t('Downloading in background (playable)', 'Скачивается в фоне (можно включать)')}
                className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-md bg-cat-mauve/15 text-cat-mauve text-[10px] font-medium flex-shrink-0"
              >
                <Loader2 className="w-2.5 h-2.5 animate-spin" />
              </span>
            )}
          </div>
          <div className="flex items-center gap-1.5 text-xs text-cat-subtext0 mt-0.5 md:hidden min-w-0">
            <span className="truncate min-w-0">
              <ArtistLinks artist={track.artist} stopPropagation />
            </span>
            {showDateInline && formattedDate !== '-' && (
              <span className="text-[11px] text-cat-subtext0/75 shrink-0 whitespace-nowrap">
                · {formattedDate}
              </span>
            )}
          </div>
        </div>
      </div>

      {/* Col 2: Artist (desktop md+) */}
      <div className="hidden md:block w-1/5 text-xs text-cat-subtext0 truncate pr-3 transition-colors">
        <ArtistLinks artist={track.artist} stopPropagation />
      </div>

      {/* Col 3: Album (desktop lg+) */}
      <div className="hidden lg:block w-1/5 text-xs text-cat-subtext0 truncate pr-3">
        {displayAlbum}
      </div>

      {/* Col 4: Date Added (desktop xl+) */}
      <div
        className={`hidden xl:block w-28 text-xs truncate pr-3 font-sans ${
          showDateInline ? 'text-cat-subtext1 font-medium' : 'text-cat-subtext0/80'
        }`}
      >
        {formattedDate}
      </div>

      {/* Col 5: Duration & Heart & 3-Dots Menu */}
      <div className="flex items-center gap-2 sm:gap-3 flex-shrink-0">
        {showDateInline && formattedDate !== '-' && (
          <span className="hidden md:inline xl:hidden text-[11px] text-cat-subtext0/80 whitespace-nowrap mr-0.5">
            {formattedDate}
          </span>
        )}
        <button
          onClick={(e) => {
            e.stopPropagation();
            onOpenPlaylists?.(track);
          }}
          title={t('Liked Songs & Playlists', 'Любимые и плейлисты')}
          className={`p-1.5 rounded-lg transition-all cursor-pointer active:scale-95 ${
            isLiked
              ? 'text-cat-red hover:opacity-80 opacity-100'
              : 'text-cat-subtext0/60 hover:text-cat-red opacity-40 sm:opacity-0 sm:group-hover:opacity-100 hover:bg-cat-surface1/40'
          }`}
        >
          <Heart className={`w-4 h-4 ${isLiked ? 'fill-current' : ''}`} />
        </button>

        <span className="text-xs font-mono text-cat-subtext0">
          {formatDuration(track.duration_ms)}
        </span>
        <button
          onClick={(e) => {
            e.stopPropagation();
            onOpenMenu(e, track);
          }}
          className="p-1.5 rounded-lg text-cat-subtext0 hover:text-cat-text hover:bg-cat-surface1/40 transition-colors"
        >
          <MoreHorizontal className="w-4 h-4" />
        </button>
      </div>
    </div>
  );
});
