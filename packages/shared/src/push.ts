import { z } from 'zod';

/** What a browser's PushManager.subscribe() returns (toJSON), as the PWA sends it. */
export const pushSubscriptionInputSchema = z.object({
  endpoint: z.url({ protocol: /^https$/ }).max(2048),
  keys: z.object({
    // Uncompressed P-256 public key (65 bytes) and 16-byte auth secret, base64url.
    p256dh: z.string().regex(/^[A-Za-z0-9_-]{86,88}={0,2}$/),
    auth: z.string().regex(/^[A-Za-z0-9_-]{21,24}={0,2}$/),
  }),
});
export type PushSubscriptionInput = z.infer<typeof pushSubscriptionInputSchema>;

export const pushKeySchema = z.object({ publicKey: z.string() });

/** The payload the service worker turns into a notification. */
export const pushPayloadSchema = z.object({
  title: z.string(),
  body: z.string(),
  /** Hash route to open (#/p/<id>/chat). */
  url: z.string().regex(/^#\//),
  /** Replaces an earlier notice with the same tag (one per project). */
  tag: z.string(),
});
export type PushPayload = z.infer<typeof pushPayloadSchema>;
