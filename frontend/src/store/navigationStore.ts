import { create } from 'zustand';
import { usePlayerStore } from './playerStore';

interface NavigationState {
  _openArtistHandler: ((artistName: string) => void) | null;
  registerOpenArtistHandler: (handler: (artistName: string) => void) => void;
  openArtist: (artistName: string) => void;
}

export const useNavigationStore = create<NavigationState>((set, get) => ({
  _openArtistHandler: null,
  registerOpenArtistHandler: (handler) => set({ _openArtistHandler: handler }),
  openArtist: (artistName: string) => {
    const clean = String(artistName || '').trim();
    if (!clean) return;

    // Close overlays cleanly before navigating
    const player = usePlayerStore.getState();
    if (player.isQueueOpen) {
      player.setQueueOpen(false);
    }

    const handler = get()._openArtistHandler;
    if (handler) {
      handler(clean);
    }
  },
}));
