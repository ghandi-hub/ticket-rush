// docs/16 §3 Skenario A: load scenario with 100 VUs.
import http from 'k6/http';
import { buyerJourney } from './lib.js';

export const options = {
  scenarios: {
    ticketrush: {
      executor: 'ramping-vus',
      startVUs: 0,
      stages: [{ duration: '30s', target: 100 }, { duration: '3m30s', target: 100 }, { duration: '30s', target: 0 }],
      gracefulRampDown: '30s',
    },
  },
  thresholds: {
    http_req_failed: ['rate<0.01'],
    'http_req_duration{endpoint:events}': ['p(95)<150'],
    'http_req_duration{endpoint:reservations}': ['p(95)<400'],

  },
};

// 409 is a valid business response while competing for scarce seats (docs/16 §3).
http.setResponseCallback(http.expectedStatuses(200, 201, 409));

export default function () {
  buyerJourney(__VU, __ITER);
}
