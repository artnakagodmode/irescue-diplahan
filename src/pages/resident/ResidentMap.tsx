import L from 'leaflet';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useLocation } from 'react-router-dom';
import 'leaflet/dist/leaflet.css';
import {
  AlertTriangle,
  ArrowUp,
  CheckCircle2,
  Clock3,
  CornerUpRight,
  Flag,
  LocateFixed,
  MapPin,
  Navigation,
  RefreshCw,
  Shield,
} from 'lucide-react';
import { toast } from 'sonner';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { DIPLAHAN_BARANGAYS } from '@/data/diplahan-barangays';
import { DIPLAHAN_BOUNDS, DIPLAHAN_CENTER, diplomahanBoundaries } from '@/data/diplahan-boundary';
import { getActiveReports, getEvacuationCenters, getSafeRoutes } from '@/lib/api';
import { findApproximateBarangayLocation } from '@/lib/geocoding';
import type { RoadRoute, RoadRouteUnavailableReason, RouteAvoidanceArea } from '@/lib/localRouting';
import {
  calculateRoadRoute,
  calculateRoadRouteThroughPublishedDetour,
  formatRouteDistance,
  roadRouteIntersectsAvoidanceAreas,
} from '@/lib/localRouting';
import { getMapFocusLocation } from '@/lib/mapFocus';
import type { EmergencyReport, EvacuationCenter, SafeRoute } from '@/types/index';

// Fix Leaflet default icon
delete (L.Icon.Default.prototype as unknown as Record<string,unknown>)._getIconUrl;
L.Icon.Default.mergeOptions({
  iconRetinaUrl: 'https://unpkg.com/leaflet@1.9.4/dist/images/marker-icon-2x.png',
  iconUrl: 'https://unpkg.com/leaflet@1.9.4/dist/images/marker-icon.png',
  shadowUrl: 'https://unpkg.com/leaflet@1.9.4/dist/images/marker-shadow.png',
});

const SEVERITY_COLORS: Record<string, string> = {
  low: '#22c55e', moderate: '#eab308', high: '#f97316', critical: '#ef4444',
};
const ARRIVAL_RADIUS_METERS = 50;
const LANDSLIDE_AVOIDANCE_RADIUS_METERS = 250;

function makeMarker(color: string) {
  return L.divIcon({
    html: `<div style="background:${color};width:14px;height:14px;border-radius:50%;border:2px solid #fff;box-shadow:0 0 6px ${color}88"></div>`,
    className: '',
    iconSize: [14, 14],
    iconAnchor: [7, 7],
  });
}

function getRouteUnavailableMessage(reason: RoadRouteUnavailableReason): string {
  switch (reason) {
    case 'start-outside-coverage':
      return 'Your location is more than 300 m from a mapped road or outside downloaded road coverage. Move closer to a mapped road and try again.';
    case 'destination-outside-coverage':
      return 'No mapped road is within 500 m of this destination. Pin it closer to a mapped road.';
    case 'disconnected':
      return 'The nearby roads are not connected in the downloaded map. Try pinning closer to a main road.';
  }
}

const shelterIcon = L.divIcon({
  html: `<div style="background:#00bcd4;width:16px;height:16px;border-radius:3px;border:2px solid #fff;display:flex;align-items:center;justify-content:center">🏥</div>`,
  className: '',
  iconSize: [16, 16],
  iconAnchor: [8, 8],
});
const myLocIcon = L.divIcon({
  html: `<div style="background:#00e5ff;width:12px;height:12px;border-radius:50%;border:3px solid #fff;box-shadow:0 0 10px #00e5ff"></div>`,
  className: '',
  iconSize: [12, 12],
  iconAnchor: [6, 6],
});

export default function ResidentMap() {
  const location = useLocation();
  const mapFocusLocation = useMemo(() => getMapFocusLocation(location.state), [location.state]);
  const mapRef = useRef<L.Map | null>(null);
  const mapDivRef = useRef<HTMLDivElement>(null);
  const markersRef = useRef<L.LayerGroup | null>(null);
  const locationLayerRef = useRef<L.LayerGroup | null>(null);
  const routeLayerRef = useRef<L.LayerGroup | null>(null);
  const destinationLayerRef = useRef<L.LayerGroup | null>(null);
  const notificationFocusLayerRef = useRef<L.LayerGroup | null>(null);
  const boundaryRef = useRef<L.GeoJSON | null>(null);
  const locationWatchRef = useRef<number | null>(null);
  const hasArrivedRef = useRef(false);
  const barangayLookupRef = useRef<AbortController | null>(null);
  const routePlanRef = useRef<RoadRoute | null>(null);
  const routePlanSignatureRef = useRef<string | null>(null);
  const [reports, setReports] = useState<EmergencyReport[]>([]);
  const [centers, setCenters] = useState<EvacuationCenter[]>([]);
  const [safeRoutes, setSafeRoutes] = useState<SafeRoute[]>([]);
  const [myPos, setMyPos] = useState<[number, number] | null>(null);
  const [myAccuracy, setMyAccuracy] = useState<number | null>(null);
  const [tracking, setTracking] = useState(false);
  const [selectedBarangay, setSelectedBarangay] = useState('');
  const [destination, setDestination] = useState<{
    name: string;
    coordinates: [number, number];
    source: 'approximate' | 'manual';
  } | null>(null);
  const [pinningDestination, setPinningDestination] = useState(false);
  const [destinationLoading, setDestinationLoading] = useState(false);
  const [roadRoutes, setRoadRoutes] = useState<RoadRoute[]>([]);
  const [selectedRouteIndex, setSelectedRouteIndex] = useState(0);
  const [isLandslideDetour, setIsLandslideDetour] = useState(false);
  const [routeBlockedByLandslide, setRouteBlockedByLandslide] = useState(false);
  const [routeUnavailableReason, setRouteUnavailableReason] = useState<RoadRouteUnavailableReason | null>(null);
  const [routeWasUpdated, setRouteWasUpdated] = useState(false);
  const [loading, setLoading] = useState(true);
  const roadRoute = roadRoutes[selectedRouteIndex] ?? null;
  const estimatedMinutes = roadRoute
    ? Math.max(1, Math.round(roadRoute.distanceMeters / 1000 / 20 * 60))
    : null;
  const landslideAvoidanceAreas = useMemo<RouteAvoidanceArea[]>(() => reports
    .filter((report): report is EmergencyReport & { latitude: number; longitude: number } => (
      report.emergency_type === 'landslide'
      && (report.status === 'open' || report.status === 'in_progress')
      && report.latitude !== null
      && report.longitude !== null
    ))
    .map(report => ({
      center: [report.latitude, report.longitude],
      radiusMeters: LANDSLIDE_AVOIDANCE_RADIUS_METERS,
    })), [reports]);
  const landslideSignature = useMemo(
    () => reports
      .filter(report => (
        report.emergency_type === 'landslide'
        && (report.status === 'open' || report.status === 'in_progress')
        && report.latitude !== null
        && report.longitude !== null
      ))
      .map(report => `${report.id}:${report.latitude},${report.longitude}`)
      .sort()
      .join('|'),
    [reports],
  );

  const loadData = useCallback(async () => {
    try {
      const [reports, cRes, routes] = await Promise.all([
        getActiveReports(),
        getEvacuationCenters(),
        getSafeRoutes(),
      ]);
      setReports(reports);
      setCenters(cRes);
      setSafeRoutes(routes);
    } catch (error) {
      toast.error('Unable to load resident map data', {
        description: error instanceof Error ? error.message : String(error),
      });
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadData();
  }, [loadData]);

  useEffect(() => () => {
    const lookup = barangayLookupRef.current;
    barangayLookupRef.current = null;
    lookup?.abort();
  }, []);

  // Init map
  useEffect(() => {
    if (!mapDivRef.current || mapRef.current) return;
    mapRef.current = L.map(mapDivRef.current, {
      center: DIPLAHAN_CENTER,
      zoom: 12,
      zoomControl: true,
    });
    L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
      attribution: '© OpenStreetMap contributors',
      maxZoom: 19,
    }).addTo(mapRef.current);
    markersRef.current = L.layerGroup().addTo(mapRef.current);
    locationLayerRef.current = L.layerGroup().addTo(mapRef.current);
    routeLayerRef.current = L.layerGroup().addTo(mapRef.current);
    destinationLayerRef.current = L.layerGroup().addTo(mapRef.current);
    notificationFocusLayerRef.current = L.layerGroup().addTo(mapRef.current);

    // Draw the published municipal outline without implying estimated barangay lines are surveyed.
    boundaryRef.current = L.geoJSON(diplomahanBoundaries as never, {
      attribution: '<a href="https://www.geoboundaries.org/">Municipal boundary: geoBoundaries, from NAMRIA / PSA / OCHA Philippines (CC BY 3.0 IGO)</a>',
      style: {
        color: '#fff',
        weight: 2,
        opacity: 0.95,
        fillColor: '#38bdf8',
        fillOpacity: 0.035,
        dashArray: '5 5',
      },
      onEachFeature: (feature, layer) => {
        layer.bindTooltip(feature.properties.name, {
          permanent: false,
          direction: 'center',
          className: 'barangay-label',
        });
      },
    }).addTo(mapRef.current);

    // Fit map to Diplahan municipal bounds on load
    mapRef.current.fitBounds(DIPLAHAN_BOUNDS, { padding: [16, 16] });

    return () => {
      if (locationWatchRef.current !== null) navigator.geolocation?.clearWatch(locationWatchRef.current);
      mapRef.current?.remove();
      mapRef.current = null;
      notificationFocusLayerRef.current = null;
    };
  }, []);

  useEffect(() => {
    const map = mapRef.current;
    const focusLayer = notificationFocusLayerRef.current;
    if (!map || !focusLayer || !mapFocusLocation) return;

    focusLayer.clearLayers();
    L.circleMarker([mapFocusLocation.latitude, mapFocusLocation.longitude], {
      radius: 15,
      color: '#0f172a',
      weight: 3,
      fillColor: '#facc15',
      fillOpacity: 0.95,
    })
      .bindPopup('Notification location')
      .addTo(focusLayer)
      .openPopup();
    map.setView([mapFocusLocation.latitude, mapFocusLocation.longitude], 17, { animate: true });
  }, [mapFocusLocation]);

  useEffect(() => {
    const map = mapRef.current;
    if (!map || !pinningDestination) return;

    const pinDestination = (event: L.LeafletMouseEvent) => {
      if (!selectedBarangay) {
        toast.error('Choose a barangay before pinning a destination.');
        return;
      }
      hasArrivedRef.current = false;
      routePlanRef.current = null;
      routePlanSignatureRef.current = null;
      setRoadRoutes([]);
      setSelectedRouteIndex(0);
      setIsLandslideDetour(false);
      setRouteBlockedByLandslide(false);
      setRouteUnavailableReason(null);
      setRouteWasUpdated(false);
      setDestination({
        name: selectedBarangay,
        coordinates: [event.latlng.lat, event.latlng.lng],
        source: 'manual',
      });
      setPinningDestination(false);
      toast.success(`Destination pinned in ${selectedBarangay}.`);
    };

    map.getContainer().style.cursor = 'crosshair';
    map.on('click', pinDestination);
    return () => {
      map.off('click', pinDestination);
      map.getContainer().style.cursor = '';
    };
  }, [pinningDestination, selectedBarangay]);

  const startLocationTracking = useCallback(() => {
    if (locationWatchRef.current !== null) return;
    if (!navigator.geolocation) {
      toast.error('Location tracking is not supported by this browser.');
      return;
    }
    try {
      locationWatchRef.current = navigator.geolocation.watchPosition(
        position => {
          setMyPos([position.coords.latitude, position.coords.longitude]);
          setMyAccuracy(position.coords.accuracy);
        },
        error => {
          locationWatchRef.current = null;
          setTracking(false);
          const message = error.code === error.PERMISSION_DENIED
            ? 'Allow location access in your browser settings to track your position.'
            : error.code === error.POSITION_UNAVAILABLE
              ? 'Your device could not determine its location.'
              : 'Location request timed out. Try again where GPS reception is better.';
          toast.error(message);
        },
        { enableHighAccuracy: true, maximumAge: 1000, timeout: 15000 },
      );
      setTracking(true);
    } catch (error) {
      toast.error('Unable to start location tracking', {
        description: error instanceof Error ? error.message : String(error),
      });
    }
  }, []);

  const toggleTracking = () => {
    if (!tracking) {
      startLocationTracking();
      return;
    }
    if (locationWatchRef.current !== null) navigator.geolocation.clearWatch(locationWatchRef.current);
    locationWatchRef.current = null;
    setTracking(false);
    toast.info('Location tracking stopped');
  };

  const centerOnMyLocation = () => {
    if (myPos) mapRef.current?.setView(myPos, 16);
    else toast.info('Start location tracking to find your position.');
  };

  const chooseDestinationBarangay = useCallback((name: string) => {
    barangayLookupRef.current?.abort();
    barangayLookupRef.current = null;
    routePlanRef.current = null;
    routePlanSignatureRef.current = null;
    setRoadRoutes([]);
    setSelectedRouteIndex(0);
    setIsLandslideDetour(false);
    setRouteBlockedByLandslide(false);
    setRouteUnavailableReason(null);
    setRouteWasUpdated(false);
    setSelectedBarangay(name);
    setDestination(null);
    setPinningDestination(false);
    hasArrivedRef.current = false;
    if (!name) {
      setDestinationLoading(false);
      return;
    }

    const controller = new AbortController();
    barangayLookupRef.current = controller;
    setDestinationLoading(true);
    void findApproximateBarangayLocation(name, controller.signal)
      .then(location => {
        if (controller.signal.aborted) return;
        if (!location) {
          toast.error(`Could not find an approximate location for ${name}. You can pin the destination manually.`);
          return;
        }

        const coordinates: [number, number] = [location.latitude, location.longitude];
        setDestination({ name, coordinates, source: 'approximate' });
        const map = mapRef.current;
        if (map) {
          if (myPos) map.fitBounds([myPos, coordinates], { padding: [48, 48], maxZoom: 15 });
          else map.setView(coordinates, 15);
        }
        if (locationWatchRef.current === null) {
          toast.info(`Approximate destination set for ${name}. Allow location access to show your route.`);
          startLocationTracking();
        } else {
          toast.success(`Approximate destination set for ${name}.`);
        }
      })
      .catch(error => {
        if (controller.signal.aborted || (error instanceof DOMException && error.name === 'AbortError')) return;
        toast.error('Unable to find barangay location', {
          description: error instanceof Error ? error.message : String(error),
        });
      })
      .finally(() => {
        if (barangayLookupRef.current === controller) {
          barangayLookupRef.current = null;
          setDestinationLoading(false);
        }
      });
  }, [myPos, startLocationTracking]);

  useEffect(() => {
    if (!destination || !myPos) {
      routePlanRef.current = null;
      routePlanSignatureRef.current = null;
      setRoadRoutes([]);
      setSelectedRouteIndex(0);
      setIsLandslideDetour(false);
      setRouteBlockedByLandslide(false);
      setRouteUnavailableReason(null);
      return;
    }

    const result = calculateRoadRoute(myPos, destination.coordinates);
    if (!result.route) {
      routePlanRef.current = null;
      routePlanSignatureRef.current = null;
      setRoadRoutes([]);
      setSelectedRouteIndex(0);
      setIsLandslideDetour(false);
      setRouteBlockedByLandslide(false);
      setRouteUnavailableReason(result.unavailableReason);
      return;
    }
    const planSignature = [
      result.route.startNodeId,
      result.route.destinationNodeId,
      destination.coordinates.join(','),
      landslideSignature,
      safeRoutes
        .filter(route => route.is_active)
        .map(route => `${route.id}:${route.report_id}:${route.path.length}`)
        .sort()
        .join(','),
    ].join('|');
    if (routePlanSignatureRef.current === planSignature) return;
    routePlanSignatureRef.current = planSignature;

    let nextRoutes = [result.route];
    let landslideDetour = false;
    if (landslideAvoidanceAreas.length > 0
      && roadRouteIntersectsAvoidanceAreas(
        result.route,
        landslideAvoidanceAreas,
        myPos,
        destination.coordinates,
      )) {
      const affectedReports = reports.filter(report => (
        report.emergency_type === 'landslide'
        && (report.status === 'open' || report.status === 'in_progress')
        && report.latitude !== null
        && report.longitude !== null
        && roadRouteIntersectsAvoidanceAreas(
          result.route,
          [{ center: [report.latitude, report.longitude], radiusMeters: LANDSLIDE_AVOIDANCE_RADIUS_METERS }],
          myPos,
          destination.coordinates,
        )
      ));
      if (affectedReports.length !== 1) {
        routePlanRef.current = null;
        setRoadRoutes([]);
        setSelectedRouteIndex(0);
        setIsLandslideDetour(false);
        setRouteBlockedByLandslide(true);
        setRouteUnavailableReason(null);
        return;
      }

      const publishedRoute = safeRoutes.find(route => (
        route.is_active && route.report_id === affectedReports[0].id
      ));
      if (!publishedRoute) {
        routePlanRef.current = null;
        setRoadRoutes([]);
        setSelectedRouteIndex(0);
        setIsLandslideDetour(false);
        setRouteBlockedByLandslide(true);
        setRouteUnavailableReason(null);
        return;
      }

      const detour = calculateRoadRouteThroughPublishedDetour(
        myPos,
        destination.coordinates,
        publishedRoute.path.map(point => [point.latitude, point.longitude] as [number, number]),
        landslideAvoidanceAreas,
        publishedRoute.title,
      );
      if (!detour.route) {
        routePlanRef.current = null;
        setRoadRoutes([]);
        setSelectedRouteIndex(0);
        setIsLandslideDetour(false);
        setRouteBlockedByLandslide(true);
        setRouteUnavailableReason(null);
        return;
      }

      nextRoutes = [detour.route];
      landslideDetour = true;
    }

    const nextRoute = nextRoutes[0];

    const previousRoute = routePlanRef.current;
    if (
      tracking
      && previousRoute
      && previousRoute.destinationNodeId === nextRoute.destinationNodeId
      && !previousRoute.nodeIds.includes(nextRoute.startNodeId)
    ) {
      setRouteWasUpdated(true);
      toast.info('You left the planned road route. Updating directions.');
    }

    routePlanRef.current = nextRoute;
    setRoadRoutes(nextRoutes);
    setSelectedRouteIndex(0);
    setIsLandslideDetour(landslideDetour);
    setRouteBlockedByLandslide(false);
    setRouteUnavailableReason(null);
  }, [destination, landslideAvoidanceAreas, landslideSignature, myPos, reports, safeRoutes, tracking]);

  useEffect(() => {
    if (!routeWasUpdated) return;
    const timer = window.setTimeout(() => setRouteWasUpdated(false), 5000);
    return () => window.clearTimeout(timer);
  }, [routeWasUpdated]);

  useEffect(() => {
    const destinationLayer = destinationLayerRef.current;
    if (!destinationLayer) return;
    destinationLayer.clearLayers();
    if (!destination) return;

    if (myPos && roadRoutes.length > 0) {
      const routeOrder = roadRoutes
        .map((_, index) => index)
        .filter(index => index !== selectedRouteIndex)
        .concat(selectedRouteIndex);
      routeOrder.forEach(index => {
        const route = roadRoutes[index];
        if (!route) return;
        const selected = index === selectedRouteIndex;
        const color = isLandslideDetour
          ? '#15803d'
          : roadRoutes.length > 1
            ? selected ? '#15803d' : '#0ea5e9'
            : '#2563eb';
        const routeSegments = route.segments ?? [route.points];
        routeSegments.forEach(segment => {
          if (segment.length < 2) return;
          const line = L.polyline(segment.map(point => L.latLng(point[0], point[1])), {
            color,
            weight: selected ? 6 : 4,
            opacity: selected ? 0.95 : 0.65,
            lineCap: 'round',
            lineJoin: 'round',
          }).addTo(destinationLayer);
          line.bindTooltip(`Route ${index + 1} · ${formatRouteDistance(route.distanceMeters)}`);
          line.on('click', () => setSelectedRouteIndex(index));
        });
        const firstRoadPoint = route.points[0];
        const lastRoadPoint = route.points[route.points.length - 1];
        const dashedLineStyle = {
          color: '#475569',
          weight: 3,
          opacity: 0.85,
          dashArray: '4 6',
        };
        if (firstRoadPoint) {
          L.polyline([myPos, [firstRoadPoint[0], firstRoadPoint[1]]], dashedLineStyle).addTo(destinationLayer);
        }
        if (lastRoadPoint) {
          L.polyline([[lastRoadPoint[0], lastRoadPoint[1]], destination.coordinates], dashedLineStyle).addTo(destinationLayer);
        }
        route.offRoadConnectors?.forEach(connector => {
          L.polyline(connector.map(point => L.latLng(point[0], point[1])), dashedLineStyle).addTo(destinationLayer);
        });
      });
    }

    L.marker(destination.coordinates, { icon: makeMarker('#2563eb') })
      .bindTooltip(`Destination: ${destination.name}`, { permanent: true, direction: 'top' })
      .addTo(destinationLayer);
  }, [destination, isLandslideDetour, myPos, roadRoutes, selectedRouteIndex]);

  useEffect(() => {
    if (!tracking || !myPos || !destination || hasArrivedRef.current) return;
    const distance = L.latLng(myPos).distanceTo(L.latLng(destination.coordinates));
    if (distance > ARRIVAL_RADIUS_METERS) return;

    hasArrivedRef.current = true;
    toast.success(`You have reached barangay ${destination.name}!`);
  }, [destination, myPos, tracking]);

  // Update markers
  useEffect(() => {
    if (!mapRef.current || !markersRef.current) return;
    markersRef.current.clearLayers();

    reports.forEach(r => {
      if (r.latitude !== null && r.longitude !== null) {
        const color = SEVERITY_COLORS[r.severity] ?? '#aaa';
        L.marker([r.latitude, r.longitude], { icon: makeMarker(color) })
          .bindPopup(`<b>${r.emergency_type.toUpperCase()}</b><br>Severity: ${r.severity}<br>Status: ${r.status}`)
          .addTo(markersRef.current!);
      }
    });

    centers.filter(c => c.status === 'active').forEach(c => {
      L.marker([c.latitude, c.longitude], { icon: shelterIcon })
        .bindPopup(`<b>${c.name}</b><br>${c.address}<br>Capacity: ${c.capacity}`)
        .addTo(markersRef.current!);
    });

  }, [reports, centers]);

  useEffect(() => {
    const routeLayer = routeLayerRef.current;
    if (!routeLayer) return;
    routeLayer.clearLayers();
    const activeReportIds = new Set(
      reports
        .filter(report => report.status === 'open' || report.status === 'in_progress')
        .map(report => report.id),
    );
    safeRoutes.filter(route => route.is_active && route.report_id !== null && activeReportIds.has(route.report_id)).forEach(route => {
      const latLngs = route.path.map(point => L.latLng(point.latitude, point.longitude));
      if (latLngs.length < 2) return;
      L.polyline(latLngs, {
        color: '#fff',
        weight: 10,
        opacity: 0.95,
        lineCap: 'round',
      }).addTo(routeLayer);
      const line = L.polyline(latLngs, {
        color: '#15803d',
        weight: 6,
        opacity: 1,
        lineCap: 'round',
      }).addTo(routeLayer);
      const content = document.createElement('div');
      const heading = document.createElement('strong');
      heading.textContent = route.title;
      const note = document.createElement('p');
      note.textContent = 'Staff-published detour proposal. Confirm road access and current conditions with responders before travel.';
      content.append(heading, note);
      line.bindPopup(content).bindTooltip(route.title);
    });
  }, [reports, safeRoutes]);

  useEffect(() => {
    if (!mapRef.current || !locationLayerRef.current) return;
    locationLayerRef.current.clearLayers();
    if (!myPos) return;
    if (myAccuracy !== null) {
      L.circle(myPos, {
        radius: myAccuracy,
        color: '#0284c7',
        weight: 1,
        fillColor: '#38bdf8',
        fillOpacity: 0.16,
      }).addTo(locationLayerRef.current);
    }
    L.marker(myPos, { icon: myLocIcon })
      .bindPopup(`<b>Your device location</b>${myAccuracy !== null ? `<br>Accuracy: about ${Math.round(myAccuracy)} m` : ''}`)
      .addTo(locationLayerRef.current);
  }, [myPos, myAccuracy]);

  useEffect(() => {
    const timer = window.setInterval(() => void loadData(), 15000);
    return () => window.clearInterval(timer);
  }, [loadData]);

  return (
    <div className="relative flex h-[calc(100dvh-56px)] flex-col overflow-y-auto md:overflow-hidden">
      {/* Top bar */}
      <div className="flex items-center justify-between px-4 py-3 border-b border-border bg-card shrink-0">
        <div>
          <h1 className="text-sm font-bold">Incident Map</h1>
          <p className="text-xs text-muted-foreground">{reports.length} active incidents</p>
        </div>
        <div className="flex items-center gap-3">
          <div className="flex items-center gap-2">
            {myAccuracy !== null && (
              <span className="hidden text-xs text-muted-foreground sm:inline">
                GPS accuracy ±{Math.round(myAccuracy)} m
              </span>
            )}
            <Button variant={tracking ? 'default' : 'outline'} size="sm" className="h-8 gap-1.5 px-2 text-xs" onClick={toggleTracking} aria-pressed={tracking}>
              <LocateFixed className="h-3.5 w-3.5" />
              {tracking ? 'Stop tracking' : 'Track my location'}
            </Button>
            {myPos && (
              <Button variant="outline" size="sm" className="h-8 w-8 p-0" aria-label="Center map on my location" onClick={centerOnMyLocation}>
                <LocateFixed className="h-3.5 w-3.5" />
              </Button>
            )}
          </div>
          <div className="hidden md:flex items-center gap-3 text-xs text-muted-foreground">
            {Object.entries(SEVERITY_COLORS).map(([k,v]) => (
              <span key={k} className="flex items-center gap-1.5">
                <span className="inline-block h-2.5 w-2.5 rounded-full" style={{background:v}} />
                {k}
              </span>
            ))}
            <span className="flex items-center gap-1.5">
              <span className="inline-block h-3 w-3 rounded-sm bg-primary/60" />shelter
            </span>
          </div>
          <Button variant="outline" size="sm" className="h-8 w-8 p-0" onClick={loadData} disabled={loading}>
            <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
          </Button>
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-2 border-b border-border bg-card px-4 py-2">
        <Select
          value={selectedBarangay}
          onValueChange={chooseDestinationBarangay}
        >
          <SelectTrigger className="h-8 w-[170px] text-xs" aria-label="Choose destination barangay">
            <SelectValue placeholder="Choose barangay" />
          </SelectTrigger>
          <SelectContent position="item-aligned" className="z-[2000]">
            {DIPLAHAN_BARANGAYS.map(barangay => (
              <SelectItem key={barangay} value={barangay}>{barangay}</SelectItem>
            ))}
          </SelectContent>
        </Select>
        <Button
          variant={pinningDestination ? 'default' : 'outline'}
          size="sm"
          className="h-8 gap-1.5 px-2 text-xs"
          disabled={!selectedBarangay || destinationLoading}
          onClick={() => setPinningDestination(active => !active)}
        >
          <MapPin className="h-3.5 w-3.5" />
          {destinationLoading
            ? 'Finding location…'
            : pinningDestination
              ? 'Tap map to pin'
              : destination
                ? 'Adjust destination pin'
                : 'Pin destination manually'}
        </Button>
        {destination && (
          <Button
            variant="ghost"
            size="sm"
            className="h-8 px-2 text-xs"
            onClick={() => {
              routePlanRef.current = null;
              routePlanSignatureRef.current = null;
              setRoadRoutes([]);
              setSelectedRouteIndex(0);
              setIsLandslideDetour(false);
              setRouteBlockedByLandslide(false);
              setRouteUnavailableReason(null);
              setRouteWasUpdated(false);
              setDestination(null);
              setPinningDestination(false);
              hasArrivedRef.current = false;
            }}
          >
            Clear
          </Button>
        )}
        <p className="basis-full text-[11px] text-muted-foreground sm:basis-auto">
          {destinationLoading
            ? `Finding an approximate map location for ${selectedBarangay}…`
            : destination
              ? `Destination: ${destination.name}${destination.source === 'approximate' ? ' · approximate pin' : ' · manual pin'}`
              : 'Choose a barangay to set a destination, or pin one directly on the map.'}
        </p>
      </div>

      <div className="flex min-h-0 flex-1 flex-col lg:flex-row">
        <section className="relative min-h-[48vh] flex-1 lg:min-h-0" aria-label="Map">
          <div ref={mapDivRef} className="absolute inset-0 w-full" />
          <div className="absolute bottom-3 left-3 z-[1000] rounded-lg border border-slate-200 bg-white/95 p-3 text-slate-800 shadow-lg backdrop-blur">
            <p className="text-xs font-semibold">Map legend</p>
            <div className="mt-2 grid grid-cols-2 gap-x-4 gap-y-1.5 text-[10px]">
              <span className="flex items-center gap-1.5"><span className="h-2.5 w-2.5 rounded-full bg-orange-500" />Incident</span>
              <span className="flex items-center gap-1.5"><span className="h-2.5 w-2.5 rounded-sm bg-cyan-500" />Evacuation center</span>
              <span className="flex items-center gap-1.5"><span className="h-1 w-3 rounded bg-blue-600" />Your route</span>
              <span className="flex items-center gap-1.5"><span className="h-2.5 w-2.5 rounded-full bg-sky-400 ring-1 ring-sky-700" />Your location</span>
            </div>
          </div>
          {safeRoutes.length > 0 && (
            <div className="absolute left-3 top-3 z-[1000] max-w-[min(22rem,calc(100%-1.5rem))] rounded-lg border border-emerald-200 bg-white/95 p-3 text-emerald-950 shadow-lg backdrop-blur">
              <p className="text-xs font-semibold">Published landslide detour{safeRoutes.length === 1 ? '' : 's'} ({safeRoutes.length})</p>
              <p className="mt-1 text-xs">{safeRoutes[0].title}</p>
              <p className="mt-1 text-[10px] leading-relaxed">
                Tap a green route for details. Confirm road access and safety with responders before travel.
              </p>
            </div>
          )}
        </section>

        <aside className="z-[1001] w-full shrink-0 overflow-y-auto border-t border-slate-200 bg-slate-50 text-slate-900 lg:w-[360px] lg:border-l lg:border-t-0">
          <div className="flex items-center justify-between bg-slate-900 px-4 py-3 text-white">
            <div className="flex items-center gap-2">
              <Navigation className="h-4 w-4" />
              <h2 className="text-sm font-semibold">Navigation</h2>
            </div>
            <span className={`rounded-full px-2 py-1 text-[10px] font-semibold ${tracking ? 'bg-emerald-500/20 text-emerald-200' : 'bg-slate-700 text-slate-200'}`}>
              <span className={`mr-1 inline-block h-1.5 w-1.5 rounded-full ${tracking ? 'bg-emerald-400' : 'bg-slate-400'}`} />
              {tracking ? 'LIVE' : 'PAUSED'}
            </span>
          </div>

          <div className="space-y-4 p-4">
            {destination ? (
              <>
                <div className="grid grid-cols-2 divide-x divide-slate-200 rounded-xl border border-slate-200 bg-white py-3">
                  <div className="px-3">
                    <p className="flex items-center gap-1.5 text-[10px] font-medium text-slate-500"><Navigation className="h-3.5 w-3.5 text-blue-600" />DISTANCE</p>
                    <p className="mt-1 text-xl font-bold">{roadRoute ? formatRouteDistance(roadRoute.distanceMeters) : '—'}</p>
                  </div>
                  <div className="px-3">
                    <p className="flex items-center gap-1.5 text-[10px] font-medium text-slate-500"><Clock3 className="h-3.5 w-3.5 text-blue-600" />EST. TIME</p>
                    <p className="mt-1 text-xl font-bold">{estimatedMinutes !== null ? `${estimatedMinutes} min` : '—'}</p>
                  </div>
                </div>

                <div className={`flex gap-2 rounded-lg border p-3 ${routeBlockedByLandslide || (myPos && routeUnavailableReason) ? 'border-amber-200 bg-amber-50 text-amber-950' : 'border-emerald-200 bg-emerald-50 text-emerald-950'}`}>
                  {routeBlockedByLandslide || (myPos && routeUnavailableReason)
                    ? <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-600" />
                    : <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-emerald-600" />}
                  <div>
                    <p className="text-xs font-semibold">
                      {routeBlockedByLandslide
                        ? 'Landslide conflict'
                        : !roadRoute
                          ? myPos ? 'Route unavailable' : 'Waiting for GPS'
                        : isLandslideDetour
                          ? 'Staff detour in use'
                          : 'Hazard screening'}
                    </p>
                    <p className="mt-0.5 text-[10px] leading-relaxed">
                      {routeBlockedByLandslide
                        ? 'The route crosses a reported landslide and no published detour is available. Contact local responders.'
                        : !roadRoute
                          ? myPos
                            ? routeUnavailableReason
                              ? getRouteUnavailableMessage(routeUnavailableReason)
                              : 'No route is available yet.'
                            : 'Allow location access to calculate an offline road route.'
                        : isLandslideDetour
                          ? 'A staff-published detour avoids the reported landslide. Confirm access with responders.'
                          : 'No active reported landslide conflict detected on this route. Road conditions can change.'}
                    </p>
                  </div>
                </div>

                {routeWasUpdated && (
                  <div role="status" className="flex items-center gap-2 rounded-lg border border-blue-200 bg-blue-50 px-3 py-2 text-xs font-medium text-blue-900">
                    <RefreshCw className="h-3.5 w-3.5 animate-spin" />
                    Route automatically updated from your location
                  </div>
                )}

                {roadRoute ? (
                  <>
                    <div className="rounded-lg border border-slate-200 bg-white p-3">
                      <p className="text-[10px] font-semibold uppercase tracking-wide text-slate-500">
                        {isLandslideDetour ? 'Published landslide detour' : 'Current route'}
                      </p>
                      <p className="mt-1 text-sm font-semibold">{roadRoute.instructions[0]}</p>
                      {roadRoutes.length > 1 && (
                        <div className="mt-3 flex flex-wrap gap-1.5" aria-label="Choose a route alternative">
                          {roadRoutes.map((route, index) => (
                            <Button
                              key={`${route.startNodeId}-${route.destinationNodeId}-${index}`}
                              variant={selectedRouteIndex === index ? 'default' : 'outline'}
                              size="sm"
                              className="h-7 px-2 text-[10px]"
                              onClick={() => setSelectedRouteIndex(index)}
                            >
                              Route {index + 1} · {formatRouteDistance(route.distanceMeters)}
                            </Button>
                          ))}
                        </div>
                      )}
                    </div>
                    <div className="rounded-lg border border-slate-200 bg-white p-3">
                      <p className="mb-3 text-xs font-semibold">Route steps</p>
                      <ol className="space-y-0">
                        {roadRoute.instructions.map((instruction, index) => (
                          <li key={`${index}-${instruction}`} className="relative flex gap-3 pb-4 last:pb-0">
                            {index < roadRoute.instructions.length - 1 && <span className="absolute left-[9px] top-5 h-full border-l border-slate-200" />}
                            <span className="z-10 flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-blue-100 text-blue-700">
                              {index === 0 ? <ArrowUp className="h-3 w-3" /> : <CornerUpRight className="h-3 w-3" />}
                            </span>
                            <span className="pt-0.5 text-xs leading-relaxed">{instruction}</span>
                          </li>
                        ))}
                        <li className="flex gap-3 pt-1">
                          <span className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-emerald-100 text-emerald-700"><Flag className="h-3 w-3" /></span>
                          <span className="pt-0.5 text-xs font-medium">Arrive at {destination.name}</span>
                        </li>
                      </ol>
                    </div>
                  </>
                ) : (
                  <div className="rounded-lg border border-slate-200 bg-white p-3 text-xs leading-relaxed text-slate-700">
                    {destinationLoading
                      ? `Finding an approximate map location for ${destination.name}…`
                      : !myPos
                        ? 'Allow location access or start tracking to calculate an offline road route.'
                        : routeBlockedByLandslide
                          ? 'No usable route is available around the reported landslide. Contact local responders.'
                          : routeUnavailableReason
                            ? getRouteUnavailableMessage(routeUnavailableReason)
                            : 'Calculating your offline road route…'}
                  </div>
                )}

                <p className="text-[10px] leading-relaxed text-slate-500">
                  GPS stays on this device. Time is an estimate based on local road speed; confirm road access and conditions before travel.
                  {' '}<a className="underline" href="https://www.openstreetmap.org/copyright" target="_blank" rel="noreferrer">© OpenStreetMap contributors</a>
                </p>
                <div className="flex gap-2">
                  <Button className="flex-1 gap-2" onClick={toggleTracking}>
                    {tracking ? <><LocateFixed className="h-4 w-4" />Pause navigation</> : <><Navigation className="h-4 w-4" />Start navigation</>}
                  </Button>
                  {myPos && (
                    <Button variant="outline" size="icon" aria-label="Center map on my location" onClick={centerOnMyLocation}>
                      <LocateFixed className="h-4 w-4" />
                    </Button>
                  )}
                </div>
              </>
            ) : (
              <div className="rounded-xl border border-dashed border-slate-300 bg-white p-5 text-center">
                <MapPin className="mx-auto h-6 w-6 text-blue-600" />
                <p className="mt-2 text-sm font-semibold">Choose a destination</p>
                <p className="mt-1 text-xs leading-relaxed text-slate-500">
                  Select a barangay above or pin a destination on the map. Start tracking to get live route updates.
                </p>
              </div>
            )}
          </div>
        </aside>
      </div>
    </div>
  );
}
