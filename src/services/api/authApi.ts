import { apiClient } from './client';
import type {
  LoginPayload, LoginResponse, OTPPayload, RefreshResponse,
  RefreshTokenResponse, DeviceRegistration,
  PinSignInPayload, PinStatusResponse,
  ForgotPasswordPayload, ForgotPasswordResponse,
} from '../../types/auth';
import type {
  ServiceAccessResponse,
  ServiceUnlockRequestPayload,
  ServiceUnlockRequestResponse,
} from '../../types/serviceAccess';

export const authApi = {
  // Shared web auth route — no dedicated /auth/mobile/signIn exists on the
  // backend, so reuse /auth/signIn (extra device fields are simply ignored).
  // Access token comes from the response body, and the backend also sets the
  // refresh cookie used later by /auth/refreshToken after customer switching.
  signIn: (payload: LoginPayload) =>
    apiClient.post<LoginResponse>('/auth/signIn', payload, { withCredentials: true }),

  /** Refresh access token using HTTP-only cookie */
  refresh: () =>
    apiClient.post<RefreshResponse>('/auth/mobile/refresh', {}),

  /** Logout — Bearer invalidates session; deviceId revokes push; geo stamps logout coords. */
  logout: (
    deviceId: string,
    geo?: { latitude?: number; longitude?: number },
  ) =>
    apiClient.post('/auth/mobile/logout', {
      deviceId,
      ...(geo?.latitude != null && geo?.longitude != null
        ? { latitude: geo.latitude, longitude: geo.longitude }
        : {}),
    }),

  /** Send OTP to verify mobile number */
  sendOTP: (mobileNo: string) =>
    apiClient.get('/auth/sendOtp', { params: { mobileNo } }),

  /** Verify OTP */
  verifyOTP: (payload: OTPPayload) =>
    apiClient.put('/auth/otpVerify', payload),

  /**
   * Public password reset, shared with the web portal. Called three times against
   * the same route: mobile only → OTP_SENT, + submittedOtp → OTP_VERIFIED
   * (returns resetToken), + password + resetToken → PASSWORD_CHANGED.
   * No auth header (see PUBLIC_AUTH_PATHS).
   */
  forgotPassword: (payload: ForgotPasswordPayload) =>
    apiClient.put<ForgotPasswordResponse>('/user/forgot-password', payload),

  /** Change password (authenticated) */
  changePassword: (payload: { oldPassword: string; newPassword: string }) =>
    apiClient.put('/auth/changePassword', payload),

  /** Register device for push notifications */
  registerDevice: (payload: DeviceRegistration) =>
    apiClient.post('/auth/mobile/register-device', payload),

  /** Revoke device (on logout) */
  revokeDevice: (deviceId: string) =>
    apiClient.post('/auth/mobile/revoke-device', { deviceId }),

  /**
   * Refresh session after customer switch. The backend reads the HTTP-only
   * refresh cookie; request body is intentionally empty.
   */
  refreshToken: () =>
    apiClient.post<RefreshTokenResponse>('/auth/refreshToken', {}, { withCredentials: true }),

  /** Point the server at the chosen customer before calling refreshToken. */
  setDefaultCustomer: (selectedCustomerId: number) =>
    apiClient.put('/user/set-default-user-id', { selectedCustomerId }),

  /** Sign in with account PIN (mobile quick login). */
  pinSignIn: (payload: PinSignInPayload) =>
    apiClient.post<LoginResponse>('/auth/pin/signIn', payload, { withCredentials: true }),

  /**
   * Face ID / fingerprint unlock never hits the server (it only unlocks the saved
   * session on the phone), so the backend would never log a login location.
   * This records the unlock with fresh coords. NOTE: backend must expose this route
   * (or map it to the same login-session audit used by /auth/signIn).
   */
  biometricLoginAudit: (payload: {
    deviceId: string;
    latitude: number;
    longitude: number;
  }) => apiClient.post('/auth/mobile/biometric-login', payload),

  /**
   * Soft logout (idle timeout / Face ID lock) keeps the server session alive so the
   * user can unlock again, so /auth/mobile/logout is NOT called. This stamps
   * logout_time (coords optional) without revoking the session.
   * Optional axios config lets callers pass Bearer from a peeked token when the
   * biometric soft-lock already hides getAccessToken() from the interceptor.
   */
  softLogoutAudit: (
    payload: {
      deviceId: string;
      latitude?: number;
      longitude?: number;
      reason: 'idle' | 'manual';
    },
    config?: Parameters<typeof apiClient.post>[2],
  ) => apiClient.post('/auth/mobile/soft-logout', {
    deviceId: payload.deviceId,
    reason: payload.reason,
    ...(payload.latitude != null && payload.longitude != null
      ? { latitude: payload.latitude, longitude: payload.longitude }
      : {}),
  }, config),

  /** Check whether the account has a PIN configured. */
  pinStatus: (mobileNumber: string) =>
    apiClient.post<PinStatusResponse>('/auth/pin/status', { mobileNumber }),

  /**
   * Enrollment flags for Vahan / eChallan / Sarathi (etc.).
   * CUSTOMER uses personal mapping; CGA follows the selected default customer.
   */
  getServiceAccess: () =>
    apiClient.get<ServiceAccessResponse>('/auth/service-access'),

  /**
   * Contact-support unlock enquiry from a locked service page.
   * Does not require Fastag enrollment — authenticated portal user only.
   */
  submitServiceUnlockRequest: (payload: ServiceUnlockRequestPayload) =>
    apiClient.post<ServiceUnlockRequestResponse>(
      '/auth/service-unlock-request',
      payload,
    ),
};
