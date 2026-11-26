import { useEffect, useState, type Dispatch, type SetStateAction } from 'react';

import type { SparklineDataPoint } from '@/types';
import { fetchSubnetSparklines } from '@/lib/tao-api-service';

interface UseSparklineDataParams {
    isMounted: boolean;
    mergeSparklines: (sparklines: Map<number, SparklineDataPoint[]>) => void;
}

interface UseSparklineDataResult {
    sparklineData: Map<number, SparklineDataPoint[]>;
    sparklineLoading: boolean;
    setSparklineData: Dispatch<SetStateAction<Map<number, SparklineDataPoint[]>>>;
}

/**
 * Fetches sparkline data for Explorer table. Only runs when isMounted is true (after first paint),
 * so the table renders immediately and sparklines load lazily without blocking the display.
 */
export function useSparklineData({
    isMounted,
    mergeSparklines,
}: UseSparklineDataParams): UseSparklineDataResult {
    const [sparklineData, setSparklineData] = useState<Map<number, SparklineDataPoint[]>>(
        new Map()
    );
    const [sparklineLoading, setSparklineLoading] = useState(true);

    useEffect(() => {
        async function getSparklineData() {
            setSparklineLoading(true);
            try {
                const response = await fetchSubnetSparklines({ hours: 24, points: 24 });
                const sparklineMap = new Map<number, SparklineDataPoint[]>();
                for (const sparkline of response.sparklines) {
                    sparklineMap.set(sparkline.netuid, sparkline.data);
                }
                setSparklineData(sparklineMap);

                if (sparklineMap.size > 0) {
                    mergeSparklines(sparklineMap);
                }
            } catch (error) {
                console.error('Error fetching sparkline data:', error);
            } finally {
                setSparklineLoading(false);
            }
        }

        if (isMounted) {
            getSparklineData().catch(error => {
                console.error('Error fetching Sparkline Data:', error);
            });
        }
    }, [isMounted, mergeSparklines]);

    return { sparklineData, sparklineLoading, setSparklineData };
}
