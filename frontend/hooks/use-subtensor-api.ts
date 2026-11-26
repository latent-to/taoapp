'use client';

import { useContext } from 'react';
import { SubtensorApiCtx, SubtensorApiContext } from '@/context/subtensor-api-context';

export function useSubtensorApi(): SubtensorApiCtx {
    return useContext<SubtensorApiCtx>(SubtensorApiContext);
}
