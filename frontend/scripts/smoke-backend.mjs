import { createServer } from 'node:http';

const server = createServer((request, response) => {
    response.setHeader('content-type', 'application/json');

    if (request.url === '/ready') {
        response.end(JSON.stringify({ status: 'ready' }));
        return;
    }

    if (request.url === '/api/beta/subnet_tags') {
        response.end(JSON.stringify({ source: 'smoke-backend' }));
        return;
    }

    response.statusCode = 404;
    response.end(JSON.stringify({ error: 'not found' }));
});

server.listen(18000, '0.0.0.0');

const shutdown = () => server.close(() => process.exit(0));
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
