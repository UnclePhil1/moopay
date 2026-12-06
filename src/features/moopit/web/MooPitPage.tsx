import { Suspense, lazy, useCallback, useEffect, useRef, useState } from "react";
import HousePanel from "./components/HousePanel";
import type { HouseSnapshot } from "../server/house";
import type { PitCanvasHandle } from "./components/PitCanvas";
import AgentHud, { type Toast } from "./components/AgentHud";
import ConfirmHost from "./components/ConfirmHost";
import SpeechOverlay, { type ActiveCall } from "./components/SpeechOverlay";
import type { FloorEvent } from "../shared/personas";
import type { FloorPulse } from "../server/brain";
import type { PitSetupConfig } from "../shared/strategy";
import { enterHouse, leaveHouse, useVault } from "./lib/agentVault";
import { moopitApi } from "./lib/apiConfig";

// Pixi touches window/WebGL at init: client only.
const PitCanvas = lazy(() => import("./components/PitCanvas"));

type View = "house" | "mine";

/** The MooPay account's device token, kept by the chat page on this same origin. It never leaves this site. */
function authHeader(): Record<string, string> {
  try {
    const t = sessionStorage.getItem("moopay.device") || localStorage.getItem("moopay.device");
    return t ? { "x-moopay-device": t } : {};
  } catch { return {}; }
}

const SPEAK_MS = 4_300;

export default function MooPitPage() {
  const pitRef = useRef<PitCanvasHandle>(null);
  const [pulse, setPulse] = useState<FloorPulse | null>(null);
  const [active, setActive] = useState<ActiveCall | null>(null);
  const [current, setCurrent] = useState<FloorEvent | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [toasts, setToasts] = useState<Toast[]>([]);
  const [view, setViewState] = useState<View>("house");
  const [mine, setMine] = useState<{ signedIn: boolean; active: boolean }>({ signedIn: false, active: false });
  const [house, setHouse] = useState<HouseSnapshot | null>(null);
  const [panelOpen, setPanelOpen] = useState(true);
  const viewRef = useRef<View>("house");
  const lastId = useRef("");
  const timers = useRef<ReturnType<typeof setTimeout>[]>([]);

  const notify = useCallback((tone: Toast["tone"], text: string) => {
    const id = Date.now() + Math.random();
    setToasts((t) => [...t.slice(-3), { id, tone, text }]);
    setTimeout(() => setToasts((t) => t.filter((x) => x.id !== id)), 4500);
  }, []);

  /** Stage events as a debate: one speaker every SPEAK_MS. */
  const stage = useCallback((events: FloorEvent[], key: string) => {
    timers.current.forEach(clearTimeout);
    timers.current = [];
    pitRef.current?.dismissAll();
    const n = events.length;
    events.forEach((e, i) => {
      timers.current.push(
        setTimeout(() => {
          pitRef.current?.triggerAgentEvent(e, { lead: i === 0, holdMs: (n - i) * SPEAK_MS + 600 });
          setActive({ key: `${key}:${i}`, event: e });
          setCurrent(e);
        }, i * SPEAK_MS),
      );
    });
    timers.current.push(setTimeout(() => setActive(null), n * SPEAK_MS + 600));
  }, []);

  const play = useCallback((p: FloorPulse) => stage(p.events, p.id), [stage]);

  const setView = useCallback((v: View) => {
    viewRef.current = v;
    setViewState(v);
    lastId.current = "";
    setHouse(null);
    leaveHouse();
  }, []);

  /** House and My-agent views: a server agent does the trading; this page shows its floor and vault. */
  const pullServer = useCallback(async () => {
    const v = viewRef.current;
    try {
      const res = await fetch(v === "house" ? moopitApi("house") : moopitApi("me"), { cache: "no-store", headers: v === "mine" ? authHeader() : undefined });
      if (res.status === 503) { setError("The trading floor is switched off on this server."); return; }
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const body = (await res.json()) as HouseSnapshot & { signedIn?: boolean; active?: boolean; snapshot?: HouseSnapshot };
      if (viewRef.current !== v) return;
      let snap: HouseSnapshot | null;
      if (v === "mine") {
        setMine({ signedIn: !!body.signedIn, active: !!body.active });
        snap = body.snapshot ?? null;
        if (!snap) { setHouse(null); leaveHouse(); setError(null); return; }
      } else snap = body;
      setHouse(snap);
      enterHouse(snap);
      setError(null);
      const p = snap.lastPulse;
      if (p && p.id !== lastId.current) {
        lastId.current = p.id;
        setPulse(p);
        play(p);
      }
    } catch (err) {
      setError((err as Error).message);
    }
  }, [play]);

  /** Start, pause (auto-trade off), resume, refill, sell everything, or save the setup of the signed-in member's own agent. */
  const mineAction = useCallback(async (action: "start" | "pause" | "resume" | "reset" | "sellall" | "setup", body?: PitSetupConfig) => {
    try {
      const res = await fetch(moopitApi(`me/${action}`), { method: "POST", headers: { ...authHeader(), ...(body ? { "content-type": "application/json" } : {}) }, ...(body ? { body: JSON.stringify(body) } : {}) });
      const j = (await res.json()) as { error?: string };
      if (!res.ok) { notify("err", j.error ?? `HTTP ${res.status}`); return; }
      notify("ok", {
        start: "Your agent is running 24/7",
        pause: "AUTO-TRADE OFF: no new buys, open positions still managed",
        resume: "AUTO-TRADE ON",
        reset: "Vault refilled to 10 SOL",
        sellall: "Sold every open memecoin · AUTO-TRADE OFF",
        setup: "Setup saved · AUTO-TRADE ON",
      }[action]);
      await pullServer();
    } catch (e) { notify("err", (e as Error).message); }
  }, [notify, pullServer]);

  useEffect(() => {
    const first = setTimeout(pullServer, 300);
    const id = setInterval(pullServer, 5_000);
    return () => { clearTimeout(first); clearInterval(id); };
  }, [view, pullServer]);

  useEffect(() => () => timers.current.forEach(clearTimeout), []);

  const vault = useVault();
  const positionsCount = vault.positions.length;
  const paused = !!house?.state.paused;

  return (
    <main className="relative h-dvh w-full overflow-hidden">
      {/* middle zone: full-screen stage; HUD zones sit above it */}
      <Suspense fallback={null}>
        <PitCanvas ref={pitRef} className="fixed inset-0 z-10" />
      </Suspense>
      <AgentHud
        tape={pulse?.tape ?? []}
        pulse={pulse}
        error={error}
        drawerOpen={drawerOpen}
        onCloseDrawer={() => setDrawerOpen(false)}
        toasts={toasts}
        view={view}
        onView={setView}
        mine={view === "mine" ? { active: mine.active, paused, onAutoTrade: () => void mineAction(paused ? "resume" : "pause"), onSellAll: () => void mineAction("sellall") } : undefined}
        onSaveSetup={(cfg) => void mineAction("setup", cfg)}
        onReset={() => void mineAction("reset")}
      />
      <HousePanel
        snap={house}
        open={panelOpen}
        onToggle={() => setPanelOpen((o) => !o)}
        title={view === "mine" ? "YOUR AGENT 24/7" : "AUTOPILOT 24/7"}
        mine={view === "mine" ? { ...mine, paused, onAction: mineAction } : undefined}
      />
      <SpeechOverlay
        pitRef={pitRef}
        active={active}
        current={current}
        positionsCount={positionsCount}
        drawerOpen={drawerOpen}
        onToggleDrawer={() => setDrawerOpen((o) => !o)}
      />
      <ConfirmHost />
    </main>
  );
}
