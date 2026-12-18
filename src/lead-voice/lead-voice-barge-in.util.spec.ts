import {
  createMulawSilenceChunk,
  MULAW_SILENCE_BYTE,
  shouldClearTwilioOnUserStartedSpeaking,
  shouldReplaceLeadVoiceInboundWithSilence,
  shouldSuppressLeadVoiceBargeIn,
} from './lead-voice-barge-in.util';

describe('lead-voice barge-in helpers', () => {
  it('suppresses barge-in only for lead-voice calls', () => {
    expect(shouldSuppressLeadVoiceBargeIn(true)).toBe(true);
    expect(shouldSuppressLeadVoiceBargeIn(false)).toBe(false);
    expect(shouldSuppressLeadVoiceBargeIn(undefined)).toBe(false);
  });

  it('replaces inbound audio with silence only while the lead-voice agent is speaking', () => {
    expect(
      shouldReplaceLeadVoiceInboundWithSilence({
        leadVoice: true,
        agentSpeaking: true,
      }),
    ).toBe(true);
    expect(
      shouldReplaceLeadVoiceInboundWithSilence({
        leadVoice: true,
        agentSpeaking: false,
      }),
    ).toBe(false);
    expect(
      shouldReplaceLeadVoiceInboundWithSilence({
        leadVoice: false,
        agentSpeaking: true,
      }),
    ).toBe(false);
  });

  it('clears Twilio playback on UserStartedSpeaking for recruiting only', () => {
    expect(shouldClearTwilioOnUserStartedSpeaking(true)).toBe(false);
    expect(shouldClearTwilioOnUserStartedSpeaking(false)).toBe(true);
    expect(shouldClearTwilioOnUserStartedSpeaking(undefined)).toBe(true);
  });

  it('builds a mulaw silence chunk of the requested length', () => {
    const actual = createMulawSilenceChunk(4);
    expect(actual).toEqual(Buffer.alloc(4, MULAW_SILENCE_BYTE));
  });
});
