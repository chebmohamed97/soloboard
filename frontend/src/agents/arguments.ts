// Checks the arguments of a call against shared/agent-tools.json, as far as that file uses JSON Schema.

// The message is written for the agent.
export class Refusal extends Error {}
export const refuse = (message: string): never => { throw new Refusal(message); };

type Field = { type: string; maxLength?: number; minimum?: number; minItems?: number; maxItems?: number; items?: Field; properties?: Record<string, Field>; required?: string[] };
export type Schema = Field;

const kinds: Record<string, string> = { integer: 'a whole number', boolean: 'true or false', string: 'text', array: 'a list', object: 'an object' };
const isKind = (type: string, value: unknown) => type === 'integer' ? Number.isSafeInteger(value) : type === 'array' ? Array.isArray(value)
  : type === 'object' ? typeof value === 'object' && value !== null && !Array.isArray(value) : typeof value === type;

function check(field: Field, value: unknown, name: string) {
  const { type, maxLength, minimum, minItems, maxItems, items, properties = {}, required = [] } = field;
  if (!isKind(type, value)) refuse(`${name || 'The arguments'} ${name ? 'has' : 'have'} to be ${kinds[type]}.`);
  if (typeof value === 'string' && maxLength !== undefined && value.length > maxLength) refuse(`${name} is longer than ${maxLength} characters.`);
  if (typeof value === 'number' && minimum !== undefined && value < minimum) refuse(`${name} has to be at least ${minimum}.`);
  if (type === 'array') {
    const list = value as unknown[];
    if (minItems !== undefined && list.length < minItems) refuse(`${name} has to have at least ${minItems}.`);
    if (maxItems !== undefined && list.length > maxItems) refuse(`${name} can have up to ${maxItems}.`);
    list.forEach((item, index) => check(items!, item, `${name}[${index}]`));
  }
  if (type === 'object') {
    const inside = (key: string) => name ? `${name}.${key}` : key;
    for (const key of required) if (!Object.hasOwn(value as object, key)) refuse(`${inside(key)} is missing.`);
    for (const [key, item] of Object.entries(value as object)) {
      if (!Object.hasOwn(properties, key)) refuse(`There is no argument with this name: ${inside(key.slice(0, 100))}`);
      check(properties[key], item, inside(key));
    }
  }
}

export function readArguments(schema: Schema, text: string): object {
  let values: unknown;
  try { values = JSON.parse(text || '{}'); } catch { return refuse('The arguments are not valid JSON.'); }
  check(schema, values, '');
  return values as object;
}
