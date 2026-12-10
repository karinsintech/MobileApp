/**
 * Wallet menu — balance card plus a single Recent Transaction feed.
 * Merges Payment Gateway (recharge) + wallet ledger, dedupes shared txnRef,
 * and lists success-only rows. Both APIs page at 10 and append on scroll.
 */

import React, { useState, useCallback, useEffect, useMemo, useRef } from "react";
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
  mergeRecentWalletTransactions,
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

/**
 * Recent Transaction is success-only.
 * Recharge must be SUCCESS/COMPLETED; wallet ledger keeps settled rows and
 * drops explicit failures (many ledger rows have no txnStatus).
 */
function isSuccessfulTxn(item: WalletTransaction): boolean {
  const variant = statusPillVariant(item.status);
  if (item.source === "recharge") return variant === "success";
  return variant !== "danger" && variant !== "warning";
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

  const [walletTxns, setWalletTxns] = useState<WalletTransaction[]>([]);
  const [rechargeTxns, setRechargeTxns] = useState<WalletTransaction[]>([]);
  const [walletPage, setWalletPage] = useState(1);
  const [rechargePage, setRechargePage] = useState(1);
  const [walletHasMore, setWalletHasMore] = useState(true);
  const [rechargeHasMore, setRechargeHasMore] = useState(true);
  const [txnsLoading, setTxnsLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [showExportMenu, setShowExportMenu] = useState(false);
  const [exporting, setExporting] = useState(false);

  // FlatList can fire onEndReached twice before React state flips — guard with a ref.
  const loadingMoreRef = useRef(false);
  const walletCountRef = useRef(0);
  const rechargeCountRef = useRef(0);

  useEffect(() => {
    walletCountRef.current = walletTxns.length;
  }, [walletTxns.length]);

  useEffect(() => {
    rechargeCountRef.current = rechargeTxns.length;
  }, [rechargeTxns.length]);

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

  /** Wallet ledger page — success filter applied when merging into the feed. */
  const fetchWalletPage = useCallback(
    async (page: number, mode: FetchMode) => {
      const { data } = await walletApi.getTransactions({
        pageNo: page,
        pageSize: PAGE_SIZE,
        ...scopeParams(),
      });
      const rows = (data.rows ?? []).map(mapWalletTransactionRow);
      const total = data.count ?? 0;

      setWalletTxns((prev) => (mode === "append" ? [...prev, ...rows] : rows));
      setWalletPage(page);
      const nextLength =
        mode === "append" ? walletCountRef.current + rows.length : rows.length;
      // Prefer API count when present; otherwise stop once a short page arrives.
      setWalletHasMore(
        total > 0 ? nextLength < total : rows.length >= PAGE_SIZE,
      );
    },
    [scopeParams],
  );

  /**
   * Recharge feed — success-only. Because failures are dropped client-side,
   * keep walking API pages until we collect a usable batch or the feed ends.
   */
  const fetchRechargePage = useCallback(
    async (startPage: number, mode: FetchMode) => {
      let sourcePage = startPage;
      let accumulated: WalletTransaction[] = [];
      let exhausted = false;
      // First open: fill ~one screen of successes. Load-more: at least one more row.
      const targetCount = mode === "append" ? 1 : PAGE_SIZE;

      while (true) {
        const { data } = await walletApi.getRecharges({
          pageNo: sourcePage,
          pageSize: PAGE_SIZE,
          ...scopeParams(),
        });
        const rawRows = data.rows ?? [];
        const total = data.count ?? 0;
        const successRows = rawRows
          .map(mapRechargeTransactionRow)
          .filter(isSuccessfulTxn);

        accumulated = [...accumulated, ...successRows];
        exhausted =
          rawRows.length === 0 ||
          rawRows.length < PAGE_SIZE ||
          (total > 0 && sourcePage * PAGE_SIZE >= total);

        if (exhausted || accumulated.length >= targetCount) break;
        sourcePage += 1;
      }

      setRechargeTxns((prev) =>
        mode === "append" ? [...prev, ...accumulated] : accumulated,
      );
      setRechargePage(sourcePage);
      setRechargeHasMore(!exhausted);
    },
    [scopeParams],
  );

  /** Initial / pull-to-refresh — reset both feeds from page 1. */
  const fetchBothFirstPages = useCallback(
    async (mode: Exclude<FetchMode, "append"> = "replace") => {
      if (needsCustomerScope && !customerId) return;
      beginFetch(mode);

      try {
        await Promise.all([
          fetchWalletPage(1, mode),
          fetchRechargePage(1, mode),
        ]);
      } catch {
        setWalletTxns([]);
        setRechargeTxns([]);
        setWalletHasMore(false);
        setRechargeHasMore(false);
        setWalletPage(1);
        setRechargePage(1);
      } finally {
        endFetch();
      }
    },
    [customerId, fetchRechargePage, fetchWalletPage, needsCustomerScope],
  );

  useEffect(() => {
    fetchBothFirstPages("replace");
  }, [fetchBothFirstPages]);

  const handleRefresh = useCallback(async () => {
    // fetchBothFirstPages("refresh") owns the list refreshing flag via begin/endFetch.
    await Promise.all([refetchWallet(true), fetchBothFirstPages("refresh")]);
  }, [refetchWallet, fetchBothFirstPages]);

  /** Append the next page from every feed that still has data. */
  const handleLoadMore = useCallback(async () => {
    if (txnsLoading || refreshing || loadingMoreRef.current) return;
    if (!walletHasMore && !rechargeHasMore) return;

    beginFetch("append");
    try {
      const tasks: Promise<void>[] = [];
      if (walletHasMore) {
        tasks.push(fetchWalletPage(walletPage + 1, "append"));
      }
      if (rechargeHasMore) {
        tasks.push(fetchRechargePage(rechargePage + 1, "append"));
      }
      await Promise.all(tasks);
    } catch {
      /* keep existing rows; user can retry by scrolling again */
    } finally {
      endFetch();
    }
  }, [
    fetchRechargePage,
    fetchWalletPage,
    rechargeHasMore,
    rechargePage,
    refreshing,
    txnsLoading,
    walletHasMore,
    walletPage,
  ]);

  /**
   * Excel downloads for both source APIs — list is merged, so expose both files.
   */
  const handleExportExcel = useCallback(
    async (source: "wallet" | "recharge") => {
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

      const scoped = scopeParams();
      const excelMime =
        "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";

      try {
        if (source === "recharge") {
          // Align export with the success-only Recent Transaction filter.
          const response = await walletApi.exportRechargesExcel({
            ...scoped,
            yapStatus: "SUCCESS",
          });
          const filename = "Payment_Gateway_transactions.xlsx";
          const location = await downloadBinaryFile(
            response.data,
            filename,
            excelMime,
          );
          notifyBinaryFileExportResult(filename, location);
          return;
        }

        const response = await walletApi.exportTransactionsExcel(scoped);
        const filename = "Wallet_transactions.xlsx";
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
    },
    [customerId, exporting, needsCustomerScope, scopeParams],
  );

  const recentTxns = useMemo(
    () =>
      mergeRecentWalletTransactions(
        walletTxns.filter(isSuccessfulTxn),
        rechargeTxns.filter(isSuccessfulTxn),
      ),
    [walletTxns, rechargeTxns],
  );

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
  const hasMore = walletHasMore || rechargeHasMore;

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
            onPress={() => handleExportExcel("wallet")}
          >
            <Text style={styles.exportOptionText}>Export Wallet Excel</Text>
          </TouchableOpacity>
          <TouchableOpacity
            style={styles.exportOption}
            onPress={() => handleExportExcel("recharge")}
          >
            <Text style={styles.exportOptionText}>
              Export Payment Gateway Excel
            </Text>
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
  footerLoader: {
    paddingVertical: Spacing[4],
    alignItems: "center",
  },
  iconBtn: {
    width: 34,
    height: 34,
    borderRadius: 8,
    backgroundColor: Colors.glass.bg,
    borderWidth: 1,
    borderColor: Colors.glass.border,
    alignItems: "center",
    justifyContent: "center",
  },
  iconBtnActive: {
    backgroundColor: Colors.infoBg,
    borderColor: Colors.infoBorder,
  },
  exportMenu: {
    marginHorizontal: Spacing[4],
    marginBottom: Spacing[2],
    backgroundColor: Colors.bg.d2,
    borderWidth: 1,
    borderColor: Colors.glass.border,
    borderRadius: Radius.md,
    overflow: "hidden",
  },
  exportOption: {
    paddingHorizontal: Spacing[3],
    paddingVertical: 12,
  },
  exportOptionText: {
    fontSize: FontSize.sm,
    fontWeight: "700",
    color: Colors.infoLight,
  },

  txnRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    paddingHorizontal: Spacing[4],
    paddingVertical: 12,
  },
  txnIcon: {
    width: 38,
    height: 38,
    borderRadius: 10,
    alignItems: "center",
    justifyContent: "center",
    flexShrink: 0,
  },
  txnIconCr: {
    backgroundColor: Colors.successBg,
    borderWidth: 1,
    borderColor: Colors.successBorder,
  },
  txnIconDr: {
    backgroundColor: Colors.dangerBg,
    borderWidth: 1,
    borderColor: Colors.dangerBorder,
  },
  txnIconPending: {
    backgroundColor: Colors.warningBg,
    borderWidth: 1,
    borderColor: Colors.warningBorder,
  },
  txnArrow: { fontSize: FontSize.xl, fontWeight: "700", color: Colors.white },
  txnInfo: { flex: 1, gap: 2 },
  txnDesc: { fontSize: FontSize.base, fontWeight: "600", color: Colors.white },
  txnVehicle: {
    fontSize: FontSize.sm,
    color: Colors.text.secondary,
    fontFamily: "monospace",
  },
  txnMetaRow: {
    flexDirection: "row",
    alignItems: "center",
    flexWrap: "wrap",
    gap: 6,
    marginTop: 2,
  },
  txnDate: { fontSize: FontSize.xs, color: Colors.text.subtle },
  txnAmount: { fontSize: FontSize.base, fontWeight: "700" },
  txnAmtCr: { color: Colors.successLight },
  txnAmtDr: { color: Colors.dangerLight },
  txnAmtPending: { color: Colors.warningLight },
  divider: {
    height: 1,
    backgroundColor: Colors.divider,
    marginHorizontal: Spacing[4],
  },
});
