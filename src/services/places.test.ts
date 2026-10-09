import { describe, expect, it } from "vitest";
import { resolvePlace, searchPlaces } from "./places.js";

describe("self-hosted city search", () => {
  it("returns canonical Meerut and Uttar Pradesh", () => {
    const city = searchPlaces("meerut")[0]!;
    expect(city.label).toBe("Meerut, Uttar Pradesh, India");
    expect(city.billingAdministrativeArea).toBe("UTTAR PRADESH");
    expect(resolvePlace(city.id)).toEqual(city);
  });
  it("ranks exact names over longer matches", () => {
    expect(searchPlaces("Delhi")[0]?.city).toBe("Delhi");
  });
  it("includes international cities without assigning an Indian billing state", () => {
    const city = searchPlaces("London").find(place => place.countryCode === "GB");
    expect(city).toBeDefined();
    expect(city?.billingAdministrativeArea).toBeNull();
  });
  it("supports aliases and accent-insensitive input", () => {
    expect(searchPlaces("Bangalore").some(place => /Bangalore|Bengaluru/.test(place.city))).toBe(true);
    expect(searchPlaces("Sao Paulo").some(place => place.countryCode === "BR")).toBe(true);
  });
  it("bounds queries and results without regex execution", () => {
    expect(searchPlaces("a")).toEqual([]);
    expect(searchPlaces("x".repeat(81))).toEqual([]);
    expect(searchPlaces("(.*)+$")).toEqual([]);
    expect(searchPlaces("new").length).toBeLessThanOrEqual(8);
    expect(resolvePlace("not-a-city")).toBeUndefined();
  });
});
