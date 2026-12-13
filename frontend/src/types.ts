export interface User {
  id: number;
  username: string;
  display_name: string;
  is_admin?: boolean;
  created_at?: string;
  settings?: Record<string, string>;
}

export interface Track {
  id: number;
  title: string;
  artist: string;
  album?: string;
  duration_ms: number;
  cover_url?: string;
  added_at?: string;
  position?: number;
  spotify_id?: string;
  bitrate?: number | null;
  streamUrl?: string;
  isPreview?: boolean;
  isExternal?: boolean;
  is_downloaded?: boolean | number;
}

export interface Playlist {
  id: number;
  name: string;
  description?: string;
  cover_url?: string;
  track_count?: number;
  created_at: string;
  is_daily_mix?: number;
  daily_mix_category?: string;
  daily_mix_number?: number;
  daily_mix_date?: string;
  category_title?: string;
  category_badge?: string;
  accent_color?: string;
  seed_artists?: string[];
  activeJob?: DownloadJob | null;
  version?: string;
}

export interface TrashedPlaylist {
  id: number;
  name: string;
  description?: string;
  cover_url?: string;
  track_count: number;
  created_at: string;
  deleted_at: string;
  expires_at: string;
  days_left: number;
  hours_left: number;
}

export interface DownloadJob {
  id: string;
  playlist_id: number;
  playlist_name: string;
  total_tracks: number;
  downloaded_tracks: number;
  current_track?: string;
  status: 'pending' | 'downloading' | 'completed' | 'failed';
  error?: string;
  created_at: string;
}

export interface BlacklistItem {
  id: number;
  title: string;
  artist: string;
  created_at: string;
}

export type RepeatMode = 'off' | 'all' | 'one';

export interface SpotifySearchResult {
  id: string;
  title: string;
  artist: string;
  album: string;
  duration_ms: number;
  cover_url: string;
  is_downloaded: boolean;
  local_track_id: number | null;
  local_track?: Track | null;
}

export interface ArtistCatalogTrack extends SpotifySearchResult {
  track_position?: number;
  disk_number?: number;
}

export interface ArtistProfile {
  name: string;
  queryName: string;
  cover_url: string | null;
  genres: string[];
  category: string | null;
  deezer_id: number | null;
  spotify_id: string | null;
  nb_fan: number | null;
  localTrackCount: number;
  catalogTrackCount: number;
  albumCount: number;
}

export interface ArtistAlbum {
  id: string;
  source: 'deezer' | 'spotify' | 'itunes';
  title: string;
  cover_url: string;
  release_date: string;
  record_type: 'album' | 'ep' | 'single' | 'compilation';
  nb_tracks: number | null;
}

export interface RelatedArtist {
  name: string;
  deezer_id?: number | null;
  cover_url?: string | null;
}

export interface ArtistPageData {
  artist: ArtistProfile;
  localTracks: Track[];
  popularTracks: ArtistCatalogTrack[];
  hasMorePopular: boolean;
  popularTotal: number;
  albums: ArtistAlbum[];
  relatedArtists: RelatedArtist[];
}

export interface ArtistPopularPageResponse {
  tracks: ArtistCatalogTrack[];
  hasMore: boolean;
  total: number;
  nextOffset: number;
}

export interface ArtistAlbumTracksResponse {
  album: {
    id: string;
    source: 'deezer' | 'spotify' | 'itunes';
    title: string;
    artist: string;
    cover_url: string;
    release_date: string;
    record_type?: string;
  };
  tracks: ArtistCatalogTrack[];
}
