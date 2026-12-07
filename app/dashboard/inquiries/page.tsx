"use client";

import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import {
  ArrowLeft,
  Inbox,
  Search,
  Mail,
  Building,
  ExternalLink,
  ChevronRight,
  RefreshCw,
} from "lucide-react";

interface InquiryItem {
  id: string;
  sender_name: string;
  sender_email: string;
  sender_company?: string | null;
  inquiry_type: string;
  budget_range?: string | null;
  message: string;
  status: "new" | "read" | "replied" | "archived" | "spam";
  created_at: string;
}

export default function InquiriesDashboardPage() {
  const [inquiries, setInquiries] = useState<InquiryItem[]>([]);
  const [unreadCount, setUnreadCount] = useState(0);
  const [hasMore, setHasMore] = useState(false);
  const [nextOffset, setNextOffset] = useState<number | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [activeTab, setActiveTab] = useState<string>("all");
  const [searchQuery, setSearchQuery] = useState("");
  const [selectedInquiry, setSelectedInquiry] = useState<InquiryItem | null>(null);
  const [updatingId, setUpdatingId] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const requestSeqRef = useRef(0);
  const abortControllerRef = useRef<AbortController | null>(null);

  async function fetchInquiriesPage(
    status: string,
    query: string,
    offset: number,
    signal: AbortSignal
  ) {
    const params = new URLSearchParams();
    if (status !== "all") params.set("status", status);
    if (query.trim()) params.set("q", query.trim());
    params.set("limit", "25");
    params.set("offset", String(offset));

    const res = await fetch(`/api/bio/inquiries?${params.toString()}`, {
      cache: "no-store",
      signal,
    });
    const data = await res.json();
    if (!res.ok) {
      throw new Error(data?.error?.message || "Failed to load inquiries.");
    }
    return {
      items: Array.isArray(data.inquiries) ? (data.inquiries as InquiryItem[]) : [],
      unreadCount: typeof data.unreadCount === "number" ? data.unreadCount : null,
      hasMore: Boolean(data.hasMore),
      nextOffset: typeof data.nextOffset === "number" ? data.nextOffset : null,
    };
  }

  async function loadInquiries(
    status: string = activeTab,
    query: string = searchQuery,
    offset: number = 0,
    append: boolean = false
  ) {
    abortControllerRef.current?.abort();
    const controller = new AbortController();
    abortControllerRef.current = controller;
    const seq = ++requestSeqRef.current;

    if (append) {
      setLoadingMore(true);
    } else {
      setLoading(true);
    }
    setErrorMsg(null);
    try {
      const result = await fetchInquiriesPage(status, query, offset, controller.signal);
      if (seq !== requestSeqRef.current || controller.signal.aborted) return;

      setInquiries((prev) => (append ? [...prev, ...result.items] : result.items));
      if (result.unreadCount !== null) {
        setUnreadCount(result.unreadCount);
      }
      setHasMore(result.hasMore);
      setNextOffset(result.nextOffset);
    } catch (err: unknown) {
      if ((err instanceof DOMException && err.name === "AbortError") || controller.signal.aborted) {
        return;
      }
      if (seq !== requestSeqRef.current) return;
      setErrorMsg(err instanceof Error ? err.message : "Error fetching inquiries.");
    } finally {
      if (seq === requestSeqRef.current) {
        setLoading(false);
        setLoadingMore(false);
      }
    }
  }

  useEffect(() => {
    const controller = new AbortController();
    abortControllerRef.current = controller;
    const seq = ++requestSeqRef.current;

    fetchInquiriesPage("all", "", 0, controller.signal)
      .then((result) => {
        if (seq !== requestSeqRef.current || controller.signal.aborted) return;
        setErrorMsg(null);
        setInquiries(result.items);
        if (result.unreadCount !== null) {
          setUnreadCount(result.unreadCount);
        }
        setHasMore(result.hasMore);
        setNextOffset(result.nextOffset);
      })
      .catch((err: unknown) => {
        if ((err instanceof DOMException && err.name === "AbortError") || controller.signal.aborted) {
          return;
        }
        if (seq !== requestSeqRef.current) return;
        setErrorMsg(err instanceof Error ? err.message : "Error fetching inquiries.");
      })
      .finally(() => {
        if (seq === requestSeqRef.current) {
          setLoading(false);
        }
      });

    return () => {
      controller.abort();
    };
  }, []);

  async function updateStatus(id: string, newStatus: InquiryItem["status"]) {
    setUpdatingId(id);
    setErrorMsg(null);
    const previousStatus =
      inquiries.find((item) => item.id === id)?.status ?? selectedInquiry?.status;
    try {
      const res = await fetch("/api/bio/inquiries", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id, status: newStatus }),
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data?.error?.message || "Failed to update status.");
      }

      setInquiries((prev) =>
        prev.map((item) => (item.id === id ? { ...item, status: newStatus } : item))
      );

      if (previousStatus === "new" && newStatus !== "new") {
        setUnreadCount((count) => Math.max(0, count - 1));
      } else if (previousStatus && previousStatus !== "new" && newStatus === "new") {
        setUnreadCount((count) => count + 1);
      }

      if (selectedInquiry?.id === id) {
        setSelectedInquiry((prev) => (prev ? { ...prev, status: newStatus } : null));
      }
    } catch (err: unknown) {
      setErrorMsg(err instanceof Error ? err.message : "Error updating inquiry");
    } finally {
      setUpdatingId(null);
    }
  }

  return (
    <div className="p-6 lg:p-10 max-w-7xl mx-auto space-y-8">
      {/* Page Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <div className="inline-flex items-center gap-2 rounded-full border border-[#e5dcd1] bg-[#fffdf8] px-3 py-1 text-xs font-bold text-[#c45a3a] mb-2 shadow-xs">
            <Inbox className="h-3.5 w-3.5 text-[#f36b3f]" />
            AUDIENCE INBOX &bull; DIRECT CLIENT LEADS
          </div>
          <h1 className="font-editorial text-3xl sm:text-4xl font-bold text-[#211b29]">
            Inquiries &amp; Brand Bookings
          </h1>
          <p className="text-xs text-[#7c727e] max-w-xl mt-1">
            Private visitor messages received through your verified public contact form.
          </p>
        </div>

        <button
          onClick={() => loadInquiries()}
          className="inline-flex items-center gap-2 self-start rounded-lg border border-[#e5dcd1] bg-white px-3.5 py-2 text-xs font-bold text-[#211b29] hover:border-[#f36b3f] shadow-xs cursor-pointer transition-colors"
        >
          <RefreshCw className={`h-3.5 w-3.5 text-[#f36b3f] ${loading ? "animate-spin" : ""}`} />
          <span>Refresh</span>
        </button>
      </div>

      {errorMsg && (
        <div className="rounded-xl border border-red-200 bg-red-50 p-4 text-xs font-bold text-red-800">
          {errorMsg}
        </div>
      )}

      {/* Control Bar: Filters & Search */}
      <div className="flex flex-col sm:flex-row items-stretch sm:items-center justify-between gap-4 pb-2 border-b border-[#eee6dc]">
        {/* Status Filter Tabs */}
        <div className="flex items-center gap-1.5 overflow-x-auto pb-1 sm:pb-0">
          {[
            { id: "all", label: "All Messages" },
            { id: "new", label: `New (${unreadCount})` },
            { id: "read", label: "Read" },
            { id: "replied", label: "Replied" },
            { id: "archived", label: "Archived" },
          ].map((tab) => (
            <button
              type="button"
              key={tab.id}
              onClick={() => {
                setActiveTab(tab.id);
                setSelectedInquiry(null);
                void loadInquiries(tab.id, searchQuery, 0, false);
              }}
              aria-pressed={activeTab === tab.id}
              className={`min-h-10 rounded-lg px-3 py-1.5 text-xs font-bold whitespace-nowrap cursor-pointer transition-all ${
                activeTab === tab.id
                  ? "bg-[#211b29] text-white shadow-xs"
                  : "bg-[#fffdf8] border border-[#e5dcd1] text-[#5e5662] hover:text-[#211b29]"
              }`}
            >
              {tab.label}
            </button>
          ))}
        </div>

        {/* Search Input */}
        <form
          onSubmit={(e) => {
            e.preventDefault();
            void loadInquiries(activeTab, searchQuery, 0, false);
          }}
          className="flex min-w-0 items-center gap-2 sm:min-w-[280px]"
        >
          <div className="relative flex-1">
            <Search className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 h-3.5 w-3.5 text-[#7c727e]" aria-hidden />
            <input
              type="search"
              aria-label="Search inquiries"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Search inquiries..."
              className="w-full min-h-10 rounded-lg border border-[#e5dcd1] bg-[#fffdf8] pl-9 pr-3 py-1.5 text-xs text-[#211b29] placeholder-[#7c727e] focus:outline-none focus:border-[#f36b3f]"
            />
          </div>
          <button
            type="submit"
            className="min-h-10 shrink-0 rounded-lg border border-[#e5dcd1] bg-white px-3 py-1.5 text-xs font-bold text-[#211b29] hover:border-[#f36b3f] cursor-pointer"
          >
            Search
          </button>
          {searchQuery && (
            <button
              type="button"
              onClick={() => {
                setSearchQuery("");
                setSelectedInquiry(null);
                void loadInquiries(activeTab, "", 0, false);
              }}
              className="min-h-10 shrink-0 rounded-lg border border-[#e5dcd1] bg-[#fffdf8] px-2.5 py-1.5 text-xs font-semibold text-[#5e5662] hover:text-[#211b29] cursor-pointer"
            >
              Clear
            </button>
          )}
        </form>
      </div>

      {/* Two-Pane Layout: List + Detail Drawer */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        {/* Inquiries List (7 cols on desktop; hidden on <lg while viewing detail) */}
        <div className={`${selectedInquiry ? "hidden lg:block" : "block"} lg:col-span-7 space-y-3`}>
          {loading ? (
            <div className="min-h-[300px] flex items-center justify-center text-xs text-[#7c727e]">
              <span className="h-4 w-4 rounded-full border-2 border-[#f36b3f] border-t-transparent animate-spin mr-2" />
              Loading messages...
            </div>
          ) : inquiries.length === 0 ? (
            <div className="rounded-2xl border border-dashed border-[#e5dcd1] bg-[#fffdf8] p-12 text-center space-y-3">
              <div className="h-12 w-12 rounded-full bg-[#fce8df] text-[#f36b3f] flex items-center justify-center mx-auto">
                <Inbox className="h-6 w-6" />
              </div>
              <h3 className="font-editorial text-lg font-bold text-[#211b29]">
                No inquiries found
              </h3>
              <p className="text-xs text-[#7c727e] max-w-sm mx-auto leading-relaxed">
                When visitors or brands send messages from your public bio contact section, they will appear here with full message details and one-click email reply.
              </p>
              <Link
                href="/dashboard/bio"
                className="inline-block text-xs font-bold text-[#c45a3a] hover:underline pt-2"
              >
                Configure contact form in Website Studio &rarr;
              </Link>
            </div>
          ) : (
            <>
              {inquiries.map((inq) => {
                const isSelected = selectedInquiry?.id === inq.id;
                return (
                  <button
                    type="button"
                    key={inq.id}
                    aria-pressed={isSelected}
                    onClick={() => {
                      setSelectedInquiry(inq);
                      if (inq.status === "new") {
                        void updateStatus(inq.id, "read");
                      }
                    }}
                    className={`w-full text-left rounded-2xl border p-5 cursor-pointer transition-all shadow-xs ${
                      isSelected
                        ? "border-[#f36b3f] bg-white ring-2 ring-[#f36b3f]/10"
                        : inq.status === "new"
                        ? "border-[#f36b3f]/40 bg-[#fffdf8]"
                        : "border-[#e5dcd1] bg-[#fffdf8] hover:border-[#211b29]/40"
                    }`}
                  >
                    <div className="flex items-start justify-between gap-3 mb-2">
                      <div className="min-w-0">
                        <div className="flex items-center gap-2">
                          <span className="font-bold text-xs text-[#211b29] truncate">
                            {inq.sender_name}
                          </span>
                          {inq.sender_company && (
                            <span className="text-[10px] text-[#5e5662] flex items-center gap-1 truncate">
                              <Building className="h-3 w-3" aria-hidden /> {inq.sender_company}
                            </span>
                          )}
                        </div>
                        <div className="text-[11px] text-[#5e5662] font-mono truncate">
                          {inq.sender_email}
                        </div>
                      </div>

                      <div className="flex items-center gap-2 shrink-0">
                        <span
                          className={`rounded px-2 py-0.5 text-[9px] font-extrabold uppercase ${
                            inq.status === "new"
                              ? "bg-[#fce8df] text-[#c45a3a]"
                              : inq.status === "replied"
                              ? "bg-[#e4f1eb] text-[#277a67]"
                              : inq.status === "archived"
                              ? "bg-gray-100 text-gray-600"
                              : "bg-[#f0eafa] text-[#7863a7]"
                          }`}
                        >
                          {inq.status}
                        </span>
                        <ChevronRight className="h-4 w-4 text-[#7c727e]" aria-hidden />
                      </div>
                    </div>

                    <p className="text-xs text-[#524955] line-clamp-2 leading-relaxed mb-3">
                      {inq.message}
                    </p>

                    <div className="flex items-center justify-between text-[11px] text-[#6b616e] pt-2 border-t border-[#eee6dc]">
                      <span>
                        {inq.inquiry_type || "General Inquiry"}
                        {inq.budget_range ? ` \u2022 Budget: ${inq.budget_range}` : ""}
                      </span>
                      <span>{new Date(inq.created_at).toLocaleDateString()}</span>
                    </div>
                  </button>
                );
              })}
              {hasMore && nextOffset !== null && (
                <button
                  type="button"
                  disabled={loadingMore}
                  onClick={() => void loadInquiries(activeTab, searchQuery, nextOffset, true)}
                  className="w-full min-h-11 rounded-xl border border-[#e5dcd1] bg-[#fffdf8] px-4 py-2.5 text-xs font-bold text-[#211b29] hover:border-[#f36b3f] disabled:opacity-50 cursor-pointer"
                >
                  {loadingMore ? "Loading older inquiries..." : "Load more inquiries"}
                </button>
              )}
            </>
          )}
        </div>

        {/* Inquiry Detail View (5 cols on desktop; primary focus on mobile when selected) */}
        <div className={`${selectedInquiry ? "block" : "hidden lg:block"} lg:col-span-5 rounded-2xl border border-[#e5dcd1] bg-[#fffdf8] p-6 shadow-xs lg:sticky lg:top-6`}>
          {selectedInquiry ? (
            <div className="space-y-6">
              <button
                type="button"
                onClick={() => setSelectedInquiry(null)}
                className="inline-flex min-h-10 items-center gap-1.5 text-xs font-bold text-[#211b29] underline lg:hidden cursor-pointer"
              >
                <ArrowLeft className="h-3.5 w-3.5" aria-hidden />
                <span>Back to all inquiries</span>
              </button>
              <div className="flex items-center justify-between pb-4 border-b border-[#eee6dc]">
                <div>
                  <h3 className="font-editorial text-xl font-bold text-[#211b29]">
                    {selectedInquiry.sender_name}
                  </h3>
                  <a
                    href={`mailto:${selectedInquiry.sender_email}?subject=Re: Inquiry on Biolio`}
                    className="text-xs font-mono text-[#f36b3f] hover:underline flex items-center gap-1 mt-0.5"
                  >
                    <Mail className="h-3 w-3" />
                    {selectedInquiry.sender_email}
                  </a>
                </div>

                <span
                  className={`rounded px-2.5 py-1 text-[10px] font-extrabold uppercase ${
                    selectedInquiry.status === "new"
                      ? "bg-[#fce8df] text-[#c45a3a]"
                      : selectedInquiry.status === "replied"
                      ? "bg-[#e4f1eb] text-[#277a67]"
                      : selectedInquiry.status === "archived"
                      ? "bg-gray-100 text-gray-600"
                      : "bg-[#f0eafa] text-[#7863a7]"
                  }`}
                >
                  {selectedInquiry.status}
                </span>
              </div>

              {/* Metadata Badges */}
              <div className="grid grid-cols-2 gap-3 text-xs">
                <div className="rounded-lg bg-[#f4efe7] p-3">
                  <div className="text-[10px] text-[#7c727e] font-bold uppercase mb-0.5">
                    Company
                  </div>
                  <div className="font-bold text-[#211b29] truncate">
                    {selectedInquiry.sender_company || "Individual"}
                  </div>
                </div>

                <div className="rounded-lg bg-[#f4efe7] p-3">
                  <div className="text-[10px] text-[#7c727e] font-bold uppercase mb-0.5">
                    Budget
                  </div>
                  <div className="font-bold text-[#211b29] truncate">
                    {selectedInquiry.budget_range || "Not specified"}
                  </div>
                </div>
              </div>

              {/* Message Content */}
              <div>
                <div className="text-[10px] text-[#7c727e] font-bold uppercase mb-2">
                  Message Content
                </div>
                <div className="rounded-xl border border-[#e5dcd1] bg-white p-4 text-xs text-[#211b29] leading-relaxed whitespace-pre-wrap max-h-[300px] overflow-y-auto">
                  {selectedInquiry.message}
                </div>
              </div>

              {/* Actions Strip */}
              <div className="space-y-2 pt-2 border-t border-[#eee6dc]">
                <a
                  href={`mailto:${selectedInquiry.sender_email}?subject=Re: Inquiry on Biolio`}
                  onClick={() => void updateStatus(selectedInquiry.id, "replied")}
                  className="w-full min-h-11 inline-flex items-center justify-center gap-2 rounded-lg bg-[#d95024] px-4 py-2.5 text-xs font-bold text-white shadow-xs hover:bg-[#c4451b] transition-all"
                >
                  <Mail className="h-3.5 w-3.5" aria-hidden />
                  <span>Reply via Email</span>
                  <ExternalLink className="h-3 w-3" aria-hidden />
                </a>
                <p className="text-[11px] leading-relaxed text-[#6b616e]">
                  Opens your default email client so you reply directly from your own address.
                </p>

                <div className="grid grid-cols-2 gap-2">
                  {selectedInquiry.status !== "replied" && (
                    <button
                      type="button"
                      disabled={updatingId === selectedInquiry.id}
                      onClick={() => updateStatus(selectedInquiry.id, "replied")}
                      className="rounded-lg border border-[#e5dcd1] bg-white px-3 py-2 text-xs font-bold text-[#277a67] hover:bg-[#e4f1eb] cursor-pointer transition-colors"
                    >
                      Mark Replied
                    </button>
                  )}

                  {selectedInquiry.status !== "archived" ? (
                    <button
                      type="button"
                      disabled={updatingId === selectedInquiry.id}
                      onClick={() => updateStatus(selectedInquiry.id, "archived")}
                      className="rounded-lg border border-[#e5dcd1] bg-white px-3 py-2 text-xs font-bold text-[#7c727e] hover:bg-gray-100 cursor-pointer transition-colors"
                    >
                      Archive Message
                    </button>
                  ) : (
                    <button
                      type="button"
                      disabled={updatingId === selectedInquiry.id}
                      onClick={() => updateStatus(selectedInquiry.id, "read")}
                      className="rounded-lg border border-[#e5dcd1] bg-white px-3 py-2 text-xs font-bold text-[#211b29] hover:bg-gray-100 cursor-pointer transition-colors"
                    >
                      Unarchive
                    </button>
                  )}
                </div>
              </div>
            </div>
          ) : (
            <div className="py-20 text-center text-xs text-[#7c727e] space-y-2">
              <Mail className="h-8 w-8 text-[#a89bac] mx-auto" />
              <p className="font-bold text-[#211b29]">Select an inquiry</p>
              <p className="text-[11px] max-w-xs mx-auto">
                Click any message from the list to view the sender details and send an email reply.
              </p>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

