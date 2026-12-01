import React, { act } from "react";
import { createRoot } from "react-dom/client";
import FileDropzone from "../FileDropzone";

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

test("accepts files dropped onto the upload area", async () => {
  const onFiles = jest.fn();
  const host = document.createElement("div");
  document.body.appendChild(host);
  const root = createRoot(host);
  const file = new File(["survey"], "survey.csv", { type: "text/csv" });

  await act(async () => root.render(<FileDropzone onFiles={onFiles}><span>Choose file</span></FileDropzone>));
  const zone = host.firstChild;
  const event = new Event("drop", { bubbles: true, cancelable: true });
  Object.defineProperty(event, "dataTransfer", { value: { types: ["Files"], files: [file] } });

  await act(async () => zone.dispatchEvent(event));

  expect(onFiles).toHaveBeenCalledWith([file]);
  await act(async () => root.unmount());
  host.remove();
});
