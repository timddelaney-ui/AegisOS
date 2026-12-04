import React, { useEffect, useId, useMemo, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import { Search } from "lucide-react";
import { searchRegistry } from "../../config/toolRegistry";
import { useAuth } from "../../context/AuthContext";
import { useTier } from "../../context/TierContext";

export const SEARCH_INPUT_ID = "global-search-input";

/** Runs a registry entry: opens a dialog/action, prompts for an upgrade, or navigates. */
export function useRegistryAction() {
  const navigate = useNavigate();
  const { canAccess, promptUpgrade } = useTier();
  return (item) => {
    if (item.feature && !canAccess(item.feature)) promptUpgrade(item.feature);
    else if (item.route === "#redeem") document.dispatchEvent(new CustomEvent("open-redeem"));
    else if (item.route === "#feedback") document.dispatchEvent(new CustomEvent("open-feedback"));
    else if (item.route === "#training") navigate("/more", { state: { openTool: "training" } });
    else navigate(item.route);
  };
}

// Combobox over the tool registry: same tools, roles and plan checks as the More screen.
export default function GlobalSearch() {
  const { user } = useAuth();
  const { canAccess, hidesCompletely } = useTier();
  const run = useRegistryAction();
  const [query, setQuery] = useState("");
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);
  const listId = useId();
  const inputRef = useRef(null);
  const results = useMemo(() => searchRegistry({ query, user, canAccess, hidesCompletely }).slice(0, 8), [query, user, canAccess, hidesCompletely]);
  const showList = open && query.trim().length > 0;

  useEffect(() => setActive(0), [query]);

  const choose = (item) => {
    if (!item) return;
    setQuery("");
    setOpen(false);
    inputRef.current?.blur();
    run(item);
  };
  const onKeyDown = (event) => {
    if (event.key === "ArrowDown") { event.preventDefault(); setOpen(true); setActive((i) => Math.min(i + 1, Math.max(results.length - 1, 0))); }
    else if (event.key === "ArrowUp") { event.preventDefault(); setActive((i) => Math.max(i - 1, 0)); }
    else if (event.key === "Enter") { event.preventDefault(); choose(results[active]); }
    else if (event.key === "Escape") { setQuery(""); setOpen(false); }
  };

  return (
    <div className="app-search" role="search">
      <label htmlFor={SEARCH_INPUT_ID} className="sr-only">Search tools</label>
      <Search size={16} aria-hidden="true" className="app-search-icon" />
      <input
        id={SEARCH_INPUT_ID} ref={inputRef} type="search" role="combobox" autoComplete="off"
        aria-expanded={showList} aria-controls={listId} aria-autocomplete="list"
        aria-activedescendant={showList && results[active] ? `${listId}-${active}` : undefined}
        aria-keyshortcuts="/"
        className="app-search-input" placeholder="Search tools  ( / )" value={query}
        onChange={(event) => { setQuery(event.target.value); setOpen(true); }}
        onFocus={() => setOpen(true)} onBlur={() => setOpen(false)} onKeyDown={onKeyDown}
      />
      {showList && (
        <ul id={listId} role="listbox" aria-label="Search results" className="app-search-list">
          {results.map((item, index) => {
            const Icon = item.icon;
            const locked = item.feature && !canAccess(item.feature);
            return (
              <li key={item.id} id={`${listId}-${index}`} role="option" aria-selected={index === active}
                className="app-search-option" data-active={index === active || undefined}
                onMouseDown={(event) => { event.preventDefault(); choose(item); }} onMouseEnter={() => setActive(index)}>
                {Icon && <Icon size={16} aria-hidden="true" />}
                <span className="flex-1">{item.title}</span>
                {locked && <small>Upgrade</small>}
                {item.kind === "action" && <small>Action</small>}
              </li>
            );
          })}
          {!results.length && <li role="option" aria-selected="false" aria-disabled="true" className="app-search-option">No matching tools</li>}
        </ul>
      )}
    </div>
  );
}
