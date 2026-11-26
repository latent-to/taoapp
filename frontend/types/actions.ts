/**
 * Standard response type for server actions
 */
export interface ActionResponse<T = any> {
    success: boolean;
    data?: T;
    error?: string;
}
