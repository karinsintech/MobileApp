/**
 * Saves binary API export responses (Excel/PDF) for the user to keep or share.
 * Android writes into public Downloads via NativeFileDownload (MediaStore).
 * iOS has no public Downloads equivalent — open the system Share sheet from a
 * cache temp file so the user can Save to Files / Mail / etc. without a silent download.
 *
 * All Excel/PDF screens (toll, wallet, vehicles, reports) call downloadBinaryFile,
 * so iOS share timing/cleanup fixes here apply app-wide — including large
 * date-filtered exports that take longer than the default range.
 *
 * On RN 0.86 bridgeless, legacy NativeModules.FileDownload is not callable
 * ("undefined is not a function") — TurboModuleRegistry is required.
 *
 * RN axios may return ArrayBuffer, Uint8Array, number[], or a string
 * (binary or base64) for `responseType: 'arraybuffer'` — normalize all.
 */

/* eslint-disable no-bitwise */

import {
  Alert,
  InteractionManager,
  PermissionsAndroid,
  Platform,
} from 'react-native';
import RNFS from 'react-native-fs';
import Share from 'react-native-share';
import NativeFileDownload from '../../specs/NativeFileDownload';

const BASE64_CHARS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';

/** Leftover private-sandbox exports from older share-sheet builds (not public Downloads). */
const LEGACY_EXPORT_DIR = `${RNFS.DocumentDirectoryPath}/exports`;
const EXPORT_RETENTION_DAYS = 7;

/**
 * Give UIActivityViewController time after a long export fetch — presenting
 * immediately when axios resolves often fails on iOS (no sheet / silent error).
 */
const IOS_SHARE_PRESENT_DELAY_MS = 400;

/**
 * Share targets may still read the staged file after Share.open resolves.
 * Deleting in finally broke Save to Files for larger filtered exports.
 */
const IOS_SHARE_FILE_CLEANUP_MS = 60_000;

/**
 * Deletes aged files under the old app-private exports folder.
 * Current downloads go to MediaStore Downloads; this only cleans pre-migration leftovers.
 */
export async function purgeOldExports(): Promise<void> {
  if (!(await RNFS.exists(LEGACY_EXPORT_DIR))) {
    return;
  }

  const cutoff = Date.now() - EXPORT_RETENTION_DAYS * 24 * 60 * 60 * 1000;
  const files = await RNFS.readDir(LEGACY_EXPORT_DIR);

  await Promise.all(
    files
      .filter(file => file.isFile() && file.mtime)
      .filter(file => new Date(file.mtime!).getTime() < cutoff)
      .map(file => RNFS.unlink(file.path).catch(() => undefined)),
  );
}

/** Encode bytes without String.fromCharCode spread (avoids stack overflows on large exports). */
function bytesToBase64(bytes: Uint8Array): string {
  let result = '';
  const len = bytes.byteLength;
  for (let i = 0; i < len; i += 3) {
    const a = bytes[i];
    const b = i + 1 < len ? bytes[i + 1] : 0;
    const c = i + 2 < len ? bytes[i + 2] : 0;
    const bitmap = (a << 16) | (b << 8) | c;
    result += BASE64_CHARS.charAt((bitmap >> 18) & 63);
    result += BASE64_CHARS.charAt((bitmap >> 12) & 63);
    result += i + 1 < len ? BASE64_CHARS.charAt((bitmap >> 6) & 63) : '=';
    result += i + 2 < len ? BASE64_CHARS.charAt(bitmap & 63) : '=';
  }
  return result;
}

function binaryStringToBytes(value: string): Uint8Array {
  const out = new Uint8Array(value.length);
  for (let i = 0; i < value.length; i += 1) {
    out[i] = value.charCodeAt(i) & 0xff;
  }
  return out;
}

function looksLikeBase64(value: string): boolean {
  const trimmed = value.replace(/\s/g, '');
  if (trimmed.length < 8 || trimmed.length % 4 !== 0) return false;
  if (trimmed.startsWith('PK') || trimmed.startsWith('%PDF')) return false;
  return /^[A-Za-z0-9+/]+={0,2}$/.test(trimmed);
}

function looksLikeJsonError(preview: string): boolean {
  const trimmed = preview.trimStart();
  return trimmed.startsWith('{') || trimmed.startsWith('[');
}

function decodeJsonError(text: string, fallback: string): Error {
  try {
    const parsed = JSON.parse(text) as { message?: string; error?: string };
    return new Error(parsed.message || parsed.error || fallback);
  } catch {
    return new Error(text.slice(0, 200) || fallback);
  }
}

/** Coerce any axios binary payload into raw bytes. */
function toUint8Array(data: unknown): Uint8Array {
  if (data == null) {
    throw new Error('Export returned an empty file.');
  }

  if (typeof data === 'string') {
    if (!data.length) {
      throw new Error('Export returned an empty file.');
    }
    if (looksLikeJsonError(data)) {
      throw decodeJsonError(data, 'Export failed on the server.');
    }
    if (looksLikeBase64(data)) {
      const binary = globalThis.atob
        ? globalThis.atob(data.replace(/\s/g, ''))
        : null;
      if (binary) return binaryStringToBytes(binary);
    }
    return binaryStringToBytes(data);
  }

  if (data instanceof ArrayBuffer) {
    return new Uint8Array(data);
  }

  if (ArrayBuffer.isView(data)) {
    return new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
  }

  if (Array.isArray(data)) {
    return Uint8Array.from(data as number[]);
  }

  throw new Error('Export returned an unsupported file format.');
}

function toBase64(data: unknown): string {
  if (typeof data === 'string' && looksLikeBase64(data) && !looksLikeJsonError(data)) {
    return data.replace(/\s/g, '');
  }
  const bytes = toUint8Array(data);
  if (bytes.byteLength === 0) {
    throw new Error('Export returned an empty file.');
  }
  const previewLen = Math.min(bytes.byteLength, 64);
  let preview = '';
  for (let i = 0; i < previewLen; i += 1) {
    preview += String.fromCharCode(bytes[i]);
  }
  if (looksLikeJsonError(preview)) {
    const textLen = Math.min(bytes.byteLength, 4000);
    let text = '';
    for (let i = 0; i < textLen; i += 1) {
      text += String.fromCharCode(bytes[i]);
    }
    throw decodeJsonError(text, 'Export failed on the server.');
  }
  return bytesToBase64(bytes);
}

/** Vehicles.xlsx → Vehicles_1715689200123.xlsx so repeat exports never collide. */
function uniqueExportFilename(filename: string): string {
  const safeName = filename.replace(/[^\w.-]/g, '_');
  const stamp = Date.now();
  const dot = safeName.lastIndexOf('.');
  if (dot <= 0) return `${safeName}_${stamp}`;
  return `${safeName.slice(0, dot)}_${stamp}${safeName.slice(dot)}`;
}

async function writeFileOverwrite(path: string, base64: string): Promise<void> {
  try {
    if (await RNFS.exists(path)) {
      await RNFS.unlink(path);
    }
  } catch {
    // Continue — writeFile may still succeed even if unlink failed.
  }
  await RNFS.writeFile(path, base64, 'base64');
}

/** Wait until RN finishes transitions, then a short beat before native share. */
function waitForIosSharePresentation(): Promise<void> {
  return new Promise((resolve) => {
    InteractionManager.runAfterInteractions(() => {
      setTimeout(resolve, IOS_SHARE_PRESENT_DELAY_MS);
    });
  });
}

/** Best-effort delayed unlink — share extensions may still be reading the file. */
function scheduleIosShareFileCleanup(path: string): void {
  setTimeout(() => {
    RNFS.exists(path)
      .then((exists) => (exists ? RNFS.unlink(path) : undefined))
      .catch(() => undefined);
  }, IOS_SHARE_FILE_CLEANUP_MS);
}

/** Pre-Android 10 still needs WRITE_EXTERNAL_STORAGE for public Downloads. */
async function ensureLegacyWritePermission(): Promise<void> {
  if (Platform.OS !== 'android' || Platform.Version >= 29) return;

  const permission = PermissionsAndroid.PERMISSIONS.WRITE_EXTERNAL_STORAGE;
  const hasPermission = await PermissionsAndroid.check(permission);
  if (hasPermission) return;

  const result = await PermissionsAndroid.request(permission, {
    title: 'Storage permission',
    message: 'Allow KarinsFleet to save Excel/PDF files to Downloads.',
    buttonPositive: 'Allow',
    buttonNegative: 'Deny',
  });
  if (result !== PermissionsAndroid.RESULTS.GRANTED) {
    throw new Error('Storage permission is required to save the file.');
  }
}

/**
 * Android: persist to Downloads and return a path label for the success alert.
 * iOS: stage in Caches, present Share, return null (share UI is the confirmation).
 */
export async function downloadBinaryFile(
  data: unknown,
  filename: string,
  mimeType: string,
): Promise<string | null> {
  const base64 = toBase64(data);
  const safeName = uniqueExportFilename(filename);

  if (Platform.OS === 'android') {
    await ensureLegacyWritePermission();

    // TurboModule MediaStore path — real Downloads entry (RN 0.86 bridgeless).
    if (typeof NativeFileDownload?.saveToDownloads === 'function') {
      return NativeFileDownload.saveToDownloads(base64, safeName, mimeType);
    }

    // Fallback if the native module is missing from an old build.
    if (!RNFS.DownloadDirectoryPath) {
      throw new Error('Downloads folder is unavailable on this device.');
    }
    const downloadPath = `${RNFS.DownloadDirectoryPath}/${safeName}`;
    await writeFileOverwrite(downloadPath, base64);
    try {
      await RNFS.scanFile(downloadPath);
    } catch {
      // File may still appear after a short delay.
    }
    return `Downloads/${safeName}`;
  }

  // Cache-only staging — avoids leaving a permanent copy in app Documents.
  const path = `${RNFS.CachesDirectoryPath}/${safeName}`;
  await writeFileOverwrite(path, base64);

  // Long filtered-date exports resolve after heavy JS/network work; wait so the
  // root VC can present UIActivityViewController reliably on iOS.
  await waitForIosSharePresentation();

  try {
    // failOnCancel: user dismissing the sheet is not a failed export.
    await Share.open({
      url: path.startsWith('file://') ? path : `file://${path}`,
      type: mimeType,
      filename: safeName,
      failOnCancel: false,
    });
  } finally {
    // Do not unlink immediately — Save to Files / Mail still need the bytes.
    scheduleIosShareFileCleanup(path);
  }

  return null;
}

/**
 * Shows the Android "saved to Downloads" alert; no-op after iOS share.
 * Keeps every export screen from branching on Platform themselves.
 */
export function notifyBinaryFileExportResult(
  label: string,
  location: string | null,
): void {
  if (location == null) return;
  Alert.alert('Download complete', `${label} saved to ${location}.`);
}

/** Guess image MIME from the URL / filename so MediaStore indexes Downloads correctly. */
function guessImageMimeType(urlOrName: string): string {
  const pathPart = urlOrName.split('?')[0]?.toLowerCase() ?? '';
  if (pathPart.endsWith('.png')) return 'image/png';
  if (pathPart.endsWith('.gif')) return 'image/gif';
  if (pathPart.endsWith('.webp')) return 'image/webp';
  if (pathPart.endsWith('.bmp')) return 'image/bmp';
  return 'image/jpeg';
}

/**
 * Download a remote image into public Downloads (Android MediaStore) or Documents (iOS).
 * Avoids writing straight to DownloadDirectoryPath — that fails on Android 10+ scoped storage.
 */
export async function downloadRemoteUrlToDownloads(
  url: string,
  filename: string,
): Promise<string> {
  const safeName =
    filename.replace(/[^\w.-]/g, '_') ||
    `notification_${Date.now()}.jpg`;
  const mimeType = guessImageMimeType(filename || url);
  const tempPath = `${RNFS.CachesDirectoryPath}/${Date.now()}_${safeName}`;

  const result = await RNFS.downloadFile({
    fromUrl: url,
    toFile: tempPath,
  }).promise;

  if (result.statusCode && result.statusCode >= 400) {
    try {
      await RNFS.unlink(tempPath);
    } catch {
      // Temp cleanup is best-effort
    }
    throw new Error(`Download failed (${result.statusCode})`);
  }

  try {
    const base64 = await RNFS.readFile(tempPath, 'base64');
    if (!base64) {
      throw new Error('Downloaded image was empty.');
    }

    if (Platform.OS === 'android') {
      await ensureLegacyWritePermission();
      if (typeof NativeFileDownload?.saveToDownloads === 'function') {
        return NativeFileDownload.saveToDownloads(base64, safeName, mimeType);
      }
      if (!RNFS.DownloadDirectoryPath) {
        throw new Error('Downloads folder is unavailable on this device.');
      }
      const downloadPath = `${RNFS.DownloadDirectoryPath}/${safeName}`;
      await writeFileOverwrite(downloadPath, base64);
      try {
        await RNFS.scanFile(downloadPath);
      } catch {
        // File may still appear after a short delay.
      }
      return `Downloads/${safeName}`;
    }

    const path = `${RNFS.DocumentDirectoryPath}/${safeName}`;
    await writeFileOverwrite(path, base64);
    return `Files/${safeName}`;
  } finally {
    try {
      if (await RNFS.exists(tempPath)) {
        await RNFS.unlink(tempPath);
      }
    } catch {
      // Temp cleanup is best-effort
    }
  }
}
