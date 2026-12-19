import {
  buildLeadVoiceFarewellMarkMessage,
  buildLeadVoiceHoldInjectMessage,
  isLeadVoiceFarewellHangupReady,
  isLeadVoiceFarewellMark,
  isLeadVoiceFarewellText,
  isLeadVoiceHoldText,
  LEAD_VOICE_FAREWELL_MARK_NAME,
  LEAD_VOICE_FAREWELL_MARK_TIMEOUT_MS,
  LEAD_VOICE_WHATSAPP_HOLD_MESSAGE,
} from './lead-voice-hangup.util';

describe('lead-voice hangup helpers', () => {
  it('treats the WhatsApp hold line as filler, not a farewell', () => {
    expect(isLeadVoiceHoldText(LEAD_VOICE_WHATSAPP_HOLD_MESSAGE)).toBe(true);
    expect(isLeadVoiceFarewellText(LEAD_VOICE_WHATSAPP_HOLD_MESSAGE)).toBe(false);
    expect(
      isLeadVoiceFarewellText(
        'Listo, ya te envié la información del proyecto por WhatsApp.',
      ),
    ).toBe(false);
  });

  it('detects a real time-of-day farewell', () => {
    expect(
      isLeadVoiceFarewellText(
        'Listo, ya te envié la información del proyecto por WhatsApp, buenas noches.',
      ),
    ).toBe(true);
    expect(isLeadVoiceFarewellText('Que tengas buena tarde')).toBe(true);
  });

  it('matches the Twilio farewell mark echo', () => {
    expect(
      isLeadVoiceFarewellMark({
        event: 'mark',
        mark: { name: LEAD_VOICE_FAREWELL_MARK_NAME },
      }),
    ).toBe(true);
    expect(
      isLeadVoiceFarewellMark({
        event: 'mark',
        name: LEAD_VOICE_FAREWELL_MARK_NAME,
      }),
    ).toBe(true);
    expect(isLeadVoiceFarewellMark({ event: 'media' })).toBe(false);
  });

  it('builds the inject and mark payloads', () => {
    expect(buildLeadVoiceHoldInjectMessage()).toEqual({
      type: 'InjectAgentMessage',
      message: LEAD_VOICE_WHATSAPP_HOLD_MESSAGE,
      behavior: 'queue',
    });
    expect(buildLeadVoiceFarewellMarkMessage('MZ123')).toEqual({
      event: 'mark',
      streamSid: 'MZ123',
      mark: { name: LEAD_VOICE_FAREWELL_MARK_NAME },
    });
  });

  it('hangs up after the Twilio mark echo or the playback timeout', () => {
    expect(
      isLeadVoiceFarewellHangupReady({
        pendingFarewellMark: true,
        markReceived: false,
        timedOut: false,
      }),
    ).toBe(false);
    expect(
      isLeadVoiceFarewellHangupReady({
        pendingFarewellMark: true,
        markReceived: true,
        timedOut: false,
      }),
    ).toBe(true);
    expect(
      isLeadVoiceFarewellHangupReady({
        pendingFarewellMark: true,
        markReceived: false,
        timedOut: true,
      }),
    ).toBe(true);
    expect(LEAD_VOICE_FAREWELL_MARK_TIMEOUT_MS).toBe(8_000);
  });
});
