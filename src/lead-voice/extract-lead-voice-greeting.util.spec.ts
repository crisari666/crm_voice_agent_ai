import { extractLeadVoiceGreeting } from './extract-lead-voice-greeting.util';

describe('extractLeadVoiceGreeting', () => {
  it('extracts the greeting and strips the marker line', () => {
    const actual = extractLeadVoiceGreeting('SALUDO_INICIAL: ¡Hola, Ana! Habla Verónica, de GTower.\nEres Verónica.');
    expect(actual.greeting).toBe('¡Hola, Ana! Habla Verónica, de GTower.');
    expect(actual.prompt).toBe('Eres Verónica.');
  });

  it('returns a null greeting when the marker is absent', () => {
    const actual = extractLeadVoiceGreeting('Eres Verónica.');
    expect(actual).toEqual({ greeting: null, prompt: 'Eres Verónica.' });
  });
});
