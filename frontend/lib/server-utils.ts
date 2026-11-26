'use server';

/**
 * Server utilities for the Next.js app
 * Provides server actions that can be called from client components
 */

// Get the API base URL from environment variables on the server
const API_BASE_URL = process.env.API_BASE_URL || 'http://localhost:8000';

/**
 * Server action to get the API base URL
 * This ensures the client has access to the correct API URL
 * even if environment variables aren't available on the client
 *
 * @returns {Promise<string>} The API base URL from the server
 */
export async function getApiBaseUrl(): Promise<string> {
    // Return immediately with the API base URL
    // This prevents server-side processing delays
    return API_BASE_URL;
}
