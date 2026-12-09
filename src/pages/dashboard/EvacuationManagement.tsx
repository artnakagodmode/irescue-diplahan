import L from 'leaflet';
import { useEffect, useMemo, useRef, useState, useCallback } from 'react';
import 'leaflet/dist/leaflet.css';
import { formatDistanceToNowStrict } from 'date-fns';
import {
  BedDouble,
  Building2,
  CalendarClock,
  CheckCircle2,
  Compass,
  LocateFixed,
  MapPin,
  Pencil,
  Phone,
  Plus,
  Search,
  Shield,
  Trash2,
  Users,
} from 'lucide-react';
import { useAuth } from '@/contexts/AuthContext';
import { getEvacuationCenters, upsertEvacuationCenter, deleteEvacuationCenter } from '@/lib/api';
import type { EvacuationCenter } from '@/types/index';
import { DIPLAHAN_BARANGAYS } from '@/data/diplahan-barangays';
import { DIPLAHAN_BOUNDS, DIPLAHAN_CENTER, diplomahanBoundaries } from '@/data/diplahan-boundary';
import { findApproximateBarangayLocation, isWithinDiplahan } from '@/lib/geocoding';
import { Card, CardContent } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Badge } from '@/components/ui/badge';
import { Skeleton } from '@/components/ui/skeleton';
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogTrigger } from '@/components/ui/dialog';
import { Form, FormField, FormItem, FormLabel, FormControl, FormMessage } from '@/components/ui/form';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import { toast } from 'sonner';

const schema = z.object({
  name: z.string().min(2),
  address: z.string().min(5),
  latitude: z.string(),
  longitude: z.string(),
  barangay: z.string().optional(),
  capacity: z.string().min(1),
  current_occupancy: z.string().min(1),
  contact_person: z.string().optional(),
  contact_number: z.string().optional(),
  notes: z.string().optional(),
}).refine(values => values.latitude.length > 0 && values.longitude.length > 0, {
  path: ['barangay'],
  message: 'Choose a barangay to set the map location.',
});
type FormData = z.infer<typeof schema>;

function getAvailability(center: EvacuationCenter): 'Available' | 'Near capacity' | 'Full' | 'Inactive' {
  if (center.status !== 'active') return 'Inactive';
  if (center.capacity <= center.current_occupancy) return 'Full';
  if (center.capacity > 0 && center.current_occupancy / center.capacity >= 0.8) return 'Near capacity';
  return 'Available';
}

function getAvailabilityStyle(status: ReturnType<typeof getAvailability>) {
  switch (status) {
    case 'Available':
      return 'bg-emerald-50 text-emerald-800';
    case 'Near capacity':
      return 'bg-amber-50 text-amber-800';
    case 'Full':
      return 'bg-red-50 text-red-800';
    case 'Inactive':
      return 'bg-slate-100 text-slate-600';
  }
}

function formatUpdatedAt(value: string) {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? 'Update time unavailable' : formatDistanceToNowStrict(date, { addSuffix: true });
}

export default function EvacuationManagement() {
  const { user } = useAuth();
  const [centers, setCenters] = useState<EvacuationCenter[]>([]);
  const [loading, setLoading] = useState(true);
  const [open, setOpen] = useState(false);
  const [editing, setEditing] = useState<EvacuationCenter | null>(null);
  const [saving, setSaving] = useState(false);
  const [locationLoading, setLocationLoading] = useState(false);
  const [locationError, setLocationError] = useState('');
  const [pinningLocation, setPinningLocation] = useState(false);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [searchText, setSearchText] = useState('');
  const mapRef = useRef<L.Map | null>(null);
  const mapDivRef = useRef<HTMLDivElement>(null);
  const markerLayerRef = useRef<L.LayerGroup | null>(null);
  const locationPreviewLayerRef = useRef<L.LayerGroup | null>(null);
  const userLocationLayerRef = useRef<L.LayerGroup | null>(null);
  const locationLookupRef = useRef<AbortController | null>(null);

  const form = useForm<FormData, unknown, FormData>({
    resolver: zodResolver(schema) as import('react-hook-form').Resolver<FormData>,
  });
  const selectedBarangay = form.watch('barangay');
  const locationSet = Boolean(form.watch('latitude') && form.watch('longitude'));

  const showLocationPreview = (latitude: number, longitude: number, label: string) => {
    const map = mapRef.current;
    const previewLayer = locationPreviewLayerRef.current;
    if (!map || !previewLayer) return;
    previewLayer.clearLayers();
    L.circleMarker([latitude, longitude], {
      radius: 10,
      color: '#fff',
      weight: 3,
      fillColor: '#2563eb',
      fillOpacity: 1,
    }).bindTooltip(label, { permanent: true, direction: 'top' }).addTo(previewLayer);
    map.flyTo([latitude, longitude], 15, { duration: 0.6 });
  };

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const data = await getEvacuationCenters();
      setCenters(data);
    } catch (error) {
      toast.error('Unable to load evacuation centers', {
        description: error instanceof Error ? error.message : String(error),
      });
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { void load(); }, [load]);

  const activeCenters = useMemo(() => centers.filter(center => center.status === 'active'), [centers]);
  const selectedCenter = centers.find(center => center.id === selectedId)
    ?? activeCenters[0]
    ?? centers[0]
    ?? null;
  const totals = useMemo(() => activeCenters.reduce((summary, center) => ({
    capacity: summary.capacity + Math.max(0, center.capacity),
    occupied: summary.occupied + Math.max(0, center.current_occupancy),
  }), { capacity: 0, occupied: 0 }), [activeCenters]);
  const availableSpaces = Math.max(0, totals.capacity - totals.occupied);
  const occupancyPercent = totals.capacity > 0
    ? Math.min(100, Math.round(totals.occupied / totals.capacity * 100))
    : 0;
  const filteredCenters = useMemo(() => {
    const query = searchText.trim().toLowerCase();
    return centers.filter(center => !query || `${center.name} ${center.address}`.toLowerCase().includes(query));
  }, [centers, searchText]);
  const recentUpdates = useMemo(
    () => [...centers].sort((first, second) => Date.parse(second.updated_at) - Date.parse(first.updated_at)).slice(0, 4),
    [centers],
  );

  useEffect(() => {
    if (!mapDivRef.current || mapRef.current) return;
    const map = L.map(mapDivRef.current, { center: DIPLAHAN_CENTER, zoom: 12, zoomControl: false });
    mapRef.current = map;
    L.control.zoom({ position: 'topleft' }).addTo(map);
    const streets = L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
      attribution: '© OpenStreetMap contributors',
      maxZoom: 19,
    }).addTo(map);
    const satellite = L.tileLayer(
      'https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}',
      { attribution: 'Tiles © Esri', maxZoom: 19 },
    );
    const boundary = L.geoJSON(diplomahanBoundaries as never, {
      attribution: '<a href="https://www.geoboundaries.org/">Municipal boundary: geoBoundaries (CC BY 3.0 IGO)</a>',
      style: { color: '#facc15', weight: 2, opacity: 0.95, fillColor: '#22c55e', fillOpacity: 0.08 },
    }).addTo(map);
    L.control.layers({ Streets: streets, Satellite: satellite }, { 'Municipal boundary': boundary }, {
      collapsed: true,
      position: 'topright',
    }).addTo(map);
    markerLayerRef.current = L.layerGroup().addTo(map);
    locationPreviewLayerRef.current = L.layerGroup().addTo(map);
    userLocationLayerRef.current = L.layerGroup().addTo(map);
    map.fitBounds(DIPLAHAN_BOUNDS, { padding: [20, 20] });

    return () => {
      map.remove();
      mapRef.current = null;
      markerLayerRef.current = null;
      locationPreviewLayerRef.current = null;
      userLocationLayerRef.current = null;
    };
  }, []);

  useEffect(() => {
    const map = mapRef.current;
    if (!map || !pinningLocation) return;
    const handleMapPick = (event: L.LeafletMouseEvent) => {
      const { lat, lng } = event.latlng;
      if (!isWithinDiplahan(lat, lng)) {
        toast.error('Choose a location inside Diplahan.');
        return;
      }
      form.setValue('latitude', String(lat), { shouldValidate: true });
      form.setValue('longitude', String(lng), { shouldValidate: true });
      showLocationPreview(lat, lng, 'Selected evacuation center location');
      setLocationError('');
      setPinningLocation(false);
      setOpen(true);
      toast.success('Map location selected');
    };
    map.getContainer().style.cursor = 'crosshair';
    map.on('click', handleMapPick);
    return () => {
      map.off('click', handleMapPick);
      map.getContainer().style.cursor = '';
    };
  }, [pinningLocation, form]);

  useEffect(() => {
    const map = mapRef.current;
    const markerLayer = markerLayerRef.current;
    if (!map || !markerLayer) return;
    markerLayer.clearLayers();
    centers.forEach(center => {
      const availability = getAvailability(center);
      const color = availability === 'Available'
        ? '#16a34a'
        : availability === 'Near capacity'
          ? '#d97706'
          : availability === 'Full'
            ? '#dc2626'
            : '#64748b';
      const marker = L.circleMarker([center.latitude, center.longitude], {
        radius: selectedCenter?.id === center.id ? 11 : 8,
        color: '#fff',
        weight: 3,
        fillColor: color,
        fillOpacity: 1,
      }).addTo(markerLayer);
      marker.bindTooltip(center.name, { direction: 'top' });
      marker.on('click', () => setSelectedId(center.id));
    });
  }, [centers, selectedCenter?.id]);

  useEffect(() => {
    if (!selectedCenter || !mapRef.current) return;
    mapRef.current.panTo([selectedCenter.latitude, selectedCenter.longitude], { animate: true });
  }, [selectedCenter]);

  const openAdd = () => {
    locationLookupRef.current?.abort();
    setLocationLoading(false);
    setLocationError('');
    setPinningLocation(false);
    locationPreviewLayerRef.current?.clearLayers();
    setEditing(null);
    form.reset({ current_occupancy: '0', latitude: '', longitude: '', barangay: '' });
    setOpen(true);
  };

  const openEdit = (center: EvacuationCenter) => {
    locationLookupRef.current?.abort();
    setLocationLoading(false);
    setLocationError('');
    setPinningLocation(false);
    showLocationPreview(center.latitude, center.longitude, 'Saved evacuation center location');
    setEditing(center);
    form.reset({
      name: center.name,
      address: center.address,
      latitude: String(center.latitude),
      longitude: String(center.longitude),
      barangay: '',
      capacity: String(center.capacity),
      current_occupancy: String(center.current_occupancy),
      contact_person: center.contact_person ?? '',
      contact_number: center.contact_number ?? '',
      notes: center.notes ?? '',
    });
    setOpen(true);
  };

  const chooseBarangayLocation = async (barangay: string) => {
    locationLookupRef.current?.abort();
    setLocationError('');
    locationPreviewLayerRef.current?.clearLayers();
    if (!barangay) {
      form.setValue('latitude', '');
      form.setValue('longitude', '');
      return;
    }

    const controller = new AbortController();
    locationLookupRef.current = controller;
    setLocationLoading(true);
    form.setValue('latitude', '');
    form.setValue('longitude', '');
    try {
      const location = await findApproximateBarangayLocation(barangay, controller.signal);
      if (!location) {
        throw new Error(`No approximate map location was found for ${barangay}. Try another barangay or select it again later.`);
      }
      form.setValue('latitude', String(location.latitude), { shouldValidate: true });
      form.setValue('longitude', String(location.longitude), { shouldValidate: true });
      showLocationPreview(location.latitude, location.longitude, `Approximate ${barangay} location`);
    } catch (error) {
      if (controller.signal.aborted) return;
      setLocationError(error instanceof Error ? error.message : String(error));
    } finally {
      if (locationLookupRef.current === controller) {
        locationLookupRef.current = null;
        setLocationLoading(false);
      }
    }
  };

  const pinLocationOnMap = () => {
    locationLookupRef.current?.abort();
    setLocationLoading(false);
    setLocationError('');
    setPinningLocation(true);
    setOpen(false);
    const latitude = form.getValues('latitude');
    const longitude = form.getValues('longitude');
    const map = mapRef.current;
    if (latitude && longitude && map) {
      const location: [number, number] = [Number(latitude), Number(longitude)];
      window.requestAnimationFrame(() => {
        map.invalidateSize({ pan: false });
        map.flyTo(location, 16, { duration: 0.6 });
      });
    }
    toast.info('Click the map inside Diplahan to set the evacuation center location.');
  };

  const onSubmit = async (values: FormData) => {
    if (locationLoading) return;
    if (!user) return;
    setSaving(true);
    const payload = {
      ...(editing ? { id: editing.id } : {}),
      name: values.name,
      address: values.address,
      latitude: parseFloat(values.latitude),
      longitude: parseFloat(values.longitude),
      capacity: parseInt(values.capacity),
      current_occupancy: parseInt(values.current_occupancy),
      contact_person: values.contact_person || null,
      contact_number: values.contact_number || null,
      notes: values.notes || null,
      status: 'active',
      created_by: user.id,
    };
    const { error } = await upsertEvacuationCenter(payload);
    setSaving(false);
    if (error) { toast.error(error.message); return; }
    toast.success(editing ? 'Center updated' : 'Center added');
    setOpen(false);
    locationPreviewLayerRef.current?.clearLayers();
    await load();
  };

  const handleDelete = async (id: string) => {
    const { error } = await deleteEvacuationCenter(id);
    if (error) toast.error(error.message);
    else {
      toast.success('Center deactivated');
      await load();
    }
  };

  const showCenterOnMap = (center: EvacuationCenter) => {
    setSelectedId(center.id);
    mapRef.current?.setView([center.latitude, center.longitude], 15, { animate: true });
  };

  const locateUser = () => {
    if (!navigator.geolocation) {
      toast.error('Location is not supported by this browser.');
      return;
    }
    navigator.geolocation.getCurrentPosition(
      position => {
        const coordinates: [number, number] = [position.coords.latitude, position.coords.longitude];
        const userLocationLayer = userLocationLayerRef.current;
        if (userLocationLayer) {
          userLocationLayer.clearLayers();
          L.circleMarker(coordinates, {
            radius: 8,
            color: '#fff',
            weight: 3,
            fillColor: '#2563eb',
            fillOpacity: 1,
          }).bindTooltip('Your location').addTo(userLocationLayer);
        }
        mapRef.current?.setView(coordinates, 15, { animate: true });
      },
      error => toast.error('Unable to access your location', {
        description: error.message,
      }),
      { enableHighAccuracy: true, timeout: 10000 },
    );
  };

  const getDirectionsUrl = (center: EvacuationCenter) => (
    `https://www.google.com/maps/dir/?api=1&destination=${center.latitude},${center.longitude}`
  );

  return (
    <div className="min-h-full bg-slate-100 p-3 text-slate-900 sm:p-5">
      <div className="mx-auto max-w-[1600px] space-y-4">
        <header className="flex flex-wrap items-center justify-between gap-3 rounded-xl bg-[#0f2f67] px-4 py-3 text-white shadow-sm sm:px-5">
          <div className="flex items-center gap-3">
            <div className="flex h-10 w-10 items-center justify-center rounded-full border border-white/30 bg-white/10">
              <Shield className="h-5 w-5" />
            </div>
            <div>
              <p className="text-xs font-semibold !text-white/75">LDRRMO Diplahan</p>
              <h1 className="text-lg font-bold leading-tight !text-white">Evacuation Centers</h1>
              <p className="text-[11px] !text-white/70">Manage and monitor evacuation center capacity</p>
            </div>
          </div>
          <div className="flex items-center gap-3">
            <span className="flex items-center gap-1.5 rounded-full bg-white/10 px-2.5 py-1 text-xs">
              <span className="h-2 w-2 rounded-full bg-emerald-400" />
              Live data
            </span>
            <Dialog open={open} onOpenChange={nextOpen => {
              if (!nextOpen) locationLookupRef.current?.abort();
              setOpen(nextOpen);
            }}>
              <DialogTrigger asChild>
                <Button size="sm" className="bg-white text-blue-900 hover:bg-blue-50" onClick={openAdd}>
                  <Plus className="mr-1.5 h-4 w-4" />Add Center
                </Button>
              </DialogTrigger>
              <DialogContent className="max-w-[calc(100%-2rem)] md:max-w-lg max-h-[90dvh] overflow-y-auto">
                <DialogHeader><DialogTitle>{editing ? 'Edit' : 'Add'} Evacuation Center</DialogTitle></DialogHeader>
                <Form {...form}>
                  <form onSubmit={form.handleSubmit(onSubmit)} className="mt-2 space-y-3">
                    <FormField control={form.control} name="name" render={({ field }) => (
                      <FormItem><FormLabel className="text-sm font-semibold">Evacuation Center Name</FormLabel><FormControl><Input className="px-3" {...field} /></FormControl><FormMessage /></FormItem>
                    )} />
                    <FormField control={form.control} name="address" render={({ field }) => (
                      <FormItem><FormLabel className="text-sm font-semibold">Complete Address</FormLabel><FormControl><Input className="px-3" {...field} /></FormControl><FormMessage /></FormItem>
                    )} />
                    <FormField control={form.control} name="barangay" render={({ field }) => (
                      <FormItem>
                        <FormLabel className="text-sm font-semibold">Barangay location</FormLabel>
                        <Select
                          value={field.value ?? ''}
                          onValueChange={value => {
                            field.onChange(value);
                            void chooseBarangayLocation(value);
                          }}
                          disabled={locationLoading}
                        >
                          <FormControl>
                            <SelectTrigger aria-label="Choose barangay location">
                              <SelectValue placeholder="Choose a barangay…" />
                            </SelectTrigger>
                          </FormControl>
                          <SelectContent>
                            {DIPLAHAN_BARANGAYS.map(barangay => (
                              <SelectItem key={barangay} value={barangay}>{barangay}</SelectItem>
                            ))}
                          </SelectContent>
                        </Select>
                        <p className="text-xs text-slate-500">The map pin will be placed approximately within the selected barangay.</p>
                        <p aria-live="polite" className={`text-xs ${locationError ? 'text-red-600' : 'text-slate-600'}`}>
                          {locationLoading
                            ? `Finding ${selectedBarangay} on the map…`
                            : locationError
                              ? locationError
                              : locationSet && selectedBarangay
                                ? `Map location set for ${selectedBarangay}.`
                                : editing
                                  ? 'The saved map location will be kept unless you choose a barangay.'
                                  : 'Select a barangay to set the map location automatically.'}
                        </p>
                        <Button type="button" variant="outline" size="sm" onClick={pinLocationOnMap}>
                          <MapPin className="mr-1.5 h-4 w-4" />Pin exact location on map
                        </Button>
                        <FormMessage />
                      </FormItem>
                    )} />
                    <div className="grid grid-cols-2 gap-3">
                      <FormField control={form.control} name="capacity" render={({ field }) => (
                        <FormItem><FormLabel className="text-sm font-semibold">Maximum Capacity</FormLabel><FormControl><Input type="number" className="px-3" {...field} /></FormControl><FormMessage /></FormItem>
                      )} />
                      <FormField control={form.control} name="current_occupancy" render={({ field }) => (
                        <FormItem><FormLabel className="text-sm font-semibold">Current Number of Evacuees</FormLabel><FormControl><Input type="number" className="px-3" {...field} /></FormControl></FormItem>
                      )} />
                    </div>
                    <div className="grid grid-cols-2 gap-3">
                      <FormField control={form.control} name="contact_person" render={({ field }) => (
                        <FormItem><FormLabel className="text-sm font-semibold">Contact Person</FormLabel><FormControl><Input className="px-3" {...field} /></FormControl></FormItem>
                      )} />
                      <FormField control={form.control} name="contact_number" render={({ field }) => (
                        <FormItem><FormLabel className="text-sm font-semibold">Contact Number</FormLabel><FormControl><Input className="px-3" {...field} /></FormControl></FormItem>
                      )} />
                    </div>
                    <Button type="submit" className="w-full" disabled={saving}>
                      {saving ? 'Saving…' : 'Save center'}
                    </Button>
                  </form>
                </Form>
              </DialogContent>
            </Dialog>
          </div>
        </header>

        <section className="grid grid-cols-2 gap-3 xl:grid-cols-4" aria-label="Evacuation center summary">
          {[
            { label: 'Active Centers', value: activeCenters.length, detail: `${centers.length} total registered`, icon: Building2, style: 'from-blue-700 to-blue-500' },
            { label: 'Current Evacuees', value: totals.occupied.toLocaleString(), detail: 'Across active centers', icon: Users, style: 'from-emerald-700 to-green-500' },
            { label: 'Available Spaces', value: availableSpaces.toLocaleString(), detail: 'In active centers', icon: BedDouble, style: 'from-violet-700 to-purple-500' },
            { label: 'Total Capacity', value: totals.capacity.toLocaleString(), detail: 'In active centers', icon: Compass, style: 'from-orange-600 to-amber-400' },
          ].map(item => (
            <Card key={item.label} className={`overflow-hidden border-0 bg-gradient-to-r ${item.style} text-white shadow-sm`}>
              <CardContent className="flex min-h-[92px] items-center gap-3 p-4">
                <div className="flex h-12 w-12 shrink-0 items-center justify-center rounded-xl bg-white/15">
                  <item.icon className="h-7 w-7" />
                </div>
                <div className="min-w-0">
                  <p className="text-xs font-medium !text-white/85">{item.label}</p>
                  <p className="text-2xl font-bold leading-tight !text-white">{item.value}</p>
                  <p className="text-[10px] !text-white/75">{item.detail}</p>
                </div>
              </CardContent>
            </Card>
          ))}
        </section>

        <section className="grid gap-4 xl:grid-cols-2">
          <Card className="overflow-hidden border-slate-200 shadow-sm">
            <div className="flex items-center justify-between border-b border-slate-200 bg-white px-4 py-3">
              <h2 className="flex items-center gap-2 text-sm font-bold">
                <MapPin className="h-4 w-4 text-blue-700" />Evacuation Centers Map
              </h2>
              <span className="text-[11px] text-slate-500">{centers.length} locations</span>
            </div>
            <div className="relative isolate z-0 h-[300px] sm:h-[340px]">
              <div ref={mapDivRef} className="absolute inset-0" aria-label="Map of evacuation centers" />
              {pinningLocation && (
                <div className="pointer-events-none absolute left-1/2 top-3 z-[500] -translate-x-1/2 rounded-lg bg-slate-900/90 px-3 py-2 text-center text-xs font-medium text-white shadow">
                  Click the map inside Diplahan to set the location
                </div>
              )}
              <Button
                type="button"
                variant="outline"
                size="icon"
                aria-label="Show my location on the map"
                title="Show my location"
                className="absolute left-3 top-16 z-[500] h-8 w-8 border-slate-300 bg-white text-slate-800 shadow hover:bg-slate-50"
                onClick={locateUser}
              >
                <LocateFixed className="h-4 w-4" />
              </Button>
              <div className="absolute bottom-3 left-3 z-[500] rounded-lg border border-slate-200 bg-white/95 p-2.5 text-[10px] text-slate-700 shadow backdrop-blur">
                <p className="mb-1.5 font-semibold">Map legend</p>
                <p className="flex items-center gap-2"><span className="h-2.5 w-2.5 rounded-full bg-emerald-600" />Available</p>
                <p className="mt-1 flex items-center gap-2"><span className="h-2.5 w-2.5 rounded-full bg-amber-600" />Near capacity</p>
                <p className="mt-1 flex items-center gap-2"><span className="h-2.5 w-2.5 rounded-full bg-red-600" />Full</p>
                <p className="mt-1 flex items-center gap-2"><span className="h-2.5 w-2.5 rounded-full bg-blue-600" />Your location</p>
                <p className="mt-1 flex items-center gap-2"><span className="h-2.5 w-2.5 rounded-full bg-yellow-400 ring-1 ring-yellow-600" />Municipal boundary</p>
              </div>
            </div>
          </Card>

          <Card className="overflow-hidden border-slate-200 shadow-sm">
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 bg-white px-4 py-3">
              <h2 className="flex items-center gap-2 text-sm font-bold">
                <Building2 className="h-4 w-4 text-blue-700" />Evacuation Centers List
              </h2>
              <div className="relative w-full sm:w-56">
                <Search className="absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" />
                <Input
                  value={searchText}
                  onChange={event => setSearchText(event.target.value)}
                  placeholder="Search center…"
                  aria-label="Search evacuation centers"
                  className="h-8 pl-8 text-xs"
                />
              </div>
            </div>
            <div className="max-h-[340px] overflow-auto">
              <table className="w-full min-w-[620px] border-collapse text-left text-xs">
                <thead className="sticky top-0 z-10 bg-slate-100 text-[10px] uppercase tracking-wide text-slate-600">
                  <tr>
                    <th className="px-3 py-2.5">#</th>
                    <th className="px-3 py-2.5">Name / Address</th>
                    <th className="px-3 py-2.5">Capacity</th>
                    <th className="px-3 py-2.5">Current</th>
                    <th className="px-3 py-2.5">Available</th>
                    <th className="px-3 py-2.5">Status</th>
                    <th className="px-3 py-2.5">Action</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 bg-white">
                  {loading ? (
                    <tr><td colSpan={7} className="p-4"><Skeleton className="h-24 w-full" /></td></tr>
                  ) : filteredCenters.length > 0 ? filteredCenters.map((center, index) => {
                    const availability = getAvailability(center);
                    return (
                      <tr
                        key={center.id}
                        className={`cursor-pointer transition-colors hover:bg-blue-50/60 ${selectedCenter?.id === center.id ? 'bg-blue-50' : ''}`}
                        onClick={() => showCenterOnMap(center)}
                      >
                        <td className="px-3 py-3 text-slate-500">{index + 1}</td>
                        <td className="max-w-[210px] px-3 py-3">
                          <p className="font-semibold text-slate-900">{center.name}</p>
                          <p className="mt-0.5 truncate text-[10px] text-slate-500" title={center.address}>{center.address}</p>
                        </td>
                        <td className="px-3 py-3">{center.capacity}</td>
                        <td className="px-3 py-3">{center.current_occupancy}</td>
                        <td className="px-3 py-3">{Math.max(0, center.capacity - center.current_occupancy)}</td>
                        <td className="px-3 py-3">
                          <Badge className={`whitespace-nowrap border-0 text-[10px] ${getAvailabilityStyle(availability)}`}>
                            <span className={`mr-1.5 h-1.5 w-1.5 rounded-full ${
                              availability === 'Available' ? 'bg-emerald-600'
                                : availability === 'Near capacity' ? 'bg-amber-500'
                                  : availability === 'Full' ? 'bg-red-600' : 'bg-slate-500'
                            }`} />
                            {availability}
                          </Badge>
                        </td>
                        <td className="px-3 py-3">
                          <Button
                            size="sm"
                            className="h-7 px-3 text-[10px]"
                            onClick={event => { event.stopPropagation(); showCenterOnMap(center); }}
                          >
                            View
                          </Button>
                        </td>
                      </tr>
                    );
                  }) : (
                    <tr><td colSpan={7} className="px-4 py-10 text-center text-xs text-slate-500">
                      {searchText ? 'No centers match your search.' : 'No evacuation centers are registered yet.'}
                    </td></tr>
                  )}
                </tbody>
              </table>
            </div>
          </Card>
        </section>

        <section className="grid gap-4 lg:grid-cols-[1.4fr_0.8fr_0.9fr]">
          <Card className="border-slate-200 shadow-sm">
            <div className="border-b border-slate-100 px-4 py-3">
              <h2 className="text-sm font-bold">Selected Evacuation Center Details</h2>
            </div>
            <CardContent className="p-4">
              {selectedCenter ? (
                <div className="grid gap-4 sm:grid-cols-[1fr_auto]">
                  <div className="space-y-2.5">
                    <h3 className="text-base font-bold">{selectedCenter.name}</h3>
                    <p className="flex items-start gap-2 text-xs text-slate-600">
                      <MapPin className="mt-0.5 h-3.5 w-3.5 shrink-0 text-blue-700" />{selectedCenter.address}
                    </p>
                    <p className="flex items-center gap-2 text-xs text-slate-700">
                      <Users className="h-3.5 w-3.5 text-blue-700" />
                      <span>Maximum capacity: <strong>{selectedCenter.capacity}</strong></span>
                    </p>
                    <p className="flex items-center gap-2 text-xs text-slate-700">
                      <Users className="h-3.5 w-3.5 text-blue-700" />
                      <span>Current evacuees: <strong>{selectedCenter.current_occupancy}</strong></span>
                    </p>
                    <p className="flex items-center gap-2 text-xs text-slate-700">
                      <CheckCircle2 className="h-3.5 w-3.5 text-emerald-600" />
                      <span>Available spaces: <strong>{Math.max(0, selectedCenter.capacity - selectedCenter.current_occupancy)}</strong></span>
                    </p>
                    {selectedCenter.contact_person && (
                      <p className="flex items-center gap-2 text-xs text-slate-700">
                        <Phone className="h-3.5 w-3.5 text-blue-700" />
                        Contact: {selectedCenter.contact_person}
                      </p>
                    )}
                    {selectedCenter.contact_number && (
                      <a className="flex items-center gap-2 text-xs text-blue-700 hover:underline" href={`tel:${selectedCenter.contact_number}`}>
                        <Phone className="h-3.5 w-3.5" />{selectedCenter.contact_number}
                      </a>
                    )}
                  </div>
                  <div className="flex flex-col items-start gap-2 sm:items-end">
                    <Badge className={`border-0 ${getAvailabilityStyle(getAvailability(selectedCenter))}`}>
                      {getAvailability(selectedCenter)}
                    </Badge>
                    <div className="flex gap-2 sm:flex-col">
                      <Button size="sm" className="h-8 gap-1.5 text-xs" asChild>
                        <a href={getDirectionsUrl(selectedCenter)} target="_blank" rel="noreferrer">
                          <Compass className="h-3.5 w-3.5" />Get directions
                        </a>
                      </Button>
                      <Button size="sm" variant="outline" className="h-8 gap-1.5 text-xs" onClick={() => openEdit(selectedCenter)}>
                        <Pencil className="h-3.5 w-3.5" />Edit
                      </Button>
                    </div>
                  </div>
                </div>
              ) : (
                <p className="py-6 text-center text-sm text-slate-500">Select a center to see its details.</p>
              )}
            </CardContent>
          </Card>

          <Card className="border-slate-200 shadow-sm">
            <div className="border-b border-slate-100 px-4 py-3">
              <h2 className="flex items-center gap-2 text-sm font-bold"><BedDouble className="h-4 w-4 text-blue-700" />Evacuation Statistics</h2>
            </div>
            <CardContent className="flex items-center justify-center gap-4 p-4">
              <div
                className="grid h-32 w-32 shrink-0 place-items-center rounded-full"
                style={{ background: `conic-gradient(#2563eb ${occupancyPercent * 3.6}deg, #e2e8f0 0deg)` }}
                aria-label={`${occupancyPercent}% occupancy`}
              >
                <div className="grid h-24 w-24 place-content-center rounded-full bg-white text-center">
                  <span className="text-xl font-bold">{occupancyPercent}%</span>
                  <span className="text-[10px] text-slate-500">Occupancy</span>
                </div>
              </div>
              <div className="space-y-3 text-xs">
                <p className="flex items-center gap-2">
                  <span className="h-2.5 w-2.5 rounded-full bg-blue-600" />
                  <span>Occupied<br /><strong>{totals.occupied.toLocaleString()}</strong></span>
                </p>
                <p className="flex items-center gap-2">
                  <span className="h-2.5 w-2.5 rounded-full bg-slate-200" />
                  <span>Available<br /><strong>{availableSpaces.toLocaleString()}</strong></span>
                </p>
              </div>
            </CardContent>
          </Card>

          <Card className="border-slate-200 shadow-sm">
            <div className="border-b border-slate-100 px-4 py-3">
              <h2 className="flex items-center gap-2 text-sm font-bold"><CalendarClock className="h-4 w-4 text-blue-700" />Recent Updates</h2>
            </div>
            <CardContent className="p-4">
              {recentUpdates.length ? (
                <ul className="space-y-3">
                  {recentUpdates.map(center => (
                    <li key={center.id} className="flex gap-2 text-[11px] leading-relaxed">
                      <span className={`mt-1 h-2 w-2 shrink-0 rounded-full ${
                        center.status !== 'active' ? 'bg-slate-400' : getAvailability(center) === 'Full' ? 'bg-red-500' : getAvailability(center) === 'Near capacity' ? 'bg-amber-500' : 'bg-emerald-500'
                      }`} />
                      <span>
                        <strong className="font-semibold text-slate-700">{formatUpdatedAt(center.updated_at)}</strong>
                        {' · '}{center.current_occupancy} evacuees at {center.name}
                        {' · '}{center.status === 'active' ? getAvailability(center) : 'Inactive'}
                      </span>
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="py-4 text-center text-xs text-slate-500">No center updates to show.</p>
              )}
            </CardContent>
          </Card>
        </section>

        {centers.length > 0 && (
          <Card className="border-slate-200 shadow-sm">
            <CardContent className="flex flex-wrap items-center justify-between gap-3 p-3">
              <p className="text-xs text-slate-600">
                {centers.filter(center => center.status !== 'active').length} inactive center{centers.filter(center => center.status !== 'active').length === 1 ? '' : 's'}
              </p>
              <div className="flex flex-wrap gap-2">
                {centers.map(center => (
                  <div key={center.id} className="flex items-center gap-1 rounded-full border border-slate-200 bg-white pl-3">
                    <button type="button" className="max-w-48 truncate py-1.5 text-xs hover:text-blue-700" onClick={() => showCenterOnMap(center)}>
                      {center.name}
                    </button>
                    <Button variant="ghost" size="icon" className="h-7 w-7" aria-label={`Edit ${center.name}`} onClick={() => openEdit(center)}>
                      <Pencil className="h-3 w-3" />
                    </Button>
                    {center.status === 'active' && (
                      <Button variant="ghost" size="icon" className="h-7 w-7 text-slate-500 hover:text-destructive" aria-label={`Deactivate ${center.name}`} onClick={() => void handleDelete(center.id)}>
                        <Trash2 className="h-3 w-3" />
                      </Button>
                    )}
                  </div>
                ))}
              </div>
            </CardContent>
          </Card>
        )}
      </div>
    </div>
  );
}
