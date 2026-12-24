"use client";

import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { createClient } from "@/lib/supabase/browser";
import { ackNotificationsAction, listNotificationsAction } from "@/lib/staff/notification-actions";
import { describeNotification, type StaffNotification } from "@/lib/staff/notifications";

const SOUND_KEY = "c92.sound";
const stamp = new Intl.DateTimeFormat("en-GB", { timeStyle: "short", timeZone: "Africa/Blantyre" });

function readMuted(): boolean { try { return localStorage.getItem(SOUND_KEY) === "off"; } catch { return false; } }
let muteMemory: boolean | null = null; // used when storage is blocked
const muteListeners = new Set<() => void>();
function currentMuted(): boolean { return muteMemory ?? readMuted(); }
function writeMuted(m: boolean) {
  muteMemory = m;
  try { localStorage.setItem(SOUND_KEY, m ? "off" : "on"); } catch { /* private mode: keep it for this visit only */ }
  muteListeners.forEach((l) => l());
}
function subscribeMuted(l: () => void) { muteListeners.add(l); return () => { muteListeners.delete(l); }; }

/** Notification bell for the staff header: live updates, unread count, sound with a mute switch. */
export function NotificationBell({ role }: { role: string }) {
  const router = useRouter();
  const pathname = usePathname();
  const [items, setItems] = useState<StaffNotification[]>([]);
  const [unread, setUnread] = useState(0);
  const [open, setOpen] = useState(false);
  const muted = useSyncExternalStore(subscribeMuted, currentMuted, () => false);
  const [live, setLive] = useState(false);
  const [announce, setAnnounce] = useState("");
  const seen = useRef<Set<string> | null>(null);
  const audio = useRef<AudioContext | null>(null);
  const mutedRef = useRef(false);
  useEffect(() => { mutedRef.current = muted; }, [muted]);
  const panel = useRef<HTMLDivElement>(null);
  const refreshTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const liveRef = useRef(false);

  // Browsers only allow sound after the person has touched the page once.
  useEffect(() => {
    const unlock = () => {
      try {
        const Ctx = window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
        if (Ctx && !audio.current) audio.current = new Ctx();
        void audio.current?.resume();
      } catch { /* no audio available */ }
    };
    window.addEventListener("pointerdown", unlock, { once: true });
    window.addEventListener("keydown", unlock, { once: true });
    return () => { window.removeEventListener("pointerdown", unlock); window.removeEventListener("keydown", unlock); };
  }, []);

  const beep = useCallback(() => {
    const ctx = audio.current;
    if (mutedRef.current || !ctx || ctx.state !== "running") return;
    const t = ctx.currentTime;
    [[880, 0], [1175, 0.18]].forEach(([f, d]) => {
      const o = ctx.createOscillator(); const g = ctx.createGain();
      o.type = "sine"; o.frequency.value = f; o.connect(g); g.connect(ctx.destination);
      g.gain.setValueAtTime(0.0001, t + d); g.gain.exponentialRampToValueAtTime(0.25, t + d + 0.02); g.gain.exponentialRampToValueAtTime(0.0001, t + d + 0.16);
      o.start(t + d); o.stop(t + d + 0.18);
    });
  }, []);

  const load = useCallback(async () => {
    let r: Awaited<ReturnType<typeof listNotificationsAction>>;
    try { r = await listNotificationsAction(); } catch { setLive(false); return; }   // offline: keep what is on screen, try again soon
    if ("error" in r) return;
    const fresh = seen.current ? r.items.filter((n) => !n.acknowledged_at && !seen.current!.has(n.id)) : [];
    seen.current = new Set(r.items.map((n) => n.id));
    setItems(r.items); setUnread(r.unread);
    if (fresh.length) {
      beep();
      setAnnounce(fresh.length === 1 ? describeNotification(fresh[0], role).text : `${fresh.length} new notifications`);
      // The page behind the bell shows the same orders: re-read it straight away.
      if (refreshTimer.current) clearTimeout(refreshTimer.current);
      refreshTimer.current = setTimeout(() => router.refresh(), 400);
    }
  }, [beep, role, router]);

  // Live push from Supabase Realtime, with polling as the safety net.
  useEffect(() => {
    const first = setTimeout(() => { void load(); }, 0);
    let channel: ReturnType<ReturnType<typeof createClient>["channel"]> | null = null;
    let sb: ReturnType<typeof createClient> | null = null;
    let wake: ReturnType<typeof setTimeout> | null = null;
    const soon = () => { if (wake) clearTimeout(wake); wake = setTimeout(() => { void load(); }, 300); };
    const refreshSoon = () => { if (refreshTimer.current) clearTimeout(refreshTimer.current); refreshTimer.current = setTimeout(() => router.refresh(), 800); };
    try {
      sb = createClient();
      channel = sb.channel("staff-live")
        .on("postgres_changes", { event: "INSERT", schema: "public", table: "notifications" }, soon)
        .on("postgres_changes", { event: "*", schema: "public", table: "orders" }, refreshSoon)
        .on("postgres_changes", { event: "*", schema: "public", table: "order_items" }, refreshSoon)
        .on("postgres_changes", { event: "*", schema: "public", table: "delivery_assignments" }, refreshSoon)
        .subscribe((status) => {
          const ok = status === "SUBSCRIBED";
          setLive(ok);
          liveRef.current = ok;
          // Anything that arrived while the connection was down is fetched the moment it is back (first connect included).
          if (ok) void load();
        });
    } catch { /* realtime unavailable: polling still works */ }
    // Safety net that never depends on the websocket: 15 s while the tab is in front, every 5 s if the live link is down,
    // and a slow 60 s beat for tabs left in the background (the browser may slow it further).
    let ticks = 0;
    const poll = setInterval(() => {
      ticks++;
      const visible = document.visibilityState === "visible";
      if (visible ? (!liveRef.current || ticks % 3 === 0) : ticks % 12 === 0) void load();
    }, 5000);
    const onVisible = () => { if (document.visibilityState === "visible") void load(); };
    document.addEventListener("visibilitychange", onVisible);
    window.addEventListener("online", onVisible);
    return () => {
      clearTimeout(first); clearInterval(poll); document.removeEventListener("visibilitychange", onVisible); window.removeEventListener("online", onVisible);
      if (wake) clearTimeout(wake); if (refreshTimer.current) clearTimeout(refreshTimer.current);
      if (channel && sb) void sb.removeChannel(channel);
    };
  }, [load, router]);

  // Unread count in the browser tab, for staff working in another tab.
  useEffect(() => {
    const base = document.title.replace(/^\(\d+\)\s*/, "");
    document.title = unread > 0 ? `(${unread}) ${base}` : base;
  }, [unread, pathname]);

  // Close with Escape or a click outside.
  useEffect(() => {
    if (!open) return;
    const key = (e: KeyboardEvent) => { if (e.key === "Escape") setOpen(false); };
    const click = (e: MouseEvent) => { if (panel.current && !panel.current.contains(e.target as Node)) setOpen(false); };
    document.addEventListener("keydown", key); document.addEventListener("mousedown", click);
    return () => { document.removeEventListener("keydown", key); document.removeEventListener("mousedown", click); };
  }, [open]);

  const markRead = async (ids?: string[]) => {
    const now = new Date().toISOString();
    setItems((cur) => cur.map((n) => (!ids || ids.includes(n.id) ? { ...n, acknowledged_at: n.acknowledged_at ?? now } : n)));
    setUnread((u) => (ids ? Math.max(0, u - ids.length) : 0));
    await ackNotificationsAction(ids);
    void load();
  };
  const toggleSound = () => { const m = !muted; mutedRef.current = m; writeMuted(m); if (!m) beep(); };

  return (
    <div className="relative" ref={panel}>
      <button type="button" onClick={() => setOpen((o) => !o)} aria-expanded={open} aria-controls="notif-panel" data-notif-button data-notif-live={live ? "true" : "false"}
        className="relative inline-flex h-9 items-center gap-2 rounded-lg border border-border bg-surface px-3 text-sm">
        <span aria-hidden="true">🔔</span>
        <span>Alerts</span>
        {unread > 0 && <span data-notif-count aria-label={`${unread} unread`} className="min-w-5 rounded-full bg-danger px-1.5 text-center text-xs font-semibold text-white">{unread > 99 ? "99+" : unread}</span>}
      </button>
      <div role="status" aria-live="polite" className="sr-only" data-notif-announce>{announce}</div>
      {open && (
        <div id="notif-panel" role="region" aria-label="Notifications" className="absolute right-0 z-50 mt-2 w-[min(92vw,24rem)] rounded-lg border border-border bg-surface p-3 shadow-lg">
          <div className="mb-2 flex items-center justify-between gap-2">
            <h2 className="text-base font-semibold">Notifications</h2>
            <div className="flex gap-2">
              <button type="button" onClick={toggleSound} aria-pressed={!muted} className="rounded-lg border border-border px-2 py-1 text-xs" data-notif-sound>{muted ? "Sound off" : "Sound on"}</button>
              <button type="button" onClick={() => void markRead()} disabled={unread === 0} className="rounded-lg border border-border px-2 py-1 text-xs disabled:opacity-50" data-notif-all>Mark all read</button>
            </div>
          </div>
          <p className="mb-2 text-xs text-muted-foreground">{live ? "Live" : "Checking every 15 seconds"}</p>
          <ul className="flex max-h-96 flex-col divide-y divide-border overflow-y-auto">
            {items.map((n) => {
              const d = describeNotification(n, role);
              return (
                <li key={n.id} data-notif={n.kind} data-unread={n.acknowledged_at ? "false" : "true"} className="py-2">
                  <Link href={d.href} onClick={() => { setOpen(false); if (!n.acknowledged_at) void markRead([n.id]); }} className={`block text-sm ${n.acknowledged_at ? "text-muted-foreground" : "font-medium"}`}>
                    {d.text}
                    <span className="block text-xs font-normal text-muted-foreground">{stamp.format(new Date(n.created_at))}</span>
                  </Link>
                </li>
              );
            })}
            {items.length === 0 && <li className="py-2 text-sm text-muted-foreground">Nothing new.</li>}
          </ul>
        </div>
      )}
    </div>
  );
}
