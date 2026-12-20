import { describe, expect, it } from 'vitest';
import { deadlineFromText } from '../../src/domain/deadlineText.js';

describe('deadlineFromText (R02: the AI request deadline carried into the manual planner)', () => {
  it.each([
    [
      'Take me to the mall, I need to be there by 5:30 pm',
      { kind: 'clock', time: '17:30', day: 'today' },
    ],
    ['drive to Signal Hill by 6pm', { kind: 'clock', time: '18:00', day: 'today' }],
    ['get me to work before 9 a.m. tomorrow', { kind: 'clock', time: '09:00', day: 'tomorrow' }],
    ['to the airport by 17:45', { kind: 'clock', time: '17:45', day: 'today' }],
    ['by 12 am', { kind: 'clock', time: '00:00', day: 'today' }],
    ['I need to be there in 30 minutes', { kind: 'relative', minutes: 30 }],
    ['arrive within 1 hour', { kind: 'relative', minutes: 60 }],
    ['the trip should take no more than 45 minutes', { kind: 'duration', minutes: 45 }],
    ['it must take under 2 hours', { kind: 'duration', minutes: 120 }],
  ])('%s', (text, expected) => {
    expect(deadlineFromText(text)).toEqual(expected);
  });

  it.each([
    ['Head to the mall, and I need gas on the way'],
    ['be there by 5'], // morning or evening? the user decides
    ['by 5:30'], // same
    ['stop for 10 minutes at the pharmacy'],
    ['by 5 pm, or in 20 minutes if possible'], // two deadlines: not guessed
    ['in 3000 minutes'], // outside the manual planner's range
    ['by 13 pm'],
  ])('leaves it empty: %s', (text) => {
    expect(deadlineFromText(text)).toBeNull();
  });
});
