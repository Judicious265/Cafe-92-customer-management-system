export type FormState = {
  error?: string;
  message?: string;
  fieldErrors?: Record<string, string>;
  /** Recovery flow: show the code-entry step. */
  step?: "code";
  /** Non-secret values to carry between steps (never contains PINs or passwords). */
  values?: Record<string, string>;
};

export type PublicCustomer = {
  id: string;
  customer_code: string;
  nickname: string;
  preferred_name: string | null;
  phone: string;
  phone_verified: boolean;
};

export const PUBLIC_CUSTOMER_COLUMNS = "id, customer_code, nickname, preferred_name, phone, phone_verified";
