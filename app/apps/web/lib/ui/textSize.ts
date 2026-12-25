// The member's text size: Standard, Large or Extra large. Kept in a cookie (the server reads it for the control on
// My account) with localStorage as the fallback, and applied as data-text-size on <html> before the first paint.
// No database: it belongs to the device, and it works the same with no login.

export const TEXT_SIZE_COOKIE = "obt_text_size";
export const TEXT_SIZE_STORAGE_KEY = "obt_text_size";
export const TEXT_SIZE_ATTRIBUTE = "data-text-size";
export const TEXT_SIZES = ["standard", "large", "xl"] as const;
export type TextSize = (typeof TEXT_SIZES)[number];

export const TEXT_SIZE_OPTIONS: readonly { value: TextSize; label: string; description: string }[] = [
  { value: "standard", label: "Standard", description: "The usual size." },
  { value: "large", label: "Large", description: "A little bigger on every screen." },
  { value: "xl", label: "Extra large", description: "The biggest text and buttons." },
];

export function parseTextSize(v: string | null | undefined): TextSize {
  return (TEXT_SIZES as readonly string[]).includes(v ?? "") ? (v as TextSize) : "standard";
}

/** The value to assign to document.cookie. Kept for a year. */
export function textSizeCookie(size: TextSize, secure: boolean): string {
  return `${TEXT_SIZE_COOKIE}=${size}; Path=/; Max-Age=31536000; SameSite=Lax${secure ? "; Secure" : ""}`;
}

// Runs inline at the top of <body>, before anything is painted, so a page never shows at the wrong size first.
export const TEXT_SIZE_INIT_SCRIPT =
  '(function(){try{var m=document.cookie.match(/(?:^|; )obt_text_size=(standard|large|xl)/);var v=m?m[1]:null;if(!v){try{v=localStorage.getItem("obt_text_size")}catch(e){}}if(v==="large"||v==="xl"){document.documentElement.setAttribute("data-text-size",v)}}catch(e){}})();';
