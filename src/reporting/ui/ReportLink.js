'use client';

import eventBus from '@/class/EventBus';

/**
 * "Report a problem" as a button that looks like its neighbours (a footer
 * link): opens the report dialog (ReportRoot listens). There on every page,
 * with or without a measurement ID, because a report needs no consent.
 */
export default function ReportLink({ label, source = 'footer', className }) {
  return (
    <button type="button" className={className} aria-haspopup="dialog" onClick={() => eventBus.emit('report:open', { source })}>
      {label}
    </button>
  );
}
