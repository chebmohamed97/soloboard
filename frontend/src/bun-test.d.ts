// The part of Bun's test runner that the unit tests use.
declare module 'bun:test' {
  type Matchers = {
    not: Matchers;
    toBe(value: unknown): void;
    toEqual(value: unknown): void;
    toMatch(value: RegExp | string): void;
    toMatchObject(value: object): void;
    toContain(value: unknown): void;
    toHaveLength(value: number): void;
    toBeInstanceOf(value: unknown): void;
    toBeNull(): void;
    toBeUndefined(): void;
    toBeGreaterThan(value: number): void;
    toBeLessThanOrEqual(value: number): void;
    toThrow(value?: RegExp | string): void;
  };
  export function expect(value: unknown, message?: string): Matchers;
  export function test(name: string, run: () => void | Promise<void>): void;
  export function describe(name: string, run: () => void): void;
}
