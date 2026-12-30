/**
 * Tag Fitment — enter a vehicle number and download the certificate PDF.
 * Mirrors web /fastag/tag-fitment: normalize the plate, POST /tag-fitment/generate,
 * then save/share fitment-certificate_<vehicleNo>.pdf.
 */

import React, { useState } from 'react';
import {
  View, Text, StyleSheet, TouchableOpacity, TextInput,
  ActivityIndicator, Alert, Keyboard, KeyboardAvoidingView, Platform, ScrollView,
} from 'react-native';
import { tagFitmentApi } from '../../../services/api/tagFitmentApi';
import { getApiErrorMessage } from '../../../services/api/client';
import { LiquidBackground, GlassCard, ScreenHeader } from '../../../components';
import { FileTextIcon } from '../../../components/icons';
import { Colors, FontSize, Spacing, Radius } from '../../../theme';
import {
  downloadBinaryFile,
  notifyBinaryFileExportResult,
} from '../../../utils/fileExport';

/** Strip spaces and force uppercase so the API lookup matches stored plate / chassis values. */
const normalizeVehicleNo = (value: string): string =>
  value.replace(/\s+/g, '').toUpperCase();

export default function TagFitmentScreen() {
  const [vehicleNo, setVehicleNo] = useState('');
  const [isGenerating, setIsGenerating] = useState(false);

  /**
   * Requests the certificate for the entered identity and hands the PDF to the
   * same Downloads / Share flow used by other mobile exports.
   */
  const handleGenerate = async () => {
    const normalizedVehicleNo = normalizeVehicleNo(vehicleNo);
    if (!normalizedVehicleNo) {
      Alert.alert(
        'Vehicle number required',
        'Please enter a vehicle number to generate the certificate.',
      );
      return;
    }

    Keyboard.dismiss();
    setIsGenerating(true);
    try {
      const response = await tagFitmentApi.generateCertificate(normalizedVehicleNo);
      // Filename follows the value the user submitted, same as the web download.
      const filename = `fitment-certificate_${normalizedVehicleNo}.pdf`;
      const location = await downloadBinaryFile(
        response.data,
        filename,
        'application/pdf',
      );
      notifyBinaryFileExportResult(filename, location);
    } catch (error) {
      Alert.alert(
        'Error',
        getApiErrorMessage(error, 'Unable to generate fitment certificate'),
      );
    } finally {
      setIsGenerating(false);
    }
  };

  const canGenerate = Boolean(normalizeVehicleNo(vehicleNo)) && !isGenerating;

  return (
    <LiquidBackground>
      <ScreenHeader
        title="Tag Fitment"
        subtitle="Download the fitment certificate"
        showBack
      />

      {/* Re-center the form above the keyboard. Android needs this too because edge-to-edge ignores adjustResize. */}
      <KeyboardAvoidingView behavior="padding" style={styles.keyboardAvoider}>
        {/* "handled" lets Generate fire on the first tap while the keyboard is open. */}
        <ScrollView
          contentContainerStyle={styles.centeredContent}
          keyboardShouldPersistTaps="handled"
          showsVerticalScrollIndicator={false}
        >
          <GlassCard style={styles.formCard} highlight={false}>
            <Text style={styles.label}>Enter Vehicle Number</Text>
            <TextInput
              style={styles.input}
              placeholder="ex: TN01AB1234"
              placeholderTextColor={Colors.input.placeholder}
              accessibilityLabel="Vehicle number"
              value={vehicleNo}
              onChangeText={(value) => setVehicleNo(normalizeVehicleNo(value))}
              autoCapitalize="characters"
              autoCorrect={false}
              autoComplete="off"
              returnKeyType="go"
              onSubmitEditing={handleGenerate}
              editable={!isGenerating}
            />

            <TouchableOpacity
              style={[styles.generateBtn, !canGenerate && styles.generateBtnDisabled]}
              onPress={handleGenerate}
              disabled={!canGenerate}
              activeOpacity={0.85}
              accessibilityRole="button"
              accessibilityLabel="Generate fitment certificate"
            >
              {isGenerating ? (
                <ActivityIndicator color={Colors.navy} />
              ) : (
                <Text style={styles.generateBtnText}>Generate</Text>
              )}
            </TouchableOpacity>
          </GlassCard>

          <View style={styles.helpSection}>
            <FileTextIcon size={56} color={Colors.text.secondary} />
            <Text style={styles.helpTitle}>Generate a fitment certificate</Text>
            <Text style={styles.helpSubtitle}>
              Enter a vehicle number, then tap Generate to download the PDF.
            </Text>
          </View>
        </ScrollView>
      </KeyboardAvoidingView>
    </LiquidBackground>
  );
}

const styles = StyleSheet.create({
  keyboardAvoider: { flex: 1 },
  // flexGrow (unlike flex: 1) still allows scrolling when the keyboard shrinks the viewport.
  centeredContent: {
    flexGrow: 1,
    justifyContent: 'center',
    paddingHorizontal: Spacing[4],
    paddingVertical: Spacing[6],
  },
  formCard: { gap: Spacing[3] },
  label: {
    fontSize: FontSize.base,
    color: Colors.text.primary,
    fontWeight: '700',
  },
  input: {
    minHeight: 52,
    paddingHorizontal: Spacing[4],
    paddingVertical: Spacing[3],
    borderWidth: 1,
    borderColor: Colors.glass.borderStrong,
    borderRadius: Radius.md,
    backgroundColor: Colors.bg.d1,
    fontSize: 16,
    fontWeight: '700',
    color: Colors.white,
    textAlignVertical: 'center',
    // iOS has no generic "monospace" face, and the theme's JetBrains Mono is not bundled on Android.
    fontFamily: Platform.OS === 'ios' ? 'Menlo' : 'monospace',
  },
  generateBtn: {
    backgroundColor: Colors.yellow,
    borderRadius: Radius.md,
    paddingVertical: Spacing[3],
    alignItems: 'center',
    minHeight: 52,
    justifyContent: 'center',
  },
  generateBtnDisabled: { opacity: 0.5 },
  generateBtnText: {
    fontSize: 16,
    fontWeight: '700',
    color: Colors.navy,
  },
  helpSection: {
    alignItems: 'center',
    marginTop: Spacing[10],
    paddingHorizontal: Spacing[6],
  },
  helpTitle: {
    marginTop: Spacing[4],
    fontSize: FontSize.lg,
    fontWeight: '700',
    color: Colors.text.primary,
    textAlign: 'center',
  },
  helpSubtitle: {
    marginTop: Spacing[3],
    // Cap the width so the hint wraps onto two balanced lines on wide screens.
    maxWidth: 300,
    fontSize: FontSize.base,
    lineHeight: 21,
    color: Colors.text.subtle,
    textAlign: 'center',
  },
});
