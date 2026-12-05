/**
 * Mobile verification (KYC) screen — reached from Login's "Verify now" prompt
 * when sign-in reports an unverified account. Mirrors the web /otp-verify flow:
 * confirm the registered number → send OTP → enter OTP → back to Login.
 *
 * Talks to the public /auth/sendOtp and /auth/otpVerify routes; no session exists
 * at this point because the sign-in thunk refuses to persist unverified accounts.
 */

import React, { useState, useRef, useEffect } from 'react';
import {
  View, Text, TextInput, TouchableOpacity, StyleSheet,
  KeyboardAvoidingView, Platform, ActivityIndicator, Alert,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { authApi } from '../../../services/api/authApi';
import { getApiErrorMessage } from '../../../services/api/client';
import { LiquidBackground, GlassCard } from '../../../components';
import { Colors, FontSize, Spacing, Radius } from '../../../theme';
import type { AuthScreenProps } from '../../../navigation/types';

type Props = AuthScreenProps<'OTPVerify'>;

// Backend verifyOtpSchema accepts exactly 4 digits — a longer code is rejected.
const OTP_LENGTH = 4;
// Matches the web resend lockout; the server also rate-limits sendOtp per mobile/IP.
const RESEND_SECONDS = 60;

export default function OTPScreen({ navigation, route }: Props) {
  const insets = useSafeAreaInsets();
  const { mobileNo } = route.params;

  // 'send' = confirm number and request OTP; 'verify' = enter the code.
  const [step, setStep] = useState<'send' | 'verify'>('send');
  const [otp, setOtp] = useState<string[]>(Array(OTP_LENGTH).fill(''));
  const [countdown, setCountdown] = useState(0);
  const [isLoading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const inputRefs = useRef<(TextInput | null)[]>([]);

  // Tick only while a resend lockout is active so an idle screen holds no timer.
  useEffect(() => {
    if (countdown <= 0) return undefined;
    const timer = setTimeout(() => setCountdown((c) => c - 1), 1000);
    return () => clearTimeout(timer);
  }, [countdown]);

  const handleSendOtp = async () => {
    if (!mobileNo) {
      setError('Mobile number is missing');
      return;
    }
    setLoading(true);
    setError('');
    try {
      await authApi.sendOTP(mobileNo);
      // Fresh code invalidates whatever was typed against the previous one.
      setOtp(Array(OTP_LENGTH).fill(''));
      setStep('verify');
      setCountdown(RESEND_SECONDS);
    } catch (err: unknown) {
      setError(getApiErrorMessage(err, 'Failed to send OTP. Please try again.'));
    } finally {
      setLoading(false);
    }
  };

  const handleChange = (text: string, index: number) => {
    const digits = text.replace(/\D/g, '');
    const nextOtp = [...otp];

    // SMS autofill / paste delivers the whole code in one box — spread it out.
    // Only a full-length value counts: a 2-char value is just typing over a
    // filled box, where the newest digit must win.
    if (digits.length === OTP_LENGTH) {
      setOtp(digits.split(''));
      inputRefs.current[OTP_LENGTH - 1]?.focus();
      return;
    }

    const digit = digits.slice(-1);
    nextOtp[index] = digit;
    setOtp(nextOtp);
    // Auto-advance on entry, step back on delete so the code can be edited quickly.
    if (digit && index < OTP_LENGTH - 1) inputRefs.current[index + 1]?.focus();
    if (!digit && index > 0) inputRefs.current[index - 1]?.focus();
  };

  const handleVerify = async () => {
    const code = otp.join('');
    if (code.length < OTP_LENGTH) {
      setError(`Enter all ${OTP_LENGTH} digits.`);
      return;
    }
    setLoading(true);
    setError('');
    try {
      await authApi.verifyOTP({ mobileNo, otp: code });
      // Verification does not sign the user in — send them back to authenticate
      // with their existing password, which now passes the mobileVerified gate.
      Alert.alert('Mobile verified', 'OTP verified successfully. Sign in to continue.');
      navigation.replace('Login');
    } catch (err: unknown) {
      setError(getApiErrorMessage(err, 'OTP verification failed. Please try again.'));
    } finally {
      setLoading(false);
    }
  };

  return (
    <LiquidBackground>
      <KeyboardAvoidingView behavior={Platform.OS === 'ios' ? 'padding' : 'height'} style={{ flex: 1 }}>
        <View style={[styles.container, { paddingTop: insets.top + 16, paddingBottom: insets.bottom + 24 }]}>
          <TouchableOpacity style={styles.backBtn} onPress={() => navigation.goBack()}>
            <Text style={styles.backArrow}>←</Text>
          </TouchableOpacity>

          <Text style={styles.title}>Verify Your{'\n'}Account</Text>
          <Text style={styles.subtitle}>
            Please verify your account to access the fleet dashboard.
          </Text>

          {step === 'send' ? (
            <>
              {/* Read-only on purpose: OTP must go to the number registered on the account. */}
              <Text style={styles.label}>Registered Mobile Number</Text>
              <View style={styles.readOnlyField}>
                <Text style={styles.readOnlyText}>+91 {mobileNo}</Text>
              </View>

              {error ? <Text style={styles.error}>{error}</Text> : null}

              <TouchableOpacity
                style={[styles.cta, isLoading && { opacity: 0.6 }]}
                onPress={handleSendOtp}
                disabled={isLoading}
              >
                {isLoading
                  ? <ActivityIndicator color={Colors.navy} />
                  : <Text style={styles.ctaText}>Send OTP →</Text>}
              </TouchableOpacity>
            </>
          ) : (
            <>
              <Text style={styles.label}>
                Enter the {OTP_LENGTH}-digit code sent to <Text style={styles.mobileNo}>+91 {mobileNo}</Text>
              </Text>

              {/* OTP boxes */}
              <View style={styles.otpRow}>
                {otp.map((digit, i) => (
                  <TextInput
                    key={i}
                    ref={(ref) => { inputRefs.current[i] = ref; }}
                    style={[styles.otpBox, digit ? styles.otpBoxFilled : null, i === otp.findIndex((d) => !d) && styles.otpBoxActive]}
                    value={digit}
                    onChangeText={(t) => handleChange(t, i)}
                    keyboardType="number-pad"
                    // Autofill may write the full code into one box; handleChange splits it.
                    maxLength={OTP_LENGTH}
                    textContentType="oneTimeCode"
                    autoFocus={i === 0}
                    selectTextOnFocus
                  />
                ))}
              </View>

              {error ? <Text style={styles.error}>{error}</Text> : null}

              {/* Timer / Resend */}
              <View style={styles.timerRow}>
                {countdown > 0 ? (
                  <Text style={styles.timer}>Resend OTP in <Text style={styles.timerBold}>{countdown}s</Text></Text>
                ) : (
                  <TouchableOpacity onPress={handleSendOtp} disabled={isLoading}>
                    <Text style={styles.resend}>Resend OTP</Text>
                  </TouchableOpacity>
                )}
              </View>

              <TouchableOpacity
                style={[styles.cta, isLoading && { opacity: 0.6 }]}
                onPress={handleVerify}
                disabled={isLoading}
              >
                {isLoading
                  ? <ActivityIndicator color={Colors.navy} />
                  : <Text style={styles.ctaText}>Verify OTP →</Text>}
              </TouchableOpacity>
            </>
          )}

          <GlassCard style={styles.noteCard} variant="info">
            <Text style={styles.noteText}>Never share this OTP with anyone, including Karins support.</Text>
          </GlassCard>
        </View>
      </KeyboardAvoidingView>
    </LiquidBackground>
  );
}

const styles = StyleSheet.create({
  container:    { flex: 1, paddingHorizontal: Spacing[5] },
  backBtn:      { width: 38, height: 38, backgroundColor: Colors.glass.bg, borderWidth: 1, borderColor: Colors.glass.border, borderRadius: 11, alignItems: 'center', justifyContent: 'center', marginBottom: Spacing[8] },
  backArrow:    { fontSize: 18, color: Colors.white },
  title:        { fontSize: FontSize['4xl'], fontWeight: '800', color: Colors.white, lineHeight: 38, marginBottom: Spacing[3] },
  subtitle:     { fontSize: FontSize.base, color: Colors.text.subtle, lineHeight: 22, marginBottom: Spacing[8] },
  label:        { fontSize: FontSize.base, color: Colors.text.subtle, lineHeight: 22, marginBottom: Spacing[3] },
  mobileNo:     { color: Colors.text.secondary, fontWeight: '600' },
  readOnlyField: { backgroundColor: Colors.glass.bg, borderWidth: 1.5, borderColor: Colors.glass.border, borderRadius: Radius.lg, padding: Spacing[4], marginBottom: Spacing[5], opacity: 0.8 },
  readOnlyText: { fontSize: FontSize.base, color: Colors.text.secondary, fontWeight: '600' },
  otpRow:       { flexDirection: 'row', gap: 10, marginBottom: Spacing[3] },
  otpBox:       { flex: 1, height: 56, backgroundColor: Colors.glass.bg, borderWidth: 1.5, borderColor: Colors.glass.border, borderRadius: Radius.lg, textAlign: 'center', fontSize: FontSize['3xl'], fontWeight: '700', color: Colors.white },
  otpBoxFilled: { borderColor: Colors.glass.borderStrong },
  otpBoxActive: { borderColor: 'rgba(0,113,197,0.6)', shadowColor: 'rgba(0,113,197,0.2)', shadowOffset: { width: 0, height: 0 }, shadowRadius: 8, shadowOpacity: 1 },
  error:        { color: Colors.dangerLight, fontSize: FontSize.sm, marginBottom: Spacing[2] },
  timerRow:     { alignItems: 'center', marginBottom: Spacing[8] },
  timer:        { fontSize: FontSize.base, color: Colors.text.subtle },
  timerBold:    { color: Colors.infoLight, fontWeight: '600' },
  resend:       { fontSize: FontSize.base, color: Colors.infoLight, fontWeight: '600' },
  cta:          { backgroundColor: Colors.yellow, borderRadius: Radius.lg, padding: Spacing[4], alignItems: 'center', marginBottom: Spacing[4] },
  ctaText:      { fontSize: FontSize.lg, fontWeight: '800', color: Colors.navy },
  noteCard:     { padding: 12 },
  noteText:     { fontSize: FontSize.sm, color: Colors.infoLight, lineHeight: 18 },
});
