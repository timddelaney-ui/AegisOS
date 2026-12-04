import React, { useEffect, useState } from "react";
import { useParams, useNavigate, Link } from "react-router-dom";
import axios from "axios";
import { API } from "../context/AuthContext";
import { Loader2, AlertTriangle } from "lucide-react";

export default function ShareRedeemPage() {
  const { token } = useParams();
  const nav = useNavigate();
  const [error, setError] = useState(null);
  const [label, setLabel] = useState("");

  useEffect(() => {
    let cancelled = false;
    let timer;
    (async () => {
      try {
        const r = await axios.get(`${API}/share/${token}`, { withCredentials: true });
        if (cancelled) return;
        setLabel(r.data?.label || "");
        timer = setTimeout(() => nav(r.data?.redirect || "/live-ops", { replace: true }), 500);
      } catch (e) {
        if (cancelled) return;
        const status = e.response?.status;
        setError(
          e.response?.data?.detail
          || (status ? "This link is invalid or has expired." : "Could not reach the server. Check your connection and try again."),
        );
      }
    })();
    return () => { cancelled = true; clearTimeout(timer); };
  }, [token, nav]);

  return (
    <div className="min-h-screen bg-[#0D1A24] text-white flex items-center justify-center p-6">
      <div className="bg-white/5 border border-white/10 rounded-xl p-6 max-w-sm text-center" role={error ? "alert" : "status"}>
        {!error ? (
          <>
            <Loader2 className="w-10 h-10 mx-auto mb-3 animate-spin text-amber-300" aria-hidden="true" />
            <h1 className="text-lg font-bold">Opening read-only view</h1>
            {label && <p className="text-sm text-white/70 mt-1">{label}</p>}
            <p className="text-xs text-white/70 mt-3">Redirecting to the shared field mirror…</p>
          </>
        ) : (
          <>
            <AlertTriangle className="w-10 h-10 mx-auto mb-3 text-red-400" />
            <h1 className="text-lg font-bold">This link can't be opened</h1>
            <p className="text-sm text-white/80 mt-1">{error}</p>
            <p className="text-xs text-white/70 mt-3">Ask the person who sent it for a fresh link.</p>
            <div className="mt-4 flex flex-col gap-2">
              <button type="button" onClick={() => window.location.reload()} className="min-h-11 rounded bg-white text-[#0D1A24] font-semibold text-sm">Try again</button>
              <Link to="/login" className="min-h-11 inline-flex items-center justify-center rounded border border-white/30 text-white font-semibold text-sm">Sign in to CoilAegis</Link>
            </div>
          </>
        )}
      </div>
    </div>
  );
}
