import React from 'react';
import { Home, Search, Heart, Settings, Plus, Music2, Trash2 } from 'lucide-react';
import { Playlist } from '../types';
import { useI18nStore } from '../store/i18nStore';
import { useThemeStore } from '../store/themeStore';

interface SidebarProps {
  currentTab: string;
  setCurrentTab: (tab: string) => void;
  playlists: Playlist[];
  selectedPlaylistId: number | null;
  onSelectPlaylist: (id: number) => void;
  onCreatePlaylist: () => void;
  trashCount?: number;
  onOpenTrash?: () => void;
}

export const Sidebar: React.FC<SidebarProps> = React.memo(({
  currentTab,
  setCurrentTab,
  playlists,
  selectedPlaylistId,
  onSelectPlaylist,
  onCreatePlaylist,
  trashCount = 0,
  onOpenTrash,
}) => {
  const t = useI18nStore((s) => s.t);
  const td = useI18nStore((s) => s.td);
  const isGlass = useThemeStore((s) => s.theme === 'liquid-glass');

  const navItemClass = (active: boolean) =>
    isGlass
      ? `flex items-center gap-3 px-3.5 py-2.5 rounded-full font-medium text-sm transition-all ${
          active
            ? 'lg-pill-active font-semibold'
            : 'text-white/75 hover:text-white hover:bg-white/[0.08] border border-transparent'
        }`
      : `flex items-center gap-3 px-3 py-2.5 rounded-xl font-medium text-sm transition-all ${
          active
            ? 'bg-cat-surface0 text-cat-mauve font-semibold'
            : 'text-cat-subtext0 hover:text-cat-text hover:bg-cat-surface0/50'
        }`;

  return (
    <aside
      className={`hidden md:flex flex-col w-64 p-4 select-none transition-all duration-300 ${
        isGlass
          ? 'lg-panel rounded-[28px] m-3 mr-1'
          : 'bg-cat-mantle border-r border-cat-surface0/30'
      }`}
    >
      {/* Brand Header */}
      <div className="flex items-center gap-3 px-2 mb-6 cursor-pointer" onClick={() => setCurrentTab('home')}>
        <img src="/favicon.svg" alt="Jellyfy" className={`w-9 h-9 rounded-full ${isGlass ? 'ring-1 ring-white/25 shadow-lg' : 'shadow-md'}`} />
        <div>
          <h1 className="font-bold text-lg text-cat-text tracking-wide leading-tight">Jellyfy</h1>
          <span className="text-xs text-cat-subtext0">
            {isGlass ? 'Liquid Glass' : 'Catppuccin Edition'}
          </span>
        </div>
      </div>

      {/* Main Navigation */}
      <nav className="flex flex-col gap-1 mb-6">
        <button
          onClick={() => { setCurrentTab('home'); }}
          className={navItemClass(currentTab === 'home' && selectedPlaylistId === null)}
        >
          <Home className={`w-5 h-5 ${isGlass && currentTab === 'home' && selectedPlaylistId === null ? 'text-cat-mauve' : ''}`} />
          {t('Home', 'Главная')}
        </button>

        <button
          onClick={() => { setCurrentTab('search'); }}
          className={navItemClass(currentTab === 'search')}
        >
          <Search className={`w-5 h-5 ${isGlass && currentTab === 'search' ? 'text-cat-mauve' : ''}`} />
          {t('Search & Import', 'Поиск & Импорт')}
        </button>

        <button
          onClick={() => { setCurrentTab('liked'); }}
          className={navItemClass(currentTab === 'liked')}
        >
          <Heart className={`w-5 h-5 ${isGlass ? 'text-cat-red fill-current' : ''}`} />
          {t('Liked Songs', 'Любимые треки')}
        </button>

        <button
          onClick={() => { setCurrentTab('settings'); }}
          className={navItemClass(currentTab === 'settings')}
        >
          <Settings className={`w-5 h-5 ${isGlass && currentTab === 'settings' ? 'text-cat-mauve' : ''}`} />
          {t('Settings', 'Настройки')}
        </button>
      </nav>

      {/* Playlists Header */}
      <div className="flex items-center justify-between px-3 mb-2 text-[11px] font-semibold text-cat-subtext0 uppercase tracking-wider">
        <span>{t('Playlists', 'Плейлисты')}</span>
        <button
          onClick={onCreatePlaylist}
          title={t('Create playlist', 'Создать плейлист')}
          className={`p-1 transition-colors ${
            isGlass
              ? 'rounded-full hover:bg-white/15 text-white/70 hover:text-white'
              : 'rounded-lg hover:bg-cat-surface0 text-cat-subtext0 hover:text-cat-mauve'
          }`}
        >
          <Plus className="w-4 h-4" />
        </button>
      </div>

      {/* Playlist Scroll List */}
      <div className="flex-1 overflow-y-auto space-y-1 pr-1 custom-scrollbar">
        {playlists.map((p) => {
          const isSelected = selectedPlaylistId === p.id && currentTab === 'playlist';
          return (
            <button
              key={p.id}
              onClick={() => onSelectPlaylist(p.id)}
              className={`w-full flex items-center gap-3 px-3 py-2 text-sm transition-all text-left truncate ${
                isGlass
                  ? `rounded-2xl ${
                      isSelected
                        ? 'lg-pill-active font-medium'
                        : 'text-white/75 hover:text-white hover:bg-white/[0.08] border border-transparent'
                    }`
                  : `rounded-xl ${
                      isSelected
                        ? 'bg-cat-surface0 text-cat-mauve font-medium'
                        : 'text-cat-subtext0 hover:text-cat-text hover:bg-cat-surface0/40'
                    }`
              }`}
            >
              <div
                className={`w-7 h-7 flex-shrink-0 flex items-center justify-center text-cat-subtext0 text-xs overflow-hidden ${
                  isGlass
                    ? 'rounded-full bg-white/10 ring-1 ring-white/15'
                    : 'rounded-lg bg-cat-surface0'
                }`}
              >
                {p.cover_url ? (
                  <img src={p.cover_url} alt="" loading="lazy" decoding="async" className="w-full h-full object-cover" />
                ) : (
                  <Music2 className="w-3.5 h-3.5" />
                )}
              </div>
              <span className="truncate">{td(p.name)}</span>
            </button>
          );
        })}
      </div>

      {/* Playlist Trash Shortcut */}
      {onOpenTrash && (
        <div className={`pt-3 mt-2 border-t ${isGlass ? 'border-white/12' : 'border-cat-surface0/50'}`}>
          <button
            onClick={onOpenTrash}
            className={`w-full flex items-center justify-between gap-2 px-3 py-2 text-xs font-semibold transition-all cursor-pointer ${
              isGlass
                ? 'rounded-full text-white/70 hover:text-white hover:bg-white/[0.08]'
                : 'rounded-xl text-cat-subtext0 hover:text-cat-text hover:bg-cat-surface0/50'
            }`}
            title={t('Deleted playlists (kept for 7 days)', 'Удалённые плейлисты (хранятся 7 дней)')}
          >
            <span className="flex items-center gap-2.5">
              <Trash2 className={`w-4 h-4 ${trashCount > 0 ? 'text-cat-peach' : ''}`} />
              <span>{t('Trash', 'Корзина')}</span>
            </span>
            {trashCount > 0 && (
              <span className="px-1.5 py-0.5 rounded-full bg-cat-peach/20 text-cat-peach text-[10px] font-bold">
                {trashCount}
              </span>
            )}
          </button>
        </div>
      )}
    </aside>
  );
});
