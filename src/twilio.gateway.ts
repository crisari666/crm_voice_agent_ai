import type { IncomingMessage } from 'http';
import { ConfigService } from '@nestjs/config';
import {
  OnGatewayConnection,
  OnGatewayInit,
  WebSocketGateway,
} from '@nestjs/websockets';
import { Injectable, Inject } from '@nestjs/common';
import { WebSocket } from 'ws';
import * as fs from 'fs';
import * as path from 'path';
import { WebSocketServer as NativeWebSocketServer } from 'ws';
import { ClientProxy } from '@nestjs/microservices';
import { lastValueFrom } from 'rxjs';
import { TwilioAudioProcessor } from './types/twilio-audio-processor';
import {
  createFunctionMap,
  type DisabledUserParams,
  type ScheduleAppointmentParams,
} from './config/function-map';
import { extractLeadVoiceGreeting } from './lead-voice/extract-lead-voice-greeting.util';
import {
  createMulawSilenceChunk,
  LEAD_VOICE_AGENT_SPEAKING_FALLBACK_MS,
  shouldClearTwilioOnUserStartedSpeaking,
  shouldReplaceLeadVoiceInboundWithSilence,
  shouldSuppressLeadVoiceBargeIn,
} from './lead-voice/lead-voice-barge-in.util';
import {
  buildLeadVoiceFarewellMarkMessage,
  buildLeadVoiceHoldInjectMessage,
  isLeadVoiceFarewellHangupReady,
  isLeadVoiceFarewellMark,
  isLeadVoiceFarewellText,
  LEAD_VOICE_FAREWELL_MARK_TIMEOUT_MS,
} from './lead-voice/lead-voice-hangup.util';
import { VoiceAgentCrmBackTranscriptService } from './voice-agent-crm-back-transcript.service';
import { RecruitingCallContextStore } from './call-service/recruiting-call-context.store';
import { LeadVoiceCustomersClientService } from './lead-voice/lead-voice-customers-client.service';

type CrmBackEventSourceType = 'ws_ms_events' | 'voice_agent_ms_events';

interface CrmBackEventPayload {
  readonly type: CrmBackEventSourceType;
  readonly payload: Record<string, unknown>;
}

type VoicemailDetectionConfig = Readonly<{
  enabled: boolean;
  closeTwilioWsOnDetected: boolean;
  detectInRoles: ReadonlySet<string>;
  patterns: ReadonlyArray<string>;
}>;

const DEFAULT_VOICEMAIL_DETECTION_CONFIG: VoicemailDetectionConfig = {
  enabled: true,
  closeTwilioWsOnDetected: true,
  detectInRoles: new Set(['user']),
  patterns: [
    'buzon de voz',
    'buzón de voz',
    'deja tu mensaje',
    'deje su mensaje',
    'dejar tu mensaje',
    'no puedo atender',
    'despues del tono',
    'servicio de contestador',
    'después del tono',
    'grabe su mensaje',
    'casilla de voz',
    'este es el servicio de contestador',
  ],
};

/** Twilio Media Streams may send the same logical fields under different `<Parameter name>` keys. */
function pickTwilioStreamStringParam(
  params: Record<string, string | undefined>,
  keys: string[],
): string | undefined {
  for (const key of keys) {
    const raw = params[key];
    if (raw === undefined || raw === null) continue;
    const s = String(raw).trim();
    if (s.length > 0) return s;
  }
  return undefined;
}

/** Appended to every recruiting prompt so campaign edits cannot remove the tool contract. */
const RECRUITING_TOOL_INSTRUCTIONS = `## Instrucciones obligatorias de herramientas
- En cuanto el candidato acepte o esté de acuerdo en continuar (por ejemplo "sí", "ok", "okay", "de acuerdo", "claro", "listo"), llama a confirmProcessInterest inmediatamente, antes de despedirte. Esa herramienta envía el mensaje de WhatsApp.
- Si el candidato dice que no está interesado, llama a declineRecruiting y despídete brevemente.
- Llama cada herramienta como máximo una vez y nunca menciones las herramientas al candidato.`;

/** Appended to every lead-voice prompt so the agent always uses booking tools. */
const LEAD_VOICE_TOOL_INSTRUCTIONS = `## Instrucciones obligatorias de herramientas
- Si el lead saluda: refleja solo lo que dijo (si dijo "hola", di "Hola"; no inventes "buenas noches"). Si añades hora del día, usa la del prompt (Bogotá). Di "Muy bien, gracias" SOLO si pregunta cómo estás. Luego di el interés en el proyecto y pregunta: ¿Agendamos una llamada de 15 minutos con un asesor, o te doy más información del proyecto?
- Una pregunta por turno; espera la respuesta antes de continuar.
- Si AGENDAR: ve directo a franja → listAdvisorSlots (period + dayPreference=today, SIN preferredTime) → solo si todayAvailable=true pregunta hoy o mañana; si false NO ofrezcas hoy → anuncia ventana y pregunta hora → listAdvisorSlots con preferredTime → confirmación → bookAdvisorSlot → mensaje de éxito y cuelga. NO pidas construir/inversión ni pago antes de agendar en este camino.
- Si MÁS INFORMACIÓN: resume breve sin inventar precios → setBuyerMotivation → setPaymentMethod (si financed: excelentes precios / no cobran intereses) → ofrece agendar → mismo flujo de agenda (franja → probe → … → book).
- Ventanas fijas (Bogotá): mañana 9 a 12; tarde 2 a 5 de la tarde; noche 6 a 8 de la noche. Di esa ventana al pedir la hora.
- El sondeo todayAvailable manda sobre el reloj: no ofrezcas hoy si todayAvailable=false.
- Confirmación obligatoria (con preferredTime): copia UNA sola frase "Para confirmar tu respuesta, ¿quieres que te llame el asesor…?". NUNCA preguntes "¿A las X o a las Y?" ni leas menús de horarios.
- El sondeo sin preferredTime es interno (todayAvailable); no tiene slots para leer al lead.
- bookAdvisorSlot: copia exactamente slots[0].scheduledAt de listAdvisorSlots (carácter por carácter). Nunca inventes fecha, hora ni año.
- Tras bookAdvisorSlot exitoso: di el mensaje en UNA sola frase (asesor + despedida juntos, ej. "Listo, ya quedó agendada y te llamará el asesor Jenny Arias, que tengas buena tarde"); no lo partas ni uses varios puntos. No inventes el nombre.
- Al despedirte: Que tengas buen día / buena tarde / Buenas noches según la hora.
- "Mañana en la mañana" = period morning + dayPreference tomorrow. Nunca uses "mañana" solo para la franja.
- Nunca menciones cupos, listas ni "horarios disponibles". No leas viñetas. Nunca digas "a. m." ni "p. m.".
- Si el lead pide la información por WhatsApp, no puede hablar ahora o no logra seguir la llamada: acepta y llama a continueOnWhatsapp. Mientras se envía, el sistema dirá "Dame un momento mientras te la envío inmediatamente." No te despidas antes de que la herramienta confirme el envío. Nunca digas que WhatsApp no es posible.
- Tras continueOnWhatsapp exitoso: di el mensaje de la herramienta en UNA sola frase (información ya enviada + despedida) y espera a que termine de hablarse.
- Si la transcripción es confusa, pide que repita. declineInterest SOLO con rechazo explícito.
- Nunca menciones las herramientas al lead.`;

/** `answeredBy` value when voicemail is inferred from live STT (not Twilio AMD). */
const VOICEMAIL_ANSWERED_BY_FROM_CONVERSATION = 'conversation_voicemail';
/** Max wait after the farewell text before forcing hangup if AgentAudioDone never matches. */
const FAREWELL_HANGUP_FALLBACK_MS = 15_000;

@Injectable()
@WebSocketGateway({ path: '/twilio' })
export class TwilioGateway implements OnGatewayInit, OnGatewayConnection {
  private readonly agentConfigTemplate: Record<string, unknown>;
  private readonly deepgramApiKey: string;
  private readonly voicemailDetectionConfig: VoicemailDetectionConfig;

  constructor(
    private readonly configService: ConfigService,
    @Inject('CRM_BACK_QUEUE') private readonly crmBackQueueClient: ClientProxy,
    private readonly crmBackTranscriptService: VoiceAgentCrmBackTranscriptService,
    private readonly recruitingCallContextStore: RecruitingCallContextStore,
    private readonly leadVoiceCustomersClient: LeadVoiceCustomersClientService,
  ) {
    const deepgramApiKey = this.configService.get<string>('DEEPGRAM_API_KEY');
    if (!deepgramApiKey) {
      throw new Error('DEEPGRAM_API_KEY is required');
    }
    this.deepgramApiKey = deepgramApiKey;

    // Loaded once on startup (same behavior as Express server).
    const configPath = path.join(process.cwd(), 'config_lotes.json');
    const configData = fs.readFileSync(configPath, 'utf8');
    this.agentConfigTemplate = JSON.parse(configData);
    this.voicemailDetectionConfig = DEFAULT_VOICEMAIL_DETECTION_CONFIG;
  }

  /** Nest `ws` adapter: fired once per new client on this gateway path (before message handlers attach). */
  handleConnection(client: WebSocket, request?: IncomingMessage): void {
    this.onTwilioConnectionNew(client, request);
  }

  afterInit(server: NativeWebSocketServer): void {
    // Twilio connects here as a raw `ws` client.
    server.on('connection', (ws: WebSocket) => {
      const connectionTimeout = setTimeout(() => {
        console.log('⏰ WebSocket connection timeout');
        ws.close();
      }, 30000);

      void this.handleTwilioConnection(ws, connectionTimeout);
    });

    server.on('error', (error: unknown) => {
      console.error('❌ WebSocket server error:', error);
    });
  }

  private onTwilioConnectionNew(
    ws: WebSocket,
    request?: IncomingMessage,
  ): void {
    const remote = request?.socket?.remoteAddress ?? 'unknown';
    const url = request?.url ?? '';
    console.log('🔌 New Twilio WebSocket connection', {
      remote,
      url,
      readyState: ws.readyState,
    });
  }

  private async emitCallCompletedSuccessfullyToCrm(
    input: Readonly<{
      flowId: string;
      candidateId: string;
      contactNameFromCall?: string;
      leadVoice?: boolean;
    }>,
  ): Promise<void> {
    if (
      input.flowId.trim().length === 0 ||
      input.candidateId.trim().length === 0
    ) {
      console.warn(
        'TwilioGateway: skipping call.completed_successfully emit due to missing flowId or candidateId',
        input,
      );
      return;
    }
    // Emitted into monolith to advance the onboarding flow.
    console.info(
      '🔔 Emitting call.completed_successfully event to CRM Back:',
      JSON.stringify(input, null, 2),
    );
    const trimmedContactName = input.contactNameFromCall?.trim();
    const event: CrmBackEventPayload = {
      type: 'voice_agent_ms_events',
      payload: {
        action: 'call.completed_successfully',
        flowId: input.flowId,
        candidateId: input.candidateId,
        ...(input.flowId.startsWith('job-campaign:')
          ? { recruiting: true }
          : {}),
        ...(input.leadVoice === true || input.flowId.startsWith('lead-voice:')
          ? { leadVoice: true }
          : {}),
        ...(trimmedContactName != null && trimmedContactName.length > 0
          ? { contactNameFromCall: trimmedContactName }
          : {}),
      },
    };

    await lastValueFrom(
      this.crmBackQueueClient.emit('voice_agent_ms_event', event),
    );
  }

  /**
   * Emitted when the Deepgram agent invokes `scheduleAppointment` so the monolith can send
   * `confirmar_capacitacion` while the call is still active (not on hangup).
   */
  private async emitScheduleAppointmentConfirmarToCrm(
    input: Readonly<{
      flowId: string;
      candidateId: string;
      contactNameFromCall?: string;
    }>,
  ): Promise<void> {
    if (
      input.flowId.trim().length === 0 ||
      input.candidateId.trim().length === 0
    ) {
      console.warn(
        'TwilioGateway: skipping call.schedule_appointment_completed emit due to missing flowId or candidateId',
        input,
      );
      return;
    }
    const trimmedContactName = input.contactNameFromCall?.trim();
    const event: CrmBackEventPayload = {
      type: 'voice_agent_ms_events',
      payload: {
        action: 'call.schedule_appointment_completed',
        flowId: input.flowId,
        candidateId: input.candidateId,
        ...(trimmedContactName != null && trimmedContactName.length > 0
          ? { contactNameFromCall: trimmedContactName }
          : {}),
      },
    };
    console.info(
      'Emitting call.schedule_appointment_completed (confirmar_capacitacion) to CRM Back:',
      JSON.stringify(event.payload, null, 2),
    );
    await lastValueFrom(
      this.crmBackQueueClient.emit('voice_agent_ms_event', event),
    );
  }

  /**
   * Emitted when the Deepgram agent invokes `disabledUser` so the monolith can append
   * `call.user_declined_onboarding` to the onboarding flow event log.
   */
  private async emitUserDeclinedDuringCallToCrm(
    input: Readonly<{
      flowId: string;
      candidateId: string;
      customerIdFromStream?: string;
    }>,
  ): Promise<void> {
    if (
      input.flowId.trim().length === 0 ||
      input.candidateId.trim().length === 0
    ) {
      console.warn(
        'TwilioGateway: skipping call.user_declined_onboarding emit due to missing flowId or candidateId',
        input,
      );
      return;
    }
    const customerIdTrim = input.customerIdFromStream?.trim();
    const event: CrmBackEventPayload = {
      type: 'voice_agent_ms_events',
      payload: {
        action: 'call.user_declined_onboarding',
        flowId: input.flowId,
        candidateId: input.candidateId,
        ...(input.flowId.startsWith('lead-voice:') ? { leadVoice: true } : {}),
        ...(input.flowId.startsWith('job-campaign:')
          ? { recruiting: true }
          : {}),
        ...(customerIdTrim != null && customerIdTrim.length > 0
          ? { customer_id: customerIdTrim }
          : {}),
      },
    };
    console.info(
      'Emitting call.user_declined_onboarding to CRM Back:',
      JSON.stringify(event.payload, null, 2),
    );
    await lastValueFrom(
      this.crmBackQueueClient.emit('voice_agent_ms_event', event),
    );
  }

  private isMongoObjectIdHex24(value: string | undefined): boolean {
    const v = value?.trim() ?? '';
    return v.length === 24 && /^[a-fA-F0-9]{24}$/.test(v);
  }

  /**
   * Frees the Twilio caller-ID pool row when the media stream ends (hangup, error, timeout).
   * Idempotent with `call.completed_successfully` (monolith release is per flowId).
   */
  private async emitVoiceConnectionClosedToCrm(
    flowId: string | undefined,
  ): Promise<void> {
    if (flowId == null || flowId.length === 0) return;
    try {
      await lastValueFrom(
        this.crmBackQueueClient.emit('voice_agent_ms_event', {
          type: 'voice_agent_ms_events',
          payload: {
            action: 'call.voice_connection_closed',
            flowId,
          },
        } as CrmBackEventPayload),
      );
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      console.error(
        'TwilioGateway: emitVoiceConnectionClosedToCrm failed',
        message,
      );
    }
  }

  /**
   * Same payload shape as `AppController.handleAmdStatus` → `call.voicemail_detected`.
   * Used when STT text matches buzón / contestador patterns instead of Twilio AMD.
   */
  private async emitVoicemailDetectedFromConversationToCrm(
    input: Readonly<{
      flowId?: string;
      candidateId?: string;
      callSid?: string;
    }>,
  ): Promise<void> {
    const flowId = input.flowId?.trim() ?? '';
    const candidateId = input.candidateId?.trim() ?? '';
    if (flowId.length === 0 && candidateId.length === 0) {
      console.warn(
        'TwilioGateway: skipping call.voicemail_detected (need flowId or candidateId, like AMD callback)',
        input,
      );
      return;
    }
    const callSid = input.callSid?.trim() ?? '';
    const event: CrmBackEventPayload = {
      type: 'voice_agent_ms_events',
      payload: {
        action: 'call.voicemail_detected',
        ...(flowId.length > 0 ? { flowId } : {}),
        ...(candidateId.length > 0 ? { candidateId } : {}),
        answeredBy: VOICEMAIL_ANSWERED_BY_FROM_CONVERSATION,
        ...(callSid.length > 0 ? { callSid } : {}),
      },
    };
    try {
      console.info(
        'Emitting call.voicemail_detected (conversation/STT):',
        JSON.stringify(event.payload, null, 2),
      );
      await lastValueFrom(
        this.crmBackQueueClient.emit('voice_agent_ms_event', event),
      );
    } catch (error) {
      console.error(
        'TwilioGateway: emitVoicemailDetectedFromConversationToCrm failed',
        error,
      );
    }
  }

  private normalizeForVoicemailMatch(text: string): string {
    return text.trim().toLowerCase().normalize('NFD').replace(/\p{M}/gu, '');
  }

  private formatTranscriptFromSegments(
    segments: ReadonlyArray<{
      readonly role: string;
      readonly content: string;
    }>,
  ): string {
    return segments.map((s) => `${s.role}: ${s.content}`).join('\n\n');
  }

  private async emitCallTranscriptIfNeeded(callContext: {
    flowId?: string;
    customer_id?: string;
    callSid?: string;
    transcriptSegments: Array<{ role: string; content: string }>;
    transcriptSentToCrm: boolean;
  }): Promise<void> {
    if (callContext.transcriptSentToCrm) return;
    const flowId = callContext.flowId;
    const candidateId = callContext.customer_id;
    if (!flowId || !candidateId) return;

    const segments = callContext.transcriptSegments;
    const transcript = this.formatTranscriptFromSegments(segments);

    await this.crmBackTranscriptService.emitCallTranscriptComplete({
      flowId,
      candidateId,
      callSid: callContext.callSid,
      transcript,
      segments,
    });
    callContext.transcriptSentToCrm = true;
  }

  /** Lead-voice hangup waits for a real farewell; recruiting keeps the broader heuristic. */
  private isHangupFarewellText(
    text: string | undefined,
    leadVoice?: boolean,
  ): boolean {
    if (leadVoice === true) {
      return isLeadVoiceFarewellText(text);
    }
    return this.isGoodbyeText(text);
  }

  private isGoodbyeText(text: string | undefined): boolean {
    const t = (text ?? '').toLowerCase();
    // Heuristic: detect common Spanish farewell / closing fragments (incl. recruiting → WhatsApp).
    return (
      t.includes('adiós') ||
      t.includes('adios') ||
      t.includes('hasta luego') ||
      t.includes('hasta pronto') ||
      t.includes('hasta ahora') ||
      t.includes('nos vemos') ||
      t.includes('feliz dia') ||
      t.includes('feliz día') ||
      t.includes('que tengas') ||
      t.includes('buenas noches') ||
      t.includes('buen día') ||
      t.includes('buen dia') ||
      t.includes('buena tarde') ||
      t.includes('whatsapp') ||
      t.includes('te escribo') ||
      t.includes('te contacto') ||
      t.includes('te mando') ||
      t.includes('te envío') ||
      t.includes('te envio') ||
      (t.includes('gracias') &&
        (t.includes('tiempo') ||
          t.includes('buen') ||
          t.includes('feliz') ||
          t.includes('interés') ||
          t.includes('interes')))
    );
  }

  private isVoicemailTextDetected(role: string, content: string): boolean {
    const config = this.voicemailDetectionConfig;
    if (!config.enabled || config.patterns.length === 0) return false;
    const normalizedRole = role.trim().toLowerCase();
    if (
      config.detectInRoles.size > 0 &&
      !config.detectInRoles.has(normalizedRole)
    )
      return false;
    const normalizedContent = this.normalizeForVoicemailMatch(content);
    if (normalizedContent.length === 0) return false;
    return config.patterns.some((pattern) =>
      normalizedContent.includes(this.normalizeForVoicemailMatch(pattern)),
    );
  }

  private async handleTwilioConnection(
    ws: WebSocket,
    connectionTimeout: NodeJS.Timeout,
  ): Promise<void> {
    try {
      let settleStreamMetadata: (() => void) | undefined;
      const streamMetadataPromise = new Promise<void>((resolve) => {
        settleStreamMetadata = resolve;
      });

      const callContext: {
        customer_name?: string;
        flowId?: string;
        customer_id?: string;
        callSid?: string;
        recruiting?: boolean;
        leadVoice?: boolean;
        voiceAgentPrompt?: string;
        lastAssistantText?: string;
        /** FIFO of assistant ConversationText waiting for matching AgentAudioDone. */
        pendingAssistantAudioTexts: string[];
        pendingCallCompleted?: Readonly<{
          flowId: string;
          candidateId: string;
          contactNameFromCall?: string;
        }> | null;
        shouldHangupAfterAgentAudioDone?: boolean;
        isHangingUp?: boolean;
        hangupSkipGoodbyeCheck?: boolean;
        hangupAwaitingPostToolSpeech?: boolean;
        transcriptSegments: Array<{ role: string; content: string }>;
        transcriptSentToCrm: boolean;
        voicemailDetected: boolean;
        streamMetadataPromise: Promise<void>;
        agentSpeaking?: boolean;
        agentSpeakingTimeout?: ReturnType<typeof setTimeout>;
        pendingFarewellMark?: boolean;
        farewellMarkTimeout?: ReturnType<typeof setTimeout>;
      } = {
        pendingAssistantAudioTexts: [],
        transcriptSegments: [],
        transcriptSentToCrm: false,
        voicemailDetected: false,
        streamMetadataPromise,
        agentSpeaking: false,
      };

      // Per-connection function map:
      // - Deepgram can request tool calls at any time
      // - We delay emitting `call.completed_successfully` until the conversation is actually finished
      const functionMap = createFunctionMap({
        emitRequestConfirmarCapacitacion: async (
          input: Readonly<{ flowId: string; candidateId: string }>,
        ) => {
          await this.emitScheduleAppointmentConfirmarToCrm({
            flowId: input.flowId,
            candidateId: callContext.customer_id ?? input.candidateId,
            contactNameFromCall: callContext.customer_name,
          });
        },
        emitCallCompletedSuccessfully: async (
          input: Readonly<{ flowId: string; candidateId: string }>,
        ) => {
          const completed = {
            flowId: input.flowId,
            candidateId: callContext.customer_id ?? input.candidateId,
            contactNameFromCall: callContext.customer_name,
          };
          // Recruiting / lead-voice: complete as soon as the tool succeeds (do not wait for hangup).
          if (
            callContext.recruiting === true ||
            callContext.leadVoice === true ||
            completed.flowId.startsWith('job-campaign:') ||
            completed.flowId.startsWith('lead-voice:')
          ) {
            await this.emitCallCompletedSuccessfullyToCrm({
              ...completed,
              ...(callContext.leadVoice === true ||
              completed.flowId.startsWith('lead-voice:')
                ? { leadVoice: true }
                : {}),
            });
            callContext.pendingCallCompleted = null;
            callContext.shouldHangupAfterAgentAudioDone = true;
            callContext.hangupSkipGoodbyeCheck = true;
            // Wait for farewell TTS (advisor + goodbye) before hangup.
            callContext.hangupAwaitingPostToolSpeech = true;
            return;
          }
          callContext.pendingCallCompleted = completed;
        },
        emitUserDeclinedDuringCall: async (
          input: Readonly<{ flowId: string; candidateId: string }>,
        ) => {
          await this.emitUserDeclinedDuringCallToCrm({
            flowId: input.flowId,
            candidateId: callContext.customer_id ?? input.candidateId,
            customerIdFromStream: callContext.customer_id,
          });
          callContext.shouldHangupAfterAgentAudioDone = true;
          callContext.hangupSkipGoodbyeCheck = true;
        },
        getScheduleContext: () => ({
          flowId: callContext.flowId,
          candidateId: callContext.customer_id,
        }),
        isRecruiting: () => callContext.recruiting === true,
        isLeadVoice: () => callContext.leadVoice === true,
        bookAdvisorSlot: async (input) =>
          this.leadVoiceCustomersClient.executeBookAdvisorSlot(input),
        declineInterest: async (input) =>
          this.leadVoiceCustomersClient.executeDeclineInterest(input),
        continueOnWhatsapp: async (input) =>
          this.leadVoiceCustomersClient.executeContinueOnWhatsapp(input),
        setBuyerMotivation: async (input) =>
          this.leadVoiceCustomersClient.executeSetBuyerMotivation(input),
        setPaymentMethod: async (input) =>
          this.leadVoiceCustomersClient.executeSetPaymentMethod(input),
        listAdvisorSlots: async (input) =>
          this.leadVoiceCustomersClient.executeListAdvisorSlots(input),
      });

      // Native ws connection to Deepgram (no SDK).
      const deepgramConnection = new WebSocket(
        'wss://agent.deepgram.com/v1/agent/converse',
        ['token', this.deepgramApiKey],
      );

      const audioProcessor = new TwilioAudioProcessor({
        bufferSize: 20 * 160,
        shouldHoldInboundAudio: () =>
          shouldReplaceLeadVoiceInboundWithSilence({
            leadVoice: callContext.leadVoice,
            agentSpeaking: callContext.agentSpeaking,
          }),
        createHeldInboundAudio: createMulawSilenceChunk,
      });

      deepgramConnection.on('open', () => {
        clearTimeout(connectionTimeout);
        void (async () => {
          await streamMetadataPromise;
          // Clone config per-call to avoid leaking previous caller context.
          const connectionAgentConfig = JSON.parse(
            JSON.stringify(this.agentConfigTemplate),
          );
          const agent = (connectionAgentConfig['agent'] as any) ?? {};
          if (agent.listen?.provider) {
            agent.listen.provider.eot_threshold = 0.5;
            agent.listen.provider.eager_eot_threshold = 0.3;
          }
          const customerName = callContext.customer_name?.trim() || '';
          if (callContext.leadVoice === true) {
            if (agent.speak?.provider != null) {
              agent.speak.provider.speed = 1.0;
            }
            if (agent.think == null) agent.think = {};
            agent.think.provider = {
              type: 'open_ai',
              model: 'gpt-4o-mini',
              temperature: 0.5,
            };
            const extractedGreeting = extractLeadVoiceGreeting(
              callContext.voiceAgentPrompt ?? '',
            );
            agent.greeting =
              extractedGreeting.greeting ??
              (customerName.length > 0
                ? `¡Hola, ${customerName}! Habla Verónica, asistente comercial de La Ceiba.`
                : '¡Hola! Habla Verónica, asistente comercial de La Ceiba.');
          } else {
            const greetingTemplate = String(agent.greeting ?? '');
            agent.greeting = greetingTemplate.replace(
              'CUSTOMER_NAME',
              customerName,
            );
          }
          if (
            callContext.leadVoice === true &&
            callContext.voiceAgentPrompt != null &&
            callContext.voiceAgentPrompt.trim().length > 0
          ) {
            if (agent.think == null) agent.think = {};
            agent.think.prompt = `${extractLeadVoiceGreeting(callContext.voiceAgentPrompt).prompt}\n\n${LEAD_VOICE_TOOL_INSTRUCTIONS}`;
            agent.think.functions = [
              {
                name: 'getContactName',
                description:
                  'Obtiene el nombre del contacto para personalizar el saludo.',
                parameters: { type: 'object', properties: {}, required: [] },
              },
              {
                name: 'setBuyerMotivation',
                description:
                  'Guarda si el lead mira el lote para construir (build) o como inversión (invest). Llamar solo si la respuesta es clara; si no entiendes, pide que repita.',
                parameters: {
                  type: 'object',
                  properties: {
                    motivation: {
                      type: 'string',
                      enum: ['build', 'invest'],
                      description: 'build = construir; invest = inversión',
                    },
                  },
                  required: ['motivation'],
                },
              },
              {
                name: 'setPaymentMethod',
                description:
                  'Guarda si el lead prefiere pagar Financiado (financed) o De contado (cash). Si financed, di que manejan excelentes precios y no cobran intereses. No inventes cuotas ni montos.',
                parameters: {
                  type: 'object',
                  properties: {
                    paymentMethod: {
                      type: 'string',
                      enum: ['financed', 'cash'],
                      description: 'financed = Financiado; cash = De contado',
                    },
                  },
                  required: ['paymentMethod'],
                },
              },
              {
                name: 'listAdvisorSlots',
                description:
                  'Sondea o confirma. Sin preferredTime: solo todayAvailable (no leas horarios). Con preferredTime: confirma UNA sola hora en palabras; nunca ofrezcas dos horas al lead. "Mañana en la mañana" = morning + tomorrow.',
                parameters: {
                  type: 'object',
                  properties: {
                    period: {
                      type: 'string',
                      enum: ['morning', 'afternoon', 'night'],
                      description:
                        'morning=en la mañana; afternoon=en la tarde; night=en la noche. No uses "mañana" solo para esta franja.',
                    },
                    dayPreference: {
                      type: 'string',
                      enum: ['today', 'tomorrow', 'another_day'],
                      description:
                        'today=hoy; tomorrow=mañana (día siguiente); another_day=otro día',
                    },
                    preferredTime: {
                      type: 'string',
                      description:
                        'Hora preferida del lead: HH:mm, "14:00", "2", "2:30". Omitir al sondear si hoy tiene cupos (todayAvailable).',
                    },
                    requestedDate: {
                      type: 'string',
                      description:
                        'Fecha YYYY-MM-DD cuando el lead menciona un día concreto; omitir si dijo hoy o mañana.',
                    },
                  },
                  required: ['period', 'dayPreference'],
                },
              },
              {
                name: 'bookAdvisorSlot',
                description:
                  'Agenda con el ISO exacto de listAdvisorSlots slots[0].scheduledAt (cópialo carácter por carácter; no inventes fecha/año). Si success, di el mensaje en UNA sola frase (asesor + despedida juntos); no partas ni uses varios puntos; no inventes el nombre.',
                parameters: {
                  type: 'object',
                  properties: {
                    scheduledAt: {
                      type: 'string',
                      description:
                        'Copia exacta de slots[0].scheduledAt de listAdvisorSlots (ISO 8601); no inventes',
                    },
                  },
                  required: ['scheduledAt'],
                },
              },
              {
                name: 'declineInterest',
                description:
                  'SOLO si el lead rechaza de forma explícita (no me interesa / no quiero). Nunca por transcripción confusa o ambigua.',
                parameters: {
                  type: 'object',
                  properties: {
                    reason: { type: 'string' },
                  },
                  required: [],
                },
              },
              {
                name: 'continueOnWhatsapp',
                description:
                  'Cuando el lead pide la información por WhatsApp, no puede hablar ahora o no logra seguir la llamada. El sistema pide un momento mientras envía. Si success, di el mensaje en UNA sola frase con la despedida. Nunca digas que WhatsApp no es posible.',
                parameters: { type: 'object', properties: {}, required: [] },
              },
            ];
          } else if (
            callContext.recruiting === true &&
            callContext.voiceAgentPrompt != null &&
            callContext.voiceAgentPrompt.trim().length > 0
          ) {
            if (agent.think == null) agent.think = {};
            agent.think.prompt = `${callContext.voiceAgentPrompt.trim()}\n\n${RECRUITING_TOOL_INSTRUCTIONS}`;
            agent.think.functions = [
              {
                name: 'getContactName',
                description:
                  'Obtiene el nombre del contacto para personalizar el saludo.',
                parameters: { type: 'object', properties: {}, required: [] },
              },
              {
                name: 'confirmProcessInterest',
                description:
                  'Llamar inmediatamente cuando el candidato acepte continuar el proceso por WhatsApp; esto envía el mensaje de WhatsApp.',
                parameters: {
                  type: 'object',
                  properties: {
                    userId: { type: 'string' },
                  },
                  required: [],
                },
              },
              {
                name: 'declineRecruiting',
                description:
                  'Marca al candidato como no interesado y finaliza la llamada.',
                parameters: {
                  type: 'object',
                  properties: {
                    userId: { type: 'string' },
                  },
                  required: [],
                },
              },
            ];
          }
          connectionAgentConfig['agent'] = agent;
          deepgramConnection.send(JSON.stringify(connectionAgentConfig));
        })();
      });

      deepgramConnection.on('message', async (data: Buffer) => {
        try {
          const messageStr = data.toString();
          const message = JSON.parse(messageStr);
          //console.log('🎤 Received from Deepgram:', message);

          if (typeof message === 'object') {
            await this.handleTextMessage(
              message,
              ws,
              deepgramConnection,
              audioProcessor.getStreamSid(),
              callContext,
              functionMap,
            );
          }
        } catch {
          // Non-JSON payloads are treated as audio; forward to Twilio.
          const currentStreamSid = audioProcessor.getStreamSid();
          if (!currentStreamSid) return;

          this.markLeadVoiceAgentSpeaking(callContext);
          ws.send(
            JSON.stringify({
              event: 'media',
              streamSid: currentStreamSid,
              media: {
                payload: data.toString('base64'),
              },
            }),
          );
        }
      });

      deepgramConnection.on('close', () => {
        console.log('🚪 Conexión con Deepgram cerrada.');
        this.clearLeadVoiceAgentSpeaking(callContext);
        void (async () => {
          // If Deepgram ends the conversation without us already hanging up,
          // still complete the CRM event and close the Twilio media stream.
          await this.emitCallTranscriptIfNeeded(callContext);
          if (!callContext.isHangingUp && callContext.pendingCallCompleted) {
            await this.emitCallCompletedSuccessfullyToCrm(
              callContext.pendingCallCompleted,
            );
            callContext.pendingCallCompleted = null;
          }

          if (callContext.pendingFarewellMark === true) {
            return;
          }
          try {
            if (ws.readyState === WebSocket.OPEN) {
              ws.close();
            }
          } catch (error) {
            console.error(
              '❌ Error closing Twilio WS after Deepgram close:',
              error,
            );
          }
        })();
      });

      deepgramConnection.on('error', (error: unknown) => {
        console.error('❌ Deepgram connection error:', error);
      });

      ws.on('message', (message: Buffer) => {
        try {
          const raw = message.toString();
          const twilioMsg = JSON.parse(raw) as {
            event?: string;
            name?: string;
            mark?: { name?: string };
            start?: {
              streamSid?: string;
              callSid?: string;
              customParameters?: Record<string, string>;
            };
          };

          if (twilioMsg.event === 'start') {
            const start = twilioMsg.start;
            if (start?.callSid != null) {
              callContext.callSid = String(start.callSid).trim();
            }
            const params = (start?.customParameters ?? {}) as Record<
              string,
              string | undefined
            >;
            const name = pickTwilioStreamStringParam(params, [
              'customer_name',
              'customerName',
            ]);
            if (name != null) {
              callContext.customer_name = name;
            }
            const flow = pickTwilioStreamStringParam(params, [
              'flowId',
              'flow_id',
              'FlowId',
            ]);
            if (flow != null) {
              callContext.flowId = flow;
            }
            const recruitingParam = pickTwilioStreamStringParam(params, [
              'recruiting',
            ]);
            const leadVoiceParam = pickTwilioStreamStringParam(params, [
              'leadVoice',
              'lead_voice',
            ]);
            const flowIdForStore = flow ?? callContext.flowId ?? '';
            if (
              recruitingParam === 'true' ||
              (flow != null && flow.startsWith('job-campaign:'))
            ) {
              callContext.recruiting = true;
              const stored =
                this.recruitingCallContextStore.peek(flowIdForStore);
              if (stored != null) {
                callContext.voiceAgentPrompt = stored.voiceAgentPrompt;
                callContext.recruiting = true;
              }
            }
            if (
              leadVoiceParam === 'true' ||
              (flow != null && flow.startsWith('lead-voice:'))
            ) {
              callContext.leadVoice = true;
              const stored =
                this.recruitingCallContextStore.peek(flowIdForStore);
              if (stored != null) {
                callContext.voiceAgentPrompt = stored.voiceAgentPrompt;
                callContext.leadVoice = stored.leadVoice === true || true;
              }
            }
            const user = pickTwilioStreamStringParam(params, [
              'customer_id',
              'candidateId',
              'candidate_id',
              'userId',
              'user_id',
            ]);
            if (user != null) {
              callContext.customer_id = user;
            }
            settleStreamMetadata?.();
            settleStreamMetadata = undefined;
          }

          if (isLeadVoiceFarewellMark(twilioMsg) && callContext.pendingFarewellMark === true) {
            this.completeLeadVoiceFarewellHangup(
              ws,
              deepgramConnection,
              callContext,
              false,
            );
          }

          const messageObj = { type: 'utf8', utf8Data: raw };
          audioProcessor.processMessage(messageObj, deepgramConnection);
        } catch (error) {
          console.error('❌ Error processing Twilio message:', error);
        }
      });

      ws.on('close', (code: number, reason: Buffer) => {
        console.log(
          '🔌 Cliente de Twilio desconectado. Code:',
          code,
          'Reason:',
          reason.toString(),
        );
        this.clearLeadVoiceAgentSpeaking(callContext);
        if (callContext.farewellMarkTimeout != null) {
          clearTimeout(callContext.farewellMarkTimeout);
          callContext.farewellMarkTimeout = undefined;
        }
        void this.emitVoiceConnectionClosedToCrm(callContext.flowId);
        deepgramConnection.close();
      });

      ws.on('error', (error: unknown) => {
        console.error('❌ Error en WebSocket de Twilio:', error);
        clearTimeout(connectionTimeout);
      });
    } catch (error) {
      console.error('❌ Error in Twilio connection handler:', error);
      clearTimeout(connectionTimeout);
    }
  }

  private async handleTextMessage(
    message: any,
    twilioWs: WebSocket,
    deepgramConnection: WebSocket,
    streamSid: string | null,
    callContext: {
      customer_name?: string;
      flowId?: string;
      customer_id?: string;
      callSid?: string;
      lastAssistantText?: string;
      /** FIFO of assistant ConversationText waiting for matching AgentAudioDone. */
      pendingAssistantAudioTexts?: string[];
      pendingCallCompleted?: Readonly<{
        flowId: string;
        candidateId: string;
      }> | null;
      shouldHangupAfterAgentAudioDone?: boolean;
      /** Recruiting: hang up after farewell TTS without classic "adiós" heuristics. */
      hangupSkipGoodbyeCheck?: boolean;
      /** True after confirm/decline until farewell AgentAudioDone finishes. */
      hangupAwaitingPostToolSpeech?: boolean;
      isHangingUp?: boolean;
      pendingFarewellMark?: boolean;
      farewellMarkTimeout?: ReturnType<typeof setTimeout>;
      leadVoice?: boolean;
      transcriptSegments: Array<{ role: string; content: string }>;
      transcriptSentToCrm: boolean;
      voicemailDetected: boolean;
      streamMetadataPromise?: Promise<void>;
      agentSpeaking?: boolean;
      agentSpeakingTimeout?: ReturnType<typeof setTimeout>;
    },
    functionMap: ReturnType<typeof createFunctionMap>,
  ): Promise<void> {
    if (message.type === 'ConversationText') {
      const role = typeof message.role === 'string' ? message.role : 'unknown';
      const rawContent = message.content;
      const content =
        typeof rawContent === 'string'
          ? rawContent.trim()
          : String(rawContent ?? '').trim();
      if (content.length > 0) {
        callContext.transcriptSegments.push({ role, content });
        if (
          !callContext.voicemailDetected &&
          this.isVoicemailTextDetected(role, content)
        ) {
          callContext.voicemailDetected = true;
          callContext.isHangingUp = true;
          this.clearLeadVoiceAgentSpeaking(callContext);
          console.log(
            '📴 Voicemail detected from conversation text. Closing call to save credits.',
          );
          await this.emitVoicemailDetectedFromConversationToCrm({
            flowId: callContext.flowId,
            candidateId: callContext.customer_id,
            callSid: callContext.callSid,
          });
          await this.emitCallTranscriptIfNeeded(callContext);
          if (
            this.voicemailDetectionConfig.closeTwilioWsOnDetected &&
            twilioWs.readyState === WebSocket.OPEN
          ) {
            twilioWs.close();
          }
          if (deepgramConnection.readyState === WebSocket.OPEN) {
            deepgramConnection.close();
          }
          return;
        }
      }
    }

    if (message.type === 'UserStartedSpeaking') {
      console.log({ callContext, streamSid });
      if (
        streamSid &&
        shouldClearTwilioOnUserStartedSpeaking(callContext.leadVoice)
      ) {
        twilioWs.send(JSON.stringify({ event: 'clear', streamSid }));
      }
    }

    if (message.type === 'ConversationText' && message.role === 'assistant') {
      const content: string = message.content ?? '';
      callContext.lastAssistantText = content;
      if (content.trim().length > 0) {
        if (callContext.pendingAssistantAudioTexts == null) {
          callContext.pendingAssistantAudioTexts = [];
        }
        callContext.pendingAssistantAudioTexts.push(content);
        if (
          callContext.hangupAwaitingPostToolSpeech === true &&
          this.isHangupFarewellText(content, callContext.leadVoice)
        ) {
          // Safety net: if AgentAudioDone never matches the farewell, still end the call.
          setTimeout(() => {
            if (callContext.isHangingUp || callContext.pendingFarewellMark === true) {
              return;
            }
            console.log('📴 Farewell hangup fallback timer fired.');
            if (callContext.leadVoice === true) {
              this.armLeadVoiceFarewellHangup(
                twilioWs,
                deepgramConnection,
                streamSid,
                callContext,
              );
              return;
            }
            callContext.isHangingUp = true;
            this.clearLeadVoiceAgentSpeaking(callContext);
            try {
              if (twilioWs.readyState === WebSocket.OPEN) twilioWs.close();
              deepgramConnection.close();
            } catch {
              // ignore
            }
          }, FAREWELL_HANGUP_FALLBACK_MS);
        }
      }
    }

    if (message.type === 'AgentAudioDone') {
      this.clearLeadVoiceAgentSpeaking(callContext);
      // Always consume the FIFO: otherwise texts spoken before the hangup flag was set
      // pile up and the farewell is never the head of the queue (call never hangs up).
      const queue = callContext.pendingAssistantAudioTexts;
      const finishedText =
        queue != null && queue.length > 0
          ? (queue.shift() ?? '')
          : (callContext.lastAssistantText ?? '');
      if (
        callContext.shouldHangupAfterAgentAudioDone &&
        !callContext.isHangingUp
      ) {
        if (callContext.hangupAwaitingPostToolSpeech === true) {
          if (!this.isHangupFarewellText(finishedText, callContext.leadVoice)) {
            // Wait until the farewell utterance's audio finishes (not an earlier split turn).
            return;
          }
          callContext.hangupAwaitingPostToolSpeech = false;
        }
        const canHangup =
          callContext.hangupSkipGoodbyeCheck === true ||
          !finishedText ||
          this.isHangupFarewellText(finishedText, callContext.leadVoice);
        if (!canHangup) {
          // Wait for Deepgram to finish and/or ensure the farewell is spoken.
          return;
        }

        callContext.shouldHangupAfterAgentAudioDone = false;
        callContext.hangupSkipGoodbyeCheck = false;
        callContext.hangupAwaitingPostToolSpeech = false;
        if (queue != null) {
          queue.length = 0;
        }

        if (callContext.leadVoice === true) {
          this.markLeadVoiceAgentSpeaking(callContext);
          this.armLeadVoiceFarewellHangup(
            twilioWs,
            deepgramConnection,
            streamSid,
            callContext,
          );
          return;
        }

        this.closeLeadVoiceCallSockets(twilioWs, deepgramConnection, callContext);
      }
    }

    if (message.type === 'FunctionCallRequest') {
      await this.handleFunctionCallRequest(
        message,
        deepgramConnection,
        callContext,
        functionMap,
      );
    }
  }

  private async handleFunctionCallRequest(
    message: any,
    deepgramConnection: WebSocket,
    callContext: {
      customer_name?: string;
      flowId?: string;
      customer_id?: string;
      callSid?: string;
      pendingAssistantAudioTexts?: string[];
      shouldHangupAfterAgentAudioDone?: boolean;
      hangupSkipGoodbyeCheck?: boolean;
      hangupAwaitingPostToolSpeech?: boolean;
      leadVoice?: boolean;
      agentSpeaking?: boolean;
      agentSpeakingTimeout?: ReturnType<typeof setTimeout>;
      transcriptSegments: Array<{ role: string; content: string }>;
      transcriptSentToCrm: boolean;
      streamMetadataPromise?: Promise<void>;
    },
    functionMap: ReturnType<typeof createFunctionMap>,
  ): Promise<void> {
    try {
      for (const functionCall of message.functions) {
        const funcName = functionCall.name;
        const funcId = functionCall.id;
        let arguments_ = JSON.parse(functionCall.arguments || '{}');
        console.log('[handleFunctionCallRequest]', {
          funcName,
          funcId,
          arguments_,
        });
        if (funcName === 'continueOnWhatsapp' && callContext.leadVoice === true) {
          this.injectLeadVoiceWhatsappHold(deepgramConnection);
          this.markLeadVoiceAgentSpeaking(callContext);
        }
        if (funcName === 'scheduleAppointment' || funcName === 'disabledUser') {
          // After the agent executes these tools, end the call once farewell audio finishes.
          callContext.shouldHangupAfterAgentAudioDone = true;
        }
        if (
          funcName === 'confirmProcessInterest' ||
          funcName === 'declineRecruiting' ||
          funcName === 'bookAdvisorSlot' ||
          funcName === 'declineInterest' ||
          funcName === 'continueOnWhatsapp'
        ) {
          // Wait for post-tool farewell speech, then hang up when that audio finishes.
          // Drop texts spoken before the tool call so the farewell is the next one matched.
          if (callContext.pendingAssistantAudioTexts != null) {
            callContext.pendingAssistantAudioTexts.length = 0;
          }
          callContext.shouldHangupAfterAgentAudioDone = true;
          callContext.hangupSkipGoodbyeCheck = true;
          callContext.hangupAwaitingPostToolSpeech = true;
        }

        if (funcName === 'getContactName') {
          arguments_ = {
            ...arguments_,
            customer_name: callContext.customer_name ?? '',
          };
        }

        let result: any;
        if (funcName === 'scheduleAppointment') {
          if (callContext.streamMetadataPromise != null) {
            await Promise.race([
              callContext.streamMetadataPromise,
              new Promise<void>((resolve) => setTimeout(resolve, 2000)),
            ]);
          }
          const scheduleArgs = arguments_ as ScheduleAppointmentParams;
          const rawFlowId = scheduleArgs.flowId;
          const rawUserId = scheduleArgs.userId;
          const flowIdFromTool =
            typeof rawFlowId === 'string' && rawFlowId.trim().length > 0
              ? rawFlowId.trim()
              : undefined;
          const userIdFromTool =
            typeof rawUserId === 'string' && rawUserId.trim().length > 0
              ? rawUserId.trim()
              : undefined;
          const customerIdFromStream =
            typeof callContext.customer_id === 'string'
              ? callContext.customer_id.trim()
              : '';
          const rawCandidateFromTool =
            typeof scheduleArgs.candidateId === 'string' &&
            scheduleArgs.candidateId.trim().length > 0
              ? scheduleArgs.candidateId.trim()
              : undefined;
          const resolvedScheduleCandidateId = this.isMongoObjectIdHex24(
            rawCandidateFromTool,
          )
            ? rawCandidateFromTool
            : this.isMongoObjectIdHex24(userIdFromTool)
              ? userIdFromTool
              : this.isMongoObjectIdHex24(customerIdFromStream)
                ? customerIdFromStream
                : (rawCandidateFromTool ??
                  userIdFromTool ??
                  callContext.customer_id);
          arguments_ = {
            ...scheduleArgs,
            flowId: flowIdFromTool ?? callContext.flowId,
            userId: resolvedScheduleCandidateId,
            candidateId: resolvedScheduleCandidateId,
          };
        }

        if (funcName === 'disabledUser') {
          if (callContext.streamMetadataPromise != null) {
            await Promise.race([
              callContext.streamMetadataPromise,
              new Promise<void>((resolve) => setTimeout(resolve, 2000)),
            ]);
          }
          const disabledArgs = arguments_ as DisabledUserParams;
          const rawFlowIdDisabled = disabledArgs.flowId;
          const rawUserIdDisabled = disabledArgs.userId;
          const flowIdFromToolDisabled =
            typeof rawFlowIdDisabled === 'string' &&
            rawFlowIdDisabled.trim().length > 0
              ? rawFlowIdDisabled.trim()
              : undefined;
          const userIdFromToolDisabled =
            typeof rawUserIdDisabled === 'string' &&
            rawUserIdDisabled.trim().length > 0
              ? rawUserIdDisabled.trim()
              : undefined;
          const customerIdFromStreamDisabled =
            typeof callContext.customer_id === 'string'
              ? callContext.customer_id.trim()
              : '';
          const rawCandidateFromToolDisabled =
            typeof disabledArgs.candidateId === 'string' &&
            disabledArgs.candidateId.trim().length > 0
              ? disabledArgs.candidateId.trim()
              : undefined;
          const resolvedDisabledCandidateId = this.isMongoObjectIdHex24(
            rawCandidateFromToolDisabled,
          )
            ? rawCandidateFromToolDisabled
            : this.isMongoObjectIdHex24(userIdFromToolDisabled)
              ? userIdFromToolDisabled
              : this.isMongoObjectIdHex24(customerIdFromStreamDisabled)
                ? customerIdFromStreamDisabled
                : (rawCandidateFromToolDisabled ??
                  userIdFromToolDisabled ??
                  callContext.customer_id);
          arguments_ = {
            ...disabledArgs,
            flowId: flowIdFromToolDisabled ?? callContext.flowId,
            userId: resolvedDisabledCandidateId,
            candidateId: resolvedDisabledCandidateId,
          };
        }

        if (funcName in functionMap) {
          result = await (functionMap as any)[funcName](arguments_);
        } else {
          result = { error: `Unknown function: ${funcName}` };
        }

        const functionResult = {
          type: 'FunctionCallResponse',
          id: funcId,
          name: funcName,
          content: JSON.stringify(result),
        };

        deepgramConnection.send(JSON.stringify(functionResult));
      }
    } catch (error) {
      console.error('Error calling function:', error);
      const errorResult = {
        type: 'FunctionCallResponse',
        id: 'unknown',
        name: 'unknown',
        content: JSON.stringify({
          error: `Function call failed with: ${error}`,
        }),
      };
      deepgramConnection.send(JSON.stringify(errorResult));
    }
  }

  /** Holds caller audio while a lead-voice agent utterance is playing. */
  private markLeadVoiceAgentSpeaking(callContext: {
    leadVoice?: boolean;
    agentSpeaking?: boolean;
    agentSpeakingTimeout?: ReturnType<typeof setTimeout>;
  }): void {
    if (!shouldSuppressLeadVoiceBargeIn(callContext.leadVoice)) {
      return;
    }
    callContext.agentSpeaking = true;
    if (callContext.agentSpeakingTimeout != null) {
      clearTimeout(callContext.agentSpeakingTimeout);
    }
    callContext.agentSpeakingTimeout = setTimeout(() => {
      callContext.agentSpeaking = false;
      callContext.agentSpeakingTimeout = undefined;
    }, LEAD_VOICE_AGENT_SPEAKING_FALLBACK_MS);
  }

  /** Resumes listening after the agent finishes, hangs up, or the socket closes. */
  private clearLeadVoiceAgentSpeaking(callContext: {
    agentSpeaking?: boolean;
    agentSpeakingTimeout?: ReturnType<typeof setTimeout>;
  }): void {
    callContext.agentSpeaking = false;
    if (callContext.agentSpeakingTimeout != null) {
      clearTimeout(callContext.agentSpeakingTimeout);
      callContext.agentSpeakingTimeout = undefined;
    }
  }

  /** Speaks the hold line while the WhatsApp welcome is being sent. */
  private injectLeadVoiceWhatsappHold(deepgramConnection: WebSocket): void {
    if (deepgramConnection.readyState !== WebSocket.OPEN) {
      return;
    }
    deepgramConnection.send(JSON.stringify(buildLeadVoiceHoldInjectMessage()));
  }

  /** Waits for Twilio to finish playing the farewell before closing the call. */
  private armLeadVoiceFarewellHangup(
    twilioWs: WebSocket,
    deepgramConnection: WebSocket,
    streamSid: string | null,
    callContext: {
      pendingFarewellMark?: boolean;
      farewellMarkTimeout?: ReturnType<typeof setTimeout>;
      isHangingUp?: boolean;
      agentSpeaking?: boolean;
      agentSpeakingTimeout?: ReturnType<typeof setTimeout>;
    },
  ): void {
    if (streamSid == null || twilioWs.readyState !== WebSocket.OPEN) {
      this.closeLeadVoiceCallSockets(twilioWs, deepgramConnection, callContext);
      return;
    }
    callContext.pendingFarewellMark = true;
    twilioWs.send(JSON.stringify(buildLeadVoiceFarewellMarkMessage(streamSid)));
    if (callContext.farewellMarkTimeout != null) {
      clearTimeout(callContext.farewellMarkTimeout);
    }
    callContext.farewellMarkTimeout = setTimeout(() => {
      this.completeLeadVoiceFarewellHangup(
        twilioWs,
        deepgramConnection,
        callContext,
        true,
      );
    }, LEAD_VOICE_FAREWELL_MARK_TIMEOUT_MS);
  }

  /** Completes hangup after the farewell mark echo or the playback timeout. */
  private completeLeadVoiceFarewellHangup(
    twilioWs: WebSocket,
    deepgramConnection: WebSocket,
    callContext: {
      pendingFarewellMark?: boolean;
      farewellMarkTimeout?: ReturnType<typeof setTimeout>;
      isHangingUp?: boolean;
      agentSpeaking?: boolean;
      agentSpeakingTimeout?: ReturnType<typeof setTimeout>;
    },
    timedOut: boolean,
  ): void {
    if (
      !isLeadVoiceFarewellHangupReady({
        pendingFarewellMark: callContext.pendingFarewellMark === true,
        markReceived: timedOut === false,
        timedOut,
      })
    ) {
      return;
    }
    callContext.pendingFarewellMark = false;
    if (callContext.farewellMarkTimeout != null) {
      clearTimeout(callContext.farewellMarkTimeout);
      callContext.farewellMarkTimeout = undefined;
    }
    this.closeLeadVoiceCallSockets(twilioWs, deepgramConnection, callContext);
  }

  /** Closes the media sockets after the goodbye has finished. */
  private closeLeadVoiceCallSockets(
    twilioWs: WebSocket,
    deepgramConnection: WebSocket,
    callContext: {
      isHangingUp?: boolean;
      agentSpeaking?: boolean;
      agentSpeakingTimeout?: ReturnType<typeof setTimeout>;
    },
  ): void {
    callContext.isHangingUp = true;
    this.clearLeadVoiceAgentSpeaking(callContext);
    try {
      if (twilioWs.readyState === WebSocket.OPEN) {
        twilioWs.close();
      }
    } catch (error) {
      console.error('❌ Error closing Twilio WS after farewell playback:', error);
    }
    try {
      deepgramConnection.close();
    } catch {
      // ignore
    }
  }
}
