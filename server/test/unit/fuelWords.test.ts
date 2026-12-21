import { describe, expect, it } from 'vitest';
import {
  enforceFuelStop,
  explicitFuelStop,
  looksLikeDrivingRequest,
} from '../../src/agent/fuelWords.js';

describe('explicit fuel words (R03)', () => {
  it.each([
    ['stop for gas on the way', 'gas_station'],
    ['I need petrol', 'gas_station'],
    ['diesel please', 'gas_station'],
    ['top up at a gasoline station', 'gas_station'],
    ['I need to charge my car', 'ev_charging'],
    ['find an EV charger', 'ev_charging'],
    ['stop at a charging station', 'ev_charging'],
    ['stop to refuel', null],
    ['fill up on the way', null],
    ['get fuel', null],
    ['gas or charging, whichever is closer', null],
    ['take me to Avalon Mall', null],
  ])('%s → %s', (text, expected) => {
    expect(explicitFuelStop(text)).toBe(expected);
  });

  it('only changes fuel stops, never other categories', () => {
    expect(enforceFuelStop('ev_charging', 'stop for gas')).toBe('gas_station');
    expect(enforceFuelStop('gas_station', 'charge my car on the way')).toBe('ev_charging');
    expect(enforceFuelStop('coffee', 'stop for gas')).toBe('coffee');
    expect(enforceFuelStop('ev_charging', 'refuel on the way')).toBe('ev_charging');
  });
});

describe('looksLikeDrivingRequest (R10)', () => {
  it.each([
    ['tget me to the torbay beach', true],
    ['pls drive me 2 torbay beach', true],
    ['take us to Signal Hill', true],
    ['directions to Avalon Mall', true],
    ['Fly me to Signal Hill', false],
    ['walk me to the torbay beach', false],
    ['which bus goes to the mall', false],
    ['what is the weather', false],
  ])('%s → %s', (text, expected) => {
    expect(looksLikeDrivingRequest(text)).toBe(expected);
  });
});
