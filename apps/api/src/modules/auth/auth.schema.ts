// Auth request schemas: reuse shared Zod schemas, add OpenAPI JSON schema.
import { registerSchema, loginSchema } from '@ticketrush/shared';

export { registerSchema, loginSchema };

export const registerBodyJsonSchema = {
  type: 'object',
  required: ['fullName', 'email', 'password'],
  additionalProperties: false,
  properties: {
    fullName: { type: 'string', minLength: 2, maxLength: 120 },
    email: { type: 'string', format: 'email', maxLength: 255 },
    password: {
      type: 'string',
      minLength: 8,
      maxLength: 128,
      description: 'Min 8 chars, at least one letter and one digit',
    },
  },
} as const;

export const loginBodyJsonSchema = {
  type: 'object',
  required: ['email', 'password'],
  additionalProperties: false,
  properties: {
    email: { type: 'string', format: 'email' },
    password: { type: 'string', minLength: 1, maxLength: 128 },
  },
} as const;

// All responses go through sendSuccess() (docs/06 §1.2 envelope); the JSON
// schema must describe the envelope or fast-json-stringify strips the fields.
export const envelopeJsonSchema = (dataSchema: Record<string, unknown>) => ({
  type: 'object',
  required: ['success', 'data'],
  properties: {
    success: { type: 'boolean' },
    data: dataSchema,
    meta: { type: 'object' },
  },
});

export const userJsonSchema = {
  type: 'object',
  properties: {
    id: { type: 'string', format: 'uuid' },
    email: { type: 'string', format: 'email' },
    fullName: { type: 'string' },
    role: { type: 'string', enum: ['USER', 'ADMIN'] },
    createdAt: { type: 'string', format: 'date-time' },
  },
} as const;
