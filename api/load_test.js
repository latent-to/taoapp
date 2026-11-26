import http from 'k6/http';
import { check, sleep } from 'k6';
import { group } from 'k6';

export const options = {
  stages: [
    { duration: '30s', target: 100 },
    { duration: '1m', target: 100 },
    { duration: '30s', target: 200 },
    { duration: '1m', target: 200 },
    { duration: '30s', target: 0 },
  ],
  thresholds: {
    http_req_duration: ['p(95)<100'],
    http_req_failed: ['rate<0.01'],
  },
};

function generateRandomDate(start, end) {
  return new Date(start.getTime() + Math.random() * (end.getTime() - start.getTime()));
}

function getRandomInterval() {
  return "5min";
}

function getRandomNetuid() {
  return Math.floor(Math.random() * 60);
}

export default function () {
  group('API Beta Endpoints', function () {
    const startDate = new Date('2025-02-15');
    const endDate = new Date();
    const start = generateRandomDate(startDate, endDate);
    const end = generateRandomDate(start, endDate);
    const page = Math.floor(Math.random() * 10) + 1;
    const interval = getRandomInterval();
    const netuid = getRandomNetuid();

    const macroRes = http.get(
      `http://localhost:8000/api/beta/analytics/macro?start=${start.toISOString()}&end=${end.toISOString()}&page=${page}&page_size=100`,
      {
        tags: { name: 'MacroEndpoint' },
      }
    );
    check(macroRes, { 'macro status was 200': (r) => r.status === 200 });
    sleep(Math.random());

    const macroAggregatedRes = http.get(
      `http://localhost:8000/api/beta/analytics/macro/aggregated?interval=${interval}&start=${start.toISOString()}&end=${end.toISOString()}&page=${page}&page_size=100`,
      {
        tags: { name: 'MacroAggregatedEndpoint' },
      }
    );
    check(macroAggregatedRes, { 'macro aggregated status was 200': (r) => r.status === 200 });
    sleep(Math.random());

    const subnetsRes = http.get(
      `http://localhost:8000/api/beta/analytics/subnets?start=${start.toISOString()}&end=${end.toISOString()}&page=${page}&page_size=100`,
      {
        tags: { name: 'SubnetsEndpoint' },
      }
    );
    check(subnetsRes, { 'subnets status was 200': (r) => r.status === 200 });
    sleep(Math.random());

    const apyRootRes = http.get(
      `http://localhost:8000/api/beta/apy/root?start=${start.toISOString()}&end=${end.toISOString()}&page=${page}&page_size=100`,
      {
        tags: { name: 'APYRootEndpoint' },
      }
    );
    check(apyRootRes, { 'APY Root status was 200': (r) => r.status === 200 });
    sleep(Math.random());

    const priceSustainabilityRes = http.get(
      `http://localhost:8000/api/beta/price-sustainability?netuid=${netuid}`,
      {
        tags: { name: 'PriceSustainabilityEndpoint' },
      }
    );
    check(priceSustainabilityRes, { 'price sustainability status was 200': (r) => r.status === 200 });
    sleep(Math.random());
  });
}
