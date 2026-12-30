/**
 * Service enquiry modal — submits product interest to /fleet-dashboard/service-enquiry.
 * Customers can select one or more catalogue services in a single enquiry.
 * Opening from a tile preselects that service; additional services remain selectable.
 */

import React, { useEffect, useRef, useState } from 'react';
import {
  Modal,
  View,
  Text,
  TextInput,
  TouchableOpacity,
  Pressable,
  StyleSheet,
  ActivityIndicator,
  Alert,
  ScrollView,
  KeyboardAvoidingView,
  Platform,
} from 'react-native';
import Svg, { Path } from 'react-native-svg';
import { dashboardApi } from '../../../services/api/dashboardApi';
import { Colors, FontSize, Spacing, Radius } from '../../../theme';
import { DASHBOARD_LIGHT_WHITE } from '../dashboardTypography';
import { SERVICE_REQUEST_OPTIONS } from '../constants/karinsServices';

const FLEET_SIZE_REPEAT_MS = 80;

const FLEET_SIZE_STEPS = [
  { step: 1, label: 'Increase fleet size', arrowPath: 'M6 1 L11 7 H1 Z' },
  { step: -1, label: 'Decrease fleet size', arrowPath: 'M6 7 L1 1 H11 Z' },
];

interface ServiceEnquiryModalProps {
  visible: boolean;
  onClose: () => void;
  fleetSize?: number;
  initialService?: string;
}

export default function ServiceEnquiryModal({
  visible,
  onClose,
  initialService,
}: ServiceEnquiryModalProps) {
  const [selectedServices, setSelectedServices] = useState<string[]>([]);
  const [contact, setContact] = useState('');
  const [fleetSizeValue, setFleetSizeValue] = useState('');
  const [note, setNote] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const fleetSizeRepeatRef = useRef<ReturnType<typeof setInterval> | null>(null);

  const stopFleetSizeRepeat = () => {
    if (fleetSizeRepeatRef.current) {
      clearInterval(fleetSizeRepeatRef.current);
      fleetSizeRepeatRef.current = null;
    }
  };

  // Closing the sheet mid-hold can skip onPressOut, so stop the repeat here as well.
  useEffect(() => stopFleetSizeRepeat, [visible]);

  // Mirrors the web number input: an empty field counts as 0 and the value never drops below 0.
  const stepFleetSize = (step: number) => {
    setFleetSizeValue((current) => String(Math.max(0, Number(current || 0) + step)));
  };

  useEffect(() => {
    if (!visible) {
      setContact('');
    }
    // The generic Request button starts empty so customers choose their own services.
    const preset = visible && initialService && SERVICE_REQUEST_OPTIONS.includes(initialService)
      ? [initialService]
      : [];
    setSelectedServices(preset);
    // Match the web form: fleet size starts blank and is sent only when the customer enters it.
    setFleetSizeValue('');
    setNote('');
  }, [visible, initialService]);

  const toggleService = (option: string) => {
    setSelectedServices((current) => (
      current.includes(option)
        ? current.filter((name) => name !== option)
        : [...current, option]
    ));
  };

  /** Validates the form and submits every selected service as one enquiry. */
  const handleSubmit = async () => {
    if (!selectedServices.length) {
      Alert.alert('No service selected', 'Select at least one service.');
      return;
    }

    const normalizedMobile = contact.replace(/\D/g, '').slice(-10);
    if (!/^[6-9]\d{9}$/.test(normalizedMobile)) {
      Alert.alert('Invalid mobile', 'Enter a valid 10-digit mobile number.');
      return;
    }

    setSubmitting(true);
    try {
      const { data } = await dashboardApi.submitServiceEnquiry({
        serviceNames: selectedServices,
        // Comma-joined fallback keeps the request valid on backends that only read serviceName.
        serviceName: selectedServices.join(', '),
        mobileNumber: normalizedMobile,
        fleetSize: fleetSizeValue ? Number(fleetSizeValue) : undefined,
        message: note.trim() || undefined,
      });

      if (!data?.enquiryId) {
        Alert.alert('Request failed', 'Request could not be saved. Please try again.');
        return;
      }

      Alert.alert(
        'Request submitted',
        'Our team will reach out shortly.',
        [{ text: 'OK', onPress: onClose }],
      );
    } catch {
      Alert.alert('Request failed', 'Failed to submit request. Please try again.');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Modal visible={visible} transparent animationType="slide" onRequestClose={onClose}>
      <KeyboardAvoidingView
        style={styles.overlay}
        behavior={Platform.OS === 'ios' ? 'padding' : undefined}
      >
        <View style={styles.sheet}>
          <View style={styles.head}>
            <Text style={styles.title}>Request a Service</Text>
            <TouchableOpacity onPress={onClose} accessibilityLabel="Close">
              <Text style={styles.close}>✕</Text>
            </TouchableOpacity>
          </View>

          {/* Let the fleet size arrows respond on the first tap while the keyboard is open. */}
          <ScrollView contentContainerStyle={styles.body} keyboardShouldPersistTaps="handled">
            <Text style={styles.label}>Select Services</Text>
            <View style={styles.chips}>
              {SERVICE_REQUEST_OPTIONS.map((option) => {
                const isSelected = selectedServices.includes(option);
                return (
                  <TouchableOpacity
                    key={option}
                    style={[styles.chip, isSelected && styles.chipActive]}
                    onPress={() => toggleService(option)}
                    accessibilityRole="checkbox"
                    accessibilityState={{ checked: isSelected }}
                  >
                    <Text style={[styles.chipText, isSelected && styles.chipTextActive]}>
                      {option}
                    </Text>
                  </TouchableOpacity>
                );
              })}
            </View>

            <Text style={styles.label}>Fleet Size</Text>
            <View style={[styles.input, styles.fleetSizeField]}>
              <TextInput
                style={styles.fleetSizeInput}
                value={fleetSizeValue}
                // Some Android number pads allow symbols, which the backend would reject.
                onChangeText={(text) => setFleetSizeValue(text.replace(/\D/g, ''))}
                keyboardType="number-pad"
                placeholder="e.g. 50"
                placeholderTextColor={DASHBOARD_LIGHT_WHITE}
              />
              <View>
                {FLEET_SIZE_STEPS.map(({ step, label, arrowPath }) => (
                  <Pressable
                    key={label}
                    style={[styles.stepButton, step > 0 ? styles.stepUpButton : styles.stepDownButton]}
                    accessibilityRole="button"
                    accessibilityLabel={label}
                    onPress={() => stepFleetSize(step)}
                    // Holding an arrow repeats the step so larger fleets are quicker to reach.
                    onLongPress={() => {
                      stopFleetSizeRepeat();
                      fleetSizeRepeatRef.current = setInterval(
                        () => stepFleetSize(step),
                        FLEET_SIZE_REPEAT_MS,
                      );
                    }}
                    onPressOut={stopFleetSizeRepeat}
                  >
                    <Svg width={14} height={10} viewBox="0 0 12 8">
                      <Path
                        d={arrowPath}
                        fill={DASHBOARD_LIGHT_WHITE}
                        stroke={DASHBOARD_LIGHT_WHITE}
                        strokeWidth={1.5}
                        strokeLinejoin="round"
                      />
                    </Svg>
                  </Pressable>
                ))}
              </View>
            </View>

            <Text style={styles.label}>Mobile number</Text>
            <TextInput
              style={styles.input}
              value={contact}
              onChangeText={setContact}
              keyboardType="phone-pad"
              placeholder="10-digit mobile"
              placeholderTextColor={DASHBOARD_LIGHT_WHITE}
              maxLength={10}
            />

            <Text style={styles.label}>Notes (optional)</Text>
            <TextInput
              style={[styles.input, styles.textArea]}
              value={note}
              onChangeText={setNote}
              multiline
              placeholder="Tell us what you need"
              placeholderTextColor={DASHBOARD_LIGHT_WHITE}
            />
          </ScrollView>

          <TouchableOpacity
            style={[styles.submitBtn, submitting && styles.submitBtnDisabled]}
            onPress={handleSubmit}
            disabled={submitting}
          >
            {submitting ? (
              <ActivityIndicator color={Colors.navy} />
            ) : (
              <Text style={styles.submitText}>Submit Request</Text>
            )}
          </TouchableOpacity>
        </View>
      </KeyboardAvoidingView>
    </Modal>
  );
}

const styles = StyleSheet.create({
  overlay: {
    flex: 1,
    backgroundColor: 'rgba(0,0,0,0.55)',
    justifyContent: 'flex-end',
  },
  sheet: {
    backgroundColor: '#0B1A33',
    borderTopLeftRadius: Radius.xl,
    borderTopRightRadius: Radius.xl,
    maxHeight: '88%',
    borderWidth: 1,
    borderColor: Colors.glass.border,
  },
  head: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    padding: Spacing[4],
    borderBottomWidth: 1,
    borderBottomColor: Colors.glass.border,
  },
  title: {
    fontSize: FontSize.lg,
    fontWeight: '700',
    color: Colors.white,
  },
  close: {
    fontSize: FontSize.xl,
    color: DASHBOARD_LIGHT_WHITE,
    paddingHorizontal: 4,
  },
  body: { padding: Spacing[4], gap: 8 },
  label: {
    fontSize: FontSize.sm,
    fontWeight: '600',
    color: DASHBOARD_LIGHT_WHITE,
    marginTop: 4,
  },
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginBottom: 4 },
  chip: {
    paddingHorizontal: 10,
    paddingVertical: 7,
    borderRadius: Radius.full,
    borderWidth: 1,
    borderColor: Colors.glass.border,
    backgroundColor: Colors.glass.bg,
  },
  chipActive: {
    backgroundColor: Colors.infoBg,
    borderColor: Colors.infoBorder,
  },
  chipText: {
    fontSize: FontSize.xs,
    color: DASHBOARD_LIGHT_WHITE,
    fontWeight: '600',
  },
  chipTextActive: {
    color: Colors.infoLight,
    fontWeight: '700',
  },
  input: {
    borderWidth: 1,
    borderColor: Colors.glass.border,
    backgroundColor: Colors.glass.bg,
    borderRadius: Radius.md,
    paddingHorizontal: 12,
    paddingVertical: 10,
    color: Colors.white,
    fontSize: FontSize.base,
  },
  fleetSizeField: {
    flexDirection: 'row',
    alignItems: 'stretch',
    minHeight: 48,
    paddingHorizontal: 0,
    paddingVertical: 0,
  },
  fleetSizeInput: {
    flex: 1,
    paddingHorizontal: 12,
    paddingVertical: 10,
    color: Colors.white,
    fontSize: FontSize.base,
  },
  // Each arrow takes half the field height to keep the touch target usable on mobile.
  stepButton: {
    flex: 1,
    width: 44,
    alignItems: 'center',
  },
  stepUpButton: { justifyContent: 'flex-end', paddingBottom: 2 },
  stepDownButton: { justifyContent: 'flex-start', paddingTop: 2 },
  textArea: {
    minHeight: 88,
    textAlignVertical: 'top',
  },
  submitBtn: {
    margin: Spacing[4],
    marginTop: 0,
    backgroundColor: Colors.yellow,
    borderRadius: Radius.md,
    paddingVertical: 14,
    alignItems: 'center',
  },
  submitBtnDisabled: { opacity: 0.7 },
  submitText: {
    fontSize: FontSize.base,
    fontWeight: '700',
    color: Colors.navy,
  },
});
