/**
 * Wake-word detection and command extraction for "BMO" / "Bimo" / custom aliases.
 */

export interface WakeWordMatch {
  matched: boolean;
  wakeWord: string | null;
  /** Remaining spoken command after stripping greeting + wake word */
  command: string;
}

function normalizeText(input: string): string {
  return input
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^\p{L}\p{N}\s]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

const DEFAULT_ALIASES = ['bmo', 'bimo', 'beemo', 'vimo', 'primo bmo', 'bemo'];

const GREETING_PREFIXES = ['oi', 'ola', 'ei', 'hey', 'fala', 'eae', 'e ai', 'ok', 'alô', 'alo'];

/**
 * Checks whether a transcript addresses BMO by name and extracts the command portion.
 */
export function matchWakeWord(rawTranscript: string, configuredWords: string[]): WakeWordMatch {
  const cleaned = rawTranscript.trim();
  if (!cleaned) {
    return { matched: false, wakeWord: null, command: '' };
  }

  const normalized = normalizeText(cleaned);
  const aliases = Array.from(
    new Set(
      [...configuredWords, ...DEFAULT_ALIASES]
        .map(normalizeText)
        .filter((w) => w.length >= 2)
    )
  ).sort((a, b) => b.length - a.length);

  for (const alias of aliases) {
    const escaped = alias.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    // Match optional greeting before the wake word, or wake word anywhere as whole token
    const regex = new RegExp(`(?:^|\\s)(?:(?:${GREETING_PREFIXES.join('|')})\\s+)?(${escaped})(?:\\s+|$)`, 'i');
    const match = normalized.match(regex);
    if (match && match.index !== undefined) {
      const afterIndex = match.index + match[0].length;
      const normalizedTail = normalized.slice(afterIndex).trim();
      // Preserve punctuation/casing from original text when possible by counting words
      const rawWords = cleaned.split(/\s+/);
      const tailWordsCount = normalizedTail ? normalizedTail.split(/\s+/).length : 0;
      const command = tailWordsCount > 0 ? rawWords.slice(-tailWordsCount).join(' ') : '';
      return {
        matched: true,
        wakeWord: alias,
        command,
      };
    }
  }

  return { matched: false, wakeWord: null, command: cleaned };
}
