/**
 * Zero-network, deterministic summary fallback for the app-only build.
 *
 * This deliberately does not claim to be an LLM: it turns the supplied public
 * headlines into a compact, readable digest without uploading them anywhere
 * or downloading a model. Keeping it pure also makes it usable offline once
 * the PWA shell is installed.
 */
function sentence(text: string): string {
  const cleaned = text.replace(/\s+/g, ' ').trim().replace(/[.!?…]+$/, '');
  if (!cleaned) return '';
  return cleaned.length > 180 ? `${cleaned.slice(0, 177).trimEnd()}…` : cleaned;
}

export function summarizePublicHeadlines(headlines: string[]): string | null {
  const unique = [...new Set(headlines.map(sentence).filter(Boolean))].slice(0, 3);
  if (unique.length < 2) return null;

  const lead = unique[0]!;
  const supporting = unique.slice(1);
  return supporting.length === 1
    ? `${lead}. Also tracking: ${supporting[0]}.`
    : `${lead}. Also tracking: ${supporting[0]}; ${supporting[1]}.`;
}
