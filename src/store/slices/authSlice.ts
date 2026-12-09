/**
 * Auth slice — owns mobile session state and sign-in progress.
 * Access tokens are written to Keychain by the thunk; Redux keeps only display
 * and routing-safe user metadata needed by navigation and screens.
 */

import { createAsyncThunk, createSlice, PayloadAction } from '@reduxjs/toolkit';
import { authApi } from '../../services/api/authApi';
import { invalidateApiSession, markApiSessionActive, getApiErrorMessage } from '../../services/api/client';
import { SecureStorage, Cache } from '../../services/storage/SecureStorage';
import type { AuthUser, DashboardContext, LoginPayload, RefreshTokenResponse } from '../../types/auth';
import {
  isCustomerGroupAdmin,
  isMobileAppLoginBlocked,
  requiresAdminContextPicker,
} from '../../types/auth';
import { switchActiveCustomer } from '../../services/auth/customerSwitch';
import { ensureDeviceIdPersisted, resolveLogoutDeviceId } from '../../services/auth/deviceIdentity';
import {
  signInWithPinLogin,
  syncPinLoginPreference,
  enablePinLogin,
  rememberPinLoginMobile,
  clearPinLoginMobileMemory,
  disablePinLogin,
} from '../../services/auth/pinAuthService';
import {
  authenticateBiometricLogin,
  enableBiometricLoginAfterSignIn,
  isBiometricLoginEnabled,
  lockSessionForBiometricLogin,
  disableBiometricLogin,
} from '../../services/auth/biometricLoginService';
import { getCachedOrFreshGeoCoords, getClientGeoCoords } from '../../utils/getClientGeoCoords';

/** Same wording as a bad-credentials failure so restricted roles are not tipped off. */
const MOBILE_LOGIN_BLOCKED_MESSAGE = 'Username and password is invalid';

/**
 * Exact web wording — LoginScreen matches on this string to swap the generic
 * error for the "Verify now" prompt, so do not reword it in only one place.
 */
export const ACCOUNT_NOT_VERIFIED_MESSAGE = 'Your account is not verified.';

type SessionUser = Omit<AuthUser, 'accessToken'>;

interface SignInResult {
  user: SessionUser;
  /** False for biometric unlock — user already saw the splash on the original login. */
  showPostLoginSplash?: boolean;
}

interface AuthState {
  isAuthenticated: boolean;
  isLoading: boolean;
  // Gates the UI until the cold-start session restore resolves, preventing a
  // flash of the login screen for users who are actually still logged in.
  isBootstrapping: boolean;
  // Emotional splash plays once after sign-in, before the main app shell.
  showPostLoginSplash: boolean;
  error: string | null;
  user: SessionUser | null;
  dashboardContext: DashboardContext | null;
}

const initialState: AuthState = {
  isAuthenticated: false,
  isLoading: false,
  isBootstrapping: true,
  showPostLoginSplash: false,
  error: null,
  user: null,
  dashboardContext: null,
};

function buildSessionUser(data: {
  userId: number;
  roleId: number;
  roleKey: SessionUser['roleKey'];
  mobileVerified: boolean;
  customerName: string;
  defaultCustomerId: number | null;
  eligibleForCommissionReport?: boolean;
}): SessionUser {
  return {
    userId: data.userId,
    roleId: data.roleId,
    roleKey: data.roleKey,
    mobileVerified: data.mobileVerified,
    customerName: data.customerName,
    defaultCustomerId: data.defaultCustomerId,
    // Strict true only — same as web AuthContext Boolean()/?? false gate.
    eligibleForCommissionReport: data.eligibleForCommissionReport === true,
  };
}

/** Re-apply strict eligibility without waiting for a full sign-in. */
function normalizeSessionUser(user: SessionUser): SessionUser {
  return {
    ...user,
    eligibleForCommissionReport: user.eligibleForCommissionReport === true,
  };
}

function persistNormalizedSessionUser(user: SessionUser): SessionUser {
  const next = normalizeSessionUser(user);
  SecureStorage.setSessionUser(next);
  return next;
}

async function persistSession(
  accessToken: string,
  sessionUser: SessionUser,
  mobileNumber?: string,
): Promise<void> {
  await SecureStorage.setAccessToken(accessToken);
  SecureStorage.setSessionUser(sessionUser);
  SecureStorage.setSessionRestorable(true);
  if (mobileNumber) {
    SecureStorage.setLastLoginMobile(mobileNumber);
  }
  markApiSessionActive();
  try {
    await ensureDeviceIdPersisted();
  } catch {
    // Best-effort — logout still resolves hardware id at sign-out time.
  }
  // Fresh password/PIN login must never touch biometry Keychain or inherit a
  // stale idle lock — unlock is only for post-login idle, not sign-in itself.
  try {
    const { clearSessionLeftAt } = await import('../../services/session/sessionPrivacy');
    clearSessionLeftAt();
  } catch {
    // ignore
  }
  SecureStorage.setBiometricSessionLocked(false);
}

export const signIn = createAsyncThunk<
  SignInResult,
  LoginPayload,
  { rejectValue: string }
>('auth/signIn', async (payload, { rejectWithValue }) => {
  try {
    invalidateApiSession();
    await SecureStorage.prepareForSignIn();

    // Location is mandatory — API rejects sign-in without lat/lng
    const geo = await getClientGeoCoords(12_000);
    if (!geo) {
      return rejectWithValue(
        'Location is required to sign in. Please allow location access and turn on Location services.',
      );
    }
    const { data } = await authApi.signIn({
      ...payload,
      ...geo,
    });

    if (!data?.accessToken) {
      return rejectWithValue('Sign-in succeeded but no access token was returned.');
    }

    // Block staff roles from the mobile app — treat as invalid credentials.
    if (isMobileAppLoginBlocked(data.roleKey)) {
      await SecureStorage.prepareForSignIn();
      invalidateApiSession();
      return rejectWithValue(MOBILE_LOGIN_BLOCKED_MESSAGE);
    }

    // Web parity: an account whose mobile has not passed OTP KYC must not get a
    // session. Checked after the role gate so blocked roles learn nothing, and
    // before persistSession so no token or restorable flag is left on the device.
    if (!data.mobileVerified) {
      await SecureStorage.prepareForSignIn();
      invalidateApiSession();
      return rejectWithValue(ACCOUNT_NOT_VERIFIED_MESSAGE);
    }

    const sessionUser = buildSessionUser(data);

    try {
      await persistSession(data.accessToken, sessionUser, payload.username.trim());
    } catch (persistError: unknown) {
      try {
        await SecureStorage.prepareForSignIn();
      } catch {
        // ignore
      }
      invalidateApiSession();
      return rejectWithValue(
        getApiErrorMessage(persistError, 'Could not save session on this device. Try again.'),
      );
    }

    // Seed process memory so "Sign in with PIN" can open a PIN-only popup later.
    rememberPinLoginMobile(payload.username.trim());

    // PIN preference sync is off the critical path — do not delay Sign In success.
    void syncPinLoginPreference(payload.username.trim()).catch(() => {});
    // Offer Fingerprint / Face ID on next Login when the device has biometrics.
    void enableBiometricLoginAfterSignIn().catch(() => {});

    return { user: sessionUser };
  } catch (error: unknown) {
    // Cleanup must never swallow the real sign-in error (Keychain throws on Appetize).
    try {
      await SecureStorage.prepareForSignIn();
    } catch {
      // ignore
    }
    invalidateApiSession();
    return rejectWithValue(getApiErrorMessage(error, 'Unable to sign in. Please try again.'));
  }
});

export const signInWithPin = createAsyncThunk<
  SignInResult,
  { mobileNumber: string; pin: string },
  { rejectValue: string }
>('auth/signInWithPin', async ({ mobileNumber, pin }, { rejectWithValue }) => {
  try {
    invalidateApiSession();
    await SecureStorage.prepareForSignIn();

    const result = await signInWithPinLogin(mobileNumber.trim(), pin);
    if (result.status === 'error' || !result.sessionData) {
      return rejectWithValue(result.status === 'error' ? result.message : 'PIN sign-in failed.');
    }

    // Same staff-role gate as password login — do not persist a mobile session.
    if (isMobileAppLoginBlocked(result.sessionData.roleKey)) {
      await SecureStorage.prepareForSignIn();
      invalidateApiSession();
      return rejectWithValue(MOBILE_LOGIN_BLOCKED_MESSAGE);
    }

    const sessionUser = buildSessionUser(result.sessionData);
    const resolvedMobile = mobileNumber.trim();

    await persistSession(
      result.sessionData.accessToken,
      sessionUser,
      resolvedMobile,
    );
    enablePinLogin(resolvedMobile);
    void enableBiometricLoginAfterSignIn().catch(() => {});

    return { user: sessionUser };
  } catch (error: unknown) {
    try {
      await SecureStorage.prepareForSignIn();
    } catch {
      // ignore
    }
    invalidateApiSession();
    return rejectWithValue(getApiErrorMessage(error, 'PIN sign-in failed.'));
  }
});

/**
 * Soft logouts never call /auth/mobile/logout (that would kill the session Face ID
 * needs), so logout_* would never reach Login Sessions. Stamp here BEFORE the token
 * is locked/cleared. Always call the API — coords are best-effort; logout_time is not.
 */
async function recordSoftLogoutLocation(reason: 'idle' | 'manual'): Promise<void> {
  try {
    // Prefer warm/MMKV cache so resume-after-idle is not dropped on a cold GPS lock.
    const geo = await getCachedOrFreshGeoCoords(4_000);
    const deviceId = await resolveLogoutDeviceId();
    // Soft-lock may already hide the JWT from axios — peek so audit still authenticates.
    const token =
      (await SecureStorage.getAccessToken()) ||
      (await SecureStorage.peekAccessTokenIgnoringBiometricLock());
    if (!token) return;

    await authApi.softLogoutAudit(
      {
        deviceId,
        reason,
        ...(geo
          ? { latitude: geo.latitude, longitude: geo.longitude }
          : {}),
      },
      { headers: { Authorization: `Bearer ${token}` } },
    );
  } catch {
    // Soft-logout audit is best-effort — local lock must still proceed.
  }
}

/**
 * Fingerprint / Face ID login — no mobile number.
 * Unlocks the soft-locked Keychain session after OS biometrics succeed.
 */
export const signInWithBiometric = createAsyncThunk<
  SignInResult,
  void,
  { rejectValue: string }
>('auth/signInWithBiometric', async (_, { rejectWithValue }) => {
  try {
    const authResult = await authenticateBiometricLogin();
    if (authResult.status === 'error') {
      return rejectWithValue(authResult.message);
    }

    const token = await SecureStorage.getAccessToken();
    const user = SecureStorage.getSessionUser<SessionUser>();
    if (!token || !user) {
      SecureStorage.setBiometricSessionLocked(true);
      return rejectWithValue(
        'Saved session expired. Sign in with password or PIN.',
      );
    }

    if (isMobileAppLoginBlocked(user.roleKey)) {
      disableBiometricLogin();
      await SecureStorage.prepareForSignIn();
      invalidateApiSession();
      return rejectWithValue(MOBILE_LOGIN_BLOCKED_MESSAGE);
    }

    SecureStorage.setSessionRestorable(true);
    markApiSessionActive();

    // Fresh location for this unlock — same mandatory-location rule as password / PIN.
    const geo = await getClientGeoCoords(8_000);
    if (!geo) {
      SecureStorage.setBiometricSessionLocked(true);
      SecureStorage.clearMemoryAccessToken();
      invalidateApiSession();
      return rejectWithValue(
        'Location is required to sign in. Please allow location access and turn on Location services.',
      );
    }
    // Best-effort: a failed audit call must not block an otherwise valid unlock.
    try {
      const deviceId = await resolveLogoutDeviceId();
      await authApi.biometricLoginAudit({ deviceId, ...geo });
    } catch {
      // ignore
    }

    // Same instant eligibility coerce as cold restore — no password re-entry needed.
    return { user: persistNormalizedSessionUser(user), showPostLoginSplash: false };
  } catch (error: unknown) {
    SecureStorage.setBiometricSessionLocked(true);
    SecureStorage.clearMemoryAccessToken();
    invalidateApiSession();
    return rejectWithValue(
      getApiErrorMessage(error, 'Biometric sign-in failed. Try password or PIN.'),
    );
  }
});

// Rehydrate auth on app launch — only when the user explicitly signed in and did
// not log out (can_restore_session gate). Token or user alone is never enough.
export const restoreSession = createAsyncThunk<
  { user: SessionUser } | null
>(
  'auth/restoreSession',
  async () => {
    const user = SecureStorage.getSessionUser<SessionUser>();
    const canRestore = SecureStorage.isSessionRestorable();

    // Soft-locked / biometric quick-login: keep Keychain session but do not auto-enter.
    // Login offers password, PIN, and Fingerprint (when hardware is available).
    if (
      canRestore
      && (SecureStorage.isBiometricSessionLocked() || isBiometricLoginEnabled())
    ) {
      const peek = await SecureStorage.peekAccessTokenIgnoringBiometricLock();
      if (peek && user) {
        if (isMobileAppLoginBlocked(user.roleKey)) {
          SecureStorage.setSessionRestorable(false);
          await SecureStorage.removeAccessToken();
          SecureStorage.clearSessionUser();
          disableBiometricLogin();
          invalidateApiSession();
          return null;
        }
        // Cold start after idle never mounts SessionPrivacyGate as authenticated,
        // so stamp Login Sessions logout here before soft-lock hides the Bearer.
        try {
          const {
            hasSessionIdleTimedOut,
            clearSessionLeftAt,
          } = await import('../../services/session/sessionPrivacy');
          if (hasSessionIdleTimedOut()) {
            await recordSoftLogoutLocation('idle');
            clearSessionLeftAt();
          }
        } catch {
          // ignore — soft-lock must still proceed
        }
        lockSessionForBiometricLogin();
        invalidateApiSession();
        return null;
      }
    }

    const token = await SecureStorage.getAccessToken();

    if (!canRestore) {
      if (token) await SecureStorage.removeAccessToken();
      if (user) SecureStorage.clearSessionUser();
      invalidateApiSession();
      return null;
    }

    if (!token || !user) {
      SecureStorage.setSessionRestorable(false);
      if (token) await SecureStorage.removeAccessToken();
      SecureStorage.clearSessionUser();
      invalidateApiSession();
      return null;
    }

    // Drop restored staff sessions — mobile login is customer-only.
    if (isMobileAppLoginBlocked(user.roleKey)) {
      SecureStorage.setSessionRestorable(false);
      await SecureStorage.removeAccessToken();
      SecureStorage.clearSessionUser();
      invalidateApiSession();
      return null;
    }

    markApiSessionActive();
    // Re-warm GPS into memory/MMKV so exports after cold restore still stamp Location
    void import('../../utils/getClientGeoCoords').then(({ warmClientGeoCoords }) => {
      warmClientGeoCoords();
    });
    // Do not enroll/rewrite the unlock gate on cold restore — that was prompting
    // fingerprint on every open. Gate setup stays on sign-in / SessionPrivacyGate.
    // Instant eligibility coerce — no re-login required after the gate tightened.
    return { user: persistNormalizedSessionUser(user) };
  },
);

/**
 * Refresh Incentive eligibility from the server when possible; always re-normalize
 * the local session so menu gates update without signing out.
 */
export const refreshCommissionEligibility = createAsyncThunk<
  SessionUser | null,
  void,
  { state: { auth: AuthState } }
>('auth/refreshCommissionEligibility', async (_, { getState }) => {
  const current = getState().auth.user;
  if (!current) return null;

  try {
    // Same session rebuild as web refresh — returns fresh eligibleForCommissionReport.
    const { data } = await authApi.refreshToken();
    if (data?.userId != null) {
      const merged = persistNormalizedSessionUser({
        ...current,
        userId: data.userId,
        roleId: data.roleId,
        roleKey: data.roleKey,
        mobileVerified: data.mobileVerified,
        customerName: data.customerName,
        defaultCustomerId: data.defaultCustomerId,
        eligibleForCommissionReport: data.eligibleForCommissionReport === true,
      });
      if (data.accessToken) {
        await SecureStorage.setAccessToken(data.accessToken);
      }
      return merged;
    }
  } catch {
    // Cookie refresh is flaky on RN — fall through to local normalize.
  }

  return persistNormalizedSessionUser(current);
});

// Rehydrate the last customer scope for multi-customer roles on cold start.
export const restoreDashboardContext = createAsyncThunk(
  'auth/restoreDashboardContext',
  async () => Cache.getJSON<DashboardContext>('dashboard_context'),
);

// Re-apply the cached customer on cold start using the web switch + refresh flow.
export const syncDefaultCustomerSession = createAsyncThunk<
  RefreshTokenResponse | null,
  void,
  { state: { auth: AuthState } }
>(
  'auth/syncDefaultCustomerSession',
  async (_, { getState }) => {
    const { dashboardContext, user } = getState().auth;

    // CUSTOMER_GROUP_ADMIN uses its own associated-customer switch flow after the
    // app shell loads. Forcing the admin-style refresh here can invalidate the
    // fresh login before that picker has chosen the correct scoped customer.
    if (!user?.roleKey || !requiresAdminContextPicker(user.roleKey)) {
      return null;
    }

    const customerId = dashboardContext?.customerId ?? user?.defaultCustomerId;
    if (customerId == null) return null;
    return switchActiveCustomer(customerId);
  },
);

export type SignOutOptions = {
  /** Also wipe PIN hash/hint so the next user sees a blank login (MM-07). */
  forgetDevice?: boolean;
};

/**
 * Idle timeout — soft-lock to Login without revoking the server session.
 * Does not change Profile Fingerprint / PIN toggles — Login respects those settings.
 */
export const signOutIdle = createAsyncThunk<void>(
  'auth/signOutIdle',
  async () => {
    const peek = await SecureStorage.peekAccessTokenIgnoringBiometricLock();
    const sessionUser = SecureStorage.getSessionUser<SessionUser>();

    if (peek && sessionUser) {
      // Await audit before lock/invalidate so axios still has a usable Bearer.
      await recordSoftLogoutLocation('idle');
      lockSessionForBiometricLogin();
      invalidateApiSession();
      try {
        const { clearSessionLeftAt } = await import('../../services/session/sessionPrivacy');
        clearSessionLeftAt();
      } catch {
        // ignore
      }
      return;
    }

    // No persisted session to soft-lock — fall through to a normal local clear.
    invalidateApiSession();
    await SecureStorage.clearAll({ forgetDevice: false });
    try {
      const { clearSessionLeftAt } = await import('../../services/session/sessionPrivacy');
      clearSessionLeftAt();
    } catch {
      // ignore
    }
  },
);

export const signOut = createAsyncThunk<void, SignOutOptions | undefined>(
  'auth/signOut',
  async (options) => {
    const forgetDevice = options?.forgetDevice === true;

    // Soft lock: Fingerprint can reopen without mobile/PIN. Skip server revoke so
    // the Keychain JWT stays valid. Forget This Device still does a full wipe.
    if (!forgetDevice && isBiometricLoginEnabled()) {
      const peek = await SecureStorage.peekAccessTokenIgnoringBiometricLock();
      const sessionUser = SecureStorage.getSessionUser<SessionUser>();
      if (peek && sessionUser) {
        await recordSoftLogoutLocation('manual');
        lockSessionForBiometricLogin();
        invalidateApiSession();
        return;
      }
    }

    if (forgetDevice) {
      disableBiometricLogin();
      // Drop PIN identity + in-memory mobile so the next user cannot PIN-login.
      disablePinLogin();
      clearPinLoginMobileMemory();
    }

    const deviceId = await resolveLogoutDeviceId();

    // Capture logout coords while Bearer is still valid — prefer login warm/MMKV
    // cache so a cold GPS lock during Sign Out does not drop logout_* audit fields.
    const geo = await getCachedOrFreshGeoCoords(12_000);

    // Bearer is still in Keychain until clearAll — server invalidates the session.
    try {
      await authApi.logout(
        deviceId,
        geo
          ? { latitude: geo.latitude, longitude: geo.longitude }
          : undefined,
      );
    } catch {
      /* server logout is best-effort — local sign-out must still complete */
    }

    try {
      await authApi.revokeDevice(deviceId);
    } catch {
      /* push may never have been registered for this handset */
    }

    invalidateApiSession();
    await SecureStorage.clearAll({ forgetDevice });
  },
);

const authSlice = createSlice({
  name: 'auth',
  initialState,
  reducers: {
    loginSuccess(state, action: PayloadAction<SessionUser>) {
      state.isAuthenticated = true;
      state.error = null;
      state.user = action.payload;
    },
    logout(state) {
      state.isAuthenticated = false;
      state.isLoading = false;
      state.showPostLoginSplash = false;
      state.error = null;
      state.user = null;
      state.dashboardContext = null;
    },
    dismissPostLoginSplash(state) {
      state.showPostLoginSplash = false;
    },
    setAuthenticated(state, action: PayloadAction<boolean>) {
      state.isAuthenticated = action.payload;
    },
    clearError(state) {
      state.error = null;
    },
    /** Instant local eligibility update (Reports focus / cold restore). */
    setEligibleForCommissionReport(state, action: PayloadAction<boolean>) {
      if (!state.user) return;
      state.user.eligibleForCommissionReport = action.payload === true;
    },
    setDashboardContext(state, action: PayloadAction<DashboardContext | null>) {
      const next = action.payload;
      const current = state.dashboardContext;
      // Ignore redundant writes — dispatching the same scope was recreating the
      // auth slice and retriggering dashboard effects in an infinite loop.
      if (
        current?.customerId === next?.customerId &&
        current?.scopeType === next?.scopeType &&
        current?.label === next?.label
      ) {
        return;
      }
      state.dashboardContext = next;
    },
    /** Apply /auth/refreshToken payload after a customer switch. */
    applyRefreshedSession(state, action: PayloadAction<RefreshTokenResponse>) {
      const session = action.payload;
      if (state.user) {
        state.user = {
          ...state.user,
          userId: session.userId,
          roleId: session.roleId,
          roleKey: session.roleKey,
          mobileVerified: session.mobileVerified,
          customerName: session.customerName,
          defaultCustomerId: session.defaultCustomerId,
          eligibleForCommissionReport: session.eligibleForCommissionReport === true,
        };
      }
      state.dashboardContext = {
        customerId: session.defaultCustomerId,
        scopeType: 'CUSTOMER',
        label: session.customerName,
      };
    },
  },
  extraReducers: (builder) => {
    const handleSignInFulfilled = (
      state: AuthState,
      action: PayloadAction<SignInResult>,
    ) => {
      state.isLoading = false;
      state.isAuthenticated = true;
      state.isBootstrapping = false;
      // Biometric unlock re-enters an existing session — skip the emotional splash.
      state.showPostLoginSplash = action.payload.showPostLoginSplash !== false;
      state.user = action.payload.user;
      if (
        isCustomerGroupAdmin(action.payload.user.roleKey) &&
        action.payload.user.defaultCustomerId != null
      ) {
        // Label is resolved from associated-customers — login customerName is the BDM account.
        state.dashboardContext = {
          customerId: action.payload.user.defaultCustomerId,
          scopeType: 'CUSTOMER',
          label: '',
        };
      }
    };

    builder
      .addCase(signIn.pending, (state) => {
        state.isLoading = true;
        state.error = null;
        state.showPostLoginSplash = false;
      })
      .addCase(signIn.fulfilled, handleSignInFulfilled)
      .addCase(signIn.rejected, (state, action) => {
        state.isLoading = false;
        state.isAuthenticated = false;
        state.showPostLoginSplash = false;
        state.error = action.payload ?? 'Unable to sign in. Please try again.';
      })
      .addCase(signInWithPin.pending, (state) => {
        state.isLoading = true;
        state.error = null;
        state.showPostLoginSplash = false;
      })
      .addCase(signInWithPin.fulfilled, handleSignInFulfilled)
      .addCase(signInWithPin.rejected, (state, action) => {
        state.isLoading = false;
        state.error = action.payload ?? 'PIN sign-in failed.';
      })
      .addCase(signInWithBiometric.pending, (state) => {
        state.isLoading = true;
        state.error = null;
        state.showPostLoginSplash = false;
      })
      .addCase(signInWithBiometric.fulfilled, (state, action) => {
        handleSignInFulfilled(state, action);
        // Soft lock clears Redux context but leaves MMKV — rehydrate for the same customer scope.
        const cachedContext = Cache.getJSON<DashboardContext>('dashboard_context');
        if (cachedContext) {
          state.dashboardContext = cachedContext;
        }
      })
      .addCase(signInWithBiometric.rejected, (state, action) => {
        state.isLoading = false;
        state.error = action.payload ?? 'Biometric sign-in failed.';
      })
      .addCase(signOut.fulfilled, (state) => {
        state.isAuthenticated = false;
        state.isLoading = false;
        state.isBootstrapping = false;
        state.showPostLoginSplash = false;
        state.error = null;
        state.user = null;
        state.dashboardContext = null;
      })
      // Even if revoke somehow rejects, local clearAll has run — treat the user
      // as fully signed out so the UI can never get stuck in the app shell.
      .addCase(signOut.rejected, (state) => {
        state.isAuthenticated = false;
        state.isLoading = false;
        state.isBootstrapping = false;
        state.showPostLoginSplash = false;
        state.error = null;
        state.user = null;
        state.dashboardContext = null;
      })
      .addCase(signOutIdle.fulfilled, (state) => {
        state.isAuthenticated = false;
        state.isLoading = false;
        state.isBootstrapping = false;
        state.showPostLoginSplash = false;
        state.error = null;
        state.user = null;
        state.dashboardContext = null;
      })
      .addCase(signOutIdle.rejected, (state) => {
        state.isAuthenticated = false;
        state.isLoading = false;
        state.isBootstrapping = false;
        state.showPostLoginSplash = false;
        state.error = null;
        state.user = null;
        state.dashboardContext = null;
      })
      .addCase(restoreSession.fulfilled, (state, action) => {
        if (action.payload) {
          state.isAuthenticated = true;
          state.user = action.payload.user;
        } else {
          state.isAuthenticated = false;
          state.user = null;
          state.dashboardContext = null;
        }
        state.isBootstrapping = false;
      })
      .addCase(restoreSession.rejected, (state) => {
        state.isBootstrapping = false;
      })
      .addCase(restoreDashboardContext.fulfilled, (state, action) => {
        if (action.payload) state.dashboardContext = action.payload;
      })
      .addCase(syncDefaultCustomerSession.fulfilled, (state, action) => {
        if (!action.payload) return;
        const session = action.payload;
        if (state.user) {
          state.user = {
            ...state.user,
            userId: session.userId,
            roleId: session.roleId,
            roleKey: session.roleKey,
            mobileVerified: session.mobileVerified,
            customerName: session.customerName,
            defaultCustomerId: session.defaultCustomerId,
            eligibleForCommissionReport: session.eligibleForCommissionReport === true,
          };
        }
        state.dashboardContext = {
          customerId: session.defaultCustomerId,
          scopeType: 'CUSTOMER',
          label: session.customerName,
        };
      })
      .addCase(refreshCommissionEligibility.fulfilled, (state, action) => {
        if (!action.payload) return;
        state.user = action.payload;
      });
  },
});

export const {
  loginSuccess,
  logout,
  dismissPostLoginSplash,
  clearError,
  setAuthenticated,
  setEligibleForCommissionReport,
  setDashboardContext,
  applyRefreshedSession,
} = authSlice.actions;
export default authSlice.reducer;
