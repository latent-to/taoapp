import { NextRequest } from 'next/server';
import { cookies } from 'next/headers';
import { API_ENV } from '@/lib/api-utils';

export async function POST(request: NextRequest) {
    try {
        const body = await request.json();

        // Get auth token from cookies to pass to MCP server
        const cookieStore = await cookies();
        const authToken = cookieStore.get('auth_token')?.value;
        const authHeader = authToken ? `Bearer ${authToken}` : undefined;

        // Inject auth_token into the request body for MCP server to use
        const enrichedBody = {
            ...body,
            auth_token: authHeader,
        };

        // Proxy the request to the internal MCP server
        const mcpUrl = `${API_ENV.MCP_SERVER_URL}/api/query/user-stream`;

        console.log('[MCP Proxy] Forwarding request to:', mcpUrl);

        const response = await fetch(mcpUrl, {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
            },
            body: JSON.stringify(enrichedBody),
        });

        if (!response.ok) {
            const errorText = await response.text();
            console.error('[MCP Proxy] Error response:', errorText);
            throw new Error(`MCP server error: ${response.status} ${response.statusText}`);
        }

        if (!response.body) {
            throw new Error('No response body received from MCP server');
        }

        // Forward the streaming response to the client
        return new Response(response.body, {
            headers: {
                'Content-Type': 'text/event-stream',
                'Cache-Control': 'no-cache',
                Connection: 'keep-alive',
                'Access-Control-Allow-Origin': '*',
                'Access-Control-Allow-Methods': 'POST',
                'Access-Control-Allow-Headers': 'Content-Type',
            },
        });
    } catch (error) {
        console.error('[MCP Proxy] Error:', error);
        return new Response(
            JSON.stringify({
                error: error instanceof Error ? error.message : 'Internal server error',
            }),
            {
                status: 500,
                headers: {
                    'Content-Type': 'application/json',
                },
            }
        );
    }
}
