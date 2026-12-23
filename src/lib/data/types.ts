export type Banner = {
  id: string;
  title: string | null;
  description: string | null;
  image_url: string;
  cta_label: string | null;
  cta_url: string | null;
  sort_order: number;
  /** Part of the picture that must stay visible when it is cropped (percent from left / top). null = automatic. */
  focal_x: number | null;
  focal_y: number | null;
};

export type MenuCategory = {
  id: string;
  name: string;
  station: "kitchen" | "bar";
  is_alcoholic: boolean;
  sort_order: number;
};

export type Customisation = {
  id: string;
  menu_item_id: string;
  group_name: string;
  option_name: string;
  price_delta: number;
  allow_multiple: boolean;
};

export type MenuItem = {
  id: string;
  category_id: string;
  name: string;
  description: string | null;
  price: number;
  image_url: string | null;
  is_available: boolean;
  is_special: boolean;
  customisations: Customisation[];
};

export type Promotion = {
  id: string;
  name: string;
  description: string | null;
  discount_percent: number | null;
  discount_amount: number | null;
};

export type Testimonial = {
  id: string;
  rating: number | null;
  comment: string;
  testimonial_name: string;
};

export type RestaurantInfo = { name?: string; address?: string; city?: string; country?: string; tagline?: string };
export type ContactInfo = { phone?: string; whatsapp?: string; email?: string };
export type SocialLinks = { facebook?: string; instagram?: string; tiktok?: string; x?: string };
export type OperatingHours = Record<string, string>; // e.g. { "Mon-Fri": "07:00 - 23:00" }

export type SiteSettings = {
  theme: unknown;
  restaurantInfo: RestaurantInfo;
  contactInfo: ContactInfo;
  socialLinks: SocialLinks;
  operatingHours: OperatingHours;
  alcoholNotice: string;
};
