/**
 * Vehicle summary cards — mirrors web VehicleContainer vehicleCardDatas buckets
 * and the #0093FF accent used for counts/icons on the portal.
 */

export const VEHICLE_CARD_ACCENT = '#0093FF';

export interface VehicleStatusCard {
  key: string;
  title: string;
  icon: string;
  summaryKey: string;
  /** yapStatus values sent as vehicleStatuses CSV to /vehicle/vehicle-list */
  filter: string[];
}

export const VEHICLE_STATUS_CARDS: VehicleStatusCard[] = [
  {
    key: 'total',
    title: 'Total',
    icon: '🚗',
    summaryKey: 'Total Vehicles',
    filter: [
      'ALLOCATED',
      'NETC_NOTEXCEPTION',
      'NETC_LOWBALANCE',
      'NETC_FORCED_HOTLIST',
      'NETC_HOTLIST',
      'NETC_BLACKLIST',
    ],
  },
  {
    key: 'active',
    title: 'Active',
    icon: '✅',
    summaryKey: 'Active',
    filter: ['ALLOCATED', 'NETC_NOTEXCEPTION'],
  },
  {
    key: 'blacklist',
    title: 'Black List',
    icon: '⛔',
    summaryKey: 'Black List',
    filter: ['NETC_BLACKLIST'],
  },
  {
    key: 'enotice',
    title: 'E-notice',
    icon: '📢',
    summaryKey: 'E-notice',
    // Latest yap_status E_NOTICE — dashboard Vahan Compliance e-notice drilldown uses this same bucket.
    filter: ['E_NOTICE'],
  },
  {
    key: 'forcedHotlist',
    title: 'Forced HL',
    icon: '⚠️',
    summaryKey: 'Forced Hot List',
    filter: ['NETC_FORCED_HOTLIST'],
  },
  {
    key: 'hotlist',
    title: 'Hot List',
    icon: '🔥',
    summaryKey: 'Hot List',
    filter: ['NETC_HOTLIST'],
  },
  {
    key: 'forcedLowBalance',
    title: 'Forced LB',
    icon: '💳',
    summaryKey: 'Forced LB',
    // NETC-forced low balance is a separate bucket from customer Low Bal — web Wallet icon, not merged into Closed.
    filter: ['NETC_FORCED_LOWBALANCE'],
  },
  {
    key: 'lowBalance',
    title: 'Low Bal',
    icon: '💰',
    summaryKey: 'Low Balance',
    filter: ['NETC_LOWBALANCE'],
  },
  {
    key: 'forcedClosed',
    title: 'Forced CL',
    icon: '🔌',
    summaryKey: 'Forced Closed',
    // Partner force-shut of the tag; distinct from Closed (replaced/customer-closed) and Black List.
    filter: ['NETC_FORCED_CLOSED'],
  },
  {
    key: 'closed',
    title: 'Closed',
    icon: '🛑',
    summaryKey: 'Closed',
    filter: ['NETC_CLOSED_OR_REPLACED'],
  },
];

/** Match a dashboard/web vehicleStatuses CSV to the card that owns that filter. */
export function findVehicleStatusCardByStatuses(
  vehicleStatuses?: string | null,
): VehicleStatusCard | undefined {
  const csv = (vehicleStatuses ?? '')
    .split(',')
    .map((status) => status.trim())
    .filter(Boolean)
    .join(',');
  if (!csv) return undefined;
  return VEHICLE_STATUS_CARDS.find((card) => card.filter.join(',') === csv);
}
