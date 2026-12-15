/**
 * Two-tab switcher for the Wallet menu — Payment Gateway (recharge history)
 * vs Wallet Txn (ledger). Kept local to Wallet so Profile tabs stay independent.
 */

import React from 'react';
import { View, TouchableOpacity, Text, StyleSheet } from 'react-native';
import { Colors, FontSize, Radius, Spacing } from '../../../theme';

export type WalletMenuTabKey = 'paymentGateway' | 'walletTxn';

export interface WalletMenuTabItem {
  key: WalletMenuTabKey;
  label: string;
}

interface WalletMenuTabBarProps {
  tabs: WalletMenuTabItem[];
  activeKey: WalletMenuTabKey;
  onChange: (key: WalletMenuTabKey) => void;
}

export default function WalletMenuTabBar({
  tabs,
  activeKey,
  onChange,
}: WalletMenuTabBarProps) {
  return (
    <View style={styles.wrap} accessibilityRole="tablist">
      {tabs.map((tab) => {
        const active = tab.key === activeKey;
        return (
          <TouchableOpacity
            key={tab.key}
            style={[styles.tab, active && styles.tabActive]}
            onPress={() => onChange(tab.key)}
            activeOpacity={0.85}
            accessibilityRole="tab"
            accessibilityState={{ selected: active }}
            accessibilityLabel={tab.label}
          >
            <Text style={[styles.tabText, active && styles.tabTextActive]}>
              {tab.label}
            </Text>
          </TouchableOpacity>
        );
      })}
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: {
    flexDirection: 'row',
    gap: 8,
    marginHorizontal: Spacing[4],
    marginTop: Spacing[3],
    marginBottom: Spacing[2],
  },
  tab: {
    flex: 1,
    paddingVertical: 10,
    borderRadius: Radius.sm,
    borderWidth: 1,
    borderColor: Colors.glass.borderStrong,
    backgroundColor: Colors.glass.bgMedium,
    alignItems: 'center',
  },
  tabActive: {
    borderColor: Colors.blue,
    backgroundColor: 'rgba(59,130,246,0.22)',
  },
  tabText: {
    fontSize: FontSize.sm,
    fontWeight: '600',
    color: Colors.text.secondary,
  },
  tabTextActive: {
    color: Colors.white,
  },
});
