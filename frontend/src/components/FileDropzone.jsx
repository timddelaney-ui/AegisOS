import React, { useState } from "react";

export default function FileDropzone({ onFiles, className = "", children, ...props }) {
  const [dragging, setDragging] = useState(false);

  const handleDrag = (event) => {
    const types = Array.from(event.dataTransfer?.types || []);
    if (!types.includes("Files")) return;
    event.preventDefault();
    event.stopPropagation();
    setDragging(true);
  };

  const handleDrop = (event) => {
    event.preventDefault();
    event.stopPropagation();
    setDragging(false);
    const files = Array.from(event.dataTransfer?.files || []);
    if (files.length) onFiles(files);
  };

  return (
    <div
      {...props}
      className={`relative ${className} ${dragging ? "ring-2 ring-[#C44A08] ring-offset-2" : ""}`}
      onDragEnter={handleDrag}
      onDragOver={handleDrag}
      onDragLeave={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget)) setDragging(false);
      }}
      onDrop={handleDrop}
    >
      {children}
      {dragging && (
        <div className="pointer-events-none absolute inset-0 z-10 flex items-center justify-center rounded bg-white/90 text-sm font-bold text-[#8A3000]" aria-live="polite">
          Drop files to upload
        </div>
      )}
    </div>
  );
}
