import React from 'react';
import { Calendar, ArrowDown, ArrowUp, ListOrdered } from 'lucide-react';
import { useI18nStore } from '../store/i18nStore';
import { useThemeStore } from '../store/themeStore';
import { DateSortMode, SortField, getDateSortMode } from '../utils/playlistSort';

interface PlaylistDateSortBarProps {
  sortField: SortField;
  sortAsc: boolean;
  showDefaultOption?: boolean;
  onSelectDateMode: (mode: DateSortMode) => void;
}

export const PlaylistDateSortBar: React.FC<PlaylistDateSortBarProps> = ({
  sortField,
  sortAsc,
  showDefaultOption = true,
  onSelectDateMode,
}) => {
  const t = useI18nStore((s) => s.t);
  const isGlass = useThemeStore((s) => s.theme === 'liquid-glass');

  const activeMode = getDateSortMode(sortField, sortAsc);

  const options: Array<{
    id: DateSortMode;
    shortLabel: string;
    fullLabel: string;
    title: string;
    icon: React.ReactNode;
  }> = [
    ...(showDefaultOption
      ? [
          {
            id: 'default' as DateSortMode,
            shortLabel: t('Order', 'Порядок'),
            fullLabel: t('Default', 'По умолчанию'),
            title: t('Original playlist order', 'Исходный порядок плейлиста'),
            icon: <ListOrdered className="w-3.5 h-3.5 shrink-0" />,
          },
        ]
      : []),
    {
      id: 'newest',
      shortLabel: t('Newest', 'Новые'),
      fullLabel: t('Newest first', 'Сначала новые'),
      title: t('Recently added first', 'Сначала недавно добавленные'),
      icon: <ArrowDown className="w-3.5 h-3.5 shrink-0" />,
    },
    {
      id: 'oldest',
      shortLabel: t('Oldest', 'Старые'),
      fullLabel: t('Oldest first', 'Сначала старые'),
      title: t('Earliest added first', 'Сначала давно добавленные'),
      icon: <ArrowUp className="w-3.5 h-3.5 shrink-0" />,
    },
  ];

  return (
    <div className="flex items-center justify-between sm:justify-start gap-2 sm:gap-3 mb-3 w-full max-w-full">
      <div className="flex items-center gap-1.5 text-xs font-semibold text-cat-subtext0 shrink-0">
        <Calendar className="w-3.5 h-3.5 text-cat-mauve shrink-0" />
        <span className="hidden sm:inline">{t('Date added:', 'Дата добавления:')}</span>
      </div>

      <div
        role="group"
        aria-label={t('Sort by date added', 'Сортировка по дате добавления')}
        className={`inline-flex items-center p-0.5 rounded-xl border min-w-0 ${
          isGlass
            ? 'bg-white/[0.08] border-white/[0.15]'
            : 'bg-cat-surface0/80 border-cat-surface1/40'
        }`}
      >
        {options.map((opt) => {
          const selected = activeMode === opt.id;
          return (
            <button
              key={opt.id}
              type="button"
              onClick={() => onSelectDateMode(opt.id)}
              title={opt.title}
              aria-pressed={selected}
              className={`inline-flex items-center gap-1 px-2.5 sm:px-3 py-1.5 rounded-[10px] text-[11px] sm:text-xs font-semibold transition-all cursor-pointer whitespace-nowrap active:scale-95 ${
                selected
                  ? isGlass
                    ? 'bg-white/[0.22] text-white shadow-sm border border-white/[0.24]'
                    : 'bg-cat-mauve text-cat-base shadow-sm'
                  : 'text-cat-subtext0 hover:text-cat-text border border-transparent'
              }`}
            >
              {opt.icon}
              <span className="sm:hidden">{opt.shortLabel}</span>
              <span className="hidden sm:inline">{opt.fullLabel}</span>
            </button>
          );
        })}
      </div>
    </div>
  );
};
