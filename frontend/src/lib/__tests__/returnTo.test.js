import { safeReturnPath, rememberReturnTo, takeReturnTo } from "../returnTo";

describe("returnTo", () => {
  beforeEach(() => sessionStorage.clear());

  test.each([
    ["/timecards", "/timecards"],
    ["/crew-admin?tab=roles#top", "/crew-admin?tab=roles#top"],
  ])("accepts in-app path %s", (input, expected) => {
    expect(safeReturnPath(input)).toBe(expected);
  });

  test.each(["//evil.example", "https://evil.example", "/\\evil", "javascript:alert(1)", "/login", "/", "/payment/success", "", null, undefined])(
    "rejects %p so it can never become an open redirect",
    (input) => expect(safeReturnPath(input)).toBeNull(),
  );

  test("remembers a destination once, then falls back", () => {
    rememberReturnTo("/timecards");
    expect(takeReturnTo("/job")).toBe("/timecards");
    expect(takeReturnTo("/job")).toBe("/job");
  });

  test("ignores unsafe destinations", () => {
    rememberReturnTo("//evil.example");
    expect(takeReturnTo("/job")).toBe("/job");
  });
});
