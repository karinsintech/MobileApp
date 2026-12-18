/**
 * Wallet menu — balance card plus two history tabs:
 * Payment Gateway (successful web recharges only) and Wallet Txn (separate
 * mobile ledger endpoint; M2C / txnRefNo rules stay on the backend).
 */

import React, { useState, useCallback, useEffect, useRef, useMemo } from "react";
import {
  View,
  Text,
  FlatList,
  StyleSheet,
  RefreshControl,
  TouchableOpacity,
  ActivityIndicator,
  Alert,
} from "react-native";
import { useNavigation } from "@react-navigation/native";
import {
  walletApi,
  mapWalletTransactionRow,
  mapRechargeTransactionRow,
  type RechargeTransactionRow,
  type WalletTransactionRow,
} from "../../../services/api/walletApi";
import { useAppSelector } from "../../../store";
import {
  LiquidBackground,
  GlassCard,
  SkeletonCard,
  EmptyState,
  ScreenHeader,
  StatusPill,
} from "../../../components";
import { Colors, FontSize, Spacing, Radius } from "../../../theme";
import { formatINR, fmtDateTime } from "../../../utils/format";
import {
  downloadBinaryFile,
  notifyBinaryFileExportResult,
} from "../../../utils/fileExport";
import {
  canAccessRecharge,
  requiresAdminContextPicker,
} from "../../../types/auth";
import type { WalletTransaction } from "../../../types/dashboard";
import { WebDownloadIcon } from "../../reports/components/ReportExportMenu";
import WalletBalanceCard from "../../dashboard/components/WalletBalanceCard";
import { useDashboardWallet } from "../hooks/useDashboardWallet";
import WalletMenuTabBar, {
  type WalletMenuTabKey,
} from "../components/WalletMenuTabBar";

/** First paint and each scroll page — keep requests small for mobile. */
const PAGE_SIZE = 10;

type FetchMode = "replace" | "append" | "refresh";

const WALLET_MENU_TABS: { key: WalletMenuTabKey; label: string }[] = [
  { key: "paymentGateway", label: "Payment Gateway" },
  { key: "walletTxn", label: "Wallet Txn" },
];

function TransactionDivider() {
  return <View style={styles.divider} />;
}

/** Map backend status text to pill colors — do not invent SUCCESS for empty/pending. */
function statusPillVariant(
  status?: string,
): "success" | "warning" | "danger" | "neutral" {
  const normalized = String(status ?? "").toUpperCase();
  if (/SUCCESS|COMPLETED/.test(normalized)) return "success";
  if (/FAIL|REJECT|CANCEL|ERROR|PAYMENT_FAILURE/.test(normalized))
    return "danger";
  if (/PENDING|INITIAT|PROCESS/.test(normalized)) return "warning";
  return "neutral";
}

/** Amount color: pending recharges must not look like settled success credits. */
function amountTone(item: WalletTransaction): "cr" | "dr" | "pending" {
  if (item.transactionType === "DR") return "dr";
  const variant = statusPillVariant(item.status);
  if (
    variant === "warning" ||
    (item.source === "recharge" && variant !== "success")
  ) {
    return "pending";
  }
  return "cr";
}

export default function WalletScreen() {
  const nav = useNavigation<any>();
  const { user } = useAppSelector((s) => s.auth);
  const {
    wallet,
    loading: walletLoading,
    refreshing: walletRefreshing,
    error: walletError,
    customerId,
    needsCustomerScope,
    refetch: refetchWallet,
  } = useDashboardWallet();

  const canScopeByCustomerId = requiresAdminContextPicker(user?.roleKey);
  const canRecharge = canAccessRecharge(user?.roleKey);

  const [activeTab, setActiveTab] = useState<WalletMenuTabKey>("paymentGateway");
  const [recentTxns, setRecentTxns] = useState<WalletTransaction[]>([]);
  const [pageNo, setPageNo] = useState(1);
  const [hasMore, setHasMore] = useState(true);
  const [txnsLoading, setTxnsLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [showExportMenu, setShowExportMenu] = useState(false);
  const [exporting, setExporting] = useState(false);

  // FlatList can fire onEndReached twice before React state flips — guard with a ref.
  const loadingMoreRef = useRef(false);
  const txnCountRef = useRef(0);
  const activeTabRef = useRef(activeTab);
  const prevCustomerIdRef = useRef(customerId);

  useEffect(() => {
    txnCountRef.current = recentTxns.length;
  }, [recentTxns.length]);

  useEffect(() => {
    activeTabRef.current = activeTab;
  }, [activeTab]);

  // Wipe the feed as soon as CGA/admin switches customer so old rows never linger.
  // Refetch still runs via fetchFirstPage (customerId is in its deps).
  useEffect(() => {
    if (prevCustomerIdRef.current === customerId) return;
    prevCustomerIdRef.current = customerId;
    setRecentTxns([]);
    setHasMore(true);
    setPageNo(1);
    setShowExportMenu(false);
  }, [customerId]);

  // Admin/staff only — CGA ledger endpoints are session-scoped (set-default).
  // Passing customerId for CGA returned empty wallet data from the API.
  const scopeParams = useCallback(() => {
    return canScopeByCustomerId && customerId ? { customerId } : {};
  }, [canScopeByCustomerId, customerId]);

  const beginFetch = (mode: FetchMode) => {
    if (mode === "refresh") setRefreshing(true);
    else if (mode === "append") {
      loadingMoreRef.current = true;
      setLoadingMore(true);
    } else setTxnsLoading(true);
  };

  const endFetch = () => {
    setTxnsLoading(false);
    setRefreshing(false);
    setLoadingMore(false);
    loadingMoreRef.current = false;
  };

  /**
   * Load one page for the active tab — Payment Gateway uses recharge history;
   * Wallet Txn uses the separate mobile ledger endpoint (no combine).
   */
  const fetchRecentPage = useCallback(
    async (page: number, mode: FetchMode, tab: WalletMenuTabKey) => {
      const scope = scopeParams();

      if (tab === "paymentGateway") {
        // Mobile Payment Gateway tab is success-only — pending/failed stay on web Recharge.
        // Filter server-side via yapStatus so pagination counts stay accurate.
        const { data } = await walletApi.getRecharges({
          pageNo: page,
          pageSize: PAGE_SIZE,
          yapStatus: "SUCCESS",
          ...scope,
        });
        const rawRows = (data.rows ?? []) as RechargeTransactionRow[];
        // Prefer orderId under the row (web recharge column) over yapTxnId dedupe key.
        const rows = rawRows.map((row, index) => {
          const mapped = mapRechargeTransactionRow(
            row,
            (page - 1) * PAGE_SIZE + index,
          );
          const orderId = String(row.orderId ?? "").trim();
          return orderId ? { ...mapped, referenceNo: orderId } : mapped;
        });
        const total = data.count ?? 0;

        setRecentTxns((prev) => (mode === "append" ? [...prev, ...rows] : rows));
        setPageNo(page);
        const nextLength =
          mode === "append" ? txnCountRef.current + rows.length : rows.length;
        setHasMore(total > 0 ? nextLength < total : rows.length >= PAGE_SIZE);
        return;
      }

      const { data } = await walletApi.getMobileWalletTransactions({
        pageNo: page,
        pageSize: PAGE_SIZE,
        ...scope,
      });
      const rawRows = (data.rows ?? []) as WalletTransactionRow[];
      const rows = rawRows.map((row, index) =>
        mapWalletTransactionRow(row, (page - 1) * PAGE_SIZE + index),
      );
      const total = data.count ?? 0;

      setRecentTxns((prev) => (mode === "append" ? [...prev, ...rows] : rows));
      setPageNo(page);
      const nextLength =
        mode === "append" ? txnCountRef.current + rows.length : rows.length;
      setHasMore(total > 0 ? nextLength < total : rows.length >= PAGE_SIZE);
    },
    [scopeParams],
  );

  /** Initial / pull-to-refresh / tab switch — reset the active feed from page 1. */
  const fetchFirstPage = useCallback(
    async (
      mode: Exclude<FetchMode, "append"> = "replace",
      tab: WalletMenuTabKey = activeTabRef.current,
    ) => {
      // Admin/staff must pick a customer first — clear the feed and stop the spinner.
      if (needsCustomerScope && !customerId) {
        setRecentTxns([]);
        setHasMore(false);
        setPageNo(1);
        setTxnsLoading(false);
        setRefreshing(false);
        return;
      }
      beginFetch(mode);

      try {
        await fetchRecentPage(1, mode, tab);
      } catch {
        setRecentTxns([]);
        setHasMore(false);
        setPageNo(1);
      } finally {
        endFetch();
      }
    },
    [customerId, fetchRecentPage, needsCustomerScope],
  );

  useEffect(() => {
    fetchFirstPage("replace", activeTab);
  }, [fetchFirstPage, activeTab]);

  const handleTabChange = useCallback((key: WalletMenuTabKey) => {
    if (key === activeTabRef.current) return;
    // Clear immediately so the previous tab's rows never flash under the new label.
    setRecentTxns([]);
    setHasMore(true);
    setPageNo(1);
    setShowExportMenu(false);
    setActiveTab(key);
  }, []);

  const handleRefresh = useCallback(async () => {
    await Promise.all([
      refetchWallet(true),
      fetchFirstPage("refresh", activeTabRef.current),
    ]);
  }, [refetchWallet, fetchFirstPage]);

  const handleLoadMore = useCallback(async () => {
    if (txnsLoading || refreshing || loadingMoreRef.current) return;
    if (!hasMore) return;

    const tab = activeTabRef.current;
    beginFetch("append");
    try {
      await fetchRecentPage(pageNo + 1, "append", tab);
    } catch {
      /* keep existing rows; user can retry by scrolling again */
    } finally {
      endFetch();
    }
  }, [fetchRecentPage, hasMore, pageNo, refreshing, txnsLoading]);

  /**
   * Export matches the active tab — recharge Excel vs mobile Wallet Txn Excel.
   * Combined export is intentionally not used on this screen anymore.
   */
  const handleExportExcel = useCallback(async () => {
    if (needsCustomerScope && !customerId) {
      Alert.alert(
        "Select a customer",
        "Choose a customer on Dashboard before exporting wallet data.",
      );
      return;
    }
    if (exporting) return;

    setShowExportMenu(false);
    setExporting(true);

    const excelMime =
      "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
    const tab = activeTabRef.current;

    try {
      // Keep Excel aligned with the on-screen Payment Gateway filter (SUCCESS only).
      const response =
        tab === "paymentGateway"
          ? await walletApi.exportRechargesExcel({
              ...scopeParams(),
              yapStatus: "SUCCESS",
            })
          : await walletApi.exportMobileWalletTransactionsExcel(scopeParams());
      const filename =
        tab === "paymentGateway"
          ? "Payment_gateway_recharges.xlsx"
          : "Wallet_transactions.xlsx";
      const location = await downloadBinaryFile(
        response.data,
        filename,
        excelMime,
      );
      notifyBinaryFileExportResult(filename, location);
    } catch {
      Alert.alert(
        "Export failed",
        "Could not export Excel file. Please try again.",
      );
    } finally {
      setExporting(false);
    }
  }, [customerId, exporting, needsCustomerScope, scopeParams]);

  const emptyTitle = useMemo(
    () =>
      activeTab === "paymentGateway"
        ? "No payment gateway transactions"
        : "No wallet transactions",
    [activeTab],
  );

  const renderTxn = ({ item }: { item: WalletTransaction }) => {
    const tone = amountTone(item);
    const variant = statusPillVariant(item.status);
    // Both tabs are success-oriented; still hide empty status text on Wallet Txn.
    const showStatus =
      activeTab === "paymentGateway"
        ? Boolean(item.status)
        : variant === "success";

    return (
      <View style={styles.txnRow}>
        <View
          style={[
            styles.txnIcon,
            tone === "dr"
              ? styles.txnIconDr
              : tone === "pending"
                ? styles.txnIconPending
                : styles.txnIconCr,
          ]}
        >
          <Text style={styles.txnArrow}>
            {item.transactionType === "CR" ? "↑" : "↓"}
          </Text>
        </View>
        <View style={styles.txnInfo}>
          <Text style={styles.txnDesc} numberOfLines={1}>
            {item.description}
          </Text>
          {item.referenceNo ? (
            <Text style={styles.txnVehicle} numberOfLines={1}>
              {item.referenceNo}
            </Text>
          ) : null}
          <Text style={styles.txnDate}>
            {fmtDateTime(item.transactionDate)}
          </Text>
        </View>
        {/* Amount + status stacked on the right so long pills never cover ₹. */}
        <View style={styles.txnRight}>
          <Text
            style={[
              styles.txnAmount,
              tone === "dr"
                ? styles.txnAmtDr
                : tone === "pending"
                  ? styles.txnAmtPending
                  : styles.txnAmtCr,
            ]}
          >
            {item.transactionType === "CR" ? "+" : "-"}
            {formatINR(item.amount)}
          </Text>
          {showStatus ? (
            <StatusPill
              label={String(item.status)}
              variant={variant}
              small
              style={styles.txnStatusPill}
            />
          ) : null}
        </View>
      </View>
    );
  };

  const isLoading = walletLoading || txnsLoading;
  const isRefreshing = walletRefreshing || refreshing;

  const listHeader = (
    <>
      {needsCustomerScope && !customerId ? (
        <GlassCard style={styles.promptCard}>
          <Text style={styles.promptTitle}>Select a customer</Text>
          <Text style={styles.promptText}>
            Go to Dashboard and select a customer to view this wallet.
          </Text>
        </GlassCard>
      ) : (
        <>
          <WalletBalanceCard
            wallet={wallet}
            loading={walletLoading}
            onRecharge={
              canRecharge ? () => nav.navigate("Recharge") : undefined
            }
            style={styles.balanceCard}
          />
          {walletError ? (
            <GlassCard variant="danger" style={styles.errorCard}>
              <Text style={styles.errorText}>{walletError}</Text>
            </GlassCard>
          ) : null}
        </>
      )}

      <WalletMenuTabBar
        tabs={WALLET_MENU_TABS}
        activeKey={activeTab}
        onChange={handleTabChange}
      />
    </>
  );

  const exportIconColor = showExportMenu ? Colors.infoLight : Colors.blue;

  return (
    <LiquidBackground>
      <ScreenHeader
        title="Wallet"
        showBack
        rightElement={
          <TouchableOpacity
            style={[styles.iconBtn, showExportMenu && styles.iconBtnActive]}
            onPress={() => setShowExportMenu((open) => !open)}
            activeOpacity={0.85}
            accessibilityRole="button"
            accessibilityLabel="Download transaction data"
          >
            {exporting ? (
              <ActivityIndicator size="small" color={exportIconColor} />
            ) : (
              <WebDownloadIcon color={exportIconColor} size={18} />
            )}
          </TouchableOpacity>
        }
      />

      {showExportMenu ? (
        <View style={styles.exportMenu}>
          <TouchableOpacity
            style={styles.exportOption}
            onPress={handleExportExcel}
          >
            <Text style={styles.exportOptionText}>Export Excel</Text>
          </TouchableOpacity>
        </View>
      ) : null}

      <FlatList
        data={recentTxns}
        keyExtractor={(t, i) =>
          `${activeTab}-${t.source ?? "wallet"}-${t.referenceNo || t.transactionDate}-${t.id}-${i}`
        }
        renderItem={renderTxn}
        refreshControl={
          <RefreshControl
            refreshing={isRefreshing}
            onRefresh={handleRefresh}
            tintColor={Colors.blue}
          />
        }
        ListHeaderComponent={listHeader}
        ListEmptyComponent={
          isLoading ? (
            <View style={{ padding: Spacing[4], gap: 8 }}>
              {[1, 2, 3, 4].map((i) => (
                <SkeletonCard key={i} />
              ))}
            </View>
          ) : (
            <EmptyState title={emptyTitle} icon="💳" />
          )
        }
        ListFooterComponent={
          loadingMore ? (
            <View style={styles.footerLoader}>
              <ActivityIndicator color={Colors.blue} />
            </View>
          ) : null
        }
        // Skip load-more while the first page is empty/loading to avoid double fetches.
        onEndReached={
          !isLoading && recentTxns.length > 0 && hasMore
            ? handleLoadMore
            : undefined
        }
        onEndReachedThreshold={0.4}
        contentContainerStyle={styles.list}
        ItemSeparatorComponent={TransactionDivider}
        showsVerticalScrollIndicator={false}
      />
    </LiquidBackground>
  );
}

const styles = StyleSheet.create({
  list: { paddingBottom: 32 },
  balanceCard: { marginHorizontal: Spacing[4] },
  promptCard: {
    marginHorizontal: Spacing[4],
    marginBottom: Spacing[3],
    padding: Spacing[4],
  },
  promptTitle: {
    fontSize: FontSize.lg,
    fontWeight: "700",
    color: Colors.white,
    marginBottom: 6,
  },
  promptText: {
    fontSize: FontSize.sm,
    color: Colors.text.secondary,
    lineHeight: 20,
  },
  errorCard: {
    marginHorizontal: Spacing[4],
    marginBottom: Spacing[3],
    padding: Spacing[3],
  },
  errorText: { color: Colors.dangerLight, fontSize: FontSize.sm },
  txnRow: {
    flexDirection: "row",
    alignItems: "center",
    paddingHorizontal: Spacing[4],
    paddingVertical: 12,
  },
  txnIcon: {
    width: 36,
    height: 36,
    borderRadius: 18,
    alignItems: "center",
    justifyContent: "center",
    marginRight: 12,
  },
  txnIconCr: { backgroundColor: "rgba(34,197,94,0.18)" },
  txnIconDr: { backgroundColor: "rgba(239,68,68,0.18)" },
  txnIconPending: { backgroundColor: "rgba(245,158,11,0.18)" },
  txnArrow: { fontSize: 16, color: Colors.white, fontWeight: "700" },
  txnInfo: { flex: 1, minWidth: 0, marginRight: 10 },
  txnDesc: {
    fontSize: FontSize.sm,
    fontWeight: "600",
    color: Colors.white,
  },
  txnVehicle: {
    fontSize: FontSize.xs,
    color: Colors.text.secondary,
    marginTop: 2,
  },
  txnDate: {
    fontSize: FontSize.xs,
    color: Colors.text.muted,
    marginTop: 4,
  },
  // flexShrink: 0 keeps amount/status out of the middle column on narrow phones.
  txnRight: {
    flexShrink: 0,
    alignItems: "flex-end",
    maxWidth: "46%",
  },
  txnAmount: { fontSize: FontSize.sm, fontWeight: "700" },
  txnStatusPill: { marginTop: 4, maxWidth: "100%" },
  txnAmtCr: { color: Colors.success },
  txnAmtDr: { color: Colors.dangerLight },
  txnAmtPending: { color: Colors.warning },
  divider: {
    height: StyleSheet.hairlineWidth,
    backgroundColor: "rgba(255,255,255,0.08)",
    marginLeft: Spacing[4] + 36 + 12,
  },
  footerLoader: { paddingVertical: 16 },
  iconBtn: {
    width: 36,
    height: 36,
    borderRadius: Radius.md,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: "rgba(255,255,255,0.08)",
  },
  iconBtnActive: { backgroundColor: "rgba(59,130,246,0.25)" },
  exportMenu: {
    marginHorizontal: Spacing[4],
    marginBottom: Spacing[2],
    borderRadius: Radius.md,
    overflow: "hidden",
    backgroundColor: "rgba(15,23,42,0.92)",
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: "rgba(255,255,255,0.12)",
  },
  exportOption: {
    paddingHorizontal: Spacing[4],
    paddingVertical: 14,
  },
  exportOptionText: {
    color: Colors.white,
    fontSize: FontSize.sm,
    fontWeight: "600",
  },
});
