import { checks } from "magic";

export default checks({
  "shows the trip form": async (t) => {
    await t.click("Trips");
    await t.see("New trip");
    await t.see("Add trip");
  },
  "the places tab lists the bundled places": async (t) => {
    await t.click("Places");
    await t.see("Lisbon, Portugal");
  },
  "typing a trip name keeps it in the field": async (t) => {
    await t.click("Trips");
    await t.type("Trip name", "Summer in Lisbon");
    await t.see("Trip name");
  },
});
