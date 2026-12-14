import { Module } from '@nestjs/common';
import { ConfigModule, ConfigService } from '@nestjs/config';
import { AppController } from './app.controller';
import { AppService } from './app.service';
import { CallService } from './call-service/call.service';
import { RecruitingCallContextStore } from './call-service/recruiting-call-context.store';
import { TwilioGateway } from './twilio.gateway';
import { ClientsModule, Transport } from '@nestjs/microservices';
import { VoiceAgentEventsController } from './voice-agent-events.controller';
import { VoiceAgentCrmBackTranscriptService } from './voice-agent-crm-back-transcript.service';
import { VoiceAgentBootNotifierService } from './voice-agent-boot-notifier.service';
import { LeadVoiceCustomersClientService } from './lead-voice/lead-voice-customers-client.service';

@Module({
  imports: [
    ConfigModule.forRoot({
      isGlobal: true,
      envFilePath: '.env',
    }),
    ClientsModule.registerAsync([
      {
        name: 'CRM_BACK_QUEUE',
        imports: [ConfigModule],
        useFactory: (configService: ConfigService) => {
          const rabbitMqUser = configService.get<string>('RABBIT_MQ_USER', 'guest');
          const rabbitMqPass = configService.get<string>('RABBIT_MQ_PASS', 'guest');
          const rabbitMqHost = configService.get<string>('RABBIT_MQ_HOST', 'localhost');
          const rabbitMqPort = configService.get<string>('RABBIT_MQ_PORT', '5672');
          const rabbitMqUrl = `amqp://${rabbitMqUser}:${rabbitMqPass}@${rabbitMqHost}:${rabbitMqPort}`;
          return {
            transport: Transport.RMQ,
            options: {
              urls: [rabbitMqUrl],
              queue: 'crm_back_queue',
              queueOptions: { durable: true },
            },
          };
        },
        inject: [ConfigService],
      },
      {
        name: 'CUSTOMERS_MS_QUEUE',
        imports: [ConfigModule],
        useFactory: (configService: ConfigService) => {
          const rabbitMqUser = configService.get<string>('RABBIT_MQ_USER', 'guest');
          const rabbitMqPass = configService.get<string>('RABBIT_MQ_PASS', 'guest');
          const rabbitMqHost = configService.get<string>('RABBIT_MQ_HOST', 'localhost');
          const rabbitMqPort = configService.get<string>('RABBIT_MQ_PORT', '5672');
          const rabbitMqUrl = `amqp://${rabbitMqUser}:${rabbitMqPass}@${rabbitMqHost}:${rabbitMqPort}`;
          const queue =
            configService.get<string>('RABBIT_QUEUE_CUSTOMERS_MS') ||
            'crm.customers.whatsapp_integration';
          return {
            transport: Transport.RMQ,
            options: {
              urls: [rabbitMqUrl],
              queue,
              queueOptions: { durable: true },
            },
          };
        },
        inject: [ConfigService],
      },
    ]),
  ],
  controllers: [AppController, VoiceAgentEventsController],
  providers: [
    AppService,
    TwilioGateway,
    CallService,
    RecruitingCallContextStore,
    VoiceAgentCrmBackTranscriptService,
    LeadVoiceCustomersClientService,
    VoiceAgentBootNotifierService,
  ],
})
export class AppModule {}
