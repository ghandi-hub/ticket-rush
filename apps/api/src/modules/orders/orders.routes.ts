// Order & payment routes (docs/06_API_SPEC.md §7).
import type { FastifyInstance } from 'fastify';
import { sendSuccess } from '../../lib/envelope.js';
import { requireAuth, requireRole } from '../auth/auth.middleware.js';
import { requireIdempotencyKey } from '../queue/queue.schema.js';
import {
  adminListOrders,
  cancelOrder,
  checkout,
  getOrder,
  listOrders,
} from './orders.service.js';
import { refundSimulate, simulatePayment } from './payments.service.js';
import {
  adminListOrdersQueryJsonSchema,
  checkoutBodyJsonSchema,
  listOrdersQueryJsonSchema,
  orderIdParamsJsonSchema,
  paymentIdParamsJsonSchema,
  refundSimulateBodyJsonSchema,
  simulatePaymentBodyJsonSchema,
  type CheckoutInput,
  type ListOrdersQuery,
  type RefundSimulateInput,
  type SimulatePaymentInput,
} from './orders.schema.js';

const rlMax = (base: number) => (process.env.LOAD_TEST_MODE === 'true' ? base * 10_000 : base);

export async function orderRoutes(app: FastifyInstance): Promise<void> {
  app.post(
    '/orders/checkout',
    {
      preHandler: requireAuth,
      schema: { body: checkoutBodyJsonSchema },
      config: { rateLimit: { max: rlMax(15), timeWindow: '1 minute' } },
    },
    async (req, reply) => {
      const idempotencyKey = requireIdempotencyKey(req);
      const response = await checkout({
        userId: req.user!.id,
        role: req.user!.role,
        body: req.body as CheckoutInput,
        idempotencyKey,
        correlationId: req.id,
      });
      void reply.status(response.statusCode);
      return reply.send(response.body);
    },
  );

  app.get(
    '/orders',
    {
      preHandler: requireAuth,
      schema: { querystring: listOrdersQueryJsonSchema },
    },
    async (req, reply) => {
      const query = (req.query ?? {}) as ListOrdersQuery;
      const result = await listOrders(req.user!.id, {
        page: query.page ?? 1,
        limit: query.limit ?? 10,
        status: query.status,
      });
      return sendSuccess(reply, result);
    },
  );

  app.get(
    '/orders/:orderId',
    {
      preHandler: requireAuth,
      schema: { params: orderIdParamsJsonSchema },
    },
    async (req, reply) => {
      const { orderId } = req.params as { orderId: string };
      const result = await getOrder(req.user!.id, req.user!.role, orderId);
      return sendSuccess(reply, result);
    },
  );

  app.post(
    '/orders/:orderId/cancel',
    {
      preHandler: requireAuth,
      schema: { params: orderIdParamsJsonSchema },
      config: { rateLimit: { max: rlMax(15), timeWindow: '1 minute' } },
    },
    async (req, reply) => {
      const { orderId } = req.params as { orderId: string };
      const result = await cancelOrder(req.user!.id, req.user!.role, orderId, req.id);
      return sendSuccess(reply, result);
    },
  );

  app.post(
    '/payments/simulate',
    {
      preHandler: requireAuth,
      schema: { body: simulatePaymentBodyJsonSchema },
      config: { rateLimit: { max: rlMax(15), timeWindow: '1 minute' } },
    },
    async (req, reply) => {
      const idempotencyKey = requireIdempotencyKey(req);
      const response = await simulatePayment({
        userId: req.user!.id,
        role: req.user!.role,
        body: req.body as SimulatePaymentInput,
        idempotencyKey,
        correlationId: req.id,
      });
      void reply.status(response.statusCode);
      return reply.send(response.body);
    },
  );

  app.post(
    '/payments/:paymentId/refund-simulate',
    {
      preHandler: [requireAuth, requireRole('ADMIN')],
      schema: { params: paymentIdParamsJsonSchema, body: refundSimulateBodyJsonSchema },
      config: { rateLimit: { max: rlMax(15), timeWindow: '1 minute' } },
    },
    async (req, reply) => {
      const idempotencyKey = requireIdempotencyKey(req);
      const { paymentId } = req.params as { paymentId: string };
      const response = await refundSimulate({
        adminUserId: req.user!.id,
        paymentId,
        body: req.body as RefundSimulateInput,
        idempotencyKey,
        correlationId: req.id,
      });
      void reply.status(response.statusCode);
      return reply.send(response.body);
    },
  );

  app.get(
    '/admin/orders',
    {
      preHandler: [requireAuth, requireRole('ADMIN')],
      schema: { querystring: adminListOrdersQueryJsonSchema },
    },
    async (req, reply) => {
      const query = (req.query ?? {}) as ListOrdersQuery & { eventId?: string };
      const result = await adminListOrders({
        page: query.page ?? 1,
        limit: query.limit ?? 10,
        status: query.status,
        eventId: query.eventId,
      });
      return sendSuccess(reply, result);
    },
  );
}
