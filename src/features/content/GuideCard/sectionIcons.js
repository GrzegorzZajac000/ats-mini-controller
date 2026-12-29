import {
  AudioWaveform, BookOpen, Camera, CircuitBoard, Gauge, Library, Palette, Plug, Radio, RadioReceiver, Search, ShoppingBag, Bookmark, Waves,
} from 'lucide-react';

// One icon per guide section (the cards and the "More
// topics" rows carry their section's icon).
export const SECTION_ICONS = {
  connection: Plug,
  tuning: Radio,
  signal: AudioWaveform,
  finding: Search,
  memory: Bookmark,
  display: Palette,
  capture: Camera,
  advanced: Gauge,
  'sdr-start': RadioReceiver,
  'sdr-use': Waves,
  buying: ShoppingBag,
  firmware: CircuitBoard,
  reference: Library,
};

export const sectionIcon = id => SECTION_ICONS[id] ?? BookOpen;
export { BookOpen as DefaultSectionIcon };
