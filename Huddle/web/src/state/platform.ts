import { useQuery } from '@tanstack/react-query';
import { api } from '../lib/api';
import { host } from '../integration/host';

/**
 * How Bell runs: as the Bell tab of the Swiggy app, or (development and partner staff only)
 * on its own. Customers outside the Swiggy app are sent back to it unless the server allows
 * phone sign-in, which only a development server does.
 */
export function usePlatform() {
  const q = useQuery({ queryKey: ['platformConfig'], queryFn: api.platformConfig, staleTime: Infinity, retry: 1 });
  const phoneSignIn = q.data?.customerSignIn.includes('phone') ?? false;
  return {
    loading: q.isLoading,
    config: q.data,
    inSwiggy: host.embedded,
    /** A customer may use Bell outside the Swiggy app (development preview only). */
    standaloneCustomers: phoneSignIn,
  };
}
