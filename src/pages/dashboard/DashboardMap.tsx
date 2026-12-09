import L from 'leaflet';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import 'leaflet/dist/leaflet.css';
import { format } from 'date-fns';
import {
  AlertTriangle, Bell, Check, Crosshair, Layers, LocateFixed,
  Map as MapIcon, Maximize2, RefreshCw, RotateCcw, Route, Search, Shield, Undo2, UserPlus, X,
} from 'lucide-react';
import { useLocation } from 'react-router-dom';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { useAuth } from '@/contexts/AuthContext';
import { DIPLAHAN_BARANGAYS } from '@/data/diplahan-barangays';
import { DIPLAHAN_BOUNDS, DIPLAHAN_CENTER, diplomahanBoundaries } from '@/data/diplahan-boundary';
import {
  assignResponder, createSafeRoute, dispatchNotification, getAllReports,
  getEvacuationCenters, getIotDevices, getReportById, getSafeRoutes, getStaffProfiles,
} from '@/lib/api';
import { calculateLandslideDetourCandidates, formatRouteDistance, type RoadRoute } from '@/lib/localRouting';
import { getMapFocusLocation } from '@/lib/mapFocus';
import type { EmergencyReport, EvacuationCenter, IotDevice, Profile, SafeRoute } from '@/types/index';

delete (L.Icon.Default.prototype as unknown as Record<string, unknown>)._getIconUrl;
L.Icon.Default.mergeOptions({
  iconRetinaUrl: 'https://unpkg.com/leaflet@1.9.4/dist/images/marker-icon-2x.png',
  iconUrl: 'https://unpkg.com/leaflet@1.9.4/dist/images/marker-icon.png',
  shadowUrl: 'https://unpkg.com/leaflet@1.9.4/dist/images/marker-shadow.png',
});

function markerIcon(color: string, iconPath: string, pulse = false) {
  return L.divIcon({
    html: `<div style="width:28px;height:34px;display:grid;place-items:center;position:relative"><span style="position:absolute;bottom:0;width:20px;height:20px;transform:rotate(-45deg);border-radius:50% 50% 50% 0;background:${color};border:2px solid white;box-shadow:0 1px 5px #0f172a88;${pulse ? 'animation:incident-marker-pulse 1s ease-in-out infinite' : ''}"></span><svg viewBox="0 0 24 24" aria-hidden="true" style="position:relative;z-index:1;width:13px;height:13px;margin-top:-7px;fill:none;stroke:white;stroke-width:2;stroke-linecap:round;stroke-linejoin:round">${iconPath}</svg></div>`,
    className: '', iconSize: [28, 34], iconAnchor: [14, 34],
  });
}
const sensorIcon = markerIcon('#1672c4', '<path d="M12 22s8-4.5 8-12a8 8 0 1 0-16 0c0 7.5 8 12 8 12Z"/><circle cx="12" cy="10" r="2.5"/>');
const shelterIcon = markerIcon('#64748b', '<path d="m3 10 9-7 9 7v10a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1z"/><path d="M9 21v-8h6v8"/>');

interface SelectedReport extends EmergencyReport { _selected?: boolean }

const GENERATED_DETOUR_COLORS = ['#2563eb', '#d97706', '#7c3aed'];

function createIncidentPopup(report: EmergencyReport, onGenerateRoute: (() => void) | null) {
  const content = document.createElement('div');
  const heading = document.createElement('strong');
  heading.textContent = `${report.emergency_type} incident`;
  content.append(heading);

  const details = document.createElement('p');
  details.textContent = `Severity: ${report.severity} · Status: ${report.status.replace('_', ' ')}`;
  content.append(details);

  if (report.address_text) {
    const address = document.createElement('p');
    address.textContent = report.address_text;
    content.append(address);
  }

  if (onGenerateRoute) {
    const routeButton = document.createElement('button');
    routeButton.type = 'button';
    routeButton.textContent = 'Generate road detours';
    routeButton.className = 'mt-2 rounded bg-amber-600 px-2 py-1 text-xs font-semibold text-white hover:bg-amber-700';
    routeButton.addEventListener('click', event => {
      event.stopPropagation();
      onGenerateRoute();
    });
    content.append(routeButton);
  }

  return content;
}

export default function DashboardMap({ embedded = false }: { embedded?: boolean }) {
  const location = useLocation();
  const mapFocusLocation = useMemo(() => getMapFocusLocation(location.state), [location.state]);
  const mapFocusReportId = useMemo(() => new URLSearchParams(location.search).get('reportId'), [location.search]);
  const mapRef = useRef<L.Map | null>(null);
  const mapDivRef = useRef<HTMLDivElement>(null);
  const layerRef = useRef<L.LayerGroup | null>(null);
  const notificationFocusLayerRef = useRef<L.LayerGroup | null>(null);
  const routeLayerRef = useRef<L.LayerGroup | null>(null);
  const boundaryRef = useRef<L.GeoJSON | null>(null);
  const { user, profile } = useAuth();
  const [reports, setReports] = useState<EmergencyReport[]>([]);
  const [centers, setCenters] = useState<EvacuationCenter[]>([]);
  const [devices, setDevices] = useState<IotDevice[]>([]);
  const [safeRoutes, setSafeRoutes] = useState<SafeRoute[]>([]);
  const [staff, setStaff] = useState<Profile[]>([]);
  const [selected, setSelected] = useState<SelectedReport | null>(null);
  const [loading, setLoading] = useState(true);
  const [showLegend, setShowLegend] = useState(true);
  const [searchText, setSearchText] = useState('');
  const [barangayFilter, setBarangayFilter] = useState('all');
  const [incidentFilter, setIncidentFilter] = useState('all');
  const [statusFilter, setStatusFilter] = useState('all');
  const [dateFilter, setDateFilter] = useState('7');
  const [dispatchOpen, setDispatchOpen] = useState(false);
  const [responderId, setResponderId] = useState('');
  const [dispatching, setDispatching] = useState(false);
  const [drawingRoute, setDrawingRoute] = useState(false);
  const [routePoints, setRoutePoints] = useState<SafeRoute['path']>([]);
  const [routeTitle, setRouteTitle] = useState('Landslide detour');
  const [generatedRoutes, setGeneratedRoutes] = useState<RoadRoute[]>([]);
  const [selectedGeneratedRouteIndex, setSelectedGeneratedRouteIndex] = useState(0);
  const [savingRoute, setSavingRoute] = useState(false);
  const seenReportIdsRef = useRef<Set<string> | null>(null);
  const pulsingReportsRef = useRef<Map<string, number>>(new Map());
  const requestedFocusReportIdRef = useRef<string | null>(null);
  const focusedReportIdRef = useRef<string | null>(null);
  const [pulsingReportIds, setPulsingReportIds] = useState<Set<string>>(new Set());
  const canAssignResponders = profile?.role === 'supervisor' || profile?.role === 'admin';

  const filteredReports = useMemo(() => reports.filter(report => {
    if (report.id === mapFocusReportId) return true;
    const query = searchText.trim().toLowerCase();
    if (query && !`${report.emergency_type} ${report.address_text ?? ''} ${report.description ?? ''}`.toLowerCase().includes(query)) return false;
    if (incidentFilter !== 'all' && report.emergency_type !== incidentFilter) return false;
    if (statusFilter !== 'all' && report.status !== statusFilter) return false;
    if (barangayFilter !== 'all') {
      const address = (report.address_text ?? '').toLowerCase();
      if (!address.includes(barangayFilter.toLowerCase())) return false;
    }
    if (dateFilter !== 'all') {
      const days = Number(dateFilter);
      if (Number.isFinite(days) && Date.now() - new Date(report.created_at).getTime() > days * 24 * 60 * 60 * 1000) return false;
    }
    return true;
  }), [reports, searchText, incidentFilter, statusFilter, barangayFilter, dateFilter, mapFocusReportId]);

  const loadData = useCallback(async () => {
    setLoading(true);
    const [rRes, cData, deviceData, routes] = await Promise.all([
      getAllReports(0, 200, {}),
      getEvacuationCenters(),
      getIotDevices(),
      getSafeRoutes(),
    ]);
    const now = Date.now();
    if (!seenReportIdsRef.current) {
      rRes.data.forEach(report => {
        const createdAt = Date.parse(report.created_at);
        if (
          report.latitude !== null
          && report.longitude !== null
          && (report.status === 'open' || report.status === 'in_progress')
          && Number.isFinite(createdAt)
          && now - createdAt < 90000
        ) {
          pulsingReportsRef.current.set(report.id, createdAt + 90000);
        }
      });
    }
    const activeReportIds = new Set(
      rRes.data
        .filter(report => report.status === 'open' || report.status === 'in_progress')
        .map(report => report.id),
    );
    const currentIds = new Set(rRes.data.map(report => report.id));
    if (seenReportIdsRef.current) {
      const newReports = rRes.data.filter(report => !seenReportIdsRef.current?.has(report.id));
      newReports.forEach(report => {
        pulsingReportsRef.current.set(report.id, Date.now() + 90000);
      });
    }
    seenReportIdsRef.current = currentIds;
    pulsingReportsRef.current.forEach((expiresAt, id) => {
      if (expiresAt <= now || !activeReportIds.has(id)) pulsingReportsRef.current.delete(id);
    });
    setPulsingReportIds(new Set(pulsingReportsRef.current.keys()));
    setReports(current => {
      const focusedReport = current.find(report => report.id === mapFocusReportId);
      return focusedReport && !rRes.data.some(report => report.id === focusedReport.id)
        ? [...rRes.data, focusedReport]
        : rRes.data;
    });
    setSelected(current => current ? rRes.data.find(report => report.id === current.id) ?? current : null);
    setCenters(cData);
    setDevices(deviceData);
    setSafeRoutes(routes);
    setLoading(false);
  }, [mapFocusReportId]);

  const startRouteDrawing = useCallback((report: EmergencyReport) => {
    if (report.emergency_type !== 'landslide' || !canAssignResponders) return;
    setSelected(report);
    setGeneratedRoutes([]);
    setSelectedGeneratedRouteIndex(0);
    setRoutePoints([]);
    setRouteTitle('Landslide detour');
    setDispatchOpen(false);
    setDrawingRoute(true);
    toast.info('Click the map to draw a proposal. Add at least two points, staying on roads where possible.');
  }, [canAssignResponders]);

  const generateRouteCandidates = useCallback((report: EmergencyReport) => {
    if (report.emergency_type !== 'landslide' || !canAssignResponders) return;
    if (report.status !== 'open' && report.status !== 'in_progress') {
      toast.error('Generate detours only for open or in-progress landslide reports.');
      return;
    }
    if (report.latitude === null || report.longitude === null) {
      toast.error('This landslide report does not include GPS coordinates.');
      return;
    }

    setSelected(report);
    setDispatchOpen(false);
    setGeneratedRoutes([]);
    setSelectedGeneratedRouteIndex(0);
    setRoutePoints([]);
    setDrawingRoute(false);
    const candidates = calculateLandslideDetourCandidates([report.latitude, report.longitude]);
    if (candidates.length === 0) {
      toast.error('No road-following detour candidates were found around this report. You can draw a route manually.');
      return;
    }

    setGeneratedRoutes(candidates);
    setSelectedGeneratedRouteIndex(0);
    setRoutePoints(candidates[0].points.map(([latitude, longitude]) => ({ latitude, longitude })));
    setRouteTitle('Landslide detour 1');
    const allCandidatePoints = candidates.flatMap(route => route.points);
    mapRef.current?.fitBounds(
      L.latLngBounds(allCandidatePoints.map(([latitude, longitude]) => L.latLng(latitude, longitude))),
      { padding: [40, 40], maxZoom: 16 },
    );
    toast.info(`Generated ${candidates.length} approximate road route${candidates.length === 1 ? '' : 's'}. Review road conditions before publishing.`);
  }, [canAssignResponders]);

  useEffect(() => { loadData(); }, [loadData]);

  useEffect(() => {
    if (!mapFocusReportId) {
      requestedFocusReportIdRef.current = null;
      focusedReportIdRef.current = null;
      return;
    }
    if (requestedFocusReportIdRef.current === mapFocusReportId) return;

    requestedFocusReportIdRef.current = mapFocusReportId;
    let active = true;
    void getReportById(mapFocusReportId).then(report => {
      if (!active) return;
      if (!report) {
        toast.error('The requested emergency report could not be found.');
        return;
      }
      setReports(current => current.some(item => item.id === report.id) ? current : [report, ...current]);
    });

    return () => { active = false; };
  }, [mapFocusReportId]);

  useEffect(() => {
    if (canAssignResponders) getStaffProfiles().then(setStaff);
  }, [canAssignResponders]);

  useEffect(() => {
    if (!mapDivRef.current || mapRef.current) return;
    mapRef.current = L.map(mapDivRef.current, { center: DIPLAHAN_CENTER, zoom: 12, zoomControl: false });
    L.control.zoom({ position: 'topleft' }).addTo(mapRef.current);
    const satellite = L.tileLayer(
      'https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}',
      { attribution: 'Tiles © Esri — Source: Esri, Maxar, Earthstar Geographics, and the GIS User Community', maxZoom: 19 },
    ).addTo(mapRef.current);
    const streets = L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
      attribution: '© OpenStreetMap contributors', maxZoom: 19,
    });
    const placeLabels = L.tileLayer(
      'https://server.arcgisonline.com/ArcGIS/rest/services/Reference/World_Boundaries_and_Places/MapServer/tile/{z}/{y}/{x}',
      { attribution: 'Place names and boundaries © Esri', maxZoom: 19 },
    ).addTo(mapRef.current);
    layerRef.current = L.layerGroup().addTo(mapRef.current);

    // This outline is the published municipal ADM3 polygon, not synthetic barangay shapes.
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

    L.control.layers({ Satellite: satellite, Streets: streets }, {
      'Place labels': placeLabels,
      'Municipal boundary': boundaryRef.current,
    }, {
      collapsed: true, position: 'topright',
    }).addTo(mapRef.current);
    L.control.scale({ imperial: false, metric: true, maxWidth: 100, position: 'bottomright' }).addTo(mapRef.current);
    routeLayerRef.current = L.layerGroup().addTo(mapRef.current);
    notificationFocusLayerRef.current = L.layerGroup().addTo(mapRef.current);
    mapRef.current.fitBounds(DIPLAHAN_BOUNDS, { padding: [16, 16] });

    return () => {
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
    if (!mapFocusReportId) return;
    if (focusedReportIdRef.current === mapFocusReportId) return;

    const report = reports.find(item => item.id === mapFocusReportId);
    const map = mapRef.current;
    const focusLayer = notificationFocusLayerRef.current;
    if (!report || !map || !focusLayer) return;

    focusedReportIdRef.current = mapFocusReportId;
    setSelected(report);
    setResponderId('');
    setDispatchOpen(canAssignResponders && (report.status === 'open' || report.status === 'in_progress'));

    if (report.latitude === null || report.longitude === null) {
      toast.error('This report does not include GPS coordinates.');
      return;
    }

    focusLayer.clearLayers();
    L.circleMarker([report.latitude, report.longitude], {
      radius: 17,
      color: '#0f172a',
      weight: 3,
      fillColor: '#facc15',
      fillOpacity: 0.95,
    })
      .bindPopup('Emergency report location')
      .addTo(focusLayer)
      .openPopup();
    map.setView([report.latitude, report.longitude], 17, { animate: true });
  }, [mapFocusReportId, reports, canAssignResponders]);

  useEffect(() => {
    const reportLayer = layerRef.current;
    if (!reportLayer) return;
    reportLayer.clearLayers();
    filteredReports.forEach(r => {
      if (r.status !== 'open' && r.status !== 'in_progress') return;
      if (r.latitude === null || r.longitude === null) return;
      const reportPosition: [number, number] = [r.latitude, r.longitude];
      L.circleMarker(reportPosition, {
        radius: 12,
        color: '#dc2626',
        weight: 2,
        fillColor: '#ef4444',
        fillOpacity: 0.65,
        className: 'incident-location-pulse',
        interactive: false,
      }).addTo(reportLayer);
      L.marker(reportPosition, {
        icon: markerIcon(
          '#c62828',
          '<path d="M12 8v4m0 4h.01"/><path d="M10.3 3.86 1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.7 3.86a2 2 0 0 0-3.4 0Z"/>',
          pulsingReportIds.has(r.id),
        ),
        interactive: true,
        keyboard: true,
        title: `Open ${r.emergency_type} incident details`,
        alt: `${r.emergency_type} incident`,
        riseOnHover: true,
        bubblingMouseEvents: false,
      })
        .bindTooltip(`${pulsingReportIds.has(r.id) ? 'NEW · ' : ''}${r.emergency_type.toUpperCase()} · ${r.severity.toUpperCase()}`, { direction: 'top' })
        .bindPopup(createIncidentPopup(
          r,
          r.emergency_type === 'landslide'
          && (r.status === 'open' || r.status === 'in_progress')
          && canAssignResponders
            ? () => generateRouteCandidates(r)
            : null,
        ))
        .on('click', event => {
          L.DomEvent.stopPropagation(event.originalEvent);
          setSelected(r);
          setResponderId('');
          setDispatchOpen(canAssignResponders);
          mapRef.current?.setView(reportPosition, 17, { animate: true });
        })
        .addTo(reportLayer);
    });
    devices.filter(device => device.status === 'active').forEach(device => {
      L.marker([device.latitude, device.longitude], { icon: sensorIcon })
        .bindTooltip(`${device.name} · ${device.last_reading === null ? 'No reading' : `${device.last_reading} ${device.alert_unit}`}`, { direction: 'top' })
        .addTo(reportLayer);
    });
    centers.filter(c => c.status === 'active').forEach(c => {
      L.marker([c.latitude, c.longitude], { icon: shelterIcon })
        .bindTooltip(c.name, { direction: 'top' })
        .addTo(reportLayer);
    });
  }, [filteredReports, reports, centers, devices, pulsingReportIds, canAssignResponders, generateRouteCandidates]);

  useEffect(() => {
    const map = mapRef.current;
    const routeLayer = routeLayerRef.current;
    if (!map || !routeLayer) return;
    const addRoute = (points: SafeRoute['path'], title: string, draft = false, generated = false) => {
      const latLngs = points.map(point => L.latLng(point.latitude, point.longitude));
      if (latLngs.length < 2) return;
      L.polyline(latLngs, {
        color: draft ? '#f59e0b' : '#15803d',
        weight: 10,
        opacity: 0.9,
        lineCap: 'round',
        dashArray: draft && !generated ? '8 10' : undefined,
      }).addTo(routeLayer);
      const line = L.polyline(latLngs, {
        color: draft ? '#f59e0b' : '#15803d',
        weight: 6,
        opacity: 1,
        lineCap: 'round',
        dashArray: draft && !generated ? '8 10' : undefined,
      }).addTo(routeLayer);
      const content = document.createElement('div');
      const heading = document.createElement('strong');
      heading.textContent = title;
      const note = document.createElement('p');
      note.textContent = draft
        ? generated
          ? 'Automatically generated road candidate. Review the route and confirm current access before publishing.'
          : 'Manual draft — click the map to add waypoints.'
        : 'Staff-published route proposal. Confirm road access and safety with responders before travel.';
      content.append(heading, note);
      line.bindPopup(content);
    };

    routeLayer.clearLayers();
    const activeReportIds = new Set(
      reports
        .filter(report => report.status === 'open' || report.status === 'in_progress')
        .map(report => report.id),
    );
    safeRoutes
      .filter(route => route.is_active && route.report_id !== null && activeReportIds.has(route.report_id))
      .forEach(route => addRoute(route.path, route.title));
    const isGeneratedPreview = generatedRoutes.length > 0 && !drawingRoute;
    if (isGeneratedPreview) {
      generatedRoutes.forEach((route, index) => {
        const selectedCandidate = index === selectedGeneratedRouteIndex;
        const latLngs = route.points.map(([latitude, longitude]) => L.latLng(latitude, longitude));
        if (latLngs.length < 2) return;

        L.polyline(latLngs, {
          color: '#fff',
          weight: selectedCandidate ? 12 : 9,
          opacity: 0.95,
          lineCap: 'round',
          lineJoin: 'round',
        }).addTo(routeLayer);
        const line = L.polyline(latLngs, {
          color: GENERATED_DETOUR_COLORS[index % GENERATED_DETOUR_COLORS.length],
          weight: selectedCandidate ? 7 : 5,
          opacity: selectedCandidate ? 1 : 0.78,
          lineCap: 'round',
          lineJoin: 'round',
        }).addTo(routeLayer);
        line
          .bindTooltip(`Option ${index + 1} · ${formatRouteDistance(route.distanceMeters)} · Click to select`, { sticky: true })
          .on('click', event => {
            L.DomEvent.stopPropagation(event.originalEvent);
            setSelectedGeneratedRouteIndex(index);
            setRoutePoints(route.points.map(([latitude, longitude]) => ({ latitude, longitude })));
            setRouteTitle(`Landslide detour ${index + 1}`);
          });
      });
    } else if (routePoints.length >= 2) {
      addRoute(routePoints, routeTitle, true);
    }
    routePoints.forEach((point, index) => {
      if (isGeneratedPreview && index !== 0 && index !== routePoints.length - 1) return;
      L.circleMarker([point.latitude, point.longitude], {
        radius: index === 0 || index === routePoints.length - 1 ? 6 : 4,
        color: '#fff',
        weight: 2,
        fillColor: '#d97706',
        fillOpacity: 1,
      }).addTo(routeLayer);
    });
  }, [reports, routePoints, routeTitle, safeRoutes, generatedRoutes, selectedGeneratedRouteIndex, drawingRoute]);

  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;
    const mapElement = map.getContainer();
    mapElement.style.cursor = drawingRoute ? 'crosshair' : '';
    if (!drawingRoute) return () => { mapElement.style.cursor = ''; };

    const addWaypoint = (event: L.LeafletMouseEvent) => {
      setRoutePoints(points => {
        if (points.length >= 100) {
          toast.error('A route can contain no more than 100 points.');
          return points;
        }
        return [...points, {
          latitude: Number(event.latlng.lat.toFixed(6)),
          longitude: Number(event.latlng.lng.toFixed(6)),
        }];
      });
    };
    map.on('click', addWaypoint);
    return () => {
      map.off('click', addWaypoint);
      mapElement.style.cursor = '';
    };
  }, [drawingRoute]);

  useEffect(() => {
    const timer = window.setInterval(() => void loadData(), 15000);
    return () => window.clearInterval(timer);
  }, [loadData]);

  const pingSelectedLocation = () => {
    if (!selected || selected.latitude === null || selected.longitude === null) {
      toast.error('This report does not include GPS coordinates.');
      return;
    }
    mapRef.current?.setView([selected.latitude, selected.longitude], 16);
    setDispatchOpen(true);
  };

  const handleAssignResponder = async () => {
    if (!selected || !user || !responderId) return;
    setDispatching(true);
    const { error } = await assignResponder(selected.id, responderId, user.id, 'Dispatched from the live incident map');
    if (error) {
      toast.error(error.message);
    } else {
      toast.success('Responder dispatched to the reported location.');
      setDispatchOpen(false);
      setResponderId('');
      await loadData();
    }
    setDispatching(false);
  };

  const cancelRouteDrawing = () => {
    setDrawingRoute(false);
    setRoutePoints([]);
    setGeneratedRoutes([]);
    setSelectedGeneratedRouteIndex(0);
  };

  const handleSaveRoute = async () => {
    if (!selected || !user || routePoints.length < 2 || routeTitle.trim() === '') return;
    if (routePoints.length > 100) {
      toast.error('This route exceeds the 100-point publication limit. Choose a shorter candidate or draw a simpler route.');
      return;
    }
    setSavingRoute(true);
    const result = await createSafeRoute({
      report_id: selected.id,
      title: routeTitle.trim(),
      path: routePoints,
    });
    if (result.error || !result.data) {
      toast.error(result.error?.message ?? 'The route could not be saved.');
      setSavingRoute(false);
      return;
    }

    const newRoute = result.data;
    setSafeRoutes(routes => [newRoute, ...routes.filter(route => route.report_id !== selected.id)]);
    setDrawingRoute(false);
    setRoutePoints([]);
    setGeneratedRoutes([]);
    setSelectedGeneratedRouteIndex(0);
    const notice = await dispatchNotification({
      title: 'Landslide detour available',
      body: `${newRoute.title} is now shown on the resident incident map. Confirm current road access and safety with responders before travel.`,
      target_role: 'resident',
    });
    if (notice.error) toast.error(`Route published, but residents could not be notified: ${notice.error.message}`);
    else toast.success('Safe route published and residents notified.');
    setSavingRoute(false);
  };

  const openCount = filteredReports.filter(r => r.status === 'open').length;
  const inProgressCount = filteredReports.filter(r => r.status === 'in_progress').length;
  const resetMapView = () => mapRef.current?.fitBounds(DIPLAHAN_BOUNDS, { padding: [16, 16] });
  const locateUser = () => {
    if (!navigator.geolocation) {
      toast.error('Geolocation is not supported by this browser.');
      return;
    }
    navigator.geolocation.getCurrentPosition(
      position => mapRef.current?.setView([position.coords.latitude, position.coords.longitude], 16),
      () => toast.error('Could not access your current location.'),
      { enableHighAccuracy: true, timeout: 10000 },
    );
  };
  const toggleFullscreen = () => {
    const element = mapRef.current?.getContainer();
    if (!element) return;
    if (document.fullscreenElement) void document.exitFullscreen();
    else void element.requestFullscreen();
  };

  return (
    <div className={embedded
      ? 'flex h-full min-h-[390px] flex-col overflow-hidden rounded-md border border-border bg-card shadow-sm'
      : 'flex h-[calc(100vh-56px)] min-h-[680px] flex-col bg-slate-100'}>
      {!embedded && (
        <div className="shrink-0 border-b border-slate-200 bg-white px-4 py-3">
          <div className="mb-3 flex items-center justify-between">
            <div>
              <h1 className="text-xl font-bold text-slate-900">GIS Map</h1>
              <p className="text-xs font-medium text-slate-600">Real-Time Monitoring and Incident Mapping</p>
            </div>
            <div className="hidden items-center gap-2 sm:flex">
              <span className="rounded-full bg-red-50 px-3 py-1 text-xs font-bold text-red-700">{openCount} Open Incidents</span>
              <span className="rounded-full bg-amber-50 px-3 py-1 text-xs font-bold text-amber-700">{inProgressCount} In Progress</span>
            </div>
          </div>
          <div className="grid grid-cols-1 gap-2 lg:grid-cols-[1.35fr_1fr_1fr_1fr_1fr_auto_auto]">
            <div className="relative">
              <Search className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-500" />
              <Input value={searchText} onChange={event => setSearchText(event.target.value)} placeholder="Search Location" className="h-10 pl-9" aria-label="Search Location" />
            </div>
            <Select value={barangayFilter} onValueChange={setBarangayFilter}>
              <SelectTrigger className="h-10"><SelectValue placeholder="Select Barangay" /></SelectTrigger>
              <SelectContent>{['all', ...DIPLAHAN_BARANGAYS].map(value => <SelectItem key={value} value={value}>{value === 'all' ? 'All Barangays' : value}</SelectItem>)}</SelectContent>
            </Select>
            <Select value={incidentFilter} onValueChange={setIncidentFilter}>
              <SelectTrigger className="h-10"><SelectValue placeholder="Incident Type" /></SelectTrigger>
              <SelectContent>{['all', 'accident', 'fire', 'flood', 'medical', 'landslide', 'earthquake', 'other'].map(value => <SelectItem key={value} value={value}>{value === 'all' ? 'All Incident Types' : value.charAt(0).toUpperCase() + value.slice(1)}</SelectItem>)}</SelectContent>
            </Select>
            <Select value={statusFilter} onValueChange={setStatusFilter}>
              <SelectTrigger className="h-10"><SelectValue placeholder="Incident Status" /></SelectTrigger>
              <SelectContent>{['all', 'open', 'in_progress', 'resolved', 'closed'].map(value => <SelectItem key={value} value={value}>{value === 'all' ? 'All Statuses' : value.replace('_', ' ').replace(/\b\w/g, letter => letter.toUpperCase())}</SelectItem>)}</SelectContent>
            </Select>
            <Select value={dateFilter} onValueChange={setDateFilter}>
              <SelectTrigger className="h-10"><SelectValue placeholder="Date Range" /></SelectTrigger>
              <SelectContent><SelectItem value="7">Last 7 Days</SelectItem><SelectItem value="30">Last 30 Days</SelectItem><SelectItem value="365">Last 12 Months</SelectItem><SelectItem value="all">All Dates</SelectItem></SelectContent>
            </Select>
            <Button className="h-10 px-5"><Search className="mr-2 h-4 w-4" />Search</Button>
            <Button variant="outline" className="h-10 px-4" onClick={() => { setSearchText(''); setBarangayFilter('all'); setIncidentFilter('all'); setStatusFilter('all'); setDateFilter('7'); }}>
              <RotateCcw className="mr-2 h-4 w-4" />Reset
            </Button>
          </div>
        </div>
      )}

      <div className="flex-1 min-h-0 relative">
        <div ref={mapDivRef} className="absolute inset-0" />
        {!embedded && (
          <div className="absolute right-3 top-3 z-[1000] flex flex-col gap-1">
            <div className="overflow-hidden rounded-lg border border-slate-300 bg-white shadow-lg">
              <button type="button" aria-label="Zoom in" className="flex h-10 w-10 items-center justify-center border-b border-slate-200 text-xl font-bold text-slate-800 hover:bg-slate-50" onClick={() => mapRef.current?.zoomIn()}>+</button>
              <button type="button" aria-label="Zoom out" className="flex h-10 w-10 items-center justify-center text-xl font-bold text-slate-800 hover:bg-slate-50" onClick={() => mapRef.current?.zoomOut()}>−</button>
            </div>
            <div className="overflow-hidden rounded-lg border border-slate-300 bg-white shadow-lg">
              <button type="button" aria-label="Current location" title="Current Location" className="flex h-10 w-10 items-center justify-center border-b border-slate-200 text-slate-800 hover:bg-slate-50" onClick={locateUser}><Crosshair className="h-5 w-5" /></button>
              <button type="button" aria-label="Fullscreen" title="Fullscreen" className="flex h-10 w-10 items-center justify-center border-b border-slate-200 text-slate-800 hover:bg-slate-50" onClick={toggleFullscreen}><Maximize2 className="h-5 w-5" /></button>
              <button type="button" aria-label="Map layers" title="Map Layers" className="flex h-10 w-10 items-center justify-center border-b border-slate-200 text-slate-800 hover:bg-slate-50" onClick={() => setShowLegend(value => !value)}><Layers className="h-5 w-5" /></button>
              <button type="button" aria-label="Reset map view" title="Reset Map View" className="flex h-10 w-10 items-center justify-center text-slate-800 hover:bg-slate-50" onClick={resetMapView}><RotateCcw className="h-5 w-5" /></button>
            </div>
          </div>
        )}

        {/* Legend */}
        {showLegend && (
          <div className="absolute bottom-4 left-3 z-[1000] min-w-[160px] rounded border border-slate-200 bg-white/95 p-3 text-slate-700 shadow-lg backdrop-blur">
            <p className="text-sm font-bold mb-2">Map Legend</p>
            <div className="mb-1 flex items-center gap-2 text-sm"><span className="h-3 w-3 rounded-full bg-red-700 ring-2 ring-red-100" />Road Accident</div>
            <div className="mb-1 flex items-center gap-2 text-sm"><span className="h-3 w-3 rounded-full bg-orange-500 ring-2 ring-orange-100" />Emergency Incident</div>
            <div className="mb-1 flex items-center gap-2 text-sm"><span className="h-3 w-3 rounded-full bg-blue-600 ring-2 ring-blue-100" />Flood Monitoring Station</div>
            <div className="mb-1 flex items-center gap-2 text-sm"><span className="h-3 w-3 rounded-full bg-emerald-600 ring-2 ring-emerald-100" />Evacuation Center</div>
            <div className="mb-1 flex items-center gap-2 text-sm"><span className="h-3 w-3 rounded-full bg-yellow-400 ring-2 ring-yellow-100" />High-Risk Area</div>
            <div className="mb-1 flex items-center gap-2 text-sm"><span className="h-3 w-3 rounded-full bg-purple-600 ring-2 ring-purple-100" />Medical Emergency</div>
            <div className="flex items-center gap-2 text-sm"><span className="h-0 w-5 border-t-2 border-dashed border-slate-500" />Municipal Boundary</div>
            {generatedRoutes.length > 0 && !drawingRoute && (
              <div className="mt-2 border-t border-slate-200 pt-2">
                <p className="mb-1 text-[11px] font-semibold">Generated detours</p>
                {generatedRoutes.map((route, index) => (
                  <button
                    key={`${route.startNodeId}-${route.destinationNodeId}-${index}`}
                    type="button"
                    aria-pressed={selectedGeneratedRouteIndex === index}
                    className={`flex w-full items-center gap-2 rounded px-1.5 py-1 text-left text-[11px] ${
                      selectedGeneratedRouteIndex === index ? 'bg-slate-100 font-semibold text-slate-900' : 'text-slate-700 hover:bg-slate-50'
                    }`}
                    onClick={() => {
                      setSelectedGeneratedRouteIndex(index);
                      setRoutePoints(route.points.map(([latitude, longitude]) => ({ latitude, longitude })));
                      setRouteTitle(`Landslide detour ${index + 1}`);
                    }}
                  >
                    <span
                      className="h-1 w-5 shrink-0 rounded"
                      style={{ backgroundColor: GENERATED_DETOUR_COLORS[index % GENERATED_DETOUR_COLORS.length] }}
                    />
                    Option {index + 1} · {formatRouteDistance(route.distanceMeters)}
                  </button>
                ))}
              </div>
            )}
          </div>
        )}

        {/* Selected report panel */}
        {selected && (
          <div className="absolute bottom-4 left-4 right-4 md:left-auto md:right-4 md:w-80 max-h-[calc(100%-2rem)] overflow-y-auto z-[1000] rounded border border-slate-300 bg-white p-4 text-black shadow-lg">
            <div className="flex items-start justify-between gap-2 mb-3">
              <h3 className="text-sm font-bold capitalize">{selected.emergency_type} Emergency</h3>
              <button onClick={() => setSelected(null)} className="inline-flex items-center gap-1 text-sm font-semibold text-slate-700 hover:text-black">
                <X className="h-4 w-4" />Close
              </button>
            </div>
            <div className="space-y-1.5 text-xs">
              <div className="flex gap-2">
                <span className="w-20 shrink-0 text-slate-700">Severity</span>
                <span className={`severity-${selected.severity} font-medium capitalize`}>{selected.severity}</span>
              </div>
              <div className="flex gap-2">
                <span className="text-muted-foreground w-20 shrink-0">Status</span>
                <span className={`rounded px-1.5 py-0.5 text-[10px] font-medium status-${selected.status}`}>{selected.status.replace('_',' ')}</span>
              </div>
              {selected.description && (
                <div className="flex gap-2">
                  <span className="w-20 shrink-0 text-slate-700">Incident Details</span>
                  <span className="break-words text-slate-900">{selected.description}</span>
                </div>
              )}
              {selected.latitude !== null && selected.longitude !== null && (
                <div className="flex gap-2">
                  <span className="w-20 shrink-0 text-slate-700">GPS Coordinates</span>
                  <span>Latitude {selected.latitude.toFixed(6)} · Longitude {selected.longitude.toFixed(6)}</span>
                </div>
              )}
              <div className="flex gap-2">
                <span className="w-16 shrink-0 text-slate-700">Reported</span>
                <span>{format(new Date(selected.created_at), 'MMM d, h:mm a')}</span>
              </div>
            </div>
            <div className="mt-4 space-y-2 border-t border-slate-200 pt-3">
              {selected.latitude !== null && selected.longitude !== null && (
                <Button size="sm" variant="outline" className="h-8 w-full border-slate-300 bg-white text-xs text-slate-900 hover:bg-slate-100 hover:text-black" onClick={pingSelectedLocation}>
                  {canAssignResponders
                    ? <UserPlus className="mr-1.5 h-3.5 w-3.5" />
                    : <LocateFixed className="mr-1.5 h-3.5 w-3.5" />
                  }
                  {canAssignResponders ? 'Dispatch responder' : 'Center map'}
                </Button>
              )}
              {dispatchOpen && canAssignResponders && (
                <div className="space-y-2 rounded border border-slate-300 bg-slate-50 p-2 text-black">
                  <p className="text-xs font-semibold"><UserPlus className="mr-1 inline h-3.5 w-3.5" />Dispatch responder</p>
                  <Select value={responderId} onValueChange={setResponderId}>
                    <SelectTrigger className="h-8 border-slate-300 bg-white text-xs text-black"><SelectValue placeholder="Select a responder…" /></SelectTrigger>
                    <SelectContent className="bg-white text-black">
                      {staff.map(responder => (
                        <SelectItem key={responder.id} value={responder.id}>
                          {responder.full_name} ({responder.role.replace('_', ' ')})
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                  {staff.length === 0 && <p className="text-[11px] text-slate-700">No active responders are available to assign.</p>}
                  <Button size="sm" className="h-8 w-full text-xs" onClick={() => void handleAssignResponder()} disabled={!responderId || dispatching}>
                    {dispatching ? 'Sending…' : 'Send responder'}
                  </Button>
                </div>
              )}
              {selected.emergency_type === 'landslide'
                && (selected.status === 'open' || selected.status === 'in_progress')
                && canAssignResponders && (
                <div className="space-y-2 rounded border border-amber-300 bg-white p-2 text-black">
                  {drawingRoute ? (
                    <>
                      <p className="text-xs font-semibold"><Route className="mr-1 inline h-3.5 w-3.5" />Drawing landslide detour</p>
                      <p className="text-[11px] leading-relaxed">
                        Click at least two waypoints, starting on the approach side and ending on the safe side. Points: {routePoints.length}.
                      </p>
                      <Input value={routeTitle} onChange={event => setRouteTitle(event.target.value)} maxLength={160} aria-label="Safe route name" className="h-8 border-slate-300 bg-white text-xs text-black" />
                      <p className="text-[10px] leading-relaxed">
                        This is a manually drawn proposal, not verified road guidance. Confirm access with field responders before sharing.
                      </p>
                      <div className="flex gap-2">
                        <Button size="sm" variant="outline" className="h-8 flex-1 border-slate-300 bg-white text-xs text-slate-900 hover:bg-slate-100 hover:text-black" onClick={() => setRoutePoints(points => points.slice(0, -1))} disabled={routePoints.length === 0}>
                          <Undo2 className="mr-1 h-3.5 w-3.5" />Undo
                        </Button>
                        <Button size="sm" variant="outline" className="h-8 flex-1 border-slate-300 bg-white text-xs text-slate-900 hover:bg-slate-100 hover:text-black" onClick={cancelRouteDrawing} disabled={savingRoute}>
                          Cancel
                        </Button>
                      </div>
                      <Button size="sm" className="h-8 w-full text-xs" onClick={() => void handleSaveRoute()} disabled={routePoints.length < 2 || !routeTitle.trim() || savingRoute}>
                        <Check className="mr-1 h-3.5 w-3.5" />{savingRoute ? 'Publishing…' : 'Publish route to residents'}
                      </Button>
                    </>
                  ) : generatedRoutes.length > 0 ? (
                    <>
                      <p className="text-xs font-semibold"><Route className="mr-1 inline h-3.5 w-3.5" />Review generated detours</p>
                      <p className="text-[11px] leading-relaxed">
                        Candidates follow mapped roads and avoid an approximate 250 m circle around this report. They are not verified safe; confirm conditions with responders.
                      </p>
                      <div className="flex flex-wrap gap-1.5" aria-label="Choose a generated detour">
                        {generatedRoutes.map((route, index) => (
                          <Button
                            key={`${route.startNodeId}-${route.destinationNodeId}-${index}`}
                            size="sm"
                            variant={selectedGeneratedRouteIndex === index ? 'default' : 'outline'}
                            className="h-7 px-2 text-[10px]"
                            aria-pressed={selectedGeneratedRouteIndex === index}
                            onClick={() => {
                              setSelectedGeneratedRouteIndex(index);
                              setRoutePoints(route.points.map(([latitude, longitude]) => ({ latitude, longitude })));
                              setRouteTitle(`Landslide detour ${index + 1}`);
                              mapRef.current?.fitBounds(
                                L.latLngBounds(route.points.map(([latitude, longitude]) => L.latLng(latitude, longitude))),
                                { padding: [40, 40], maxZoom: 16 },
                              );
                            }}
                          >
                            <span
                              className="mr-1.5 inline-block h-1.5 w-4 rounded-full"
                              style={{ backgroundColor: GENERATED_DETOUR_COLORS[index % GENERATED_DETOUR_COLORS.length] }}
                            />
                            Option {index + 1} · {formatRouteDistance(route.distanceMeters)}
                          </Button>
                        ))}
                      </div>
                      {generatedRoutes[selectedGeneratedRouteIndex] && (
                        <div className="rounded border border-slate-200 bg-slate-50 p-2">
                          <p className="text-[11px] font-semibold">
                            Selected option · {formatRouteDistance(generatedRoutes[selectedGeneratedRouteIndex].distanceMeters)}
                          </p>
                          <ol className="mt-1 list-inside list-decimal space-y-0.5 text-[10px] leading-relaxed text-slate-700">
                            {generatedRoutes[selectedGeneratedRouteIndex].instructions.slice(0, 3).map((instruction, index) => (
                              <li key={`${index}-${instruction}`}>{instruction}</li>
                            ))}
                          </ol>
                        </div>
                      )}
                      <Input value={routeTitle} onChange={event => setRouteTitle(event.target.value)} maxLength={160} aria-label="Safe route name" className="h-8 border-slate-300 bg-white text-xs text-black" />
                      {routePoints.length > 100 && (
                        <p className="text-[10px] text-red-700">
                          This candidate has {routePoints.length} points; routes must have no more than 100 points to publish.
                        </p>
                      )}
                      <p className="text-[10px] leading-relaxed">
                        All candidate lines are shown on the map. Click a line or an option to preview it, then publish the selected detour.
                      </p>
                      <div className="flex gap-2">
                        <Button size="sm" variant="outline" className="h-8 flex-1 border-slate-300 bg-white text-xs text-slate-900 hover:bg-slate-100 hover:text-black" onClick={cancelRouteDrawing} disabled={savingRoute}>
                          Cancel
                        </Button>
                        <Button size="sm" className="h-8 flex-1 text-xs" onClick={() => void handleSaveRoute()} disabled={routePoints.length < 2 || routePoints.length > 100 || !routeTitle.trim() || savingRoute}>
                          <Check className="mr-1 h-3.5 w-3.5" />{savingRoute ? 'Publishing…' : 'Publish selected'}
                        </Button>
                      </div>
                      <Button size="sm" variant="outline" className="h-8 w-full border-slate-300 bg-white text-xs text-slate-900 hover:bg-slate-100 hover:text-black" onClick={() => startRouteDrawing(selected)}>
                        <Route className="mr-1.5 h-3.5 w-3.5" />Draw manually instead
                      </Button>
                    </>
                  ) : (
                    <>
                      <p className="text-xs font-semibold"><Route className="mr-1 inline h-3.5 w-3.5" />Landslide detour</p>
                      <p className="text-[11px] leading-relaxed">Generate road-following options around this report, review one, then publish it for residents.</p>
                      <Button size="sm" className="h-8 w-full text-xs" onClick={() => generateRouteCandidates(selected)}>
                        <Route className="mr-1.5 h-3.5 w-3.5" />Generate road detours
                      </Button>
                      <Button size="sm" variant="outline" className="h-8 w-full border-slate-300 bg-white text-xs text-slate-900 hover:bg-slate-100 hover:text-black" onClick={() => startRouteDrawing(selected)}>
                        <Route className="mr-1.5 h-3.5 w-3.5" />Draw manually
                      </Button>
                    </>
                  )}
                </div>
              )}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
