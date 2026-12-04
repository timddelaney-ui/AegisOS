import { useEffect } from "react";
import { installModalA11y } from "../../lib/modalA11y";

/** Mounted once at the app root; renders nothing. */
export default function ModalA11y() {
  useEffect(() => installModalA11y(document), []);
  return null;
}
