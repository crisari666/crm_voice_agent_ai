/** Spoken while continueOnWhatsapp sends the welcome template. */
export const LEAD_VOICE_WHATSAPP_HOLD_MESSAGE =
  'Dame un momento mientras te la envío inmediatamente.';

/** Twilio mark name echoed after farewell playback finishes. */
export const LEAD_VOICE_FAREWELL_MARK_NAME = 'farewell-done';

/** Hang up if Twilio never echoes the farewell mark. */
export const LEAD_VOICE_FAREWELL_MARK_TIMEOUT_MS = 8_000;

type TwilioMarkPayload = {
  readonly event?: string;
  readonly name?: string;
  readonly mark?: { readonly name?: string };
};

/** Hold / filler lines must never count as the closing farewell. */
export function isLeadVoiceHoldText(text: string | undefined): boolean {
  const normalized = (text ?? '').toLowerCase();
  return (
    normalized.includes('dame un momento') ||
    normalized.includes('mientras te la envío') ||
    normalized.includes('mientras te la envio')
  );
}

/** Lead-voice hangup waits for a real time-of-day farewell, not WhatsApp filler. */
export function isLeadVoiceFarewellText(text: string | undefined): boolean {
  if (isLeadVoiceHoldText(text)) {
    return false;
  }
  const normalized = (text ?? '').toLowerCase();
  return (
    normalized.includes('buenas noches') ||
    normalized.includes('buena tarde') ||
    normalized.includes('buen día') ||
    normalized.includes('buen dia') ||
    normalized.includes('que tengas') ||
    normalized.includes('adiós') ||
    normalized.includes('adios') ||
    normalized.includes('hasta luego')
  );
}

/** True when Twilio reports that farewell audio finished playing. */
export function isLeadVoiceFarewellMark(payload: TwilioMarkPayload): boolean {
  if (payload.event !== 'mark') {
    return false;
  }
  const markName = payload.mark?.name ?? payload.name;
  return markName === LEAD_VOICE_FAREWELL_MARK_NAME;
}

/** Asks Twilio to notify us after buffered farewell audio has played. */
export function buildLeadVoiceFarewellMarkMessage(streamSid: string): {
  readonly event: 'mark';
  readonly streamSid: string;
  readonly mark: { readonly name: string };
} {
  return {
    event: 'mark',
    streamSid,
    mark: { name: LEAD_VOICE_FAREWELL_MARK_NAME },
  };
}

/** Deepgram inject payload that covers the WhatsApp send wait. */
export function buildLeadVoiceHoldInjectMessage(): {
  readonly type: 'InjectAgentMessage';
  readonly message: string;
  readonly behavior: 'queue';
} {
  return {
    type: 'InjectAgentMessage',
    message: LEAD_VOICE_WHATSAPP_HOLD_MESSAGE,
    behavior: 'queue',
  };
}

/** Hangup proceeds after Twilio echoes the farewell mark, or when playback wait times out. */
export function isLeadVoiceFarewellHangupReady(input: {
  readonly pendingFarewellMark: boolean;
  readonly markReceived: boolean;
  readonly timedOut: boolean;
}): boolean {
  if (!input.pendingFarewellMark) {
    return false;
  }
  return input.markReceived || input.timedOut;
}
