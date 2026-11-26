import { errorResponse } from '@/lib/auth';

// TAOApp is shutting down: subscriptions can no longer be renewed or extended.
export async function POST() {
    return errorResponse('API subscriptions can no longer be renewed or extended.', 410);
}
