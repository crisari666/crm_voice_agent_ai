/** Mulaw silence byte used to keep the Deepgram socket alive without caller audio. */
export const MULAW_SILENCE_BYTE = 0xff;

/** Unmute if AgentAudioDone never arrives after the last outbound agent chunk. */
export const LEAD_VOICE_AGENT_SPEAKING_FALLBACK_MS = 8_000;

export type LeadVoiceBargeInInput = {
  readonly leadVoice?: boolean;
  readonly agentSpeaking?: boolean;
};

/** Lead-voice calls finish the current agent utterance instead of barge-in. */
export function shouldSuppressLeadVoiceBargeIn(leadVoice?: boolean): boolean {
  return leadVoice === true;
}

/** While the lead-voice agent is speaking, replace inbound audio with silence. */
export function shouldReplaceLeadVoiceInboundWithSilence(
  input: LeadVoiceBargeInInput,
): boolean {
  return shouldSuppressLeadVoiceBargeIn(input.leadVoice) && input.agentSpeaking === true;
}

/** Recruiting still clears Twilio playback; lead-voice does not. */
export function shouldClearTwilioOnUserStartedSpeaking(leadVoice?: boolean): boolean {
  return !shouldSuppressLeadVoiceBargeIn(leadVoice);
}

/** Builds a mulaw silence chunk of the same size as the inbound Twilio frame. */
export function createMulawSilenceChunk(byteLength: number): Buffer {
  return Buffer.alloc(byteLength, MULAW_SILENCE_BYTE);
}
