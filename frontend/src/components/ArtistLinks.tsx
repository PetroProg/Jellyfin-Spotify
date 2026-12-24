import React, { useMemo } from 'react';
import { splitArtistNames } from '../utils/artistParser';
import { useNavigationStore } from '../store/navigationStore';

interface ArtistLinksProps {
  artist: string;
  className?: string;
  linkClassName?: string;
  stopPropagation?: boolean;
  onNavigate?: () => void;
}

export const ArtistLinks: React.FC<ArtistLinksProps> = React.memo(({
  artist,
  className = '',
  linkClassName = '',
  stopPropagation = true,
  onNavigate,
}) => {
  const openArtist = useNavigationStore((s) => s.openArtist);
  const artists = useMemo(() => splitArtistNames(artist), [artist]);

  if (artists.length === 0) {
    return null;
  }

  const handleClick = (e: React.MouseEvent | React.KeyboardEvent, name: string) => {
    if (stopPropagation) {
      e.stopPropagation();
    }
    onNavigate?.();
    openArtist(name);
  };

  return (
    <span className={className}>
      {artists.map((name, idx) => (
        <React.Fragment key={`${name}-${idx}`}>
          {idx > 0 && <span className="opacity-75">, </span>}
          <span
            role="button"
            tabIndex={0}
            onClick={(e) => handleClick(e, name)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' || e.key === ' ') {
                e.preventDefault();
                handleClick(e, name);
              }
            }}
            className={`hover:underline hover:text-cat-text transition-colors cursor-pointer ${linkClassName}`}
          >
            {name}
          </span>
        </React.Fragment>
      ))}
    </span>
  );
});
