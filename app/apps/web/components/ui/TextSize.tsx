"use client";
import { createContext, useCallback, useContext, useEffect, useMemo, useState } from "react";
import { TEXT_SIZE_ATTRIBUTE, TEXT_SIZE_STORAGE_KEY, textSizeCookie, type TextSize } from "@/lib/ui/textSize";

// The chosen text size for the screens inside the member shell. `initial` is what the server read from the cookie.
const Ctx = createContext<{ size: TextSize; setSize: (size: TextSize) => void }>({ size: "standard", setSize: apply });

function apply(size: TextSize) {
  if (size === "standard") document.documentElement.removeAttribute(TEXT_SIZE_ATTRIBUTE);
  else document.documentElement.setAttribute(TEXT_SIZE_ATTRIBUTE, size);
  try { document.cookie = textSizeCookie(size, window.location.protocol === "https:"); } catch { /* cookies are off: localStorage still holds it */ }
  try { window.localStorage.setItem(TEXT_SIZE_STORAGE_KEY, size); } catch { /* storage is off: the cookie still holds it */ }
}

export function TextSizeProvider({ initial = "standard", children }: { initial?: TextSize; children: React.ReactNode }) {
  const [size, setState] = useState<TextSize>(initial);
  // With no cookie the page may still have been sized from localStorage (TEXT_SIZE_INIT_SCRIPT). Show that choice.
  useEffect(() => {
    const shown = document.documentElement.getAttribute(TEXT_SIZE_ATTRIBUTE);
    if (shown === "large" || shown === "xl") setState(shown);
  }, []);
  const setSize = useCallback((next: TextSize) => { setState(next); apply(next); }, []);
  const value = useMemo(() => ({ size, setSize }), [size, setSize]);
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useTextSize() { return useContext(Ctx); }
