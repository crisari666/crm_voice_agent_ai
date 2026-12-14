const GREETING_MARKER = 'SALUDO_INICIAL:';

export type ExtractedLeadVoiceGreeting = {
  /** Spoken greeting built by customers-ms (brand = CRM "Título de la marca"), if present. */
  readonly greeting: string | null;
  /** Prompt without the marker line, so the LLM never sees it. */
  readonly prompt: string;
};

/** Splits the `SALUDO_INICIAL:` first line off a lead voice prompt. */
export function extractLeadVoiceGreeting(rawPrompt: string): ExtractedLeadVoiceGreeting {
  const lines = rawPrompt.split('\n');
  const markerIndex = lines.findIndex((line) => line.trimStart().startsWith(GREETING_MARKER));
  if (markerIndex === -1) {
    return { greeting: null, prompt: rawPrompt.trim() };
  }
  const greeting = lines[markerIndex].trimStart().slice(GREETING_MARKER.length).trim();
  const prompt = lines.filter((_, index) => index !== markerIndex).join('\n').trim();
  return { greeting: greeting.length > 0 ? greeting : null, prompt };
}
