import { useEffect, useSyncExternalStore } from "react";

// Auto-opening dialogs (safety notice, plan tutorial, manager greeting, tour)
// must not stack. Each one registers here and only the lowest priority number
// that wants to be open is allowed to render; the rest wait their turn.
const wants = new Map();
const listeners = new Set();
let version = 0;

const emit = () => {
  version += 1;
  listeners.forEach((listener) => listener());
};
const subscribe = (listener) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};
const getVersion = () => version;

const activeSlot = () => {
  let best = null;
  wants.forEach((priority, id) => {
    if (best === null || priority < best.priority) best = { id, priority };
  });
  return best ? best.id : null;
};

export function useModalSlot(id, priority, wantsOpen) {
  useEffect(() => {
    if (wantsOpen) wants.set(id, priority);
    else wants.delete(id);
    emit();
    return () => {
      wants.delete(id);
      emit();
    };
  }, [id, priority, wantsOpen]);
  useSyncExternalStore(subscribe, getVersion, getVersion);
  return Boolean(wantsOpen) && activeSlot() === id;
}
