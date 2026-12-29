'use client';

import { Search } from 'lucide-react';
import eventBus from '@/class/EventBus';
import Button from '@/ui/Button/Button';

/** Opens the ⌘K search palette (a way on from a page that is not there). */
export default function SearchSiteButton({ label }) {
  return <Button variant="ghost" icon={Search} aria-haspopup="dialog" onClick={() => eventBus.emit('search:open')}>{label}</Button>;
}
