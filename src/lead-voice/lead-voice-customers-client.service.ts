import { Inject, Injectable, Logger } from '@nestjs/common';
import { ClientProxy } from '@nestjs/microservices';
import { firstValueFrom, timeout } from 'rxjs';

export type BookAdvisorSlotResult = {
  readonly success: boolean;
  readonly scheduledAt?: string;
  readonly advisorName?: string;
  readonly message: string;
};

export type ListAdvisorSlotsResult = {
  readonly success: boolean;
  readonly message: string;
  readonly slots: readonly {
    readonly scheduledAt: string;
    readonly label: string;
  }[];
};

export type SetBuyerMotivationResult = {
  readonly success: boolean;
  readonly message: string;
  readonly motivation?: string;
};

export type SetPaymentMethodResult = {
  readonly success: boolean;
  readonly message: string;
  readonly paymentMethod?: string;
};

export type ContinueOnWhatsappResult = {
  readonly success: boolean;
  readonly message: string;
};

const LEAD_VOICE_BOOK_PATTERN = 'customers.lead_voice.book.v1';
const LEAD_VOICE_DECLINE_PATTERN = 'customers.lead_voice.decline.v1';
const LEAD_VOICE_LIST_SLOTS_PATTERN = 'customers.lead_voice.list_slots.v1';
const LEAD_VOICE_SET_MOTIVATION_PATTERN =
  'customers.lead_voice.set_motivation.v1';
const LEAD_VOICE_SET_PAYMENT_PATTERN =
  'customers.lead_voice.set_payment_method.v1';
const LEAD_VOICE_CONTINUE_WHATSAPP_PATTERN =
  'customers.lead_voice.continue_whatsapp.v1';
const RPC_TIMEOUT_MS = 15_000;
/** Live WhatsApp request waits for the welcome template send. */
const CONTINUE_WHATSAPP_RPC_TIMEOUT_MS = 25_000;

/**
 * RabbitMQ RPC client for customers-ms lead-voice tools (sync during the live call).
 */
@Injectable()
export class LeadVoiceCustomersClientService {
  private readonly logger = new Logger(LeadVoiceCustomersClientService.name);

  constructor(
    @Inject('CUSTOMERS_MS_QUEUE')
    private readonly customersMsClient: ClientProxy,
  ) {}

  async executeBookAdvisorSlot(input: {
    readonly sessionId: string;
    readonly flowId: string;
    readonly scheduledAt: string;
  }): Promise<BookAdvisorSlotResult> {
    try {
      const body = await firstValueFrom(
        this.customersMsClient
          .send<BookAdvisorSlotResult>(LEAD_VOICE_BOOK_PATTERN, input)
          .pipe(timeout(RPC_TIMEOUT_MS)),
      );
      return {
        success: body?.success === true,
        scheduledAt: body?.scheduledAt,
        advisorName:
          typeof body?.advisorName === 'string' && body.advisorName.trim().length > 0
            ? body.advisorName.trim()
            : undefined,
        message:
          body?.message ??
          (body?.success ? 'Cita agendada' : 'No se pudo agendar'),
      };
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : String(err);
      this.logger.error(`bookAdvisorSlot RPC failed: ${message}`);
      return { success: false, message };
    }
  }

  async executeDeclineInterest(input: {
    readonly sessionId: string;
    readonly flowId: string;
    readonly reason?: string;
  }): Promise<{ readonly success: boolean; readonly message: string }> {
    try {
      const body = await firstValueFrom(
        this.customersMsClient
          .send<{
            success?: boolean;
            message?: string;
          }>(LEAD_VOICE_DECLINE_PATTERN, input)
          .pipe(timeout(RPC_TIMEOUT_MS)),
      );
      return {
        success: body?.success === true,
        message: body?.message ?? 'Interés declinado',
      };
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : String(err);
      this.logger.error(`declineInterest RPC failed: ${message}`);
      return { success: false, message };
    }
  }

  async executeListAdvisorSlots(input: {
    readonly sessionId: string;
    readonly flowId: string;
    readonly period: string;
    readonly dayPreference: string;
    readonly requestedDate?: string;
    readonly preferredTime?: string;
  }): Promise<ListAdvisorSlotsResult> {
    try {
      const body = await firstValueFrom(
        this.customersMsClient
          .send<ListAdvisorSlotsResult>(LEAD_VOICE_LIST_SLOTS_PATTERN, input)
          .pipe(timeout(RPC_TIMEOUT_MS)),
      );
      return {
        success: body?.success === true,
        message: body?.message ?? '',
        slots: Array.isArray(body?.slots) ? body.slots : [],
      };
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : String(err);
      this.logger.error(`listAdvisorSlots RPC failed: ${message}`);
      return { success: false, message, slots: [] };
    }
  }

  async executeSetBuyerMotivation(input: {
    readonly sessionId: string;
    readonly flowId: string;
    readonly motivation: string;
  }): Promise<SetBuyerMotivationResult> {
    try {
      const body = await firstValueFrom(
        this.customersMsClient
          .send<SetBuyerMotivationResult>(
            LEAD_VOICE_SET_MOTIVATION_PATTERN,
            input,
          )
          .pipe(timeout(RPC_TIMEOUT_MS)),
      );
      return {
        success: body?.success === true,
        message: body?.message ?? '',
        motivation: body?.motivation,
      };
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : String(err);
      this.logger.error(`setBuyerMotivation RPC failed: ${message}`);
      return { success: false, message };
    }
  }

  async executeSetPaymentMethod(input: {
    readonly sessionId: string;
    readonly flowId: string;
    readonly paymentMethod: string;
  }): Promise<SetPaymentMethodResult> {
    try {
      const body = await firstValueFrom(
        this.customersMsClient
          .send<SetPaymentMethodResult>(LEAD_VOICE_SET_PAYMENT_PATTERN, input)
          .pipe(timeout(RPC_TIMEOUT_MS)),
      );
      return {
        success: body?.success === true,
        message: body?.message ?? '',
        paymentMethod: body?.paymentMethod,
      };
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : String(err);
      this.logger.error(`setPaymentMethod RPC failed: ${message}`);
      return { success: false, message };
    }
  }

  async executeContinueOnWhatsapp(input: {
    readonly sessionId: string;
    readonly flowId: string;
  }): Promise<ContinueOnWhatsappResult> {
    try {
      const body = await firstValueFrom(
        this.customersMsClient
          .send<ContinueOnWhatsappResult>(
            LEAD_VOICE_CONTINUE_WHATSAPP_PATTERN,
            input,
          )
          .pipe(timeout(CONTINUE_WHATSAPP_RPC_TIMEOUT_MS)),
      );
      return {
        success: body?.success === true,
        message:
          body?.message ??
          (body?.success
            ? 'Listo, ya te envié la información del proyecto por WhatsApp.'
            : 'No se pudo continuar por WhatsApp ahora.'),
      };
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : String(err);
      this.logger.error(`continueOnWhatsapp RPC failed: ${message}`);
      return { success: false, message };
    }
  }
}
