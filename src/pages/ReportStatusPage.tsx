import { useEffect, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { ArrowLeft, Loader2, Search } from 'lucide-react';
import { lookupPublicReport } from '@/lib/api';
import type { EmergencyReport } from '@/types/index';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';

export default function ReportStatusPage() {
  const [searchParams] = useSearchParams();
  const [reference, setReference] = useState(searchParams.get('reference') ?? '');
  const [report, setReport] = useState<EmergencyReport | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');

  const lookup = async (value = reference) => {
    if (!value.trim()) return;
    setLoading(true); setError('');
    const result = await lookupPublicReport(value.trim());
    setLoading(false);
    if (result.error) { setReport(null); setError(result.error.message); return; }
    setReport(result.data);
  };

  useEffect(() => {
    if (reference) void lookup(reference);
  }, []);

  return (
    <main className="min-h-screen bg-slate-100 p-3 text-slate-900 sm:p-6">
      <div className="mx-auto max-w-xl">
        <Link to="/" className="mb-3 inline-flex items-center gap-1 text-xs text-slate-600 hover:text-slate-900"><ArrowLeft className="h-3.5 w-3.5" />Back</Link>
        <div className="rounded-xl border border-slate-200 bg-white p-5 shadow-sm">
          <h1 className="text-lg font-bold text-slate-900">Check report status</h1>
          <p className="mt-1 text-xs text-slate-500">Enter the incident reference number issued after submission.</p>
          <div className="mt-4 flex gap-2">
            <Input value={reference} onChange={event => setReference(event.target.value)} className="border-slate-300 bg-white text-slate-900 placeholder:text-slate-500" placeholder="LD-20261206-XXXXXXXX" />
            <Button onClick={() => void lookup()} disabled={loading}>{loading ? <Loader2 className="h-4 w-4 animate-spin" /> : <Search className="h-4 w-4" />}</Button>
          </div>
          {error && <p className="mt-3 rounded bg-red-50 p-3 text-xs text-red-700">{error}</p>}
          {report && (
            <div className="mt-4 rounded-lg border border-slate-200 p-4">
              <div className="flex items-center justify-between gap-3">
                <span className="text-sm font-bold capitalize">{report.emergency_type}</span>
                <span className="rounded-full bg-sky-100 px-3 py-1 text-xs font-semibold text-sky-800">{report.status.replace('_', ' ')}</span>
              </div>
              {report.description && <p className="mt-3 text-xs text-slate-600">{report.description}</p>}
              {report.address_text && <p className="mt-2 text-xs text-slate-500">{report.address_text}</p>}
            </div>
          )}
        </div>
      </div>
    </main>
  );
}
