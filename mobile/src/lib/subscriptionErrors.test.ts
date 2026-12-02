import { subscriptionErrorKey } from "./subscriptionErrors";
import { translations } from "../i18n/translations";

describe("subscriptionErrorKey", () => {
  it("maps known codes to their own message", () => {
    expect(subscriptionErrorKey("effective_from_before_current_version")).toBe(
      "subscriptions.err.effective_from_before_current_version"
    );
    expect(subscriptionErrorKey("future_registrations_expectation_required")).toBe(
      "subscriptions.err.future_registrations_changed"
    );
  });

  it("never exposes an unknown or empty code", () => {
    expect(subscriptionErrorKey("some_new_code")).toBe("subscriptions.genericError");
    expect(subscriptionErrorKey(undefined)).toBe("subscriptions.genericError");
    expect(subscriptionErrorKey("TypeError: Failed to fetch")).toBe("subscriptions.err.network");
  });

  it("has an English and a Hebrew message for every mapped key", () => {
    const codes = [
      "forbidden", "subscription_not_found", "no_current_version", "concurrent_modification",
      "effective_from_before_current_version", "effective_from_required", "invalid_price", "invalid_allowance",
      "invalid_start_date", "invalid_date_range", "has_history", "freeze_overlap", "invalid_freeze_dates",
      "freeze_dates_required", "freeze_not_found", "stop_date_required", "future_registration_action_required",
      "future_registrations_changed", "subscription_has_payments", "delete_impact_changed",
      "conflicting_active_subscription", "source_subscription_not_found", "invalid_payee",
    ];
    for (const code of codes) {
      const key = subscriptionErrorKey(code);
      expect(key).not.toBe("subscriptions.genericError");
      expect((translations.en as Record<string, string>)[key]).toBeTruthy();
      expect((translations.he as Record<string, string>)[key]).toBeTruthy();
    }
  });
});
