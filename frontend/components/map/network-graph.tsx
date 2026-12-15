'use client';

import { useEffect, useRef, useState } from 'react';

import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { NetworkGraph as NetworkGraphType } from '@/types';
import { FiLoader } from 'react-icons/fi';
import { useQuery } from '@tanstack/react-query';
import { fetchAddressLabels, type AddressLabel } from '@/lib/address-labels';
import { AddressAvatar } from '@/components/ui/address-avatar';
import { Graph, register, ExtensionCategory, NodeEvent } from '@antv/g6';
import { ReactNode } from '@antv/g6-extension-react';

// Register ReactNode - this is the correct way according to the documentation
register(ExtensionCategory.NODE, 'react-node', ReactNode);

// Define custom React node component that can render both wallet logos and identicons
const NetworkNodeComponent = ({
    data,
}: {
    data: {
        id: string;
        data?: {
            type?: string;
            address?: string;
            label?: string;
            accountLabel?: AddressLabel | null;
        };
    };
}) => {
    const size = data.data?.type === 'center' ? 60 : 40;
    const isCenter = data.data?.type === 'center';
    const accountLabel = data.data?.accountLabel ?? null;

    return (
        <div
            style={{
                display: 'flex',
                flexDirection: 'column',
                alignItems: 'center',
                cursor: 'pointer',
            }}
        >
            <div
                style={{
                    width: size,
                    height: size,
                    border: isCenter ? '3px solid rgb(37, 65, 223)' : '2px solid #666',
                    borderRadius: '50%',
                    overflow: 'hidden',
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                }}
            >
                <AddressAvatar address={data.id} label={accountLabel} size={size} />
            </div>
            {data.data?.label && (
                <span
                    style={{
                        color: '#fff',
                        fontSize: '10px',
                        marginTop: '4px',
                        textAlign: 'center',
                        fontWeight: isCenter ? 'bold' : 'normal',
                        display: 'block',
                        width: '100%',
                    }}
                >
                    {data.data.label}
                </span>
            )}
        </div>
    );
};

interface NetworkGraphProps {
    data: NetworkGraphType | null;
    centerColdkey: string;
    isLoading?: boolean;
    startDate?: Date;
    endDate?: Date;
}

export function NetworkGraph({
    data,
    centerColdkey,
    isLoading = false,
    startDate,
    endDate,
}: NetworkGraphProps) {
    const containerRef = useRef<HTMLDivElement>(null);
    const graphRef = useRef<Graph | null>(null);
    const [graphData, setGraphData] = useState<any>(null);
    const [hoveredNode, setHoveredNode] = useState<string | null>(null);

    // Labels for every node in one batch; the graph renders unlabelled until
    // they arrive and rebuilds once (addresses are stable per dataset).
    const nodeAddresses = data?.nodes.map(node => node.address) ?? [];
    // A plain object, not the Map the fetcher returns: React Query only keeps
    // the previous reference for structurally-equal plain data, and a new
    // reference on every background refetch would rebuild the graph.
    const { data: labels } = useQuery({
        queryKey: ['address-labels', nodeAddresses],
        queryFn: async (): Promise<Record<string, AddressLabel>> =>
            Object.fromEntries(await fetchAddressLabels(nodeAddresses)),
        enabled: nodeAddresses.length > 0,
        staleTime: 5 * 60 * 1000,
        retry: 1,
    });

    useEffect(() => {
        if (!data || isLoading) {
            setGraphData(null);
            return;
        }

        // Detect bidirectional edges
        const bidirectionalPairs = new Set<string>();

        data.edges.forEach((edge: any) => {
            const edgeKey = `${edge.from_address}-${edge.to_address}`;
            const reverseKey = `${edge.to_address}-${edge.from_address}`;

            // Check if there's a reverse edge
            const hasReverse = data.edges.some(
                otherEdge =>
                    otherEdge.from_address === edge.to_address &&
                    otherEdge.to_address === edge.from_address
            );

            if (hasReverse) {
                // Add both directions to the bidirectional set
                bidirectionalPairs.add(edgeKey);
                bidirectionalPairs.add(reverseKey);
            }
        });

        const processedData = {
            nodes: data.nodes.map(node => {
                const isCenter = node.address === centerColdkey;
                const accountLabel = labels?.[node.address] ?? null;
                const label = accountLabel ? accountLabel.label : node.address.slice(0, 8);

                return {
                    id: node.address,
                    data: {
                        type: isCenter ? 'center' : 'regular',
                        address: node.address,
                        label,
                        accountLabel,
                    },
                };
            }),
            edges: data.edges.map((edge, index) => {
                const edgeKey = `${edge.from_address}-${edge.to_address}`;
                const isBidirectional = bidirectionalPairs.has(edgeKey);

                return {
                    id: `edge-${index}`,
                    source: edge.from_address,
                    target: edge.to_address,
                    data: {
                        type: edge.type,
                        isIncoming: edge.to_address === centerColdkey,
                        isOutgoing: edge.from_address === centerColdkey,
                        isBidirectional,
                    },
                };
            }),
        };

        setGraphData(processedData);
    }, [data, centerColdkey, isLoading, labels]);

    useEffect(() => {
        if (!containerRef.current || !graphData) return;

        // Destroy existing graph before creating a new one
        if (graphRef.current) {
            try {
                graphRef.current.destroy();
            } catch (error) {
                console.warn('Error destroying graph:', error);
            }
            graphRef.current = null;
        }

        let cancelled = false;

        const width = containerRef.current.offsetWidth;
        const height = containerRef.current.offsetHeight;
        const centerX = width / 2;
        const centerY = height / 2;

        // Compute left/right sets
        const leftNodes = new Set();
        const rightNodes = new Set();
        graphData.edges.forEach((edge: any) => {
            if (edge.target === centerColdkey) leftNodes.add(edge.source);
            if (edge.source === centerColdkey) rightNodes.add(edge.target);
        });

        // Create positioned data
        const positionedData = {
            nodes: graphData.nodes.map((node: any) => {
                const isCenter = node.id === centerColdkey;

                let x, y;
                if (isCenter) {
                    x = centerX;
                    y = centerY;
                    return { ...node, x, y, fx: x, fy: y };
                } else {
                    const isLeft = leftNodes.has(node.id);
                    const isRight = rightNodes.has(node.id);
                    y = centerY + (Math.random() - 0.5) * height;
                    let relX = 0;
                    if (isLeft && !isRight) {
                        relX = -Math.min(width, 400) + (Math.random() - 0.5) * 300;
                    } else if (!isLeft && isRight) {
                        relX = Math.min(width, 400) + (Math.random() - 0.5) * 300;
                    } else if (isLeft && isRight) {
                        relX = (Math.random() - 0.5) * 300;
                    } else {
                        relX = (Math.random() - 0.5) * width;
                    }
                    x = centerX + relX;
                    return { ...node, x, y };
                }
            }),
            edges: graphData.edges,
        };

        // Create new graph with positionedData
        const graph = new Graph({
            container: containerRef.current,
            width,
            height,
            data: positionedData,
            node: {
                type: 'react-node', // Use the registered react-node type
                style: {
                    size: (data: any) => (data.data?.type === 'center' ? [80, 80] : [60, 60]),
                    component: (data: any) => <NetworkNodeComponent data={data} />,
                },
            },
            edge: {
                type: (data: any) => (data.data?.isBidirectional ? 'quadratic' : 'line'),
                style: {
                    stroke: (data: any) => {
                        // Green for incoming to center, red for outgoing from center
                        if (data.data?.isIncoming) return '#22c55e'; // green-500
                        if (data.data?.isOutgoing) return '#ef4444'; // red-500
                        return '#6b7280'; // gray-500 for other edges
                    },
                    lineWidth: 2,
                    lineDash: (data: any) =>
                        data.data?.type === 'stake_transfer' ? [5, 5] : undefined,
                    endArrow: true,
                    startArrow: false,
                    curveOffset: (data: any) =>
                        data.data?.isBidirectional
                            ? data.data?.type === 'stake_transfer'
                                ? 20
                                : 40
                            : 0,
                    curvePosition: 0.5,
                },
            },
            layout: {
                type: 'force',
                preventOverlap: true,
                nodeStrength: 400,
                collideStrength: 1,
                linkDistance: 200,
                edgeStrength: 0.05,
                nodeSize: 100,
            },
            behaviors: ['drag-canvas', 'zoom-canvas', 'drag-element'],
        });

        // Add hover event listeners
        graph.on(NodeEvent.POINTER_OVER, (event: any) => {
            if (!cancelled) setHoveredNode(event.target.id);
        });

        // render() is async in @antv/g6 v5 — wait for it before calling fitView
        graph
            .render()
            .then(() => {
                if (cancelled) {
                    try {
                        graph.destroy();
                    } catch {}
                    return;
                }
                graph.fitView({ when: 'overflow' });
                graphRef.current = graph;
            })
            .catch(error => {
                console.warn('Error rendering graph:', error);
                if (!cancelled) {
                    try {
                        graph.destroy();
                    } catch {}
                }
            });

        // Handle resize — use graph.resize() instead of destroy/recreate
        const handleResize = () => {
            if (graphRef.current && containerRef.current) {
                graphRef.current.resize();
            }
        };

        window.addEventListener('resize', handleResize);

        return () => {
            cancelled = true;
            window.removeEventListener('resize', handleResize);
            if (graphRef.current) {
                try {
                    graphRef.current.destroy();
                } catch (error) {
                    console.warn('Error destroying graph in cleanup:', error);
                }
                graphRef.current = null;
            }
        };
    }, [graphData, centerColdkey]);

    return (
        <div className="relative w-full" style={{ backgroundColor: '#1c1c1c' }}>
            {/* Header with title, compact legend, and stats */}
            <div className="pt-3 pb-3">
                <div className="flex flex-col gap-2 md:flex-row md:items-center md:justify-between">
                    <div className="flex items-center gap-6">
                        <h3 className="text-foreground hidden text-2xl font-bold md:block">
                            Network Graph
                        </h3>
                        {/* Compact inline legend */}
                        {data && (
                            <div className="text-muted-foreground flex items-center gap-4 text-xs">
                                <div className="flex items-center gap-2">
                                    <div className="bg-up h-1.5 w-3 rounded-full"></div>
                                    <span>Incoming</span>
                                    <div className="bg-down h-1.5 w-3 rounded-full"></div>
                                    <span>Outgoing</span>
                                </div>
                                <div className="bg-accent h-3 w-px"></div>
                                <div className="flex items-center gap-2">
                                    <div className="bg-foreground h-0.5 w-4"></div>
                                    <span>TAO</span>
                                    <div
                                        className="h-0.5 w-4"
                                        style={{
                                            background:
                                                'repeating-linear-gradient(to right, white 0px, white 1.5px, transparent 1.5px, transparent 3px)',
                                        }}
                                    ></div>
                                    <span>Stake</span>
                                </div>
                            </div>
                        )}
                    </div>

                    {/* Badges Row - separate on mobile, same row on desktop */}
                    {data && (
                        <div className="flex gap-2">
                            <Badge variant="secondary">{data.nodes.length} nodes</Badge>
                            <Badge variant="secondary">{data.edges.length} edges</Badge>
                        </div>
                    )}
                </div>
            </div>

            {/* Graph Content */}
            <div className="pb-3" style={{ backgroundColor: '#1c1c1c' }}>
                {isLoading ? (
                    <div
                        className="flex items-center justify-center"
                        style={{ height: 'calc(100vh - 310px)' }}
                    >
                        <div className="text-center">
                            <FiLoader className="text-foreground mx-auto mb-4 h-8 w-8 animate-spin" />
                            <p className="text-foreground">Loading network graph...</p>
                        </div>
                    </div>
                ) : !data ? (
                    <div
                        className="text-muted-foreground flex items-center justify-center"
                        style={{ height: 'calc(100vh - 310px)' }}
                    >
                        Enter a coldkey and click "Search" to visualize the network graph
                    </div>
                ) : data.nodes.length > 250 || data.edges.length > 250 ? (
                    <div
                        className="flex items-center justify-center"
                        style={{ height: 'calc(100vh - 310px)' }}
                    >
                        <div className="max-w-md text-center">
                            <Alert variant="destructive">
                                <AlertTitle>Too Many Elements</AlertTitle>
                                <AlertDescription>
                                    The graph has {data.nodes.length} nodes and {data.edges.length}{' '}
                                    edges. Please make your date range tighter to reduce the number
                                    of elements for better visualization.
                                </AlertDescription>
                            </Alert>
                        </div>
                    </div>
                ) : (
                    <div
                        ref={containerRef}
                        className="w-full rounded-md border"
                        style={{
                            height: 'calc(100vh - 310px)',
                            minHeight: '500px',
                            backgroundColor: '#1c1c1c',
                        }}
                    >
                        {!graphData && (
                            <div className="flex h-full items-center justify-center">
                                <div className="text-foreground text-center">
                                    <p>Processing graph data...</p>
                                </div>
                            </div>
                        )}
                    </div>
                )}
            </div>

            {hoveredNode && (
                <div
                    className="absolute top-20 left-4 z-50 rounded-md border bg-[#161616] p-3 shadow-lg"
                    style={{
                        pointerEvents: 'auto',
                    }}
                >
                    <div className="text-center">
                        {(() => {
                            const accountLabel = labels?.[hoveredNode] ?? null;

                            const formatDateForUrl = (date: Date | undefined) => {
                                if (!date) return '';
                                const year = date.getFullYear();
                                const month = String(date.getMonth() + 1).padStart(2, '0');
                                const day = String(date.getDate()).padStart(2, '0');
                                return `${year}-${month}-${day}`;
                            };

                            const startDateStr = formatDateForUrl(startDate);
                            const endDateStr = formatDateForUrl(endDate);
                            const mapUrl = `/map?address=${hoveredNode}${startDateStr ? `&start_date=${startDateStr}` : ''}${endDateStr ? `&end_date=${endDateStr}` : ''}`;

                            return (
                                <>
                                    <p className="text-muted-foreground mb-2 text-xs">Address:</p>
                                    <div className="mb-3 flex items-center justify-center gap-2 font-mono text-xs text-white">
                                        <AddressAvatar
                                            address={hoveredNode}
                                            label={accountLabel}
                                            size={20}
                                        />
                                        <span>
                                            {accountLabel
                                                ? accountLabel.label
                                                : `${hoveredNode.slice(0, 8)}...${hoveredNode.slice(-8)}`}
                                        </span>
                                    </div>
                                    <div className="flex flex-col gap-2">
                                        <Button
                                            size="sm"
                                            className="h-7 px-3 text-xs"
                                            onClick={() => {
                                                window.open(mapUrl, '_blank');
                                            }}
                                        >
                                            View Map
                                        </Button>
                                        <Button
                                            size="sm"
                                            className="h-7 px-3 text-xs"
                                            onClick={() => {
                                                window.open(`/portfolio/${hoveredNode}`, '_blank');
                                            }}
                                        >
                                            View Portfolio
                                        </Button>
                                    </div>
                                </>
                            );
                        })()}
                    </div>
                </div>
            )}
        </div>
    );
}
