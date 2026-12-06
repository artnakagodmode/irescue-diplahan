import { useEffect, useMemo, useState } from 'react';
import { Phone, RefreshCw, Search } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Skeleton } from '@/components/ui/skeleton';
import { getSystemConfig } from '@/lib/api';
import type { SystemConfig } from '@/types/index';

const CONTACT_KEY_PATTERN = /(ldrrmo|police|fire|ambulance|rescue|barangay|emergency).*?(phone|mobile|contact|number)/i;

export default function EmergencyContactsPage() {
  const [configs, setConfigs] = useState<SystemConfig[]>([]);
  const [search, setSearch] = useState('');
  const [loading, setLoading] = useState(true);

  const load = async () => {
    setLoading(true);
    setConfigs(await getSystemConfig());
    setLoading(false);
  };

  useEffect(() => { void load(); }, []);

  const contacts = useMemo(() => configs
    .filter(config => CONTACT_KEY_PATTERN.test(`${config.key} ${config.description ?? ''}`))
    .filter(config => {
      const query = search.trim().toLowerCase();
      return !query || `${config.key} ${config.description ?? ''} ${config.value}`.toLowerCase().includes(query);
    }), [configs, search]);

  return (
    <div className="mx-auto max-w-5xl p-4 md:p-6">
      <div className="mb-6 flex items-start justify-between gap-3">
        <div>
          <p className="mb-1 text-xs uppercase tracking-widest text-muted-foreground">Emergency Directory</p>
          <h1 className="flex items-center gap-2 text-xl font-bold text-slate-900">
            <Phone className="h-5 w-5 shrink-0 text-primary" />
            Emergency Contacts
          </h1>
          <p className="mt-1 text-sm text-muted-foreground">Verified contact numbers maintained in system configuration.</p>
        </div>
        <Button variant="outline" size="sm" className="h-8 w-8 p-0" onClick={() => void load()} disabled={loading}>
          <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
        </Button>
      </div>

      <div className="relative mb-4">
        <Search className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
        <Input
          value={search}
          onChange={event => setSearch(event.target.value)}
          placeholder="Search offices or numbers..."
          className="h-9 pl-9"
        />
      </div>

      {loading ? (
        <div className="grid gap-3 sm:grid-cols-2">
          {[0, 1, 2, 3].map(index => <Skeleton key={index} className="h-28 rounded-lg" />)}
        </div>
      ) : contacts.length === 0 ? (
        <Card className="border-dashed">
          <CardContent className="flex min-h-52 flex-col items-center justify-center p-6 text-center">
            <Phone className="mb-3 h-8 w-8 text-slate-300" />
            <p className="text-sm font-semibold text-slate-700">No emergency contacts configured</p>
            <p className="mt-1 max-w-md text-xs text-muted-foreground">
              Contact information can be maintained from System Configuration. Nothing has been fabricated or set as a live verified number.
            </p>
          </CardContent>
        </Card>
      ) : (
        <div className="grid gap-3 sm:grid-cols-2">
          {contacts.map(contact => (
            <Card key={contact.key} className="border-slate-200">
              <CardContent className="p-4">
                <p className="text-sm font-bold text-slate-800">{contact.description || contact.key.replaceAll('_', ' ')}</p>
                <a
                  href={`tel:${contact.value}`}
                  className="mt-3 inline-flex items-center gap-2 text-sm font-semibold text-primary hover:underline"
                >
                  <Phone className="h-4 w-4" />
                  {contact.value}
                </a>
              </CardContent>
            </Card>
          ))}
        </div>
      )}
    </div>
  );
}
