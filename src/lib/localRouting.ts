import roadData from '@/data/diplahan-roads.json';

type Coordinate = [number, number];

interface RoadNode {
  id: string;
  latitude: number;
  longitude: number;
  edges: RoadEdge[];
}

interface RoadEdge {
  to: string;
  distanceMeters: number;
  roadName: string;
}

interface RoadWay {
  id: string;
  highway: string;
  name?: string | null;
  ref?: string | null;
  oneway?: string | null;
  junction?: string | null;
  access?: string | null;
  motor_vehicle?: string | null;
  motorcar?: string | null;
  nodes: Array<Array<string | number>>;
}

interface RoadGraph {
  nodes: Map<string, RoadNode>;
}

interface QueueItem {
  nodeId: string;
  cost: number;
  priority: number;
}

interface PreviousNode {
  nodeId: string;
  edge: RoadEdge;
}

export interface RoadRoute {
  points: Coordinate[];
  nodeIds: string[];
  startNodeId: string;
  destinationNodeId: string;
  distanceMeters: number;
  instructions: string[];
}

export type RoadRouteUnavailableReason =
  | 'start-outside-coverage'
  | 'destination-outside-coverage'
  | 'disconnected';

export type RoadRouteResult =
  | { route: RoadRoute; unavailableReason: null }
  | { route: null; unavailableReason: RoadRouteUnavailableReason };

const EARTH_RADIUS_METERS = 6_371_008.8;
const MAX_SNAP_DISTANCE_METERS = 1_500;
const ROAD_WAYS = roadData.ways as RoadWay[];

const ROAD_LABELS: Record<string, string> = {
  motorway: 'motorway',
  motorway_link: 'motorway',
  trunk: 'trunk road',
  trunk_link: 'trunk road',
  primary: 'primary road',
  primary_link: 'primary road',
  secondary: 'secondary road',
  secondary_link: 'secondary road',
  tertiary: 'tertiary road',
  tertiary_link: 'tertiary road',
  unclassified: 'local road',
  residential: 'residential road',
  living_street: 'local street',
  service: 'service road',
  track: 'track',
  road: 'road',
};

function distanceBetween(first: Coordinate, second: Coordinate): number {
  const toRadians = (degrees: number) => degrees * Math.PI / 180;
  const latitudeDelta = toRadians(second[0] - first[0]);
  const longitudeDelta = toRadians(second[1] - first[1]);
  const firstLatitude = toRadians(first[0]);
  const secondLatitude = toRadians(second[0]);
  const haversine = Math.sin(latitudeDelta / 2) ** 2
    + Math.cos(firstLatitude) * Math.cos(secondLatitude) * Math.sin(longitudeDelta / 2) ** 2;
  return 2 * EARTH_RADIUS_METERS * Math.atan2(Math.sqrt(haversine), Math.sqrt(1 - haversine));
}

function isRestricted(way: RoadWay): boolean {
  return [way.access, way.motor_vehicle, way.motorcar]
    .some(value => value?.toLocaleLowerCase() === 'no' || value?.toLocaleLowerCase() === 'private');
}

function getRoadName(way: RoadWay): string {
  return way.name?.trim() || way.ref?.trim() || ROAD_LABELS[way.highway] || 'road';
}

function addEdge(from: RoadNode, edge: RoadEdge) {
  from.edges.push(edge);
}

function buildRoadGraph(): RoadGraph {
  const nodes = new Map<string, RoadNode>();

  for (const way of ROAD_WAYS) {
    if (isRestricted(way) || way.nodes.length < 2) continue;

    const wayNodes: RoadNode[] = [];
    let hasInvalidNode = false;
    for (const rawNode of way.nodes) {
      const [id, latitude, longitude] = rawNode;
      if (typeof id !== 'string' || typeof latitude !== 'number' || typeof longitude !== 'number') {
        hasInvalidNode = true;
        break;
      }

      let node = nodes.get(id);
      if (!node) {
        node = { id, latitude, longitude, edges: [] };
        nodes.set(id, node);
      }
      wayNodes.push(node);
    }
    if (hasInvalidNode) continue;

    const roadName = getRoadName(way);
    const oneWay = way.oneway?.toLocaleLowerCase();
    const isReverseOneWay = oneWay === '-1';
    const isOneWay = isReverseOneWay
      || oneWay === 'yes'
      || oneWay === 'true'
      || oneWay === '1'
      || way.junction?.toLocaleLowerCase() === 'roundabout';

    for (let index = 0; index < wayNodes.length - 1; index += 1) {
      const from = wayNodes[index];
      const to = wayNodes[index + 1];
      const distanceMeters = distanceBetween(
        [from.latitude, from.longitude],
        [to.latitude, to.longitude],
      );
      if (distanceMeters === 0) continue;

      if (isReverseOneWay) {
        addEdge(to, { to: from.id, distanceMeters, roadName });
      } else {
        addEdge(from, { to: to.id, distanceMeters, roadName });
      }
      if (!isOneWay) addEdge(to, { to: from.id, distanceMeters, roadName });
    }
  }

  return { nodes };
}

let cachedGraph: RoadGraph | null = null;

function getRoadGraph(): RoadGraph {
  if (!cachedGraph) cachedGraph = buildRoadGraph();
  return cachedGraph;
}

class MinHeap {
  private readonly items: QueueItem[] = [];

  push(item: QueueItem) {
    this.items.push(item);
    let index = this.items.length - 1;
    while (index > 0) {
      const parentIndex = Math.floor((index - 1) / 2);
      if (this.items[parentIndex].priority <= this.items[index].priority) break;
      [this.items[parentIndex], this.items[index]] = [this.items[index], this.items[parentIndex]];
      index = parentIndex;
    }
  }

  pop(): QueueItem | undefined {
    const first = this.items[0];
    const last = this.items.pop();
    if (!first || !last || this.items.length === 0) return first;

    this.items[0] = last;
    let index = 0;
    while (true) {
      const left = index * 2 + 1;
      const right = left + 1;
      let smallest = index;
      if (left < this.items.length && this.items[left].priority < this.items[smallest].priority) {
        smallest = left;
      }
      if (right < this.items.length && this.items[right].priority < this.items[smallest].priority) {
        smallest = right;
      }
      if (smallest === index) break;
      [this.items[index], this.items[smallest]] = [this.items[smallest], this.items[index]];
      index = smallest;
    }
    return first;
  }
}

function getBearing(from: Coordinate, to: Coordinate): number {
  const toRadians = (degrees: number) => degrees * Math.PI / 180;
  const latitude1 = toRadians(from[0]);
  const latitude2 = toRadians(to[0]);
  const longitudeDelta = toRadians(to[1] - from[1]);
  return Math.atan2(
    Math.sin(longitudeDelta) * Math.cos(latitude2),
    Math.cos(latitude1) * Math.sin(latitude2)
      - Math.sin(latitude1) * Math.cos(latitude2) * Math.cos(longitudeDelta),
  ) * 180 / Math.PI;
}

function getTurnAngle(previous: Coordinate, current: Coordinate, next: Coordinate): number {
  const angle = getBearing(current, next) - getBearing(previous, current);
  return ((angle + 540) % 360) - 180;
}

export function formatRouteDistance(distanceMeters: number): string {
  if (distanceMeters < 1_000) return `${Math.round(distanceMeters / 10) * 10} m`;
  return `${(distanceMeters / 1_000).toFixed(1)} km`;
}

function buildInstructions(points: Coordinate[], edges: RoadEdge[]): string[] {
  if (edges.length === 0) return ['You are already at the closest mapped road near your destination.'];

  const segments: Array<{
    roadName: string;
    distanceMeters: number;
    turnAngle: number | null;
    roadChanged: boolean;
  }> = [];
  let current = {
    roadName: edges[0].roadName,
    distanceMeters: 0,
    turnAngle: null as number | null,
    roadChanged: false,
  };

  edges.forEach((edge, index) => {
    if (index > 0) {
      const turnAngle = getTurnAngle(points[index - 1], points[index], points[index + 1]);
      const roadChanged = edge.roadName !== current.roadName;
      if (roadChanged || Math.abs(turnAngle) >= 35) {
        segments.push(current);
        current = {
          roadName: edge.roadName,
          distanceMeters: 0,
          turnAngle: Math.abs(turnAngle) >= 35 ? turnAngle : null,
          roadChanged,
        };
      }
    }
    current.distanceMeters += edge.distanceMeters;
  });
  segments.push(current);

  return segments.map((segment, index) => {
    const distance = formatRouteDistance(segment.distanceMeters);
    if (index === 0) return `Head along ${segment.roadName} for ${distance}.`;
    if (segment.turnAngle === null) return `Continue onto ${segment.roadName} for ${distance}.`;
    if (Math.abs(segment.turnAngle) >= 150) {
      return segment.roadChanged
        ? `Make a U-turn onto ${segment.roadName} for ${distance}.`
        : `Make a U-turn and continue on ${segment.roadName} for ${distance}.`;
    }
    const direction = segment.turnAngle > 0 ? 'right' : 'left';
    return segment.roadChanged
      ? `Turn ${direction} onto ${segment.roadName} for ${distance}.`
      : `Turn ${direction} and continue on ${segment.roadName} for ${distance}.`;
  });
}

export function calculateRoadRoute(
  start: Coordinate,
  destination: Coordinate,
): RoadRouteResult {
  const graph = getRoadGraph();
  const startCandidates: Array<{ node: RoadNode; distanceMeters: number }> = [];
  const destinationCandidates = new Map<string, number>();

  for (const node of graph.nodes.values()) {
    const point: Coordinate = [node.latitude, node.longitude];
    const distanceToStart = distanceBetween(start, point);
    const distanceToDestination = distanceBetween(destination, point);
    if (distanceToStart <= MAX_SNAP_DISTANCE_METERS) {
      startCandidates.push({ node, distanceMeters: distanceToStart });
    }
    if (distanceToDestination <= MAX_SNAP_DISTANCE_METERS) {
      destinationCandidates.set(node.id, distanceToDestination);
    }
  }

  if (startCandidates.length === 0) {
    return { route: null, unavailableReason: 'start-outside-coverage' };
  }
  if (destinationCandidates.size === 0) {
    return { route: null, unavailableReason: 'destination-outside-coverage' };
  }

  const costs = new Map<string, number>();
  const previous = new Map<string, PreviousNode>();
  const startNodeByNode = new Map<string, string>();
  const queue = new MinHeap();
  for (const candidate of startCandidates) {
    if (candidate.distanceMeters >= (costs.get(candidate.node.id) ?? Number.POSITIVE_INFINITY)) continue;
    costs.set(candidate.node.id, candidate.distanceMeters);
    startNodeByNode.set(candidate.node.id, candidate.node.id);
    queue.push({
      nodeId: candidate.node.id,
      cost: candidate.distanceMeters,
      priority: candidate.distanceMeters + distanceBetween(
        [candidate.node.latitude, candidate.node.longitude],
        destination,
      ),
    });
  }

  let destinationNodeId: string | null = null;
  while (true) {
    const current = queue.pop();
    if (!current) break;
    if (current.cost !== costs.get(current.nodeId)) continue;
    if (destinationCandidates.has(current.nodeId)) {
      destinationNodeId = current.nodeId;
      break;
    }

    const currentNode = graph.nodes.get(current.nodeId);
    if (!currentNode) continue;
    for (const edge of currentNode.edges) {
      const nextCost = current.cost + edge.distanceMeters;
      if (nextCost >= (costs.get(edge.to) ?? Number.POSITIVE_INFINITY)) continue;

      const nextNode = graph.nodes.get(edge.to);
      if (!nextNode) continue;
      costs.set(edge.to, nextCost);
      previous.set(edge.to, { nodeId: current.nodeId, edge });
      const startNodeId = startNodeByNode.get(current.nodeId);
      if (startNodeId) startNodeByNode.set(edge.to, startNodeId);
      queue.push({
        nodeId: edge.to,
        cost: nextCost,
        priority: nextCost + distanceBetween(
          [nextNode.latitude, nextNode.longitude],
          destination,
        ),
      });
    }
  }

  if (!destinationNodeId) return { route: null, unavailableReason: 'disconnected' };
  const startNodeId = startNodeByNode.get(destinationNodeId);
  const destinationSnapDistance = destinationCandidates.get(destinationNodeId);
  const totalDistance = costs.get(destinationNodeId);
  if (!startNodeId || destinationSnapDistance === undefined || totalDistance === undefined) {
    return { route: null, unavailableReason: 'disconnected' };
  }

  const nodeIds = [destinationNodeId];
  const edges: RoadEdge[] = [];
  let currentNodeId = destinationNodeId;
  while (currentNodeId !== startNodeId) {
    const step = previous.get(currentNodeId);
    if (!step) return { route: null, unavailableReason: 'disconnected' };
    edges.push(step.edge);
    currentNodeId = step.nodeId;
    nodeIds.push(currentNodeId);
  }
  nodeIds.reverse();
  edges.reverse();

  const points = nodeIds.map(id => {
    const node = graph.nodes.get(id)!;
    return [node.latitude, node.longitude] as Coordinate;
  });

  return {
    route: {
      points,
      nodeIds,
      startNodeId,
      destinationNodeId,
      distanceMeters: totalDistance + destinationSnapDistance,
      instructions: buildInstructions(points, edges),
    },
    unavailableReason: null,
  };
}
