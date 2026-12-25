/**
 * Copy a text and say whether that worked. The Clipboard API is missing on
 * plain HTTP addresses other than localhost; the old command still works there.
 */
export async function copyText(text) {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch { /* not there, or refused */ }
  const opener = document.activeElement;
  const area = document.createElement('textarea');
  area.value = text;
  area.setAttribute('readonly', '');
  area.style.cssText = 'position:fixed;top:0;opacity:0';
  document.body.append(area);
  try {
    area.select();
    return document.execCommand('copy');
  } catch {
    return false;
  } finally {
    area.remove();
    opener?.focus?.({ preventScroll: true });
  }
}
