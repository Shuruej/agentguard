import http from "k6/http";
import { check } from "k6";
import { Counter } from "k6/metrics";

const failures = new Counter("agentguard_request_failures");
const baseUrl = __ENV.AGENTGUARD_BASE_URL || "http://127.0.0.1:43119";
const apiKey = __ENV.AGENTGUARD_API_KEY || "agentguard-k6-test-key";

export const options = {
  scenarios: {
    reads: {
      executor: "constant-vus",
      vus: Number(__ENV.AGENTGUARD_K6_VUS || 12),
      duration: __ENV.AGENTGUARD_K6_DURATION || "45s",
      exec: "readTraffic",
    },
    writes: {
      executor: "constant-vus",
      vus: Math.max(1, Math.floor(Number(__ENV.AGENTGUARD_K6_VUS || 12) / 4)),
      duration: __ENV.AGENTGUARD_K6_DURATION || "45s",
      exec: "writeTraffic",
      startTime: "2s",
    },
  },
  thresholds: {
    http_req_failed: ["rate<0.01"],
    http_req_duration: ["p(95)<500", "p(99)<1000"],
    agentguard_request_failures: ["count==0"],
  },
};

const params = {
  headers: {
    "x-api-key": apiKey,
    "content-type": "application/json",
  },
  tags: { component: "agentguard" },
};

export function readTraffic() {
  // Keep the URL stable: dynamic query IDs create a separate k6 time series per request.
  const response = http.get(`${baseUrl}/k6/read`, params);
  const ok = check(response, {
    "read forwarded successfully": (r) => r.status === 200 && r.json("ok") === true,
  });
  if (!ok) failures.add(1);
}

export function writeTraffic() {
  const payload = JSON.stringify({
    action: "k6-test",
    virtualUser: __VU,
    iteration: __ITER,
    nonce: `${__VU}-${__ITER}`,
  });
  const response = http.post(`${baseUrl}/k6/write`, payload, params);
  const ok = check(response, {
    "unique write forwarded successfully": (r) => r.status === 200 && r.json("ok") === true,
  });
  if (!ok) failures.add(1);
}
