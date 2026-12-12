import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { api, getToken, onTokenChange, setToken } from '../lib/api';
import type { LoginResult, Me, Role } from '../lib/types';

const ROLES_KEY = 'bell.roles';
const readRoles = (): Role[] => { try { return JSON.parse(localStorage.getItem(ROLES_KEY) ?? '[]'); } catch { return []; } };
const writeRoles = (r: Role[]) => { try { localStorage.setItem(ROLES_KEY, JSON.stringify(r)); } catch { /* ignore */ } };

interface AuthState {
  token: string | null;
  roles: Role[];
  me: Me | undefined;
  meLoading: boolean;
  signIn: (r: LoginResult) => void;
  /** Uses a token handed over by a host app (single sign-on). Roles are not known, so partner tools stay hidden. */
  adoptToken: (token: string | null) => void;
  signOut: () => void;
  hasRole: (...r: Role[]) => boolean;
  isPartner: boolean;
}
const Ctx = createContext<AuthState | null>(null);

export function AuthProvider({ children }: { children: ReactNode }) {
  const qc = useQueryClient();
  const [token, setTok] = useState(getToken());
  const [roles, setRoles] = useState<Role[]>(readRoles());

  useEffect(() => onTokenChange(() => {
    const t = getToken();
    setTok(t);
    if (!t) { setRoles([]); writeRoles([]); qc.clear(); }
  }), [qc]);

  const meQuery = useQuery({ queryKey: ['me'], queryFn: api.me, enabled: !!token, staleTime: 60_000 });

  const signIn = useCallback((r: LoginResult) => {
    qc.clear();
    setRoles(r.user.roles); writeRoles(r.user.roles);
    setToken(r.token);
  }, [qc]);
  const adoptToken = useCallback((t: string | null) => {
    if (t === getToken()) return;
    qc.clear();
    setRoles([]); writeRoles([]);
    setToken(t);
  }, [qc]);
  const signOut = useCallback(() => setToken(null), []);
  const hasRole = useCallback((...r: Role[]) => roles.includes('ops_admin') || roles.some((x) => r.includes(x)), [roles]);

  const value = useMemo<AuthState>(() => ({
    token, roles, me: meQuery.data, meLoading: meQuery.isLoading, signIn, adoptToken, signOut, hasRole, isPartner: roles.length > 0,
  }), [token, roles, meQuery.data, meQuery.isLoading, signIn, adoptToken, signOut, hasRole]);
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useAuth() {
  const v = useContext(Ctx);
  if (!v) throw new Error('useAuth outside AuthProvider');
  return v;
}

/** The signed-in user's campus profile (lanes, pickup points, kitchens). */
export function useCampus() {
  const { me } = useAuth();
  return useQuery({ queryKey: ['campus', me?.campus?.id], queryFn: () => api.campus(me!.campus!.id), enabled: !!me?.campus, staleTime: 5 * 60_000 });
}
