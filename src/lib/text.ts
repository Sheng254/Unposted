/**
 * Replaces em and en dashes used as punctuation with plain punctuation, so AI-written text
 * reads like a person wrote it. Number ranges ("2019–2022") become a hyphen.
 */
export function plainDashes(text: string): string {
  return text
    .replace(/(\d)\s*[–—]\s*(\d)/g, '$1-$2')
    .replace(/\s*[—–]\s*/g, ', ')
    .replace(/[‐‑‒]/g, '-')
    .replace(/,\s*([.,;:!?])/g, '$1')
    .replace(/\s{2,}/g, ' ');
}
