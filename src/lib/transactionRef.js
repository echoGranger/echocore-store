/**
 * Clean a wallet transaction number the way customers paste it:
 * Arabic-Indic / Persian digits → 0-9, no spaces, no '#', no stray punctuation
 * at either end. Mirrors normalizeTransactionRef in supabase/functions/sam-api.
 */
export function normalizeTransactionRef(value) {
  return String(value ?? '')
    .replace(/[٠-٩]/g, (d) => String(d.charCodeAt(0) - 0x0660))
    .replace(/[۰-۹]/g, (d) => String(d.charCodeAt(0) - 0x06F0))
    .replace(/[\s‎‏‪-‮#]+/g, '')
    .replace(/^[^0-9A-Za-z]+|[^0-9A-Za-z]+$/g, '');
}
