// Copies `text` and says so in a toast ("Password copied", role=status).
// A failure is a warning, said politely: the text is right there to select.
export async function copyText(text, { showToast, done, failed }) {
  try {
    await navigator.clipboard.writeText(text);
    showToast(done, 'success', 6000);
    return true;
  } catch {
    showToast(failed, 'warning', 6000, null, { live: 'polite' });
    return false;
  }
}
