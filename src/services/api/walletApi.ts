/**
 * Wallet API — balance, ledger, recharge checkout, and export helpers.
 * Wallet menu uses Payment Gateway (`/transaction/recharge`) + Wallet Txn
 * (`/mobile-wallet-transactions`); combined-recent remains for legacy callers.
 * Wallet Transaction Report uses getTransactions only (web parity).
 */

import { apiClient } from './client';
import type { WalletTransaction } from '../../types/dashboard';
import { formatWalletTypeLabel } from '../../utils/walletTypeUtils';

export interface WalletParams {
  customerId?: number | string;
  customerName?: string;
  agentId?: string | number;
  fromDate?: string;
  toDate?: string;
  dateRange?: 'today' | 'yesterday' | 'last7' | 'thisMonth' | 'lastMonth';
  txnType?: string;
  walletType?: string | number;
  /** Partial match on wallet_history.txn_ref_no — web WalletTransactionReportHeader. */
  txnRefNo?: string;
  pageNo?: number;
  pageSize?: number;
}

export interface WalletTransactionRow {
  id?: number | string;
  txnType?: string;
  txnAmount?: string | number;
  balance?: string | number;
  txnDate?: string;
  txnRefNo?: string;
  txnStatus?: string;
  merchantLocation?: string;
  merchantId?: string;
  walletType?: number;
  type?: number;
  customer?: { firstName?: string; yapEntityId?: string };
}

export type WalletReportRow = WalletTransactionRow;

export interface WalletTransactionResponse {
  rows: WalletTransactionRow[];
  count: number;
  cards?: {
    today?: { creditAmount?: number; debitAmount?: number };
    yesterday?: { creditAmount?: number; debitAmount?: number };
    thisWeek?: { creditAmount?: number; debitAmount?: number };
    thisMonth?: { creditAmount?: number; debitAmount?: number };
  };
}

export interface RechargeTransactionRow {
  id?: number;
  orderId?: string;
  pgTransactionId?: string;
  /**
   * YAP wallet credit id — matches wallet ledger `txnRefNo` when both APIs
   * record the same successful top-up (used to dedupe Recent Transaction).
   */
  yapTxnId?: string;
  amount?: string | number;
  createdDate?: string;
  yapStatus?: string;
  zaakpayStatus?: string;
  transferredWalletType?: string;
  receivedFrom?: string;
  customerName?: string;
}

export interface RechargeTransactionResponse {
  rows?: RechargeTransactionRow[];
  count?: number;
}

/** Web /transaction/recharge/process-recharge — initiates Zaakpay checkout. */
export interface ProcessRechargeResponse {
  checkoutUrl?: string;
  orderId?: string;
  rechargeStatus?: string;
  amount?: string | number;
  message?: string;
  paymentMode?: string;
}

/** Recharge status returned by the payer-facing order-status/verify endpoints. */
export interface RechargeTxnStatusResponse {
  orderId?: string;
  amount?: string | number;
  rechargeStatus?: string;
  message?: string;
  paymentMode?: string;
}

/** Normalize Axios payloads from deployments that wrap response fields in `data`. */
export function unwrapRechargeTxnStatus(
  payload: RechargeTxnStatusResponse | { data?: RechargeTxnStatusResponse } | null | undefined,
): RechargeTxnStatusResponse {
  if (payload && typeof payload === 'object' && 'data' in payload && payload.data) {
    return payload.data;
  }
  return (payload ?? {}) as RechargeTxnStatusResponse;
}

/** Web GET /user/customer-balance — pre-recharge customer validation. */
export interface CustomerBalanceResponse {
  customerId?: string;
  customerName?: string;
  totalBalance?: number;
  fastagBalance?: number;
  corporateBalance?: number;
}

/** Admin recharge header uses this yapEntityId for partner wallet balance. */
export const ADMIN_PARTNER_YAP_ENTITY_ID = 'LQPARTNER20';

/** Backend may nest balance under `data`; mirror web RechargeContainer unwrap. */
export function unwrapCustomerBalance(
  payload: CustomerBalanceResponse | { data?: CustomerBalanceResponse },
): CustomerBalanceResponse {
  if (payload && typeof payload === 'object' && 'data' in payload && payload.data !== undefined) {
    return payload.data;
  }
  return payload as CustomerBalanceResponse;
}

export interface RechargeQueryParams extends WalletParams {
  orderId?: string;
  type?: string | number;
  yapStatus?: string;
  transferredTo?: string | number;
}

export const walletApi = {
  getBalance: (customerId?: number) =>
    apiClient.get<any>('/transaction/wallet/balance', { params: { customerId } }),

  /** Web parity — /transaction/wallet/wallet-transaction-data */
  getTransactions: (params: WalletParams) =>
    apiClient.get<WalletTransactionResponse>(
      '/transaction/wallet/wallet-transaction-data',
      // Match FASTag report list timeout — 20s aborts large ledger windows on iOS.
      { params, timeout: 60_000 },
    ),

  /** Customer picker for wallet transaction report — web WalletTransactionReportHeader. */
  getCustomerList: () =>
    apiClient.get<Array<{ yapEntityId: string; firstName: string }>>(
      '/transaction/wallet/customer-list',
      { timeout: 60_000 },
    ),

  getRecharges: (params: RechargeQueryParams) =>
    apiClient.get<RechargeTransactionResponse>('/transaction/recharge', { params }),

  /**
   * Web parity — POST /transaction/recharge/process-recharge.
   * Always send client:'mobile' so Zaakpay /status deep-links back into the app
   * (web omits it / sends 'web' and returns to /fastag/recharge).
   */
  processRecharge: (payload: {
    amount: string | number;
    customerId?: string;
    client?: 'mobile' | 'web';
  }) =>
    apiClient.post<ProcessRechargeResponse>(
      '/transaction/recharge/process-recharge',
      { client: 'mobile', ...payload },
    ),

  /** Cheap, read-only status lookup for the account that started the payment. */
  checkRechargeTxnStatus: (orderId: string) =>
    apiClient.get<RechargeTxnStatusResponse | { data?: RechargeTxnStatusResponse }>(
      '/transaction/recharge/order-status',
      { params: { orderId } },
    ),

  /** Reconcile Zaakpay after the payer returns from UPI; backend scopes by owner. */
  verifyRechargeTxnStatus: (orderId: string) =>
    apiClient.post<RechargeTxnStatusResponse | { data?: RechargeTxnStatusResponse }>(
      '/transaction/recharge/verify-order',
      { orderId },
    ),

  /** Web parity — GET /user/customer-balance */
  getCustomerBalance: (params: { checkBalance: boolean; yapEntityId: string }) =>
    apiClient.get<CustomerBalanceResponse | { data?: CustomerBalanceResponse }>(
      '/user/customer-balance',
      { params },
    ),

  /** Admin recharge picker — same list as web Recharge page. */
  getFastagUsers: () =>
    apiClient.get<{ data?: Array<{ yapEntityId: string; firstName: string }> }>(
      '/user/fastag-users',
    ),

  exportRechargesExcel: (params: Omit<RechargeQueryParams, 'pageNo' | 'pageSize'>) =>
    apiClient.get<ArrayBuffer>('/transaction/recharge/export-excel', {
      params,
      responseType: 'arraybuffer',
    }),

  exportTransactionsExcel: (params: Omit<WalletParams, 'pageNo' | 'pageSize'>) =>
    apiClient.get<ArrayBuffer>('/transaction/wallet/export-wallet-transactions-excel', {
      params,
      responseType: 'arraybuffer',
    }),

  /**
   * Legacy mobile combined feed — wallet ledger + successful PG recharges.
   * Wallet menu no longer uses this; kept for any remaining callers.
   */
  getCombinedRecentTransactions: (params: WalletParams) =>
    apiClient.get<{
      rows?: WalletTransaction[];
      count?: number;
      pageNo?: number;
      pageSize?: number;
    }>('/transaction/wallet/combined-recent-transactions', {
      params,
      timeout: 60_000,
    }),

  /**
   * Legacy combined Excel — web keeps separate wallet + recharge Excel endpoints.
   */
  exportCombinedRecentTransactionsExcel: (
    params: Omit<WalletParams, 'pageNo' | 'pageSize'>,
  ) =>
    apiClient.get<ArrayBuffer>(
      '/transaction/wallet/export-combined-recent-transactions-excel',
      {
        params,
        responseType: 'arraybuffer',
        // Combined ledger + recharge can be larger than a single-source export.
        timeout: 60_000,
      },
    ),

  /**
   * Mobile Wallet → Wallet Txn tab — web ledger shape without recharge merge.
   * Backend hides M2C (+ M2C_REVERSAL) and omits txnRefNo; do not filter those client-side.
   */
  getMobileWalletTransactions: (params: WalletParams) =>
    apiClient.get<WalletTransactionResponse>(
      '/transaction/wallet/mobile-wallet-transactions',
      { params, timeout: 60_000 },
    ),

  /** Excel for mobile Wallet Txn tab — same backend exclusions as the list. */
  exportMobileWalletTransactionsExcel: (
    params: Omit<WalletParams, 'pageNo' | 'pageSize'>,
  ) =>
    apiClient.get<ArrayBuffer>(
      '/transaction/wallet/export-mobile-wallet-transactions-excel',
      {
        params,
        responseType: 'arraybuffer',
        timeout: 60_000,
      },
    ),

  exportTransactionsPdf: (params: Omit<WalletParams, 'pageNo' | 'pageSize'>) =>
    apiClient.get<ArrayBuffer>('/transaction/wallet/export-wallet-transactions-pdf', {
      params,
      responseType: 'arraybuffer',
    }),
};

export function mapWalletTransactionRow(
  row: WalletTransactionRow,
  index: number,
): WalletTransaction {
  const isFailed = row.txnStatus === 'PAYMENT_FAILURE';
  const isCredit = row.type === 1 && !isFailed;
  // Pass through API txnStatus so the list never invents a settled outcome.
  const status = row.txnStatus ? String(row.txnStatus) : undefined;

  return {
    id: index,
    transactionType: isCredit ? 'CR' : 'DR',
    amount: Number(row.txnAmount) || 0,
    description: row.merchantLocation || row.txnType || (isFailed ? 'Payment failed' : 'Wallet transaction'),
    transactionDate: row.txnDate ?? '',
    referenceNo: row.txnRefNo ?? '',
    balance: Number(row.balance) || 0,
    source: 'wallet',
    ...(status ? { status } : {}),
  };
}

/**
 * Prefer YAP status (wallet credit) over Zaakpay (PG) — same fields the recharge
 * list API returns. Empty/null stays pending; never coerce pending → success.
 */
export function resolveRechargeBackendStatus(row: RechargeTransactionRow): string {
  const yap = String(row.yapStatus ?? '').trim();
  if (yap) return yap.toUpperCase();
  const zaakpay = String(row.zaakpayStatus ?? '').trim();
  if (zaakpay) return zaakpay.toUpperCase();
  return 'PENDING';
}

/** Maps /transaction/recharge rows into the same list shape as wallet debits/credits. */
export function mapRechargeTransactionRow(
  row: RechargeTransactionRow,
  index: number,
): WalletTransaction {
  // Status comes only from API yapStatus / zaakpayStatus — not inferred as SUCCESS.
  const status = resolveRechargeBackendStatus(row);
  const isFailed = /FAIL|REJECT|CANCEL|ERROR/.test(status);
  const walletLabel = formatWalletTypeLabel(row.transferredWalletType);
  const baseDesc = walletLabel !== '—' ? `Wallet Recharge · ${walletLabel}` : 'Wallet Recharge';

  return {
    id: row.id ?? index,
    // Only failed settles as debit-styled; success and pending keep credit direction (amount from API).
    transactionType: isFailed ? 'DR' : 'CR',
    amount: Number(row.amount) || 0,
    description: baseDesc,
    transactionDate: row.createdDate ?? '',
    // yapTxnId aligns with wallet txnRefNo — orderId alone would miss the cross-API match.
    referenceNo: String(row.yapTxnId ?? '').trim(),
    balance: 0,
    source: 'recharge',
    status,
  };
}

/**
 * Merges wallet + recharge feeds for the Wallet menu Recent Transaction list.
 * Dedupe key: wallet `txnRefNo` ↔ recharge `yapTxnId` (both mapped to referenceNo).
 * Prefer the wallet ledger row — it carries balance and debit/credit detail.
 */
export function mergeRecentWalletTransactions(
  walletRows: WalletTransaction[],
  rechargeRows: WalletTransaction[],
): WalletTransaction[] {
  const seenRefs = new Set<string>();
  const deduped: WalletTransaction[] = [];

  // Seed with wallet rows first so a later matching recharge is dropped.
  for (const row of walletRows) {
    const key = String(row.referenceNo ?? '').trim();
    if (key) seenRefs.add(key);
    deduped.push(row);
  }

  for (const row of rechargeRows) {
    // referenceNo here is yapTxnId — skip when it already appears as wallet txnRefNo.
    const key = String(row.referenceNo ?? '').trim();
    // Empty yapTxnId cannot be matched to a ledger row — keep the recharge entry.
    if (key && seenRefs.has(key)) continue;
    if (key) seenRefs.add(key);
    deduped.push(row);
  }

  return deduped.sort((a, b) => {
    const timeA = Date.parse(a.transactionDate) || 0;
    const timeB = Date.parse(b.transactionDate) || 0;
    return timeB - timeA;
  });
}
