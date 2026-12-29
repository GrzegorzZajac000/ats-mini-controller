'use client';

// App code (not a port).
import { IQFILE_ACCEPT } from '@/sdr/sources/file/iqFileCapabilities.js';

/**
 * The hidden file input behind every "Open an IQ file" button: no
 * permission prompt, every browser, Android included, nothing stored (no
 * handle, no recent list). `multiple`, because a SigMF recording is two
 * files (.sigmf-meta and .sigmf-data) chosen together. Not a tab stop and
 * not in the accessibility tree: the button that clicks it is the control.
 * The value is cleared after each pick, so the same file can be chosen
 * twice in a row. A picker closed without a choice fires no `change`:
 * nothing happens, quietly.
 */
export default function IqFileInput({ ref, onFiles, testId = 'sdr-iq-input' }) {
  return (
    <input
      ref={ref}
      type="file"
      accept={IQFILE_ACCEPT}
      multiple
      hidden
      tabIndex={-1}
      aria-hidden="true"
      data-testid={testId}
      onChange={event => {
        const files = [...(event.target.files ?? [])];
        event.target.value = '';
        if (files.length > 0) onFiles(files);
      }}
    />
  );
}
