// docs/16 §3 Skenario C: load scenario with 10000 VUs.
import http from 'k6/http';
import { buyerJourney } from './lib.js';

export const options = {
  scenarios: {
    ticketrush: {
      executor: 'ramping-vus',
      startVUs: 0,
      stages: [{ duration: '2m', target: 2500 }, { duration: '2m', target: 5000 }, { duration: '3m', target: 10000 }, { duration: '3m', target: 10000 }, { duration: '1m', target: 0 }],
      gracefulRampDown: '30s',
    },
  },
  thresholds: {
    http_req_failed: ['rate<0.01'],
    'http_req_duration{endpoint:events}': ['p(95)<150'],


  },
};

// 409 is a valid business response while competing for scarce seats (docs/16 §3).
http.setResponseCallback(http.expectedStatuses(200, 201, 409));

export default function () {
  buyerJourney(__VU, __ITER);
}
