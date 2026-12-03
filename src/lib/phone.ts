export function normalizePhilippineMobile(value: string): string | null {
  const compact = value.trim().replace(/[\s().-]/g, '');
  if (/^\+639\d{9}$/.test(compact)) return compact;
  if (/^639\d{9}$/.test(compact)) return `+${compact}`;
  if (/^09\d{9}$/.test(compact)) return `+63${compact.slice(1)}`;
  if (/^9\d{9}$/.test(compact)) return `+63${compact}`;
  return null;
}
