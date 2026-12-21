/**
 * The kind of fuel stop the user explicitly asked for, read from their own words (R03).
 *
 * "gas", "gasoline", "petrol", "diesel" ask for a gas station; "charge", "charging",
 * "charger", "EV" ask for a charging station. Only a request that names exactly one
 * kind counts: "fuel", "refuel" or "fill up" name no kind (the saved fuel type then
 * applies), and a request naming both is left to the model. The backend enforces the
 * result, so a saved preference can never override what the user said for this trip.
 */
export type FuelStop = 'gas_station' | 'ev_charging';

const GAS = /\b(gas|gasoline|petrol|diesel)\b/i;
const CHARGE = /\b(charg(e|es|ing)|chargers?|ev|e\.v\.|supercharger)\b/i;

export function explicitFuelStop(userText: string): FuelStop | null {
  const gas = GAS.test(userText);
  const charge = CHARGE.test(userText);
  if (gas === charge) return null;
  return gas ? 'gas_station' : 'ev_charging';
}

/** The stop category to use: the user's explicit kind wins over another fuel kind. */
export function enforceFuelStop<C extends string>(category: C, userText: string): C | FuelStop {
  if (category !== 'gas_station' && category !== 'ev_charging') return category;
  return explicitFuelStop(userText) ?? category;
}

const TAKE_ME =
  /\b(?:\w*get|take|bring|drive|driving|navigate|directions|route|head(?:ing)?|go)\b.*\b(?:to|2)\b|\b(?:me|us)\s+(?:to|2)\b/i;
const OTHER_MODE =
  /\b(fly|flying|flight|plane|walk|walking|hike|hiking|bike|biking|cycle|cycling|bus|train|ferry|boat|sail|swim|transit)\b/i;

/**
 * True when the request reads as "take me somewhere" without naming another way to
 * travel (R10). Used only to decide whether one refusal deserves a second look;
 * the model can still refuse again.
 */
export function looksLikeDrivingRequest(userText: string): boolean {
  return TAKE_ME.test(userText) && !OTHER_MODE.test(userText);
}
