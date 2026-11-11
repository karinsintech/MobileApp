import { apiClient } from './client';

export interface TollReportQueryParams {
  customerName?: string;
  customerId?: string;
  vehicleNo?: string;
  agentId?: string | number;
  dateRange?: string;
  fromDate?: string;
  toDate?: string;
  pageNo?: number;
  pageSize?: number;
}

export interface TollReportPeriodCard {
  debitAmount?: number;
  creditAmount?: number;
  noOfTolls?: number;
  tollExpenses?: number;
  claimAmount?: number;
}

export interface VehicleTollSummaryRow {
  customerName?: string;
  customerId?: string;
  vehicleNo?: string;
  vehicleClass?: string;
  month?: string;
  noOfTolls?: string | number;
  debitAmount?: string | number;
  creditAmount?: string | number;
}

export interface VehicleTollSummaryResponse {
  total: number;
  results: VehicleTollSummaryRow[];
  cards?: {
    today?: TollReportPeriodCard;
    yesterday?: TollReportPeriodCard;
    thisWeek?: TollReportPeriodCard;
    thisMonth?: TollReportPeriodCard;
  };
}

export interface CustomerTollSummaryRow {
  customerId?: string;
  customerName?: string;
  month?: string;
  noOfTolls?: number;
  totalExpenses?: number;
  claimAmount?: number;
}

/** Wallet Balance Summary — same fields as web CustomerTxnReportContainer balSumColumn. */
export interface CustomerBalanceSummary {
  dateRange?: string;
  accountOpeningBalance?: number;
  accountTotalCredit?: number;
  accountTotalClaim?: number;
  securityDepositOrFastagCharges?: number;
  tollExpenses?: number;
  accountClosingBalance?: number;
  /** Corp P2C not yet paired as NETC — same field as web customer txn summary. */
  inTransitAmount?: number;
}

export interface CustomerTollSummaryResponse {
  count?: number;
  total?: number;
  result?: CustomerTollSummaryRow[];
  /** Some builds return `results` instead of `result`. */
  results?: CustomerTollSummaryRow[];
  balanceSummary?: CustomerBalanceSummary;
  cards?: {
    today?: TollReportPeriodCard;
    yesterday?: TollReportPeriodCard;
    thisWeek?: TollReportPeriodCard;
    thisMonth?: TollReportPeriodCard;
  };
}

export interface IncentiveReportQueryParams {
  monthRange?: string;
  year?: string;
  status?: string | number;
  receiptNo?: string;
  pageNo?: number;
  pageSize?: number;
}

export interface IncentiveReportRow {
  id: number;
  customerId?: string;
  customerName?: string;
  bankName?: string;
  month?: string;
  monthStart?: string | number;
  monthEnd?: string | number;
  year?: string;
  debit?: string | number;
  credit?: string | number;
  baseAmount?: string | number;
  commissionPercentage?: string | number;
  overallAmount?: string | number;
  adjustmentAmount?: string | number;
  /** Payable after adjustment (overall − adjustment). */
  amount?: string | number;
  /** 10% TDS on payable amount. */
  tds?: string | number;
  /** Net payout after TDS. */
  totalPayout?: string | number;
  transactionStatus?: string;
  receiptNo?: string | null;
  invoicePath?: string | null;
  s3Response?: string | null;
  comment?: string;
  updatedAt?: string;
}

export interface IncentiveReportResponse {
  count: number;
  result: IncentiveReportRow[];
}

export interface ReportCustomerOption {
  yapEntityId: string;
  firstName: string;
}

export interface ReportVehicleOption {
  vehicleNo: string;
}

function buildReportParams(params: Record<string, string | number>): Record<string, string | number> {
  const query: Record<string, string | number> = {};
  Object.entries(params).forEach(([key, value]) => {
    if (value !== undefined && value !== null && value !== '') query[key] = value as string | number;
  });
  return query;
}

/**
 * FASTag report list GETs are heavier than dashboard KPIs — the default 20s
 * client timeout often aborts mid-query on iOS cellular / large fleets, which
 * surfaces as endless skeletons then an empty list.
 */
const REPORT_LIST_TIMEOUT_MS = 60_000;
const REPORT_LIST_CONFIG = { timeout: REPORT_LIST_TIMEOUT_MS };

/**
 * Binary export GETs — match toll/vehicle exports.
 * Puppeteer PDF (receipt) and large Excel files need a long timeout; the
 * default 20s client timeout otherwise fails every time Chromium cold-starts.
 */
const BINARY_EXPORT_CONFIG = {
  responseType: 'arraybuffer' as const,
  timeout: 120_000,
  transformResponse: [(data: unknown) => data],
  headers: {
    Accept:
      'application/octet-stream, application/pdf, application/vnd.openxmlformats-officedocument.spreadsheetml.sheet, */*',
  },
};

function exportReportFile(path: string, params: Record<string, string | number>) {
  return apiClient.get<ArrayBuffer>(path, {
    params: buildReportParams(params),
    ...BINARY_EXPORT_CONFIG,
  });
}

export const reportApi = {
  /** Vehicle picker source — web VehicleTxnReportHeader. */
  getCustomerVehicleList: () =>
    apiClient.get<Array<{
      yapEntityId: string;
      firstName: string;
      vehicles: Array<{ vehicleNo: string }>;
    }>>('/transaction/vehicle/customer-vehicle-list', REPORT_LIST_CONFIG),

  /** Customer picker source — web CustomerTxnReportHeader. */
  getCustomerList: () =>
    apiClient.get<ReportCustomerOption[]>(
      '/transaction/customer/customer-list',
      REPORT_LIST_CONFIG,
    ),

  /** Vehicle Toll Transactions Summary — web /transaction/vehicle-transaction-report. */
  getVehicleTollSummary: (params: TollReportQueryParams) =>
    apiClient.get<VehicleTollSummaryResponse>(
      '/transaction/vehicle/vehicle-transaction-data',
      {
        params: buildReportParams(params as Record<string, string | number>),
        ...REPORT_LIST_CONFIG,
      },
    ),

  /** Customer Toll Transactions Summary — web /transaction/customer-transaction-report. */
  getCustomerTollSummary: (params: TollReportQueryParams) =>
    apiClient.get<CustomerTollSummaryResponse>(
      '/transaction/customer/customer-txn-data',
      {
        params: buildReportParams(params as Record<string, string | number>),
        ...REPORT_LIST_CONFIG,
      },
    ),

  /** Incentive Report — web /transaction/incentive-report (CommissionReport). */
  getIncentiveReport: (params: IncentiveReportQueryParams) =>
    apiClient.get<IncentiveReportResponse>(
      '/transaction/commission',
      {
        params: buildReportParams(params as Record<string, string | number>),
        ...REPORT_LIST_CONFIG,
      },
    ),

  exportVehicleTollSummaryExcel: (params: Record<string, string | number>) =>
    exportReportFile('/transaction/vehicle/export-vehicle-transactions-excel', params),

  exportVehicleTollSummaryPdf: (params: Record<string, string | number>) =>
    exportReportFile('/transaction/vehicle/export-vehicle-transactions-pdf', params),

  exportCustomerTollSummaryExcel: (params: Record<string, string | number>) =>
    exportReportFile('/transaction/customer/export-customer-txn-excel', params),

  exportCustomerTollSummaryPdf: (params: Record<string, string | number>) =>
    exportReportFile('/transaction/customer/export-customer-txn-pdf', params),

  /** Web CommissionReport — Excel only. */
  exportIncentiveReportExcel: (params: Record<string, string | number>) =>
    exportReportFile('/transaction/commission/export-toll-txn-incentive-data', params),

  /** SETTLED incentive payment receipt PDF — current Indian FY onwards. */
  downloadIncentiveReceipt: (id: number) =>
    apiClient.get<ArrayBuffer>(
      `/transaction/commission/download-incentive-receipt/${id}`,
      BINARY_EXPORT_CONFIG,
    ),
};
