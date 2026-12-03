"use client";

import { useSyncExternalStore } from "react";
import { addLine, parseStoredCart, removeLine, setQuantity, type CartLine, type NewLine } from "./cart";

// The cart lives in this browser only (localStorage). It holds choices, not prices.
const STORAGE_KEY = "c92_cart_v1";
const EMPTY: CartLine[] = [];

let cache: { raw: string | null; lines: CartLine[] } = { raw: null, lines: EMPTY };
const listeners = new Set<() => void>();

function read(): CartLine[] {
  let raw: string | null = null;
  try {
    raw = window.localStorage.getItem(STORAGE_KEY);
  } catch {
    return cache.lines; // storage blocked: keep the in-memory copy
  }
  if (raw === cache.raw) return cache.lines; // stable identity so React does not re-render needlessly
  let lines = EMPTY;
  try {
    lines = raw ? parseStoredCart(JSON.parse(raw)) : EMPTY;
  } catch {
    lines = EMPTY;
  }
  cache = { raw, lines };
  return lines;
}

function write(lines: CartLine[]) {
  const raw = lines.length ? JSON.stringify(lines) : null;
  cache = { raw, lines: lines.length ? lines : EMPTY };
  try {
    if (raw) window.localStorage.setItem(STORAGE_KEY, raw);
    else window.localStorage.removeItem(STORAGE_KEY);
  } catch {
    /* storage unavailable: the cart still works for this page view */
  }
  listeners.forEach((l) => l());
}

function subscribe(cb: () => void) {
  listeners.add(cb);
  const onStorage = (e: StorageEvent) => {
    if (e.key === STORAGE_KEY || e.key === null) cb(); // other tab changed the cart
  };
  window.addEventListener("storage", onStorage);
  return () => {
    listeners.delete(cb);
    window.removeEventListener("storage", onStorage);
  };
}

export function useCart(): CartLine[] {
  return useSyncExternalStore(subscribe, read, () => EMPTY);
}

export const cartActions = {
  add: (line: NewLine) => write(addLine(read(), line)),
  setQuantity: (key: string, quantity: number) => write(setQuantity(read(), key, quantity)),
  remove: (key: string) => write(removeLine(read(), key)),
  clear: () => write(EMPTY),
};
