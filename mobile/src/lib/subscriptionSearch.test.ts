import { matchesSubscriptionSearch } from "./subscriptionSearch";

const yuval = { phone: "055-972-4658", username: "yuvalf", familyName: "יובל ומעיין פוקס" };

describe("matchesSubscriptionSearch", () => {
  it("finds a Latin-named account by its Hebrew family name", () => {
    expect(matchesSubscriptionSearch("Yuval Fuchs", yuval, "יובל")).toBe(true);
    expect(matchesSubscriptionSearch("Yuval Fuchs", yuval, "פוקס")).toBe(true);
  });
  it("matches name and username case-insensitively", () => {
    expect(matchesSubscriptionSearch("Yuval Fuchs", yuval, "fuchs")).toBe(true);
    expect(matchesSubscriptionSearch("Yuval Fuchs", yuval, "YUVALF")).toBe(true);
  });
  it("matches phone digits only for a numeric query of 3+ digits", () => {
    expect(matchesSubscriptionSearch("Yuval Fuchs", yuval, "9724")).toBe(true);
    expect(matchesSubscriptionSearch("Yuval Fuchs", yuval, "055 972")).toBe(true);
    expect(matchesSubscriptionSearch("Yuval Fuchs", yuval, "97")).toBe(false);
    expect(matchesSubscriptionSearch("Yuval Fuchs", yuval, "a972")).toBe(false);
  });
  it("works without extra info", () => {
    expect(matchesSubscriptionSearch("נועה לוי", undefined, "נועה")).toBe(true);
    expect(matchesSubscriptionSearch("נועה לוי", undefined, "123")).toBe(false);
  });
});
