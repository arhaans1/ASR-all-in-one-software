/**
 * Where opening a client account goes: its Dashboard. Linking there directly saves the redirect hop through /s/<id>
 * (a whole server round trip before the Dashboard starts loading).
 */
export const accountHome = (subAccountId: string) => `/s/${subAccountId}/dashboard`;
