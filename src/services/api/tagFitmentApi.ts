/**
 * Tag Fitment certificate API.
 * Calls the same POST /tag-fitment/generate used by the web portal and returns
 * the issued PDF as binary so the app can save or share it.
 */

import { apiClient } from './client';

/** Binary PDF POST must not force a JSON Accept header on some gateways. */
const BINARY_PDF_CONFIG = {
  responseType: 'arraybuffer' as const,
  timeout: 60_000,
  transformResponse: [(data: unknown) => data],
  headers: {
    Accept: 'application/pdf, application/json, */*',
  },
};

export const tagFitmentApi = {
  /**
   * Generates the fitment certificate for one plate / chassis identity.
   * Role scope is applied on the server from the signed-in session.
   */
  generateCertificate: (vehicleNo: string) =>
    apiClient.post<ArrayBuffer>(
      '/tag-fitment/generate',
      { vehicleNo },
      BINARY_PDF_CONFIG,
    ),
};
