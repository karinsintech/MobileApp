/**
 * Wallet menu — balance card plus a single Recent Transaction feed.
 * List + Excel both use the mobile-only combined backend APIs (success filter,
 * txnRefNo↔yapTxnId dedupe). Web keeps separate wallet/recharge endpoints.
 */

import React, { useState, useCallback, useEffect, useRef } from "react";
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
import { walletApi } from "../../../services/api/walletApi";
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

/** First paint and each scroll page — keep requests small for mobile. */
const PAGE_SIZE = 10;

type FetchMode = "replace" | "append" | "refresh";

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

  useEffect(() => {
    txnCountRef.current = recentTxns.length;
  }, [recentTxns.length]);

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

  /** Combined Recent Transaction page — merge/dedupe already done on the backend. */
  const fetchRecentPage = useCallback(
    async (page: number, mode: FetchMode) => {
      const { data } = await walletApi.getCombinedRecentTransactions({
        pageNo: page,
        pageSize: PAGE_SIZE,
        ...scopeParams(),
      });
      const rows = (data.rows ?? []) as WalletTransaction[];
      const total = data.count ?? 0;

      setRecentTxns((prev) => (mode === "append" ? [...prev, ...rows] : rows));
      setPageNo(page);
      const nextLength =
        mode === "append" ? txnCountRef.current + rows.length : rows.length;
      setHasMore(total > 0 ? nextLength < total : rows.length >= PAGE_SIZE);
    },
    [scopeParams],
  );

  /** Initial / pull-to-refresh — reset the combined feed from page 1. */
  const fetchFirstPage = useCallback(
    async (mode: Exclude<FetchMode, "append"> = "replace") => {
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
        await fetchRecentPage(1, mode);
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
    fetchFirstPage("replace");
  }, [fetchFirstPage]);

  const handleRefresh = useCallback(async () => {
    // fetchFirstPage("refresh") owns the list refreshing flag via begin/endFetch.
    await Promise.all([refetchWallet(true), fetchFirstPage("refresh")]);
  }, [refetchWallet, fetchFirstPage]);

  const handleLoadMore = useCallback(async () => {
    if (txnsLoading || refreshing || loadingMoreRef.current) return;
    if (!hasMore) return;

    beginFetch("append");
    try {
      await fetchRecentPage(pageNo + 1, "append");
    } catch {
      /* keep existing rows; user can retry by scrolling again */
    } finally {
      endFetch();
    }
  }, [fetchRecentPage, hasMore, pageNo, refreshing, txnsLoading]);

  /**
   * Single combined Excel — same merge/dedupe/success rules as Recent Transaction.
   * Backend endpoint is mobile-only; web still uses separate wallet/recharge exports.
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

    try {
      const response = await walletApi.exportCombinedRecentTransactionsExcel(
        scopeParams(),
      );
      const filename = "Wallet_recent_transactions.xlsx";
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

  const renderTxn = ({ item }: { item: WalletTransaction }) => {
    const tone = amountTone(item);
    // Success-only feed — still gate the pill so blank wallet statuses stay clean.
    const showStatus = statusPillVariant(item.status) === "success";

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
          {item.vehicleNo ? (
            <Text style={styles.txnVehicle}>{item.vehicleNo}</Text>
          ) : null}
          <View style={styles.txnMetaRow}>
            <Text style={styles.txnDate}>
              {fmtDateTime(item.transactionDate)}
            </Text>
            {showStatus ? (
              <StatusPill
                label={String(item.status)}
                variant="success"
                small
              />
            ) : null}
          </View>
        </View>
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

      <Text style={styles.sectionTitle}>Recent Transaction</Text>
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
            accessibilityLabel="Download recent transaction data"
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
          `${t.source ?? "wallet"}-${t.referenceNo || t.transactionDate}-${t.id}-${i}`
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
            <EmptyState title="No recent transactions" icon="💳" />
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
  sectionTitle: {
    fontSize: FontSize.base,
    fontWeight: "700",
    color: Colors.white,
    marginHorizontal: Spacing[4],
    marginTop: Spacing[4],
    marginBottom: Spacing[2],
  },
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
  txnInfo: { flex: 1, minWidth: 0, marginRight: 8 },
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
  txnMetaRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    marginTop: 4,
  },
  txnDate: { fontSize: FontSize.xs, color: Colors.text.muted },
  txnAmount: { fontSize: FontSize.sm, fontWeight: "700" },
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
