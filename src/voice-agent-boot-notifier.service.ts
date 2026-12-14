import { Inject, Injectable, Logger, OnApplicationBootstrap } from '@nestjs/common';
import { ClientProxy } from '@nestjs/microservices';
import { lastValueFrom } from 'rxjs';

/**
 * Tells omega_office_back that this process just (re)started so it can free every leased
 * Twilio voice_agent number: media streams of the previous process died without emitting
 * `call.voice_connection_closed`, which would otherwise leave numbers "busy" until lease timeout.
 */
@Injectable()
export class VoiceAgentBootNotifierService implements OnApplicationBootstrap {
  private readonly logger = new Logger(VoiceAgentBootNotifierService.name);

  constructor(
    @Inject('CRM_BACK_QUEUE') private readonly crmBackQueueClient: ClientProxy,
  ) {}

  async onApplicationBootstrap(): Promise<void> {
    await this.executeNotifyStarted();
  }

  /** Never throws: a failed notification must not prevent the voice agent from booting. */
  async executeNotifyStarted(): Promise<void> {
    try {
      await lastValueFrom(
        this.crmBackQueueClient.emit('voice_agent_ms_event', {
          type: 'voice_agent_ms_events',
          payload: { action: 'call.voice_agent_started' },
        }),
      );
      this.logger.log('Notified CRM back: voice agent started (stale number leases released)');
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      this.logger.warn(`Could not notify CRM back of voice agent start: ${message}`);
    }
  }
}
