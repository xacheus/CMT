import { useEffect, useState } from "react";

export function connectionInfo() {
  if (typeof navigator === "undefined") return null;
  return navigator.connection || navigator.mozConnection || navigator.webkitConnection || null;
}

const OVERRIDE_KEY = "cmt:data-saver";
const OVERRIDE_EVENT = "cmt:data-saver-changed";

/** Manual data-saver choice: "on", "off", or null (follow the browser/network hints). */
export function getDataSaverOverride() {
  try {
    const value = localStorage.getItem(OVERRIDE_KEY);
    return value === "on" || value === "off" ? value : null;
  } catch {
    return null;
  }
}

export function setDataSaverOverride(value) {
  try {
    if (value) localStorage.setItem(OVERRIDE_KEY, value);
    else localStorage.removeItem(OVERRIDE_KEY);
  } catch { /* private mode: the choice simply will not persist */ }
  try { window.dispatchEvent(new Event(OVERRIDE_EVENT)); } catch { /* non-browser environment */ }
}

/**
 * Whether to use the low-data paths (no map tiles, OSRM instead of Google,
 * throttled GPS, no nearby-driver stream). A manual choice in the footer wins;
 * otherwise honour the browser's Data Saver and slow connections (2G/3G —
 * the latter still costs a lot per MB where CMT operates).
 */
export function isLowData() {
  const override = getDataSaverOverride();
  if (override) return override === "on";
  const connection = connectionInfo();
  return Boolean(connection?.saveData || ["slow-2g", "2g", "3g"].includes(connection?.effectiveType));
}

/** The effective data-saver state as a label: "on", "off", or "auto". */
export function dataSaverState() {
  return getDataSaverOverride() || "auto";
}

export function isOnline() {
  if (typeof navigator === "undefined" || typeof navigator.onLine !== "boolean") return true;
  return navigator.onLine;
}

/** Reactive connection state for cached/offline-first views. */
export function useOnline() {
  const [online, setOnline] = useState(isOnline);
  useEffect(() => {
    if (typeof window === "undefined") return undefined;
    const update = () => setOnline(isOnline());
    window.addEventListener("online", update);
    window.addEventListener("offline", update);
    return () => {
      window.removeEventListener("online", update);
      window.removeEventListener("offline", update);
    };
  }, []);
  return online;
}

export function watchConnection(callback) {
  const connection = connectionInfo();
  if (!connection?.addEventListener) return () => {};
  connection.addEventListener("change", callback);
  return () => connection.removeEventListener("change", callback);
}

/** Notify on connection changes, manual data-saver toggles, and other-tab toggles. */
export function watchDataSaver(callback) {
  const cleanups = [watchConnection(callback)];
  if (typeof window !== "undefined") {
    window.addEventListener(OVERRIDE_EVENT, callback);
    window.addEventListener("storage", callback);
    cleanups.push(
      () => window.removeEventListener(OVERRIDE_EVENT, callback),
      () => window.removeEventListener("storage", callback),
    );
  }
  return () => cleanups.forEach((cleanup) => cleanup && cleanup());
}

/** Reactive low-data state: updating the footer toggle or network type takes
 *  effect immediately in open screens, without waiting for a page remount. */
export function useLowData() {
  const [lowData, setLowData] = useState(isLowData);
  useEffect(() => watchDataSaver(() => setLowData(isLowData())), []);
  return lowData;
}
