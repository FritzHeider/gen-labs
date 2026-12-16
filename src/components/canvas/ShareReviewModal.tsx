"use client";

import React, { useCallback, useEffect, useState } from "react";
import {
  AlertCircle,
  Check,
  Copy,
  ExternalLink,
  Link2,
  Loader2,
  Lock,
  MessageSquare,
  Shield,
  Trash2,
  X,
} from "lucide-react";
import type { ShareLinkDto } from "@/lib/review/types";
import { studioFetch } from "@/lib/review/studio-fetch";

export interface ShareReviewModalProps {
  open: boolean;
  gridId: string | null;
  projectTitle?: string;
  onClose: () => void;
}

async function readShareError(res: Response, fallback: string): Promise<string> {
  try {
    const body: unknown = await res.json();
    if (body && typeof body === "object" && "error" in body && typeof body.error === "string") {
      return body.error;
    }
  } catch {
    // Non-JSON response
  }
  return `${fallback} (HTTP ${res.status})`;
}

export default function ShareReviewModal({
  open,
  gridId,
  projectTitle,
  onClose,
}: ShareReviewModalProps) {
  const [links, setLinks] = useState<ShareLinkDto[]>([]);
  const [loading, setLoading] = useState(false);
  const [creating, setCreating] = useState(false);
  const [revokingId, setRevokingId] = useState<string | null>(null);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const [password, setPassword] = useState("");
  const [allowComment, setAllowComment] = useState(true);
  const [expiryHours, setExpiryHours] = useState<string>("168");

  const loadLinks = useCallback(async (forGridId: string) => {
    setLoading(true);
    setError(null);
    try {
      const res = await studioFetch(`/api/grids/${encodeURIComponent(forGridId)}/share`);
      if (!res.ok) {
        throw new Error(await readShareError(res, "Failed to load share links"));
      }
      const json = (await res.json()) as { data?: ShareLinkDto[] };
      setLinks(Array.isArray(json.data) ? json.data : []);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (!open || !gridId) return;
    setPassword("");
    setAllowComment(true);
    setExpiryHours("168");
    setCopiedId(null);
    void loadLinks(gridId);
  }, [open, gridId, loadLinks]);

  if (!open || !gridId) return null;

  const handleCreate = async (event: React.FormEvent) => {
    event.preventDefault();
    if (creating) return;
    setCreating(true);
    setError(null);
    try {
      const payload: Record<string, unknown> = {
        allowComment,
      };
      if (password.trim()) {
        payload.password = password;
      }
      if (expiryHours) {
        payload.expiresInHours = Number(expiryHours);
      }
      const res = await studioFetch(`/api/grids/${encodeURIComponent(gridId)}/share`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      if (!res.ok) {
        throw new Error(await readShareError(res, "Failed to create share link"));
      }
      const json = (await res.json()) as { data: ShareLinkDto };
      setLinks((prev) => [json.data, ...prev]);
      setPassword("");
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setCreating(false);
    }
  };

  const handleRevoke = async (shareId: string) => {
    if (revokingId) return;
    setRevokingId(shareId);
    setError(null);
    try {
      const res = await studioFetch(
        `/api/grids/${encodeURIComponent(gridId)}/share/${encodeURIComponent(shareId)}`,
        { method: "DELETE" }
      );
      if (!res.ok) {
        throw new Error(await readShareError(res, "Failed to revoke share link"));
      }
      setLinks((prev) => prev.filter((item) => item.id !== shareId));
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setRevokingId(null);
    }
  };

  const handleCopy = async (link: ShareLinkDto) => {
    const fullUrl =
      typeof window !== "undefined" ? `${window.location.origin}${link.reviewPath}` : link.reviewPath;
    try {
      await navigator.clipboard.writeText(fullUrl);
      setCopiedId(link.id);
      setTimeout(() => setCopiedId((curr) => (curr === link.id ? null : curr)), 2000);
    } catch {
      setCopiedId(link.id);
    }
  };

  return (
    <div
      className="fixed inset-0 z-[60] flex items-center justify-center bg-black/75 backdrop-blur-sm p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="share-review-modal-title"
      data-testid="share-review-modal"
    >
      <div className="w-full max-w-2xl rounded-xl border border-slate-800 bg-slate-950 text-slate-100 shadow-2xl overflow-hidden">
        <div className="flex items-center justify-between px-5 py-4 border-b border-slate-800 bg-slate-900/70">
          <div className="flex items-center gap-2.5">
            <Link2 className="w-4 h-4 text-emerald-400" />
            <div>
              <h3 id="share-review-modal-title" className="text-sm font-semibold text-white">
                Client Review Share Links
              </h3>
              <p className="text-[11px] text-slate-400">
                {projectTitle ? `${projectTitle} • ` : ""}Read-only review room with spatial pin-comments & tile approvals
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close share modal"
            className="p-1.5 rounded-md text-slate-400 hover:text-white hover:bg-slate-800 cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-5 space-y-5 max-h-[80vh] overflow-y-auto">
          {error && (
            <div
              role="alert"
              className="flex items-start gap-2 rounded-lg border border-rose-500/40 bg-rose-950/50 px-3 py-2 text-xs text-rose-200"
            >
              <AlertCircle className="w-4 h-4 shrink-0 text-rose-400 mt-0.5" />
              <span>{error}</span>
            </div>
          )}

          <form onSubmit={handleCreate} className="rounded-lg border border-slate-800 bg-slate-900/50 p-4 space-y-3">
            <div className="text-xs font-semibold uppercase tracking-wider text-slate-300 flex items-center gap-1.5">
              <Shield className="w-3.5 h-3.5 text-indigo-400" />
              Create New Review Link
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <label className="block space-y-1">
                <span className="text-[11px] text-slate-400 flex items-center gap-1">
                  <Lock className="w-3 h-3" />
                  Optional Password
                </span>
                <input
                  type="password"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder="Leave blank for open access"
                  data-testid="share-password-input"
                  className="w-full rounded-md border border-slate-700 bg-slate-950 px-2.5 py-1.5 text-xs text-slate-100 placeholder:text-slate-600 focus:border-indigo-500 focus:outline-none"
                />
              </label>

              <label className="block space-y-1">
                <span className="text-[11px] text-slate-400">Link Expiration</span>
                <select
                  value={expiryHours}
                  onChange={(e) => setExpiryHours(e.target.value)}
                  data-testid="share-expiry-select"
                  className="w-full rounded-md border border-slate-700 bg-slate-950 px-2.5 py-1.5 text-xs text-slate-100 focus:border-indigo-500 focus:outline-none"
                >
                  <option value="">Never expires</option>
                  <option value="24">24 hours</option>
                  <option value="168">7 days</option>
                  <option value="720">30 days</option>
                </select>
              </label>
            </div>

            <div className="flex items-center justify-between gap-3 pt-1 flex-wrap">
              <label className="inline-flex items-center gap-2 text-xs text-slate-300 cursor-pointer">
                <input
                  type="checkbox"
                  checked={allowComment}
                  onChange={(e) => setAllowComment(e.target.checked)}
                  data-testid="share-allow-comments"
                  className="rounded border-slate-600 bg-slate-950 text-indigo-500 focus:ring-indigo-500"
                />
                <MessageSquare className="w-3.5 h-3.5 text-slate-400" />
                Allow client pin-comments
              </label>

              <button
                type="submit"
                disabled={creating}
                data-testid="share-create-submit"
                className="px-3.5 py-1.5 rounded-md bg-emerald-600 hover:bg-emerald-500 text-xs font-semibold text-white flex items-center gap-1.5 disabled:opacity-50 cursor-pointer"
              >
                {creating ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Link2 className="w-3.5 h-3.5" />}
                Generate Share Link
              </button>
            </div>
          </form>

          <div className="space-y-2">
            <div className="flex items-center justify-between">
              <h4 className="text-xs font-semibold uppercase tracking-wider text-slate-400">
                Active Review Links ({links.length})
              </h4>
              {loading && <Loader2 className="w-3.5 h-3.5 animate-spin text-slate-400" />}
            </div>

            {links.length === 0 && !loading ? (
              <div className="rounded-lg border border-dashed border-slate-800 p-4 text-center text-xs text-slate-500">
                No share links created for this grid yet.
              </div>
            ) : (
              <ul className="space-y-2" data-testid="share-links-list">
                {links.map((link) => (
                  <li
                    key={link.id}
                    className="rounded-lg border border-slate-800 bg-slate-900/60 p-3 flex flex-col sm:flex-row sm:items-center justify-between gap-3"
                  >
                    <div className="space-y-1 min-w-0">
                      <div className="flex items-center gap-2 flex-wrap">
                        <code className="text-xs font-mono text-indigo-300 truncate">{link.reviewPath}</code>
                        <span
                          className={`px-1.5 py-0.5 rounded text-[10px] font-medium border ${
                            link.passwordProtected
                              ? "bg-amber-500/10 border-amber-500/30 text-amber-300"
                              : "bg-slate-800 border-slate-700 text-slate-300"
                          }`}
                        >
                          {link.passwordProtected ? "Password Protected" : "Open Link"}
                        </span>
                        <span
                          className={`px-1.5 py-0.5 rounded text-[10px] font-medium border ${
                            link.allowComment
                              ? "bg-emerald-500/10 border-emerald-500/30 text-emerald-300"
                              : "bg-slate-800 border-slate-700 text-slate-400"
                          }`}
                        >
                          {link.allowComment ? "Comments On" : "Comments Off"}
                        </span>
                        {link.expired && (
                          <span className="px-1.5 py-0.5 rounded text-[10px] font-medium bg-rose-500/15 border border-rose-500/40 text-rose-300">
                            Expired
                          </span>
                        )}
                      </div>
                      <div className="text-[10px] text-slate-500">
                        Created {new Date(link.createdAt).toLocaleString()}
                        {link.expiresAt ? ` • Expires ${new Date(link.expiresAt).toLocaleString()}` : " • Never expires"}
                      </div>
                    </div>

                    <div className="flex items-center gap-1.5 shrink-0">
                      <button
                        type="button"
                        onClick={() => void handleCopy(link)}
                        data-testid={`share-copy-${link.id}`}
                        className="px-2.5 py-1 rounded bg-slate-800 hover:bg-slate-700 border border-slate-700 text-[11px] text-slate-200 flex items-center gap-1 cursor-pointer"
                      >
                        {copiedId === link.id ? <Check className="w-3 h-3 text-emerald-400" /> : <Copy className="w-3 h-3" />}
                        {copiedId === link.id ? "Copied" : "Copy"}
                      </button>
                      <a
                        href={link.reviewPath}
                        target="_blank"
                        rel="noreferrer"
                        data-testid={`share-open-${link.id}`}
                        className="px-2.5 py-1 rounded bg-indigo-600/20 hover:bg-indigo-600/30 border border-indigo-500/40 text-[11px] text-indigo-200 flex items-center gap-1"
                      >
                        <ExternalLink className="w-3 h-3" />
                        Open
                      </a>
                      <button
                        type="button"
                        onClick={() => void handleRevoke(link.id)}
                        disabled={revokingId === link.id}
                        data-testid={`share-revoke-${link.id}`}
                        title="Revoke link"
                        className="px-2 py-1 rounded bg-rose-950/60 hover:bg-rose-900/70 border border-rose-500/30 text-[11px] text-rose-300 flex items-center gap-1 disabled:opacity-40 cursor-pointer"
                      >
                        {revokingId === link.id ? (
                          <Loader2 className="w-3 h-3 animate-spin" />
                        ) : (
                          <Trash2 className="w-3 h-3" />
                        )}
                        Revoke
                      </button>
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
