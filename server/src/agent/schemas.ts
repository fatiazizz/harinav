import { z } from 'zod';
import { STOP_CATEGORIES } from '../domain/stopDurations.js';

/**
 * What the AI model may send us, defined twice on purpose:
 * - a JSON schema given to OpenAI (strict mode: every field required,
 *   `null` for "not stated", no extra fields), and
 * - a Zod schema the backend uses to validate what actually came back
 *   (FR-18, FR-19). The model output is never trusted without this check.
 *
 * The model only ever sees and returns references such as `place:3` and
 * `route:1`, or the token CURRENT_LOCATION — never coordinates or IDs.
 */

export const SEARCH_CATEGORIES = STOP_CATEGORIES.filter((c) => c !== 'other');

const PLACE_REF = '^place:[0-9]{1,3}$';
const ROUTE_REF = '^route:[0-9]{1,3}$';
const ORIGIN_REF = '^(CURRENT_LOCATION|place:[0-9]{1,3})$';

const placeRef = z.string().regex(new RegExp(PLACE_REF));
const routeRef = z.string().regex(new RegExp(ROUTE_REF));
const originRef = z.string().regex(new RegExp(ORIGIN_REF));
/**
 * A short kind of place in plain words ("ice cream shop"). Letters, digits, spaces and a
 * few joining characters only: it becomes a Google search text, nothing else.
 */
const KEYWORD = z
  .string()
  .trim()
  .min(2)
  .max(40)
  .regex(/^[\p{L}\p{N}][\p{L}\p{N} '&-]*$/u, 'plain words only');

/** The user's own words for a place, e.g. "coffee", "Avalon Mall". */
const label = z.string().trim().min(1).max(80);

const nullable = (schema: Record<string, unknown>) => ({ anyOf: [schema, { type: 'null' }] });
const obj = (properties: Record<string, unknown>) => ({
  type: 'object',
  properties,
  required: Object.keys(properties),
  additionalProperties: false,
});

// ---------------------------------------------------------------- time specs
const TimeSpecJson = obj({
  kind: { type: 'string', enum: ['relative', 'clock', 'duration'] },
  minutes: nullable({
    type: 'integer',
    description:
      'For kind=relative: minutes from now. For kind=duration: the longest the whole trip may take.',
  }),
  time: nullable({
    type: 'string',
    pattern: '^([01][0-9]|2[0-3]):[0-5][0-9]$',
    description: 'For kind=clock: 24-hour local time HH:MM.',
  }),
  day: nullable({ type: 'string', enum: ['today', 'tomorrow'] }),
});
export const TimeSpecSchema = z
  .strictObject({
    kind: z.enum(['relative', 'clock', 'duration']),
    minutes: z.number().int().min(0).max(10_080).nullable(),
    time: z
      .string()
      .regex(/^([01]\d|2[0-3]):[0-5]\d$/)
      .nullable(),
    day: z.enum(['today', 'tomorrow']).nullable(),
  })
  .refine(
    (t) => (t.kind === 'clock' ? t.time !== null && t.day !== null : t.minutes !== null),
    'relative and duration need minutes; clock needs time and day',
  );

// ---------------------------------------------------------------- tools
export const ToolArgs = {
  geocode_place: z.strictObject({
    query: z.string().trim().min(1).max(120),
    near: originRef.nullable(),
  }),
  search_nearby_places: z
    .strictObject({
      category: z.enum(STOP_CATEGORIES),
      /** Only with category "other": the user's words for the kind of place (R03). */
      keyword: KEYWORD.nullable().default(null),
      along_route: routeRef.nullable(),
      near: originRef.nullable(),
      max_results: z.number().int().min(1).max(5),
    })
    .refine(
      (a) => (a.along_route === null) !== (a.near === null),
      'give exactly one of along_route or near',
    )
    .refine(
      (a) => (a.category === 'other') === (a.keyword !== null),
      'category "other" needs a keyword; other categories take keyword null',
    ),
  compute_route: z.strictObject({
    origin: originRef,
    stops: z.array(placeRef).max(5),
    destination: placeRef,
    avoid_tolls: z.boolean().nullable(),
    avoid_highways: z.boolean().nullable(),
  }),
  estimate_stop_duration: z.strictObject({
    category: z.enum(STOP_CATEGORIES),
    user_minutes: z.number().int().min(1).max(240).nullable(),
  }),
  save_trip: z.strictObject({
    origin: z.strictObject({ ref: originRef, label }),
    stops: z
      .array(
        z.strictObject({
          ref: placeRef,
          label,
          category: z.enum(STOP_CATEGORIES),
          user_minutes: z.number().int().min(1).max(240).nullable(),
        }),
      )
      .max(5),
    destination: z.strictObject({ ref: placeRef, label }),
    avoid_tolls: z.boolean().nullable(),
    avoid_highways: z.boolean().nullable(),
    deadline: TimeSpecSchema.nullable(),
    departure: TimeSpecSchema.nullable(),
    assumptions: z.array(z.string().trim().min(1).max(200)).max(5),
  }),
} as const;
export type ToolName = keyof typeof ToolArgs;
export const TOOL_NAMES = Object.keys(ToolArgs) as ToolName[];
export type SaveTripArgs = z.infer<(typeof ToolArgs)['save_trip']>;

const category = { type: 'string', enum: [...STOP_CATEGORIES] };

export const TOOL_SPECS: { name: ToolName; description: string; parameters: object }[] = [
  {
    name: 'geocode_place',
    description:
      'Find a specific named place or address with Google. Returns up to 5 verified candidates as place refs. ' +
      'Use `near` to prefer results close to the user (CURRENT_LOCATION) or to another place ref.',
    parameters: obj({
      query: {
        type: 'string',
        description: 'The place as the user named it, plus any city they gave.',
      },
      near: nullable({ type: 'string', pattern: ORIGIN_REF }),
    }),
  },
  {
    name: 'search_nearby_places',
    description:
      'Find places of a category (e.g. gas_station, coffee) along a computed route (`along_route`) or near a place (`near`). ' +
      'Give exactly one of the two. Prefer along_route for stops "on the way". ' +
      'For a kind of place with no category (ice cream, bakery…), use category "other" with keyword = the user\'s words.',
    parameters: obj({
      category,
      keyword: nullable({
        type: 'string',
        maxLength: 40,
        description:
          'Only with category "other": the kind of place in the user\'s words, e.g. "ice cream shop". Otherwise null.',
      }),
      along_route: nullable({ type: 'string', pattern: ROUTE_REF }),
      near: nullable({ type: 'string', pattern: ORIGIN_REF }),
      max_results: { type: 'integer', minimum: 1, maximum: 5 },
    }),
  },
  {
    name: 'compute_route',
    description:
      'Compute a driving route with Google through the stops in the given order. Returns a route ref, distance and driving time. ' +
      'Use it to get a route ref for searching along the way; the final route is recomputed by the backend.',
    parameters: obj({
      origin: { type: 'string', pattern: ORIGIN_REF },
      stops: { type: 'array', items: { type: 'string', pattern: PLACE_REF }, maxItems: 5 },
      destination: { type: 'string', pattern: PLACE_REF },
      avoid_tolls: nullable({ type: 'boolean' }),
      avoid_highways: nullable({ type: 'boolean' }),
    }),
  },
  {
    name: 'estimate_stop_duration',
    description:
      'Typical minutes for a stop of this category, or the user’s own minutes if they gave them. Rarely needed: save_trip already applies these durations automatically, so do not call this before save_trip.',
    parameters: obj({
      category,
      user_minutes: nullable({ type: 'integer', minimum: 1, maximum: 240 }),
    }),
  },
  {
    name: 'save_trip',
    description:
      'Propose the finished plan to the user. This does NOT save anything: the user must confirm. ' +
      'Every place must be a ref returned by a tool. Labels are the user’s own words. ' +
      'Use null for anything the user did not state.',
    parameters: obj({
      origin: obj({ ref: { type: 'string', pattern: ORIGIN_REF }, label: { type: 'string' } }),
      stops: {
        type: 'array',
        maxItems: 5,
        items: obj({
          ref: { type: 'string', pattern: PLACE_REF },
          label: { type: 'string' },
          category,
          user_minutes: nullable({ type: 'integer', minimum: 1, maximum: 240 }),
        }),
      },
      destination: obj({ ref: { type: 'string', pattern: PLACE_REF }, label: { type: 'string' } }),
      avoid_tolls: nullable({ type: 'boolean' }),
      avoid_highways: nullable({ type: 'boolean' }),
      deadline: nullable(TimeSpecJson),
      departure: nullable(TimeSpecJson),
      assumptions: { type: 'array', maxItems: 5, items: { type: 'string' } },
    }),
  },
];

// ---------------------------------------------------------------- final answer (no plan)
/** When the model does not propose a plan, it must answer with exactly this. */
export const FinalAnswerSchema = z.strictObject({
  kind: z.enum(['clarification', 'cannot_plan']),
  message: z.string().trim().min(1).max(500),
  candidate_refs: z.array(placeRef).max(5),
});
export type FinalAnswer = z.infer<typeof FinalAnswerSchema>;

export const FINAL_ANSWER_JSON = {
  name: 'planner_reply',
  schema: obj({
    kind: { type: 'string', enum: ['clarification', 'cannot_plan'] },
    message: {
      type: 'string',
      description: 'One short question (clarification) or explanation (cannot_plan) for the user.',
    },
    candidate_refs: {
      type: 'array',
      maxItems: 5,
      items: { type: 'string', pattern: PLACE_REF },
      description: 'For a clarification between places: the verified candidates to choose from.',
    },
  }),
};
