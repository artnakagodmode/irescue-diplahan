import { useState } from 'react';
import { Link } from 'react-router-dom';
import { AlertTriangle, ArrowLeft, CheckCircle2, Loader2, MapPin } from 'lucide-react';
import { toast } from 'sonner';
import { submitPublicReport } from '@/lib/api';
import { DIPLAHAN_BARANGAYS } from '@/data/diplahan-barangays';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';

export default function PublicReportPage() {
  const [emergencyType, setEmergencyType] = useState('');
  const [barangay, setBarangay] = useState('');
  const [address, setAddress] = useState('');
  const [description, setDescription] = useState('');
  const [coords, setCoords] = useState<{ latitude: number; longitude: number } | null>(null);
  const [gpsLoading, setGpsLoading] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [reference, setReference] = useState('');

  const detectLocation = () => {
    if (!navigator.geolocation) {
      toast.error('Geolocation is not supported by this browser.');
      return;
    }
    setGpsLoading(true);
    navigator.geolocation.getCurrentPosition(
      position => {
        setCoords({ latitude: position.coords.latitude, longitude: position.coords.longitude });
        setGpsLoading(false);
        toast.success('GPS location captured');
      },
      () => {
        setGpsLoading(false);
        toast.error('Location permission was not granted.');
      },
      { enableHighAccuracy: true, timeout: 10000, maximumAge: 0 },
    );
  };

  const submit = async () => {
    if (!emergencyType) {
      toast.error('Choose an emergency type.');
      return;
    }
    if (!barangay && !address.trim() && !coords) {
      toast.error('Choose a barangay, enter a location, or use your current GPS location.');
      return;
    }
    setSubmitting(true);
    const { data, error } = await submitPublicReport({
      emergency_type: emergencyType as never,
      description: description.trim() || null,
      latitude: coords?.latitude ?? null,
      longitude: coords?.longitude ?? null,
      address_text: [barangay ? `Brgy. ${barangay}` : '', address.trim()].filter(Boolean).join(', '),
    });
    setSubmitting(false);
    if (error) {
      toast.error(error.message);
      return;
    }
    setReference(data?.reference_number ?? '');
  };

  if (reference) {
    return (
      <main className="min-h-screen bg-slate-100 p-4 text-slate-900 sm:p-8">
        <div className="mx-auto max-w-lg rounded-xl border border-emerald-200 bg-white p-6 text-center shadow-sm">
          <CheckCircle2 className="mx-auto mb-3 h-12 w-12 text-emerald-600" />
          <h1 className="text-xl font-bold text-slate-900">Emergency report submitted</h1>
          <p className="mt-2 text-sm text-slate-600">Keep this reference number to check the response status.</p>
          <p className="my-5 rounded-lg bg-slate-100 py-4 text-lg font-bold tracking-wide text-slate-900">{reference}</p>
          <div className="flex justify-center gap-2">
            <Button variant="outline" className="border-slate-300 bg-white text-slate-900 hover:bg-slate-100 hover:text-slate-900" asChild><Link to="/">Back to home</Link></Button>
            <Button className="text-slate-950" asChild><Link to={`/status?reference=${encodeURIComponent(reference)}`}>Check status</Link></Button>
          </div>
        </div>
      </main>
    );
  }

  return (
    <main className="min-h-screen bg-slate-100 p-3 text-slate-900 sm:p-6">
      <div className="mx-auto max-w-xl rounded-xl border border-slate-200 bg-white shadow-sm">
        <div className="rounded-t-xl bg-[#74151d] px-5 py-5 text-white">
          <Link to="/" className="mb-3 inline-flex items-center gap-1 text-xs text-white/75 hover:text-white"><ArrowLeft className="h-3.5 w-3.5" />Back</Link>
          <div className="flex items-center gap-3">
            <AlertTriangle className="h-7 w-7" />
            <div><h1 className="text-lg font-bold">Report an Emergency</h1><p className="text-xs text-white/70">No account required</p></div>
          </div>
        </div>
        <div className="space-y-4 p-5">
          <div><label className="mb-1 block text-sm font-semibold text-slate-900">Incident Type *</label><Select value={emergencyType} onValueChange={setEmergencyType}><SelectTrigger className="border-slate-300 bg-white text-slate-900 data-[placeholder]:text-slate-500"><SelectValue placeholder="Select incident type" /></SelectTrigger><SelectContent className="bg-white text-slate-900">{['fire','flood','medical','accident','landslide','earthquake','other'].map(type => <SelectItem key={type} value={type} className="capitalize">{type}</SelectItem>)}</SelectContent></Select></div>
          <div>
            <label htmlFor="public-report-barangay" className="mb-1 block text-sm font-semibold text-slate-900">Barangay</label>
            <Select value={barangay} onValueChange={setBarangay}>
              <SelectTrigger id="public-report-barangay" className="border-slate-300 bg-white text-slate-900 data-[placeholder]:text-slate-500">
                <SelectValue placeholder="Choose a barangay" />
              </SelectTrigger>
              <SelectContent className="bg-white text-slate-900">
                {DIPLAHAN_BARANGAYS.map(name => <SelectItem key={name} value={name}>{name}</SelectItem>)}
              </SelectContent>
            </Select>
          </div>
          <div><label htmlFor="public-report-address" className="mb-1 block text-sm font-semibold text-slate-900">Street or Landmark (optional)</label><Input id="public-report-address" value={address} onChange={event => setAddress(event.target.value)} className="border-slate-300 bg-white text-slate-900 placeholder:text-slate-500" placeholder="Street, landmark, or directions" /></div>
          <div>
            <Button type="button" variant="outline" className="w-full border-slate-300 bg-white text-slate-900 hover:bg-slate-100 hover:text-slate-900" onClick={detectLocation} disabled={gpsLoading}>
              {gpsLoading ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <MapPin className="mr-2 h-4 w-4" />}
              {coords ? 'Current GPS Location Captured' : 'Use My Current GPS Location'}
            </Button>
            {coords && <p className="mt-2 grid grid-cols-2 gap-2 text-xs text-slate-700"><span><strong>Latitude:</strong> {coords.latitude.toFixed(6)}</span><span><strong>Longitude:</strong> {coords.longitude.toFixed(6)}</span></p>}
          </div>
          <div><label className="mb-1 block text-sm font-semibold text-slate-900">Incident Description <span className="font-normal text-slate-500">(optional)</span></label><Textarea value={description} onChange={event => setDescription(event.target.value)} className="min-h-28 border-slate-300 bg-white text-slate-900 placeholder:text-slate-500" placeholder="Describe what happened, people involved, and immediate hazards." /></div>
          <Button className="w-full text-slate-950" onClick={() => void submit()} disabled={submitting}>
            {submitting ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : null}            {submitting ? 'Submitting Emergency Report...' : 'Submit Emergency Report'}
          </Button>
        </div>
      </div>
    </main>
  );
}
