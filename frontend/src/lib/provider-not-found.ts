/**
 * The one answer for an NPI the profile cannot show: removed on request, or
 * checked in every source and found nowhere. Both outcomes use this constant so
 * nothing in the body can tell them apart (docs/privacy.md).
 */
export const PROVIDER_NOT_FOUND_MESSAGE = 'No record of this NPI was found in the sources AINPI checks.';

export const PROVIDER_NOT_FOUND_BODY = {
  type: 'provider_profile',
  data: null,
  status: 'not_found',
  message: PROVIDER_NOT_FOUND_MESSAGE,
} as const;
