// Queue module public surface.
export { queueRoutes } from './queue.routes.js';
export {
  computePosition,
  getQueueStatus,
  heartbeat,
  joinQueue,
  leaveQueue,
  verifyAdmission,
} from './queue.service.js';
export type { PositionInfo, QueueUser } from './queue.service.js';
