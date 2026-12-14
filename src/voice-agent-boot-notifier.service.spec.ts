import { of, throwError } from 'rxjs';
import { VoiceAgentBootNotifierService } from './voice-agent-boot-notifier.service';

describe('VoiceAgentBootNotifierService', () => {
  it('emits call.voice_agent_started on bootstrap', async () => {
    const mockClient = { emit: jest.fn().mockReturnValue(of(undefined)) };
    const service = new VoiceAgentBootNotifierService(mockClient as never);
    await service.onApplicationBootstrap();
    expect(mockClient.emit).toHaveBeenCalledWith('voice_agent_ms_event', {
      type: 'voice_agent_ms_events',
      payload: { action: 'call.voice_agent_started' },
    });
  });

  it('does not throw when the broker is down', async () => {
    const mockClient = { emit: jest.fn().mockReturnValue(throwError(() => new Error('rmq down'))) };
    const service = new VoiceAgentBootNotifierService(mockClient as never);
    await expect(service.onApplicationBootstrap()).resolves.toBeUndefined();
  });
});
