/** Fields the content script stamps on every state it publishes. */
export interface Versioned {
  session: string;
  generation: number;
  revision: number;
}

/**
 * Whether the popup should replace what it shows with `incoming`. Replies can cross
 * (a slow reply from before a navigation, or an older request answered late), so each
 * state carries the content script's session, navigation generation and revision, and
 * anything older than what is already shown is ignored.
 */
export function shouldAccept(shown: Versioned | null, incoming: Versioned): boolean {
  if (!shown || shown.session !== incoming.session) return true;
  if (incoming.generation !== shown.generation) return incoming.generation > shown.generation;
  return incoming.revision > shown.revision;
}
