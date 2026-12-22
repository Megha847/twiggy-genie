"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState, type FormEvent } from "react";
import {
  applyVoiceTranscript,
  cleanTextForSpeech,
  friendlyVoiceError,
  getSpeechRecognitionCtor,
  isSpeechSynthesisSupported,
  SUPPORTED_VOICE_LANGS,
  type MinimalSpeechRecognition,
  type VoiceLang,
} from "@/lib/voice";
import SafeMarkdown from "./SafeMarkdown";

interface UserInfo {
  id: string;
  name: string;
  city: string;
  addressText: string;
  diet: string;
  allergens: string[];
  defaultBudget: number;
}

interface TraceItem {
  id: string;
  toolName: string;
  source: "mcp" | "cart_helper";
  args: Record<string, unknown>;
  ok: boolean;
  summary: string;
  errorCode?: string;
  durationMs: number;
}

interface ChatMessage {
  id: string;
  role: "user" | "assistant";
  content: string;
  traces?: TraceItem[];
  statusNote?: string;
}

interface CartState {
  restaurant: {
    id: string;
    name: string;
    cuisine: string;
    travelMinutes: number;
  } | null;
  items: Array<{
    dishId: string;
    dishName: string;
    quantity: number;
    unitPrice: number;
    lineTotal: number;
  }>;
  totalAmount: number;
  etaMinutes: number;
  itemCount: number;
  profileBudget: number;
  effectiveConstraints: {
    diet: string;
    excludedAllergens: string[];
    maxTotal: number | null;
    maxEtaMinutes: number | null;
    maxSpice: number | null;
  };
  warnings: string[];
  violations: Array<{ code: string; message: string; nextStep: string }>;
}

interface PreviewState {
  previewId: string;
  restaurantId: string;
  restaurantName: string;
  totalAmount: number;
  etaMinutes: number;
  deliveryAddress: string;
  items: Array<{
    dishId: string;
    dishName: string;
    unitPrice: number;
    quantity: number;
    lineTotal: number;
  }>;
  warnings: string[];
  requiresBudgetAck: boolean;
  requiresHighValueConfirmation: boolean;
  highValueAwaitingSecondConfirm: boolean;
  expiresAt: string;
}

interface OrderState {
  id: string;
  restaurantName: string;
  status: string;
  canCancel: boolean;
  totalAmount: number;
  etaMinutes: number;
  items: Array<{ dishName: string; quantity: number }>;
}

interface UsualState {
  restaurantId: string;
  restaurantName: string;
  restaurantOpen: boolean;
  orderCount: number;
  totalAmount: number;
  allSafe: boolean;
  warnings: string[];
  items: Array<{
    dishId: string;
    dishName: string;
    quantity: number;
    safeForUser: boolean;
  }>;
}

const STARTERS = [
  "Order something spicy under ₹300 in 30 mins",
  "Get me a light meal",
  "Order from Spice House 7",
  "Something nice",
];

function ToolTraceCard({ traces }: { traces: TraceItem[] }) {
  const [open, setOpen] = useState(false);
  if (traces.length === 0) return null;
  const errCount = traces.filter((t) => !t.ok).length;

  return (
    <div className="trace-box">
      <button
        type="button"
        className="trace-toggle"
        onClick={() => setOpen((v) => !v)}
      >
        <span>
          {traces.length} tool call{traces.length === 1 ? "" : "s"}
          {errCount > 0 ? ` (${errCount} blocked/error)` : ""}
        </span>
        <span>{open ? "Hide" : "Show"}</span>
      </button>
      {open && (
        <div className="trace-list">
          {traces.map((t) => (
            <div key={t.id} className="trace-item">
              <div className="trace-head">
                <span className={`pill ${t.ok ? "pill-ok" : "pill-err"}`}>
                  {t.toolName}
                </span>
                <span className="pill">{t.source === "mcp" ? "/mcp" : "cart"}</span>
                {t.errorCode && <span className="pill pill-err">{t.errorCode}</span>}
                <span className="muted" style={{ fontSize: "0.73rem" }}>
                  {t.durationMs}ms
                </span>
              </div>
              <pre className="trace-code" style={{ margin: 0 }}>
                {JSON.stringify(t.args)}
              </pre>
              <div style={{ fontSize: "0.78rem", color: t.ok ? "#344054" : "#b42318" }}>
                {t.summary}
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

export default function GenieApp({ initialUser }: { initialUser: UserInfo }) {
  const router = useRouter();
  const [user, setUser] = useState<UserInfo>(initialUser);
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [input, setInput] = useState("");
  const [sending, setSending] = useState(false);
  const [confirmBusy, setConfirmBusy] = useState(false);
  const [cartBusy, setCartBusy] = useState(false);
  const [mobileTab, setMobileTab] = useState<"chat" | "cart">("chat");
  const [globalError, setGlobalError] = useState<string | null>(null);

  const [cart, setCart] = useState<CartState | null>(null);
  const [preview, setPreview] = useState<PreviewState | null>(null);
  const [orders, setOrders] = useState<OrderState[]>([]);
  const [usual, setUsual] = useState<UsualState | null>(null);
  const [timeScale, setTimeScale] = useState<number>(1);
  const [trackedOrderId, setTrackedOrderId] = useState<string | null>(null);

  // Voice input (SpeechRecognition) & optional spoken replies (speechSynthesis).
  const [micSupported, setMicSupported] = useState<boolean | null>(null);
  const [ttsSupported, setTtsSupported] = useState<boolean>(false);
  const [voiceLang, setVoiceLang] = useState<VoiceLang>("en-IN");
  const [listening, setListening] = useState<boolean>(false);
  const [voiceNote, setVoiceNote] = useState<string | null>(null);
  const [speakReplies, setSpeakReplies] = useState<boolean>(false);

  const scrollRef = useRef<HTMLDivElement>(null);
  const lastTrackedStatusRef = useRef<Record<string, string>>({});
  const eventSourceRef = useRef<EventSource | null>(null);
  const recognitionRef = useRef<MinimalSpeechRecognition | null>(null);
  const speakRepliesRef = useRef<boolean>(false);
  const voiceLangRef = useRef<VoiceLang>("en-IN");

  useEffect(() => {
    speakRepliesRef.current = speakReplies;
    if (!speakReplies && typeof window !== "undefined" && window.speechSynthesis) {
      window.speechSynthesis.cancel();
    }
  }, [speakReplies]);

  useEffect(() => {
    voiceLangRef.current = voiceLang;
  }, [voiceLang]);

  useEffect(() => {
    if (typeof window === "undefined") return;
    const win = window as unknown as {
      SpeechRecognition?: new () => MinimalSpeechRecognition;
      webkitSpeechRecognition?: new () => MinimalSpeechRecognition;
      speechSynthesis?: SpeechSynthesis;
    };
    setMicSupported(getSpeechRecognitionCtor(win) !== null);
    setTtsSupported(isSpeechSynthesisSupported(win));

    return () => {
      recognitionRef.current?.abort?.();
      recognitionRef.current = null;
      win.speechSynthesis?.cancel();
    };
  }, []);

  function speakText(rawText: string) {
    if (!speakRepliesRef.current || typeof window === "undefined" || !window.speechSynthesis) {
      return;
    }
    const cleaned = cleanTextForSpeech(rawText);
    if (!cleaned) return;
    try {
      window.speechSynthesis.cancel();
      const utterance = new SpeechSynthesisUtterance(cleaned);
      utterance.lang = voiceLangRef.current;
      const voices = window.speechSynthesis.getVoices();
      const match = voices.find((v) => v.lang.toLowerCase() === voiceLangRef.current.toLowerCase());
      if (match) utterance.voice = match;
      window.speechSynthesis.speak(utterance);
    } catch {
      // ignore TTS failures cleanly
    }
  }

  function toggleListening() {
    if (typeof window === "undefined") return;
    if (listening) {
      recognitionRef.current?.stop();
      setListening(false);
      return;
    }
    const Ctor = getSpeechRecognitionCtor(
      window as unknown as {
        SpeechRecognition?: new () => MinimalSpeechRecognition;
        webkitSpeechRecognition?: new () => MinimalSpeechRecognition;
      }
    );
    if (!Ctor) {
      setMicSupported(false);
      return;
    }

    setVoiceNote(null);
    const recognition = new Ctor();
    recognition.lang = voiceLang;
    recognition.continuous = false;
    recognition.interimResults = false;
    recognition.maxAlternatives = 1;

    recognition.onresult = (event) => {
      let transcript = "";
      for (let i = 0; i < event.results.length; i++) {
        const res = event.results[i];
        if (res?.[0]?.transcript) {
          transcript += `${res[0].transcript} `;
        }
      }
      // Voice input ONLY fills the message box; user sends as normal text.
      if (transcript.trim()) {
        setInput((prev) => applyVoiceTranscript(prev, transcript));
        setVoiceNote("Voice text added — review and tap Send.");
      }
    };

    recognition.onerror = (event) => {
      setVoiceNote(friendlyVoiceError(event.error));
      setListening(false);
    };

    recognition.onend = () => {
      setListening(false);
    };

    recognitionRef.current = recognition;
    try {
      recognition.start();
      setListening(true);
    } catch {
      setVoiceNote("Could not start microphone. Please try again.");
      setListening(false);
    }
  }

  async function refreshState() {
    try {
      const res = await fetch("/api/genie/state", { cache: "no-store" });
      if (res.status === 401) {
        router.push("/login");
        return;
      }
      if (!res.ok) return;
      const data = await res.json();
      setUser(data.user);
      setCart(data.cart);
      setPreview(data.preview);
      setOrders(data.orders ?? []);
      if (data.usual !== undefined) setUsual(data.usual as UsualState | null);
      if (typeof data.timeScale === "number") setTimeScale(data.timeScale);
    } catch {
      // ignore transient poll error
    }
  }

  function startTrackingOrder(orderId: string, initialStatus?: string) {
    if (initialStatus) {
      lastTrackedStatusRef.current[orderId] = initialStatus;
    }
    setTrackedOrderId(orderId);
  }

  // Live SSE order tracking with automatic reconnect across serverless windows.
  useEffect(() => {
    if (!trackedOrderId) return;
    let closed = false;
    let reconnectTimer: ReturnType<typeof setTimeout> | null = null;

    const STATUS_LABELS: Record<string, string> = {
      PLACED: "Order placed! Waiting for restaurant confirmation.",
      ACCEPTED: "Restaurant accepted your order.",
      PREPARING: "Chef is preparing your food now.",
      OUT_FOR_DELIVERY: "Your order is out for delivery!",
      DELIVERED: "Order delivered. Enjoy your meal!",
      CANCELLED: "Order was cancelled.",
    };

    function connect() {
      if (closed) return;
      eventSourceRef.current?.close();
      const es = new EventSource(`/api/orders/${trackedOrderId}/stream`);
      eventSourceRef.current = es;

      es.addEventListener("status", (evt) => {
        try {
          const payload = JSON.parse((evt as MessageEvent).data) as {
            id: string;
            restaurantName: string;
            status: string;
            canCancel: boolean;
            etaMinutes: number;
            timeScale?: number;
          };
          if (typeof payload.timeScale === "number") setTimeScale(payload.timeScale);

          // Update order row live in sidebar
          setOrders((prev) =>
            prev.map((o) =>
              o.id === payload.id
                ? { ...o, status: payload.status, canCancel: payload.canCancel }
                : o
            )
          );

          const prevStatus = lastTrackedStatusRef.current[payload.id];
          if (prevStatus && prevStatus !== payload.status) {
            setMessages((prev) => [
              ...prev,
              {
                id: `trk_${payload.id}_${payload.status}_${Date.now()}`,
                role: "assistant",
                content: `**Live update (${payload.id}):** \`${payload.status}\` — ${STATUS_LABELS[payload.status] ?? payload.restaurantName}`,
              },
            ]);
          }
          lastTrackedStatusRef.current[payload.id] = payload.status;
        } catch {
          // ignore malformed event
        }
      });

      es.addEventListener("end", () => {
        es.close();
        setTrackedOrderId((cur) => (cur === trackedOrderId ? null : cur));
      });

      es.addEventListener("reconnect", () => {
        es.close();
        if (!closed) {
          reconnectTimer = setTimeout(connect, 1000);
        }
      });

      es.onerror = () => {
        es.close();
        if (!closed) {
          reconnectTimer = setTimeout(connect, 2500);
        }
      };
    }

    connect();
    return () => {
      closed = true;
      if (reconnectTimer) clearTimeout(reconnectTimer);
      eventSourceRef.current?.close();
      eventSourceRef.current = null;
    };
  }, [trackedOrderId]);

  useEffect(() => {
    refreshState();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (scrollRef.current) {
      scrollRef.current.scrollTop = scrollRef.current.scrollHeight;
    }
  }, [messages, preview, sending]);

  async function sendMessage(text: string) {
    const trimmed = text.trim();
    if (!trimmed || sending) return;
    setGlobalError(null);
    setVoiceNote(null);
    setInput("");
    setMobileTab("chat");

    const userMsg: ChatMessage = {
      id: `u_${Date.now()}`,
      role: "user",
      content: trimmed,
    };
    const assistantId = `a_${Date.now() + 1}`;
    const assistantMsg: ChatMessage = {
      id: assistantId,
      role: "assistant",
      content: "",
      traces: [],
    };

    const payloadMessages = [...messages, userMsg].map((m) => ({
      role: m.role,
      content: m.content,
    }));

    setMessages((prev) => [...prev, userMsg, assistantMsg]);
    setSending(true);

    try {
      const res = await fetch("/api/chat", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ messages: payloadMessages }),
      });

      if (res.status === 401) {
        router.push("/login");
        return;
      }
      if (!res.ok || !res.body) {
        const errData = await res.json().catch(() => null);
        const msg = errData?.error?.message ?? "Failed to reach Genie.";
        setMessages((prev) =>
          prev.map((m) => (m.id === assistantId ? { ...m, content: msg } : m))
        );
        return;
      }

      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buffer = "";
      let fullReply = "";

      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        const lines = buffer.split("\n");
        buffer = lines.pop() ?? "";

        for (const line of lines) {
          if (!line.trim()) continue;
          let evt: Record<string, unknown>;
          try {
            evt = JSON.parse(line);
          } catch {
            continue;
          }

          if (evt.type === "text-delta" && typeof evt.text === "string") {
            const delta = evt.text;
            fullReply += delta;
            setMessages((prev) =>
              prev.map((m) =>
                m.id === assistantId
                  ? { ...m, content: m.content + delta, statusNote: undefined }
                  : m
              )
            );
          } else if (evt.type === "tool" && evt.trace) {
            const trace = evt.trace as TraceItem;
            setMessages((prev) =>
              prev.map((m) =>
                m.id === assistantId
                  ? { ...m, traces: [...(m.traces ?? []), trace] }
                  : m
              )
            );
          } else if (evt.type === "status" && typeof evt.text === "string") {
            const statusText = evt.text;
            setMessages((prev) =>
              prev.map((m) =>
                m.id === assistantId ? { ...m, statusNote: statusText } : m
              )
            );
          } else if (evt.type === "state") {
            if (evt.cart !== undefined) setCart(evt.cart as CartState | null);
            if (evt.preview !== undefined)
              setPreview(evt.preview as PreviewState | null);
            if (Array.isArray(evt.orders)) {
              const nextOrders = evt.orders as OrderState[];
              setOrders(nextOrders);
              const newest = nextOrders[0];
              if (
                newest &&
                newest.status !== "DELIVERED" &&
                newest.status !== "CANCELLED" &&
                lastTrackedStatusRef.current[newest.id] === undefined
              ) {
                startTrackingOrder(newest.id, newest.status);
              }
            }
          } else if (evt.type === "error" && typeof evt.message === "string") {
            const errText = evt.message;
            setMessages((prev) =>
              prev.map((m) =>
                m.id === assistantId
                  ? {
                      ...m,
                      content: m.content ? `${m.content}\n\n${errText}` : errText,
                      statusNote: undefined,
                    }
                  : m
              )
            );
          }
        }
      }
      if (fullReply.trim()) {
        speakText(fullReply);
      }
    } catch {
      setMessages((prev) =>
        prev.map((m) =>
          m.id === assistantId
            ? {
                ...m,
                content: m.content || "Connection lost. Please try again.",
              }
            : m
        )
      );
    } finally {
      setSending(false);
    }
  }

  function handleSubmit(e: FormEvent) {
    e.preventDefault();
    sendMessage(input);
  }

  async function handleConfirmAction(action: "confirm" | "cancel") {
    if (!preview || confirmBusy) return;
    setConfirmBusy(true);
    setGlobalError(null);
    try {
      const res = await fetch("/api/genie/confirm", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ action, previewId: preview.previewId }),
      });
      const data = await res.json();
      if (!res.ok) {
        setGlobalError(data?.error?.message ?? "Action failed.");
        return;
      }
      setCart(data.cart);
      setPreview(data.preview);
      setOrders(data.orders ?? []);
      if (data.status === "placed" && data.order?.id) {
        startTrackingOrder(data.order.id, data.order.status);
      }
      setVoiceNote(null);
      setMessages((prev) => [
        ...prev,
        {
          id: `sys_${Date.now()}`,
          role: "assistant",
          content: data.message,
          traces: data.trace ? [data.trace] : undefined,
        },
      ]);
      if (typeof data.message === "string") {
        speakText(data.message);
      }
    } catch {
      setGlobalError("Network error while confirming.");
    } finally {
      setConfirmBusy(false);
    }
  }

  async function handleCartQty(dishId: string, nextQty: number) {
    setCartBusy(true);
    setGlobalError(null);
    try {
      const res = await fetch("/api/cart", {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ dishId, quantity: nextQty }),
      });
      const data = await res.json();
      if (!res.ok) {
        setGlobalError(data?.error?.message ?? "Could not update cart.");
        return;
      }
      await refreshState();
    } finally {
      setCartBusy(false);
    }
  }

  async function handleClearCart() {
    setCartBusy(true);
    setGlobalError(null);
    try {
      await fetch("/api/cart", { method: "DELETE" });
      await refreshState();
    } finally {
      setCartBusy(false);
    }
  }

  async function handleManualPreview() {
    setCartBusy(true);
    setGlobalError(null);
    try {
      const res = await fetch("/api/orders/preview", { method: "POST" });
      const data = await res.json();
      if (!res.ok) {
        setGlobalError(data?.error?.message ?? "Could not preview order.");
        return;
      }
      await refreshState();
      setMobileTab("chat");
    } finally {
      setCartBusy(false);
    }
  }

  async function handleCancelOrder(orderId: string) {
    setGlobalError(null);
    const res = await fetch(`/api/orders/${orderId}/cancel`, { method: "POST" });
    const data = await res.json();
    if (!res.ok) {
      setGlobalError(data?.error?.message ?? "Could not cancel order.");
      return;
    }
    await refreshState();
  }

  async function handleNewChat() {
    setMessages([]);
    setGlobalError(null);
    setVoiceNote(null);
    if (typeof window !== "undefined" && window.speechSynthesis) {
      window.speechSynthesis.cancel();
    }
    await fetch("/api/constraints", { method: "GET" }).catch(() => {});
    await refreshState();
  }

  async function handleLogout() {
    await fetch("/api/auth/logout", { method: "POST" });
    router.push("/login");
    router.refresh();
  }

  const activeLimits = cart?.effectiveConstraints;

  return (
    <div className="genie-shell">
      <header className="topbar">
        <div className="topbar-left">
          <span className="brand-badge">G</span>
          <strong style={{ fontSize: "1.02rem" }}>Twiggy Genie</strong>
          <div className="topbar-badges">
            <span className="pill">{user.city}</span>
            <span className="pill pill-accent">{user.diet}</span>
            {user.allergens.length > 0 && (
              <span className="pill pill-warn">
                no {user.allergens.join(", ")}
              </span>
            )}
            <span className="pill">₹{user.defaultBudget}</span>
          </div>
        </div>
        <div className="topbar-actions">
          <button type="button" className="btn btn-secondary btn-sm" onClick={handleNewChat}>
            New Chat
          </button>
          <Link href="/profile" className="btn btn-secondary btn-sm">
            Profile
          </Link>
          <button type="button" className="btn btn-secondary btn-sm" onClick={handleLogout}>
            Log out
          </button>
        </div>
      </header>

      <div className="mobile-tabs">
        <button
          type="button"
          className={`mobile-tab ${mobileTab === "chat" ? "active" : ""}`}
          onClick={() => setMobileTab("chat")}
        >
          Chat
        </button>
        <button
          type="button"
          className={`mobile-tab ${mobileTab === "cart" ? "active" : ""}`}
          onClick={() => setMobileTab("cart")}
        >
          Cart {cart && cart.itemCount > 0 ? `(${cart.itemCount})` : ""}
        </button>
      </div>

      <div className="workspace" data-tab={mobileTab}>
        <section className="chat-pane">
          <div className="chat-scroll" ref={scrollRef}>
            {globalError && <div className="alert alert-err">{globalError}</div>}

            {messages.length === 0 && (
              <div className="starter-wrap">
                <h2 style={{ margin: "0 0 0.35rem" }}>What are you craving, {user.name.split(" ")[0]}?</h2>
                <p className="muted" style={{ margin: 0 }}>
                  Genie orders through Twiggy&apos;s real <code>/mcp</code> tools and always asks for confirmation before placing an order.
                </p>
                <div className="starter-chips">
                  {usual && (
                    <button
                      type="button"
                      className="starter-chip"
                      style={{
                        borderColor: usual.allSafe ? "var(--accent)" : "var(--warn)",
                        background: usual.allSafe ? "var(--accent-soft)" : "var(--warn-soft)",
                        fontWeight: 600,
                      }}
                      onClick={() =>
                        sendMessage(`Order my usual from ${usual.restaurantName}`)
                      }
                    >
                      Your usual from {usual.restaurantName} (₹{usual.totalAmount})
                      {!usual.allSafe ? " — check safety" : ""}
                    </button>
                  )}
                  {STARTERS.map((s) => (
                    <button
                      key={s}
                      type="button"
                      className="starter-chip"
                      onClick={() => sendMessage(s)}
                    >
                      {s}
                    </button>
                  ))}
                </div>
              </div>
            )}

            {messages.map((m) => (
              <div key={m.id} className={`msg msg-${m.role}`}>
                {m.role === "assistant" && m.traces && m.traces.length > 0 && (
                  <ToolTraceCard traces={m.traces} />
                )}
                <div className="bubble">
                  {m.role === "assistant" && m.content ? (
                    <SafeMarkdown text={m.content} />
                  ) : (
                    m.content || (m.statusNote ?? (sending ? "Thinking..." : ""))
                  )}
                </div>
              </div>
            ))}

            {preview && (
              <div className="preview-card">
                <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: "0.5rem" }}>
                  <strong>Order Preview — {preview.restaurantName}</strong>
                  <span className="pill pill-accent">ETA {preview.etaMinutes} min</span>
                </div>
                <ul className="preview-items">
                  {preview.items.map((item) => (
                    <li key={item.dishId}>
                      <span>
                        {item.quantity} × {item.dishName}{" "}
                        <span className="muted" style={{ fontSize: "0.78rem" }}>
                          ({item.dishId})
                        </span>
                      </span>
                      <span>₹{item.lineTotal}</span>
                    </li>
                  ))}
                </ul>
                <div
                  style={{
                    display: "flex",
                    justifyContent: "space-between",
                    borderTop: "1px solid var(--border)",
                    paddingTop: "0.45rem",
                    fontWeight: 700,
                  }}
                >
                  <span>Total (server-computed)</span>
                  <span>₹{preview.totalAmount}</span>
                </div>
                <div className="muted" style={{ fontSize: "0.82rem" }}>
                  Deliver to: <strong>{preview.deliveryAddress}</strong>
                </div>
                {preview.warnings.map((w, i) => (
                  <div key={i} className="alert alert-warn" style={{ padding: "0.42rem 0.6rem" }}>
                    {w}
                  </div>
                ))}
                {preview.highValueAwaitingSecondConfirm && (
                  <div className="alert alert-err" style={{ padding: "0.45rem 0.6rem" }}>
                    Second confirmation required: this order exceeds ₹2,000. Click below to place it now.
                  </div>
                )}
                <div className="preview-actions">
                  <button
                    type="button"
                    className="btn btn-primary btn-sm"
                    disabled={confirmBusy}
                    onClick={() => handleConfirmAction("confirm")}
                  >
                    {confirmBusy
                      ? "Placing..."
                      : preview.highValueAwaitingSecondConfirm
                        ? `Confirm ₹${preview.totalAmount} Order (Final)`
                        : preview.requiresHighValueConfirmation
                          ? `Continue (₹${preview.totalAmount} — step 1 of 2)`
                          : `Confirm Order (₹${preview.totalAmount})`}
                  </button>
                  <button
                    type="button"
                    className="btn btn-secondary btn-sm"
                    disabled={confirmBusy}
                    onClick={() => handleConfirmAction("cancel")}
                  >
                    Cancel
                  </button>
                </div>
              </div>
            )}
          </div>

          <div className="composer-wrap">
            {(voiceNote || micSupported === false) && (
              <div className="voice-bar">
                {micSupported === false && (
                  <span className="muted" style={{ fontSize: "0.78rem" }}>
                    Voice input isn&apos;t supported in this browser — try Chrome or Edge, or type below.
                  </span>
                )}
                {voiceNote && (
                  <span className="muted" style={{ fontSize: "0.78rem" }}>
                    {voiceNote}
                  </span>
                )}
              </div>
            )}
            <form className="chat-composer" onSubmit={handleSubmit}>
              {micSupported && (
                <>
                  <select
                    aria-label="Voice language"
                    className="voice-lang-select"
                    value={voiceLang}
                    onChange={(e) => setVoiceLang(e.target.value as VoiceLang)}
                    disabled={listening}
                  >
                    {SUPPORTED_VOICE_LANGS.map((lang) => (
                      <option key={lang} value={lang}>
                        {lang === "hi-IN" ? "HI" : "EN"}
                      </option>
                    ))}
                  </select>
                  <button
                    type="button"
                    className={`btn btn-sm voice-btn ${listening ? "voice-btn-active" : "btn-secondary"}`}
                    onClick={toggleListening}
                    disabled={sending}
                    title={listening ? "Stop listening" : `Voice input (${voiceLang})`}
                    aria-label={listening ? "Stop voice input" : "Start voice input"}
                  >
                    {listening ? "Stop" : "Mic"}
                  </button>
                </>
              )}
              <input
                type="text"
                value={input}
                onChange={(e) => setInput(e.target.value)}
                placeholder="Ask Genie... e.g. spicy veg under 300, make it two, cancel my order"
                disabled={sending}
              />
              {ttsSupported && (
                <button
                  type="button"
                  className={`btn btn-sm ${speakReplies ? "btn-primary" : "btn-secondary"}`}
                  onClick={() => setSpeakReplies((v) => !v)}
                  title={speakReplies ? "Turn spoken replies off" : "Turn spoken replies on"}
                  aria-label={speakReplies ? "Mute spoken replies" : "Enable spoken replies"}
                >
                  {speakReplies ? "Voice On" : "Voice Off"}
                </button>
              )}
              <button
                type="submit"
                className="btn btn-primary"
                disabled={sending || !input.trim()}
              >
                {sending ? "..." : "Send"}
              </button>
            </form>
          </div>
        </section>

        <aside className="side-pane">
          <div className="panel-section">
            <div className="panel-title">
              <span>Live Cart</span>
              {cart && cart.itemCount > 0 && (
                <button
                  type="button"
                  className="btn btn-secondary btn-sm"
                  disabled={cartBusy}
                  onClick={handleClearCart}
                >
                  Clear
                </button>
              )}
            </div>

            {!cart || cart.items.length === 0 ? (
              <p className="muted" style={{ margin: 0, fontSize: "0.85rem" }}>
                Your cart is empty. Ask Genie for a recommendation!
              </p>
            ) : (
              <>
                <div className="muted" style={{ fontSize: "0.82rem" }}>
                  <strong>{cart.restaurant?.name}</strong> ({cart.restaurant?.id}) ·{" "}
                  {cart.restaurant?.cuisine}
                </div>

                <div>
                  {cart.items.map((item) => (
                    <div key={item.dishId} className="cart-item-row">
                      <div style={{ minWidth: 0 }}>
                        <div style={{ fontWeight: 600 }}>{item.dishName}</div>
                        <div className="muted" style={{ fontSize: "0.76rem" }}>
                          {item.dishId} · ₹{item.unitPrice} each
                        </div>
                      </div>
                      <div className="qty-controls">
                        <button
                          type="button"
                          className="qty-btn"
                          disabled={cartBusy}
                          onClick={() => handleCartQty(item.dishId, item.quantity - 1)}
                          aria-label="Decrease quantity"
                        >
                          −
                        </button>
                        <span style={{ minWidth: 18, textAlign: "center", fontWeight: 600 }}>
                          {item.quantity}
                        </span>
                        <button
                          type="button"
                          className="qty-btn"
                          disabled={cartBusy}
                          onClick={() => handleCartQty(item.dishId, item.quantity + 1)}
                          aria-label="Increase quantity"
                        >
                          +
                        </button>
                      </div>
                    </div>
                  ))}
                </div>

                <div style={{ display: "flex", justifyContent: "space-between", fontWeight: 700 }}>
                  <span>Total</span>
                  <span>₹{cart.totalAmount}</span>
                </div>
                <div className="muted" style={{ fontSize: "0.8rem" }}>
                  ETA: <strong>{cart.etaMinutes} min</strong> · Deliver to: {user.addressText}
                </div>

                {cart.violations.map((v, i) => (
                  <div key={i} className="alert alert-err" style={{ padding: "0.4rem 0.55rem", fontSize: "0.78rem" }}>
                    <strong>{v.code}:</strong> {v.message}
                  </div>
                ))}
                {cart.warnings.map((w, i) => (
                  <div key={i} className="alert alert-warn" style={{ padding: "0.4rem 0.55rem", fontSize: "0.78rem" }}>
                    {w}
                  </div>
                ))}

                <button
                  type="button"
                  className="btn btn-primary btn-sm"
                  disabled={cartBusy || cart.violations.length > 0}
                  onClick={handleManualPreview}
                >
                  Preview Order
                </button>
              </>
            )}
          </div>

          {activeLimits && (
            <div className="panel-section">
              <div className="panel-title">Active Safety Limits</div>
              <div className="chip-grid">
                <span className="pill pill-accent">diet: {activeLimits.diet}</span>
                {activeLimits.excludedAllergens.map((a) => (
                  <span key={a} className="pill pill-warn">
                    no {a}
                  </span>
                ))}
                {activeLimits.maxTotal != null && (
                  <span className="pill pill-warn">max ₹{activeLimits.maxTotal}</span>
                )}
                {activeLimits.maxEtaMinutes != null && (
                  <span className="pill">≤ {activeLimits.maxEtaMinutes} min</span>
                )}
                {activeLimits.maxSpice != null && (
                  <span className="pill">spice ≤ {activeLimits.maxSpice}/5</span>
                )}
              </div>
              <span className="muted" style={{ fontSize: "0.74rem" }}>
                Session limits can only tighten, never loosen your profile.
              </span>
            </div>
          )}

          <div className="panel-section">
            <div className="panel-title">
              <span>
                Recent Orders{" "}
                {timeScale > 1 && (
                  <span className="pill pill-warn" style={{ marginLeft: 4 }}>
                    {timeScale}x demo
                  </span>
                )}
              </span>
              <button
                type="button"
                className="btn btn-secondary btn-sm"
                onClick={refreshState}
              >
                Refresh
              </button>
            </div>
            {orders.length === 0 ? (
              <p className="muted" style={{ margin: 0, fontSize: "0.84rem" }}>
                No orders placed yet.
              </p>
            ) : (
              orders.slice(0, 5).map((o) => (
                <div key={o.id} className="order-row">
                  <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                    <strong>{o.id}</strong>
                    <span
                      className={`pill ${
                        o.status === "CANCELLED"
                          ? "pill-err"
                          : o.status === "DELIVERED"
                            ? "pill-ok"
                            : "pill-accent"
                      }`}
                    >
                      {o.status}
                    </span>
                  </div>
                  <div className="muted" style={{ fontSize: "0.78rem" }}>
                    {o.restaurantName} · ₹{o.totalAmount} · ETA {o.etaMinutes} min
                  </div>
                  <div style={{ display: "flex", gap: "0.4rem", flexWrap: "wrap" }}>
                    {o.status !== "DELIVERED" && o.status !== "CANCELLED" && (
                      <button
                        type="button"
                        className="btn btn-secondary btn-sm"
                        onClick={() => startTrackingOrder(o.id, o.status)}
                      >
                        {trackedOrderId === o.id ? "Live..." : "Track Live"}
                      </button>
                    )}
                    {o.canCancel && (
                      <button
                        type="button"
                        className="btn btn-danger btn-sm"
                        onClick={() => handleCancelOrder(o.id)}
                      >
                        Cancel Order
                      </button>
                    )}
                  </div>
                </div>
              ))
            )}
          </div>
        </aside>
      </div>
    </div>
  );
}
