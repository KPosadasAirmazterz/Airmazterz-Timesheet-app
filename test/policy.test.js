import assert from "node:assert/strict";
import test from "node:test";
import { captureLocation } from "../public/location.js";
import { isSunday, isValidISODate, snapToSunday } from "../public/shared/dates.js";
import { hoursBetween, splitRegularOvertime, summarizePunches } from "../server/hours.js";
import { normalizeLocation } from "../server/location.js";
import { chicagoDate, weekEndingForInstant } from "../server/time.js";

test("week ending snaps to Sunday and Central Time dates stay on the local day", () => {
  assert.equal(isSunday("2026-12-13"), true);
  assert.equal(isSunday("2026-12-09"), false);
  assert.equal(isValidISODate("2026-02-31"), false);
  assert.equal(snapToSunday("2026-12-09"), "2026-12-13");
  assert.equal(snapToSunday("2026-12-07"), "2026-12-13");
  assert.equal(snapToSunday("2026-12-13"), "2026-12-13");
  assert.equal(chicagoDate("2026-12-10T05:30:00.000Z"), "2026-12-09");
  assert.equal(weekEndingForInstant(new Date("2026-12-09T18:00:00.000Z")), "2026-12-13");
});

test("weekly overtime starts after 40 hours and overnight stays on the clock-in day", () => {
  assert.equal(hoursBetween("2026-12-07T14:00:00.000Z", "2026-12-07T22:00:00.000Z"), 8);
  assert.deepEqual(splitRegularOvertime(40), { regular: 40, overtime: 0, total: 40 });
  assert.deepEqual(splitRegularOvertime(40.01), { regular: 40, overtime: 0.01, total: 40.01 });
  assert.deepEqual(splitRegularOvertime(48), { regular: 40, overtime: 8, total: 48 });

  const overnight = summarizePunches(
    [
      {
        id: "night",
        clock_in_at: "2026-12-06T04:00:00.000Z",
        clock_out_at: "2026-12-06T12:00:00.000Z",
        hours: 8,
      },
    ],
    "2026-12-06",
  );
  assert.equal(overnight.days.find((day) => day.date === "2026-12-05").hours, 8);
  assert.equal(overnight.days.find((day) => day.date === "2026-12-06").hours, 0);
  assert.equal(overnight.total, 8);
  assert.equal(overnight.overtime, 0);
});

test("GPS tries twice, reuses a fix under two minutes, and keeps latitude 0", async () => {
  let calls = 0;
  const fresh = await captureLocation({
    getPosition: async () => {
      calls += 1;
      if (calls === 1) throw { code: 2 };
      return { coords: { latitude: 32.1, longitude: -96.2, accuracy: 8 } };
    },
    getCache: () => null,
    setCache() {},
    now: () => Date.parse("2026-12-09T18:00:00.000Z"),
  });
  assert.equal(calls, 2);
  assert.equal(fresh.status, "captured");
  assert.equal(fresh.reused, false);
  assert.equal(fresh.latitude, 32.1);

  const cached = {
    latitude: 32.7,
    longitude: -96.8,
    accuracy: 10,
    capturedAt: "2026-12-09T18:00:00.000Z",
  };
  let deniedCalls = 0;
  const reused = await captureLocation({
    getPosition: async () => {
      deniedCalls += 1;
      throw { code: 1 };
    },
    getCache: () => cached,
    setCache() {},
    now: () => Date.parse("2026-12-09T18:01:30.000Z"),
  });
  assert.equal(deniedCalls, 2);
  assert.equal(reused.reused, true);
  assert.equal(reused.latitude, 32.7);

  const stale = await captureLocation({
    getPosition: async () => {
      throw { code: 3 };
    },
    getCache: () => cached,
    setCache() {},
    now: () => Date.parse("2026-12-09T18:02:00.000Z"),
  });
  assert.equal(stale.status, "no_location");
  assert.equal(stale.reason, "GPS request timed out.");
  assert.equal(stale.latitude, null);

  const equator = await captureLocation({
    getPosition: async () => ({ coords: { latitude: 0, longitude: 0, accuracy: 4 } }),
    getCache: () => null,
    setCache() {},
    now: () => Date.parse("2026-12-09T18:00:00.000Z"),
  });
  assert.equal(equator.status, "captured");
  assert.equal(equator.latitude, 0);
  assert.equal(equator.longitude, 0);
});

test("server stores a no-location reason and does not treat 0,0 as missing", () => {
  const zero = normalizeLocation({
    status: "captured",
    latitude: 0,
    longitude: 0,
    accuracy: 5,
    capturedAt: "2026-12-09T18:00:00.000Z",
  });
  assert.equal(zero.status, "captured");
  assert.equal(zero.latitude, 0);
  assert.equal(zero.longitude, 0);

  const denied = normalizeLocation({
    status: "no_location",
    reason: "GPS permission was denied.",
    latitude: null,
    longitude: null,
  });
  assert.equal(denied.status, "no_location");
  assert.equal(denied.reason, "GPS permission was denied.");
  assert.equal(denied.latitude, null);

  const invalid = normalizeLocation({ status: "captured", latitude: 99, longitude: 10 });
  assert.equal(invalid.status, "no_location");
  assert.equal(invalid.reason, "GPS reading was invalid.");
});
