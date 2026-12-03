import { zodResolver } from '@hookform/resolvers/zod';
import { AlertTriangle, Bell, Radio, Send, Users } from 'lucide-react';
import { useState } from 'react';
import { useForm } from 'react-hook-form';
import { toast } from 'sonner';
import { z } from 'zod';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Form, FormControl, FormField, FormItem, FormLabel, FormMessage } from '@/components/ui/form';
import { Input } from '@/components/ui/input';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Textarea } from '@/components/ui/textarea';
import { dispatchNotification } from '@/lib/api';

const schema = z.object({
  title: z.string().min(3, 'Title required'),
  body: z.string().min(5, 'Message body required'),
  channel: z.string().min(1),
  target_role: z.string(),
});
type FormData = z.infer<typeof schema>;

const QUICK_TEMPLATES = [
  { label: 'Flood Warning', title: '⚠️ Flood Warning', body: 'Water levels are rising in your area. Please move to higher ground or proceed to the nearest evacuation center immediately.' },
  { label: 'Evacuation Order', title: '🚨 Mandatory Evacuation', body: 'A mandatory evacuation order has been issued. Please evacuate immediately to the nearest designated evacuation center.' },
  { label: 'All Clear', title: '✅ All Clear', body: 'The threat level has been reduced to normal. You may return to your homes safely. Stay alert for further announcements.' },
  { label: 'Test Alert', title: '🔔 System Test', body: 'This is a scheduled system test of the LDRRMO Diplahan Emergency Alert System. No action required.' },
];

export default function BroadcastPage() {
  const [sending, setSending] = useState(false);
  const form = useForm<FormData>({
    resolver: zodResolver(schema),
    defaultValues: { channel: 'push', target_role: 'all' },
  });
  const selectedChannel = form.watch('channel');
  const selectedAudience = form.watch('target_role');

  const applyTemplate = (t: typeof QUICK_TEMPLATES[0]) => {
    form.setValue('title', t.title);
    form.setValue('body', t.body);
  };

  const onSubmit = async (values: FormData) => {
    setSending(true);
    const { data, error } = await dispatchNotification({
      title: values.title,
      body: values.body,
      channel: values.channel,
      target_role: values.target_role === 'all' ? null : values.target_role,
    });
    setSending(false);
    if (error) { toast.error(error.message); return; }
    const emailDelivery = data?.email_delivery;
    const emailNeedsAttention = !emailDelivery?.configured
      || emailDelivery.total === 0
      || emailDelivery.failed > 0
      || emailDelivery.skipped > 0;
    const emailNotice = emailDelivery?.sent
      ? `Email sent to ${emailDelivery.sent} of ${emailDelivery.total} active address(es).${emailDelivery.error_message ? ` ${emailDelivery.error_message}` : ''}`
      : `Email not sent. ${emailDelivery?.error_message ?? 'Email delivery status was not returned.'}`;
    const smsDelivery = data?.sms_delivery;
    const smsNeedsAttention = !smsDelivery || !smsDelivery.queued || Boolean(smsDelivery.error_message);
    const smsNotice = smsDelivery?.queued
      ? `SMS queued for ${smsDelivery.queued} opted-in phone(s).${smsDelivery.error_message ? ` ${smsDelivery.error_message}` : ''}`
      : `SMS not queued. ${smsDelivery?.error_message ?? 'No active recipients have opted in.'}`;
    if (values.channel === 'email') {
      const deliveryError = data?.status === 'failed' && !emailDelivery?.error_message
        ? ` ${data.error_message ?? 'The email broadcast could not be delivered.'}`
        : '';
      const message = `${emailNotice} ${smsNotice}${deliveryError}`;
      if (emailNeedsAttention || smsNeedsAttention || data?.status === 'failed') toast.warning(message);
      else toast.success(message);
      form.reset({ channel: 'push', target_role: 'all', title: '', body: '' });
      return;
    }
    if (values.channel === 'push') {
      const delivery = data?.push_delivery;
      if (data?.status === 'failed') {
        toast.warning(`The in-app alert was saved, but browser push was not delivered. ${data.error_message ?? 'Check push configuration and user permissions.'} ${emailNotice} ${smsNotice}`);
      } else if (delivery?.failed) {
        toast.warning(`Browser push delivered to ${delivery.sent} of ${delivery.total} subscribed devices. ${data?.error_message ?? ''} ${emailNotice} ${smsNotice}`);
      } else if (delivery?.sent) {
        const message = `Broadcast sent. Browser push delivered to ${delivery.sent} of ${delivery.total} subscribed devices. ${emailNotice} ${smsNotice}`;
        if (smsNeedsAttention || emailNeedsAttention) toast.warning(message);
        else toast.success(message);
      } else {
        toast.warning(`The in-app alert was saved, but no subscribed browsers received it. ${delivery?.error_message ?? 'Users must allow notifications in their browser.'} ${emailNotice} ${smsNotice}`);
      }
      form.reset({ channel: 'push', target_role: 'all', title: '', body: '' });
      return;
    }
    if (values.channel === 'sms') {
      if (data?.status === 'failed') {
        toast.warning(`${data.error_message ?? smsDelivery?.error_message ?? 'SMS broadcast could not be queued.'} ${emailNotice}`);
      } else if (!smsDelivery) {
        toast.warning(`SMS was requested, but the server did not return a delivery summary. Verify the backend deployment. ${emailNotice}`);
      } else if (smsDelivery?.error_message) {
        toast.warning(`SMS queued for ${smsDelivery.queued} opted-in phone(s). ${smsDelivery.error_message} ${emailNotice}`);
      } else {
        const message = `SMS queued for ${smsDelivery?.queued ?? 0} opted-in phone(s) for the registered GSM gateway. ${emailNotice}`;
        if (emailNeedsAttention) toast.warning(message);
        else toast.success(message);
      }
    } else if (data?.status === 'failed') {
      toast.warning(`${data.error_message ?? 'The notification could not be delivered.'} ${emailNotice} ${smsNotice}`);
      return;
    } else {
      const message = `${values.channel === 'in_app' && values.target_role === 'all'
        ? 'In-app alert sent to all registered accounts.'
        : 'Notification broadcast sent'} ${emailNotice} ${smsNotice}`;
      if (smsNeedsAttention || emailNeedsAttention) toast.warning(message);
      else toast.success(message);
    }
    form.reset({ channel: 'push', target_role: 'all', title: '', body: '' });
  };

  return (
    <div className="p-4 md:p-6 max-w-2xl mx-auto">
      <div className="mb-6">
        <p className="text-xs uppercase tracking-widest text-muted-foreground mb-1">Operations Center</p>
        <h1 className="text-xl font-bold flex items-center gap-2">
          <Radio className="h-5 w-5 text-primary shrink-0" />
          Broadcast Alert
        </h1>
        <p className="text-sm text-muted-foreground mt-1">
          Send emergency notifications to residents and staff. Email is also sent to active accounts in the selected audience when Resend is configured. SMS is queued for opted-in users; their phones need cellular signal, but not mobile data.
        </p>
      </div>

      {/* Quick templates */}
      <Card className="bg-card border-border mb-6">
        <CardHeader className="pb-2 pt-4 px-5">
          <CardTitle className="text-sm font-semibold flex items-center gap-2">
            <AlertTriangle className="h-4 w-4 text-primary" />Quick Templates
          </CardTitle>
        </CardHeader>
        <CardContent className="px-5 pb-4">
          <div className="flex flex-wrap gap-2">
            {QUICK_TEMPLATES.map(t => (
              <Button key={t.label} variant="outline" size="sm" className="h-7 text-xs" onClick={() => applyTemplate(t)}>
                {t.label}
              </Button>
            ))}
          </div>
        </CardContent>
      </Card>

      {/* Compose form */}
      <Card className="bg-card border-border">
        <CardHeader className="pb-2 pt-4 px-5">
          <CardTitle className="text-sm font-semibold flex items-center gap-2">
            <Bell className="h-4 w-4 text-primary" />Compose Notification
          </CardTitle>
        </CardHeader>
        <CardContent className="px-5 pb-5">
          <Form {...form}>
            <form onSubmit={form.handleSubmit(onSubmit)} className="space-y-4">
              <FormField control={form.control} name="title" render={({ field }) => (
                <FormItem>
                  <FormLabel>Title</FormLabel>
                  <FormControl><Input placeholder="Alert title…" className="px-3" {...field} /></FormControl>
                  <FormMessage />
                </FormItem>
              )} />
              <FormField control={form.control} name="body" render={({ field }) => (
                <FormItem>
                  <FormLabel>Message Body</FormLabel>
                  <FormControl>
                    <Textarea placeholder="Type the alert message…" className="px-3 min-h-[100px] resize-none" {...field} />
                  </FormControl>
                  <FormMessage />
                </FormItem>
              )} />
              <div className="grid grid-cols-2 gap-3">
                <FormField control={form.control} name="channel" render={({ field }) => (
                  <FormItem>
                    <FormLabel>Channel</FormLabel>
                    <Select onValueChange={field.onChange} value={field.value}>
                      <FormControl><SelectTrigger><SelectValue /></SelectTrigger></FormControl>
                      <SelectContent>
                        <SelectItem value="in_app">In-App Popup</SelectItem>
                        <SelectItem value="push">Browser Push + In-App</SelectItem>
                        <SelectItem value="sms">SMS</SelectItem>
                        <SelectItem value="email">Email</SelectItem>
                      </SelectContent>
                    </Select>
                  </FormItem>
                )} />
                <FormField control={form.control} name="target_role" render={({ field }) => (
                  <FormItem>
                    <FormLabel>Target Audience</FormLabel>
                    <Select onValueChange={field.onChange} value={field.value}>
                      <FormControl><SelectTrigger><SelectValue /></SelectTrigger></FormControl>
                      <SelectContent>
                        <SelectItem value="all">All Registered Users</SelectItem>
                        <SelectItem value="resident">Residents Only</SelectItem>
                        <SelectItem value="ldrrmo_staff">LDRRMO Staff</SelectItem>
                        <SelectItem value="supervisor">Supervisors</SelectItem>
                      </SelectContent>
                    </Select>
                  </FormItem>
                )} />
              </div>
              {selectedChannel === 'in_app' && (
                <p className="text-xs text-muted-foreground">
                  {selectedAudience === 'all'
                    ? 'This alert pops up for signed-in users and stays pending for users who sign in later, until they acknowledge it.'
                    : 'This alert pops up for signed-in users in the selected role and stays pending for them until they acknowledge it.'}
                </p>
              )}
              {selectedChannel === 'push' && (
                <p className="text-xs text-muted-foreground">
                  The alert is saved in the app for all selected users. Chrome and other supported browsers can show a device notification after the user allows it; Android and desktop do not need the PWA installed. iPhone and iPad users must add it to the Home Screen. Users who have not opted in can still see the in-app alert when they return.
                </p>
              )}
              {selectedChannel === 'sms' && (
                <p className="text-xs text-muted-foreground">
                  SMS is queued for the registered SIM7600 gateway. Recipients need a valid Philippine mobile number and should have agreed to receive alerts; the ESP32 gateway must be online.
                </p>
              )}
              <Button type="submit" className="w-full" disabled={sending}>
                {sending
                  ? <div className="h-4 w-4 rounded-full border-2 border-primary-foreground border-t-transparent animate-spin" />
                  : <><Send className="mr-2 h-4 w-4" />Send Broadcast</>
                }
              </Button>
            </form>
          </Form>
        </CardContent>
      </Card>
    </div>
  );
}
