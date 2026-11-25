// Notifications JSON schemas (docs/06_API_SPEC.md §9).

export const listQueryJsonSchema = {
  type: 'object',
  properties: {
    page: { type: 'integer', minimum: 1, default: 1 },
    limit: { type: 'integer', minimum: 1, maximum: 50, default: 10 },
    unreadOnly: { type: 'boolean' },
  },
} as const;

export const notificationIdParamsJsonSchema = {
  type: 'object',
  required: ['notificationId'],
  properties: { notificationId: { type: 'string', format: 'uuid' } },
} as const;

export const markReadBodyJsonSchema = {
  type: 'object',
  additionalProperties: false,
  properties: {},
} as const;

export const updatePreferencesBodyJsonSchema = {
  type: 'object',
  required: ['webPushEnabled', 'emailEnabled', 'inAppEnabled'],
  additionalProperties: false,
  properties: {
    webPushEnabled: { type: 'boolean' },
    emailEnabled: { type: 'boolean' },
    inAppEnabled: { type: 'boolean' },
  },
} as const;

export const subscribeBodyJsonSchema = {
  type: 'object',
  required: ['endpoint', 'keys'],
  additionalProperties: false,
  properties: {
    endpoint: { type: 'string', format: 'uri' },
    keys: {
      type: 'object',
      required: ['p256dh', 'auth'],
      additionalProperties: false,
      properties: {
        p256dh: { type: 'string', minLength: 1 },
        auth: { type: 'string', minLength: 1 },
      },
    },
  },
} as const;

export const unsubscribeBodyJsonSchema = {
  type: 'object',
  required: ['endpoint'],
  additionalProperties: false,
  properties: {
    endpoint: { type: 'string', minLength: 1 },
  },
} as const;

export interface ListNotificationsQuery {
  page?: number;
  limit?: number;
  unreadOnly?: boolean;
}

export interface UpdatePreferencesBody {
  webPushEnabled: boolean;
  emailEnabled: boolean;
  inAppEnabled: boolean;
}

export interface SubscribePushBody {
  endpoint: string;
  keys: { p256dh: string; auth: string };
}

export interface UnsubscribePushBody {
  endpoint: string;
}
