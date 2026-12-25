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
import RestaurantBrowse from "./RestaurantBrowse";
import { couponDiscount, normalizeCoupon } from "@/lib/coupons";
import { customerText } from "@/lib/customer-text";
import { classifyConfirmationReply } from "@/lib/confirmation";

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
  const labels: Record<string, string> = {
    search_restaurants: "Searched restaurants", get_menu: "Viewed menu", add_to_cart: "Updated cart",
    view_cart: "Checked cart", preview_order: "Prepared order summary", place_order: "Placed order",
    track_order: "Checked delivery", cancel_order: "Cancelled order", get_usual_order: "Checked your usual",
  };

  return (
    <div className="trace-box">
      <button
        type="button"
        className="trace-toggle"
        onClick={() => setOpen((v) => !v)}
      >
        <span>
          Genie activity · {traces.length} update{traces.length === 1 ? "" : "s"}
          {errCount > 0 ? ` (${errCount} need attention)` : ""}
        </span>
        <span>{open ? "Hide" : "Show"}</span>
      </button>
      {open && (
        <div className="trace-list">
          {traces.map((t) => (
            <div key={t.id} className="trace-item">
              <div className="trace-head">
                <span className={`pill ${t.ok ? "pill-ok" : "pill-err"}`}>
                  {labels[t.toolName] ?? "Checked order details"}
                </span>
                <span className={`pill ${t.ok ? "pill-ok" : "pill-err"}`}>{t.ok ? "Done" : "Needs attention"}</span>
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
  const [cartOpen, setCartOpen] = useState(false);
  const [cartToast, setCartToast] = useState("");
  const [guestDetailsOpen, setGuestDetailsOpen] = useState(false);
  const [guestName, setGuestName] = useState("");
  const [guestAddress, setGuestAddress] = useState("");
  const [guestSaving, setGuestSaving] = useState(false);
  const [guestError, setGuestError] = useState("");
  const [couponInput, setCouponInput] = useState("");
  const [appliedCoupon, setAppliedCoupon] = useState("");
  const [couponNote, setCouponNote] = useState("");
  const [hiddenOrder, setHiddenOrder] = useState<string | null>(null);
  const [mobileTab, setMobileTab] = useState<"chat" | "cart">("chat");
  const [view, setView] = useState<"browse" | "chat">("browse");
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
                content: `**Order update:** ${STATUS_LABELS[payload.status] ?? payload.restaurantName}`,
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
    if (!cartToast) return;
    const timer = setTimeout(() => setCartToast(""), 4500);
    return () => clearTimeout(timer);
  }, [cartToast]);

  useEffect(() => {
    if (scrollRef.current) {
      scrollRef.current.scrollTop = scrollRef.current.scrollHeight;
    }
  }, [messages, preview, sending]);

  async function sendMessage(text: string) {
    const trimmed = text.trim();
    if (!trimmed || sending) return;
    if (preview && needsGuestDetails() && classifyConfirmationReply(trimmed) === "confirm") {
      setGuestDetailsOpen(true);
      return;
    }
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
        body: JSON.stringify({ messages: payloadMessages, coupon: appliedCoupon === "TWIGGY10" && couponDiscount(appliedCoupon, cart?.totalAmount ?? 0) ? appliedCoupon : undefined }),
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
            if (trace.ok && trace.toolName === "add_to_cart") {
              setCartToast("Food added to your cart");
            }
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
    if (action === "confirm" && needsGuestDetails()) { setGuestDetailsOpen(true); return; }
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
      setGlobalError("Could not confirm your order. Please try again.");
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

  async function handleAddDish(dishId: string) {
    setCartBusy(true);
    setGlobalError(null);
    try {
      const res = await fetch("/api/cart", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ dishId }),
      });
      const data = await res.json();
      if (!res.ok) {
        setGlobalError(data?.error?.message ?? "Could not add this dish.");
        return false;
      }
      setCart(data);
      await refreshState();
      setCartToast("Food added to your cart");
      return true;
    } catch {
      setGlobalError("Could not add this dish. Please try again.");
      return false;
    } finally {
      setCartBusy(false);
    }
  }

  async function handleReplaceDish(dishId: string) {
    setCartBusy(true);
    setGlobalError(null);
    try {
      const res = await fetch("/api/cart", { method: "DELETE" });
      if (!res.ok) { setGlobalError("Could not clear your cart."); return false; }
      await refreshState();
      return await handleAddDish(dishId);
    } catch {
      setGlobalError("Could not switch restaurants. Please try again.");
      return false;
    } finally { setCartBusy(false); }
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

  function needsGuestDetails() {
    return typeof window !== "undefined" && localStorage.getItem("twiggy-guest") === "yes" &&
      localStorage.getItem("twiggy-guest-details") !== "yes";
  }

  async function saveGuestDetails(event: FormEvent) {
    event.preventDefault();
    setGuestSaving(true);
    setGuestError("");
    try {
      const response = await fetch("/api/profile", {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          name: guestName.trim(), city: user.city, addressText: guestAddress.trim(),
          diet: user.diet, allergens: user.allergens, defaultBudget: user.defaultBudget,
        }),
      });
      const data = await response.json();
      if (!response.ok) { setGuestError(data?.error?.message ?? "Could not save your delivery details."); return; }
      localStorage.setItem("twiggy-guest-details", "yes");
      setGuestDetailsOpen(false);
      setCartOpen(false);
      await refreshState();
      await handleManualPreview();
    } catch {
      setGuestError("Could not save your details. Please try again.");
    } finally { setGuestSaving(false); }
  }

  async function handleManualPreview() {
    if (needsGuestDetails()) { setGuestDetailsOpen(true); return; }
    setCartBusy(true);
    setGlobalError(null);
    try {
      const res = await fetch("/api/orders/preview", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ coupon: cart && couponDiscount(appliedCoupon, cart.totalAmount) ? appliedCoupon : undefined }),
      });
      const data = await res.json();
      if (!res.ok) {
        setGlobalError(data?.error?.message ?? "Could not preview order.");
        return;
      }
      await refreshState();
      setCartOpen(false);
      setMobileTab("chat");
      setView("chat");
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
    localStorage.removeItem("twiggy-guest");
    localStorage.removeItem("twiggy-guest-details");
    router.push("/login");
    router.refresh();
  }

  const activeLimits = cart?.effectiveConstraints;
  const activeOrder = orders.find(o => !["DELIVERED", "CANCELLED"].includes(o.status));
  const activeOrderId = activeOrder?.id;
  const discount = couponDiscount(appliedCoupon, cart?.totalAmount ?? 0);
  useEffect(() => {
    if (!preview) return;
    const subtotal = preview.items.reduce((sum, item) => sum + item.lineTotal, 0);
    if (subtotal > preview.totalAmount) {
      setAppliedCoupon("TWIGGY10");
      setCouponNote("Offer applied to your order.");
    } else {
      setAppliedCoupon("");
      setCouponNote("");
    }
    // Synchronize the offer when a new order summary is created in Genie.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [preview?.previewId]);
  useEffect(() => {
    if (!cart?.itemCount) {
      setAppliedCoupon("");
      setCouponInput("");
      setCouponNote("");
    }
  }, [cart?.itemCount]);
  useEffect(() => {
    if (!cartOpen) return;
    const closeOnEscape = (event: KeyboardEvent) => { if (event.key === "Escape") setCartOpen(false); };
    window.addEventListener("keydown", closeOnEscape);
    return () => window.removeEventListener("keydown", closeOnEscape);
  }, [cartOpen]);
  const orderStages = ["PLACED", "ACCEPTED", "PREPARING", "OUT_FOR_DELIVERY", "DELIVERED"];
  const stageLabels: Record<string, string> = {
    PLACED: "Order placed", ACCEPTED: "Accepted", PREPARING: "Preparing",
    OUT_FOR_DELIVERY: "On the way", DELIVERED: "Delivered",
  };
  useEffect(() => {
    if (activeOrderId && activeOrder) {
      lastTrackedStatusRef.current[activeOrderId] = activeOrder.status;
      setTrackedOrderId(activeOrderId);
    }
    // Start tracking when the active order changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeOrderId]);

  function applyCoupon() {
    const code = normalizeCoupon(couponInput);
    if (!couponDiscount(code, cart?.totalAmount ?? 0)) {
      setAppliedCoupon("");
      setCouponNote("Use TWIGGY10 on a cart of ₹199 or more.");
      return;
    }
    setAppliedCoupon(code);
    setCouponNote("Offer applied to your order.");
  }

  return (
    <div className="genie-shell">
      <header className="topbar">
        <div className="topbar-left">
          <span className="brand-badge">T</span>
          <strong className="brand-name">Twiggy<span> Genie</span></strong>
          <Link href="/profile" className="delivery-location"><span aria-hidden="true">⌖</span><span><small>Deliver to</small><strong>{user.city} ▾</strong></span></Link>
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
          <button type="button" className={view === "browse" ? "nav-active" : "nav-link"} onClick={() => { setView("browse"); setMobileTab("chat"); }}>Explore</button>
          <button type="button" className={view === "chat" ? "nav-active" : "nav-link"} onClick={() => { setView("chat"); setMobileTab("chat"); }}>✦ Genie</button>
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
          {view === "browse" ? "Explore" : "Chat"}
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
          {activeOrder && hiddenOrder !== activeOrder.id && <div className="active-order-card" role="status">
            <div className="active-order-head">
              <div><span className="section-kicker">YOUR ACTIVE ORDER</span>
                <strong>{activeOrder.restaurantName}</strong>
                <span>{stageLabels[activeOrder.status] ?? activeOrder.status} · {activeOrder.etaMinutes} min estimate</span>
              </div>
              <button type="button" className="active-order-dismiss" aria-label="Dismiss order update" onClick={() => setHiddenOrder(activeOrder.id)}>×</button>
            </div>
            <div className="order-progress" aria-label={stageLabels[activeOrder.status] ?? activeOrder.status}>
              {orderStages.map((stage, index) => <span key={stage} className={index <= orderStages.indexOf(activeOrder.status) ? "complete" : ""}/>)}
            </div>
            <small>Order {activeOrder.id}</small>
          </div>}
          {view === "browse" && <div className="browse-scroll">
            {globalError && <div className="alert alert-err">{customerText(globalError)}</div>}
            <RestaurantBrowse city={user.city} userId={user.id} profileDiet={user.diet} budget={user.defaultBudget} onAdd={handleAddDish} onReplace={handleReplaceDish}
              onQty={handleCartQty} cartRestaurantId={cart?.restaurant?.id} cartItems={cart?.items ?? []}
              busy={cartBusy} onChat={() => { setView("chat"); setMobileTab("chat"); }} />
          </div>}
          {view === "chat" && <>
          <div className="chat-scroll" ref={scrollRef}>
            <div className="chat-heading"><strong>✦ Genie assistant</strong><button type="button" className="btn btn-secondary btn-sm" onClick={handleNewChat}>New chat</button></div>
            {globalError && <div className="alert alert-err">{customerText(globalError)}</div>}

            {messages.length === 0 && (
              <div className="starter-wrap">
                <h2 style={{ margin: "0 0 0.35rem" }}>What are you craving, {user.name.split(" ")[0]}?</h2>
                <p className="muted" style={{ margin: 0 }}>
                  Tell Genie what you feel like eating. You can review your order before confirming it.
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
                  <strong>Order summary — {preview.restaurantName}</strong>
                  <span className="pill pill-accent">Delivery in {preview.etaMinutes} min</span>
                </div>
                <ul className="preview-items">
                  {preview.items.map((item) => (
                    <li key={item.dishId}>
                      <span>
                        {item.quantity} × {item.dishName}{" "}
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
                  <span>Order total</span>
                  <span>₹{preview.totalAmount}</span>
                </div>
                {preview.items.reduce((sum, item) => sum + item.lineTotal, 0) > preview.totalAmount &&
                  <div className="coupon-savings">TWIGGY10 savings · ₹{preview.items.reduce((sum, item) => sum + item.lineTotal, 0) - preview.totalAmount}</div>}
                <div className="muted" style={{ fontSize: "0.82rem" }}>
                  Deliver to: <strong>{preview.deliveryAddress}</strong>
                </div>
                {preview.warnings.map((w, i) => (
                  <div key={i} className="alert alert-warn" style={{ padding: "0.42rem 0.6rem" }}>
                    {customerText(w)}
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
          </>}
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
              <div className="empty-cart"><span aria-hidden="true">🛍️</span><strong>Your cart is empty</strong><p>Explore dishes and add something delicious.</p>
                <button type="button" className="btn btn-secondary btn-sm" onClick={() => { setView("browse"); setMobileTab("chat"); }}>Browse food</button>
              </div>
            ) : (
              <>
                <div className="muted" style={{ fontSize: "0.82rem" }}>
                  <strong>{cart.restaurant?.name}</strong> ·{" "}
                  {cart.restaurant?.cuisine}
                </div>

                <div>
                  {cart.items.map((item) => (
                    <div key={item.dishId} className="cart-item-row">
                      <div style={{ minWidth: 0 }}>
                        <div style={{ fontWeight: 600 }}>{item.dishName}</div>
                        <div className="muted" style={{ fontSize: "0.76rem" }}>
                          ₹{item.unitPrice} each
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
                  Delivery in <strong>{cart.etaMinutes} min</strong> · To {user.addressText}
                </div>

                {cart.violations.map((v, i) => (
                  <div key={i} className="alert alert-err" style={{ padding: "0.4rem 0.55rem", fontSize: "0.78rem" }}>
                    {customerText(v.message)}
                  </div>
                ))}
                {cart.warnings.map((w, i) => (
                  <div key={i} className="alert alert-warn" style={{ padding: "0.4rem 0.55rem", fontSize: "0.78rem" }}>
                    {customerText(w)}
                  </div>
                ))}

                <button
                  type="button"
                  className="btn btn-primary btn-sm"
                  disabled={cartBusy || cart.violations.length > 0}
                  onClick={() => setCartOpen(true)}
                >
                  View cart
                </button>
              </>
            )}
          </div>

          {activeLimits && (
            <div className="panel-section">
              <div className="panel-title">Your food preferences</div>
              <div className="chip-grid">
                <span className="pill pill-accent">{activeLimits.diet}</span>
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
                  <span className="pill">Spice level up to {activeLimits.maxSpice} of 5</span>
                )}
              </div>
              <span className="muted" style={{ fontSize: "0.74rem" }}>
                Your current food choices are included here.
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
                    <strong>{o.restaurantName}</strong>
                    <span
                      className={`pill ${
                        o.status === "CANCELLED"
                          ? "pill-err"
                          : o.status === "DELIVERED"
                            ? "pill-ok"
                            : "pill-accent"
                      }`}
                    >
                      {stageLabels[o.status] ?? (o.status === "CANCELLED" ? "Cancelled" : "Updating")}
                    </span>
                  </div>
                  <div className="muted" style={{ fontSize: "0.78rem" }}>
                    Order {o.id} · ₹{o.totalAmount} · {o.etaMinutes} min delivery
                  </div>
                  <div style={{ display: "flex", gap: "0.4rem", flexWrap: "wrap" }}>
                    {o.status !== "DELIVERED" && o.status !== "CANCELLED" && (
                      <button
                        type="button"
                        className="btn btn-secondary btn-sm"
                        onClick={() => startTrackingOrder(o.id, o.status)}
                      >
                        {trackedOrderId === o.id ? "Tracking" : "Track order"}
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
      {mobileTab === "chat" && cart && cart.itemCount > 0 && <button type="button" className="mobile-cart-bar" onClick={() => setCartOpen(true)}>
        <span>{cart.itemCount} item{cart.itemCount === 1 ? "" : "s"} · ₹{cart.totalAmount}</span><strong>View cart →</strong>
      </button>}
      {cartToast && <div className="cart-toast" role="status">
        <span className="cart-toast-check" aria-hidden="true">✓</span>
        <span>{cartToast}</span>
        <button type="button" className="cart-toast-view" onClick={() => { setCartToast(""); setCartOpen(true); }}>View cart</button>
        <button type="button" className="cart-toast-close" aria-label="Dismiss message" onClick={() => setCartToast("")}>×</button>
      </div>}
      {cartOpen && cart && <div className="menu-overlay" onClick={() => setCartOpen(false)}>
        <section className="cart-review" role="dialog" aria-modal="true" aria-label="Your cart" onClick={e => e.stopPropagation()}>
          <div className="cart-review-head"><div><span className="section-kicker">CHECKOUT</span><h2>Your cart</h2></div>
            <button type="button" className="active-order-dismiss" aria-label="Close cart" onClick={() => setCartOpen(false)}>×</button></div>
          <div className="cart-review-restaurant"><strong>{cart.restaurant?.name}</strong><span>◷ {cart.etaMinutes} min delivery</span></div>
          {cart.items.map(item => <div className="cart-item-row" key={item.dishId}>
            <div><strong>{item.dishName}</strong><div className="muted">₹{item.unitPrice} each</div></div>
            <div className="qty-controls">
              <button type="button" className="qty-btn" disabled={cartBusy} aria-label="Decrease quantity" onClick={() => handleCartQty(item.dishId, item.quantity - 1)}>−</button>
              <strong>{item.quantity}</strong>
              <button type="button" className="qty-btn" disabled={cartBusy || item.quantity >= 50} aria-label="Increase quantity" onClick={() => handleCartQty(item.dishId, item.quantity + 1)}>+</button>
            </div>
          </div>)}
          <div className="cart-address"><small>Deliver to</small><strong>{user.addressText}</strong><span>{user.city}</span></div>
          <form className="coupon-form" onSubmit={e => { e.preventDefault(); applyCoupon(); }}>
            <label htmlFor="coupon-code">Offer code</label>
            <div><input id="coupon-code" value={couponInput} onChange={e => setCouponInput(e.target.value)} placeholder="Enter code" />
              <button type="submit" className="btn btn-secondary">Apply</button></div>
            <small>TWIGGY10 gives 10% off, up to ₹100, on ₹199 or more.</small>
            {couponNote && <span role="status" className="muted">{couponNote}</span>}
            {discount > 0 && <button type="button" className="coupon-remove" onClick={() => { setAppliedCoupon(""); setCouponNote("Offer removed."); }}>Remove offer</button>}
          </form>
          <div className="bill-summary"><div><span>Item total</span><span>₹{cart.totalAmount}</span></div>
            {discount > 0 && <div className="coupon-savings"><span>Offer discount</span><span>−₹{discount}</span></div>}
            <div className="bill-total"><strong>Payable total</strong><strong>₹{cart.totalAmount - discount}</strong></div></div>
          {cart.violations.map((v, i) => <p key={i} className="alert alert-err">{customerText(v.message)}</p>)}
          <button type="button" className="btn btn-primary cart-checkout" disabled={cartBusy || !cart.items.length || cart.violations.length > 0} onClick={handleManualPreview}>Review order →</button>
        </section>
      </div>}
      {guestDetailsOpen && <div className="menu-overlay" onClick={() => setGuestDetailsOpen(false)}>
        <section className="cart-review" role="dialog" aria-modal="true" aria-label="Guest delivery details" onClick={e => e.stopPropagation()}>
          <div className="cart-review-head"><div><span className="section-kicker">GUEST CHECKOUT</span><h2>Delivery details</h2></div>
            <button type="button" className="active-order-dismiss" aria-label="Close delivery details" onClick={() => setGuestDetailsOpen(false)}>×</button></div>
          <p className="muted">Add your details to review your order.</p>
          <form className="form-stack" onSubmit={saveGuestDetails}>
            <div className="field"><label htmlFor="guest-name">Your name</label>
              <input id="guest-name" required minLength={2} value={guestName} onChange={e => setGuestName(e.target.value)} placeholder="Name for delivery" /></div>
            <div className="field"><label htmlFor="guest-delivery-city">City</label>
              <input id="guest-delivery-city" value={user.city} readOnly /></div>
            <div className="field"><label htmlFor="guest-delivery-address">Delivery address</label>
              <textarea id="guest-delivery-address" required minLength={5} value={guestAddress} onChange={e => setGuestAddress(e.target.value)} placeholder="House or room number, street and landmark" /></div>
            {guestError && <p className="alert alert-err">{customerText(guestError)}</p>}
            <button className="btn btn-primary" disabled={guestSaving}>{guestSaving ? "Saving…" : "Review order →"}</button>
          </form>
        </section>
      </div>}
    </div>
  );
}
