/**
 * Shared iOS date spinner sheet — opaque dark overlay so underlying chips/buttons
 * do not show through while choosing a date. Matches toll custom-range styling
 * so Claims / reports / compliance filters look the same.
 */

import React from 'react';
import {
  Modal,
  View,
  Text,
  TouchableOpacity,
  StyleSheet,
  Pressable,
} from 'react-native';
import { Colors, FontSize, Spacing, Radius } from '../../theme';

export interface IosDatePickerSheetProps {
  visible: boolean;
  title: string;
  value: Date;
  /** Lazy-loaded @react-native-community/datetimepicker default export. */
  DatePickerComponent: React.ComponentType<any> | null;
  maximumDate?: Date;
  minimumDate?: Date;
  onChange: (date: Date) => void;
  onClose: () => void;
}

export function IosDatePickerSheet({
  visible,
  title,
  value,
  DatePickerComponent,
  maximumDate,
  minimumDate,
  onChange,
  onClose,
}: IosDatePickerSheetProps) {
  if (!visible) return null;

  return (
    <Modal visible transparent animationType="fade" onRequestClose={onClose}>
      {/* Solid navy scrim — translucent black still let Claims chips bleed through. */}
      <View style={styles.backdrop}>
        <Pressable style={StyleSheet.absoluteFill} onPress={onClose} accessibilityLabel="Dismiss date picker" />
        <View style={styles.sheet}>
          <Text style={styles.title}>{title}</Text>
          {DatePickerComponent ? (
            <DatePickerComponent
              value={value}
              mode="date"
              display="spinner"
              themeVariant="dark"
              maximumDate={maximumDate}
              minimumDate={minimumDate}
              onChange={(_: unknown, date?: Date) => {
                if (date) onChange(date);
              }}
              style={styles.picker}
            />
          ) : (
            <Text style={styles.loading}>Loading calendar…</Text>
          )}
          <TouchableOpacity style={styles.doneBtn} onPress={onClose} activeOpacity={0.85}>
            <Text style={styles.doneText}>Done</Text>
          </TouchableOpacity>
        </View>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  backdrop: {
    flex: 1,
    justifyContent: 'flex-end',
    // Match CustomerGroupAdminGate / toll sheet — blocks background UI completely.
    backgroundColor: 'rgba(0, 11, 31, 0.88)',
  },
  sheet: {
    backgroundColor: '#0B1A33',
    borderTopLeftRadius: Radius.xl,
    borderTopRightRadius: Radius.xl,
    paddingHorizontal: Spacing[4],
    paddingTop: Spacing[4],
    paddingBottom: Spacing[5],
    borderWidth: 1,
    borderColor: Colors.glass.border,
  },
  title: {
    fontSize: FontSize.base,
    fontWeight: '700',
    color: Colors.white,
    marginBottom: Spacing[2],
  },
  picker: {
    alignSelf: 'stretch',
  },
  loading: {
    fontSize: FontSize.sm,
    color: Colors.text.secondary,
    textAlign: 'center',
    paddingVertical: Spacing[4],
  },
  doneBtn: {
    marginTop: Spacing[2],
    backgroundColor: Colors.blue,
    borderRadius: Radius.md,
    paddingVertical: 12,
    alignItems: 'center',
  },
  doneText: {
    color: Colors.white,
    fontWeight: '700',
    fontSize: FontSize.base,
  },
});
