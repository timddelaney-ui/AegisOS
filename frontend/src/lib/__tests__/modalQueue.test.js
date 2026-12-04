import React, { act, useState } from "react";
import { createRoot } from "react-dom/client";
import { useModalSlot } from "../modalQueue";

const Slot = ({ id, priority, open }) => {
  const show = useModalSlot(id, priority, open);
  return show ? <div data-testid={id} /> : null;
};

describe("useModalSlot", () => {
  let container;
  let root;
  beforeEach(() => {
    global.IS_REACT_ACT_ENVIRONMENT = true;
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
  });
  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    delete global.IS_REACT_ACT_ENVIRONMENT;
  });
  const shown = () => [...container.querySelectorAll("[data-testid]")].map((el) => el.dataset.testid);

  test("only the highest-priority dialog shows, the next one waits its turn", () => {
    let setSafety;
    const App = () => {
      const [safety, set] = useState(true);
      setSafety = set;
      return (
        <>
          <Slot id="tutorial" priority={1} open />
          <Slot id="safety" priority={0} open={safety} />
          <Slot id="greeting" priority={2} open />
        </>
      );
    };
    act(() => root.render(<App />));
    expect(shown()).toEqual(["safety"]);
    act(() => setSafety(false));
    expect(shown()).toEqual(["tutorial"]);
  });

  test("a dialog that does not want to open never blocks others", () => {
    act(() => root.render(<><Slot id="a" priority={0} open={false} /><Slot id="b" priority={5} open /></>));
    expect(shown()).toEqual(["b"]);
  });
});
