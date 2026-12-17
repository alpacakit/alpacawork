/**
 * The HTTP hook contract shared by the receiver and clients: one path shape, one retry-key header, one set of
 * successful statuses. The receiver accepts the standard Webhook delivery header `Webhook-Id` as a fallback;
 * clients send `Idempotency-Key`.
 */
export const AUTOMATION_HOOK_NAMESPACE = '/hooks';
export const AUTOMATION_HOOK_PATH = /^\/hooks\/([A-Za-z0-9_-]{43})$/;
export const AUTOMATION_HOOK_KEY_HEADER = 'Idempotency-Key';
/** The standard Webhook delivery ID header, accepted alongside Idempotency-Key. */
export const AUTOMATION_HOOK_WEBHOOK_ID_HEADER = 'Webhook-Id';
export const AUTOMATION_HOOK_KEY_MAX = 512;
export const AUTOMATION_HOOK_STATUS = { received: 202, duplicate: 200, disabled: 204 } as const;
