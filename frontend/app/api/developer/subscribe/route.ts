import { errorResponse } from '@/lib/auth';

// TAOApp is shutting down: no new subscriptions or keys, free or paid.
export async function POST() {
    return errorResponse('New API keys are no longer available. TAOApp is shutting down.', 410);
}
