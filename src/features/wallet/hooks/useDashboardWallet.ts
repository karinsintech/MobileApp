/**
 * Loads wallet balances from /fleet-dashboard/summary — the same source the
 * Fleet Dashboard wallet card uses, so the Wallet menu stays in sync.
 *
 * Cache keys match DashboardScreen (user + customer) so a CGA customer switch
 * never paints the previous fleet's balance. CGA must NOT pass customerId on
 * the summary call — the server scopes via set-default-user-id (web parity).
 */

import { useCallback, useEffect, useMemo, useState } from 'react';
import { dashboardApi } from '../../../services/api/dashboardApi';
import { Cache } from '../../../services/storage/SecureStorage';
import { useAppSelector } from '../../../store';
import {
  isCustomerGroupAdmin,
  requiresAdminContextPicker,
  resolveActiveCustomerId,
} from '../../../types/auth';
import type { DashboardSummary, WalletInfo } from '../../../types/dashboard';
import { normalizeDashboardSummary } from '../../dashboard/utils/dashboardSummaryUtils';
import { sanitizeDashboardSnapshot } from '../../dashboard/utils/sanitizeDashboardSnapshot';

// Same scheme as DashboardScreen — unscoped keys caused stale CGA wallet flashes.
const CACHE_KEY_PREFIX = 'dashboard_snapshot';
const buildWalletCacheKey = (
  userId: number | undefined,
  customerId: number | undefined,
): string => `${CACHE_KEY_PREFIX}:${userId ?? 'anon'}:${customerId ?? 'self'}`;

export function useDashboardWallet() {
  const { user, dashboardContext } = useAppSelector((s) => s.auth);

  const customerId = resolveActiveCustomerId(dashboardContext, user?.defaultCustomerId);
  // Admin/staff only — CGA/CUSTOMER rely on the session default customer.
  const canScopeByCustomerId = requiresAdminContextPicker(user?.roleKey);
  const showCustomerPicker = user ? requiresAdminContextPicker(user.roleKey) : false;
  const needsCustomerScope =
    showCustomerPicker || (user ? isCustomerGroupAdmin(user.roleKey) : false);

  const cacheKey = useMemo(
    () => buildWalletCacheKey(user?.userId, customerId),
    [user?.userId, customerId],
  );

  const [wallet, setWallet] = useState<WalletInfo | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const fetchWallet = useCallback(async (isRefresh = false) => {
    if (!isRefresh) {
      // Only paint cache that belongs to THIS user+customer — never the prior CGA scope.
      const cached = Cache.getJSON<{ wallet?: WalletInfo }>(cacheKey);
      setWallet(cached?.wallet ?? null);
      setLoading(true);
    } else {
      setRefreshing(true);
    }
    setError(null);

    try {
      // Web: no query params for CGA/CUSTOMER — session scopes the fleet.
      const { data } = await dashboardApi.getSummary({
        ...(canScopeByCustomerId && customerId ? { customerId } : {}),
      });
      const normalized = normalizeDashboardSummary(data);
      setWallet(normalized.wallet ?? null);
      const existing = Cache.getJSON<DashboardSummary>(cacheKey) ?? ({} as DashboardSummary);
      Cache.setJSON(cacheKey, sanitizeDashboardSnapshot({
        ...existing,
        wallet: normalized.wallet,
      }));
    } catch (err: any) {
      setError(err?.message ?? 'Failed to load wallet');
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, [cacheKey, canScopeByCustomerId, customerId]);

  useEffect(() => {
    if (needsCustomerScope && !customerId) {
      // Drop stale balance while the CGA picker has no active customer.
      setWallet(null);
      setLoading(false);
      return;
    }
    fetchWallet();
  }, [customerId, needsCustomerScope, fetchWallet]);

  return {
    wallet,
    loading,
    refreshing,
    error,
    customerId,
    needsCustomerScope,
    refetch: fetchWallet,
  };
}
