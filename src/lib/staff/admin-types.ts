export type AdminFormState = { error?: string; ok?: boolean; message?: string };

export type FieldOption = { value: string; label: string };
export type Field = {
  name: string;
  label: string;
  type?: "image" | "text" | "number" | "textarea" | "select" | "checkbox" | "url" | "date" | "email" | "tel";
  options?: FieldOption[];
  defaultValue?: string | number | boolean | null;
  required?: boolean;
  help?: string;
  maxLength?: number;
  step?: string;
  wide?: boolean;
  /** For type "image": which kind of picture (decides size and crop). */
  imageKind?: "menu" | "banner";
  /** For banner pictures: the saved focal point (percent from left / top), shown as a picker. */
  focal?: { x: number | null; y: number | null };
};
