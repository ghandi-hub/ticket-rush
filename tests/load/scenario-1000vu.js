// docs/16 §3 Skenario B: load scenario with 1000 VUs.
import http from 'k6/http';
import { buyerJourney } from './lib.js';

export const options = {
  scenarios: {
    ticketrush: {
      executor: 'ramping-vus',
      startVUs: 0,
      stages: [{ duration: '60s', target: 1000 }, { duration: '5m', target: 1000 }, { duration: '60s', target: 0 }],
      gracefulRampDown: '30s',
    },
  },
  thresholds: {
    http_req_failed: ['rate<0.01'],
    'http_req_duration{endpoint:events}': ['p(95)<150'],

    'http_req_duration{endpoint:queue_status}': ['p(95)<250'],
    'http_req_duration{endpoint:reservations}': ['p(95)<800'],
  },
};

// 409 is a valid business response while competing for scarce seats (docs/16 §3).
http.setResponseCallback(http.expectedStatuses(200, 201, 409));

export default function () {
  buyerJourney(__VU, __ITER);
}
