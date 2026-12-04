import React from "react";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "../ui/dialog";
import { SHORTCUTS } from "./useShellShortcuts";

// Radix Dialog traps focus, closes on Escape and returns focus to the control that opened it.
export default function ShortcutsDialog({ open, onOpenChange, canCreateLink = true }) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent data-testid="shortcuts-dialog">
        <DialogHeader>
          <DialogTitle>Keyboard shortcuts</DialogTitle>
          <DialogDescription>Shortcuts are off while you type in a field or a dialog is open.</DialogDescription>
        </DialogHeader>
        <dl className="grid grid-cols-[auto_1fr] gap-x-6 gap-y-2 text-sm">
          {SHORTCUTS.filter(({ keys }) => canCreateLink || keys !== "n").map(({ keys, label }) => (
            <React.Fragment key={keys}><dt><kbd className="rounded border px-1.5 py-0.5 font-mono text-xs">{keys}</kbd></dt><dd>{label}</dd></React.Fragment>
          ))}
        </dl>
      </DialogContent>
    </Dialog>
  );
}
