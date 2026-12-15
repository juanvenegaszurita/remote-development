import { z } from 'zod';
import { diffSummarySchema } from './changes.js';
import { deployStatusSchema } from './deploy.js';
import { streamEventSchema } from './events.js';
import { messageDtoSchema, sessionDtoSchema, turnStatusSchema } from './sessions.js';
import { workflowRunDtoSchema } from './workflows.js';

/** Longest message the PWA may send in one turn (characters). */
export const MAX_USER_MESSAGE_LENGTH = 100_000;

/** PWA → server, one JSON object per WebSocket frame. */
export const clientMessageSchema = z.discriminatedUnion('type', [
  z.object({
    type: z.literal('user_message'),
    text: z.string().trim().min(1).max(MAX_USER_MESSAGE_LENGTH),
  }),
  z.object({ type: z.literal('stop') }),
]);
export type ClientMessage = z.infer<typeof clientMessageSchema>;

/** How a turn ended, without stderr or parser internals. */
export const turnSummarySchema = z.object({
  status: turnStatusSchema,
  exitCode: z.number().int().nullable(),
  claudeSessionId: z.string().nullable(),
  error: z.string().optional(),
});
export type TurnSummary = z.infer<typeof turnSummarySchema>;

export const socketErrorCodeSchema = z.enum([
  'invalid_message',
  'project_not_found',
  'project_not_ready',
  'session_not_found',
  'empty_message',
  'turn_crashed',
]);

/** Server → PWA. */
export const serverMessageSchema = z.discriminatedUnion('type', [
  /** First frame after connecting: stored history plus the running turn, if any. */
  z.object({
    type: z.literal('snapshot'),
    session: sessionDtoSchema,
    messages: z.array(messageDtoSchema),
    runningTurnId: z.string().nullable(),
  }),
  z.object({ type: z.literal('turn_queued'), turnId: z.string(), position: z.number().int() }),
  z.object({ type: z.literal('turn_started'), turnId: z.string() }),
  /** A live CLI event (text_delta, tool_use...) of the turn, as the parser produced it. */
  z.object({ type: z.literal('stream'), turnId: z.string(), event: streamEventSchema }),
  /** A chat message stored or updated (a tool message is sent again with its result). */
  z.object({ type: z.literal('message'), message: messageDtoSchema }),
  z.object({ type: z.literal('turn_finished'), turnId: z.string(), outcome: turnSummarySchema }),
  /** After every turn of the project (any session): what changed since the last publish. */
  z.object({ type: z.literal('diff_updated'), diff: diffSummarySchema }),
  /** While a publish deploys in Coolify: every change of its state. */
  z.object({ type: z.literal('deploy_status'), deploy: deployStatusSchema }),
  /** A Spec-Driven feature of the project changed (phase, status, tasks). */
  z.object({ type: z.literal('workflow_updated'), workflow: workflowRunDtoSchema }),
  z.object({
    type: z.literal('error'),
    code: socketErrorCodeSchema,
    /** In Spanish, ready for the UI. */
    message: z.string(),
  }),
]);
export type ServerMessage = z.infer<typeof serverMessageSchema>;

/** Close code of a session socket whose access ended (logout, expired session or Access token). */
export const SOCKET_CLOSE_UNAUTHORIZED = 4401;
/** The session's project was archived, or is no longer shared with this person: do not reconnect. */
export const SOCKET_CLOSE_GONE = 4410;
/** The conversation was deleted (here or on another device): open another one. */
export const SOCKET_CLOSE_SESSION_GONE = 4404;
