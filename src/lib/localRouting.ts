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

interface FoundRoadPath {
  nodeIds: string[];
  edges: RoadEdge[];
  startSnapDistance: number;
  destinationSnapDistance: number;
}

interface RoutePathCandidate extends FoundRoadPath {
  distanceMeters: number;
}

export interface RoadRoute {
  points: Coordinate[];
  segments?: Coordinate[][];
  offRoadConnectors?: Coordinate[][];
  nodeIds: string[];
  startNodeId: string;
  destinationNodeId: string;
  distanceMeters: number;
  instructions: string[];
}

export interface RouteAvoidanceArea {
  center: Coordinate;
  radiusMeters: number;
}

export type RoadRouteUnavailableReason =
  | 'start-outside-coverage'
  | 'destination-outside-coverage'
  | 'disconnected';

export type RoadRouteResult =
  | { route: RoadRoute; unavailableReason: null }
  | { route: null; unavailableReason: RoadRouteUnavailableReason };

export type RoadRouteAlternativesResult =
  | { routes: RoadRoute[]; unavailableReason: null }
  | { routes: []; unavailableReason: RoadRouteUnavailableReason };

const EARTH_RADIUS_METERS = 6_371_008.8;
const MAX_START_SNAP_DISTANCE_METERS = 300;
const MAX_DESTINATION_SNAP_DISTANCE_METERS = 500;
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

function distanceToSegment(point: Coordinate, start: Coordinate, end: Coordinate): number {
  const meanLatitude = (point[0] + start[0] + end[0]) / 3 * Math.PI / 180;
  const toMeters = (coordinate: Coordinate): [number, number] => [
    EARTH_RADIUS_METERS * coordinate[1] * Math.PI / 180 * Math.cos(meanLatitude),
    EARTH_RADIUS_METERS * coordinate[0] * Math.PI / 180,
  ];
  const [pointX, pointY] = toMeters(point);
  const [startX, startY] = toMeters(start);
  const [endX, endY] = toMeters(end);
  const segmentX = endX - startX;
  const segmentY = endY - startY;
  const segmentLengthSquared = segmentX ** 2 + segmentY ** 2;
  if (segmentLengthSquared === 0) return distanceBetween(point, start);
  const projection = Math.max(0, Math.min(1, (
    (pointX - startX) * segmentX + (pointY - startY) * segmentY
  ) / segmentLengthSquared));
  return Math.hypot(pointX - (startX + projection * segmentX), pointY - (startY + projection * segmentY));
}

function isEdgeAvoided(
  from: RoadNode,
  to: RoadNode,
  avoidanceAreas: readonly RouteAvoidanceArea[],
): boolean {
  return isSegmentAvoided(
    [from.latitude, from.longitude],
    [to.latitude, to.longitude],
    avoidanceAreas,
  );
}

function isSegmentAvoided(
  start: Coordinate,
  end: Coordinate,
  avoidanceAreas: readonly RouteAvoidanceArea[],
): boolean {
  return avoidanceAreas.some(area => distanceToSegment(area.center, start, end) <= area.radiusMeters);
}

function edgeKey(from: string, to: string): string {
  return `${from}>${to}`;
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

function findPathFromCandidates(
  startCandidates: Array<{ node: RoadNode; distanceMeters: number }>,
  destinationCandidates: Map<string, number>,
  destination: Coordinate,
  avoidanceAreas: readonly RouteAvoidanceArea[] = [],
  blockedNodes: ReadonlySet<string> = new Set(),
  blockedEdges: ReadonlySet<string> = new Set(),
): FoundRoadPath | null {
  const graph = getRoadGraph();
  const costs = new Map<string, number>();
  const previous = new Map<string, PreviousNode>();
  const startNodeByNode = new Map<string, string>();
  const startSnapByNode = new Map<string, number>();
  const queue = new MinHeap();
  for (const candidate of startCandidates) {
    if (blockedNodes.has(candidate.node.id)) continue;
    if (candidate.distanceMeters >= (costs.get(candidate.node.id) ?? Number.POSITIVE_INFINITY)) continue;
    costs.set(candidate.node.id, candidate.distanceMeters);
    startNodeByNode.set(candidate.node.id, candidate.node.id);
    startSnapByNode.set(candidate.node.id, candidate.distanceMeters);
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
      if (blockedEdges.has(edgeKey(current.nodeId, edge.to)) || blockedNodes.has(edge.to)) continue;
      const nextNode = graph.nodes.get(edge.to);
      if (!nextNode || isEdgeAvoided(currentNode, nextNode, avoidanceAreas)) continue;
      const nextCost = current.cost + edge.distanceMeters;
      if (nextCost >= (costs.get(edge.to) ?? Number.POSITIVE_INFINITY)) continue;

      costs.set(edge.to, nextCost);
      previous.set(edge.to, { nodeId: current.nodeId, edge });
      const startNodeId = startNodeByNode.get(current.nodeId);
      const startSnapDistance = startSnapByNode.get(current.nodeId);
      if (startNodeId && startSnapDistance !== undefined) {
        startNodeByNode.set(edge.to, startNodeId);
        startSnapByNode.set(edge.to, startSnapDistance);
      }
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

  if (!destinationNodeId) return null;
  const startNodeId = startNodeByNode.get(destinationNodeId);
  const startSnapDistance = startSnapByNode.get(destinationNodeId);
  const destinationSnapDistance = destinationCandidates.get(destinationNodeId);
  if (!startNodeId || startSnapDistance === undefined || destinationSnapDistance === undefined) return null;

  const nodeIds = [destinationNodeId];
  const edges: RoadEdge[] = [];
  let currentNodeId = destinationNodeId;
  while (currentNodeId !== startNodeId) {
    const step = previous.get(currentNodeId);
    if (!step) return null;
    edges.push(step.edge);
    currentNodeId = step.nodeId;
    nodeIds.push(currentNodeId);
  }
  nodeIds.reverse();
  edges.reverse();

  return { nodeIds, edges, startSnapDistance, destinationSnapDistance };
}

function getSnapCandidates(start: Coordinate, destination: Coordinate) {
  const graph = getRoadGraph();
  const startCandidates: Array<{ node: RoadNode; distanceMeters: number }> = [];
  const destinationCandidates = new Map<string, number>();

  for (const node of graph.nodes.values()) {
    const point: Coordinate = [node.latitude, node.longitude];
    const distanceToStart = distanceBetween(start, point);
    const distanceToDestination = distanceBetween(destination, point);
    if (distanceToStart <= MAX_START_SNAP_DISTANCE_METERS) {
      startCandidates.push({ node, distanceMeters: distanceToStart });
    }
    if (distanceToDestination <= MAX_DESTINATION_SNAP_DISTANCE_METERS) {
      destinationCandidates.set(node.id, distanceToDestination);
    }
  }
  return { startCandidates, destinationCandidates };
}

function createRoadRoute(path: FoundRoadPath): RoadRoute {
  const graph = getRoadGraph();
  const points = path.nodeIds.map(id => {
    const node = graph.nodes.get(id)!;
    return [node.latitude, node.longitude] as Coordinate;
  });
  const distanceMeters = path.edges.reduce((total, edge) => total + edge.distanceMeters, 0)
    + path.startSnapDistance
    + path.destinationSnapDistance;

  return {
    points,
    nodeIds: path.nodeIds,
    startNodeId: path.nodeIds[0],
    destinationNodeId: path.nodeIds[path.nodeIds.length - 1],
    distanceMeters,
    instructions: buildInstructions(points, path.edges),
  };
}

function findRoadPath(
  start: Coordinate,
  destination: Coordinate,
  avoidanceAreas: readonly RouteAvoidanceArea[],
): { path: FoundRoadPath; unavailableReason: null } | { path: null; unavailableReason: RoadRouteUnavailableReason } {
  const { startCandidates, destinationCandidates } = getSnapCandidates(start, destination);
  if (startCandidates.length === 0) return { path: null, unavailableReason: 'start-outside-coverage' };
  if (destinationCandidates.size === 0) {
    return { path: null, unavailableReason: 'destination-outside-coverage' };
  }

  const graph = getRoadGraph();
  const eligibleStartCandidates = startCandidates.filter(candidate => {
    const nodePoint: Coordinate = [candidate.node.latitude, candidate.node.longitude];
    return !isSegmentAvoided(start, nodePoint, avoidanceAreas);
  });
  const eligibleDestinationCandidates = new Map(
    [...destinationCandidates].filter(([nodeId]) => {
      const node = graph.nodes.get(nodeId);
      return node && !isSegmentAvoided(destination, [node.latitude, node.longitude], avoidanceAreas);
    }),
  );
  const path = findPathFromCandidates(
    eligibleStartCandidates,
    eligibleDestinationCandidates,
    destination,
    avoidanceAreas,
  );
  return path
    ? { path, unavailableReason: null }
    : { path: null, unavailableReason: 'disconnected' };
}

function findNearestGraphNode(point: Coordinate, maxDistanceMeters: number): RoadNode | null {
  let nearest: RoadNode | null = null;
  let nearestDistance = maxDistanceMeters;
  for (const node of getRoadGraph().nodes.values()) {
    const distance = distanceBetween(point, [node.latitude, node.longitude]);
    if (distance >= nearestDistance) continue;
    nearest = node;
    nearestDistance = distance;
  }
  return nearest;
}

function findRoadPathToNode(
  start: Coordinate,
  destinationNode: RoadNode,
  avoidanceAreas: readonly RouteAvoidanceArea[],
): { path: FoundRoadPath; unavailableReason: null } | { path: null; unavailableReason: RoadRouteUnavailableReason } {
  const destination: Coordinate = [destinationNode.latitude, destinationNode.longitude];
  const { startCandidates } = getSnapCandidates(start, destination);
  if (startCandidates.length === 0) return { path: null, unavailableReason: 'start-outside-coverage' };
  const eligibleStartCandidates = startCandidates.filter(candidate => (
    !isSegmentAvoided(start, [candidate.node.latitude, candidate.node.longitude], avoidanceAreas)
  ));
  const path = findPathFromCandidates(
    eligibleStartCandidates,
    new Map([[destinationNode.id, 0]]),
    destination,
    avoidanceAreas,
  );
  return path
    ? { path, unavailableReason: null }
    : { path: null, unavailableReason: 'disconnected' };
}

function findRoadPathFromNode(
  startNode: RoadNode,
  destination: Coordinate,
  avoidanceAreas: readonly RouteAvoidanceArea[],
): { path: FoundRoadPath; unavailableReason: null } | { path: null; unavailableReason: RoadRouteUnavailableReason } {
  const start: Coordinate = [startNode.latitude, startNode.longitude];
  const { destinationCandidates } = getSnapCandidates(start, destination);
  if (destinationCandidates.size === 0) {
    return { path: null, unavailableReason: 'destination-outside-coverage' };
  }
  const graph = getRoadGraph();
  const eligibleDestinationCandidates = new Map(
    [...destinationCandidates].filter(([nodeId]) => {
      const node = graph.nodes.get(nodeId);
      return node && !isSegmentAvoided(destination, [node.latitude, node.longitude], avoidanceAreas);
    }),
  );
  const path = findPathFromCandidates(
    [{ node: startNode, distanceMeters: 0 }],
    eligibleDestinationCandidates,
    destination,
    avoidanceAreas,
  );
  return path
    ? { path, unavailableReason: null }
    : { path: null, unavailableReason: 'disconnected' };
}

function getCoordinateAtDistance(center: Coordinate, bearingDegrees: number, distanceMeters: number): Coordinate {
  const bearing = bearingDegrees * Math.PI / 180;
  const latitude = center[0] + distanceMeters * Math.cos(bearing) / EARTH_RADIUS_METERS * 180 / Math.PI;
  const longitude = center[1] + distanceMeters * Math.sin(bearing)
    / (EARTH_RADIUS_METERS * Math.cos(center[0] * Math.PI / 180)) * 180 / Math.PI;
  return [latitude, longitude];
}

function findNearestRoadNode(
  target: Coordinate,
  hazard: RouteAvoidanceArea,
  maxDistanceMeters: number,
): RoadNode | null {
  let nearest: RoadNode | null = null;
  let nearestDistance = maxDistanceMeters;
  for (const node of getRoadGraph().nodes.values()) {
    const point: Coordinate = [node.latitude, node.longitude];
    if (distanceBetween(hazard.center, point) <= hazard.radiusMeters + 25) continue;
    const distance = distanceBetween(target, point);
    if (distance >= nearestDistance) continue;
    nearest = node;
    nearestDistance = distance;
  }
  return nearest;
}

function simplifyPolyline(points: Coordinate[], toleranceMeters: number): Coordinate[] {
  if (points.length <= 2) return points;
  const kept = new Set([0, points.length - 1]);
  const segments: Array<[number, number]> = [[0, points.length - 1]];

  while (segments.length > 0) {
    const segment = segments.pop();
    if (!segment) continue;
    const [startIndex, endIndex] = segment;
    let farthestIndex = -1;
    let farthestDistance = toleranceMeters;
    for (let index = startIndex + 1; index < endIndex; index += 1) {
      const distance = distanceToSegment(points[index], points[startIndex], points[endIndex]);
      if (distance <= farthestDistance) continue;
      farthestIndex = index;
      farthestDistance = distance;
    }
    if (farthestIndex < 0) continue;
    kept.add(farthestIndex);
    segments.push([startIndex, farthestIndex], [farthestIndex, endIndex]);
  }

  return points.filter((_, index) => kept.has(index));
}

export function calculateLandslideDetourCandidates(
  location: Coordinate,
  maxRoutes = 3,
): RoadRoute[] {
  const hazard: RouteAvoidanceArea = { center: location, radiusMeters: 250 };
  const bearings = [0, 45, 90, 135, 180, 225, 270, 315];
  const nodes = bearings.map(bearing => findNearestRoadNode(
    getCoordinateAtDistance(location, bearing, 600),
    hazard,
    450,
  ));
  const oppositePairs = [[0, 4], [1, 5], [2, 6], [3, 7]];
  const routes = new Map<string, RoadRoute>();

  oppositePairs.forEach(([startIndex, destinationIndex]) => {
    const startNode = nodes[startIndex];
    const destinationNode = nodes[destinationIndex];
    if (!startNode || !destinationNode || startNode.id === destinationNode.id) return;

    const destination: Coordinate = [destinationNode.latitude, destinationNode.longitude];
    const path = findPathFromCandidates(
      [{ node: startNode, distanceMeters: 0 }],
      new Map([[destinationNode.id, 0]]),
      destination,
      [hazard],
    );
    if (!path || path.nodeIds.length < 2) return;

    const route = createRoadRoute(path);
    if (route.points.length > 100) {
      const simplifiedPoints = [2, 5, 10, 15]
        .map(tolerance => simplifyPolyline(route.points, tolerance))
        .find(points => points.length <= 100
          && !roadRouteIntersectsAvoidanceAreas({ ...route, points }, [hazard]));
      if (!simplifiedPoints) return;
      route.points = simplifiedPoints;
    }
    const forwardKey = route.nodeIds.join('|');
    const reverseKey = [...route.nodeIds].reverse().join('|');
    const key = forwardKey < reverseKey ? forwardKey : reverseKey;
    if (!routes.has(key)) routes.set(key, route);
  });

  const routeLimit = Math.max(1, Math.min(3, Math.floor(maxRoutes)));
  return [...routes.values()]
    .sort((first, second) => first.distanceMeters - second.distanceMeters)
    .slice(0, routeLimit);
}

function polylineDistance(points: readonly Coordinate[]): number {
  return points.slice(1).reduce(
    (total, point, index) => total + distanceBetween(points[index], point),
    0,
  );
}

function appendDistinctPoints(target: Coordinate[], points: readonly Coordinate[]) {
  points.forEach(point => {
    const previous = target[target.length - 1];
    if (!previous || distanceBetween(previous, point) > 1) target.push(point);
  });
}

function getRouteNodeIds(points: readonly Coordinate[]): string[] {
  const graph = getRoadGraph();
  const nodeIdsByCoordinate = new Map<string, string>();
  graph.nodes.forEach(node => {
    nodeIdsByCoordinate.set(`${node.latitude.toFixed(6)},${node.longitude.toFixed(6)}`, node.id);
  });
  return points.flatMap(point => {
    const nodeId = nodeIdsByCoordinate.get(`${point[0].toFixed(6)},${point[1].toFixed(6)}`);
    return nodeId ? [nodeId] : [];
  });
}

function isPolylineAvoided(
  points: readonly Coordinate[],
  avoidanceAreas: readonly RouteAvoidanceArea[],
): boolean {
  return points.some((point, index) => index < points.length - 1
    && avoidanceAreas.some(area => distanceToSegment(area.center, point, points[index + 1]) <= area.radiusMeters));
}

export function calculateRoadRouteThroughPublishedDetour(
  start: Coordinate,
  destination: Coordinate,
  publishedPath: readonly Coordinate[],
  avoidanceAreas: readonly RouteAvoidanceArea[],
  detourTitle: string,
): RoadRouteResult {
  if (publishedPath.length < 2 || isPolylineAvoided(publishedPath, avoidanceAreas)) {
    return { route: null, unavailableReason: 'disconnected' };
  }

  const routes: RoadRoute[] = [];
  const orientations = [publishedPath, [...publishedPath].reverse()];
  orientations.forEach(path => {
    const entryNode = findNearestGraphNode(path[0], 50);
    const exitNode = findNearestGraphNode(path[path.length - 1], 50);
    if (!entryNode || !exitNode) return;
    const entryPoint: Coordinate = [entryNode.latitude, entryNode.longitude];
    const exitPoint: Coordinate = [exitNode.latitude, exitNode.longitude];
    if (isSegmentAvoided(entryPoint, path[0], avoidanceAreas)
      || isSegmentAvoided(path[path.length - 1], exitPoint, avoidanceAreas)) return;

    const approach = findRoadPathToNode(start, entryNode, avoidanceAreas);
    if (!approach.path) return;
    const continuation = findRoadPathFromNode(exitNode, destination, avoidanceAreas);
    if (!continuation.path) return;

    const approachRoute = createRoadRoute(approach.path);
    const continuationRoute = createRoadRoute(continuation.path);
    const points: Coordinate[] = [];
    appendDistinctPoints(points, approachRoute.points);
    appendDistinctPoints(points, path);
    appendDistinctPoints(points, continuationRoute.points);
    const offRoadConnectors: Coordinate[][] = [];
    if (distanceBetween(entryPoint, path[0]) > 1) offRoadConnectors.push([entryPoint, path[0]]);
    if (distanceBetween(path[path.length - 1], exitPoint) > 1) {
      offRoadConnectors.push([path[path.length - 1], exitPoint]);
    }
    const pathNodeIds = getRouteNodeIds(path);
    const nodeIds = [
      ...approachRoute.nodeIds,
      ...pathNodeIds,
      ...continuationRoute.nodeIds,
    ].filter((nodeId, index, all) => index === 0 || nodeId !== all[index - 1]);
    const routeTitle = detourTitle.trim() || 'published landslide detour';
    const instructions = [
      ...approachRoute.instructions.filter(instruction => !instruction.startsWith('You are already')),
      `Follow the published detour "${routeTitle}" around the reported landslide.`,
      ...continuationRoute.instructions.filter(instruction => !instruction.startsWith('You are already')),
    ];

    routes.push({
      points,
      segments: [approachRoute.points, [...path], continuationRoute.points]
        .filter(segment => segment.length > 1),
      offRoadConnectors,
      nodeIds,
      startNodeId: approachRoute.startNodeId,
      destinationNodeId: continuationRoute.destinationNodeId,
      distanceMeters: approachRoute.distanceMeters
        + offRoadConnectors.reduce((total, connector) => total + polylineDistance(connector), 0)
        + polylineDistance(path)
        + continuationRoute.distanceMeters,
      instructions,
    });
  });

  const route = routes.sort((first, second) => first.distanceMeters - second.distanceMeters)[0];
  return route
    ? { route, unavailableReason: null }
    : { route: null, unavailableReason: 'disconnected' };
}

function hasPrefix(nodeIds: string[], prefix: string[]): boolean {
  return prefix.length <= nodeIds.length && prefix.every((nodeId, index) => nodeIds[index] === nodeId);
}

function getAlternativePaths(
  basePath: FoundRoadPath,
  maxRoutes: number,
  avoidanceAreas: readonly RouteAvoidanceArea[],
): FoundRoadPath[] {
  const graph = getRoadGraph();
  const accepted: RoutePathCandidate[] = [{
    ...basePath,
    distanceMeters: basePath.edges.reduce((total, edge) => total + edge.distanceMeters, 0)
      + basePath.startSnapDistance
      + basePath.destinationSnapDistance,
  }];
  const candidates: RoutePathCandidate[] = [];
  const seen = new Set([basePath.nodeIds.join('|')]);

  while (accepted.length < maxRoutes) {
    const previousPath = accepted[accepted.length - 1];
    for (let spurIndex = 0; spurIndex < previousPath.nodeIds.length - 1; spurIndex += 1) {
      const rootNodes = previousPath.nodeIds.slice(0, spurIndex + 1);
      const rootEdges = previousPath.edges.slice(0, spurIndex);
      const blockedNodes = new Set(rootNodes.slice(0, -1));
      const blockedEdges = new Set<string>();

      accepted.forEach(path => {
        if (hasPrefix(path.nodeIds, rootNodes) && path.nodeIds.length > spurIndex + 1) {
          blockedEdges.add(edgeKey(path.nodeIds[spurIndex], path.nodeIds[spurIndex + 1]));
        }
      });

      const spurNodeId = rootNodes[rootNodes.length - 1];
      const spurNode = graph.nodes.get(spurNodeId);
      const destinationNodeId = previousPath.nodeIds[previousPath.nodeIds.length - 1];
      const destinationNode = graph.nodes.get(destinationNodeId);
      if (!spurNode || !destinationNode) continue;

      const spurPath = findPathFromCandidates(
        [{ node: spurNode, distanceMeters: 0 }],
        new Map([[destinationNodeId, 0]]),
        [destinationNode.latitude, destinationNode.longitude],
        avoidanceAreas,
        blockedNodes,
        blockedEdges,
      );
      if (!spurPath) continue;

      const nodeIds = rootNodes.slice(0, -1).concat(spurPath.nodeIds);
      const edges = rootEdges.concat(spurPath.edges);
      const key = nodeIds.join('|');
      if (seen.has(key)) continue;
      seen.add(key);
      candidates.push({
        nodeIds,
        edges,
        startSnapDistance: basePath.startSnapDistance,
        destinationSnapDistance: basePath.destinationSnapDistance,
        distanceMeters: edges.reduce((total, edge) => total + edge.distanceMeters, 0)
          + basePath.startSnapDistance
          + basePath.destinationSnapDistance,
      });
    }

    candidates.sort((first, second) => first.distanceMeters - second.distanceMeters);
    const nextPath = candidates.shift();
    if (!nextPath) break;
    accepted.push(nextPath);
  }

  return accepted;
}

export function roadRouteIntersectsAvoidanceAreas(
  route: RoadRoute,
  avoidanceAreas: readonly RouteAvoidanceArea[],
  start?: Coordinate,
  destination?: Coordinate,
): boolean {
  if (avoidanceAreas.length === 0) return false;
  if (start && route.points[0] && isSegmentAvoided(start, route.points[0], avoidanceAreas)) return true;
  if (destination && route.points.length > 0
    && isSegmentAvoided(route.points[route.points.length - 1], destination, avoidanceAreas)) return true;
  return route.points.some((point, index) => (
    index < route.points.length - 1
      && avoidanceAreas.some(area => distanceToSegment(area.center, point, route.points[index + 1]) <= area.radiusMeters)
  ));
}

export function calculateRoadRoute(
  start: Coordinate,
  destination: Coordinate,
): RoadRouteResult {
  const result = findRoadPath(start, destination, []);
  return result.path
    ? { route: createRoadRoute(result.path), unavailableReason: null }
    : { route: null, unavailableReason: result.unavailableReason };
}

export function calculateRoadRouteAlternatives(
  start: Coordinate,
  destination: Coordinate,
  avoidanceAreas: readonly RouteAvoidanceArea[],
  maxRoutes = 3,
): RoadRouteAlternativesResult {
  const result = findRoadPath(start, destination, avoidanceAreas);
  if (!result.path) return { routes: [], unavailableReason: result.unavailableReason };

  const routeLimit = Math.max(1, Math.min(3, Math.floor(maxRoutes)));
  const routes = getAlternativePaths(result.path, routeLimit, avoidanceAreas).map(createRoadRoute);
  return { routes, unavailableReason: null };
}
