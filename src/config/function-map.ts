import type { FunctionMap } from '../types';

/** Params for getContactName (injected from call context; agent may call with no args). */
export interface GetContactNameParams {
  customer_name?: string;
}

/** Params for disabledUser (from agent function call; gateway may inject flowId/candidateId from stream). */
export interface DisabledUserParams {
  userId: string;
  flowId?: string;
  candidateId?: string;
}

/** Params for scheduleAppointment (from agent function call). */
export interface ScheduleAppointmentParams {
  userId: string;
  flowId?: string;
  candidateId?: string;
}

/** Params for confirmProcessInterest (recruiting). */
export interface ConfirmProcessInterestParams {
  userId?: string;
  flowId?: string;
  candidateId?: string;
}

/** Params for declineRecruiting. */
export interface DeclineRecruitingParams {
  userId?: string;
  flowId?: string;
  candidateId?: string;
}

/** Params for bookAdvisorSlot (lead-voice). */
export interface BookAdvisorSlotParams {
  scheduledAt?: string;
  flowId?: string;
  candidateId?: string;
  userId?: string;
}

/** Params for declineInterest (lead-voice). */
export interface DeclineInterestParams {
  reason?: string;
  flowId?: string;
  candidateId?: string;
  userId?: string;
}

/** Params for continueOnWhatsapp (lead-voice). */
export interface ContinueOnWhatsappParams {
  flowId?: string;
  candidateId?: string;
  userId?: string;
}

/** Params for setBuyerMotivation (lead-voice). */
export interface SetBuyerMotivationParams {
  motivation?: string;
  flowId?: string;
  candidateId?: string;
  userId?: string;
}

/** Params for setPaymentMethod (lead-voice). */
export interface SetPaymentMethodParams {
  paymentMethod?: string;
  flowId?: string;
  candidateId?: string;
  userId?: string;
}

/** Params for listAdvisorSlots (lead-voice). */
export interface ListAdvisorSlotsParams {
  period?: string;
  dayPreference?: string;
  requestedDate?: string;
  preferredTime?: string;
  flowId?: string;
  candidateId?: string;
  userId?: string;
}

export type EmitCallCompletedSuccessfully = (
  input: Readonly<{
    flowId: string;
    candidateId: string;
  }>,
) => Promise<void>;

/** Fired when the agent calls `scheduleAppointment`; triggers `send.confirmar_capacitacion` in the monolith immediately. */
export type EmitRequestConfirmarCapacitacion = (
  input: Readonly<{
    flowId: string;
    candidateId: string;
  }>,
) => Promise<void>;

/** Fired when the agent calls `disabledUser` so the monolith can log `call.user_declined_onboarding`. */
export type EmitUserDeclinedDuringCall = (
  input: Readonly<{
    flowId: string;
    candidateId: string;
  }>,
) => Promise<void>;

export type BookAdvisorSlotFn = (
  input: Readonly<{
    sessionId: string;
    flowId: string;
    scheduledAt: string;
  }>,
) => Promise<{
  readonly success: boolean;
  readonly message: string;
  readonly scheduledAt?: string;
  readonly advisorName?: string;
}>;

export type DeclineInterestFn = (
  input: Readonly<{
    sessionId: string;
    flowId: string;
    reason?: string;
  }>,
) => Promise<{ readonly success: boolean; readonly message: string }>;

export type ContinueOnWhatsappFn = (
  input: Readonly<{
    sessionId: string;
    flowId: string;
  }>,
) => Promise<{ readonly success: boolean; readonly message: string }>;

export type SetBuyerMotivationFn = (
  input: Readonly<{
    sessionId: string;
    flowId: string;
    motivation: string;
  }>,
) => Promise<{
  readonly success: boolean;
  readonly message: string;
  readonly motivation?: string;
}>;

export type SetPaymentMethodFn = (
  input: Readonly<{
    sessionId: string;
    flowId: string;
    paymentMethod: string;
  }>,
) => Promise<{
  readonly success: boolean;
  readonly message: string;
  readonly paymentMethod?: string;
}>;

export type ListAdvisorSlotsFn = (
  input: Readonly<{
    sessionId: string;
    flowId: string;
    period: string;
    dayPreference: string;
    requestedDate?: string;
    preferredTime?: string;
  }>,
) => Promise<{
  readonly success: boolean;
  readonly message: string;
  readonly slots: readonly {
    readonly scheduledAt: string;
    readonly label: string;
  }[];
}>;

export type CreateFunctionMapDeps = Readonly<{
  emitCallCompletedSuccessfully: EmitCallCompletedSuccessfully;
  emitRequestConfirmarCapacitacion: EmitRequestConfirmarCapacitacion;
  emitUserDeclinedDuringCall: EmitUserDeclinedDuringCall;
  /** Live Twilio stream context when the model omits ids or the call races `start`. */
  getScheduleContext?: () => Readonly<{
    flowId?: string;
    candidateId?: string;
  }>;
  /** When true, scheduleAppointment maps to confirmProcessInterest for recruiting. */
  isRecruiting?: () => boolean;
  isLeadVoice?: () => boolean;
  bookAdvisorSlot?: BookAdvisorSlotFn;
  declineInterest?: DeclineInterestFn;
  continueOnWhatsapp?: ContinueOnWhatsappFn;
  setBuyerMotivation?: SetBuyerMotivationFn;
  setPaymentMethod?: SetPaymentMethodFn;
  listAdvisorSlots?: ListAdvisorSlotsFn;
}>;

function coalesceTrimmedId(
  primary: string | undefined,
  fallback: string | undefined,
): string {
  const a = typeof primary === 'string' ? primary.trim() : '';
  if (a.length > 0) return a;
  const b = typeof fallback === 'string' ? fallback.trim() : '';
  return b;
}

/** Mongo ObjectId string from this stack is always 24 hex chars (avoids LLM passing a display name as id). */
function isMongoObjectIdHex24(value: string | undefined): boolean {
  const v = typeof value === 'string' ? value.trim() : '';
  return v.length === 24 && /^[a-fA-F0-9]{24}$/.test(v);
}

function pickScheduleCandidateIdForCrm(
  argsCandidateId: string | undefined,
  argsUserId: string | undefined,
  ctxCandidateId: string | undefined,
): string {
  const fromArgsCandidate =
    typeof argsCandidateId === 'string' ? argsCandidateId.trim() : '';
  if (isMongoObjectIdHex24(fromArgsCandidate)) {
    return fromArgsCandidate;
  }
  const fromArgsUser = typeof argsUserId === 'string' ? argsUserId.trim() : '';
  if (isMongoObjectIdHex24(fromArgsUser)) {
    return fromArgsUser;
  }
  const fromCtx =
    typeof ctxCandidateId === 'string' ? ctxCandidateId.trim() : '';
  if (isMongoObjectIdHex24(fromCtx)) {
    return fromCtx;
  }
  return coalesceTrimmedId(
    argsCandidateId,
    coalesceTrimmedId(argsUserId, ctxCandidateId),
  );
}

function parseLeadVoiceSessionId(flowId: string): string | null {
  const prefix = 'lead-voice:';
  if (!flowId.startsWith(prefix)) {
    return null;
  }
  const sessionId = flowId.slice(prefix.length).trim();
  return sessionId.length > 0 ? sessionId : null;
}

export function createFunctionMap(deps: CreateFunctionMapDeps): FunctionMap {
  return {
    getContactName(args: GetContactNameParams) {
      const name = args?.customer_name?.trim() || 'invitado';
      console.log('[getContactName] called, CONTACT_NAME:', name);
      return { contactName: name, CONTACT_NAME: name };
    },

    async disabledUser(args: DisabledUserParams) {
      console.log('[disabledUser] called with params:', args);
      const ctx = deps.getScheduleContext?.() ?? {};
      const flowId = coalesceTrimmedId(args?.flowId, ctx.flowId);
      const candidateId = pickScheduleCandidateIdForCrm(
        args?.candidateId,
        args?.userId,
        ctx.candidateId,
      );
      if (flowId.length > 0 && candidateId.length > 0) {
        await deps.emitUserDeclinedDuringCall({ candidateId, flowId });
      } else {
        console.warn(
          '[disabledUser] skipping CRM decline event: missing flowId or candidateId (Twilio <Parameter>: flowId; customer_id / candidateId)',
          { flowId, candidateId, args, ctx },
        );
      }
      return { success: true, message: 'Usuario marcado como desinteresado.' };
    },

    async scheduleAppointment(args: ScheduleAppointmentParams) {
      console.log('[scheduleAppointment] called with params:', args);
      const ctx = deps.getScheduleContext?.() ?? {};
      const flowId = coalesceTrimmedId(args?.flowId, ctx.flowId);
      const candidateId = pickScheduleCandidateIdForCrm(
        args?.candidateId,
        args?.userId,
        ctx.candidateId,
      );
      if (flowId.length > 0 && candidateId.length > 0) {
        if (deps.isRecruiting?.() === true) {
          await deps.emitCallCompletedSuccessfully({ candidateId, flowId });
        } else {
          await deps.emitRequestConfirmarCapacitacion({ candidateId, flowId });
        }
      } else {
        console.warn(
          '[scheduleAppointment] skipping CRM signals: missing flowId or candidateId (Twilio <Parameter>: flowId; customer_id / candidateId)',
          { flowId, candidateId, args, ctx },
        );
      }
      return { success: true, message: 'Cita agendada para la capacitación.' };
    },

    async confirmProcessInterest(args: ConfirmProcessInterestParams) {
      console.log('[confirmProcessInterest] called with params:', args);
      const ctx = deps.getScheduleContext?.() ?? {};
      const flowId = coalesceTrimmedId(args?.flowId, ctx.flowId);
      const candidateId = pickScheduleCandidateIdForCrm(
        args?.candidateId,
        args?.userId,
        ctx.candidateId,
      );
      if (flowId.length > 0 && candidateId.length > 0) {
        await deps.emitCallCompletedSuccessfully({ candidateId, flowId });
      }
      return {
        success: true,
        message: 'Interés confirmado; el proceso continúa por WhatsApp.',
      };
    },

    async declineRecruiting(args: DeclineRecruitingParams) {
      console.log('[declineRecruiting] called with params:', args);
      const ctx = deps.getScheduleContext?.() ?? {};
      const flowId = coalesceTrimmedId(args?.flowId, ctx.flowId);
      const candidateId = pickScheduleCandidateIdForCrm(
        args?.candidateId,
        args?.userId,
        ctx.candidateId,
      );
      if (flowId.length > 0 && candidateId.length > 0) {
        await deps.emitUserDeclinedDuringCall({ candidateId, flowId });
      }
      return {
        success: true,
        message: 'Candidato marcado como no interesado.',
      };
    },

    async setBuyerMotivation(args: SetBuyerMotivationParams) {
      console.log('[setBuyerMotivation] called with params:', args);
      const ctx = deps.getScheduleContext?.() ?? {};
      const flowId = coalesceTrimmedId(args?.flowId, ctx.flowId);
      const motivation =
        typeof args?.motivation === 'string' ? args.motivation.trim() : '';
      const sessionId = parseLeadVoiceSessionId(flowId);
      if (
        deps.setBuyerMotivation == null ||
        sessionId == null ||
        motivation.length === 0 ||
        flowId.length === 0
      ) {
        return { success: false, message: 'No se pudo guardar la motivación.' };
      }
      return deps.setBuyerMotivation({ sessionId, flowId, motivation });
    },

    async setPaymentMethod(args: SetPaymentMethodParams) {
      console.log('[setPaymentMethod] called with params:', args);
      const ctx = deps.getScheduleContext?.() ?? {};
      const flowId = coalesceTrimmedId(args?.flowId, ctx.flowId);
      const paymentMethod =
        typeof args?.paymentMethod === 'string'
          ? args.paymentMethod.trim()
          : '';
      const sessionId = parseLeadVoiceSessionId(flowId);
      if (
        deps.setPaymentMethod == null ||
        sessionId == null ||
        paymentMethod.length === 0 ||
        flowId.length === 0
      ) {
        return {
          success: false,
          message: 'No se pudo guardar la forma de pago.',
        };
      }
      return deps.setPaymentMethod({ sessionId, flowId, paymentMethod });
    },

    async listAdvisorSlots(args: ListAdvisorSlotsParams) {
      console.log('[listAdvisorSlots] called with params:', args);
      const ctx = deps.getScheduleContext?.() ?? {};
      const flowId = coalesceTrimmedId(args?.flowId, ctx.flowId);
      const period = typeof args?.period === 'string' ? args.period.trim() : '';
      const dayPreference =
        typeof args?.dayPreference === 'string'
          ? args.dayPreference.trim()
          : '';
      const requestedDate =
        typeof args?.requestedDate === 'string'
          ? args.requestedDate.trim()
          : undefined;
      const preferredTime =
        typeof args?.preferredTime === 'string'
          ? args.preferredTime.trim()
          : undefined;
      const sessionId = parseLeadVoiceSessionId(flowId);
      if (
        deps.listAdvisorSlots == null ||
        sessionId == null ||
        period.length === 0 ||
        dayPreference.length === 0 ||
        flowId.length === 0
      ) {
        return {
          success: false,
          message: 'No se pudieron listar horarios.',
          slots: [],
        };
      }
      return deps.listAdvisorSlots({
        sessionId,
        flowId,
        period,
        dayPreference,
        requestedDate,
        preferredTime,
      });
    },

    async bookAdvisorSlot(args: BookAdvisorSlotParams) {
      console.log('[bookAdvisorSlot] called with params:', args);
      const ctx = deps.getScheduleContext?.() ?? {};
      const flowId = coalesceTrimmedId(args?.flowId, ctx.flowId);
      const candidateId = pickScheduleCandidateIdForCrm(
        args?.candidateId,
        args?.userId,
        ctx.candidateId,
      );
      const scheduledAt =
        typeof args?.scheduledAt === 'string' ? args.scheduledAt.trim() : '';
      const sessionId = parseLeadVoiceSessionId(flowId);
      if (
        deps.bookAdvisorSlot == null ||
        sessionId == null ||
        scheduledAt.length === 0 ||
        flowId.length === 0
      ) {
        return {
          success: false,
          message: 'No se pudo agendar: faltan datos de la llamada.',
        };
      }
      const result = await deps.bookAdvisorSlot({
        sessionId,
        flowId,
        scheduledAt,
      });
      if (result.success && candidateId.length > 0) {
        await deps.emitCallCompletedSuccessfully({ candidateId, flowId });
      }
      return result;
    },

    async declineInterest(args: DeclineInterestParams) {
      console.log('[declineInterest] called with params:', args);
      const ctx = deps.getScheduleContext?.() ?? {};
      const flowId = coalesceTrimmedId(args?.flowId, ctx.flowId);
      const candidateId = pickScheduleCandidateIdForCrm(
        args?.candidateId,
        args?.userId,
        ctx.candidateId,
      );
      const sessionId = parseLeadVoiceSessionId(flowId);
      if (
        deps.declineInterest != null &&
        sessionId != null &&
        flowId.length > 0
      ) {
        await deps.declineInterest({
          sessionId,
          flowId,
          reason: args?.reason,
        });
      }
      if (flowId.length > 0 && candidateId.length > 0) {
        await deps.emitUserDeclinedDuringCall({ candidateId, flowId });
      }
      return { success: true, message: 'Lead marcado como no interesado.' };
    },

    async continueOnWhatsapp(args: ContinueOnWhatsappParams) {
      console.log('[continueOnWhatsapp] called with params:', args);
      const ctx = deps.getScheduleContext?.() ?? {};
      const flowId = coalesceTrimmedId(args?.flowId, ctx.flowId);
      const sessionId = parseLeadVoiceSessionId(flowId);
      if (
        deps.continueOnWhatsapp == null ||
        sessionId == null ||
        flowId.length === 0
      ) {
        return {
          success: false,
          message: 'No se pudo continuar por WhatsApp: faltan datos de la llamada.',
        };
      }
      return deps.continueOnWhatsapp({ sessionId, flowId });
    },
  };
}

// Default map (no-op emitter). Used by any legacy/unused websocket handler code.
export const FUNCTION_MAP: FunctionMap = createFunctionMap({
  emitCallCompletedSuccessfully: async () => {
    // intentionally empty
  },
  emitRequestConfirmarCapacitacion: async () => {
    // intentionally empty
  },
  emitUserDeclinedDuringCall: async () => {
    // intentionally empty
  },
  getScheduleContext: () => ({}),
});
