import {
  DEFAULT_LINK_FORM, buildLinkPayload, canOfferCreateLink, copyText, describeLinkError, expiryPhrase, shareLink, validateLinkForm,
} from "../shareLink";

describe("validateLinkForm", () => {
  it("accepts the defaults", () => {
    expect(validateLinkForm(DEFAULT_LINK_FORM)).toEqual({});
  });

  it("requires a link name and gives a specific message", () => {
    expect(validateLinkForm({ ...DEFAULT_LINK_FORM, label: "   " }).label).toMatch(/Enter a name/);
    expect(validateLinkForm({ ...DEFAULT_LINK_FORM, label: "x".repeat(81) }).label).toMatch(/80 characters.*now 81/);
    expect(validateLinkForm({ ...DEFAULT_LINK_FORM, label: "a\nb" }).label).toMatch(/line breaks/);
  });

  it("only checks the crew name when a crew has to be created", () => {
    expect(validateLinkForm(DEFAULT_LINK_FORM, { needsTeam: false, teamName: "" })).toEqual({});
    expect(validateLinkForm(DEFAULT_LINK_FORM, { needsTeam: true, teamName: "" }).teamName).toMatch(/Enter a crew name/);
    expect(validateLinkForm(DEFAULT_LINK_FORM, { needsTeam: true, teamName: "A" }).teamName).toMatch(/at least 2/);
    expect(validateLinkForm(DEFAULT_LINK_FORM, { needsTeam: true, teamName: "Rig 12 crew" })).toEqual({});
  });

  it("rejects values outside the advanced options", () => {
    expect(validateLinkForm({ ...DEFAULT_LINK_FORM, ttlHours: 5 }).ttlHours).toBeTruthy();
    expect(validateLinkForm({ ...DEFAULT_LINK_FORM, mode: "admin" }).mode).toBeTruthy();
    expect(validateLinkForm({ ...DEFAULT_LINK_FORM, scope: "wellbore" }).scope).toBeTruthy();
    expect(validateLinkForm({ ...DEFAULT_LINK_FORM, scope: "wellbore" }, { scopeFixed: true })).toEqual({});
  });
});

describe("buildLinkPayload", () => {
  it("trims the label and lets page context win", () => {
    const payload = buildLinkPayload({ ...DEFAULT_LINK_FORM, label: "  Acme  " }, { scope: "wellbore", surveyId: "s1", rigId: "CT-UNIT-01" });
    expect(payload).toEqual({ label: "Acme", ttl_hours: 168, scope: "wellbore", mode: "readonly", target_id: null, rig_id: "CT-UNIT-01", reel_id: null, survey_id: "s1" });
  });
});

describe("describeLinkError", () => {
  const err = (status, detail) => ({ response: { status, data: { detail } } });
  it("explains offline and server problems", () => {
    expect(describeLinkError({}).message).toMatch(/offline/);
    expect(describeLinkError(err(500)).message).toMatch(/couldn't create the link/);
    expect(describeLinkError(err(500), "team").message).toMatch(/couldn't create your crew/);
    expect(describeLinkError(err(429)).message).toMatch(/Too many requests/);
  });
  it("points plan and role errors at the right next step", () => {
    expect(describeLinkError(err(403, "This feature requires CT Field Workbook Pro or higher.")).action).toBe("pricing");
    expect(describeLinkError(err(403, "Supervisor or Management role required")).action).toBe("team");
    expect(describeLinkError(err(401)).action).toBe("login");
    expect(describeLinkError(err(400, "No team.")).action).toBe("team-name");
  });
});

describe("sharing", () => {
  afterEach(() => { delete navigator.share; delete navigator.clipboard; });

  it("uses the Web Share API when it exists", async () => {
    navigator.share = jest.fn().mockResolvedValue();
    expect(await shareLink({ url: "https://x/share/t", title: "Client view" })).toBe("shared");
    expect(navigator.share).toHaveBeenCalledWith(expect.objectContaining({ url: "https://x/share/t" }));
  });

  it("treats a dismissed share sheet as cancelled, not as an error", async () => {
    navigator.share = jest.fn().mockRejectedValue(Object.assign(new Error("x"), { name: "AbortError" }));
    expect(await shareLink({ url: "u", title: "t" })).toBe("cancelled");
  });

  it("falls back to the clipboard on desktop", async () => {
    Object.defineProperty(navigator, "clipboard", { value: { writeText: jest.fn().mockResolvedValue() }, configurable: true });
    expect(await shareLink({ url: "https://x/share/t", title: "t" })).toBe("copied");
    expect(navigator.clipboard.writeText).toHaveBeenCalledWith("https://x/share/t");
  });

  it("reports failure when nothing can copy", async () => {
    document.execCommand = jest.fn().mockReturnValue(false);
    expect(await copyText("abc")).toBe(false);
  });
});

describe("canOfferCreateLink", () => {
  it("offers links to supervisors and to users who can bootstrap a crew, never to guests or crew on a team", () => {
    expect(canOfferCreateLink({ team_id: "t" }, { isSupervisor: true, isGuest: false })).toBe(true);
    expect(canOfferCreateLink({ team_id: null }, { isSupervisor: false, isGuest: false })).toBe(true);
    expect(canOfferCreateLink({ team_id: "t" }, { isSupervisor: false, isGuest: false })).toBe(false);
    expect(canOfferCreateLink({ team_id: null }, { isSupervisor: false, isGuest: true })).toBe(false);
    expect(canOfferCreateLink(null, { isSupervisor: true, isGuest: false })).toBe(false);
  });
  it("phrases expiry", () => {
    expect(expiryPhrase(0)).toBe("Never expires");
    expect(expiryPhrase(168)).toBe("Expires in 7 days");
  });
});
